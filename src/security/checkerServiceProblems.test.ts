// An AI service problem (no credit, bad key, rate limit, outage) must never be
// recorded as "the provider's page could not be read". These tests run the
// real Edge Function entry points against a fake database, page and AI.
import { describe, expect, it } from 'vitest';
import { fakeDatabase, loadEdgeHandler } from './edgeHandlerHarness';

const SECRET = 'fake-internal-secret-for-handler-tests';
const FAKE_KEY = 'fake-anthropic-key-for-handler-tests';
const NO_CREDIT_TEXT = 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.';
const NO_CREDIT_BODY = { type: 'error', error: { type: 'invalid_request_error', message: NO_CREDIT_TEXT } };
const publicDns = async (_host: string, type: 'A' | 'AAAA') => (type === 'A' ? ['93.184.216.34'] : []);
const sdkError = (status: number, type: string, message: string) =>
  Object.assign(new Error(`${status} ${JSON.stringify({ type: 'error', error: { type, message } })}`), {
    status, error: { type: 'error', error: { type, message } },
  });
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function post(body: unknown, auth: 'admin' | 'internal') {
  return new Request('https://edge.example/function', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(auth === 'admin' ? { authorization: 'Bearer fake-admin-jwt' } : { 'x-internal-secret': SECRET }),
    },
    body: JSON.stringify(body),
  });
}

/** Everything the function stored or logged. Used to prove that no key and no provider text leaked. */
function everythingRecorded(harness: ReturnType<typeof loadEdgeHandler>): string {
  return JSON.stringify([
    harness.database.tables,
    harness.database.client.rpc.mock.calls,
    harness.console.log.mock.calls, harness.console.warn.mock.calls, harness.console.error.mock.calls,
  ]);
}

// ---------------------------------------------------------------------------
// Waitlist checker
// ---------------------------------------------------------------------------

const OLD_CURSOR = '2026-12-01T00:00:00.000Z';
const waitlistRow = (id: string, extra: Record<string, unknown> = {}) => ({
  id, housing_authority: `Authority ${id}`, program_name: 'Housing Choice Voucher', status: 'closed',
  published: true, auto_check_enabled: true, source_url: `https://housing.example/${id}`, application_link: null,
  check_failures: 1, last_auto_check_at: OLD_CURSOR, last_checked: '2020-01-01',
  ...extra,
});
const waitlistPage = `<html><body><p>Applications are closed.</p><p>${
  'Please contact the housing authority for information about this waiting list and application requirements. '.repeat(5)
}</p></body></html>`;

function waitlistChecker(rows: Array<Record<string, unknown>>, options: {
  env?: Record<string, string | undefined>; fetch?: typeof fetch;
} = {}) {
  const database = fakeDatabase({
    admin_users: [{ user_id: 'admin-1' }], waitlists: rows,
    waitlist_status_suggestions: [], waitlist_status_checks: [], profiles: [],
  });
  const harness = loadEdgeHandler('check-waitlist-status', {
    database, resolveDns: publicDns, env: options.env,
    fetch: options.fetch ?? (async () => new Response(waitlistPage)),
  });
  harness.model.mockResolvedValue({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify({ status: 'closed', confidence: 0.95, evidence: 'Applications are closed.' }) }],
  });
  return harness;
}

