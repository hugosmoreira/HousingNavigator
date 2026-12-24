/**
 * County pages under /housing-help/.
 *
 * Every Oregon county has a page, and so does Clark County, Washington. The
 * list is made from the county names the app already has, not written by hand.
 *
 * This file loads with the first page (analytics uses it to label page views),
 * so it holds only the county list and short helpers. Titles, descriptions and
 * neighbours are in countyPageContent.ts, and the choice of listings is in
 * utils/countyHelp.ts. Both load only with a county page.
 */

import type { SupportedState } from '../types';
import { COUNTIES_BY_STATE } from './serviceAreas';

export interface CountyPage {
  county: string;
  state: SupportedState;
  /** Last part of the address, for example "hood-river-county". */
  slug: string;
  /** Address without the closing slash, for example "/housing-help/baker-county". */
  path: string;
}

export const HOUSING_HELP_PREFIX = '/housing-help';
export const OREGON_INDEX_PATH = `${HOUSING_HELP_PREFIX}/oregon`;

/** Washington counties that have a page. Other Washington counties have none. */
const WASHINGTON_PAGE_COUNTIES = ['Clark'];

function countyPage(county: string, state: SupportedState): CountyPage {
  const slug = `${county.toLowerCase().replace(/ /g, '-')}-county`;
  return { county, state, slug, path: `${HOUSING_HELP_PREFIX}/${slug}` };
}

export const OREGON_COUNTY_PAGES: CountyPage[] = COUNTIES_BY_STATE.OR.map((county) =>
  countyPage(county, 'OR'),
);

export const COUNTY_PAGES: CountyPage[] = [
  ...OREGON_COUNTY_PAGES,
  ...WASHINGTON_PAGE_COUNTIES.map((county) => countyPage(county, 'WA')),
];

/** Address parts after /housing-help/, or null for any other address. */
function housingHelpParts(pathname: string): string[] | null {
  const [empty, root, ...parts] = pathname.replace(/\/+$/, '').split('/');
  return empty === '' && `/${root}` === HOUSING_HELP_PREFIX ? parts : null;
}

/** The county page at this address. A service page below it is not a county page. */
export function findCountyPage(pathname: string): CountyPage | null {
  const parts = housingHelpParts(pathname);
  if (parts?.length !== 1) return null;
  return COUNTY_PAGES.find((page) => page.slug === parts[0]) ?? null;
}

/** The page for a county, or null when that county has no page. */
export function countyPageFor(state: SupportedState, county: string): CountyPage | null {
  return COUNTY_PAGES.find((page) => page.state === state && page.county === county) ?? null;
}

export function isOregonIndexPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, '') === OREGON_INDEX_PATH;
}

// The hand-written service pages in localLandingPages.ts, as address part and
// directory category. Kept here in short form so analytics does not load the
// full page texts. A test compares the two lists.
const SERVICE_PAGE_CATEGORIES: Record<string, string> = {
  'rent-assistance': 'rent_assistance',
  'emergency-shelter': 'emergency_shelter',
  'housing-navigation': 'supportive_services',
  'affordable-housing': 'public_housing',
};
const SERVICE_PAGE_COUNT: Record<string, number> = { 'multnomah-county': 4, 'clark-county': 3 };

/**
 * The analytics name of a /housing-help/ page, or null when no such page
 * exists. Only the page name is sent, never the address.
 */
export function housingHelpAnalyticsPage(pathname: string): `housing_help_${string}` | null {
  const parts = housingHelpParts(pathname);
  if (!parts || parts.length < 1 || parts.length > 2) return null;
  const [slug, service] = parts;
  if (service === undefined && slug === 'oregon') return 'housing_help_oregon';

  const page = COUNTY_PAGES.find((candidate) => candidate.slug === slug);
  if (!page) return null;
  const county = page.county.toLowerCase().replace(/ /g, '_');
  if (service === undefined) return `housing_help_${county}_all`;

  const services = Object.keys(SERVICE_PAGE_CATEGORIES).slice(0, SERVICE_PAGE_COUNT[slug] ?? 0);
  return services.includes(service)
    ? `housing_help_${county}_${SERVICE_PAGE_CATEGORIES[service]}`
    : null;
}
