// The daily health check: what counts as a problem, what the email says, and
// the Edge Function that sends ONE email only when something is wrong.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fakeDatabase, loadEdgeHandler } from './edgeHandlerHarness';
import {
  AI_PAUSE_MINUTES,
  HEALTH_WINDOW_HOURS,
  NEW_FAILURE_MIN_LISTINGS,
  NEW_FAILURE_SHARE_ALERT,
  RESOURCE_FINDING_MAX_AGE_DAYS,
  WAITLIST_SUGGESTION_MAX_AGE_DAYS,
  aiPauseReason,
  buildCheckerHealthEmail,
  checkerHealthSummaryLines,
  evaluateCheckerHealth,
  scheduledRunPause,
  type CheckerHealthReport,
} from '../../supabase/functions/_shared/checkerHealth.ts';
import { AI_SERVICE_REASONS } from '../../supabase/functions/_shared/checkFailureReasons.ts';

const NOW = Date.parse('2026-12-24T15:20:00.000Z');
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

type Overrides = {
  waitlist?: Partial<CheckerHealthReport['waitlist']>;
  resource?: Partial<CheckerHealthReport['resource']>;
  schedules?: CheckerHealthReport['schedules'];
  review?: Partial<CheckerHealthReport['review']>;
  ai_problem?: CheckerHealthReport['ai_problem'];
};
/** A normal day: checks work, a few known pages block robots, nothing waits too long. */
function report(overrides: Overrides = {}): CheckerHealthReport {
  return {
    generated_at: ago(0), window_hours: 24,
    waitlist: {
      ok: 60, failed: 8, service_problems: 0, reused: 40, by_reason: { confirmed: 59, suggested: 1, page_blocked: 8 },
      last_ok_at: ago(0.2), last_attempt_at: ago(0.1), listings_ok: 60, listings_newly_failed: 0, monitored: 68,
      ...overrides.waitlist,
    },
    resource: {
      ok: 12, failed: 2, service_problems: 0, reused: 5, by_reason: { unchanged: 11, changed: 1, page_blocked: 2 },
      last_ok_at: ago(0.5), last_attempt_at: ago(0.5), listings_ok: 12, listings_newly_failed: 0, overdue: 0,
      ...overrides.resource,
    },
    schedules: overrides.schedules ?? {
      available: true,
      jobs: [
        { name: 'check-waitlist-status', exists: true, active: true, schedule: '*/15 * * * *' },
        { name: 'check-resource-sources', exists: true, active: true, schedule: '7,37 * * * *' },
        { name: 'checker-health', exists: true, active: true, schedule: '20 15 * * *' },
      ],
    },
    review: {
      waitlist_suggestions: { pending: 1, oldest_at: ago(5) }, resource_findings: { pending: 2, oldest_at: ago(48) },
      page_still_matches: 4, hand_check_resources: 3, hand_check_waitlists: 2,
      ...overrides.review,
    },
    ai_problem: overrides.ai_problem ?? null,
  };
}
const codes = (value: CheckerHealthReport) => evaluateCheckerHealth(value, NOW).map((problem) => problem.code);

