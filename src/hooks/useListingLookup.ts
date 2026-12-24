import { useEffect, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import {
  findAffordablePropertyBySlug,
  findResourceBySlug,
  findWaitlistBySlug,
} from '../lib/entityRoutes';
import { setListingHeadState, type ListingHeadState } from '../lib/liveListingMetadata';
import type { CachedLoader } from '../services/data/cachedLoader';
import { liveData } from '../services/data/liveData';
import {
  STATIC_AFFORDABLE_PROPERTIES,
  STATIC_PROGRAMS,
  STATIC_WAITLISTS,
} from '../services/data/staticDataService';
import type { AffordableProperty, Program, WaitlistEntry } from '../types';

export type ListingLookupStatus = 'found' | 'loading' | 'missing';

export interface ListingKind<T> {
  source: Pick<CachedLoader<T[]>, 'load'>;
  /** The records bundled into this build. Each one has a prerendered page. */
  snapshot: readonly T[];
  find(items: readonly T[], slug: string): T | undefined;
  /** The name used in the page title, as on the prerendered page. */
  label(item: T): string;
}

export const RESOURCE_LISTINGS: ListingKind<Program> = {
  source: liveData.programs,
  snapshot: STATIC_PROGRAMS,
  find: findResourceBySlug,
  label: (program) => program.program_name,
};

export const WAITLIST_LISTINGS: ListingKind<WaitlistEntry> = {
  source: liveData.waitlists,
  snapshot: STATIC_WAITLISTS,
  find: findWaitlistBySlug,
  label: (waitlist) => `${waitlist.agency} waitlist`,
};

export const PROPERTY_LISTINGS: ListingKind<AffordableProperty> = {
  source: liveData.affordableProperties,
  snapshot: STATIC_AFFORDABLE_PROPERTIES,
  find: findAffordablePropertyBySlug,
  label: (property) => property.name,
};

/**
 * A record this build does not know may have been published since, so it is
 * only missing once live data has loaded or failed.
 */
export function listingLookupStatus(found: boolean, settled: boolean): ListingLookupStatus {
  if (found) return 'found';
  return settled ? 'missing' : 'loading';
}

/**
 * What the document head needs to be told. Null leaves the metadata to the
 * address alone, which is right for every record in the snapshot.
 */
export function listingHeadState(
  status: ListingLookupStatus,
  inSnapshot: boolean,
  label: string,
): ListingHeadState | null {
  if (status === 'missing') return 'missing';
  return status === 'found' && !inSnapshot ? { label } : null;
}

/**
 * Shared by the three detail pages. `record` and `settled` come from the
 * page's own data hook, so the page and this status never disagree.
 */
export function useListingLookup<T>(
  kind: ListingKind<T>,
  slug: string,
  record: T | undefined,
  settled: boolean,
): ListingLookupStatus {
  const { pathname } = useLocation();
  const inSnapshot = useMemo(() => kind.find(kind.snapshot, slug) !== undefined, [kind, slug]);
  const status = listingLookupStatus(record !== undefined, settled);
  const label = record === undefined ? '' : kind.label(record);

  // The data hooks wait for an idle moment because the snapshot is already on
  // screen. Here there is nothing to show yet, so ask now; they share the request.
  useEffect(() => {
    if (status === 'loading') kind.source.load().catch(() => {});
  }, [kind, status]);

  useEffect(() => {
    if (!setListingHeadState(pathname, listingHeadState(status, inSnapshot, label))) return;

    let active = true;
    void Promise.all([import('../lib/pageMetadata'), import('../lib/structuredData')])
      .then(([metadata, structuredData]) => {
        if (!active) return;
        metadata.applyPageMetadata(pathname);
        structuredData.applyStructuredData(pathname);
      })
      .catch(() => {
        // A blocked chunk must not break the page; Layout applies the head too.
      });
    return () => {
      active = false;
    };
  }, [pathname, status, inSnapshot, label]);

  return status;
}
