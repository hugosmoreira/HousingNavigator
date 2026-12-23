import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  accountEmailErrorMessage,
  confirmEmail,
  createPasswordLinkFlow,
  hostedLinkOutcome,
  parseEmailLink,
  type EmailLink,
  type EmailLinkClient,
} from './accountEmailLinks';

const HASH = 'pkce_0123456789abcdef0123456789abcdef';
const link: EmailLink = { tokenHash: HASH, type: 'recovery' };
const authError = (code: string, status = 422) => Object.assign(new Error(code), { code, status });

function fakeClient() {
  const auth = {
    verifyOtp: vi.fn(async (_: unknown): Promise<{ error: unknown }> => ({ error: null })),
    updateUser: vi.fn(async (_: unknown): Promise<{ error: unknown }> => ({ error: null })),
    signOut: vi.fn(async (_: unknown) => ({ error: null })),
    mfa: {
      listFactors: vi.fn(async () => ({ data: { totp: [{ id: 'factor-1' }] }, error: null })),
      challengeAndVerify: vi.fn(async (_: unknown): Promise<{ error: unknown }> => ({ error: null })),
    },
  };
  return { auth, client: { auth } as unknown as EmailLinkClient };
}

describe('reading email links', () => {
  it('accepts only a well-formed token of a type the page handles', () => {
    expect(parseEmailLink(`?token_hash=${HASH}&type=email`, ['email'])).toEqual({ tokenHash: HASH, type: 'email' });
    expect(parseEmailLink(`?token_hash=${HASH}&type=recovery`, ['email'])).toBeNull();
    expect(parseEmailLink(`?token_hash=${HASH}&type=magiclink`, ['email', 'recovery', 'invite'])).toBeNull();
    expect(parseEmailLink('?token_hash=short&type=email', ['email'])).toBeNull();
    expect(parseEmailLink(`?token_hash=${HASH}%3Cscript%3E&type=email`, ['email'])).toBeNull();
    expect(parseEmailLink('', ['email'])).toBeNull();
  });

  it('understands what the hosted verify URL returns', () => {
    expect(hostedLinkOutcome('?code=abc', '')).toBe('confirmed');
    expect(hostedLinkOutcome('', '#error=access_denied&error_code=otp_expired')).toBe('failed');
    expect(hostedLinkOutcome('?error=access_denied&code=abc', '')).toBe('failed');
    expect(hostedLinkOutcome('', '')).toBeNull();
  });
});

describe('confirmEmail', () => {
  it('redeems the token and drops the session it created', async () => {
    const { auth, client } = fakeClient();
    expect(await confirmEmail(client, { tokenHash: HASH, type: 'email' })).toBe('confirmed');
    expect(auth.verifyOtp).toHaveBeenCalledWith({ token_hash: HASH, type: 'email' });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('tells a spent link apart from a temporary failure', async () => {
    const { auth, client } = fakeClient();
    auth.verifyOtp.mockResolvedValueOnce({ error: authError('otp_expired', 403) });
    expect(await confirmEmail(client, link)).toBe('expired');
    auth.verifyOtp.mockResolvedValueOnce({ error: authError('unexpected_failure', 500) });
    expect(await confirmEmail(client, link)).toBe('retry');
    auth.verifyOtp.mockRejectedValueOnce(new Error('network'));
    expect(await confirmEmail(client, link)).toBe('retry');
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('still counts as confirmed when dropping the session fails', async () => {
    const { auth, client } = fakeClient();
    auth.signOut.mockRejectedValueOnce(new Error('network'));
    expect(await confirmEmail(client, link)).toBe('confirmed');
  });
});

describe('createPasswordLinkFlow', () => {
  it('redeems nothing until a password is submitted, then only once', async () => {
    const { auth, client } = fakeClient();
    const flow = createPasswordLinkFlow(client, link);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    auth.updateUser.mockResolvedValueOnce({ error: authError('weak_password') });
    expect(await flow.submit('password')).toMatchObject({ status: 'error', message: expect.stringContaining('too easy') });
    expect(await flow.submit('a much longer one')).toEqual({ status: 'done' });
    expect(auth.verifyOtp).toHaveBeenCalledTimes(1);
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });

  it('reports an expired link without trying to change the password', async () => {
    const { auth, client } = fakeClient();
    auth.verifyOtp.mockResolvedValueOnce({ error: authError('otp_expired', 403) });
    expect(await createPasswordLinkFlow(client, link).submit('new password')).toEqual({ status: 'expired' });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('asks an account with two-factor sign-in for its code', async () => {
    const { auth, client } = fakeClient();
    const flow = createPasswordLinkFlow(client, link);
    auth.updateUser.mockResolvedValueOnce({ error: authError('insufficient_aal', 401) });
    expect(await flow.submit('new password')).toEqual({ status: 'code-required' });

    auth.mfa.challengeAndVerify.mockResolvedValueOnce({ error: authError('mfa_verification_failed') });
    expect(await flow.submit('new password', '000000')).toMatchObject({ status: 'error', message: expect.stringContaining('code') });
    expect(auth.updateUser).toHaveBeenCalledTimes(1);

    expect(await flow.submit('new password', '123456')).toEqual({ status: 'done' });
    expect(auth.mfa.challengeAndVerify).toHaveBeenLastCalledWith({ factorId: 'factor-1', code: '123456' });
  });
});

describe('accountEmailErrorMessage', () => {
  it('never shows a raw server message', () => {
    expect(accountEmailErrorMessage(authError('over_email_send_rate_limit', 429))).toMatch(/Wait a few minutes/);
    expect(accountEmailErrorMessage(authError('email_address_not_authorized'))).toMatch(/could not send/);
    expect(accountEmailErrorMessage(new Error('Error sending confirmation email'))).toMatch(/could not send/);
    expect(accountEmailErrorMessage(new Error('signUp timed out after 15000ms'))).not.toMatch(/ms|signUp/);
    expect(accountEmailErrorMessage(new Error('duplicate key value violates constraint'))).toBe('Something went wrong on our side. Please try again.');
  });
});

describe('account email templates', () => {
  const cases = [
    ['confirm-signup.html', '/auth/confirm', 'email'],
    ['reset-password.html', '/reset-password', 'recovery'],
    ['invite.html', '/reset-password', 'invite'],
  ] as const;

  it.each(cases)('%s links to %s on our own site', (file, path, type) => {
    const html = readFileSync(new URL(`../../supabase/templates/${file}`, import.meta.url), 'utf8');
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1].replace(/&amp;/g, '&'));
    const target = `{{ .SiteURL }}${path}?token_hash={{ .TokenHash }}&type=${type}`;
    expect(hrefs.filter((href) => href === target)).toHaveLength(2);
    expect(html).not.toMatch(/localhost|supabase|ConfirmationURL/i);
    const sent = target.replace('{{ .SiteURL }}', 'https://housingnavigator.us').replace('{{ .TokenHash }}', HASH);
    expect(parseEmailLink(new URL(sent).search, [type])).toEqual({ tokenHash: HASH, type });
  });
});
