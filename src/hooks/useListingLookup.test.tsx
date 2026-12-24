import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { waitlistPath } from '../lib/entityRoutes';
import WaitlistDetail from '../pages/WaitlistDetail';
import { STATIC_WAITLISTS } from '../services/data/staticDataService';
import {
  listingHeadState,
  listingLookupStatus,
  PROPERTY_LISTINGS,
  RESOURCE_LISTINGS,
  WAITLIST_LISTINGS,
} from './useListingLookup';

describe('listingLookupStatus', () => {
  it('shows a record as soon as it is known, before live data settles', () => {
    expect(listingLookupStatus(true, false)).toBe('found');
    expect(listingLookupStatus(true, true)).toBe('found');
  });

  it('keeps loading while live data could still have the record', () => {
    expect(listingLookupStatus(false, false)).toBe('loading');
  });

  it('is missing once live data loaded or failed without the record', () => {
    expect(listingLookupStatus(false, true)).toBe('missing');
  });
});

describe('listingHeadState', () => {
  it('leaves snapshot records to their prerendered metadata', () => {
    expect(listingHeadState('found', true, 'Rent Help')).toBeNull();
  });

  it('names a record only live data knows', () => {
    expect(listingHeadState('found', false, 'Rent Help')).toEqual({ label: 'Rent Help' });
  });

  it('says nothing while loading', () => {
    expect(listingHeadState('loading', false, '')).toBeNull();
  });

  it('marks a missing record, even one this build still has a page for', () => {
    expect(listingHeadState('missing', false, '')).toBe('missing');
    expect(listingHeadState('missing', true, '')).toBe('missing');
  });
});

describe('listing kinds', () => {
  it('find snapshot records by slug and label them like the prerendered titles', () => {
    const waitlist = STATIC_WAITLISTS[0];
    const slug = waitlistPath(waitlist).split('/')[2];
    expect(WAITLIST_LISTINGS.find(WAITLIST_LISTINGS.snapshot, slug)).toBe(waitlist);
    expect(WAITLIST_LISTINGS.label(waitlist)).toBe(`${waitlist.agency} waitlist`);
    expect(RESOURCE_LISTINGS.find(RESOURCE_LISTINGS.snapshot, 'not-published--0')).toBeUndefined();
    expect(PROPERTY_LISTINGS.find(PROPERTY_LISTINGS.snapshot, 'not-published--0')).toBeUndefined();
  });
});

describe('a detail page before live data has been tried', () => {
  function render(path: string): string {
    return renderToString(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/waitlist/:slug" element={<WaitlistDetail />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it('renders a snapshot record straight away with no loading state', () => {
    const waitlist = STATIC_WAITLISTS[0];
    const html = render(waitlistPath(waitlist));
    expect(html).toContain('<h1');
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('find that page');
  });

  it('shows the route loading state, not "Page not found", for a slug outside the snapshot', () => {
    const html = render('/waitlist/published-today--abc123/');
    expect(html).toContain('role="status"');
    expect(html).toContain('Loading…');
    expect(html).not.toContain('<h1');
    expect(html).not.toContain('find that page');
  });
});
