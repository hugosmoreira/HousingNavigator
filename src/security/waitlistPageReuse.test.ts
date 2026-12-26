// The waitlist checker skips the AI call when the page has not changed since
// the AI last confirmed the recorded status (at most 7 days).
import { describe, expect, it } from 'vitest';
import { fakeDatabase, loadEdgeHandler } from './edgeHandlerHarness';
import {
  WAITLIST_REUSE_MAX_DAYS,
  canReuseWaitlistConfirmation,
  waitlistPageHash,
  waitlistPageStateAfterRead,
  wasRejectedForSamePage,
} from '../../supabase/functions/_shared/waitlistPageReuse.ts';
import { CHECK_REASON_LABELS, quoteNotFoundMessage } from '../../supabase/functions/_shared/checkFailureReasons.ts';
import {
  WAITLIST_CLASSIFIER_SYSTEM,
  waitlistClassifierMessage,
  waitlistToday,
} from '../../supabase/functions/_shared/waitlistClassifierPrompt.ts';

const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const daysAgo = (days: number, from = NOW) => new Date(from - days * 86_400_000).toISOString();
const list = { housing_authority: 'Example Housing', program_name: 'Housing Choice Voucher' };

describe('page hash', () => {
  it('ignores spacing but not words', async () => {
    const hash = await waitlistPageHash(list, 'Applications are closed.  Call the office.');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await waitlistPageHash(list, ' Applications are closed.\n\nCall the office. ')).toBe(hash);
    expect(await waitlistPageHash(list, 'Applications are open. Call the office.')).not.toBe(hash);
  });

  it('changes when the waitlist name or program changes, because the AI question changes', async () => {
    const hash = await waitlistPageHash(list, 'Applications are closed.');
    expect(await waitlistPageHash({ ...list, program_name: 'Public Housing' }, 'Applications are closed.')).not.toBe(hash);
    expect(await waitlistPageHash({ ...list, housing_authority: 'Other Housing' }, 'Applications are closed.')).not.toBe(hash);
    expect(await waitlistPageHash({ ...list, program_name: null }, 'Applications are closed.')).not.toBe(hash);
  });
});

describe('when a stored confirmation may be used again', () => {
  const state = { check_page_hash: 'abc', check_page_status: 'closed', check_page_evidence: 'Closed.', check_model_read_at: daysAgo(1) };

  it('needs the same page, the same recorded status and a recent AI read', () => {
    expect(canReuseWaitlistConfirmation(state, 'abc', 'closed', NOW)).toBe(true);
    expect(canReuseWaitlistConfirmation(state, 'other', 'closed', NOW)).toBe(false);
    expect(canReuseWaitlistConfirmation(state, 'abc', 'open', NOW)).toBe(false);
    expect(canReuseWaitlistConfirmation(null, 'abc', 'closed', NOW)).toBe(false);
    expect(canReuseWaitlistConfirmation({}, 'abc', 'closed', NOW)).toBe(false);
    expect(canReuseWaitlistConfirmation({ ...state, check_page_hash: null }, '', 'closed', NOW)).toBe(false);
  });

  it(`forces a real AI read after ${WAITLIST_REUSE_MAX_DAYS} days`, () => {
    expect(WAITLIST_REUSE_MAX_DAYS).toBe(7);
    expect(canReuseWaitlistConfirmation({ ...state, check_model_read_at: daysAgo(6.9) }, 'abc', 'closed', NOW)).toBe(true);
    expect(canReuseWaitlistConfirmation({ ...state, check_model_read_at: daysAgo(7) }, 'abc', 'closed', NOW)).toBe(false);
    expect(canReuseWaitlistConfirmation({ ...state, check_model_read_at: daysAgo(30) }, 'abc', 'closed', NOW)).toBe(false);
  });

  it('does not trust a missing, broken or future read date', () => {
    for (const check_model_read_at of [null, undefined, 'not a date', daysAgo(-1)]) {
      expect(canReuseWaitlistConfirmation({ ...state, check_model_read_at }, 'abc', 'closed', NOW)).toBe(false);
    }
  });

  it('stores only a confirmation; any other result forgets the page', () => {
    expect(waitlistPageStateAfterRead(true, 'abc', 'closed', 'Closed.', daysAgo(0))).toEqual({
      check_page_hash: 'abc', check_page_status: 'closed', check_page_evidence: 'Closed.', check_model_read_at: daysAgo(0),
    });
    expect(waitlistPageStateAfterRead(false, 'abc', 'open', 'Open.', daysAgo(0))).toEqual({
      check_page_hash: null, check_page_status: null, check_page_evidence: null, check_model_read_at: null,
    });
  });
});