describe('what counts as a problem', () => {
  it('finds nothing on a normal day, even with known blocked pages and items waiting a short time', () => {
    expect(codes(report())).toEqual([]);
  });

  it('documents its thresholds as constants', () => {
    expect([HEALTH_WINDOW_HOURS, NEW_FAILURE_SHARE_ALERT, NEW_FAILURE_MIN_LISTINGS, WAITLIST_SUGGESTION_MAX_AGE_DAYS, RESOURCE_FINDING_MAX_AGE_DAYS])
      .toEqual([24, 0.5, 5, 2, 7]);
  });

  it('always reports an AI service problem and says clearly when the account has no credit', () => {
    const problems = evaluateCheckerHealth(report({ ai_problem: { reason: 'ai_no_credit', last_at: ago(3), count: 4, recovered: false } }), NOW);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ code: 'ai_no_credit', title: 'The AI account has no credit.' });
    expect(problems[0].detail).toBe('This happened 4 times in the last 24 hours. No check has worked with the AI since then. Checks that need the AI are waiting.');
    expect(problems[0].action).toContain('Add credit');
  });

  it('reports an AI problem that is already over, and says that checks work again', () => {
    const problems = evaluateCheckerHealth(report({ ai_problem: { reason: 'ai_unavailable', last_at: ago(10), count: 1, recovered: true } }), NOW);
    expect(problems.map((problem) => problem.code)).toEqual(['ai_unavailable']);
    expect(problems[0].detail).toBe('This happened 1 time in the last 24 hours. Checks worked again after the last problem.');
  });

  it('has advice for every AI reason', () => {
    for (const reason of AI_SERVICE_REASONS) {
      const [problem] = evaluateCheckerHealth(report({ ai_problem: { reason, last_at: ago(1), count: 1, recovered: false } }), NOW);
      expect(problem.action, reason).not.toBe('Check the Anthropic console.');
      expect(AI_PAUSE_MINUTES[reason], reason).toBeGreaterThan(0);
    }
  });

  it('reports no successful waitlist check in the window', () => {
    expect(codes(report({ waitlist: { ok: 0, listings_ok: 0, failed: 30 } }))).toEqual(['no_waitlist_success']);
    // Nothing is monitored: silence is correct.
    expect(codes(report({ waitlist: { ok: 0, listings_ok: 0, failed: 0, monitored: 0 } }))).toEqual([]);
  });

  it('reports no successful resource check only when listings are overdue', () => {
    // Resources are checked every 14 or 30 days. A quiet day is normal.
    expect(codes(report({ resource: { ok: 0, listings_ok: 0, failed: 0, overdue: 0 } }))).toEqual([]);
    expect(codes(report({ resource: { ok: 0, listings_ok: 0, failed: 0, overdue: 9 } }))).toEqual(['no_resource_success']);
  });

  it('reports a schedule that is switched off or missing', () => {
    const off = report();
    off.schedules.jobs[1].active = false;
    expect(evaluateCheckerHealth(off, NOW)).toEqual([expect.objectContaining({
      code: 'schedule_off:check-resource-sources', title: 'The resource checker schedule is switched off.',
    })]);
    const missing = report();
    missing.schedules.jobs = missing.schedules.jobs.filter((job) => job.name !== 'check-waitlist-status');
    expect(evaluateCheckerHealth(missing, NOW)[0]).toMatchObject({
      code: 'schedule_off:check-waitlist-status', title: 'The waitlist checker schedule is missing.',
    });
  });

  it('does not guess about schedules when their status cannot be read', () => {
    expect(codes(report({ schedules: { available: false, jobs: [] } }))).toEqual([]);
  });

  it('reports when many pages start to fail at once, but not known blocked pages', () => {
    // 65% of attempts fail every day because of known blocked pages: no alert.
    expect(codes(report({ waitlist: { ok: 35, failed: 65, listings_ok: 35, listings_newly_failed: 0 } }))).toEqual([]);
    // Half of the listings tried today worked before and fail now: alert.
    const problems = evaluateCheckerHealth(report({
      waitlist: { ok: 10, failed: 30, listings_ok: 10, listings_newly_failed: 10, by_reason: { confirmed: 10, page_timeout: 25, page_blocked: 5 } },
    }), NOW);
    expect(problems.map((problem) => problem.code)).toEqual(['waitlist_new_failures']);
    expect(problems[0].detail).toBe('10 of 20 waitlist pages tried in the last 24 hours could not be read, and they worked before. Most common reason: The website took too long to answer.');
    expect(codes(report({ resource: { listings_ok: 2, listings_newly_failed: 4 } }))).toEqual(['resource_new_failures']);
    // Just under half, or too few listings to judge: no alert.
    expect(codes(report({ waitlist: { listings_ok: 11, listings_newly_failed: 10 } }))).toEqual([]);
    expect(codes(report({ resource: { listings_ok: 1, listings_newly_failed: 3 } }))).toEqual([]);
  });

  it('reports review items that waited too long', () => {
    expect(codes(report({ review: { waitlist_suggestions: { pending: 2, oldest_at: ago(47) } } }))).toEqual([]);
    const waitlist = evaluateCheckerHealth(report({ review: { waitlist_suggestions: { pending: 2, oldest_at: ago(73) } } }), NOW);
    expect(waitlist).toEqual([expect.objectContaining({
      code: 'old_waitlist_suggestion', title: 'A possible waitlist status change has waited 3 days for review.', detail: '2 waitlist changes are waiting.',
    })]);
    expect(codes(report({ review: { resource_findings: { pending: 1, oldest_at: ago(6.9 * 24) } } }))).toEqual([]);
    expect(codes(report({ review: { resource_findings: { pending: 1, oldest_at: ago(7 * 24 + 1) } } }))).toEqual(['old_resource_finding']);
    // An old date with nothing pending is not a problem.
    expect(codes(report({ review: { resource_findings: { pending: 0, oldest_at: ago(900) } } }))).toEqual([]);
  });

  it('lists several problems at once, the AI problem first', () => {
    const value = report({
      ai_problem: { reason: 'ai_no_credit', last_at: ago(1), count: 9, recovered: false },
      waitlist: { ok: 0, listings_ok: 0 }, resource: { ok: 0, listings_ok: 0, overdue: 40 },
    });
    expect(codes(value)).toEqual(['ai_no_credit', 'no_waitlist_success', 'no_resource_success']);
  });
});