describe('waitlist checker: AI service problems', () => {
  it('records "no credit" as a service problem and does not blame the waitlist', async () => {
    const harness = waitlistChecker([waitlistRow('a')]);
    harness.model.mockRejectedValue(sdkError(400, 'invalid_request_error', NO_CREDIT_TEXT));
    const response = await harness.handler(post({ waitlist_id: 'a' }, 'admin'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      checked: 1, service_problem: 1, service_reason: 'ai_no_credit', failed: 0, confirmed: 0, uncertain: 0,
    });
    expect(harness.database.tables.waitlist_status_checks).toEqual([expect.objectContaining({
      waitlist_id: 'a', action: 'service_problem', reason: 'ai_no_credit', error: 'The AI account has no credit (HTTP 400).',
    })]);
    // No failure count, no delay before the next try, no public date, no status change.
    expect(harness.database.tables.waitlists[0]).toMatchObject({
      check_failures: 1, last_auto_check_at: OLD_CURSOR, last_checked: '2020-01-01', status: 'closed',
    });
    expect(harness.database.tables.waitlist_status_suggestions).toEqual([]);
  });

  it.each([
    [401, 'authentication_error', 'ai_auth'],
    [404, 'not_found_error', 'ai_model_not_found'],
    [429, 'rate_limit_error', 'ai_rate_limited'],
    [500, 'api_error', 'ai_unavailable'],
    [529, 'overloaded_error', 'ai_unavailable'],
  ])('gives HTTP %i (%s) the reason %s', async (status, type, reason) => {
    const harness = waitlistChecker([waitlistRow('a')]);
    harness.model.mockRejectedValue(sdkError(status, type, 'provider text that must not be stored'));
    expect(await (await harness.handler(post({ waitlist_id: 'a' }, 'admin'))).json()).toMatchObject({ service_problem: 1, service_reason: reason });
    expect(harness.database.tables.waitlist_status_checks[0]).toMatchObject({ action: 'service_problem', reason });
    expect(everythingRecorded(harness)).not.toContain('provider text');
  });

  it('treats a missing AI key as a service problem without calling the AI', async () => {
    const harness = waitlistChecker([waitlistRow('a')], { env: { ANTHROPIC_API_KEY: undefined } });
    expect(await (await harness.handler(post({ waitlist_id: 'a' }, 'admin'))).json()).toMatchObject({ service_problem: 1, service_reason: 'ai_auth' });
    expect(harness.model).not.toHaveBeenCalled();
    expect(harness.database.tables.waitlist_status_checks[0]).toMatchObject({ action: 'service_problem', reason: 'ai_auth' });
    expect(harness.database.tables.waitlists[0]).toMatchObject({ check_failures: 1, last_auto_check_at: OLD_CURSOR });
  });

  it('stops the rest of a scheduled run after the first service problem', async () => {
    const harness = waitlistChecker(['a', 'b', 'c', 'd', 'e'].map((id, index) =>
      waitlistRow(id, { last_auto_check_at: `2026-12-0${index + 1}T00:00:00.000Z`, check_failures: 0 })));
    harness.model.mockRejectedValue(sdkError(400, 'invalid_request_error', NO_CREDIT_TEXT));
    const body = await (await harness.handler(post({ source: 'cron' }, 'internal'))).json();
    expect(body).toMatchObject({ checked: 1, service_problem: 1, service_reason: 'ai_no_credit' });
    expect(harness.model).toHaveBeenCalledOnce();
    expect(harness.fetch).toHaveBeenCalledOnce();
    // One log row for the whole outage, not one per waitlist.
    expect(harness.database.tables.waitlist_status_checks).toHaveLength(1);
    expect(harness.database.tables.waitlists.map((row) => row.last_auto_check_at)).toEqual(
      [1, 2, 3, 4, 5].map((day) => `2026-12-0${day}T00:00:00.000Z`));
  });

  it('never stores or logs the key or the provider error text', async () => {
    const harness = waitlistChecker([waitlistRow('a'), waitlistRow('b')]);
    harness.model.mockRejectedValue(sdkError(400, 'invalid_request_error', NO_CREDIT_TEXT));
    const response = await harness.handler(post({ source: 'cron' }, 'internal'));
    const recorded = everythingRecorded(harness) + JSON.stringify(await response.json());
    expect(recorded).not.toContain('credit balance');
    expect(recorded).not.toContain('Plans & Billing');
    expect(recorded).not.toContain(FAKE_KEY);
  });

  it('keeps going after a failure that belongs to one waitlist, with a safe message', async () => {
    const harness = waitlistChecker([waitlistRow('a', { last_auto_check_at: null }), waitlistRow('b')]);
    harness.model.mockRejectedValueOnce(sdkError(400, 'invalid_request_error', 'prompt is too long: provider detail'));
    const body = await (await harness.handler(post({ source: 'cron' }, 'internal'))).json();
    expect(body).toMatchObject({ checked: 2, failed: 1, confirmed: 1, service_problem: 0, service_reason: null });
    expect(harness.model).toHaveBeenCalledTimes(2);
    expect(harness.database.tables.waitlist_status_checks.find((row) => row.waitlist_id === 'a')).toMatchObject({
      action: 'classify_failed', reason: 'compare_failed', error: 'The AI service rejected this request (HTTP 400).',
    });
    expect(everythingRecorded(harness)).not.toContain('provider detail');
  });

  it('still counts a page that cannot be read against the waitlist, with a page reason', async () => {
    const harness = waitlistChecker([waitlistRow('a')], { fetch: async () => new Response('Forbidden', { status: 403 }) });
    expect(await (await harness.handler(post({ waitlist_id: 'a' }, 'admin'))).json()).toMatchObject({ failed: 1, service_problem: 0 });
    expect(harness.model).not.toHaveBeenCalled();
    expect(harness.database.tables.waitlist_status_checks[0]).toMatchObject({ action: 'fetch_failed', reason: 'page_blocked' });
    expect(harness.database.tables.waitlists[0].check_failures).toBe(2);
    expect(harness.database.tables.waitlists[0].last_auto_check_at).not.toBe(OLD_CURSOR);
  });

  it('gives short or empty pages and missing links their own reasons', async () => {
    const short = waitlistChecker([waitlistRow('a')], { fetch: async () => new Response('<html><body>Loading</body></html>') });
    await short.handler(post({ waitlist_id: 'a' }, 'admin'));
    expect(short.database.tables.waitlist_status_checks[0]).toMatchObject({ action: 'insufficient_content', reason: 'page_unreadable' });
    const missing = waitlistChecker([waitlistRow('a', { source_url: null })]);
    await missing.handler(post({ waitlist_id: 'a' }, 'admin'));
    expect(missing.database.tables.waitlist_status_checks[0]).toMatchObject({ action: 'fetch_failed', reason: 'no_source' });
  });
});