// ---------------------------------------------------------------------------
// The real Edge Function
// ---------------------------------------------------------------------------

const publicDns = async (_host: string, type: 'A' | 'AAAA') => (type === 'A' ? ['93.184.216.34'] : []);
const page = (status = 'closed', extra = '') => `<html><body><p>Applications are ${status}.</p><p>${extra}${
  'Please contact the housing authority for information about this waiting list and application requirements. '.repeat(5)
}</p></body></html>`;
const post = (body: unknown = { waitlist_id: 'w1' }) => new Request('https://edge.example/function', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer fake-admin-jwt' }, body: JSON.stringify(body),
});

function checker(row: Record<string, unknown> = {}) {
  let html = page();
  const database = fakeDatabase({
    admin_users: [{ user_id: 'admin-1' }],
    waitlists: [{
      id: 'w1', housing_authority: list.housing_authority, program_name: list.program_name, status: 'closed',
      published: true, auto_check_enabled: true, source_url: 'https://housing.example/status', application_link: null,
      check_failures: 0, last_auto_check_at: null, last_checked: '2020-01-01',
      check_page_hash: null, check_page_status: null, check_page_evidence: null, check_model_read_at: null,
      ...row,
    }],
    waitlist_status_suggestions: [], waitlist_status_checks: [], profiles: [],
  });
  const harness = loadEdgeHandler('check-waitlist-status', { database, resolveDns: publicDns, fetch: async () => new Response(html) });
  const answer = (status: string, confidence = 0.95, evidence = `Applications are ${status}.`) => harness.model.mockResolvedValue({
    stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ status, confidence, evidence }) }],
  });
  answer('closed');
  const run = async () => (await harness.handler(post())).json();
  return {
    ...harness, run, answer,
    setPage: (next: string) => { html = next; },
    row: () => harness.database.tables.waitlists[0],
    checks: () => harness.database.tables.waitlist_status_checks,
  };
}

