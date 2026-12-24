// The waitlist checker skips the AI call when the page has not changed since
// the AI last confirmed the recorded status (at most 7 days).
import { describe, expect, it } from 'vitest';
import { fakeDatabase, loadEdgeHandler } from './edgeHandlerHarness';
import {
  WAITLIST_REUSE_MAX_DAYS,
  canReuseWaitlistConfirmation,
  waitlistPageHash,
  waitlistPageStateAfterRead,
} from '../../supabase/functions/_shared/waitlistPageReuse.ts';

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
