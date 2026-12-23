import { useLayoutEffect, useRef, useState } from 'react';
import { Turnstile } from '@marsidev/react-turnstile';

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY?.trim();

export const isTurnstileConfigured = Boolean(SITE_KEY);

/** Cloudflare's full-width box is never narrower than this. */
const FLEXIBLE_MIN_WIDTH = 300;

interface TurnstileChallengeProps {
  action: 'public_login' | 'public_signup' | 'password_reset' | 'admin_login' | 'resend_confirmation';
  onTokenChange(token: string | null): void;
  onProblem(): void;
}

/**
 * Renders only after a public site key is deployed. Supabase CAPTCHA must stay
 * disabled until this key and all protected forms are live.
 */
export default function TurnstileChallenge({
  action,
  onTokenChange,
  onProblem,
}: TurnstileChallengeProps) {
  // Inside a card on most phones there is less room than the full-width box
  // needs, so it would be cut off. Use Cloudflare's compact box there. Measured
  // once: changing size later would restart a check already passed.
  const container = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<'flexible' | 'compact' | null>(null);
  useLayoutEffect(() => {
    if (!container.current) return;
    setSize(container.current.clientWidth < FLEXIBLE_MIN_WIDTH ? 'compact' : 'flexible');
  }, []);

  if (!SITE_KEY) return null;

  const clearToken = () => onTokenChange(null);

  return (
    <div
      ref={container}
      className={size === 'compact' ? 'flex min-h-[140px] justify-center' : 'min-h-[65px]'}
      aria-label="Security verification"
    >
      {size && <Turnstile
        siteKey={SITE_KEY}
        onSuccess={(token) => onTokenChange(token)}
        onExpire={clearToken}
        onTimeout={clearToken}
        onError={() => {
          clearToken();
          onProblem();
        }}
        onUnsupported={() => {
          clearToken();
          onProblem();
        }}
        scriptOptions={{
          onError: () => {
            clearToken();
            onProblem();
          },
        }}
        options={{
          action,
          // The site has no dark mode, so a dark box would look out of place.
          theme: 'light',
          size,
          responseField: false,
          refreshExpired: 'auto',
          refreshTimeout: 'auto',
          feedbackEnabled: false,
        }}
      />}
    </div>
  );
}
