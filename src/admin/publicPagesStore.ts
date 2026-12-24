// One shared copy of the public page status for every admin screen.
// The status bar in AdminLayout starts the watch; forms call
// publicPagesChanged() after a save so the bar updates at once.
import { useSyncExternalStore } from 'react';
import { checkResourcePublication } from './resourcePublication';
import { nextPublicPagesCheck, savedNote, type PublicPagesAction } from './publicPages';
import type { PublicationStatus } from '../lib/resourcePublication';

export interface PublicPagesSnapshot {
  status: PublicationStatus | null;
  error: string | null;
  busy: boolean;
}

let snapshot: PublicPagesSnapshot = { status: null, error: null, busy: false };
const listeners = new Set<() => void>();
let watchers = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let changeTimer: ReturnType<typeof setTimeout> | undefined;
let tail: Promise<unknown> = Promise.resolve();
let queuedStatus: Promise<PublicationStatus> | null = null;
let lastAutoAttempt: number | null = null;
let lastCheckedAt = 0;

function update(next: Partial<PublicPagesSnapshot>) {
  snapshot = { ...snapshot, ...next };
  listeners.forEach(listener => listener());
}
function plan() {
  clearTimeout(timer);
  timer = undefined;
  if (!watchers) return;
  const next = snapshot.error
    ? { action: 'status' as const, delayMs: 5 * 60_000 }
    : nextPublicPagesCheck(snapshot.status, lastAutoAttempt === null ? null : Date.now() - lastAutoAttempt);
  if (next) timer = setTimeout(() => { void checkPublicPages(next.action); }, next.delayMs);
}
async function execute(action: PublicPagesAction): Promise<PublicationStatus> {
  clearTimeout(timer);
  if (action === 'auto') lastAutoAttempt = Date.now();
  update({ busy: true });
  try {
    const status = await checkResourcePublication(action);
    update({ status, error: null, busy: false });
    return status;
  } catch (error) {
    update({
      status: null, busy: false,
      error: error instanceof Error ? error.message : 'Could not check the public pages.',
    });
    throw error;
  } finally {
    lastCheckedAt = Date.now();
    plan();
  }
}

/**
 * Runs one check and stores the result. Checks run one after another. A status
 * check asked for while another request is running runs after it, so a save
 * made during a check is never missed. Throws when the check fails.
 */
export function runPublicPagesCheck(action: PublicPagesAction = 'status'): Promise<PublicationStatus> {
  if (action === 'status' && queuedStatus) return queuedStatus;
  const run = tail.then(() => {
    if (action === 'status') queuedStatus = null;
    return execute(action);
  });
  if (action === 'status') queuedStatus = run;
  tail = run.catch(() => undefined);
  return run;
}
/** Same as runPublicPagesCheck, but a failure is only stored, not thrown. */
export function checkPublicPages(action: PublicPagesAction = 'status'): Promise<PublicationStatus | null> {
  return runPublicPagesCheck(action).catch(() => null);
}
/** Call after any save that the public can see. Several calls in a row make one check. */
export function publicPagesChanged(): void {
  if (!watchers) return;
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => { void checkPublicPages(); }, 300);
}
export function recheckPublicPagesIfOlderThan(maxAgeMs: number): void {
  if (watchers && Date.now() - lastCheckedAt > maxAgeMs) void checkPublicPages();
}
/** Starts checking while a status bar is on screen. Returns the stop function. */
export function watchPublicPages(): () => void {
  watchers += 1;
  if (watchers === 1) void checkPublicPages();
  return () => {
    watchers -= 1;
    if (!watchers) {
      clearTimeout(timer);
      clearTimeout(changeTimer);
    }
  };
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getSnapshot = () => snapshot;
export function usePublicPages(): PublicPagesSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

// Deployment failure must not tell the admin to re-save or duplicate a record.
export async function refreshAfterResourceSave(): Promise<string> {
  try {
    const status = await runPublicPagesCheck('status');
    // With migration 0033 the refresh is coalesced: many saves, one build.
    if (status.pages) return 'Resource saved. ' + savedNote(status.pages);
    // Before migration 0033: ask for the build right away, as before.
    return 'Resource saved. ' + (await runPublicPagesCheck('refresh')).message;
  } catch (error) {
    return 'Resource saved. Needs attention: ' + (error instanceof Error ? error.message : 'Retry the website refresh from Resources.');
  }
}
