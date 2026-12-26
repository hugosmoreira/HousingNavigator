// The request rules of the `delete-account` Edge Function.
//
// This file has no Deno and no Supabase import, so the rules can be tested
// with plain Request and Response objects (src/security/accountDeletion.test.ts).
// The Edge Function supplies the four database and Auth calls as `deps`.
//
// Contract, shared with the mobile app and the website:
//   POST, `Authorization: Bearer <the signed-in user's access token>`,
//   JSON body {"confirm":"DELETE"}
//   200 {"deleted":true}                  the account and its personal rows are gone
//   400 {"error":"confirmation_required"} the body is not exactly that
//   401 {"error":"not_signed_in"}         no valid user token
//   403 {"error":"admin_account"}         administrators cannot delete themselves here
//   403 {"error":"account_blocked"}       an administrator blocked this account
//   405 {"error":"method_not_allowed"}    anything but POST (OPTIONS answers CORS)
//   500 {"error":"delete_failed"}         anything else; nothing personal is logged

/** The word a person confirms with. It is the whole request body: {"confirm":"DELETE"}. */
export const DELETE_ACCOUNT_CONFIRMATION = 'DELETE';

/** The real body is 20 bytes. Anything much larger is not this request. */
export const DELETE_ACCOUNT_MAX_BODY_BYTES = 1_024;

// The mobile app sends no Origin header and the website sends its own, so
// the answer does not depend on the origin. The bearer token is the only
// thing that authorizes the request.
export const DELETE_ACCOUNT_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-client-info, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export type DeleteAccountErrorCode =
  | 'method_not_allowed'
  | 'not_signed_in'
  | 'confirmation_required'
  | 'admin_account'
  | 'account_blocked'
  | 'delete_failed';

export interface AccountDeletionUser {
  id: string;
  /** True while an administrator's block on the account is in force. */
  blocked: boolean;
}

export interface AccountDeletionDeps {
  /**
   * The user a bearer token belongs to. Null when the token is missing,
   * expired or not a user token. Throws when the lookup itself failed.
   */
  userForToken(token: string): Promise<AccountDeletionUser | null>;
  /** True when the user is an administrator. Throws when the lookup failed. */
  isAdmin(userId: string): Promise<boolean>;
  /** Permanently delete the Auth user. Throws when it did not happen. */
  deleteUser(userId: string): Promise<void>;
  /**
   * Names of the personal tables that still hold a row for the user after
   * the delete. Empty when everything is gone. Throws when it cannot tell.
   */
  personalTablesLeft(userId: string): Promise<string[]>;
  /** Server log. Receives fixed words and table names only, never a person's data. */
  log(message: string): void;
}

// ---------------------------------------------------------------------------
// The four calls, made with a Supabase service-role client
// ---------------------------------------------------------------------------

interface QueryResult {
  data?: unknown;
  count?: number | null;
  error: unknown;
}

interface Query extends PromiseLike<QueryResult> {
  eq(column: string, value: string): Query;
  maybeSingle(): PromiseLike<QueryResult>;
}

/** The few parts of a supabase-js client this function uses. */
export interface DeletionAdminClient {
  auth: {
    getUser(token: string): Promise<{
      data: { user: { id: string } | null } | null;
      error: { status?: number } | null;
    }>;
    admin: {
      getUserById(userId: string): Promise<{
        data: { user: { banned_until?: string | null } | null } | null;
        error: unknown;
      }>;
      deleteUser(userId: string, shouldSoftDelete?: boolean): Promise<{ error: unknown }>;
    };
  };
  from(table: string): {
    select(columns: string, options?: { count?: 'exact'; head?: boolean }): Query;
  };
}

// The personal tables the service role may read (migrations 0016 and 0018).
// notification_events is insert-only for the service role, so it is covered
// by the cascade and by scripts/testAccountDeletionDatabase.mjs, not by a read.
export const CHECKED_PERSONAL_TABLES: ReadonlyArray<{ table: string; column: string }> = [
  { table: 'profiles', column: 'id' },
  { table: 'saved_resources', column: 'user_id' },
  { table: 'waitlist_alerts', column: 'user_id' },
];

/**
 * `getClient` returns the service-role client, or throws when the server
 * is not configured. Every call below then throws, and the handler answers
 * 500 delete_failed without deleting anything.
 */