describe('waitlist checker: waiting after an AI service problem', () => {
  it.each([
    ['ai_no_credit', 50], ['ai_auth', 50], ['ai_rate_limited', 20], ['ai_unavailable', 20],
  ])('a scheduled run waits after %s (%i minutes ago)', async (reason, minutes) => {
    const harness = waitlistChecker([waitlistRow('a')]);
    harness.database.rpcResults.checker_last_ai_problem = { data: { reason, occurred_at: minutesAgo(minutes) }, error: null };
    const response = await harness.handler(post({ source: 'cron' }, 'internal'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ checked: 0, paused: reason });
    expect(harness.fetch).not.toHaveBeenCalled();
    expect(harness.model).not.toHaveBeenCalled();
    expect(harness.database.queries.filter((query) => query.operation !== 'select')).toEqual([]);
  });

  it.each([['ai_no_credit', 56], ['ai_rate_limited', 26]])('a scheduled run tries again after %s (%i minutes ago)', async (reason, minutes) => {
    const harness = waitlistChecker([waitlistRow('a')]);
    harness.database.rpcResults.checker_last_ai_problem = { data: { reason, occurred_at: minutesAgo(minutes) }, error: null };
    expect(await (await harness.handler(post({ source: 'cron' }, 'internal'))).json()).toMatchObject({ checked: 1, confirmed: 1 });
  });

  it('an admin check is never held back', async () => {
    const harness = waitlistChecker([waitlistRow('a')]);
    harness.database.rpcResults.checker_last_ai_problem = { data: { reason: 'ai_no_credit', occurred_at: minutesAgo(1) }, error: null };
    expect(await (await harness.handler(post({ waitlist_id: 'a' }, 'admin'))).json()).toMatchObject({ checked: 1, confirmed: 1 });
    expect(await (await harness.handler(post({}, 'admin'))).json()).not.toHaveProperty('paused');
  });

  it('keeps working when the database function is not there yet (before migration 0032)', async () => {
    const harness = waitlistChecker([waitlistRow('a')]);
    harness.database.rpcResults.checker_last_ai_problem = { data: null, error: { message: 'function does not exist' } };
    expect(await (await harness.handler(post({ source: 'cron' }, 'internal'))).json()).toMatchObject({ checked: 1, confirmed: 1 });
    delete harness.database.rpcResults.checker_last_ai_problem; // the fake now throws for this call
    harness.database.tables.waitlists[0].last_auto_check_at = OLD_CURSOR;
    expect(await (await harness.handler(post({ source: 'cron' }, 'internal'))).json()).toMatchObject({ checked: 1 });
  });
});

// ---------------------------------------------------------------------------
// Resource checker
// ---------------------------------------------------------------------------

const RESOURCE_IDS = ['30000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002'];
const AI_URL = 'https://api.anthropic.com/v1/messages';
const resourcePage = `<html><body><main><h1>Example Rent Help</h1><p>${
  'Example Rent Help pays one month of rent for households with an eviction notice. Call the office to apply. '.repeat(4)
}</p></main></body></html>`;

