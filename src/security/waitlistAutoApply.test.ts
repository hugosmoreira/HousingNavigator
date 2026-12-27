// Automatic waitlist changes (migration 0037): the rules, and the real checker handler.
import { describe, expect, it } from 'vitest';
import { fakeDatabase, loadEdgeHandler } from './edgeHandlerHarness';
import {
  AUTO_APPLY_MIN_AGREE_HOURS,
  AUTO_APPLY_MIN_CONFIDENCE,
  FIRST_READER_MIN_CONFIDENCE,
  AUTO_APPLY_REVERT_MEMORY_DAYS,
  SUGGESTION_EXPIRE_DAYS,
  agreeingSince,
  autoApplyDecision,
  autoChangeLine,
  autoStatusNote,
  secondReaderVerdict,
  wasRevertedByPerson,
} from '../../supabase/functions/_shared/waitlistAutoApply.ts';
import { phoneIsOnPage, buildSourcePlan, type SourceAssessment } from '../../supabase/functions/_shared/resourceSourceChecks.ts';

const NOW = Date.parse('2026-12-27T18:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const daysAgo = (days: number) => hoursAgo(days * 24);
const base = {
  enabled: true, recorded: 'open', detected: 'closed', confidence: 0.95,
  evidence: 'The waiting list is closed.', evidenceVerified: true, agreeingSince: hoursAgo(20), now: NOW,
};

describe('when the checker may change a waitlist status itself', () => {
  it('documents its limits as constants', () => {
    expect([AUTO_APPLY_MIN_CONFIDENCE, FIRST_READER_MIN_CONFIDENCE, AUTO_APPLY_MIN_AGREE_HOURS, AUTO_APPLY_REVERT_MEMORY_DAYS, SUGGESTION_EXPIRE_DAYS])
      .toEqual([0.9, 0.6, 12, 30, 14]);
  });

  it('applies a change that two reads, half a day apart, agree on', () => {
    expect(autoApplyDecision(base)).toBe('apply');
    expect(autoApplyDecision({ ...base, agreeingSince: hoursAgo(12) })).toBe('apply');
  });

  it('never applies when automatic changes are off', () => {
    expect(autoApplyDecision({ ...base, enabled: false })).toBe('off');
  });

  it('never applies without a quote that was found on the page', () => {
    expect(autoApplyDecision({ ...base, evidenceVerified: false })).toBe('unverified');
    expect(autoApplyDecision({ ...base, evidence: '   ' })).toBe('unverified');
  });

  it('never applies below the confidence limit', () => {
    // The first reader only screens. The second reader's own limit (0.9) decides.
    expect(autoApplyDecision({ ...base, confidence: 0.59 })).toBe('low_confidence');
    expect(autoApplyDecision({ ...base, confidence: 0.6 })).toBe('apply');
    expect(autoApplyDecision({ ...base, confidence: 0.7 })).toBe('apply');
    expect(autoApplyDecision({ ...base, confidence: Number.NaN })).toBe('low_confidence');
    expect(autoApplyDecision({ ...base, confidence: 0.9 })).toBe('apply');
  });

  it('never applies on the first read, or on a second read too soon after it', () => {
    expect(autoApplyDecision({ ...base, agreeingSince: new Date(NOW).toISOString() })).toBe('wait_second_read');
    expect(autoApplyDecision({ ...base, agreeingSince: hoursAgo(11.9) })).toBe('wait_second_read');
    expect(autoApplyDecision({ ...base, agreeingSince: 'not a date' })).toBe('wait_second_read');
  });

  it('does not repeat a change that a person set back', () => {
    const lastAuto = { previous_status: 'open', suggested_status: 'closed', reviewed_at: daysAgo(3) };
    expect(autoApplyDecision({ ...base, lastAuto })).toBe('reverted_by_person');
    // After 30 days, or for another change, it may apply again.
    expect(autoApplyDecision({ ...base, lastAuto: { ...lastAuto, reviewed_at: daysAgo(31) } })).toBe('apply');
    expect(autoApplyDecision({ ...base, lastAuto: { ...lastAuto, previous_status: 'limited' } })).toBe('apply');
    expect(wasRevertedByPerson(null, 'open', 'closed', NOW)).toBe(false);
    expect(wasRevertedByPerson({ ...lastAuto, reviewed_at: null }, 'open', 'closed', NOW)).toBe(true);
  });

  it('starts the clock again when the suggested change is a different one', () => {
    const now = new Date(NOW).toISOString();
    const pending = { id: 's1', previous_status: 'open', suggested_status: 'closed', agreeing_since: hoursAgo(40) };
    expect(agreeingSince(pending, 'open', 'closed', now)).toBe(hoursAgo(40));
    expect(agreeingSince(pending, 'open', 'limited', now)).toBe(now);
    expect(agreeingSince(pending, 'limited', 'closed', now)).toBe(now);
    expect(agreeingSince({ ...pending, agreeing_since: null }, 'open', 'closed', now)).toBe(now);
    expect(agreeingSince(null, 'open', 'closed', now)).toBe(now);
  });

  it('writes a public note with the date, the quote and a warning', () => {
    const note = autoStatusNote('closed', '  The waiting   list is closed. ', new Date(NOW));
    expect(note).toBe('An automatic check of the provider\'s page set this status to Closed on December 27, 2026. ' +
      'The page said: "The waiting list is closed." Check the official page before you rely on this.');
    expect(autoStatusNote('open', 'x'.repeat(900), new Date(NOW)).length).toBeLessThan(480);
  });

  it('tells the admin when followers get an alert email', () => {
    const line = autoChangeLine({ name: 'Example Housing, Vouchers', previous: 'closed', next: 'open', evidence: 'Applications are open.', alertsFollowers: true });
    expect(line).toBe('- Example Housing, Vouchers: Closed to Open. The page said: "Applications are open." People who follow this list get an alert email.');
    expect(autoChangeLine({ name: 'A', previous: 'open', next: 'closed', evidence: 'Closed.', alertsFollowers: false })).not.toContain('alert email');
  });
});

describe('the second, stronger reader decides', () => {
  const reading = { status: 'closed', confidence: 0.95, evidence: 'The waiting list is closed.', evidenceVerified: true };
  it('agrees only when it finds the same change, with a quote on the page and high confidence', () => {
    expect(secondReaderVerdict(reading, 'open', 'closed')).toBe('agrees');
    expect(secondReaderVerdict({ ...reading, confidence: 0.89 }, 'open', 'closed')).toBe('unsure');
    expect(secondReaderVerdict({ ...reading, evidenceVerified: false }, 'open', 'closed')).toBe('unsure');
    expect(secondReaderVerdict({ ...reading, evidence: ' ' }, 'open', 'closed')).toBe('unsure');
  });
  it('keeps the recorded status when it reads the page that way', () => {
    expect(secondReaderVerdict({ ...reading, status: 'open' }, 'open', 'closed')).toBe('keeps_recorded');
  });
  it('is unsure for a third status, for "unknown" and for no answer', () => {
    expect(secondReaderVerdict({ ...reading, status: 'limited' }, 'open', 'closed')).toBe('unsure');
    expect(secondReaderVerdict({ status: 'unknown', confidence: 0, evidence: '', evidenceVerified: false }, 'open', 'closed')).toBe('unsure');
    expect(secondReaderVerdict(null, 'open', 'closed')).toBe('unsure');
  });
});

describe('a phone number is applied only when it is on the page', () => {
  const page = 'Community Furniture helps people furnish their homes. Call (503) 555-0142 for an appointment. Furniture costs $150.';
  const assessment = (value: string): SourceAssessment => ({
    identity_match: true, identity_evidence: 'Community Furniture', confidence: 0.95,
    outcome: 'changed', closure_notice: '', summary: 'Phone changed.',
    changes: [{ field: 'phone', value, evidence: 'Call (503) 555-0142 for an appointment.', reason: 'New number.' }],
  });
  it('accepts the same digits in another format', () => {
    expect(phoneIsOnPage(page, '503-555-0142')).toBe(true);
    expect(phoneIsOnPage(page, '+1 503 555 0142')).toBe(true);
    expect(buildSourcePlan({ phone: '503-555-0100' }, assessment('503-555-0142'), page)).toMatchObject({ status: 'changed', reviewOnly: false });
  });
  it('keeps a number with a wrong digit, or too short, for a person', () => {
    expect(phoneIsOnPage(page, '503-555-0143')).toBe(false);
    expect(phoneIsOnPage(page, '0142')).toBe(false);
    expect(phoneIsOnPage(page, 42)).toBe(false);
    expect(buildSourcePlan({ phone: '503-555-0100' }, assessment('503-555-0143'), page)).toMatchObject({ status: 'changed', reviewOnly: true });
  });
});

// ---------------------------------------------------------------------------
// The real checker handler
// ---------------------------------------------------------------------------

const INTERNAL_SECRET = 'fake-internal-secret-for-handler-tests';
const publicDns = async (_host: string, type: 'A' | 'AAAA') => type === 'A' ? ['93.184.216.34'] : [];
const html = (status: string) => `<html><body><p>Applications are ${status}.</p><p>${
  'Please contact the housing authority for information about this waiting list and application requirements. '.repeat(5)
}</p></body></html>`;
const post = (auth: 'admin' | 'internal' = 'admin') => new Request('https://edge.example/function', {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    ...(auth === 'admin' ? { authorization: 'Bearer fake-admin-jwt' } : { 'x-internal-secret': INTERNAL_SECRET }),
  },
  body: JSON.stringify(auth === 'admin' ? { waitlist_id: 'w1' } : { source: 'cron' }),
});

