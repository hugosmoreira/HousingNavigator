/**
 * Cached visitor-owned data: saved resources + waitlist alerts.
 *
 * Both are loaded once when the visitor signs in (or arrives with an
 * existing session) and then mutated optimistically. The provider lives
 * inside `<PublicAuthProvider>` so it can react to session changes, and
 * inside `<AuthPromptProvider>` so toggle helpers can ask logged-out
 * visitors to sign in instead of failing silently.
 *
 * Resource IDs in `saved_resources.resource_id` are uuids referencing
 * `public.resources(id)`. When the public catalog is read from the
 * bundled JSON (`VITE_USE_SUPABASE` not set) the program ids are not
 * uuids, so attempting to save them would FK-fail. The toggle helper
 * surfaces a clear error in that case rather than letting Supabase
 * raise a cryptic foreign-key violation.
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
import {
  followWaitlist,
  listSavedResources,
  listWaitlistAlerts,
  saveResource,
  unfollowWaitlist,
  unsaveResource,
  updateWaitlistAlertPrefs,
  type WaitlistAlertRow,
} from '../services/userData';
import { usePublicAuth } from './PublicAuthContext';
import { useAuthPrompt } from './AuthPromptContext';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Shown to visitors when a listing cannot be saved. No setup or developer terms. */
export const SAVE_UNAVAILABLE_MESSAGE =
  'Saving is not available right now. Please try again later.';

interface UserDataValue {
  loading: boolean;

  // saved resources
  savedResourceIds: ReadonlySet<string>;
  isResourceSaved(id: string): boolean;
  toggleResource(id: string): Promise<void>;

  // waitlist alerts
  alertsByWaitlistId: ReadonlyMap<string, WaitlistAlertRow>;
  isWaitlistFollowed(id: string): boolean;
  toggleWaitlistAlert(id: string): Promise<void>;
  setAlertPrefs(
    id: string,
    prefs: { notify_on_open?: boolean; notify_on_status_change?: boolean },
  ): Promise<void>;

  /** Force a refetch — handy after dashboard mutations. */
  refresh(): Promise<void>;
}

const UserDataContext = createContext<UserDataValue | null>(null);

const NO_SAVED_IDS: ReadonlySet<string> = new Set();
const NO_ALERTS: ReadonlyMap<string, WaitlistAlertRow> = new Map();

