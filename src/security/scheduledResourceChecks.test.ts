import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fakeDatabase, loadEdgeHandler } from './edgeHandlerHarness';

const SECRET = 'fake-internal-secret-for-handler-tests';
const IDS = ['30000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002'];
const OTHER = '30000000-0000-4000-8000-000000000099';

function post(headers: Record<string, string> = {}, body: unknown = { source: 'cron' }) {
  return new Request('https://functions.example/check-resource-sources', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}

// Listings with no source page fail before any network or model call, which keeps these tests offline.
function setup(due: unknown, { admin = false } = {}) {
  const database = fakeDatabase({
    resources: [...IDS, OTHER].map((id) => ({
      id, name: 'Example resource', category: 'supportive_services', source_url: null, website: null,
      updated_at: '2026-12-01T00:00:00.000Z', published: true,
    })),
    resource_service_areas: [],
    resource_source_states: [],
    admin_users: admin ? [{ user_id: 'admin-1' }] : [],
  });
  database.rpcResults.due_resource_source_checks = { data: due, error: null };
  database.rpcResults.claim_resource_source_check = { data: '00000000-0000-4000-8000-00000000abcd', error: null };
  database.rpcResults.complete_resource_source_check = { data: 'unreadable', error: null };
  return loadEdgeHandler('check-resource-sources', { database });
}
const rpcCalls = (harness: ReturnType<typeof setup>, name: string) =>
  harness.database.client.rpc.mock.calls.filter(([called]) => called === name);

describe('scheduled resource source checks (Edge Function)', () => {
  it('rejects a wrong cron secret and falls through to admin sign-in', async () => {
    const harness = setup(IDS);
    harness.database.client.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'invalid' } });
    const response = await harness.handler(post({ 'x-internal-secret': 'wrong-secret' }));
    expect(response.status).toBe(401);
    expect(rpcCalls(harness, 'due_resource_source_checks')).toHaveLength(0);
  });

  it('does no work when nothing is due', async () => {
    const harness = setup([]);
    const response = await harness.handler(post({ 'x-internal-secret': SECRET }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ checked: 0, results: [] });
    expect(rpcCalls(harness, 'claim_resource_source_check')).toHaveLength(0);
    expect(harness.fetch).not.toHaveBeenCalled();
  });

  it('checks each due listing chosen by the database and ignores the request body', async () => {
    const harness = setup(IDS);
    const response = await harness.handler(post({ 'x-internal-secret': SECRET }, { resource_id: OTHER, source_url: 'https://attacker.example' }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.checked).toBe(2);
    expect(rpcCalls(harness, 'due_resource_source_checks')).toEqual([['due_resource_source_checks', { p_limit: 2 }]]);
    const completed = rpcCalls(harness, 'complete_resource_source_check').map(([, args]) => args as Record<string, unknown>);
    expect(completed.map((args) => args.p_resource_id).sort()).toEqual(IDS);
    expect(completed.every((args) => (args.p_result as { status: string }).status === 'unreadable')).toBe(true);
    expect(completed.some((args) => args.p_resource_id === OTHER)).toBe(false);
    expect(harness.fetch).not.toHaveBeenCalled();
    expect(harness.model).not.toHaveBeenCalled();
  });

  it('drops malformed ids returned by the database', async () => {
    const harness = setup(['not-a-uuid', 42, IDS[0]]);
    const body = await (await harness.handler(post({ 'x-internal-secret': SECRET }))).json();
    expect(body.checked).toBe(1);
    expect(rpcCalls(harness, 'claim_resource_source_check')).toEqual([['claim_resource_source_check', { p_resource_id: IDS[0] }]]);
  });

  it('keeps the admin button to exactly one valid resource_id', async () => {
    const harness = setup(IDS, { admin: true });
    for (const body of [{ resource_id: 'x' }, { resource_id: IDS[0], extra: true }, {}]) {
      const response = await harness.handler(post({ authorization: 'Bearer admin-token' }, body));
      expect(response.status).toBe(400);
    }
    const response = await harness.handler(post({ authorization: 'Bearer admin-token' }, { resource_id: IDS[0] }));
    expect(response.status).toBe(200);
    expect((await response.json()).status).toBe('unreadable');
    expect(rpcCalls(harness, 'due_resource_source_checks')).toHaveLength(0);
  });

  it('refuses signed-in users who are not admins', async () => {
    const harness = setup(IDS);
    const response = await harness.handler(post({ authorization: 'Bearer user-token' }, { resource_id: IDS[0] }));
    expect(response.status).toBe(403);
  });

  it('runs the schedule on the cron secret alone, without a person signed in', async () => {
    const harness = setup([]);
    const response = await harness.handler(post({ 'x-internal-secret': SECRET }));
    expect(response.status).toBe(200);
    expect(harness.database.client.auth.getUser).not.toHaveBeenCalled();
    expect(harness.database.client.auth.getClaims).not.toHaveBeenCalled();
  });

  it('refuses a password-only admin session, with or without a wrong cron secret', async () => {
    for (const extra of [{}, { 'x-internal-secret': 'wrong-secret' }]) {
      const harness = setup(IDS, { admin: true });
      harness.database.client.auth.getClaims.mockResolvedValue({
        data: { claims: { sub: 'admin-1', aal: 'aal1' } }, error: null,
      });
      const response = await harness.handler(post({ authorization: 'Bearer admin-token', ...extra }, { resource_id: IDS[0] }));
      expect(response.status).toBe(403);
      expect(harness.database.client.rpc).not.toHaveBeenCalled();
      expect(harness.database.queries).toEqual([]);
    }
  });
});

describe('scheduled resource source checks (migration 0031)', () => {
  const migration = readFileSync(new URL('../../supabase/migrations/0031_scheduled_resource_source_checks.sql', import.meta.url), 'utf8');
  const complete = migration.split('create or replace function public.complete_resource_source_check')[1]
    .split('create or replace function public.resource_source_check_interval')[0];
  const confirm = migration.split('create or replace function public.confirm_unchanged_resource_checks')[1].split('revoke all')[0];

  it('never lets the scheduled checker edit public listings', () => {
    expect(complete).not.toMatch(/update public\.resources\s/i);
    expect(complete).toContain('checked_resource_updated_at=case when v_status in');
  });

  it('only stamps dates through an admin action that re-checks every condition under a lock', () => {
    expect(confirm).toContain('if not public.is_admin()');
    expect(confirm).toContain('s.checked_resource_updated_at=r.updated_at');
    expect(confirm).toContain("s.last_status='unchanged'");
    expect(confirm).toContain('for update of r,s');
    expect(confirm).toMatch(/update public\.resources set last_verified=v_checked where id=v_id/);
  });

  it('schedules through Vault with the shared internal secret and no hard-coded URL', () => {
    expect(migration).toContain("name = 'internal_source_check_fn_url'");
    expect(migration).toContain("'x-internal-secret', secret");
    expect(migration).toContain("'check-resource-sources'");
    expect(migration).not.toMatch(/https:\/\/[a-z0-9]+\.supabase\.co\/functions/);
    expect(migration).toMatch(/revoke all on function public\.due_resource_source_checks\(integer\) from public,anon,authenticated/);
  });
});