function checker(options: {
  automation?: Record<string, unknown> | null;
  pending?: Record<string, unknown> | null;
  history?: Record<string, unknown>[];
  answer?: { status: string; confidence: number; evidence: string };
  /** What the second reader answers. Default: the same as the first reader. 'throws' and 'refuses' are failures. */
  second?: { status: string; confidence: number; evidence: string } | 'throws' | 'refuses';
  env?: Record<string, string>;
  mail?: boolean;
} = {}) {
  const pending = options.pending === null ? [] : [{
    id: 'pending-1', waitlist_id: 'w1', status: 'pending', previous_status: 'closed', suggested_status: 'open',
    agreeing_since: new Date(Date.now() - 20 * 3_600_000).toISOString(), ...options.pending,
  }];
  const database = fakeDatabase({
    admin_users: [{ user_id: 'admin-1' }],
    waitlists: [{
      id: 'w1', housing_authority: 'Example Housing', program_name: 'Vouchers', status: 'closed',
      published: true, auto_check_enabled: true, source_url: 'https://housing.example/status', application_link: null,
      check_failures: 0, last_auto_check_at: null, last_checked: '2020-01-01', public_notes: 'Closed since 2024.',
      check_page_hash: null, check_page_status: null, check_page_evidence: null, check_model_read_at: null,
    }],
    checker_automation: options.automation === null ? [] : [{ id: true, waitlist_auto_apply: true, ...options.automation }],
    waitlist_status_suggestions: [...pending, ...(options.history ?? [])],
    waitlist_status_checks: [],
    profiles: [{ id: 'admin-1', email: 'admin@example.com' }],
  });
  const harness = loadEdgeHandler('check-waitlist-status', {
    database, resolveDns: publicDns,
    env: { ...(options.mail ? { RESEND_API_KEY: 'fake-resend-key' } : {}), ...options.env },
    fetch: async (input) => new Response(String(input) === 'https://api.resend.com/emails' ? '{}' : html('open')),
  });
  const first = options.answer ?? { status: 'open', confidence: 0.95, evidence: 'Applications are open.' };
  const reply = (answer: unknown) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }] });
  // The first reader is the low-cost model. Any other model name is the second reader.
  harness.model.mockImplementation(async (request: unknown) => {
    const model = (request as { model: string }).model;
    if (model === 'claude-haiku-5-5') return reply(first);
    // Like an SDK error: an HTTP status, and the provider's error body in the message.
    if (options.second === 'throws') throw Object.assign(new Error('upstream exploded with a secret detail'), { status: 400 });
    if (options.second === 'refuses') return { stop_reason: 'refusal', content: [] };
    return reply(options.second ?? first);
  });
  const requests = () => harness.model.mock.calls.map(([request]) => request as {
    model: string; max_tokens: number; output_config: { effort?: string; format: unknown }; system: string; messages: unknown;
  });
  const applyCalls = () => harness.database.client.rpc.mock.calls.filter(([name]) => name === 'auto_apply_waitlist_suggestion');
  const mail = () => harness.fetch.mock.calls.filter(([url]) => String(url) === 'https://api.resend.com/emails')
    .map(([, init]) => JSON.parse(String(init!.body)));
  return { ...harness, applyCalls, mail, requests };
}

