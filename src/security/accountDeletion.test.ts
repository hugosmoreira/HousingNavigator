import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  type AccountDeletionDeps,
  type AccountDeletionUser,
  type DeletionAdminClient,
  CHECKED_PERSONAL_TABLES,
  DELETE_ACCOUNT_CONFIRMATION,
  DELETE_ACCOUNT_MAX_BODY_BYTES,
  bearerToken,
  blockInForce,
  deletionConfirmed,
  handleAccountDeletion,
  supabaseAccountDeletionDeps,
} from '../../supabase/functions/_shared/accountDeletion.ts';

const USER_ID = '715ed5db-f090-4b8c-a067-640ecee36aa0';
const TOKEN = 'header.payload.signature';
const URL_UNDER_TEST = 'https://example.supabase.co/functions/v1/delete-account';

interface Fake {
  deps: AccountDeletionDeps;
  calls: string[];
  logs: string[];
}

function fake(overrides: Partial<AccountDeletionDeps> = {}, user: AccountDeletionUser | null = { id: USER_ID, blocked: false }): Fake {
  const calls: string[] = [];
  const logs: string[] = [];
  const deps: AccountDeletionDeps = {
    async userForToken(token) {
      calls.push(`userForToken:${token}`);
      return user;
    },
    async isAdmin(userId) {
      calls.push(`isAdmin:${userId}`);
      return false;
    },
    async deleteUser(userId) {
      calls.push(`deleteUser:${userId}`);
    },
    async personalTablesLeft(userId) {
      calls.push(`personalTablesLeft:${userId}`);
      return [];
    },
    log(message) {
      logs.push(message);
    },
    ...overrides,
  };
  return { deps, calls, logs };
}

function request(options: { method?: string; token?: string | null; body?: string; headers?: Record<string, string> } = {}): Request {
  const method = options.method ?? 'POST';
  const headers: Record<string, string> = { 'content-type': 'application/json', ...options.headers };
  const token = options.token === undefined ? TOKEN : options.token;
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const hasBody = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
  return new Request(URL_UNDER_TEST, {
    method,
    headers,
    body: hasBody ? options.body ?? JSON.stringify({ confirm: DELETE_ACCOUNT_CONFIRMATION }) : undefined,
  });
}

async function answer(req: Request, deps: AccountDeletionDeps): Promise<{ status: number; body: unknown; headers: Headers }> {
  const response = await handleAccountDeletion(req, deps);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
}

