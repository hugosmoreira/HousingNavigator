/**
 * A signed-in person deletes their own account from the website.
 *
 * The work is done by the `delete-account` Edge Function, which the mobile
 * app calls in the same way. Its rules and answers are in
 * supabase/functions/_shared/accountDeletion.ts.
 */

import { clearPersistedSupabaseSession, type StorageLike } from '../lib/authSession';
import { requireSupabase, supabaseUrl } from '../lib/supabaseClient';

/** The word a person types to confirm. The function accepts only this. */
export const DELETE_CONFIRMATION_WORD = 'DELETE';

/** Public page that says what is deleted and what is kept. */
export const DELETE_ACCOUNT_PATH = '/delete-account/';

/** Where the browser goes after a delete. The page shows "your account is deleted" for this mark. */
export const ACCOUNT_DELETED_HASH = '#deleted';

export type AccountDeletionProblem =
  | 'not_signed_in'
  | 'admin_account'
  | 'account_blocked'
  | 'failed';

const MESSAGES: Record<AccountDeletionProblem, string> = {
  not_signed_in: 'You are signed out. Sign in again, then delete your account.',
  admin_account: 'This is an administrator account. It cannot be deleted here.',
  account_blocked: 'This account cannot be deleted here. Email us and we will help.',
  failed: 'We could not delete your account. Nothing was changed. Try again, or email us.',
};

export function accountDeletionMessage(problem: AccountDeletionProblem): string {
  return MESSAGES[problem];
}

export class AccountDeletionError extends Error {
  readonly problem: AccountDeletionProblem;

  constructor(problem: AccountDeletionProblem) {
    super(accountDeletionMessage(problem));
    this.name = 'AccountDeletionError';
    this.problem = problem;
  }
}

/** Turn the function's answer into one of the four things we tell a person. */
export function accountDeletionProblem(status: number | null, code: unknown): AccountDeletionProblem {
  if (code === 'admin_account' || code === 'account_blocked') return code;
  if (code === 'not_signed_in' || status === 401) return 'not_signed_in';
  return 'failed';
}

export function confirmationTyped(value: string): boolean {
  return value.trim() === DELETE_CONFIRMATION_WORD;
}

type InvokeResult = { data: unknown; error: unknown };
export type InvokeFunction = (name: string, options: { body: unknown }) => Promise<InvokeResult>;

async function invokeWithSession(name: string, options: { body: unknown }): Promise<InvokeResult> {
  const client = await requireSupabase();
  // supabase-js sends the signed-in person's access token with the request.
  return client.functions.invoke(name, options as { body: Record<string, unknown> });
}

/**
 * Ask the server to delete the signed-in person's account. Resolves only
 * when the server said the account is gone; otherwise throws an
 * `AccountDeletionError` with words that can be shown as they are.
 */
export async function deleteOwnAccount(invoke: InvokeFunction = invokeWithSession): Promise<void> {
  let result: InvokeResult;
  try {
    result = await invoke('delete-account', { body: { confirm: DELETE_CONFIRMATION_WORD } });
  } catch {
    throw new AccountDeletionError('failed');
  }

  if (!result.error) {
    if ((result.data as { deleted?: unknown } | null)?.deleted === true) return;
    throw new AccountDeletionError('failed');
  }

  let status: number | null = null;
  let code: unknown = null;
  const context = (result.error as { context?: unknown }).context;
  if (typeof Response !== 'undefined' && context instanceof Response) {
    status = context.status;
    try {
      code = ((await context.clone().json()) as { error?: unknown }).error;
    } catch {
      code = null;
    }
  }
  throw new AccountDeletionError(accountDeletionProblem(status, code));
}

export interface LocationLike {
  replace(url: string): void;
}

/**
 * After the server deleted the account: forget the stored sign-in and load
 * the public page from the server. A full page load, not a route change, so
 * nothing of the account is left in memory and the dashboard cannot send
 * the person to the sign-in page on the way.
 */
export function leaveDeletedAccount(
  location: LocationLike = window.location,
  storage?: StorageLike | null,
  projectUrl: string | null = supabaseUrl,
): void {
  if (projectUrl) {
    try {
      if (storage === undefined) clearPersistedSupabaseSession(projectUrl);
      else clearPersistedSupabaseSession(projectUrl, storage);
    } catch {
      // The account no longer exists, so a stored session cannot be used anyway.
    }
  }
  location.replace(`${DELETE_ACCOUNT_PATH}${ACCOUNT_DELETED_HASH}`);
}