describe('the alert email', () => {
  const problemReport = report({
    ai_problem: { reason: 'ai_no_credit', last_at: ago(1), count: 9, recovered: false },
    waitlist: { ok: 0, listings_ok: 0, failed: 0, service_problems: 9 },
  });

  it('is plain text with the problem, what to do, the numbers and the admin link', () => {
    const problems = evaluateCheckerHealth(problemReport, NOW);
    const email = buildCheckerHealthEmail(problemReport, problems, 'https://app.example/');
    expect(email.subject).toBe('Housing Navigator: 2 checker problems need attention');
    expect(email.text).toContain('1. The AI account has no credit.');
    expect(email.text).toContain('What to do: Add credit in the Anthropic console (Billing).');
    expect(email.text).toContain('2. No waitlist check worked in the last 24 hours.');
    expect(email.text).toContain('Waitlist checks: 0 worked, 0 could not read the page, 9 AI problems.');
    expect(email.text).toContain('Schedules: waitlist checker on, resource checker on, daily health check on.');
    expect(email.text).toContain('Waiting for you: 1 waitlist change, 2 resource changes, 4 under "Page still matches", 5 to check by hand.');
    expect(email.text).toContain('Admin: https://app.example/admin');
    expect(email.text).not.toMatch(/<[a-z]/i);
  });

  it('puts a single problem in the subject', () => {
    const single = report({ ai_problem: { reason: 'ai_no_credit', last_at: ago(1), count: 1, recovered: true } });
    expect(buildCheckerHealthEmail(single, evaluateCheckerHealth(single, NOW), 'https://app.example').subject)
      .toBe('Housing Navigator: The AI account has no credit');
  });

  it('can be sent as a test when nothing is wrong', () => {
    const email = buildCheckerHealthEmail(report(), [], 'https://app.example', true);
    expect(email.subject).toBe('Housing Navigator: health check test');
    expect(email.text).toContain('This is a test of the daily health check email.');
    expect(email.text).toContain('The daily health check found no problems.');
  });

  it('uses short plain sentences and never says "verified"', () => {
    const everything = report({
      ai_problem: { reason: 'ai_auth', last_at: ago(1), count: 2, recovered: false },
      waitlist: { ok: 0, listings_ok: 0, listings_newly_failed: 9 }, resource: { ok: 0, listings_ok: 0, listings_newly_failed: 9, overdue: 3 },
      review: { waitlist_suggestions: { pending: 1, oldest_at: ago(100) }, resource_findings: { pending: 1, oldest_at: ago(400) } },
    });
    everything.schedules.jobs[0].active = false;
    const problems = evaluateCheckerHealth(everything, NOW);
    expect(problems.length).toBeGreaterThanOrEqual(7);
    const text = buildCheckerHealthEmail(everything, problems, 'https://app.example').text;
    expect(text).not.toMatch(/verif/i);
    for (const sentence of text.split(/(?<=[.!?])\s+|\n/).filter(Boolean)) {
      expect(sentence.split(/\s+/).length, sentence).toBeLessThanOrEqual(30);
    }
    expect(checkerHealthSummaryLines(everything)).toHaveLength(4);
  });
});

