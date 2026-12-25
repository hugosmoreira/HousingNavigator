import { describe, expect, it, vi } from 'vitest';
import {
  recordCountyFilter,
  recordListingView,
  recordPageView,
  setUsageSinkForTests,
  usageListing,
  watchUsageClicks,
} from './usage';

function withSink() {
  const calls: unknown[][] = [];
  const restore = setUsageSinkForTests((...args) => { calls.push(args); });
  return { calls, restore };
}

describe('usage counts: the helpers the pages call', () => {
  it('names the page, and the county of a county page', () => {
    const { calls, restore } = withSink();
    recordPageView('home');
    recordPageView('housing_help_baker_all', { state: 'OR', county: 'Baker' });
    recordPageView('resources', null);
    restore();
    expect(calls).toEqual([
      ['page_view', { subject: 'home', state: undefined, county: undefined }],
      ['page_view', { subject: 'housing_help_baker_all', state: 'OR', county: 'Baker' }],
      ['page_view', { subject: 'resources', state: undefined, county: undefined }],
    ]);
  });

  it('skips a listing without an id and a filter without a county', () => {
    const { calls, restore } = withSink();
    recordListingView('waitlist', undefined);
    recordListingView('property', 'p1');
    recordCountyFilter('resources', null, 'OR');
    recordCountyFilter('waitlists', 'Baker');
    recordCountyFilter('properties', 'Clark', 'WA');
    restore();
    expect(calls).toEqual([
      ['listing_view', { kind: 'property', subject: 'p1' }],
      ['county_filter', { kind: 'waitlists', county: 'Baker', state: undefined }],
      ['county_filter', { kind: 'properties', county: 'Clark', state: 'WA' }],
    ]);
  });

  it('marks the element that holds a listing', () => {
    expect(usageListing('resource', 'r1')).toEqual({ 'data-usage-kind': 'resource', 'data-usage-id': 'r1' });
    expect(usageListing('resource', undefined)).toEqual({});
  });

  it('does nothing outside a browser: no request while pages are built or tested', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    recordPageView('home');
    recordListingView('resource', 'r1');
    const stop = watchUsageClicks();
    await new Promise((resolve) => setTimeout(resolve, 0));
    stop();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