export function UserDataProvider({ children }: { children: ReactNode }) {
  const { session, isAuthed } = usePublicAuth();
  const { promptToSignIn } = useAuthPrompt();
  const userId = session && isAuthed ? session.user.id : null;

  const [savedIdsState, setSavedIds] = useState<Set<string>>(() => new Set());
  const [alertsState, setAlerts] = useState<Map<string, WaitlistAlertRow>>(
    () => new Map(),
  );
  // The user the loaded sets belong to. Until a refresh for the current user
  // finishes, nothing is shown, so a sign-out or account switch on a shared
  // device never displays the previous person's saved and followed items.
  const [owner, setOwner] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const refreshGeneration = useRef(0);

  const savedIds: ReadonlySet<string> = owner !== null && owner === userId ? savedIdsState : NO_SAVED_IDS;
  const alerts: ReadonlyMap<string, WaitlistAlertRow> =
    owner !== null && owner === userId ? alertsState : NO_ALERTS;

  const refresh = useCallback(async () => {
    // A newer refresh (or a sign-out) supersedes any request still in flight.
    const generation = ++refreshGeneration.current;
    if (!userId) {
      setSavedIds(new Set());
      setAlerts(new Map());
      setOwner(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [saved, alertRows] = await Promise.all([
        listSavedResources(),
        listWaitlistAlerts(),
      ]);
      if (generation !== refreshGeneration.current) return;
      setSavedIds(new Set(saved.map((row) => row.resource_id)));
      setAlerts(new Map(alertRows.map((row) => [row.waitlist_id, row])));
      setOwner(userId);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[user-data] initial load failed', err);
    } finally {
      if (generation === refreshGeneration.current) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // ----- resources ---------------------------------------------------------

  const isResourceSaved = useCallback(
    (id: string) => savedIds.has(id),
    [savedIds],
  );

  const toggleResource = useCallback(
    async (id: string) => {
      if (!session || !isAuthed) {
        promptToSignIn('Sign in or create an account to save resources to your dashboard.');
        return;
      }
      if (!UUID_RE.test(id)) {
        if (import.meta.env.DEV) {
          // Developer detail stays in the dev console; visitors see plain words.
          // eslint-disable-next-line no-console
          console.warn(
            '[user-data] resource id is not a database id, so it cannot be saved. The site is reading the bundled catalog; set VITE_USE_SUPABASE=true and seed the database from the admin to enable saving.',
          );
        }
        throw new Error(SAVE_UNAVAILABLE_MESSAGE);
      }
      const wasSaved = savedIds.has(id);
      // Optimistic update — flip immediately, roll back on error.
      setSavedIds((prev) => {
        const next = new Set(prev);
        if (wasSaved) next.delete(id);
        else next.add(id);
        return next;
      });
      try {
        if (wasSaved) {
          await unsaveResource(id);
        } else {
          await saveResource(session.user.id, id);
        }
      } catch (err) {
        // Rollback.
        setSavedIds((prev) => {
          const next = new Set(prev);
          if (wasSaved) next.add(id);
          else next.delete(id);
          return next;
        });
        throw err;
      }
    },
    [session, isAuthed, savedIds, promptToSignIn],
  );

  // ----- waitlist alerts ---------------------------------------------------

  const isWaitlistFollowed = useCallback(
    (id: string) => alerts.has(id),
    [alerts],
  );

  const toggleWaitlistAlert = useCallback(
    async (id: string) => {
      if (!session || !isAuthed) {
        promptToSignIn('Sign in or create an account to get notified when this waitlist changes.');
        return;
      }
      const existing = alerts.get(id);
      if (existing) {
        // Optimistic remove.
        setAlerts((prev) => {
          const next = new Map(prev);
          next.delete(id);
          return next;
        });
        try {
          await unfollowWaitlist(id);
        } catch (err) {
          setAlerts((prev) => new Map(prev).set(id, existing));
          throw err;
        }
        return;
      }
      // Optimistic placeholder — real row replaces it after insert returns.
      const placeholder: WaitlistAlertRow = {
        id: `pending-${id}`,
        waitlist_id: id,
        notify_on_open: true,
        notify_on_status_change: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      setAlerts((prev) => new Map(prev).set(id, placeholder));
      try {
        const row = await followWaitlist(session.user.id, id);
        setAlerts((prev) => new Map(prev).set(id, row));
      } catch (err) {
        setAlerts((prev) => {
          const next = new Map(prev);
          next.delete(id);
          return next;
        });
        throw err;
      }
    },
    [session, isAuthed, alerts, promptToSignIn],
  );

  const setAlertPrefs = useCallback<UserDataValue['setAlertPrefs']>(
    async (id, prefs) => {
      if (!session || !isAuthed) {
        promptToSignIn('Sign in to change your notification preferences.');
        return;
      }
      const existing = alerts.get(id);
      if (!existing) throw new Error('Not following this waitlist.');
      const optimistic: WaitlistAlertRow = { ...existing, ...prefs };
      setAlerts((prev) => new Map(prev).set(id, optimistic));
      try {
        await updateWaitlistAlertPrefs(id, prefs);
      } catch (err) {
        setAlerts((prev) => new Map(prev).set(id, existing));
        throw err;
      }
    },
    [session, isAuthed, alerts, promptToSignIn],
  );

  const value = useMemo<UserDataValue>(
    () => ({
      loading,
      savedResourceIds: savedIds,
      isResourceSaved,
      toggleResource,
      alertsByWaitlistId: alerts,
      isWaitlistFollowed,
      toggleWaitlistAlert,
      setAlertPrefs,
      refresh,
    }),
    [
      loading,
      savedIds,
      isResourceSaved,
      toggleResource,
      alerts,
      isWaitlistFollowed,
      toggleWaitlistAlert,
      setAlertPrefs,
      refresh,
    ],
  );

  return <UserDataContext.Provider value={value}>{children}</UserDataContext.Provider>;
}

export function useUserData(): UserDataValue {
  const ctx = useContext(UserDataContext);
  if (!ctx) {
    throw new Error('useUserData must be used inside <UserDataProvider>');
  }
  return ctx;
}