describe('delete-account: the agreed answers', () => {
  it('deletes the signed-in person and says so', async () => {
    const { deps, calls } = fake();
    const result = await answer(request(), deps);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ deleted: true });
    expect(calls).toEqual([
      `userForToken:${TOKEN}`,
      `isAdmin:${USER_ID}`,
      `deleteUser:${USER_ID}`,
      `personalTablesLeft:${USER_ID}`,
    ]);
  });

  it('accepts exactly the body {"confirm":"DELETE"}', () => {
    expect(JSON.stringify({ confirm: DELETE_ACCOUNT_CONFIRMATION })).toBe('{"confirm":"DELETE"}');
    expect(deletionConfirmed({ confirm: 'DELETE' })).toBe(true);
    for (const body of [
      { confirm: 'delete' },
      { confirm: 'DELETE ' },
      { confirm: true },
      { confirm: 'DELETE', userId: USER_ID },
      { Confirm: 'DELETE' },
      {},
      ['DELETE'],
      'DELETE',
      null,
      undefined,
    ]) {
      expect(deletionConfirmed(body)).toBe(false);
    }
  });

  it('answers 400 confirmation_required for any other body and deletes nothing', async () => {
    const bodies = [
      '',
      'not json',
      '{}',
      '{"confirm":"delete"}',
      '{"confirm":"DELETE","userId":"someone-else"}',
      '["DELETE"]',
      `{"confirm":"DELETE","padding":"${'x'.repeat(DELETE_ACCOUNT_MAX_BODY_BYTES)}"}`,
    ];
    for (const body of bodies) {
      const { deps, calls } = fake();
      const result = await answer(request({ body }), deps);
      expect(result.status, body.slice(0, 40)).toBe(400);
      expect(result.body).toEqual({ error: 'confirmation_required' });
      expect(calls.some((call) => call.startsWith('deleteUser'))).toBe(false);
    }
  });

  it('answers 401 not_signed_in without a valid user token, before it reads the body', async () => {
    const noHeader = fake();
    expect(await answer(request({ token: null }), noHeader.deps)).toMatchObject({
      status: 401,
      body: { error: 'not_signed_in' },
    });
    expect(noHeader.calls).toEqual([]);

    const badToken = fake({}, null);
    expect(await answer(request({ body: 'not json' }), badToken.deps)).toMatchObject({
      status: 401,
      body: { error: 'not_signed_in' },
    });
    expect(badToken.calls).toEqual([`userForToken:${TOKEN}`]);
  });

  it('reads only a Bearer token', () => {
    expect(bearerToken(`Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(bearerToken(`bearer   ${TOKEN}  `)).toBe(TOKEN);
    expect(bearerToken(null)).toBe('');
    expect(bearerToken('')).toBe('');
    expect(bearerToken('Bearer ')).toBe('');
    expect(bearerToken(`Basic ${TOKEN}`)).toBe('');
    expect(bearerToken(`Bearer ${TOKEN} extra`)).toBe('');
  });

  it('answers 403 admin_account for an administrator and deletes nothing', async () => {
    const { deps, calls } = fake({ isAdmin: async () => true });
    const result = await answer(request(), deps);
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: 'admin_account' });
    expect(calls.some((call) => call.startsWith('deleteUser'))).toBe(false);
  });

  it('refuses when it cannot tell whether the caller is an administrator', async () => {
    const { deps, calls } = fake({
      isAdmin: async () => {
        throw new Error('lookup failed');
      },
    });
    const result = await answer(request(), deps);
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: 'delete_failed' });
    expect(calls.some((call) => call.startsWith('deleteUser'))).toBe(false);
  });

  it('answers 403 account_blocked for an account an administrator blocked', async () => {
    const { deps, calls } = fake({}, { id: USER_ID, blocked: true });
    const result = await answer(request(), deps);
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: 'account_blocked' });
    expect(calls.some((call) => call.startsWith('deleteUser'))).toBe(false);
  });

  it('knows when a block is still in force', () => {
    const now = new Date('2026-12-26T12:00:00Z');
    expect(blockInForce('2126-01-01T00:00:00Z', now)).toBe(true);
    expect(blockInForce('2026-12-26T11:59:59Z', now)).toBe(false);
    expect(blockInForce(null, now)).toBe(false);
    expect(blockInForce(undefined, now)).toBe(false);
    expect(blockInForce('', now)).toBe(false);
    expect(blockInForce('not a date', now)).toBe(false);
  });

  it('answers 405 for every method but POST, and answers the CORS preflight', async () => {
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
      const { deps, calls } = fake();
      const response = await handleAccountDeletion(request({ method }), deps);
      expect(response.status, method).toBe(405);
      expect(response.headers.get('allow')).toBe('POST, OPTIONS');
      expect(calls).toEqual([]);
    }
    const { deps, calls } = fake();
    const preflight = await handleAccountDeletion(request({ method: 'OPTIONS', token: null }), deps);
    expect(preflight.status).toBe(200);
    expect(preflight.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('authorization');
    expect(calls).toEqual([]);
  });

  it('answers the mobile app (no Origin) and the website (an Origin) the same way', async () => {
    const fromApp = await answer(request(), fake().deps);
    const fromSite = await answer(request({ headers: { origin: 'https://housingnavigator.us' } }), fake().deps);
    expect(fromApp.status).toBe(200);
    expect(fromSite.status).toBe(200);
    expect(fromApp.headers.get('access-control-allow-origin')).toBe('*');
    expect(fromSite.headers.get('access-control-allow-origin')).toBe('*');
    expect(fromApp.headers.get('content-type')).toBe('application/json');
  });

  it('answers 500 delete_failed when the sign-in check, the delete or the final check fails', async () => {
    const boom = async (): Promise<never> => {
      throw new Error(`could not delete ${USER_ID} person@example.com`);
    };
    const cases: Array<Partial<AccountDeletionDeps>> = [
      { userForToken: boom },
      { deleteUser: boom },
      { personalTablesLeft: boom },
      { personalTablesLeft: async () => ['profiles', 'waitlist_alerts'] },
    ];
    for (const overrides of cases) {
      const { deps } = fake(overrides);
      const result = await answer(request(), deps);
      expect(result.status).toBe(500);
      expect(result.body).toEqual({ error: 'delete_failed' });
    }
  });

  it('never reports success while a personal table still holds a row', async () => {
    const { deps, logs } = fake({ personalTablesLeft: async () => ['saved_resources'] });
    const result = await answer(request(), deps);
    expect(result.status).toBe(500);
    expect(logs.join('\n')).toContain('saved_resources');
  });

  it('writes nothing personal to the log or to an answer', async () => {
    const boom = async (): Promise<never> => {
      throw new Error(`could not delete ${USER_ID} person@example.com ${TOKEN}`);
    };
    const outcomes: Array<Partial<AccountDeletionDeps>> = [
      {},
      { userForToken: boom },
      { isAdmin: boom },
      { isAdmin: async () => true },
      { deleteUser: boom },
      { personalTablesLeft: boom },
      { personalTablesLeft: async () => ['profiles'] },
    ];
    for (const overrides of outcomes) {
      const { deps, logs } = fake(overrides);
      const response = await handleAccountDeletion(request(), deps);
      const everything = `${logs.join('\n')}\n${await response.text()}`;
      expect(everything).not.toContain(USER_ID);
      expect(everything).not.toContain(TOKEN);
      expect(everything).not.toMatch(/@/);
    }
  });
});

describe('delete-account: the database lets an account be deleted', () => {
  const migrations = readdirSync(new URL('../../supabase/migrations/', import.meta.url))
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const references = migrations.flatMap((name) => {
    const sql = readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');
    return sql
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .filter((line) => /references\s+auth\.users\b/i.test(line))
      .map((line) => ({ name, line: line.trim() }));
  });

  it('every link to an account says what happens when the account is deleted', () => {
    // A link without `on delete cascade` or `on delete set null` would make
    // the delete fail for anyone who has a row in that table.
    expect(references.length).toBeGreaterThanOrEqual(9);
    for (const { name, line } of references) {
      expect(line, `${name}: ${line}`).toMatch(/on delete (cascade|set null)/i);
    }
  });

  it('the four personal tables are removed with the account', () => {
    const personal = readFileSync(
      new URL('../../supabase/migrations/0004_public_users.sql', import.meta.url),
      'utf8',
    );
    for (const table of ['profiles', 'saved_resources', 'waitlist_alerts', 'notification_events']) {
      const start = personal.indexOf(`create table if not exists public.${table} (`);
      expect(start, table).toBeGreaterThan(-1);
      const definition = personal.slice(start, personal.indexOf(');', start));
      expect(definition, table).toMatch(/references auth\.users\(id\) on delete cascade/);
    }
  });

  it('the function is documented with the command that deploys it', () => {
    const source = readFileSync(
      new URL('../../supabase/functions/delete-account/index.ts', import.meta.url),
      'utf8',
    );
    expect(source).toContain('supabase functions deploy delete-account --no-verify-jwt');
    expect(source).toContain('serve((req: Request) => handleAccountDeletion(req, deps));');
    expect(source).not.toMatch(/console\.(log|error|warn)\([^)]*(userId|token|email)/);
  });
});

describe('delete-account: the calls it makes with the service-role client', () => {
  const NOW = new Date('2026-12-26T12:00:00Z');

  interface World {
    tokenUser: { id: string } | null;
    tokenError: { status?: number } | null;
    bannedUntil: string | null;
    lookupError: unknown;
    adminRow: unknown;
    adminError: unknown;
    deleteError: unknown;
    counts: Record<string, number>;
    countError: unknown;
  }

  function world(overrides: Partial<World> = {}): { client: DeletionAdminClient; calls: string[] } {
    const state: World = {
      tokenUser: { id: USER_ID },
      tokenError: null,
      bannedUntil: null,
      lookupError: null,
      adminRow: null,
      adminError: null,
      deleteError: null,
      counts: {},
      countError: null,
      ...overrides,
    };
    const calls: string[] = [];
    const client: DeletionAdminClient = {
      auth: {
        async getUser(token) {
          calls.push(`getUser:${token}`);
          return { data: { user: state.tokenError ? null : state.tokenUser }, error: state.tokenError };
        },
        admin: {
          async getUserById(userId) {
            calls.push(`getUserById:${userId}`);
            return {
              data: state.lookupError ? null : { user: { banned_until: state.bannedUntil } },
              error: state.lookupError,
            };
          },
          async deleteUser(userId, shouldSoftDelete) {
            calls.push(`deleteUser:${userId}:${String(shouldSoftDelete)}`);
            return { error: state.deleteError };
          },
        },
      },
      from(table) {
        return {
          select(columns, options) {
            const filters: string[] = [];
            const result = () =>
              table === 'admin_users'
                ? { data: state.adminRow, error: state.adminError }
                : { count: state.counts[table] ?? 0, error: state.countError };
            const query = {
              eq(column: string, value: string) {
                filters.push(`${column}=${value}`);
                calls.push(`${table}:${columns}:${options?.head ? 'count' : 'rows'}:${filters.join('&')}`);
                return query;
              },
              maybeSingle: async () => result(),
              then<A, B>(
                resolve: (value: ReturnType<typeof result>) => A | PromiseLike<A>,
                reject?: (reason: unknown) => B | PromiseLike<B>,
              ) {
                return Promise.resolve(result()).then(resolve, reject);
              },
            };
            return query;
          },
        };
      },
    };
    return { client, calls };
  }

  const depsFor = (client: DeletionAdminClient, logs: string[] = []) =>
    supabaseAccountDeletionDeps(() => client, (message) => logs.push(message), () => NOW);

  it('finds the person a token belongs to and reads a block from the Admin API', async () => {
    const free = world();
    expect(await depsFor(free.client).userForToken(TOKEN)).toEqual({ id: USER_ID, blocked: false });
    expect(free.calls).toEqual([`getUser:${TOKEN}`, `getUserById:${USER_ID}`]);

    const blocked = world({ bannedUntil: '2126-01-01T00:00:00Z' });
    expect(await depsFor(blocked.client).userForToken(TOKEN)).toEqual({ id: USER_ID, blocked: true });

    const expired = world({ bannedUntil: '2026-01-01T00:00:00Z' });
    expect(await depsFor(expired.client).userForToken(TOKEN)).toEqual({ id: USER_ID, blocked: false });
  });

  it('treats a refused token as "not signed in" and a failed lookup as our failure', async () => {
    for (const status of [400, 401, 403]) {
      expect(await depsFor(world({ tokenError: { status } }).client).userForToken(TOKEN)).toBeNull();
    }
    expect(await depsFor(world({ tokenUser: null }).client).userForToken(TOKEN)).toBeNull();
    for (const tokenError of [{ status: 500 }, { status: 0 }, {}]) {
      await expect(depsFor(world({ tokenError }).client).userForToken(TOKEN)).rejects.toThrow();
    }
    await expect(
      depsFor(world({ lookupError: { message: 'down' } }).client).userForToken(TOKEN),
    ).rejects.toThrow();
  });

  it('asks the administrator list about this person only', async () => {
    const member = world({ adminRow: { user_id: USER_ID } });
    expect(await depsFor(member.client).isAdmin(USER_ID)).toBe(true);
    expect(member.calls).toEqual([`admin_users:user_id:rows:user_id=${USER_ID}`]);
    expect(await depsFor(world().client).isAdmin(USER_ID)).toBe(false);
    await expect(depsFor(world({ adminError: { message: 'down' } }).client).isAdmin(USER_ID)).rejects.toThrow();
  });

  it('deletes for real, never a soft delete that keeps the email', async () => {
    const { client, calls } = world();
    await depsFor(client).deleteUser(USER_ID);
    expect(calls).toEqual([`deleteUser:${USER_ID}:false`]);
    await expect(depsFor(world({ deleteError: { message: 'no' } }).client).deleteUser(USER_ID)).rejects.toThrow();
  });

  it('counts what is left in the three personal tables it may read', async () => {
    expect(CHECKED_PERSONAL_TABLES.map(({ table }) => table)).toEqual([
      'profiles',
      'saved_resources',
      'waitlist_alerts',
    ]);
    const clean = world();
    expect(await depsFor(clean.client).personalTablesLeft(USER_ID)).toEqual([]);
    expect(clean.calls).toEqual([
      `profiles:id:count:id=${USER_ID}`,
      `saved_resources:user_id:count:user_id=${USER_ID}`,
      `waitlist_alerts:user_id:count:user_id=${USER_ID}`,
    ]);
    const left = world({ counts: { profiles: 1, waitlist_alerts: 3 } });
    expect(await depsFor(left.client).personalTablesLeft(USER_ID)).toEqual(['profiles', 'waitlist_alerts']);
    await expect(
      depsFor(world({ countError: { message: 'denied' } }).client).personalTablesLeft(USER_ID),
    ).rejects.toThrow();
  });

  it('the service role is granted the reads this relies on', () => {
    const grants = readFileSync(
      new URL('../../supabase/migrations/0018_admin_user_management.sql', import.meta.url),
      'utf8',
    );
    for (const table of ['profiles', 'saved_resources', 'waitlist_alerts', 'admin_users']) {
      expect(grants).toContain(`grant select on public.${table} to service_role;`);
    }
  });

  it('deletes nothing when the server is not configured', async () => {
    const logs: string[] = [];
    const deps = supabaseAccountDeletionDeps(
      () => {
        throw new Error('missing Supabase environment');
      },
      (message) => logs.push(message),
    );
    const response = await handleAccountDeletion(request(), deps);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'delete_failed' });
    expect(logs).toEqual(['delete-account: could not check the sign-in']);
  });

  it('end to end with the client: the whole request, then the answers', async () => {
    const ok = world();
    const done = await handleAccountDeletion(request(), depsFor(ok.client));
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ deleted: true });
    expect(ok.calls).toEqual([
      `getUser:${TOKEN}`,
      `getUserById:${USER_ID}`,
      `admin_users:user_id:rows:user_id=${USER_ID}`,
      `deleteUser:${USER_ID}:false`,
      `profiles:id:count:id=${USER_ID}`,
      `saved_resources:user_id:count:user_id=${USER_ID}`,
      `waitlist_alerts:user_id:count:user_id=${USER_ID}`,
    ]);

    const admin = world({ adminRow: { user_id: USER_ID } });
    const refused = await handleAccountDeletion(request(), depsFor(admin.client));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'admin_account' });
    expect(admin.calls.some((call) => call.startsWith('deleteUser'))).toBe(false);

    const expired = world({ tokenError: { status: 403 } });
    const signedOut = await handleAccountDeletion(request(), depsFor(expired.client));
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({ error: 'not_signed_in' });
  });
});
