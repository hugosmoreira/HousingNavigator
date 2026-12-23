/**
 * Public visitor auth state.
 *
 * Mirrors `AdminAuthContext` in shape but lives at a different URL surface
 * (`/login`, `/signup`, `/dashboard`) and is gated by a row in
 * `public.profiles` rather than `public.admin_users`.
 *
 * Supabase has one auth session per browser tab — both this context and
 * `AdminAuthContext` subscribe to the same `supabase.auth` events. They do
 * not interfere: the admin context derives `isAdmin` from `admin_users`
 * and this context loads optional public profile data. Authentication itself
 * comes from the verified Supabase session, not from a secondary table row.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  requireSupabase,
  supabaseUrl,
} from '../lib/supabaseClient';
import { resetAnalytics } from '../lib/analytics';
import {
  ProfileRequestTracker,
  RemoteSignOutError,
  remoteRevokeIncomplete,
  signOutSafely,
} from '../lib/authSession';
import { scheduleIdleWork } from '../lib/scheduleIdleWork';

export interface PublicProfile {
  id: string;
  email: string | null;
  display_name: string | null;
  home_county: string | null;
  email_notifications_enabled: boolean;
}

interface PublicAuthValue {
  session: Session | null;
  profile: PublicProfile | null;
  /** True when Supabase has established an authenticated session. */
  isAuthed: boolean;
  loading: boolean;
  configured: boolean;
  /** Sign in with email + password. Throws on auth failure. */
  signIn(email: string, password: string, captchaToken?: string): Promise<void>;
  /**
   * Create an account. Resolves once Supabase Auth has accepted the
   * credentials; the `profiles` row is auto-created by an `on auth.users
   * insert` trigger (see migration 0004). When email confirmation is
   * required, `session` will stay null until the user confirms — the
   * caller should surface that.
   */
  signUp(
    email: string,
    password: string,
    metadata?: { display_name?: string; home_county?: string },
    captchaToken?: string,
  ): Promise<{ requiresConfirmation: boolean }>;
  /** Send the sign-up confirmation email again. Does not reveal whether the account exists. */
  resendConfirmation(email: string, captchaToken?: string): Promise<void>;
  signOut(): Promise<void>;
  /**
   * Send a password-reset email with a link back to `/reset-password`.
   * Resolves whether or not the address has an account (callers should not
   * reveal which, to avoid leaking account existence).
   */
  requestPasswordReset(email: string, captchaToken?: string): Promise<void>;
  /**
   * Set a new password for the current session. Used on `/reset-password`
   * after the emailed recovery link establishes a temporary session.
   */
  updatePassword(newPassword: string): Promise<void>;
  /** Re-fetch the profile row (after dashboard updates, etc). */
  refreshProfile(): Promise<void>;
}

const PublicAuthContext = createContext<PublicAuthValue | null>(null);

// Mirror AdminAuthContext: verbose traces are dev-only so production
// consoles don't leak emails, ids, or timing data.
const IS_DEV = import.meta.env.DEV;
function debug(...args: unknown[]) {
  if (!IS_DEV) return;
  // eslint-disable-next-line no-console
  console.warn('[public-auth]', ...args);
}

/** Where a confirmation link lands. It must also be on Supabase's redirect allow list. */
function confirmEmailUrl(): string {
  return `${window.location.origin}/auth/confirm`;
}

const SIGN_IN_TIMEOUT_MS = 12_000;
const SIGN_UP_TIMEOUT_MS = 15_000;
const PROFILE_TIMEOUT_MS = 8_000;

