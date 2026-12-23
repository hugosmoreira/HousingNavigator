/**
 * Links in account emails (confirm sign-up, reset password, invitation).
 *
 * The emails carry a one-time token hash to our own pages instead of
 * Supabase's hosted verify URL. Two rules follow from that:
 *
 * - The token is redeemed in a separate, memory-only client. The session it
 *   creates is never stored, so a crafted link cannot sign a visitor in to
 *   someone else's account. That keeps the protection PKCE gives
 *   (see supabaseClient.ts) and still works on a different device from the
 *   one that asked for the email.
 * - Nothing is redeemed on page load, only when the person presses a button.
 *   Mail scanners that open links therefore cannot use the link up.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

export type EmailLinkType = 'email' | 'recovery' | 'invite';

export interface EmailLink {
  tokenHash: string;
  type: EmailLinkType;
}

const LINK_TYPES: readonly string[] = ['email', 'recovery', 'invite'];

export function parseEmailLink(search: string, allowed: readonly EmailLinkType[]): EmailLink | null {
  const params = new URLSearchParams(search);
  const tokenHash = params.get('token_hash') ?? '';
  const type = params.get('type') ?? '';
  if (!/^[A-Za-z0-9_-]{20,256}$/.test(tokenHash)) return null;
  if (!LINK_TYPES.includes(type) || !allowed.includes(type as EmailLinkType)) return null;
  return { tokenHash, type: type as EmailLinkType };
}

/** What Supabase's own verify URL sent back, for links in its older email format. */
export function hostedLinkOutcome(search: string, hash: string): 'confirmed' | 'failed' | null {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  if (query.has('error') || query.has('error_code') || fragment.has('error') || fragment.has('error_code')) {
    return 'failed';
  }
  return query.has('code') ? 'confirmed' : null;
}

/** The parts of the Supabase client used here. */
export type EmailLinkClient = { auth: Pick<SupabaseClient['auth'], 'verifyOtp' | 'updateUser' | 'signOut' | 'mfa'> };

/** A client that keeps its session in memory and never touches the visitor's own. */
export async function createEmailLinkClient(): Promise<EmailLinkClient> {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (!url || !anonKey) throw new Error('Supabase client not configured.');
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: 'housing-navigator-email-link',
    },
  });
}

function errorCode(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error ? String(error.code ?? '') : '';
}

function errorStatus(error: unknown): number {
  return error && typeof error === 'object' && 'status' in error ? Number(error.status) || 0 : 0;
}

/** True when the link itself is the problem, so trying it again cannot help. */
function linkIsSpent(error: unknown): boolean {
  if (['otp_expired', 'validation_failed', 'user_not_found', 'flow_state_expired'].includes(errorCode(error))) return true;
  return errorStatus(error) === 403;
}

/** End the throwaway session. Best effort: it only ever lived in memory. */
async function discardSession(client: EmailLinkClient): Promise<void> {
  try {
    await client.auth.signOut({ scope: 'local' });
  } catch {
    // The page keeps no credential either way.
  }
}

export async function confirmEmail(
  client: EmailLinkClient,
  link: EmailLink,
): Promise<'confirmed' | 'expired' | 'retry'> {
  try {
    const { error } = await client.auth.verifyOtp({ token_hash: link.tokenHash, type: link.type });
    if (error) return linkIsSpent(error) ? 'expired' : 'retry';
  } catch {
    return 'retry';
  }
  await discardSession(client);
  return 'confirmed';
}

export type PasswordLinkResult =
  | { status: 'done' }
  | { status: 'expired' }
  /** The account has two-factor sign-in, which a new password also needs. */
  | { status: 'code-required' }
  | { status: 'error'; message: string };

export interface PasswordLinkFlow {
  submit(password: string, code?: string): Promise<PasswordLinkResult>;
}

/**
 * Set a password from a reset or invitation link. The link is redeemed once,
 * on the first submit; later submits (a rejected password, a two-factor code)
 * reuse the in-memory session.
 */
export function createPasswordLinkFlow(client: EmailLinkClient, link: EmailLink): PasswordLinkFlow {
  let redeemed = false;
  return {
    async submit(password, code) {
      try {
        if (!redeemed) {
          const { error } = await client.auth.verifyOtp({ token_hash: link.tokenHash, type: link.type });
          if (error) {
            return linkIsSpent(error)
              ? { status: 'expired' }
              : { status: 'error', message: passwordErrorMessage(error) };
          }
          redeemed = true;
        }
        if (code) {
          const { data, error } = await client.auth.mfa.listFactors();
          const factor = data?.totp[0];
          if (error || !factor) return { status: 'error', message: passwordErrorMessage(error) };
          const { error: codeError } = await client.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
          if (codeError) {
            return { status: 'error', message: 'That code did not work. Enter the newest code from your authenticator app.' };
          }
        }
        const { error } = await client.auth.updateUser({ password });
        if (error) {
          return errorCode(error) === 'insufficient_aal'
            ? { status: 'code-required' }
            : { status: 'error', message: passwordErrorMessage(error) };
        }
      } catch (error) {
        return { status: 'error', message: passwordErrorMessage(error) };
      }
      await discardSession(client);
      return { status: 'done' };
    },
  };
}

function passwordErrorMessage(error: unknown): string {
  switch (errorCode(error)) {
    case 'weak_password':
      return 'That password is too easy to guess. Try a longer one.';
    case 'same_password':
      return 'That is your current password. Choose a different one.';
    case 'over_request_rate_limit':
      return 'Too many tries. Wait a few minutes and try again.';
    default:
      return 'We could not update your password. Please try again.';
  }
}

/** Plain wording for a failed sign-up or a failed "send it again". */
export function accountEmailErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : '';
  const code = errorCode(error);
  if (/timed out/i.test(raw)) {
    return 'This is taking longer than expected. Check your connection and try again.';
  }
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit') {
    return 'We just sent an email, or are sending too many right now. Wait a few minutes and try again.';
  }
  if (code === 'weak_password') return 'That password is too easy to guess. Try a longer one.';
  if (code === 'email_address_invalid') return 'That email address does not look right. Check it and try again.';
  if (code === 'user_already_exists' || code === 'email_exists') {
    return 'An account already uses this email. Sign in, or reset your password.';
  }
  if (code === 'captcha_failed') return 'The security check did not pass. Please try it again.';
  if (code === 'email_address_not_authorized' || /sending .*email/i.test(raw)) {
    return 'We could not send the confirmation email right now. Please try again later.';
  }
  return 'Something went wrong on our side. Please try again.';
}