describe('waiting after an AI service problem', () => {
  it('waits longer for problems that need the owner', () => {
    const at = (minutes: number) => ({ occurred_at: new Date(NOW - minutes * 60_000).toISOString() });
    expect(aiPauseReason({ reason: 'ai_no_credit', ...at(54) }, NOW)).toBe('ai_no_credit');
    expect(aiPauseReason({ reason: 'ai_no_credit', ...at(55) }, NOW)).toBeNull();
    expect(aiPauseReason({ reason: 'ai_rate_limited', ...at(24) }, NOW)).toBe('ai_rate_limited');
    expect(aiPauseReason({ reason: 'ai_rate_limited', ...at(25) }, NOW)).toBeNull();
  });

  it('does not wait on missing, unknown, broken or future records', () => {
    for (const last of [null, undefined, {}, { reason: 'page_blocked', occurred_at: ago(0.1) }, { reason: 'ai_auth', occurred_at: 'x' },
      { reason: 'ai_auth', occurred_at: ago(-1) }, { reason: 'ai_auth' }]) {
      expect(aiPauseReason(last as never, NOW)).toBeNull();
    }
  });

  it('never stops the checkers when the database cannot answer', async () => {
    const recent = { reason: 'ai_no_credit', occurred_at: ago(0.1) };
    expect(await scheduledRunPause({ rpc: async () => ({ data: recent, error: null }) }, NOW)).toBe('ai_no_credit');
    expect(await scheduledRunPause({ rpc: async () => ({ data: recent, error: { message: 'missing function' } }) }, NOW)).toBeNull();
    expect(await scheduledRunPause({ rpc: async () => { throw new Error('network'); } }, NOW)).toBeNull();
    expect(await scheduledRunPause({ rpc: async () => ({ data: null, error: null }) }, NOW)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The Edge Function
// ---------------------------------------------------------------------------

const SECRET = 'fake-internal-secret-for-handler-tests';
const MAIL_URL = 'https://api.resend.com/emails';
const liveReport = (overrides: Overrides = {}) => {
  // The function uses the real clock, so dates are relative to now.
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const value = report(overrides);
  value.review.waitlist_suggestions.oldest_at = hoursAgo(5);
  value.review.resource_findings.oldest_at = hoursAgo(48);
  return value;
};
const noCredit = { reason: 'ai_no_credit', last_at: ago(1), count: 3, recovered: false };

function health(data: unknown, options: { env?: Record<string, string | undefined>; mailStatus?: number; rpcError?: boolean } = {}) {
  const database = fakeDatabase();
  database.rpcResults.checker_health_report = options.rpcError ? { data: null, error: { message: 'boom' } } : { data, error: null };
  return loadEdgeHandler('checker-health', {
    database,
    env: {
      RESEND_API_KEY: 'fake-resend-key', RESEND_FROM: 'Housing Navigator <sender@mail.example>',
      ADMIN_ALERT_EMAIL: 'owner@inbox.example', ...options.env,
    },
    fetch: async (input) => {
      if (String(input) !== MAIL_URL) throw new Error('Unexpected request');
      return new Response('{"id":"provider-response-body"}', { status: options.mailStatus ?? 200 });
    },
  });
}
const call = (body: unknown = { source: 'cron' }, headers: Record<string, string> = { 'x-internal-secret': SECRET }, method = 'POST') =>
  new Request('https://edge.example/checker-health', {
    method, headers: { 'content-type': 'application/json', ...headers }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });
const mails = (harness: ReturnType<typeof health>) =>
  harness.fetch.mock.calls.map(([, init]) => JSON.parse(String(init!.body)) as Record<string, string>);

describe('checker-health Edge Function', () => {
  it.each([
    ['no secret', {}],
    ['a wrong secret', { 'x-internal-secret': `${SECRET}-wrong` }],
    ['an admin sign-in instead of the secret', { authorization: 'Bearer fake-admin-jwt' }],
  ])('refuses a call with %s before reading anything', async (_label, headers) => {
    const harness = health(liveReport({ ai_problem: noCredit }));
    expect((await harness.handler(call({}, headers))).status).toBe(401);
    expect(harness.database.client.rpc).not.toHaveBeenCalled();
    expect(harness.fetch).not.toHaveBeenCalled();
  });

  it('accepts only POST and needs its configuration', async () => {
    expect((await health(liveReport()).handler(call({}, { 'x-internal-secret': SECRET }, 'GET'))).status).toBe(405);
    const unconfigured = health(liveReport(), { env: { INTERNAL_TRIGGER_SECRET: undefined } });
    expect((await unconfigured.handler(call())).status).toBe(503);
    expect(unconfigured.database.client.rpc).not.toHaveBeenCalled();
  });

  it('sends no email when everything is fine', async () => {
    const harness = health(liveReport());
    const response = await harness.handler(call());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ healthy: true, emailed: false, problems: [] });
    expect(harness.database.client.rpc.mock.calls).toEqual([['checker_health_report', { p_hours: 24 }]]);
    expect(harness.fetch).not.toHaveBeenCalled();
    expect(harness.console.warn).not.toHaveBeenCalled();
  });

  it('sends ONE plain email to the configured address when something is wrong', async () => {
    const harness = health(liveReport({ ai_problem: noCredit, waitlist: { ok: 0, listings_ok: 0 } }));
    const response = await harness.handler(call());
    expect(await response.json()).toEqual({ healthy: false, emailed: true, problems: ['ai_no_credit', 'no_waitlist_success'] });
    expect(harness.fetch).toHaveBeenCalledOnce();
    expect(harness.fetch.mock.calls[0][0]).toBe(MAIL_URL);
    const [mail] = mails(harness);
    expect(Object.keys(mail).sort()).toEqual(['from', 'subject', 'text', 'to']);
    expect(mail).toMatchObject({
      to: 'owner@inbox.example', from: 'Housing Navigator <sender@mail.example>',
      subject: 'Housing Navigator: 2 checker problems need attention',
    });
    expect(mail.text).toContain('The AI account has no credit.');
    expect(mail.text).toContain('Admin: https://app.example/admin');
  });

  it('logs a warning and returns without error when ADMIN_ALERT_EMAIL is missing', async () => {
    for (const value of [undefined, '', '   ', 'not-an-address', 'one@inbox.example, two@inbox.example']) {
      const harness = health(liveReport({ ai_problem: noCredit }), { env: { ADMIN_ALERT_EMAIL: value } });
      const response = await harness.handler(call());
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ healthy: false, emailed: false, problems: ['ai_no_credit'], skipped: 'ADMIN_ALERT_EMAIL is not set' });
      expect(harness.fetch).not.toHaveBeenCalled();
      expect(harness.console.warn).toHaveBeenCalledOnce();
      expect(String(harness.console.warn.mock.calls[0][0])).toContain('ADMIN_ALERT_EMAIL');
    }
  });

  it('logs a warning and sends nothing when the mail secrets are missing', async () => {
    for (const name of ['RESEND_API_KEY', 'RESEND_FROM']) {
      const harness = health(liveReport({ ai_problem: noCredit }), { env: { [name]: undefined } });
      const response = await harness.handler(call());
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ emailed: false, skipped: `${name} is not set` });
      expect(harness.fetch).not.toHaveBeenCalled();
      expect(harness.console.warn).toHaveBeenCalledOnce();
    }
  });

  it('sends a test email on request even when everything is fine', async () => {
    const harness = health(liveReport());
    expect(await (await harness.handler(call({ source: 'cron', test: true }))).json()).toEqual({ healthy: true, emailed: true, problems: [] });
    expect(mails(harness)[0].subject).toBe('Housing Navigator: health check test');
    // Only the exact boolean asks for a test.
    const normal = health(liveReport());
    await normal.handler(call({ test: 'true' }));
    expect(normal.fetch).not.toHaveBeenCalled();
  });

  it('reports a mail failure without logging the key, the address or the provider answer', async () => {
    const harness = health(liveReport({ ai_problem: noCredit }), { mailStatus: 422 });
    const response = await harness.handler(call());
    expect(response.status).toBe(502);
    const logged = JSON.stringify([harness.console.error.mock.calls, harness.console.warn.mock.calls, harness.console.log.mock.calls, await response.json()]);
    expect(logged).toContain('Resend HTTP 422');
    for (const secret of ['fake-resend-key', 'owner@inbox.example', 'provider-response-body', SECRET]) expect(logged).not.toContain(secret);
  });

  it('fails clearly when the report cannot be read', async () => {
    for (const harness of [health(null, { rpcError: true }), health(null), health('text')]) {
      expect((await harness.handler(call())).status).toBe(500);
      expect(harness.fetch).not.toHaveBeenCalled();
    }
  });

  it('contains no email address, project URL or key', () => {
    const files = [
      '../../supabase/functions/checker-health/index.ts', '../../supabase/functions/_shared/checkerHealth.ts',
      '../../supabase/functions/_shared/checkFailureReasons.ts', '../../supabase/functions/_shared/waitlistPageReuse.ts',
      '../../supabase/functions/_shared/internalSecret.ts', '../../supabase/migrations/0032_checker_health.sql',
      '../../docs/CHECKER_HEALTH.md', '../admin/handChecks.ts', '../admin/components/HandCheckList.tsx',
      '../../supabase/functions/_shared/waitlistClassifierPrompt.ts', '../../supabase/migrations/0035_suggestion_page_hash.sql',
      '../../supabase/functions/_shared/waitlistPageText.ts',
    ];
    for (const file of files) {
      const text = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(text, file).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
      expect(text, file).not.toMatch(/https:\/\/[a-z0-9]{12,}\.supabase\.co/);
      expect(text, file).not.toMatch(/sk-ant-|re_[A-Za-z0-9]{12,}|eyJ[A-Za-z0-9_-]{20,}/);
    }
  });
});

