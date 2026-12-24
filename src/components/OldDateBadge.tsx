import { useSyncExternalStore } from 'react';
import { History } from 'lucide-react';
import { isOldDate, oldDateMessage, siteDay, type DatedListing } from '../lib/listingAge';

// The prerendered page is built once and can be several days old when it is
// read. The server and the first browser render both count from the build day
// (the same build-time constant), so the badge is already in the HTML and
// hydration finds no difference. Right after hydration React asks for the real
// day and adds the badge to any listing that became old since the build.
const BUILD_DAY = typeof __BUILD_DAY__ === 'string' ? __BUILD_DAY__ : siteDay();
const subscribe = () => () => {};
const today = () => siteDay();
const buildDay = () => BUILD_DAY;

/**
 * A small note next to a "last checked" date that is old. It renders nothing
 * for a recent or missing date. The meaning is in the words, not the color,
 * and the icon is hidden from screen readers.
 */
export default function OldDateBadge({ kind, date, className = '' }: {
  kind: DatedListing;
  date: string | null | undefined;
  className?: string;
}) {
  const day = useSyncExternalStore(subscribe, today, buildDay);
  if (!isOldDate(kind, date, day)) return null;
  return (
    <span className={`inline-flex items-start gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900 ${className}`}>
      <History className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {oldDateMessage(kind)}
    </span>
  );
}
