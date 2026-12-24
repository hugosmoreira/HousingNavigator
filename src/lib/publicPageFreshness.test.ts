import { describe, expect, it } from 'vitest';
import {
  AUTO_GAP_MS, BUILD_TIMEOUT_MS, QUIET_PERIOD_MS, listDigest, pagesMatch, publicContentDigests,
  publicPagesStatus, validPublicPagesManifest,
  type PublicContentDigests, type PublicPageFreshness, type PublicPagesManifest,
} from './publicPageFreshness';
import { publicationDigest, resourceDigests } from './resourcePublication';
import { createPublicationHandler } from '../../netlify/functions/resource-publication';
import { createScheduleHandler } from '../../netlify/functions/public-pages-schedule';
import { schedulerKey, sha256Hex } from '../../netlify/lib/publicPages';
import {
  affordablePropertyFromRow, programFromResourceRow, waitlistFromRow,
} from '../services/data/mappers';
import type { AffordablePropertyRow, ResourceRow, WaitlistRow } from '../services/data/dbTypes';

const now = Date.parse('2026-12-24T18:00:00Z');
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
const minutes = (count: number) => count * 60_000;
const freshness = (patch: Partial<PublicPageFreshness> = {}): PublicPageFreshness => ({
  now: iso(0), waiting_count: 0, waiting_since: null, last_change_at: null, last_change_id: 0,
  sources: [], deployed_at: iso(minutes(600)), last_auto_request_at: null,
  schedule: { last_run_at: null, last_result: null, last_request_at: null, key_hash: null },
  request: null, ...patch,
});
const request = (msAgo: number, patch: Partial<NonNullable<PublicPageFreshness['request']>> = {}) => ({
  request_id: 'r', content_digest: 'content', requested_at: iso(msAgo),
  outcome: 'accepted' as const, source: 'admin' as const, confirmed_at: null, ...patch,
});
const status = (f: PublicPageFreshness, current: boolean | null, deployedAt: string | null = f.deployed_at) =>
  publicPagesStatus({ freshness: f, current, contentDigest: 'content', deployedAt, now });