function resourceChecker(options: {
  ai?: () => Response | Promise<Response>; page?: () => Response; previous?: Record<string, unknown>;
} = {}) {
  const database = fakeDatabase({
    resources: RESOURCE_IDS.map((id, index) => ({
      id, name: 'Example Rent Help', category: 'rent_assistance', description: 'Pays one month of rent.',
      who_qualifies: null, cost_details: null, public_notes: null, phone: null, application_method: null,
      referral_required: false, source_url: `https://provider.example/help-${index}`, website: null,
      updated_at: '2026-12-01T00:00:00.000Z', published: true,
    })),
    resource_service_areas: [],
    resource_source_states: options.previous ? [{ resource_id: RESOURCE_IDS[0], ...options.previous }] : [],
    admin_users: [{ user_id: 'admin-1' }],
  });
  database.rpcResults.due_resource_source_checks = { data: RESOURCE_IDS, error: null };
  database.rpcResults.claim_resource_source_check = { data: '00000000-0000-4000-8000-00000000abcd', error: null };
  database.rpcResults.complete_resource_source_check = { data: 'recorded', error: null };
  const harness = loadEdgeHandler('check-resource-sources', {
    database, resolveDns: publicDns,
    fetch: async (input) => String(input) === AI_URL
      ? (options.ai ?? (() => Response.json(NO_CREDIT_BODY, { status: 400 })))()
      : (options.page ?? (() => new Response(resourcePage)))(),
  });
  // The database answers with the status it stored. Echo the status the function sent.
  harness.database.client.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'complete_resource_source_check') {
      return { data: (args.p_result as { status: string }).status, error: null };
    }
    const result = harness.database.rpcResults[name];
    if (!result) throw new Error(`Unexpected fake RPC: ${name}`);
    return result;
  });
  return harness;
}
const completed = (harness: ReturnType<typeof resourceChecker>) =>
  harness.database.client.rpc.mock.calls.filter(([name]) => name === 'complete_resource_source_check')
    .map(([, args]) => (args as { p_resource_id: string; p_result: Record<string, unknown> }));
const aiCalls = (harness: ReturnType<typeof resourceChecker>) =>
  harness.fetch.mock.calls.filter(([url]) => String(url) === AI_URL);

