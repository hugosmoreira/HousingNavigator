import type { Program, WaitlistEntry, WaitlistStatus } from '../types';

function recordedTime(value: string): number | null {
  // Reject malformed dates (including calendar rollovers such as February 30).
  const day = value?.match(/^\d{4}-\d{2}-\d{2}(?=$|T)/)?.[0];
  if (!day) return null;
  const time = Date.parse(value);
  const calendarDay = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(time) || Number.isNaN(calendarDay.getTime()) || calendarDay.toISOString().slice(0, 10) !== day) return null;
  return time;
}

export function formatPreviewDate(value: string): string | null {
  const time = recordedTime(value);
  return time === null ? null : new Date(time).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

function newestFirst<T extends { id: string }>(records: readonly T[], date: (record: T) => string): T[] {
  return [...records].sort((a, b) => {
    const difference = (recordedTime(date(b)) ?? -Infinity) - (recordedTime(date(a)) ?? -Infinity);
    if (difference && !Number.isNaN(difference)) return difference;
    // Stable tie-breaker keeps server and client previews consistent.
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** Same published records as the directory, not a second example catalog. */
export function homeResourcePreview(programs: readonly Program[]): Program | undefined {
  return newestFirst(programs.filter(program => program.program_name.trim()), program => program.last_verified)[0];
}

const WAITLIST_PREVIEW_COUNT = 3;

/** Lists people can apply to come first: open, then limited, then everything else. */
function opennessRank(waitlist: WaitlistEntry): number {
  return waitlist.status === 'open' ? 0 : waitlist.status === 'limited' ? 1 : 2;
}

/** One provider can run many lists (one per building), so group by the provider. */
function providerKey(waitlist: WaitlistEntry): string {
  return (waitlist.housing_authority?.trim() || waitlist.agency.trim()).toLowerCase();
}

function countyKey(waitlist: WaitlistEntry): string {
  return (waitlist.county ?? '').trim().toLowerCase();
}

/**
 * Up to three waitlists for the homepage, at most one per provider, so one
 * provider's buildings cannot fill the whole preview. Open lists come before
 * limited ones, and those before closed or unknown ones. Within each group the
 * most recently checked list wins, and a provider in a county not yet shown is
 * taken before a second provider from the same county.
 *
 * The result depends only on the records (dates, then IDs), never on the
 * clock or input order, so the prerendered page and the browser agree.
 */
export function homeWaitlistPreviews(waitlists: readonly WaitlistEntry[]): WaitlistEntry[] {
  // Array.prototype.sort is stable, so each openness group stays newest first.
  const ranked = newestFirst(waitlists.filter(waitlist => waitlist.agency.trim()), waitlist => waitlist.last_checked)
    .sort((a, b) => opennessRank(a) - opennessRank(b));
  const chosen = new Set<WaitlistEntry>();
  const providers = new Set<string>();
  const counties = new Set<string>();

  for (const rank of [0, 1, 2]) {
    const group = ranked.filter(waitlist => opennessRank(waitlist) === rank);
    for (const needsNewCounty of [true, false]) {
      for (const waitlist of group) {
        if (chosen.size >= WAITLIST_PREVIEW_COUNT) break;
        if (providers.has(providerKey(waitlist))) continue;
        if (needsNewCounty && counties.has(countyKey(waitlist))) continue;
        chosen.add(waitlist);
        providers.add(providerKey(waitlist));
        counties.add(countyKey(waitlist));
      }
    }
  }

  return ranked.filter(waitlist => chosen.has(waitlist));
}

export function previewStatus(waitlist: WaitlistEntry): { status: WaitlistStatus; label: string } {
  switch (waitlist.status) {
    case 'open': return { status: 'open', label: waitlist.waitlist_type === 'mixed' ? 'Some lists open' : 'Listed open' };
    case 'limited': return { status: 'limited', label: 'Limited applications' };
    case 'closed': return { status: 'closed', label: 'Listed closed' };
    default: return { status: 'unknown', label: 'Status unknown' };
  }
}
