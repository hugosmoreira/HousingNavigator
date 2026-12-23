import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { KeyRound, CheckCircle2 } from 'lucide-react';
import { usePublicAuth } from '../auth/PublicAuthContext';
import {
  createEmailLinkClient,
  createPasswordLinkFlow,
  parseEmailLink,
  type PasswordLinkFlow,
} from '../lib/accountEmailLinks';

const MIN_PASSWORD_LENGTH = 8;

export default function ResetPassword() {
  const { updatePassword, session, loading, configured } = usePublicAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset and invitation emails link here with a one-time token, redeemed
  // when the form is submitted (see lib/accountEmailLinks). Without one, the
  // page uses the session this browser already has, which is also how links in
  // Supabase's older email format arrive.
  const location = useLocation();
  const [link] = useState(() => parseEmailLink(location.search, ['recovery', 'invite']));
  const flow = useRef<PasswordLinkFlow | null>(null);
  const [linkExpired, setLinkExpired] = useState(false);
  const [codeRequired, setCodeRequired] = useState(false);
  const [code, setCode] = useState('');
  const invited = link?.type === 'invite';
  const noRecoverySession = linkExpired || (configured && !link && !loading && !session);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setError('Those passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      if (link) {
        flow.current ??= createPasswordLinkFlow(await createEmailLinkClient(), link);
        const result = await flow.current.submit(password, codeRequired ? code.trim() : undefined);
        if (result.status === 'done') setDone(true);
        else if (result.status === 'expired') setLinkExpired(true);
        else if (result.status === 'code-required') setCodeRequired(true);
        else setError(result.message);
        return;
      }
      await updatePassword(password);
      setDone(true);
    } catch (err) {
      const raw = err instanceof Error ? err.message : '';
      setError(
        /timed out/i.test(raw)
          ? 'This is taking longer than expected. Check your connection and try again.'
          : /session|auth|jwt|expired/i.test(raw)
            ? 'Your reset link has expired. Request a new one and try again.'
            : 'We could not update your password. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="bg-surface min-h-screen py-16">
      <div className="max-w-md mx-auto px-6 lg:px-12">
        <header className="mb-8">
          <p className="text-sm font-semibold uppercase tracking-wider text-primary mb-3">
            {invited ? 'Welcome' : 'Reset password'}
          </p>
          <h1 className="text-3xl lg:text-4xl font-headline font-bold text-on-surface mb-3 tracking-tight">
            {invited ? 'Choose your password' : 'Choose a new password'}
          </h1>
          <p className="text-on-surface-variant text-sm leading-relaxed">
            Pick a password you don't use anywhere else. It needs to be at least
            {' '}{MIN_PASSWORD_LENGTH} characters.
          </p>
        </header>

        {!configured && (
          <div className="mb-6 rounded-xl border border-yellow-200 bg-yellow-50 px-4 py-3 text-sm text-yellow-900">
            Accounts are unavailable — Supabase is not configured.
          </div>
        )}

        {done ? (
          <div className="bg-surface-container-lowest border border-surface-container-highest rounded-2xl p-6 lg:p-8">
            <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-4">
              <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
            </div>
            <h2 className="text-lg font-headline font-bold text-on-surface mb-2">
              {invited ? 'Your account is ready' : 'Password updated'}
            </h2>
            <p className="text-sm text-on-surface-variant leading-relaxed mb-5">
              {link
                ? 'Sign in with your new password to continue.'
                : "You're all set. You can now use your new password."}
            </p>
            <button
              type="button"
              onClick={() => navigate(link ? '/login' : '/dashboard', { replace: true })}
              className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-primary text-on-primary font-semibold text-sm px-5 py-2.5 hover:bg-primary-dim"
            >
              {link ? 'Sign in' : 'Go to your dashboard'}
            </button>
          </div>
        ) : noRecoverySession ? (
          <div className="bg-surface-container-lowest border border-surface-container-highest rounded-2xl p-6 lg:p-8">
            <p className="text-sm text-on-surface-variant leading-relaxed mb-4">
              {invited
                ? 'This invitation link did not work. It may have expired or already been used. Ask the person who invited you for a new one, or set a password with the button below.'
                : 'This password-reset link did not work. It may have expired or already been used. Request a new one and open the latest email.'}
            </p>
            <Link
              to="/forgot-password"
              className="inline-flex items-center justify-center gap-2 rounded-full bg-primary text-on-primary font-semibold text-sm px-5 py-2.5 hover:bg-primary-dim"
            >
              Request a new link
            </Link>
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="bg-surface-container-lowest border border-surface-container-highest rounded-2xl p-6 lg:p-8 space-y-4"
          >
            <label className="block">
              <span className="text-sm font-medium text-on-surface">New password</span>
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-xl border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none"
              />
            </label>

            <label className="block">
              <span className="text-sm font-medium text-on-surface">Confirm new password</span>
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className="mt-1 w-full rounded-xl border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none"
              />
            </label>

            {codeRequired && (
              <label className="block">
                <span className="text-sm font-medium text-on-surface">Authenticator code</span>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  autoFocus
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none"
                />
                <span className="text-xs text-on-surface-variant mt-1 block">
                  This account uses two-factor sign-in. Enter the 6-digit code from your authenticator app.
                </span>
              </label>
            )}

            {error && (
              <div className="rounded-lg border border-error/30 bg-error/5 px-3 py-2 text-sm text-error">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !configured}
              className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-primary text-on-primary font-semibold text-sm px-5 py-2.5 hover:bg-primary-dim disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <KeyRound className="w-4 h-4" aria-hidden="true" />
              {submitting ? 'Updating…' : 'Update password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