describe('waitlist checker: unchanged page', () => {
  it('asks the AI the first time and remembers the confirmed page', async () => {
    const harness = checker();
    expect(await harness.run()).toMatchObject({ confirmed: 1 });
    expect(harness.model).toHaveBeenCalledOnce();
    expect(harness.row()).toMatchObject({
      check_page_hash: expect.stringMatching(/^[0-9a-f]{64}$/), check_page_status: 'closed',
      check_page_evidence: 'Applications are closed.', check_model_read_at: expect.any(String),
    });
    expect(harness.checks()[0]).toMatchObject({ action: 'confirmed', confidence: 0.95 });
    expect(harness.checks()[0]).not.toHaveProperty('reason');
  });

  it('confirms again without the AI when the page did not change', async () => {
    const harness = checker();
    await harness.run();
    const firstRead = harness.row().check_model_read_at;
    harness.row().last_checked = '2020-01-01';
    expect(await harness.run()).toMatchObject({ checked: 1, confirmed: 1, service_problem: 0 });
    expect(harness.model).toHaveBeenCalledOnce(); // still only the first call
    // A confirmation updates the same things as before: the date and the log.
    expect(harness.row().last_checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(harness.row().last_checked).not.toBe('2020-01-01');
    expect(harness.row().status).toBe('closed');
    expect(harness.checks()[1]).toMatchObject({
      action: 'confirmed', reason: 'page_unchanged', detected_status: 'closed',
      evidence: 'Applications are closed.', evidence_verified: true,
    });
    // The 7-day clock keeps running from the AI read. A reused confirmation does not reset it.
    expect(harness.row().check_model_read_at).toBe(firstRead);
  });

  it('asks the AI again when the page text changed', async () => {
    const harness = checker();
    await harness.run();
    harness.setPage(page('closed', 'Office hours changed on Monday. '));
    expect(await harness.run()).toMatchObject({ confirmed: 1 });
    expect(harness.model).toHaveBeenCalledTimes(2);
    expect(harness.checks()[1]).not.toHaveProperty('reason');
  });

  it(`asks the AI again after ${WAITLIST_REUSE_MAX_DAYS} days, even when nothing changed`, async () => {
    const harness = checker();
    await harness.run();
    harness.row().check_model_read_at = daysAgo(7.1, Date.now());
    expect(await harness.run()).toMatchObject({ confirmed: 1 });
    expect(harness.model).toHaveBeenCalledTimes(2);
    expect(Date.now() - Date.parse(String(harness.row().check_model_read_at))).toBeLessThan(60_000);
    // And the next check is free again.
    await harness.run();
    expect(harness.model).toHaveBeenCalledTimes(2);
  });

  it('asks the AI again when the recorded status changed', async () => {
    const harness = checker();
    await harness.run();
    harness.row().status = 'open'; // an admin edited the waitlist
    harness.row().last_checked = '2020-01-01';
    harness.answer('closed');
    expect(await harness.run()).toMatchObject({ suggested: 1, confirmed: 0 });
    expect(harness.model).toHaveBeenCalledTimes(2);
    expect(harness.row().last_checked).toBe('2020-01-01');
  });

  it('never bumps the date when the detected status differs from the recorded status', async () => {
    const harness = checker();
    harness.setPage(page('open'));
    harness.answer('open');
    expect(await harness.run()).toMatchObject({ suggested: 1, confirmed: 0 });
    expect(harness.row()).toMatchObject({ last_checked: '2020-01-01', status: 'closed', check_page_hash: null });
    // The same changed page is read by the AI again next time. A suggestion is never reused.
    await harness.run();
    expect(harness.model).toHaveBeenCalledTimes(2);
    expect(harness.row().last_checked).toBe('2020-01-01');
  });

  it('forgets the stored page after a result that is not a confirmation', async () => {
    const harness = checker();
    await harness.run();
    expect(harness.row().check_page_hash).not.toBeNull();
    harness.setPage(page('open'));
    harness.answer('open');
    expect(await harness.run()).toMatchObject({ suggested: 1 });
    expect(harness.row()).toMatchObject({ check_page_hash: null, check_page_status: null, check_page_evidence: null, check_model_read_at: null });
  });

  it('does not remember an unclear answer', async () => {
    const harness = checker();
    harness.answer('closed', 0.4);
    expect(await harness.run()).toMatchObject({ uncertain: 1 });
    expect(harness.row().check_page_hash).toBeNull();
    await harness.run();
    expect(harness.model).toHaveBeenCalledTimes(2);
  });

  it('keeps confirming unchanged pages while the AI service is down', async () => {
    const harness = checker();
    await harness.run();
    harness.model.mockRejectedValue(Object.assign(new Error('529 overloaded'), { status: 529 }));
    expect(await harness.run()).toMatchObject({ confirmed: 1, service_problem: 0 });
    harness.setPage(page('closed', 'New text. '));
    expect(await harness.run()).toMatchObject({ confirmed: 0, service_problem: 1, service_reason: 'ai_unavailable' });
    // The stored page is kept, so the old page text would still match after the outage.
    expect(harness.row().check_page_hash).not.toBeNull();
  });

  it('still fails a page that cannot be read, even when a confirmation is stored', async () => {
    const harness = checker();
    await harness.run();
    harness.setPage('<html><body>Loading</body></html>');
    expect(await harness.run()).toMatchObject({ insufficient_content: 1, confirmed: 0 });
    expect(harness.model).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// An answer whose quote is not on the page (December 2026)
// ---------------------------------------------------------------------------

describe('waitlist checker: a quote that is not on the page', () => {
  it('does not use the answer, and records what the AI said', async () => {
    const harness = checker();
    harness.answer('open', 0.9, 'The waiting list   is now open to everyone.');
    expect(await harness.run()).toMatchObject({ uncertain: 1, suggested: 0, confirmed: 0 });
    expect(harness.checks()[0]).toMatchObject({
      action: 'uncertain', reason: 'quote_not_found', detected_status: 'unknown', confidence: 0,
      evidence: '', evidence_verified: false,
      error: 'The AI answered open (confidence 0.90), but its quote is not in the page text: "The waiting list is now open to everyone."',
    });
    // Nothing else changes: no suggestion, no new date, no stored page.
    expect(harness.database.tables.waitlist_status_suggestions).toHaveLength(0);
    expect(harness.row()).toMatchObject({ status: 'closed', last_checked: '2020-01-01', check_page_hash: null });
  });

  it('records it even when the AI agrees with the recorded status', async () => {
    const harness = checker();
    harness.answer('closed', 0.95, 'All waiting lists are closed.');
    expect(await harness.run()).toMatchObject({ uncertain: 1, confirmed: 0 });
    expect(harness.checks()[0]).toMatchObject({ action: 'uncertain', reason: 'quote_not_found' });
    expect(harness.row().last_checked).toBe('2020-01-01');
  });

  it('gives no reason when the AI itself says the page does not say', async () => {
    const harness = checker();
    harness.answer('unknown', 0.2, '');
    expect(await harness.run()).toMatchObject({ uncertain: 1 });
    expect(harness.checks()[0]).not.toHaveProperty('reason');
    expect(harness.checks()[0]).not.toHaveProperty('error');
  });

  it('writes a short, plain log text', () => {
    expect(quoteNotFoundMessage('closed', 0.95, 'x'.repeat(300))).toBe(
      `The AI answered closed (confidence 0.95), but its quote is not in the page text: "${'x'.repeat(200)}..."`,
    );
    expect(quoteNotFoundMessage('open', 2, '')).toBe('The AI answered open (confidence 1.00) and gave no quote.');
    expect(quoteNotFoundMessage('<b>open</b>\n', Number.NaN, ' a\n b ')).toBe(
      'The AI answered bopenb (confidence 0.00), but its quote is not in the page text: "a b"',
    );
    expect(CHECK_REASON_LABELS.quote_not_found).toMatch(/quote is not in the page text/);
  });

  it('confirms a page whose words are split by styling tags, which used to fail', async () => {
    const harness = checker();
    harness.setPage(`<html><body><h2><span>Appl</span><span>ications are&#160;</span><b>closed</b>.</h2><p>${
      'Please contact the housing authority for information about this waiting list and application requirements. '.repeat(5)
    }</p></body></html>`);
    harness.answer('closed', 0.95, 'Applications are closed.');
    expect(await harness.run()).toMatchObject({ confirmed: 1, uncertain: 0 });
    expect(harness.checks()[0]).toMatchObject({ action: 'confirmed', evidence: 'Applications are closed.', evidence_verified: true });
  });
});

// ---------------------------------------------------------------------------
// What the AI is told (wrong suggestions that kept coming back, December 2026)
// ---------------------------------------------------------------------------

describe('what the AI is told', () => {
  it("gives today's date in Pacific time, not UTC", () => {
    expect(waitlistToday(new Date('2026-12-25T03:00:00Z'))).toBe('2026-12-24 (Thursday, December 24, 2026)');
    expect(waitlistToday(new Date('2026-12-25T08:00:00Z'))).toBe('2026-12-25 (Friday, December 25, 2026)');
    expect(waitlistToday(new Date('2026-07-01T06:59:00Z'))).toBe('2026-06-30 (Tuesday, June 30, 2026)');
  });

  it('puts the date first, then the list to judge, then the page', () => {
    const message = waitlistClassifierMessage(list, 'Waitlists Open: February 2, 2026', new Date('2026-12-24T20:00:00Z'));
    expect(message.split('\n')).toEqual([
      "Today's date: 2026-12-24 (Thursday, December 24, 2026)",
      'Waiting list to verify: "Example Housing" — program: "Housing Choice Voucher"',
      '',
      'Page text:',
      'Waitlists Open: February 2, 2026',
    ]);
    expect(waitlistClassifierMessage({ ...list, program_name: null }, 'x')).toContain('Waiting list to verify: "Example Housing"\n');
  });

  it('defines the status by whether a new person can apply today', () => {
    expect(WAITLIST_CLASSIFIER_SYSTEM).toMatch(/whether a new applicant can get on THAT waiting list today/);
    expect(WAITLIST_CLASSIFIER_SYSTEM).toMatch(/Compare every date on the page with today's date/);
    expect(WAITLIST_CLASSIFIER_SYSTEM).toMatch(/opening date that has passed means the list has opened/);
    expect(WAITLIST_CLASSIFIER_SYSTEM).toMatch(/window whose end date has passed is closed/);
    expect(WAITLIST_CLASSIFIER_SYSTEM).toMatch(/pause in handing out vouchers[\s\S]+does not make the list closed or limited/);
    // A preference in list order is not a limit on who may apply.
    expect(WAITLIST_CLASSIFIER_SYSTEM).toMatch(/A preference only changes the order of the list[\s\S]+the list is open, not limited/);
    expect(WAITLIST_CLASSIFIER_SYSTEM).toMatch(/Answer limited only when the page says that only some people may apply/);
    expect(WAITLIST_CLASSIFIER_SYSTEM).not.toMatch(/only a preference group/);
    // The quote must be findable on the page, so it must be one piece, copied exactly.
    expect(WAITLIST_CLASSIFIER_SYSTEM).toMatch(/one continuous piece of the page text, copied character for character/);
    expect(WAITLIST_CLASSIFIER_SYSTEM).toMatch(/Do not join text from two places/);
  });

  it('sends those instructions and the date with every AI read', async () => {
    const harness = checker();
    await harness.run();
    const request = harness.model.mock.calls[0][0] as { system: string; messages: { role: string; content: string }[] };
    expect(request.system).toBe(WAITLIST_CLASSIFIER_SYSTEM);
    expect(request.messages).toHaveLength(1);
    expect(request.messages[0].content).toMatch(/^Today's date: \d{4}-\d{2}-\d{2} \([A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}, \d{4}\)\nWaiting list to verify: "Example Housing" — program: "Housing Choice Voucher"\n\nPage text:\nApplications are closed\./);
  });
});

// ---------------------------------------------------------------------------
// A rejected suggestion is not suggested again for the same page
// ---------------------------------------------------------------------------

describe('a rejected suggestion', () => {
  const suggestions = (harness: ReturnType<typeof checker>) => harness.database.tables.waitlist_status_suggestions;
  const reject = (harness: ReturnType<typeof checker>) =>
    Object.assign(suggestions(harness)[0], { status: 'rejected', reviewed_at: new Date().toISOString() });
  async function suggestedOpen() {
    const harness = checker();
    harness.setPage(page('open'));
    harness.answer('open');
    expect(await harness.run()).toMatchObject({ suggested: 1 });
    return harness;
  }

  it('matches only the same page, the same recorded status and the same suggested status', () => {
    const rejected = { previous_status: 'closed', suggested_status: 'open', page_hash: 'abc' };
    expect(wasRejectedForSamePage(rejected, 'abc', 'closed', 'open')).toBe(true);
    expect(wasRejectedForSamePage(rejected, 'other', 'closed', 'open')).toBe(false);
    expect(wasRejectedForSamePage(rejected, 'abc', 'limited', 'open')).toBe(false);
    expect(wasRejectedForSamePage(rejected, 'abc', 'closed', 'limited')).toBe(false);
    expect(wasRejectedForSamePage({ ...rejected, page_hash: null }, 'abc', 'closed', 'open')).toBe(false);
    expect(wasRejectedForSamePage({ ...rejected, page_hash: '' }, '', 'closed', 'open')).toBe(false);
    expect(wasRejectedForSamePage(null, 'abc', 'closed', 'open')).toBe(false);
  });

  it('stores the page hash with a new suggestion', async () => {
    const harness = await suggestedOpen();
    expect(suggestions(harness)).toHaveLength(1);
    expect(suggestions(harness)[0]).toMatchObject({
      previous_status: 'closed', suggested_status: 'open', page_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it('is not suggested again while the page says the same thing', async () => {
    const harness = await suggestedOpen();
    reject(harness);
    expect(await harness.run()).toMatchObject({ suggested: 0, uncertain: 1, confirmed: 0 });
    expect(suggestions(harness)).toHaveLength(1);
    expect(suggestions(harness)[0].status).toBe('rejected');
    expect(harness.checks()[1]).toMatchObject({ action: 'uncertain', reason: 'rejected_before', detected_status: 'open' });
    // The recorded status and its date stay as they were.
    expect(harness.row()).toMatchObject({ status: 'closed', last_checked: '2020-01-01' });
  });

  it('is suggested again when the page text changes', async () => {
    const harness = await suggestedOpen();
    reject(harness);
    harness.setPage(page('open', 'Apply online from Monday. '));
    expect(await harness.run()).toMatchObject({ suggested: 1 });
    expect(suggestions(harness)).toHaveLength(2);
    expect(suggestions(harness)[1].page_hash).not.toBe(suggestions(harness)[0].page_hash);
  });

  it('is suggested again when the recorded status changed since the rejection', async () => {
    const harness = await suggestedOpen();
    reject(harness);
    harness.row().status = 'limited'; // an admin edited the waitlist
    expect(await harness.run()).toMatchObject({ suggested: 1 });
    expect(suggestions(harness)[1]).toMatchObject({ previous_status: 'limited', suggested_status: 'open' });
  });

  it('does not stop a different suggestion for the same page', async () => {
    const harness = await suggestedOpen();
    reject(harness);
    harness.answer('limited', 0.9, 'Applications are open.');
    expect(await harness.run()).toMatchObject({ suggested: 1 });
    expect(suggestions(harness)[1]).toMatchObject({ suggested_status: 'limited' });
  });

  it('does not match a rejection from before the page hash was stored', async () => {
    const harness = await suggestedOpen();
    Object.assign(reject(harness), { page_hash: null });
    expect(await harness.run()).toMatchObject({ suggested: 1 });
    expect(suggestions(harness)).toHaveLength(2);
  });

  it('keeps the page hash of a waiting suggestion up to date', async () => {
    const harness = await suggestedOpen();
    const first = suggestions(harness)[0].page_hash;
    // The database gives a new row its id and the status 'pending'. The test database does not.
    Object.assign(suggestions(harness)[0], { id: 's1', status: 'pending' });
    harness.setPage(page('open', 'New office hours. '));
    expect(await harness.run()).toMatchObject({ suggested: 1 });
    expect(suggestions(harness)).toHaveLength(1);
    expect(suggestions(harness)[0].page_hash).not.toBe(first);
  });
});