describe('migration 0032', () => {
  // Line endings differ between checkouts. Compare with one kind.
  const migration = readFileSync(new URL('../../supabase/migrations/0032_checker_health.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const between = (start: string, end: string) => migration.split(start)[1].split(end)[0];
  const complete = between('create or replace function public.complete_resource_source_check', 'revoke all on function public.complete_resource_source_check');
  const serviceBranch = between("if v_status='service_problem' then", 'end if;\n  if v_row.updated_at');
  const mark = between('create or replace function public.mark_listing_checked_by_hand', 'revoke all on function public.listings_to_check_by_hand');

  it('is one transaction and safe to run twice', () => {
    expect(migration).toMatch(/\nbegin;\n/);
    expect(migration.trimEnd().endsWith('commit;')).toBe(true);
    expect(migration).not.toMatch(/create table (?!if not exists)/i);
    expect(migration).not.toMatch(/create (unique )?index (?!if not exists)/i);
    expect(migration).not.toMatch(/create function /i); // every function is "create or replace"
    expect(migration).not.toMatch(/add column (?!if not exists)/i);
    expect(migration).not.toMatch(/\bdrop (table|column|function)\b/i);
  });

  it('keeps an AI service problem away from the listing', () => {
    expect(serviceBranch).toContain("v_reason !~ '^ai_'");
    expect(serviceBranch).toContain("values(p_resource_id,'service_problem',v_reason");
    expect(serviceBranch).toContain('last_attempted_at=now(),lease_until=null,lease_token=null');
    for (const column of ['failure_count', 'retry_after', 'last_status', 'last_error', 'resource_source_findings']) {
      expect(serviceBranch, column).not.toContain(column);
    }
  });

  it('keeps everything else the 0031 completion function does', () => {
    const before = readFileSync(new URL('../../supabase/migrations/0031_scheduled_resource_source_checks.sql', import.meta.url), 'utf8')
      .split('create or replace function public.complete_resource_source_check')[1].split('create or replace function public.resource_source_check_interval')[0];
    const squash = (sql: string) => sql.replace(/\s+/g, ' ');
    // Every statement after the outcome check is unchanged.
    const tail = (sql: string) => squash(sql.split("if v_status in ('changed','uncertain') and v_fingerprint is not null then")[1].split('end; $$;')[0]);
    expect(tail(complete)).toBe(tail(before));
    expect(complete).toContain("if v_status not in ('unchanged','changed','uncertain','unreadable','edit_conflict') then");
    expect(complete).not.toMatch(/update public\.resources\s/i);
    expect(migration).toMatch(/revoke all on function public\.complete_resource_source_check\(uuid,uuid,timestamptz,jsonb\) from public,anon,authenticated;\s*grant execute on function public\.complete_resource_source_check\(uuid,uuid,timestamptz,jsonb\) to service_role;/);
  });

  it('gates the admin actions and keeps the report for the service role', () => {
    for (const name of ['listings_to_check_by_hand', 'mark_listing_checked_by_hand', 'admin_checker_health']) {
      const body = migration.split(`create or replace function public.${name}`)[1].split('$$;')[0];
      expect(body, name).toContain('if not public.is_admin() then raise exception');
      expect(body, name).toContain("set search_path=''");
    }
    expect(migration).toContain('revoke all on function public.checker_health_report(integer) from public,anon,authenticated;');
    expect(migration).toContain('revoke all on function public.checker_last_ai_problem() from public,anon,authenticated;');
    expect(migration).toContain('revoke all on function public.checker_hand_check_candidates() from public,anon,authenticated;');
    expect(migration).toMatch(/revoke all on function public\.invoke_checker_health\(boolean\)\s+from public, anon, authenticated;/);
  });

  it('stamps only the date of a listing that has no pending change', () => {
    expect(mark).toContain("if v_pending then return 'pending_review'; end if;");
    expect(mark).toContain('update public.resources set last_verified=v_today where id=v_uuid;');
    expect(mark).toContain('update public.waitlists set last_checked=v_today where id=p_listing_id;');
    expect(mark.match(/update public\.(resources|waitlists) set/g)).toHaveLength(2);
    expect(mark).toContain("(now() at time zone 'America/Los_Angeles')::date");
  });

  it('schedules only its own job, through Vault, with no hard-coded URL', () => {
    expect(migration).toContain("name = 'internal_trigger_secret'");
    expect(migration).toContain("name = 'internal_checker_health_fn_url'");
    expect(migration).toContain("'x-internal-secret', secret");
    expect(migration.match(/cron\.schedule\(\s*'([a-z-]+)'/g)).toEqual(["cron.schedule(\n    'checker-health'"]);
    expect(migration).toContain("where jobname = 'checker-health'");
    expect(migration).not.toMatch(/https:\/\/[a-z0-9]+\.supabase\.co\/functions/);
    expect(migration).not.toMatch(/jobname = 'check-(waitlist-status|resource-sources)'/);
  });
});
