/**
 * Usage counts kept by the site itself (migration 0036, docs/USAGE_COUNTS.md).
 *
 * This file loads with the first page, so it only holds the small functions
 * the pages call. The work is in usageRecorder.ts, which loads later and only
 * in a browser that reads the live database.
 */

export type UsageListingKind = 'resource' | 'waitlist' | 'property';
export type UsageListKind = 'resources' | 'waitlists' | 'properties';
export type UsageEvent = 'page_view' | 'listing_view' | 'phone_click' | 'website_click' | 'county_filter';

export interface UsageDetail {
  kind?: string;
  subject?: string;
  state?: string;
  county?: string;
}

type Recorder = typeof import('./usageRecorder');
let recorder: Promise<Recorder | null> | null = null;
let testSink: ((event: UsageEvent, detail: UsageDetail) => void) | null = null;

function loadRecorder(): Promise<Recorder | null> {
  if (import.meta.env.SSR || typeof window === 'undefined' || import.meta.env.VITE_USE_SUPABASE !== 'true') {
    return Promise.resolve(null);
  }
  // A failed download is not tried again on this page: counting is optional.
  return (recorder ??= import('./usageRecorder').catch(() => null));
}

function record(event: UsageEvent, detail: UsageDetail): void {
  if (testSink) return testSink(event, detail);
  void loadRecorder().then((module) => module?.recordUsage(event, detail));
}

/** A public page was opened. A county page also names its county. */
export function recordPageView(page: string, area?: { state: string; county: string } | null): void {
  record('page_view', { subject: page, state: area?.state, county: area?.county });
}

/** The page of one listing was opened. */
export function recordListingView(kind: UsageListingKind, id: string | null | undefined): void {
  if (id) record('listing_view', { kind, subject: id });
}

/** A list was filtered by one county. */
export function recordCountyFilter(list: UsageListKind, county: string | null | undefined, state?: string | null): void {
  if (county) record('county_filter', { kind: list, county, state: state ?? undefined });
}

/** Put these on the element that holds a listing, so clicks inside it are counted for that listing. */
export function usageListing(kind: UsageListingKind, id: string | null | undefined): Record<string, string> {
  return id ? { 'data-usage-kind': kind, 'data-usage-id': id } : {};
}

/** Starts counting phone and website clicks inside listings. Returns a function that stops it. */
export function watchUsageClicks(): () => void {
  let stop: (() => void) | null = null;
  let stopped = false;
  void loadRecorder().then((module) => {
    if (module && !stopped) stop = module.watchUsageClicks();
  });
  return () => {
    stopped = true;
    stop?.();
  };
}

/** For tests: receive the calls instead of sending them. Returns a function that undoes it. */
export function setUsageSinkForTests(sink: (event: UsageEvent, detail: UsageDetail) => void): () => void {
  testSink = sink;
  return () => { testSink = null; };
}