describe('one truthful state for all public pages', () => {
  it('is up to date only with proof that the deployed content matches', () => {
    expect(status(freshness(), true)).toMatchObject({ state: 'up_to_date', reason: 'current', waiting_count: 0 });
    // The change list can lag behind the proof; proof wins.
    expect(status(freshness({ waiting_count: 2, waiting_since: iso(minutes(3)) }), true))
      .toMatchObject({ state: 'up_to_date', waiting_since: null, waiting_count: 0 });
    // No proof and nothing in the list is not "up to date".
    expect(status(freshness(), null)).toMatchObject({ state: 'attention', reason: 'no_evidence' });
  });
  it('shows waiting changes with the time of the first one and the automatic refresh time', () => {
    const result = status(freshness({
      waiting_count: 3, waiting_since: iso(minutes(25)), last_change_at: iso(minutes(4)), sources: ['waitlists'],
    }), false);
    expect(result).toMatchObject({ state: 'waiting', waiting_since: iso(minutes(25)), waiting_count: 3, sources: ['waitlists'] });
    expect(result.auto_refresh_in_ms).toBe(QUIET_PERIOD_MS - minutes(4));
    expect(result.auto_refresh_at).toBe(new Date(now + minutes(6)).toISOString());
  });
  it('waits a full hour between automatic refreshes', () => {
    const result = status(freshness({
      waiting_count: 1, waiting_since: iso(minutes(30)), last_change_at: iso(minutes(30)),
      last_auto_request_at: iso(minutes(40)),
      request: request(minutes(40), { content_digest: 'older', source: 'auto', confirmed_at: iso(minutes(35)) }),
    }), false);
    expect(result.state).toBe('waiting');
    expect(result.auto_refresh_in_ms).toBe(AUTO_GAP_MS - minutes(40));
  });
  it('treats content that differs with an empty list as waiting, and refreshes without delay', () => {
    expect(status(freshness(), false)).toMatchObject({ state: 'waiting', waiting_since: null, auto_refresh_in_ms: 0 });
  });
  it('shows a requested build until it is live, and says when newer changes must wait', () => {
    expect(status(freshness({ request: request(minutes(2)) }), false))
      .toMatchObject({ state: 'requested', reason: 'building', more_changes: false, requested_at: iso(minutes(2)), auto_refresh_at: null });
    expect(status(freshness({ waiting_count: 1, request: request(minutes(2), { content_digest: 'older' }) }), false))
      .toMatchObject({ state: 'requested', more_changes: true });
    // The build for the older content is live: the newer changes now wait for their own refresh.
    expect(status(freshness({ waiting_count: 1, request: request(minutes(6), { content_digest: 'older', confirmed_at: iso(minutes(1)) }) }), false).state)
      .toBe('waiting');
  });
  it('says that a rebuild is running when the admin rebuilds pages that already match', () => {
    expect(status(freshness({ request: request(minutes(2)) }), true)).toMatchObject({ state: 'up_to_date', rebuild_running: true });
    expect(status(freshness({ request: request(minutes(2), { confirmed_at: iso(minutes(1)) }) }), true).rebuild_running).toBe(false);
    expect(status(freshness({ request: request(minutes(20)) }), true).rebuild_running).toBe(false);
    expect(status(freshness({ request: request(minutes(2)) }), false).rebuild_running).toBe(false);
  });
  it('warns when a requested build never reached the live site', () => {
    const late = freshness({ request: request(BUILD_TIMEOUT_MS + 1) });
    expect(status(late, false)).toMatchObject({ state: 'attention', reason: 'build_missing', auto_refresh_at: null });
    expect(status(late, null)).toMatchObject({ state: 'attention', reason: 'build_missing' });
    // One second earlier it is still building.
    expect(status(freshness({ request: request(BUILD_TIMEOUT_MS - 1000) }), false).state).toBe('requested');
  });
  it('warns when the build hook refused the request', () => {
    expect(status(freshness({ request: request(minutes(1), { outcome: 'failed' }) }), false))
      .toMatchObject({ state: 'attention', reason: 'start_failed' });
    // Proof of matching pages still wins over a failed, unnecessary request.
    expect(status(freshness({ request: request(minutes(1), { outcome: 'failed' }) }), true).state).toBe('up_to_date');
  });
  it('warns when a build arrived but the pages still differ', () => {
    const built = freshness({ request: request(minutes(20)), deployed_at: iso(minutes(15)) });
    expect(status(built, false)).toMatchObject({ state: 'attention', reason: 'built_but_differs' });
    // Inside the build window this can be a second build still on its way.
    expect(status(freshness({ request: request(minutes(5)), deployed_at: iso(minutes(4)) }), false).state).toBe('requested');
  });
  it('warns when changes waited longer than a night, or the weekly rebuild is missing', () => {
    expect(status(freshness({ waiting_count: 1, waiting_since: iso(37 * 3_600_000), last_change_at: iso(37 * 3_600_000) }), false))
      .toMatchObject({ state: 'attention', reason: 'waiting_too_long' });
    expect(status(freshness({ deployed_at: iso(9 * 86_400_000) }), true))
      .toMatchObject({ state: 'attention', reason: 'build_too_old' });
    expect(status(freshness({ deployed_at: iso(7.5 * 86_400_000) }), true).state).toBe('up_to_date');
  });
  it('reports whether the nightly check is set up', () => {
    expect(status(freshness(), true).schedule_ready).toBe(false);
    const ready = freshness({ schedule: { last_run_at: iso(minutes(90)), last_result: 'up_to_date', last_request_at: null, key_hash: 'a'.repeat(64) } });
    expect(status(ready, true)).toMatchObject({ schedule_ready: true, schedule_last_run_at: iso(minutes(90)) });
  });
});

