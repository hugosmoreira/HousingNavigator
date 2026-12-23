import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { LogIn } from 'lucide-react';
import { AdminVerificationError, useAdminAuth } from '../admin/AdminAuthContext';
import { usePublicAuth } from '../auth/PublicAuthContext';
import {
  resolvePostLoginDestination,
  resolvePublicLoginTarget,
} from '../auth/loginRouting';
import ResendConfirmation from '../components/ResendConfirmation';
import TurnstileChallenge, {
  isTurnstileConfigured,
} from '../components/TurnstileChallenge';

interface LocationState {
  from?: string;
}

export default function Login() {
  const { session, isAuthed, configured } = usePublicAuth();
  // Membership, not full access: an admin who still needs a two-factor code
  // goes to the admin area, where RequireAdmin forwards to /admin/verify.
  const { signIn, isAdminMember, loading: adminLoading } = useAdminAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state ?? {}) as LocationState;
  const target = resolvePublicLoginTarget(state.from);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmedEmail, setUnconfirmedEmail] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaGeneration, setCaptchaGeneration] = useState(0);
  const [postLoginDestination, setPostLoginDestination] = useState<string | null>(
    null,
  );

  // Wait for both the session and admin membership before choosing a route.
  useEffect(() => {
    if (!isAuthed || submitting || adminLoading) return;

    const destination =
      postLoginDestination ??
      resolvePostLoginDestination({
        hasSession: Boolean(session),
        isAdmin: isAdminMember,
        publicTarget: target,
      });

    if (destination) navigate(destination, { replace: true });
  }, [
    adminLoading,
    isAdminMember,
    isAuthed,
    navigate,
    postLoginDestination,
    session,
    submitting,
    target,
  ]);

  const unconfirmedNotice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (unconfirmedEmail) unconfirmedNotice.current?.scrollIntoView({ block: 'nearest' });
  }, [unconfirmedEmail]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setUnconfirmedEmail(null);
    if (isTurnstileConfigured && !captchaToken) {
      setError('Please complete the security check.');
      return;
    }
    setSubmitting(true);
    try {
      const adminAccount = await signIn(
        email.trim(),
        password,
        captchaToken ?? undefined,
      );
      setPostLoginDestination(
        resolvePostLoginDestination({
          hasSession: true,
          isAdmin: adminAccount,
          publicTarget: target,
        }),
      );
    } catch (err) {
      if (err instanceof AdminVerificationError) {
        // The password was accepted; only the optional admin lookup failed.
        // Continue as a regular account instead of showing an internal error.
        setPostLoginDestination(target);
        return;
      }
      if (err && typeof err === 'object' && 'code' in err && err.code === 'email_not_confirmed') {
        setUnconfirmedEmail(email.trim());
        return;
      }
      const raw = err instanceof Error ? err.message : '';
      // Map internal/implementation messages to user-facing copy; let
      // already-friendly Supabase messages (e.g. "Invalid login credentials")
      // through unchanged.
      const message = /timed out/i.test(raw)
        ? 'This is taking longer than expected. Check your connection and try again.'
        : /Supabase not configured/i.test(raw)
          ? 'Accounts are temporarily unavailable.'
          : raw || 'Sign in failed.';
      setError(message);
    } finally {
      setSubmitting(false);
      if (isTurnstileConfigured) {
        setCaptchaToken(null);
        setCaptchaGeneration((value) => value + 1);
      }
    }
  }

  return (
    <div className="bg-surface min-h-screen py-16">
      <div className="max-w-md mx-auto px-6 lg:px-12">
        <header className="mb-8">
          <p className="text-sm font-semibold uppercase tracking-wider text-primary mb-3">
            Welcome back
          </p>
          <h1 className="text-3xl lg:text-4xl font-headline font-bold text-on-surface mb-3 tracking-tight">
            Sign in to your account
          </h1>
          <p className="text-on-surface-variant text-sm leading-relaxed">
            Save resources, follow waitlists, and get notified when openings
            change. Browsing the directory does not require an account.
          </p>
        </header>

        {!configured && (
          <div className="mb-6 rounded-xl border border-yellow-200 bg-yellow-50 px-4 py-3 text-sm text-yellow-900">
            Accounts are unavailable — Supabase is not configured.
          </div>
        )}

        <form
          onSubmit={handleSubmit}
          className="bg-surface-container-lowest border border-surface-container-highest rounded-2xl p-6 lg:p-8 space-y-4"
        >
          <label className="block">
            <span className="text-sm font-medium text-on-surface">Email</span>
            <input
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-xl border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none"
            />
          </label>

          <label className="block">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-on-surface">Password</span>
              <Link
                to="/forgot-password"
                className="text-xs font-semibold text-primary hover:underline"
              >
                Forgot password?
              </Link>
            </div>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-xl border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none"
            />
          </label>

          {error && (
            <div className="rounded-lg border border-error/30 bg-error/5 px-3 py-2 text-sm text-error">
              {error}
            </div>
          )}

          <TurnstileChallenge
            key={captchaGeneration}
            action="public_login"
            onTokenChange={setCaptchaToken}
            onProblem={() => setError('The security check could not load. Please try again.')}
          />

          <button
            type="submit"
            disabled={submitting || !configured || (isTurnstileConfigured && !captchaToken)}
            className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-primary text-on-primary font-semibold text-sm px-5 py-2.5 hover:bg-primary-dim disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <LogIn className="w-4 h-4" />
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="text-xs text-on-surface-variant text-center">
            You stay signed in on this browser until you sign out. On a shared
            computer, sign out when you&apos;re done.
          </p>
        </form>

        {unconfirmedEmail && (
          <div
            ref={unconfirmedNotice}
            className="mt-6 bg-surface-container-lowest border border-surface-container-highest rounded-2xl p-6"
          >
            <div role="alert">
              <h2 className="text-lg font-headline font-bold text-on-surface mb-2">
                Confirm your email first
              </h2>
              <p className="text-sm text-on-surface-variant leading-relaxed mb-4">
                We sent a link to{' '}
                <span className="font-semibold text-on-surface">{unconfirmedEmail}</span> when you
                signed up. Open it, then sign in here. Can&apos;t find it? Check your spam folder, or
                get a new one.
              </p>
            </div>
            <ResendConfirmation key={unconfirmedEmail} knownEmail={unconfirmedEmail} />
          </div>
        )}

        <p className="text-sm text-on-surface-variant mt-6 text-center">
          New to Housing Navigator?{' '}
          <Link to="/signup" className="text-primary font-semibold hover:underline">
            Create an account
          </Link>
        </p>
      </div>
    </div>
  );
}