export function supabaseAccountDeletionDeps(
  getClient: () => DeletionAdminClient,
  log: (message: string) => void,
  now: () => Date = () => new Date(),
): AccountDeletionDeps {
  return {
    async userForToken(token) {
      const { data, error } = await getClient().auth.getUser(token);
      if (error) {
        // 4xx: the token is expired, malformed or belongs to a deleted user.
        // Anything else (no network, 5xx) is our failure, not a signed-out caller.
        const status = Number(error.status ?? 0);
        if (status >= 400 && status < 500) return null;
        throw new Error('auth lookup failed');
      }
      const userId = data?.user?.id;
      if (!userId) return null;
      // The Admin API is the reliable place to read a block.
      const full = await getClient().auth.admin.getUserById(userId);
      if (full.error || !full.data?.user) throw new Error('auth user lookup failed');
      return { id: userId, blocked: blockInForce(full.data.user.banned_until, now()) };
    },

    async isAdmin(userId) {
      const { data, error } = await getClient()
        .from('admin_users')
        .select('user_id')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) throw new Error('admin lookup failed');
      return Boolean(data);
    },

    async deleteUser(userId) {
      // false = a real delete, not a soft delete that would keep the email.
      const { error } = await getClient().auth.admin.deleteUser(userId, false);
      if (error) throw new Error('delete failed');
    },

    async personalTablesLeft(userId) {
      const results = await Promise.all(
        CHECKED_PERSONAL_TABLES.map(({ table, column }) =>
          getClient().from(table).select(column, { count: 'exact', head: true }).eq(column, userId),
        ),
      );
      const left: string[] = [];
      results.forEach((result, index) => {
        if (result.error) throw new Error('personal table check failed');
        if ((result.count ?? 0) > 0) left.push(CHECKED_PERSONAL_TABLES[index].table);
      });
      return left;
    },

    log,
  };
}

// ---------------------------------------------------------------------------
// The request rules
// ---------------------------------------------------------------------------

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...DELETE_ACCOUNT_CORS_HEADERS },
  });
}

function failure(code: DeleteAccountErrorCode, status: number): Response {
  return json({ error: code }, status);
}

/** The token of an `Authorization: Bearer <token>` header, or '' when there is none. */
export function bearerToken(header: string | null): string {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '');
  return match ? match[1] : '';
}

/** True only for the exact body {"confirm":"DELETE"}: one key, that value. */
export function deletionConfirmed(body: unknown): boolean {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  const keys = Object.keys(body);
  return (
    keys.length === 1 &&
    keys[0] === 'confirm' &&
    (body as { confirm: unknown }).confirm === DELETE_ACCOUNT_CONFIRMATION
  );
}

/** True while a Supabase Auth `banned_until` time is still in the future. */
export function blockInForce(bannedUntil: unknown, now: Date = new Date()): boolean {
  if (typeof bannedUntil !== 'string' || !bannedUntil) return false;
  const until = Date.parse(bannedUntil);
  return Number.isFinite(until) && until > now.getTime();
}

async function readConfirmation(req: Request): Promise<boolean> {
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > DELETE_ACCOUNT_MAX_BODY_BYTES) return false;
  let text: string;
  try {
    text = await req.text();
  } catch {
    return false;
  }
  if (text.length > DELETE_ACCOUNT_MAX_BODY_BYTES) return false;
  try {
    return deletionConfirmed(JSON.parse(text));
  } catch {
    return false;
  }
}

/**
 * Answer one request. The order matters: who is asking is settled before
 * the body is read, an administrator or a blocked account is refused before
 * anything is deleted, and success is reported only after the personal
 * tables were checked.
 */
export async function handleAccountDeletion(
  req: Request,
  deps: AccountDeletionDeps,
): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: DELETE_ACCOUNT_CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    const response = failure('method_not_allowed', 405);
    response.headers.set('Allow', 'POST, OPTIONS');
    return response;
  }

  const token = bearerToken(req.headers.get('authorization'));
  if (!token) return failure('not_signed_in', 401);

  let user: AccountDeletionUser | null;
  try {
    user = await deps.userForToken(token);
  } catch {
    deps.log('delete-account: could not check the sign-in');
    return failure('delete_failed', 500);
  }
  if (!user) return failure('not_signed_in', 401);

  if (!(await readConfirmation(req))) return failure('confirmation_required', 400);

  let admin: boolean;
  try {
    admin = await deps.isAdmin(user.id);
  } catch {
    // Not knowing is treated as a refusal: an administrator account must
    // never be deleted because a lookup failed.
    deps.log('delete-account: could not check the administrator list');
    return failure('delete_failed', 500);
  }
  if (admin) return failure('admin_account', 403);
  if (user.blocked) return failure('account_blocked', 403);

  try {
    await deps.deleteUser(user.id);
  } catch {
    deps.log('delete-account: the account could not be deleted');
    return failure('delete_failed', 500);
  }

  let left: string[];
  try {
    left = await deps.personalTablesLeft(user.id);
  } catch {
    deps.log('delete-account: the account is deleted, but its tables could not be checked');
    return failure('delete_failed', 500);
  }
  if (left.length > 0) {
    deps.log(`delete-account: the account is deleted, but rows remain in: ${left.join(', ')}`);
    return failure('delete_failed', 500);
  }

  deps.log('delete-account: one account deleted');
  return json({ deleted: true }, 200);
}