function withTimeout<T>(p: PromiseLike<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    Promise.resolve(p).then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

async function fetchProfile(userId: string): Promise<PublicProfile | null> {
  const supabase = await getSupabaseClient();
  if (!supabase) return null;
  try {
    const { data, error } = await withTimeout(
      supabase
        .from('profiles')
        .select('id, email, display_name, home_county, email_notifications_enabled')
        .eq('id', userId)
        .maybeSingle(),
      PROFILE_TIMEOUT_MS,
      'profile lookup',
    );
    if (error) {
      // RLS or transient — treat as "no profile" so the dashboard can
      // redirect instead of crashing the app.
      debug('profile fetch failed', error);
      return null;
    }
    return (data ?? null) as PublicProfile | null;
  } catch (err) {
    // Timeout or network failure. Never throw: this runs from auth event
    // plumbing where a rejection surfaces as an uncaught promise error.
    debug('profile fetch failed', err);
    return null;
  }
}

export function PublicAuthProvider({ children }: { children: ReactNode }) {
  const configured = isSupabaseConfigured();
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [loading, setLoading] = useState(configured);
  // Handoff AUTH-003: a slow profile response for user A must never be shown,
  // or written to, as user B. The tracker commits only the newest request
  // for the signed-in user (see ProfileRequestTracker).
  const [profiles] = useState(() => new ProfileRequestTracker());
  // Advances on every auth event and on sign-out. The startup getSession()
  // snapshot is applied only if nothing newer happened before it resolved.
  const authEpoch = useRef(0);

  const commitProfile = useCallback(
    (generation: number, userId: string, next: PublicProfile | null) => {
      if (profiles.canCommit(generation, userId, next?.id ?? null)) setProfile(next);
    },
    [profiles],
  );

  const refreshProfile = useCallback(async () => {
    const uid = profiles.currentUserId;
    if (!uid) {
      setProfile(null);
      return;
    }
    const generation = profiles.begin();
    commitProfile(generation, uid, await fetchProfile(uid));
  }, [commitProfile, profiles]);

  useEffect(() => {
    if (!configured) {
      setLoading(false);
      return;
    }

    let active = true;
    let unsubscribe: (() => void) | null = null;
    let cancelScheduledInitialization = () => {};

    // supabase-js holds an internal auth lock while it dispatches
    // `onAuthStateChange` events, and a PostgREST query needs that same
    // lock to attach the JWT. Awaiting a query inside the callback
    // therefore deadlocks until the query's timeout fires ("profile
    // lookup timed out"), and stalls every other auth consumer queued
    // on the lock. Deferring to a macrotask runs the query after the
    // lock is released.
    const loadProfile = (userId: string) => {
      const generation = profiles.begin();
      setTimeout(() => {
        void fetchProfile(userId).then((p) => {
          if (active) commitProfile(generation, userId, p);
        });
      }, 0);
    };

    // Record which user the session belongs to and apply what the event means
    // for the profile: a different user (or none) drops the old profile at
    // once and invalidates its requests; the same user keeps it on screen.
    const applySession = (event: string, nextSession: Session | null) => {
      const nextUserId = nextSession?.user.id ?? null;
      const action = profiles.applyEvent(event, nextUserId);
      if (action.clearProfile) setProfile(null);
      setSession(nextSession);
      if (action.reloadProfile && nextUserId) loadProfile(nextUserId);
    };

    const initialize = async () => {
      try {
        const supabase = await getSupabaseClient();
        if (!active || !supabase) return;

        const bootstrapEpoch = authEpoch.current;
        supabase.auth
          .getSession()
          .then(({ data }) => {
            // An auth event or sign-out that came first is newer than this snapshot.
            if (!active || authEpoch.current !== bootstrapEpoch) return;
            applySession('INITIAL_SESSION', data.session);
          })
          .catch((err) => {
            debug('getSession failed', err);
          })
          .finally(() => {
            if (active) setLoading(false);
          });

        const { data: subscription } = supabase.auth.onAuthStateChange(
          (event, nextSession) => {
            if (!active) return;
            authEpoch.current += 1;
            applySession(event, nextSession);
          },
        );
        unsubscribe = () => subscription.subscription.unsubscribe();
      } catch (err) {
        debug('client initialization failed', err);
        if (active) setLoading(false);
      }
    };

    const pathname = typeof window === 'undefined' ? '/' : window.location.pathname;
    const authSensitiveRoute =
      pathname === '/login' ||
      pathname === '/signup' ||
      pathname === '/forgot-password' ||
      pathname.replace(/\/+$/, '') === '/auth/confirm' ||
      pathname === '/reset-password' ||
      pathname.startsWith('/dashboard');

    if (authSensitiveRoute || typeof window === 'undefined') {
      void initialize();
    } else {
      cancelScheduledInitialization = scheduleIdleWork(
        () => void initialize(),
        { timeout: 1_500, fallbackDelay: 400 },
      );
    }

    return () => {
      active = false;
      unsubscribe?.();
      cancelScheduledInitialization();
    };
  }, [configured, commitProfile, profiles]);

  const signIn = useCallback(async (email: string, password: string, captchaToken?: string) => {
    const supabase = await requireSupabase();
    const { error } = await withTimeout(
      supabase.auth.signInWithPassword({
        email,
        password,
        options: captchaToken ? { captchaToken } : undefined,
      }),
      SIGN_IN_TIMEOUT_MS,
      'signInWithPassword',
    );
    if (error) throw error;
  }, []);

  const signUp = useCallback<PublicAuthValue['signUp']>(
    async (email, password, metadata, captchaToken) => {
      const supabase = await requireSupabase();
      const { data, error } = await withTimeout(
        supabase.auth.signUp({
          email,
          password,
          options: { data: metadata, captchaToken, emailRedirectTo: confirmEmailUrl() },
        }),
        SIGN_UP_TIMEOUT_MS,
        'signUp',
      );
      if (error) throw error;
      // Email-confirmation projects: signUp returns a user but no session
      // until the link is clicked. UI uses this to show a "check your inbox"
      // message instead of redirecting to /dashboard.
      const requiresConfirmation = !data.session;
      return { requiresConfirmation };
    },
    [],
  );

  const resendConfirmation = useCallback(async (email: string, captchaToken?: string) => {
    const supabase = await requireSupabase();
    const { error } = await withTimeout(
      supabase.auth.resend({
        type: 'signup',
        email,
        options: { captchaToken, emailRedirectTo: confirmEmailUrl() },
      }),
      SIGN_UP_TIMEOUT_MS,
      'resend',
    );
    if (error) throw error;
  }, []);

  const signOut = useCallback(async () => {
    const accessToken = session?.access_token ?? null;
    // Invalidate in-flight profile requests and clear the UI immediately.
    authEpoch.current += 1;
    profiles.signOut();
    setProfile(null);
    setSession(null);
    resetAnalytics();
    const supabase = await getSupabaseClient().catch(() => null);
    if (!supabase || !supabaseUrl) return;
    // Removes the stored session before any network call (handoff AUTH-002),
    // so a failed request can no longer leave this browser signed in.
    const result = await signOutSafely(supabase, supabaseUrl, { accessToken });
    if (remoteRevokeIncomplete(result)) {
      debug('signOut: remote revoke incomplete', result);
      throw new RemoteSignOutError(result.remote, result.error);
    }
  }, [session]);

  const requestPasswordReset = useCallback(async (email: string, captchaToken?: string) => {
    const supabase = await requireSupabase();
    const redirectTo = `${window.location.origin}/reset-password`;
    const { error } = await withTimeout(
      supabase.auth.resetPasswordForEmail(email, { redirectTo, captchaToken }),
      SIGN_IN_TIMEOUT_MS,
      'resetPasswordForEmail',
    );
    if (error) throw error;
  }, []);

  const updatePassword = useCallback(async (newPassword: string) => {
    const supabase = await requireSupabase();
    const { error } = await withTimeout(
      supabase.auth.updateUser({ password: newPassword }),
      SIGN_IN_TIMEOUT_MS,
      'updateUser',
    );
    if (error) throw error;
  }, []);

  const value = useMemo<PublicAuthValue>(
    () => ({
      session,
      profile,
      // A missing or temporarily unavailable profile must not strand a valid
      // Supabase session on the login page. Database RLS still controls every
      // authenticated data request, while `profile` remains optional app data.
      isAuthed: !!session,
      loading,
      configured,
      signIn,
      signUp,
      resendConfirmation,
      signOut,
      requestPasswordReset,
      updatePassword,
      refreshProfile,
    }),
    [
      session,
      profile,
      loading,
      configured,
      signIn,
      signUp,
      resendConfirmation,
      signOut,
      requestPasswordReset,
      updatePassword,
      refreshProfile,
    ],
  );

  return <PublicAuthContext.Provider value={value}>{children}</PublicAuthContext.Provider>;
}

export function usePublicAuth(): PublicAuthValue {
  const ctx = useContext(PublicAuthContext);
  if (!ctx) {
    throw new Error('usePublicAuth must be used inside <PublicAuthProvider>');
  }
  return ctx;
}
