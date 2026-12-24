import { Flag } from 'lucide-react';
import { Link } from 'react-router-dom';
import { CONTACT_PATH, listingCorrectionMailto } from '../lib/contact';

const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

/**
 * "Tell us" link for a listing's detail page. It opens the visitor's own mail
 * app with the listing name and page address filled in. Nothing is sent from
 * the site itself. The second link is for people with no mail app set up.
 */
export default function ReportListingLink({ name, path, className = '' }: {
  /** Listing name as shown in the page heading. */
  name: string;
  /** Canonical site path of the listing, such as `/resources/some-listing/`. */
  path: string;
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-center gap-x-4 ${className}`.trim()}>
      <a
        href={listingCorrectionMailto(name, path)}
        className={`inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-primary hover:text-primary-dim ${FOCUS_RING}`}
      >
        <Flag className="h-4 w-4 shrink-0" aria-hidden="true" />
        Something wrong or out of date? Tell us.
      </a>
      <Link
        to={CONTACT_PATH}
        className={`inline-flex min-h-11 items-center text-xs font-medium text-on-surface-variant underline underline-offset-2 hover:text-primary ${FOCUS_RING}`}
      >
        Other ways to reach us
      </Link>
    </div>
  );
}