describe('public content digests', () => {
  const waitlist = { id: 'w1', agency: 'Authority', status: 'open', last_checked: '2026-12-01' };
  it('ignores record order, route aliases and the automatic "last checked" date', async () => {
    const other = { id: 'w2', agency: 'Other', status: 'closed', last_checked: '2026-12-02' };
    const base = await listDigest([waitlist, other], ['last_checked']);
    expect(await listDigest([other, waitlist], ['last_checked'])).toBe(base);
    expect(await listDigest([{ ...waitlist, route_id: 'alias', last_checked: '2026-12-24' }, other], ['last_checked'])).toBe(base);
    expect(await listDigest([{ ...waitlist, status: 'closed' }, other], ['last_checked'])).not.toBe(base);
    expect(await listDigest([waitlist], ['last_checked'])).not.toBe(base);
  });
  it('compares each kind of listing with the deployed manifest', async () => {
    const digests = await publicContentDigests('a'.repeat(64), [waitlist], [{ id: 'p1', name: 'Home', waitlist_last_checked: '2026-12-01' }]);
    const manifest: PublicPagesManifest = { version: 1, generated_at: iso(0), digests: { resources: digests.resources, waitlists: digests.waitlists, properties: digests.properties } };
    expect(validPublicPagesManifest(manifest)).toBe(true);
    expect(pagesMatch(manifest, digests)).toBe(true);
    expect(pagesMatch(null, digests)).toBeNull();
    const dated = await publicContentDigests('a'.repeat(64), [{ ...waitlist, last_checked: '2026-12-24' }], [{ id: 'p1', name: 'Home', waitlist_last_checked: '2026-12-24' }]);
    expect(pagesMatch(manifest, dated)).toBe(true);
    const renamed = await publicContentDigests('a'.repeat(64), [waitlist], [{ id: 'p1', name: 'Home 2' }]);
    expect(pagesMatch(manifest, renamed)).toBe(false);
    expect(renamed.all).not.toBe(digests.all);
    expect(validPublicPagesManifest({ ...manifest, digests: { ...manifest.digests, waitlists: 'short' } })).toBe(false);
    expect(validPublicPagesManifest({ version: 1, digest: 'x', resources: {} })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The two Netlify functions against a small in-memory copy of the 0033 rules.
// ---------------------------------------------------------------------------
const resourceRow = {
  id: '00000000-0000-4000-8000-000000000001', name: 'Public example',
  category: 'rent_assistance', county: 'Multnomah', state: 'OR',
  who_it_helps: [], service_tags: [], service_areas: [{ state: 'OR', county: 'Multnomah' }],
  priority_score: 0, published: true,
} as ResourceRow;
const waitlistRow = {
  id: 'example-waitlist', housing_authority: 'Example Authority', program_name: null, county: 'Multnomah',
  city: null, state: 'OR', status: 'open', application_link: null, source_url: null,
  last_checked: '2026-12-01', notes: null, public_notes: null, internal_notes: null, published: true,
} as WaitlistRow;
const propertyRow = {
  id: '00000000-0000-4000-8000-000000000009', name: 'Example Homes', property_type: 'affordable_apartments',
  city: 'Portland', county: 'Multnomah', state: 'OR', ami_levels: [60], bedroom_types: [], audiences: [],
  priority_score: 0, published: true, last_verified: null,
} as unknown as AffordablePropertyRow;
const env = {
  VITE_SUPABASE_URL: 'https://test.supabase.co',
  VITE_SUPABASE_ANON_KEY: 'public-anon',
  RESOURCE_PUBLISH_BUILD_HOOK: 'https://api.netlify.com/build_hooks/000000000000000000000000',
  URL: 'https://housingnavigator.us',
};
async function digestsFor(waitlist: WaitlistRow): Promise<PublicContentDigests> {
  const resources = await publicationDigest(await resourceDigests([programFromResourceRow(resourceRow)]));
  return publicContentDigests(resources, [waitlistFromRow(waitlist)], [affordablePropertyFromRow(propertyRow)]);
}
interface FixtureOptions {
  /** Waitlist as saved in the database. The deployed build always has waitlistRow. */
  saved?: WaitlistRow;
  noManifest?: boolean;
  hookFail?: boolean;
  missingMigration?: boolean;
  registered?: boolean;
  empty?: boolean;
  waitingCount?: number;
  claimReason?: string;
  admin?: boolean;
}
async function fixture(options: FixtureOptions = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const deployed = await digestsFor(waitlistRow);
  const key = await schedulerKey(env.RESOURCE_PUBLISH_BUILD_HOOK);
  const db = {
    request: null as PublicPageFreshness['request'],
    waiting: options.waitingCount ?? (options.saved ? 1 : 0),
    keyHash: options.registered ? await sha256Hex(key) : null as string | null,
    cleared: null as number | null,
    claims: [] as Array<Record<string, unknown>>,
  };
  const state = (): PublicPageFreshness => ({
    now: new Date().toISOString(), waiting_count: db.waiting,
    waiting_since: db.waiting ? new Date(Date.now() - minutes(20)).toISOString() : null,
    last_change_at: db.waiting ? new Date(Date.now() - minutes(12)).toISOString() : null,
    last_change_id: 41, sources: db.waiting ? ['waitlists'] : [],
    deployed_at: null, last_auto_request_at: null,
    schedule: { last_run_at: null, last_result: null, last_request_at: null, key_hash: db.keyHash },
    request: db.request,
  });
  const claim = (body: Record<string, any>, source: string) => {
    db.claims.push({ ...body, source });
    if (options.claimReason) return { claimed: false, reason: options.claimReason };
    db.request = { request_id: 'claimed-id', content_digest: body.p_digest, requested_at: new Date().toISOString(),
      outcome: 'requested', source: source as 'admin', confirmed_at: null };
    return { claimed: true, request_id: 'claimed-id' };
  };
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); calls.push({ url, init });
    const response = (data: unknown, code = 200) => new Response(JSON.stringify(data), { status: code });
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith('/auth/v1/user')) return response({ id: 'admin' });
    if (url.endsWith('/rpc/is_admin')) return response(options.admin !== false);
    if (url.includes('/resources_public?')) return response(options.empty ? [] : [resourceRow]);
    if (url.includes('/waitlists_public?')) return response([options.saved ?? waitlistRow]);
    if (url.includes('/affordable_properties_public?')) return response([propertyRow]);
    if (url.includes('/.well-known/resource-publication.json')) {
      const digests = await resourceDigests([programFromResourceRow(resourceRow)]);
      return response({ version: 1, digest: deployed.resources,
        resources: { [resourceRow.id]: { digest: digests[resourceRow.id], path: '/resources/example/' } } });
    }
    if (url.includes('/.well-known/public-pages.json')) {
      if (options.noManifest) return response({}, 404);
      return response({ version: 1, generated_at: new Date(Date.now() - minutes(120)).toISOString(),
        digests: { resources: deployed.resources, waitlists: deployed.waitlists, properties: deployed.properties } });
    }
    if (options.missingMigration && url.includes('/rpc/') && /public_page|run_public/.test(url)) return response({ code: 'PGRST202' }, 404);
    if (url.endsWith('/rpc/public_page_freshness')) return response(state());
    if (url.endsWith('/rpc/register_public_page_scheduler')) { db.keyHash = body.p_key_hash; return new Response(null, { status: 204 }); }
    if (url.endsWith('/rpc/claim_public_page_refresh')) return response(claim(body, body.p_source));
    if (url.endsWith('/rpc/run_public_page_schedule')) {
      if (await sha256Hex(body.p_key) !== db.keyHash) return response({ code: '42501', message: 'Scheduler key not accepted' }, 401);
      return response(claim(body, 'schedule'));
    }
    if (url.includes('/build_hooks/')) {
      if (options.hookFail) throw new Error('SECRET URL: ' + env.RESOURCE_PUBLISH_BUILD_HOOK);
      return response({});
    }
    if (url.endsWith('/rpc/finish_resource_publication_refresh') || url.endsWith('/rpc/finish_public_page_schedule')) {
      if (db.request) db.request.outcome = body.p_outcome;
      return new Response(null, { status: 204 });
    }
    if (url.endsWith('/rpc/report_public_pages_deployed')) {
      if (body.p_current && body.p_through_change_id !== null) { db.cleared = body.p_through_change_id; db.waiting = 0; }
      return response(state());
    }
    throw new Error('Unexpected request ' + url);
  };
  const handler = createPublicationHandler(env, fetcher as typeof fetch);
  const run = async (action = 'status', origin = 'https://housingnavigator.us') => {
    const result = await handler(new Request(origin + '/.netlify/functions/resource-publication', {
      method: 'POST', headers: { authorization: 'Bearer test-token' }, body: JSON.stringify({ action }),
    }));
    return { status: result.status, body: await result.json() };
  };
  const schedule = async (scheduleEnv: Record<string, string | undefined> = env) => {
    const result = await createScheduleHandler(scheduleEnv, fetcher as typeof fetch)();
    return { status: result.status, text: await result.clone().text(), body: await result.json() };
  };
  const hooks = () => calls.filter(c => c.url.includes('build_hooks'));
  const called = (name: string) => calls.filter(c => c.url.includes(name));
  return { run, schedule, calls, hooks, called, db, key, deployed };
}
const edited = { ...waitlistRow, status: 'closed' } as WaitlistRow;

describe('admin publication endpoint with migration 0033', () => {
  it('reports up to date from content proof, clears the compared changes, and starts nothing', async () => {
    const f = await fixture({ waitingCount: 2 });
    const { body } = await f.run();
    expect(body.pages).toMatchObject({ state: 'up_to_date', waiting_count: 0 });
    expect(body.state).toBe('live');
    expect(f.db.cleared).toBe(41); // the cursor read before the comparison
    expect(f.hooks()).toHaveLength(0);
    expect(f.called('claim_')).toHaveLength(0);
  });
  it('reads every kind of public listing as an anonymous visitor', async () => {
    const f = await fixture(); await f.run();
    for (const view of ['resources_public', 'waitlists_public', 'affordable_properties_public']) {
      const read = f.called('/' + view + '?')[0];
      expect((read.init?.headers as Record<string, string>).Authorization).toBe('Bearer public-anon');
      expect(read.url).toContain('published=eq.true');
    }
  });
  it('a waitlist change makes the pages wait; status alone never starts a build', async () => {
    const f = await fixture({ saved: edited });
    const { body } = await f.run();
    expect(body.pages).toMatchObject({ state: 'waiting', waiting_count: 1, sources: ['waitlists'] });
    expect(body.pages.auto_refresh_in_ms).toBe(0); // quiet for 12 minutes already
    expect(body.state).toBe('live'); // resource pages themselves still match
    expect(f.db.cleared).toBeNull();
    expect(f.hooks()).toHaveLength(0);
  });
  it('a new "last checked" date alone does not make the pages wait', async () => {
    const f = await fixture({ saved: { ...waitlistRow, last_checked: '2026-12-24' } as WaitlistRow, waitingCount: 0 });
    expect((await f.run()).body.pages.state).toBe('up_to_date');
  });
  it('the button claims in the database first, then starts exactly one build', async () => {
    const f = await fixture({ saved: edited });
    const { body } = await f.run('refresh');
    expect(body.pages).toMatchObject({ state: 'requested', request_source: 'admin', more_changes: false });
    expect(f.hooks()).toHaveLength(1);
    expect(f.hooks()[0].url).toContain('trigger_branch=main');
    expect(f.db.claims[0]).toMatchObject({ p_source: 'admin', p_content_differs: true, p_digest: (await digestsFor(edited)).all });
    const order = f.calls.map(c => c.url);
    expect(order.findIndex(u => u.includes('claim_public_page_refresh'))).toBeLessThan(order.findIndex(u => u.includes('build_hooks')));
    expect(f.db.request?.outcome).toBe('accepted');
  });
  it('the automatic request is decided by the database and is silent when refused', async () => {
    const settling = await fixture({ saved: edited, claimReason: 'settling' });
    const refused = await settling.run('auto');
    expect(refused.status).toBe(200);
    expect(refused.body.pages.state).toBe('waiting');
    expect(settling.db.claims[0]).toMatchObject({ p_source: 'auto' });
    expect(settling.hooks()).toHaveLength(0);

    const allowed = await fixture({ saved: edited });
    expect((await allowed.run('auto')).body.pages).toMatchObject({ state: 'requested', request_source: 'auto' });
    expect(allowed.hooks()).toHaveLength(1);
    expect(allowed.hooks()[0].url).toContain('Automatic');
  });
  it('an automatic request with proof of matching pages does not even ask', async () => {
    const f = await fixture({ waitingCount: 1 });
    expect((await f.run('auto')).body.pages.state).toBe('up_to_date');
    expect(f.called('claim_')).toHaveLength(0);
    expect(f.hooks()).toHaveLength(0);
  });
  it('a running build makes later requests wait instead of starting a second build', async () => {
    const f = await fixture({ saved: edited, claimReason: 'in_progress' });
    const result = await f.run('refresh');
    expect(result.status).toBe(200);
    expect(f.hooks()).toHaveLength(0);
    const cooldown = await fixture({ saved: edited, claimReason: 'cooldown' });
    expect((await cooldown.run('refresh')).status).toBe(429);
    expect(cooldown.hooks()).toHaveLength(0);
  });
  it('a refused build hook is reported without leaking it', async () => {
    const manual = await fixture({ saved: edited, hookFail: true });
    const result = await manual.run('refresh');
    expect(result.status).toBe(502);
    expect(JSON.stringify(result.body)).not.toContain('build_hooks');
    expect(manual.db.request?.outcome).toBe('failed');
    const auto = await fixture({ saved: edited, hookFail: true });
    const silent = await auto.run('auto');
    expect(silent.status).toBe(200);
    expect(silent.body.pages).toMatchObject({ state: 'attention', reason: 'start_failed' });
    expect(JSON.stringify(silent.body)).not.toContain('build_hooks');
  });
  it('preview and local sites can read the status but never start a build or register the scheduler', async () => {
    const f = await fixture({ saved: edited });
    const origin = 'https://deploy-preview-64--housingnavigatorus.netlify.app';
    expect((await f.run('refresh', origin)).status).toBe(503);
    expect((await f.run('auto', origin)).status).toBe(503);
    const read = await f.run('status', origin);
    expect(read.body).toMatchObject({ configured: false, pages: { state: 'waiting' } });
    expect(f.hooks()).toHaveLength(0);
    expect(f.called('register_public_page_scheduler')).toHaveLength(0);
    expect(f.called('claim_')).toHaveLength(0);
  });
  it('registers a one-way scheduler key once, never the hook', async () => {
    const f = await fixture();
    await f.run(); await f.run();
    const registrations = f.called('register_public_page_scheduler');
    expect(registrations).toHaveLength(1);
    const sent = JSON.parse(String(registrations[0].init?.body)).p_key_hash;
    expect(sent).toBe(await sha256Hex(f.key));
    expect(sent).not.toBe(f.key);
    expect(String(registrations[0].init?.body)).not.toContain('build_hooks');
  });
  it('a missing deployed manifest is never treated as up to date', async () => {
    const f = await fixture({ noManifest: true });
    expect((await f.run()).body.pages).toMatchObject({ state: 'attention', reason: 'no_evidence' });
    expect(f.db.cleared).toBeNull();
  });
  it('non-admin sessions stop before any content, state or hook access', async () => {
    const f = await fixture({ admin: false });
    expect((await f.run('refresh')).status).toBe(403);
    expect(f.calls.some(c => /_public\?|public_page|build_hooks/.test(c.url))).toBe(false);
  });
});

describe('nightly scheduled function', () => {
  it('builds when the saved content differs from the deployed pages', async () => {
    const f = await fixture({ saved: edited, registered: true });
    const result = await f.schedule();
    expect(result.body).toEqual({ ran: true, build: true, reason: 'requested' });
    expect(f.hooks()).toHaveLength(1);
    expect(f.hooks()[0].url).toContain('Nightly');
    expect(f.db.claims[0]).toMatchObject({ source: 'schedule', p_content_differs: true });
    expect(typeof f.db.claims[0].p_deployed_at).toBe('string');
    expect(f.db.request?.outcome).toBe('accepted');
    // Reads only what an anonymous visitor can read; never an admin token.
    for (const call of f.calls.filter(c => c.url.startsWith(env.VITE_SUPABASE_URL))) {
      expect((call.init?.headers as Record<string, string>).Authorization).toBe('Bearer public-anon');
    }
  });
  it('does nothing when the database says no build is needed', async () => {
    const f = await fixture({ registered: true, claimReason: 'up_to_date' });
    expect((await f.schedule()).body).toEqual({ ran: true, build: false, reason: 'up_to_date' });
    expect(f.db.claims[0]).toMatchObject({ p_content_differs: false });
    expect(f.hooks()).toHaveLength(0);
  });
  it('passes "no proof" to the database when the deployed manifest cannot be read', async () => {
    const f = await fixture({ registered: true, noManifest: true, claimReason: 'up_to_date' });
    await f.schedule();
    expect(f.db.claims[0]).toMatchObject({ p_content_differs: null, p_deployed_at: null });
  });
  it('cannot build before an admin visit registered its key', async () => {
    const f = await fixture({ saved: edited });
    expect((await f.schedule()).body).toEqual({ ran: false, build: false, reason: 'not_registered' });
    expect(f.hooks()).toHaveLength(0);
  });
  it('waits quietly for migration 0033', async () => {
    const f = await fixture({ saved: edited, missingMigration: true });
    expect((await f.schedule()).body.reason).toBe('database_not_ready');
    expect(f.hooks()).toHaveLength(0);
  });
  it('needs the production build hook and the production site', async () => {
    const f = await fixture({ saved: edited, registered: true });
    expect((await f.schedule({ ...env, RESOURCE_PUBLISH_BUILD_HOOK: '' })).body.reason).toBe('no_build_hook');
    expect((await f.schedule({ ...env, RESOURCE_PUBLISH_BUILD_HOOK: env.RESOURCE_PUBLISH_BUILD_HOOK + '?trigger_branch=other' })).body.reason).toBe('no_build_hook');
    expect((await f.schedule({ ...env, URL: 'https://deploy-preview-64--housingnavigatorus.netlify.app' })).body.reason).toBe('not_production');
    expect((await f.schedule({ ...env, VITE_SUPABASE_ANON_KEY: '' })).body.reason).toBe('not_configured');
    expect(f.calls).toHaveLength(0);
  });
  it('never builds from an empty public dataset', async () => {
    const f = await fixture({ registered: true, empty: true });
    expect((await f.schedule()).body.reason).toBe('empty_public_data');
    expect(f.called('run_public_page_schedule')).toHaveLength(0);
    expect(f.hooks()).toHaveLength(0);
  });
  it('reports a refused hook without leaking the hook or the key', async () => {
    const f = await fixture({ saved: edited, registered: true, hookFail: true });
    const result = await f.schedule();
    expect(result.status).toBe(502);
    expect(result.body).toEqual({ ran: true, build: false, reason: 'hook_failed' });
    expect(result.text).not.toContain('build_hooks');
    expect(result.text).not.toContain(f.key);
    expect(f.db.request?.outcome).toBe('failed');
  });
});