describe('resource checker: AI service problems', () => {
  it('records "no credit" as a service problem, not as an unreadable page', async () => {
    const harness = resourceChecker({ previous: { failure_count: 2, last_status: 'unreadable' } });
    const response = await harness.handler(post({ resource_id: RESOURCE_IDS[0] }, 'admin'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: 'service_problem', reason: 'ai_no_credit', message: 'The AI account has no credit (HTTP 400).',
    });
    // No retry delay is sent. The database function leaves the failure count alone (database test).
    expect(completed(harness)).toEqual([{
      p_resource_id: RESOURCE_IDS[0], p_lease_token: '00000000-0000-4000-8000-00000000abcd',
      p_expected_updated_at: '2026-12-01T00:00:00.000Z',
      p_result: { status: 'service_problem', reason: 'ai_no_credit', error: 'The AI account has no credit (HTTP 400).' },
    }]);
  });

  it.each([
    [() => Response.json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, { status: 401 }), 'ai_auth'],
    [() => Response.json({ type: 'error', error: { type: 'rate_limit_error', message: 'x' } }, { status: 429 }), 'ai_rate_limited'],
    [() => new Response('upstream error', { status: 502 }), 'ai_unavailable'],
    [() => Promise.reject(new Error('network down')), 'ai_unavailable'],
  ])('gives each kind of AI failure its reason (%#)', async (ai, reason) => {
    const harness = resourceChecker({ ai });
    expect(await (await harness.handler(post({ resource_id: RESOURCE_IDS[0] }, 'admin'))).json()).toMatchObject({ status: 'service_problem', reason });
    expect(completed(harness)[0].p_result).toMatchObject({ status: 'service_problem', reason });
    expect(completed(harness)[0].p_result).not.toHaveProperty('retry_after');
  });

  it('stops the rest of a scheduled run after the first service problem', async () => {
    const harness = resourceChecker();
    const body = await (await harness.handler(post({ source: 'cron' }, 'internal'))).json();
    expect(body).toEqual({ checked: 1, results: [{ resource_id: RESOURCE_IDS[0], status: 'service_problem' }] });
    expect(aiCalls(harness)).toHaveLength(1);
    expect(completed(harness).map((call) => call.p_resource_id)).toEqual([RESOURCE_IDS[0]]);
  });

  it('never stores, returns or logs the key or the provider error text', async () => {
    const harness = resourceChecker();
    const response = await harness.handler(post({ source: 'cron' }, 'internal'));
    const recorded = everythingRecorded(harness) + JSON.stringify(await response.json());
    expect(recorded).not.toContain('credit balance');
    expect(recorded).not.toContain(FAKE_KEY);
    // The key is only ever sent to the AI service itself.
    for (const [url, init] of harness.fetch.mock.calls) {
      if (String(url) !== AI_URL) expect(JSON.stringify(init)).not.toContain(FAKE_KEY);
    }
  });

  it('still records a blocked page as unreadable, with a page reason and a delayed retry', async () => {
    const harness = resourceChecker({ page: () => new Response('Forbidden', { status: 403 }) });
    expect(await (await harness.handler(post({ resource_id: RESOURCE_IDS[0] }, 'admin'))).json()).toMatchObject({ status: 'unreadable', reason: 'page_blocked' });
    expect(aiCalls(harness)).toHaveLength(0);
    const result = completed(harness)[0].p_result;
    expect(result).toMatchObject({ status: 'unreadable', reason: 'page_blocked', error: 'The website refused our request (HTTP 403).' });
    expect(Date.parse(String(result.retry_after))).toBeGreaterThan(Date.now());
  });

  it('records a robot check page and an unusable AI answer against the listing, not as a service problem', async () => {
    const robot = resourceChecker({ page: () => new Response(`<html><body><main><p>Verify you are human. ${'Please wait. '.repeat(40)}</p></main></body></html>`) });
    await robot.handler(post({ resource_id: RESOURCE_IDS[0] }, 'admin'));
    expect(completed(robot)[0].p_result).toMatchObject({ status: 'unreadable', reason: 'page_unreadable' });
    const cutOff = resourceChecker({ ai: () => Response.json({ stop_reason: 'max_tokens', content: [] }) });
    await cutOff.handler(post({ resource_id: RESOURCE_IDS[0] }, 'admin'));
    expect(completed(cutOff)[0].p_result).toMatchObject({ status: 'unreadable', reason: 'compare_failed' });
    const rejected = resourceChecker({ ai: () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long' } }, { status: 400 }) });
    await rejected.handler(post({ resource_id: RESOURCE_IDS[0] }, 'admin'));
    expect(completed(rejected)[0].p_result).toMatchObject({ status: 'unreadable', reason: 'compare_failed' });
  });

  it('checks the second listing when the first one only has a page problem', async () => {
    let pages = 0;
    const harness = resourceChecker({
      page: () => (++pages === 1 ? new Response('Forbidden', { status: 403 }) : new Response(resourcePage)),
    });
    const body = await (await harness.handler(post({ source: 'cron' }, 'internal'))).json();
    expect(body.results.map((result: { status: string }) => result.status)).toEqual(['unreadable', 'service_problem']);
  });

  it('a scheduled run waits after a recent AI problem; an admin check does not', async () => {
    const harness = resourceChecker();
    harness.database.rpcResults.checker_last_ai_problem = { data: { reason: 'ai_no_credit', occurred_at: minutesAgo(30) }, error: null };
    expect(await (await harness.handler(post({ source: 'cron' }, 'internal'))).json()).toEqual({ checked: 0, results: [], paused: 'ai_no_credit' });
    expect(harness.fetch).not.toHaveBeenCalled();
    expect(harness.database.client.rpc.mock.calls.map(([name]) => name)).toEqual(['checker_last_ai_problem']);
    expect((await (await harness.handler(post({ resource_id: RESOURCE_IDS[0] }, 'admin'))).json()).status).toBe('service_problem');
  });

  it('keeps working when the database function is not there yet (before migration 0032)', async () => {
    const harness = resourceChecker();
    delete harness.database.rpcResults.checker_last_ai_problem;
    expect((await (await harness.handler(post({ source: 'cron' }, 'internal'))).json()).checked).toBe(1);
  });
});

describe('default AI model', () => {
  it('both checkers fall back to the low-cost model when no model secret is set', async () => {
    const waitlists = waitlistChecker([waitlistRow('a')]);
    await waitlists.handler(post({ waitlist_id: 'a' }, 'admin'));
    expect(waitlists.model.mock.calls[0][0]).toMatchObject({ model: 'claude-haiku-5-5' });
    const resources = resourceChecker();
    await resources.handler(post({ resource_id: RESOURCE_IDS[0] }, 'admin'));
    expect(JSON.parse(String(aiCalls(resources)[0][1]!.body)).model).toBe('claude-haiku-5-5');
  });

  it('the CLAUDE_MODEL secret still decides the model in production', async () => {
    const harness = waitlistChecker([waitlistRow('a')], { env: { CLAUDE_MODEL: 'model-set-by-the-owner' } });
    await harness.handler(post({ waitlist_id: 'a' }, 'admin'));
    expect(harness.model.mock.calls[0][0]).toMatchObject({ model: 'model-set-by-the-owner' });
  });
});