describe('check-waitlist-status: automatic changes', () => {
  it('applies a change that an earlier read already found, through the database function only', async () => {
    const harness = checker({ mail: true });
    const body = await (await harness.handler(post())).json();
    expect(body).toMatchObject({ checked: 1, applied: 1, suggested: 0, confirmed: 0 });
    expect(harness.applyCalls()).toEqual([['auto_apply_waitlist_suggestion', {
      p_suggestion_id: 'pending-1',
      p_note: expect.stringMatching(/^An automatic check of the provider's page set this status to Open on .+ The page said: "Applications are open\." Check the official page/),
    }]]);
    // The function itself never writes the status. Only the database function does.
    for (const query of harness.database.queries.filter((q) => q.table === 'waitlists' && q.operation === 'update')) {
      expect(query.values).not.toHaveProperty('status');
      expect(query.values).not.toHaveProperty('public_notes');
    }
    expect(harness.database.tables.waitlist_status_checks).toEqual([
      expect.objectContaining({ action: 'suggested', reason: 'auto_applied', detected_status: 'open', evidence_verified: true }),
    ]);
    // The confirmed page is remembered, so tomorrow's check of the same page needs no AI call.
    expect(harness.database.tables.waitlists[0]).toMatchObject({ check_page_status: 'open', check_page_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // One email that says what changed, and that followers are told. No review nudge.
    expect(harness.mail()).toEqual([expect.objectContaining({
      to: 'admin@example.com',
      subject: 'Housing Navigator: 1 waitlist status was updated automatically',
      text: expect.stringContaining('- Example Housing, Vouchers: Closed to Open. The page said: "Applications are open." People who follow this list get an alert email.'),
    })]);
    expect(harness.mail()[0].text).toContain('You do not need to do anything.');
  });

  it('asks the second reader with the strongest model, the same question, more room and high effort', async () => {
    const harness = checker();
    await harness.handler(post());
    const [firstRequest, secondRequest] = harness.requests();
    expect(harness.requests()).toHaveLength(2);
    expect(firstRequest).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 4096 });
    expect(firstRequest.output_config).not.toHaveProperty('effort');
    expect(secondRequest).toMatchObject({ model: 'claude-opus-5-6', max_tokens: 16000, output_config: { effort: 'high' } });
    // The same instructions and the same page: its own reading, not an opinion about the first answer.
    expect(secondRequest.system).toBe(firstRequest.system);
    expect(secondRequest.messages).toEqual(firstRequest.messages);
    expect(secondRequest.output_config.format).toEqual(firstRequest.output_config.format);
    const other = checker({ env: { CLAUDE_VERIFY_MODEL: 'claude-sonnet-5-6' } });
    await other.handler(post());
    expect(other.requests()[1].model).toBe('claude-sonnet-5-6');
  });

  it('does not change a status when the second reader reads the recorded status (the Owens II case)', async () => {
    // December 2026: the first reader read "Waitlists Open: February 2, 2026" as closed, two days in a row.
    const harness = checker({
      mail: true,
      second: { status: 'closed', confidence: 0.97, evidence: 'Applications are open.' },
    });
    // Turn the fixture around: recorded closed, first reader says open, second reader says closed.
    const body = await (await harness.handler(post())).json();
    expect(body).toMatchObject({ checked: 1, applied: 0, suggested: 0, confirmed: 1 });
    expect(harness.applyCalls()).toEqual([]);
    expect(harness.database.tables.waitlists[0]).toMatchObject({
      status: 'closed', public_notes: 'Closed since 2024.', check_page_status: 'closed',
      last_checked: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    expect(harness.database.tables.waitlists[0].last_checked).not.toBe('2020-01-01');
    // The suggestion is rejected with its page, so the same page text is not suggested again.
    expect(harness.database.tables.waitlist_status_suggestions[0]).toMatchObject({
      status: 'rejected', reviewed_at: expect.any(String), page_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(harness.database.tables.waitlist_status_checks).toEqual([expect.objectContaining({
      action: 'confirmed', reason: 'second_reader_kept', detected_status: 'closed', evidence_verified: true,
      error: 'The first reader said open. The second reader read the page as closed. Nothing was changed.',
    })]);
    expect(harness.mail()).toEqual([]);

    // The next day the first reader says the same again for the same page: it is not even queued.
    harness.database.tables.waitlists[0].check_page_hash = null;
    expect(await (await harness.handler(post())).json()).toMatchObject({ uncertain: 1, suggested: 0, applied: 0 });
    expect(harness.database.tables.waitlist_status_checks[1]).toMatchObject({ action: 'uncertain', reason: 'rejected_before' });
    expect(harness.database.tables.waitlist_status_suggestions).toHaveLength(1);
  });

  it.each([
    ['is not sure enough', { status: 'open', confidence: 0.7, evidence: 'Applications are open.' }],
    ['answers a third status', { status: 'limited', confidence: 0.95, evidence: 'Applications are open.' }],
    ['gives a quote that is not on the page', { status: 'open', confidence: 0.99, evidence: 'This sentence is not on the page.' }],
    ['fails', 'throws' as const],
    ['refuses', 'refuses' as const],
  ])('does not change a status when the second reader %s', async (_label, second) => {
    const harness = checker({ second, mail: true });
    expect(await (await harness.handler(post())).json()).toMatchObject({ checked: 1, applied: 0, suggested: 1 });
    expect(harness.applyCalls()).toEqual([]);
    expect(harness.database.tables.waitlists[0]).toMatchObject({ status: 'closed', last_checked: '2020-01-01' });
    expect(harness.database.tables.waitlist_status_suggestions[0].status).toBe('pending');
    expect(harness.database.tables.waitlist_status_checks[0]).toMatchObject({ action: 'suggested', reason: 'second_reader_unsure' });
    // Never the provider's error text.
    expect(JSON.stringify(harness.database.tables.waitlist_status_checks)).not.toContain('secret detail');
    expect(harness.mail()).toEqual([]);
  });

  it('applies when the first reader is only fairly sure and the second reader is sure (the Hill Park case)', async () => {
    // December 2026: claude-haiku-5-5 read a table row that says "Closed" with confidence 0.70.
    const harness = checker({
      answer: { status: 'open', confidence: 0.7, evidence: 'Applications are open.' },
      second: { status: 'open', confidence: 0.96, evidence: 'Applications are open.' },
    });
    expect(await (await harness.handler(post())).json()).toMatchObject({ applied: 1, suggested: 0 });
    expect(harness.applyCalls()).toHaveLength(1);
    // And not when the second reader is only fairly sure as well.
    const unsure = checker({
      answer: { status: 'open', confidence: 0.7, evidence: 'Applications are open.' },
      second: { status: 'open', confidence: 0.85, evidence: 'Applications are open.' },
    });
    expect(await (await unsure.handler(post())).json()).toMatchObject({ applied: 0, suggested: 1 });
    expect(unsure.applyCalls()).toEqual([]);
    expect(unsure.database.tables.waitlist_status_checks[0]).toMatchObject({ reason: 'second_reader_unsure' });
  });

  it('does not ask the second reader unless every other rule already passed', async () => {
    for (const options of [
      { pending: null },
      { pending: { agreeing_since: new Date(Date.now() - 3_600_000).toISOString() } },
      { answer: { status: 'open', confidence: 0.55, evidence: 'Applications are open.' } },
      { automation: { waitlist_auto_apply: false } },
    ]) {
      const harness = checker(options);
      await harness.handler(post());
      expect(harness.requests().map((request) => request.model)).toEqual(['claude-haiku-5-5']);
    }
  });

  it('does not apply on the first read: it writes a suggestion with the time, and sends no email', async () => {
    const harness = checker({ pending: null, mail: true });
    expect(await (await harness.handler(post())).json()).toMatchObject({ suggested: 1, applied: 0 });
    expect(harness.applyCalls()).toEqual([]);
    expect(harness.database.tables.waitlist_status_suggestions).toEqual([expect.objectContaining({
      waitlist_id: 'w1', previous_status: 'closed', suggested_status: 'open', agreeing_since: expect.any(String),
    })]);
    expect(harness.mail()).toEqual([]);
  });

  it.each([
    ['a second read too soon', { pending: { agreeing_since: new Date(Date.now() - 3_600_000).toISOString() } }],
    ['a different change than the one seen before', { pending: { suggested_status: 'limited' } }],
    ['low confidence', { answer: { status: 'open', confidence: 0.55, evidence: 'Applications are open.' } }],
  ])('does not apply with %s', async (_label, options) => {
    const harness = checker(options);
    expect(await (await harness.handler(post())).json()).toMatchObject({ suggested: 1, applied: 0 });
    expect(harness.applyCalls()).toEqual([]);
    expect(harness.database.tables.waitlist_status_suggestions[0]).toMatchObject({ status: 'pending', suggested_status: 'open' });
    expect(harness.database.tables.waitlist_status_checks[0]).not.toHaveProperty('reason');
  });

  it('keeps the first-seen time when the same change is seen again, and resets it for a different change', async () => {
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const same = checker({ pending: { agreeing_since: since } });
    await same.handler(post());
    expect(same.database.tables.waitlist_status_suggestions[0].agreeing_since).toBe(since);
    const different = checker({ pending: { suggested_status: 'limited', agreeing_since: '2026-01-01T00:00:00.000Z' } });
    await different.handler(post());
    expect(different.database.tables.waitlist_status_suggestions[0].agreeing_since).not.toBe('2026-01-01T00:00:00.000Z');
  });

  it('does not repeat a change that a person set back in the last 30 days', async () => {
    const harness = checker({ history: [{
      id: 'old-auto', waitlist_id: 'w1', status: 'approved', auto_applied: true,
      previous_status: 'closed', suggested_status: 'open', reviewed_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    }] });
    expect(await (await harness.handler(post())).json()).toMatchObject({ suggested: 1, applied: 0 });
    expect(harness.applyCalls()).toEqual([]);
  });

  it('leaves the suggestion waiting when the database says the change no longer fits', async () => {
    const harness = checker({ mail: true });
    harness.database.rpcResults.auto_apply_waitlist_suggestion = { data: 'stale', error: null };
    expect(await (await harness.handler(post())).json()).toMatchObject({ suggested: 1, applied: 0 });
    expect(harness.database.tables.waitlists[0].check_page_status).toBeNull();
    expect(harness.database.tables.waitlist_status_checks[0]).not.toHaveProperty('reason');
    expect(harness.mail()).toEqual([]);
  });

  it('survives an error from the database function', async () => {
    const harness = checker();
    harness.database.rpcResults.auto_apply_waitlist_suggestion = { data: null, error: { message: 'boom' } };
    expect(await (await harness.handler(post())).json()).toMatchObject({ checked: 1, suggested: 1, applied: 0 });
  });

  it.each([
    ['the switch is off', { automation: { waitlist_auto_apply: false } }],
    ['migration 0037 is not applied (no row)', { automation: null }],
  ])('works as before when %s: suggestion, review nudge, no automatic change', async (_label, options) => {
    const harness = checker({ ...options, pending: null, mail: true });
    expect(await (await harness.handler(post())).json()).toMatchObject({ suggested: 1, applied: 0 });
    expect(harness.applyCalls()).toEqual([]);
    expect(harness.database.tables.waitlist_status_suggestions[0]).not.toHaveProperty('agreeing_since');
    expect(harness.mail()).toEqual([expect.objectContaining({ subject: 'Housing Navigator: 1 waitlist status change detected' })]);
    // And with a suggestion that waits, it still does not apply.
    const waiting = checker(options);
    await waiting.handler(post());
    expect(waiting.applyCalls()).toEqual([]);
    expect(waiting.database.client.rpc.mock.calls.map(([name]) => name)).not.toContain('expire_stale_waitlist_suggestions');
  });

  it('closes old suggestions on scheduled runs only', async () => {
    const scheduled = checker();
    await scheduled.handler(post('internal'));
    expect(scheduled.database.client.rpc.mock.calls).toContainEqual(['expire_stale_waitlist_suggestions', { p_days: 14 }]);
    const byHand = checker();
    await byHand.handler(post('admin'));
    expect(byHand.database.client.rpc.mock.calls.map(([name]) => name)).not.toContain('expire_stale_waitlist_suggestions');
  });
});
