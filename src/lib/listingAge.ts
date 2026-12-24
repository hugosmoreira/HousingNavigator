/**
 * When the "last checked" date of a listing counts as old.
 *
 * Listing dates are stored as calendar days (`YYYY-MM-DD`) with no time zone.
 * "Today" is the calendar day on the US west coast, where the listings are.
 * The build server (UTC) and a reader in any time zone then get the same
 * answer, and the count is in whole days, so daylight saving cannot shift it.
 */

/** A listing is old when its date is more than this many days before today. */
export const OLD_AFTER_DAYS = {
  resource: 90,
  property: 90,
  // A waitlist can open or close within days.
  waitlist: 30,
} as const;

export type DatedListing = keyof typeof OLD_AFTER_DAYS;

const DAY_MS = 86_400_000;
const SITE_TIME_ZONE = 'America/Los_Angeles';
const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const siteDayFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: SITE_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The calendar day of a moment on the US west coast, as `YYYY-MM-DD`. */
export function siteDay(now: Date = new Date()): string {
  const parts: Record<string, string> = {};
  for (const part of siteDayFormat.formatToParts(now)) parts[part.type] = part.value;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Days since 1970 for a calendar day, or null when the text is not a real day. */
function dayNumber(day: string): number | null {
  const match = CALENDAR_DAY.exec(day);
  if (!match) return null;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const time = Date.UTC(year, month - 1, date);
  const check = new Date(time);
  // Date.UTC turns February 31 into March 3. Such a value is not a date.
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date) {
    return null;
  }
  return Math.round(time / DAY_MS);
}

/**
 * Whole days from `date` to `today`. Both are calendar days. A full timestamp
 * is first turned into its west coast day. Returns null when there is no
 * readable date. A date after today gives a negative number.
 */
export function daysSince(date: string | null | undefined, today: string): number | null {
  const text = date?.trim();
  if (!text) return null;
  let day = text;
  if (!CALENDAR_DAY.test(text)) {
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) return null;
    day = siteDay(parsed);
  }
  const from = dayNumber(day);
  const to = dayNumber(today);
  return from === null || to === null ? null : to - from;
}

/** True when a listing of this kind was last checked too long ago. */
export function isOldDate(
  kind: DatedListing,
  date: string | null | undefined,
  today: string = siteDay(),
): boolean {
  const days = daysSince(date, today);
  return days !== null && days > OLD_AFTER_DAYS[kind];
}

/**
 * The date a property card shows, and the limit that goes with it: the
 * waitlist check when the property has one, otherwise the property check.
 */
export function propertyCheckedDate(property: {
  waitlist_last_checked?: string | null;
  last_verified?: string | null;
}): { kind: DatedListing; date: string | null | undefined } {
  return property.waitlist_last_checked
    ? { kind: 'waitlist', date: property.waitlist_last_checked }
    : { kind: 'property', date: property.last_verified };
}

/** The words shown next to an old date. */
export function oldDateMessage(kind: DatedListing): string {
  return `Checked over ${OLD_AFTER_DAYS[kind]} days ago. Call to confirm.`;
}
