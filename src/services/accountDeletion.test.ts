import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/supabaseClient', () => ({
  supabaseUrl: 'https://exampleproject.supabase.co',
  requireSupabase: async () => {
    throw new Error('the tests pass their own function caller');
  },
}));

import {
  ACCOUNT_DELETED_HASH,
  AccountDeletionError,
  DELETE_ACCOUNT_PATH,
  DELETE_CONFIRMATION_WORD,
  type InvokeFunction,
  accountDeletionMessage,
  accountDeletionProblem,
  confirmationTyped,
  deleteOwnAccount,
  leaveDeletedAccount,
} from './accountDeletion';
import {
  DELETE_ACCOUNT_CONFIRMATION,
  deletionConfirmed,
} from '../../supabase/functions/_shared/accountDeletion.ts';

/** What supabase-js hands back when the function answers with an error status. */
function httpError(status: number, body: unknown): { data: null; error: { context: Response } } {
  return {
    data: null,
    error: {
      context: new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    },
  };
}

async function problemOf(invoke: InvokeFunction): Promise<string> {
  try {
    await deleteOwnAccount(invoke);
  } catch (error) {
    expect(error).toBeInstanceOf(AccountDeletionError);
    return (error as AccountDeletionError).problem;
  }
  return 'deleted';
}

describe('deleting your own account from the website', () => {
  it('sends exactly the request the function accepts', async () => {
    const invoke = vi.fn<InvokeFunction>(async () => ({ data: { deleted: true }, error: null }));
    await deleteOwnAccount(invoke);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('delete-account', { body: { confirm: 'DELETE' } });
    expect(DELETE_CONFIRMATION_WORD).toBe(DELETE_ACCOUNT_CONFIRMATION);
    expect(deletionConfirmed(invoke.mock.calls[0][1].body)).toBe(true);
  });

  it('counts only {"deleted":true} as done', async () => {
    expect(await problemOf(async () => ({ data: { deleted: true }, error: null }))).toBe('deleted');
    expect(await problemOf(async () => ({ data: { deleted: false }, error: null }))).toBe('failed');
    expect(await problemOf(async () => ({ data: null, error: null }))).toBe('failed');
    expect(await problemOf(async () => ({ data: 'ok', error: null }))).toBe('failed');
  });

  it('tells the four problems apart', async () => {
    expect(await problemOf(async () => httpError(401, { error: 'not_signed_in' }))).toBe('not_signed_in');
    expect(await problemOf(async () => httpError(403, { error: 'admin_account' }))).toBe('admin_account');
    expect(await problemOf(async () => httpError(403, { error: 'account_blocked' }))).toBe('account_blocked');
    expect(await problemOf(async () => httpError(500, { error: 'delete_failed' }))).toBe('failed');
    expect(await problemOf(async () => httpError(400, { error: 'confirmation_required' }))).toBe('failed');
    expect(await problemOf(async () => httpError(405, { error: 'method_not_allowed' }))).toBe('failed');
  });

  it('treats an answer it cannot read, or no answer, as "not deleted"', async () => {
    const notJson = { data: null, error: { context: new Response('<html>', { status: 502 }) } };
    expect(await problemOf(async () => notJson)).toBe('failed');
    expect(await problemOf(async () => ({ data: null, error: { message: 'Failed to fetch' } }))).toBe('failed');
    expect(
      await problemOf(async () => {
        throw new Error('offline');
      }),
    ).toBe('failed');
    expect(accountDeletionProblem(401, null)).toBe('not_signed_in');
    expect(accountDeletionProblem(null, undefined)).toBe('failed');
  });

  it('has plain words for every problem, with nothing technical in them', () => {
    for (const problem of ['not_signed_in', 'admin_account', 'account_blocked', 'failed'] as const) {
      const message = accountDeletionMessage(problem);
      expect(message.length).toBeGreaterThan(20);
      expect(message).not.toMatch(/error|http|json|token|undefined|_/i);
      expect(new AccountDeletionError(problem).message).toBe(message);
    }
    expect(accountDeletionMessage('failed')).toContain('Nothing was changed.');
  });

  it('accepts only the typed word', () => {
    expect(confirmationTyped('DELETE')).toBe(true);
    expect(confirmationTyped('  DELETE ')).toBe(true);
    expect(confirmationTyped('delete')).toBe(false);
    expect(confirmationTyped('DELETE!')).toBe(false);
    expect(confirmationTyped('')).toBe(false);
  });

  it('after a delete: forgets the stored sign-in, then loads the public page', () => {
    const removed: string[] = [];
    const visited: string[] = [];
    leaveDeletedAccount(
      { replace: (url) => visited.push(`${removed.length}:${url}`) },
      { removeItem: (key) => removed.push(key) },
    );
    expect(removed).toEqual([
      'sb-exampleproject-auth-token',
      'sb-exampleproject-auth-token-code-verifier',
      'sb-exampleproject-auth-token-user',
    ]);
    // The three keys were gone before the page was replaced.
    expect(visited).toEqual([`3:${DELETE_ACCOUNT_PATH}${ACCOUNT_DELETED_HASH}`]);
    expect(visited[0]).toBe('3:/delete-account/#deleted');
  });

  it('still leaves the page when the browser has no storage', () => {
    const visited: string[] = [];
    leaveDeletedAccount({ replace: (url) => visited.push(url) }, null);
    leaveDeletedAccount(
      { replace: (url) => visited.push(url) },
      {
        removeItem: () => {
          throw new Error('storage is blocked');
        },
      },
    );
    expect(visited).toEqual(['/delete-account/#deleted', '/delete-account/#deleted']);
  });
});
