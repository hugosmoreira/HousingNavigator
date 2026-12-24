import type { PageMetadata } from './pageMetadata';

/**
 * Listings published after the last site build have no prerendered page and
 * are not in the bundled snapshot, so their metadata cannot be worked out from
 * the address alone. The detail pages record what the live data said here, and
 * `resolvePageMetadata` reads it back.
 */
export type ListingHeadState = { label: string } | 'missing';

const LISTING_PATH = /^\/(?:resources|waitlist|affordable-housing)\/[^/]+$/;
const states = new Map<string, ListingHeadState>();

/** Shown until live data answers. Also the title of the listing fallback shell. */
export const PENDING_LISTING_METADATA: PageMetadata = {
  title: 'Housing listing | Housing Navigator',
  description:
    'Open this Housing Navigator listing for contact details, eligibility, and how to apply.',
  index: false,
};

function listingKey(pathname: string): string {
  return pathname.replace(/\/+$/, '');
}

/** Returns true when the recorded state changed and the head needs another pass. */
export function setListingHeadState(pathname: string, state: ListingHeadState | null): boolean {
  const key = listingKey(pathname);
  const current = states.get(key);
  if (state === null) return states.delete(key);
  if (
    current === state ||
    (typeof current === 'object' && typeof state === 'object' && current.label === state.label)
  ) {
    return false;
  }
  states.set(key, state);
  return true;
}

/**
 * `path` has no trailing slash. A listing that live data says is gone gets the
 * not-found metadata (null) even if this build still has its page. A listing
 * only live data knows stays noindex until a build prerenders it, matching
 * the shell it was served in.
 */
export function liveListingMetadata(
  path: string,
  snapshotMetadata: PageMetadata | null,
): PageMetadata | null {
  const state = states.get(path);
  if (state === 'missing') return null;
  if (snapshotMetadata) return snapshotMetadata;
  if (state) {
    return {
      title: `${state.label} | Housing Navigator`,
      description: `${state.label}: contact details, eligibility, and how to apply.`,
      index: false,
    };
  }
  return LISTING_PATH.test(path) ? PENDING_LISTING_METADATA : null;
}
