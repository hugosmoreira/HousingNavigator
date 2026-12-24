// Words and timing for the "Public website" status shown on every admin screen.
// Pure functions: the store (publicPagesStore.ts) and the status bar use them.
import type { PublicationStatus } from '../lib/resourcePublication';
import type { PublicPagesStatus } from '../lib/publicPageFreshness';

export const PUBLICATION_LABELS = {
  live: 'Live', publishing: 'Publishing', needs_attention: 'Needs attention',
};
export type PublicPagesAction = 'status' | 'refresh' | 'auto';
export interface PublicPagesText {
  tone: 'ok' | 'info' | 'warn';
  title: string;
  detail: string;
  /** Small print about the nightly check. */
  note: string;
}

export function formatAdminTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'an unknown time';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

const REFRESH_NOW = 'To refresh now, press Refresh public pages.';

/** Plain words for the one state of all public pages (migration 0033). */
export function describePublicPages(
  pages: PublicPagesStatus, configured: boolean, format: (iso: string) => string = formatAdminTime,
): PublicPagesText {
  const at = (iso: string | null) => (iso ? format(iso) : 'an unknown time');
  const note = !pages.schedule_ready
    ? 'The nightly check is not set up yet. It sets itself up when an admin opens the live admin site.'
    : pages.schedule_last_run_at
      ? 'Nightly check last ran: ' + at(pages.schedule_last_run_at) + '.'
      : 'The nightly check is ready. It has not run yet.';
  const text = (tone: PublicPagesText['tone'], title: string, detail: string): PublicPagesText =>
    ({ tone, title, detail, note });

  switch (pages.reason) {
    case 'current':
      return text('ok', 'Public pages are up to date.',
        (pages.deployed_at ? 'Last rebuilt: ' + at(pages.deployed_at) + '.' : '') +
        (pages.rebuild_running ? ' A rebuild requested at ' + at(pages.requested_at) + ' is running.' : ''));
    case 'building':
      return text('info', 'Refresh requested at ' + at(pages.requested_at) + '.',
        'The public pages are being rebuilt. This takes about 5 minutes.' +
        (pages.more_changes ? ' Changes saved after that time go out with the next refresh. It starts by itself.' : ''));
    case 'start_failed':
      return text('warn', 'The refresh could not start (' + at(pages.requested_at) + ').',
        'Your data is saved. Press Retry refresh.');
    case 'build_missing':
      return text('warn', 'Refresh requested at ' + at(pages.requested_at) + ', but the public pages were not rebuilt.',
        'The build probably failed. Your data is saved. In Netlify, open Deploys to see the error. Then press Retry refresh.');
    case 'built_but_differs':
      return text('warn', 'The public pages were rebuilt, but they still do not match your saved data.',
        'Press Retry refresh. If this message comes back, the build needs a developer.');
    case 'waiting_too_long':
      return text('warn', 'Changes have been waiting since ' + at(pages.waiting_since) + '.',
        'The nightly refresh did not run. Press Refresh public pages.');
    case 'build_too_old':
      return text('warn', 'The public pages were last rebuilt on ' + at(pages.deployed_at) + '.',
        'They match your saved data, but the weekly rebuild did not run. Press Refresh public pages.');
    case 'no_evidence':
      return text('warn', 'The public pages could not be checked.',
        'The live site did not return its build file. Press Check status. If this stays, open the public site to see that it is online.');
    default: {
      const title = pages.waiting_since
        ? 'Changes are waiting for the next refresh (since ' + at(pages.waiting_since) + ').'
        : 'Changes are waiting for the next refresh.';
      const detail = !configured
        ? 'A refresh can only start from the live admin site.'
        : pages.auto_refresh_at
          ? 'The refresh starts by itself at about ' + at(pages.auto_refresh_at) +
            ' if this admin site stays open. It also runs every night. ' + REFRESH_NOW
          : 'The refresh runs every night. ' + REFRESH_NOW;
      return text('info', title, detail);
    }
  }
}

/** Short note shown in the Resources list after a save. */
export function savedNote(pages: PublicPagesStatus): string {
  switch (pages.state) {
    case 'up_to_date': return 'The public pages already match.';
    case 'requested': return 'A refresh is running. This change goes out with the next refresh. It starts by itself.';
    case 'waiting': return 'The public pages refresh by themselves about 10 minutes after your last change, or tonight. ' + REFRESH_NOW;
    default: return 'The public pages need attention. See the Public website box at the top of this page.';
  }
}

/** Label for one published resource in the Resources list. */
export function resourcePageLabel(status: PublicationStatus | null, resourceId: string): string {
  const state = status?.resources[resourceId];
  if (!state) return 'Not confirmed';
  if (state !== 'live' && status?.pages?.state === 'waiting') return 'Waiting for refresh';
  return PUBLICATION_LABELS[state];
}

/**
 * What the open admin site does next, and when. It only ever asks; the
 * database decides whether a build starts (migration 0033).
 */
export function nextPublicPagesCheck(
  status: PublicationStatus | null, msSinceAutoAttempt: number | null,
): { action: PublicPagesAction; delayMs: number } | null {
  if (!status) return null;
  const pages = status.pages;
  if (!pages) return status.state === 'publishing' ? { action: 'status', delayMs: 15_000 } : null;
  if (pages.state === 'requested') return { action: 'status', delayMs: 15_000 };
  if (pages.state === 'waiting' && status.configured && pages.auto_refresh_in_ms !== null) {
    // Never ask more often than every 2 minutes, whatever the answer was.
    const sinceLast = msSinceAutoAttempt === null ? 0 : Math.max(0, 2 * 60_000 - msSinceAutoAttempt);
    return { action: 'auto', delayMs: Math.max(pages.auto_refresh_in_ms, sinceLast, 5_000) };
  }
  // Keep a long-open tab honest, for example after the nightly build.
  return { action: 'status', delayMs: 10 * 60_000 };
}
