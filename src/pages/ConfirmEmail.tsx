import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { CheckCircle2, MailCheck, MailX } from 'lucide-react';
import { usePublicAuth } from '../auth/PublicAuthContext';
import ResendConfirmation from '../components/ResendConfirmation';
import {
  confirmEmail,
  createEmailLinkClient,
  hostedLinkOutcome,
  parseEmailLink,
} from '../lib/accountEmailLinks';

type Step = 'ready' | 'confirming' | 'confirmed' | 'expired';

const PRIMARY_BUTTON =
  'w-full inline-flex items-center justify-center gap-2 rounded-full bg-primary text-on-primary font-semibold text-sm px-5 py-2.5 hover:bg-primary-dim disabled:opacity-60 disabled:cursor-not-allowed';

/** Where the "confirm your email" link lands. See lib/accountEmailLinks for why it asks for a click. */
export default function ConfirmEmail() {
  const { isAuthed, configured } = usePublicAuth();
  const location = useLocation();
  // Read once: signing in on this page can rewrite the address.
  const [link] = useState(() => parseEmailLink(location.search, ['email']));
  const [step, setStep] = useState<Step>(() => {
    if (link) return 'ready';
    return hostedLinkOutcome(location.search, location.hash) === 'confirmed' ? 'confirmed' : 'expired';
  });
  const [error, setError] = useState<string | null>(null);

  async function handleConfirm() {
    if (!link) return;
    setError(null);
    setStep('confirming');
    try {
      const result = await confirmEmail(await createEmailLinkClient(), link);
      if (result === 'retry') throw new Error('retry');
      setStep(result);
    } catch {
      setStep('ready');
      setError('We could not confirm your email just now. Check your connection and try again.');
    }
  }

  const content =
    step === 'confirmed'
      ? {
          icon: CheckCircle2,
          title: 'Your email is confirmed',
          text: isAuthed
            ? 'Your account is ready. Save resources and follow waitlists from your dashboard.'
            : 'Your account is ready. Sign in to save resources and follow waitlists.',
        }
      : step === 'expired'
        ? {
            icon: MailX,
            title: 'This link no longer works',
            text: 'It may have expired or already been used. If you already confirmed your email, just sign in. Otherwise, get a new link below.',
          }
        : {
            icon: MailCheck,
            title: 'Confirm your email',
            text: 'One last step to finish creating your Housing Navigator account.',
          };
  const Icon = content.icon;

  return (
    <div className="bg-surface min-h-screen py-16">
      <div className="max-w-md mx-auto px-6 lg:px-12">
        <div className="bg-surface-container-lowest border border-surface-container-highest rounded-2xl p-6 lg:p-8 text-center">
          <span className="inline-flex w-12 h-12 rounded-2xl bg-primary/10 text-primary items-center justify-center mb-4">
            <Icon className="w-6 h-6" aria-hidden="true" />
          </span>
          <div aria-live="polite">
            <h1 className="text-2xl font-headline font-bold text-on-surface mb-3 tracking-tight">
              {content.title}
            </h1>
            <p className="text-on-surface-variant text-sm leading-relaxed mb-6">{content.text}</p>
          </div>

          {error && (
            <div role="alert" className="mb-4 rounded-lg border border-error/30 bg-error/5 px-3 py-2 text-sm text-error">
              {error}
            </div>
          )}

          {(step === 'ready' || step === 'confirming') && (
            <button
              type="button"
              onClick={() => void handleConfirm()}
              disabled={step === 'confirming' || !configured}
              className={PRIMARY_BUTTON}
            >
              {step === 'confirming' ? 'Confirming…' : 'Confirm my email'}
            </button>
          )}

          {step === 'confirmed' && (
            <Link to={isAuthed ? '/dashboard' : '/login'} className={PRIMARY_BUTTON}>
              {isAuthed ? 'Go to your dashboard' : 'Sign in'}
            </Link>
          )}

          {step === 'expired' && (
            <div className="space-y-6">
              <Link to="/login" className={PRIMARY_BUTTON}>
                Sign in
              </Link>
              <ResendConfirmation />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
