import { useState, type FormEvent } from 'react';
import { usePublicAuth } from '../auth/PublicAuthContext';
import { accountEmailErrorMessage } from '../lib/accountEmailLinks';
import TurnstileChallenge, { isTurnstileConfigured } from './TurnstileChallenge';

/** Ask for a new confirmation email. The address is editable unless it was just used to sign up. */
export default function ResendConfirmation({ knownEmail }: { knownEmail?: string }) {
  const { resendConfirmation, configured } = usePublicAuth();
  const [email, setEmail] = useState(knownEmail ?? '');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaGeneration, setCaptchaGeneration] = useState(0);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSent(false);
    setSending(true);
    try {
      await resendConfirmation(email.trim(), captchaToken ?? undefined);
      setSent(true);
    } catch (err) {
      setError(accountEmailErrorMessage(err));
    } finally {
      setSending(false);
      if (isTurnstileConfigured) {
        setCaptchaToken(null);
        setCaptchaGeneration((value) => value + 1);
      }
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 text-left">
      {!knownEmail && (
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
      )}
      <TurnstileChallenge
        key={captchaGeneration}
        action="resend_confirmation"
        onTokenChange={setCaptchaToken}
        onProblem={() => setError('The security check could not load. Please try again.')}
      />
      <button
        type="submit"
        disabled={sending || !configured || (isTurnstileConfigured && !captchaToken)}
        className="w-full inline-flex items-center justify-center rounded-full border border-primary text-primary font-semibold text-sm px-5 py-2.5 hover:bg-primary/5 disabled:opacity-60 disabled:cursor-not-allowed"
      >
        {sending ? 'Sending…' : 'Send a new confirmation email'}
      </button>
      <div aria-live="polite">
        {sent && (
          <p className="text-sm text-on-surface-variant leading-relaxed">
            If {email.trim()} has an account waiting to be confirmed, a new email is on its way.
          </p>
        )}
        {error && <p className="text-sm text-error leading-relaxed">{error}</p>}
      </div>
    </form>
  );
}
