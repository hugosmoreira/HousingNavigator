import { describe, expect, it } from 'vitest';
import { usageCountyLabel, usagePageLabel, usageSummaryText, type UsageReport } from './usageReport';

const county = {
  state: 'OR', county: 'Baker', county_page_views: 12, listing_views: 30, phone_clicks: 4,
  website_clicks: 6, filter_uses: 3, follows: 2, new_follows: 1, total: 55,
};
const report: UsageReport = {
  days: 30, from_day: '2026-11-25', to_day: '2026-12-24', first_day: '2026-12-20',
  totals: { page_view: 100, listing_view: 40, phone_click: 5, website_click: 8, county_filter: 9 },
  by_day: [], pages: [], counties: [county], listings: [],
  people: {
    accounts: 7, new_accounts: 1, waitlist_follows: 4, new_waitlist_follows: 1,
    people_following: 3, saved_resources: 2, new_saved_resources: 0,
  },
};

describe('usage report labels', () => {
  it('names a county with its state', () => {
    expect(usageCountyLabel({ state: 'OR', county: 'Hood River' })).toBe('Hood River County, OR');
    expect(usageCountyLabel({ state: '', county: 'Baker' })).toBe('Baker County');
    expect(usageCountyLabel({ state: 'OR', county: 'Statewide' })).toBe('Statewide, OR');
    expect(usageCountyLabel({ state: '', county: '' })).toBe('No county');
  });

  it('turns a page name into words', () => {
    expect(usagePageLabel('home')).toBe('Home');
    expect(usagePageLabel('waitlist')).toBe('Waitlists');
    expect(usagePageLabel('housing_help_oregon')).toBe('Oregon: all counties');
    expect(usagePageLabel('housing_help_hood_river_all')).toBe('Hood River County page');
    expect(usagePageLabel('housing_help_clark_rent_assistance')).toBe('Clark Rent Assistance');
    expect(usagePageLabel('something_new')).toBe('Something New');
  });
});

describe('usage report as text', () => {
  it('gives the totals for all counties', () => {
    expect(usageSummaryText(report).split('\n')).toEqual([
      'Housing Navigator, all counties',
      '2026-11-25 to 2026-12-24 (30 days)',
      'Pages opened: 100',
      'Listings opened: 40',
      'Phone numbers tapped: 5',
      'Provider websites opened: 8',
      'Searches by county: 9',
      'Accounts: 7',
      'Waitlist follows: 4',
      'These are counts of actions, not of people.',
    ]);
  });

  it('gives the totals for one county', () => {
    expect(usageSummaryText(report, county).split('\n')).toEqual([
      'Housing Navigator, Baker County, OR',
      '2026-11-25 to 2026-12-24 (30 days)',
      'County page opened: 12',
      'Listings opened: 30',
      'Phone numbers tapped: 4',
      'Provider websites opened: 6',
      'Searches for this county: 3',
      'People following a waitlist here: 2',
      'These are counts of actions, not of people.',
    ]);
  });

  it('never says "verified" and names no person', () => {
    const text = usageSummaryText(report) + usageSummaryText(report, county);
    expect(text).not.toMatch(/verified/i);
    expect(text).not.toMatch(/@/);
  });
});
