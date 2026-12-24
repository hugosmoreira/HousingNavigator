import { afterEach, describe, expect, it } from 'vitest';
import { STATIC_PROGRAMS } from '../services/data/staticDataService';
import { resourcePath } from './entityRoutes';
import { PENDING_LISTING_METADATA, setListingHeadState } from './liveListingMetadata';
import { resolvePageMetadata } from './pageMetadata';

const livePath = '/resources/published-today--abc123/';
const snapshotPath = resourcePath(STATIC_PROGRAMS[0]);

afterEach(() => {
  setListingHeadState(livePath, null);
  setListingHeadState(snapshotPath, null);
});

describe('metadata for listings outside the bundled snapshot', () => {
  it('stays neutral and noindex until live data answers', () => {
    for (const path of [livePath, '/waitlist/new-list--9/', '/affordable-housing/new-place--3']) {
      expect(resolvePageMetadata(path)).toMatchObject({
        title: PENDING_LISTING_METADATA.title,
        index: false,
        canonicalUrl: null,
      });
    }
  });

  it('does not treat deeper or unrelated paths as listings', () => {
    expect(resolvePageMetadata('/resources/a/b/').title).toBe('Page not found | Housing Navigator');
    expect(resolvePageMetadata('/housing-help/nowhere/').title).toBe('Page not found | Housing Navigator');
  });

  it('uses the live record name once it loads, still noindex', () => {
    expect(setListingHeadState(livePath, { label: 'Published Today Rent Help' })).toBe(true);
    expect(resolvePageMetadata(livePath)).toMatchObject({
      title: 'Published Today Rent Help | Housing Navigator',
      index: false,
      canonicalUrl: null,
    });
  });

  it('becomes the noindex not-found page when live data has no such record', () => {
    setListingHeadState(livePath, 'missing');
    expect(resolvePageMetadata(livePath)).toMatchObject({
      title: 'Page not found | Housing Navigator',
      index: false,
      canonicalUrl: null,
    });
  });

  it('reports a change only when the recorded state differs', () => {
    expect(setListingHeadState(livePath, null)).toBe(false);
    expect(setListingHeadState(livePath, { label: 'A' })).toBe(true);
    expect(setListingHeadState('/resources/published-today--abc123', { label: 'A' })).toBe(false);
    expect(setListingHeadState(livePath, 'missing')).toBe(true);
    expect(setListingHeadState(livePath, 'missing')).toBe(false);
    expect(setListingHeadState(livePath, null)).toBe(true);
  });
});

describe('metadata for listings in the bundled snapshot', () => {
  it('is unchanged, whatever a live record is called', () => {
    const before = resolvePageMetadata(snapshotPath);
    expect(before.index).toBe(true);
    setListingHeadState(snapshotPath, { label: 'Renamed' });
    expect(resolvePageMetadata(snapshotPath)).toEqual(before);
  });

  it('turns into the noindex not-found page once live data says the listing is gone', () => {
    setListingHeadState(snapshotPath, 'missing');
    expect(resolvePageMetadata(snapshotPath)).toMatchObject({
      title: 'Page not found | Housing Navigator',
      index: false,
      canonicalUrl: null,
    });
  });
});
