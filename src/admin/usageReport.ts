import { requireSupabase } from '../lib/supabaseClient';

/**
 * Usage totals for the admin (migration 0036). The numbers are daily totals
 * that the site keeps itself. They hold nothing about a visitor.
 */
export interface UsageTotals {
  page_view: number;
  listing_view: number;
  phone_click: number;
  website_click: number;
  county_filter: number;
}

export interface UsageCountyRow {
  state: string;
  county: string;
  county_page_views: number;
  listing_views: number;
  phone_clicks: number;
  website_clicks: number;
  filter_uses: number;
  follows: number;
  new_follows: number;
  total: number;
}

export interface UsageListingRow {
  kind: 'resource' | 'waitlist' | 'property';
  id: string;
  name: string;
  state: string;
  county: string;
  views: number;
  phone_clicks: number;
  website_clicks: number;
}

export interface UsageReport {
  days: number;
  from_day: string;
  to_day: string;
  /** The first day with any count. Null before anything was counted. */
  first_day: string | null;
  totals: UsageTotals;
  by_day: Array<{ day: string; page_view: number; listing_view: number; phone_click: number; website_click: number }>;
  pages: Array<{ page: string; views: number }>;
  counties: UsageCountyRow[];
  listings: UsageListingRow[];
  people: {
    accounts: number;
    new_accounts: number;
    waitlist_follows: number;
    new_waitlist_follows: number;
    people_following: number;
    saved_resources: number;
    new_saved_resources: number;
  };
}

export const USAGE_PERIODS = [7, 30, 90, 365] as const;

/** Returns null when the report is not available, for example before migration 0036 is applied. */
export async function loadUsageReport(days: number): Promise<UsageReport | null> {
  try {
    const client = await requireSupabase();
    const { data, error } = await client.rpc('usage_report', { p_days: days });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    return data as UsageReport;
  } catch {
    return null;
  }
}

export function usageCountyLabel(row: { state: string; county: string }): string {
  if (!row.county) return 'No county';
  // "Statewide" and similar are stored in the county field of some listings.
  const name = /county$/i.test(row.county) || /statewide|multiple|regional/i.test(row.county)
    ? row.county : `${row.county} County`;
  return row.state ? `${name}, ${row.state}` : name;
}

const PAGE_LABELS: Record<string, string> = {
  home: 'Home',
  resources: 'Resources',
  waitlist: 'Waitlists',
  mission: 'Mission',
  privacy: 'Privacy',
  terms: 'Terms',
  help: 'Help',
  accessibility: 'Accessibility',
  contact: 'Contact',
  map: 'Map',
  housing_help_oregon: 'Oregon: all counties',
};

/** A readable name for a page name such as "housing_help_hood_river_all". */
export function usagePageLabel(page: string): string {
  if (PAGE_LABELS[page]) return PAGE_LABELS[page];
  const county = /^housing_help_(.+)_all$/.exec(page);
  const words = (county ? county[1] : page.replace(/^housing_help_/, '')).split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  return county ? `${words} County page` : words;
}

/**
 * The report as plain text, ready to paste into an email or a document.
 * Counts only. It names counties and listings, never a person.
 */
export function usageSummaryText(report: UsageReport, county?: UsageCountyRow): string {
  const period = `${report.from_day} to ${report.to_day} (${report.days} days)`;
  if (county) {
    return [
      `Housing Navigator, ${usageCountyLabel(county)}`,
      period,
      `County page opened: ${county.county_page_views}`,
      `Listings opened: ${county.listing_views}`,
      `Phone numbers tapped: ${county.phone_clicks}`,
      `Provider websites opened: ${county.website_clicks}`,
      `Searches for this county: ${county.filter_uses}`,
      `People following a waitlist here: ${county.follows}`,
      'These are counts of actions, not of people.',
    ].join('\n');
  }
  return [
    'Housing Navigator, all counties',
    period,
    `Pages opened: ${report.totals.page_view}`,
    `Listings opened: ${report.totals.listing_view}`,
    `Phone numbers tapped: ${report.totals.phone_click}`,
    `Provider websites opened: ${report.totals.website_click}`,
    `Searches by county: ${report.totals.county_filter}`,
    `Accounts: ${report.people.accounts}`,
    `Waitlist follows: ${report.people.waitlist_follows}`,
    'These are counts of actions, not of people.',
  ].join('\n');
}
