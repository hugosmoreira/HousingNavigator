/**
 * Chooses what a county page shows: first calls, waiting lists, rent help,
 * shelter, other help, properties and statewide resources.
 *
 * The same functions make the page, its structured data and the counts on the
 * Oregon index, so the three always agree. Nothing here depends on the clock
 * or on input order, so the prerendered page and the browser agree too.
 */

import { DIRECTORY_CATEGORIES, DIRECTORY_CATEGORY_LABELS, legacyToDirectoryCategory } from '../data/categoryMap';
import type { CountyPage } from '../data/countyPages';
import { programServesArea, serviceAreasForProgram } from '../data/serviceAreas';
import type { AffordableProperty, Program, WaitlistEntry } from '../types';
import { directoryUrl, RESOURCE_NEEDS } from './resourceDirectoryState';
import { waitlistServesCounty } from './waitlistCounties';

export const FIRST_CALL_LIMIT = 3;
export const SECTION_LIMIT = 3;
export const OTHER_CATEGORY_LIMIT = 2;
export const WAITLIST_LIMIT = 6;
export const PROPERTY_LIMIT = 4;
export const STATEWIDE_LIMIT = 6;

/** The directory category as plain text, so a category added later still works. */
export function programCategory(program: Program): string {
  return program.directory_category ?? legacyToDirectoryCategory(program.category);
}

export function categoryLabel(category: string): string {
  const labels: Record<string, string | undefined> = DIRECTORY_CATEGORY_LABELS;
  if (labels[category]) return labels[category];
  const words = category.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// A listing whose own name says it is the front door. 211 counts only as the
// name of the line ("211info", "Washington 2-1-1"), not as a room number.
const FIRST_CALL_NAME =
  /coordinated[\s-]+(entry|access|assessment|housing access)|^2-?1-?1|\b(oregon|washington) 2-?1-?1\b/i;
// A description counts only when it says what the listing is. A sentence such
// as "referrals come through coordinated entry" names another front door.
const FIRST_CALL_DESCRIPTION =
  /\bthe community action agency for\b|\bcoordinated[\s-]+entry (site|program|hub|access point)\b|\bcentral(ized)? (intake|access point)\b/i;
// Shelters, lawyers and housing providers often name the front door in their
// text without being it, so their descriptions are not read.
const DESCRIPTION_CATEGORIES = new Set([
  'supportive_services', 'rent_assistance', 'eviction_prevention', 'rapid_rehousing', 'outreach',
]);

/**
 * True for the place to call first: a coordinated entry line, the intake of a
 * community action agency, or 211.
 */
export function isFirstCall(program: Program): boolean {
  const category = programCategory(program);
  if (category === 'coordinated_entry') return true;
  if (/coordinated[\s-]+entry/i.test(program.raw_category ?? '')) return true;
  if (FIRST_CALL_NAME.test(program.program_name)) return true;
  return (
    DESCRIPTION_CATEGORIES.has(category) &&
    !program.service_tags?.includes('utility_help') &&
    FIRST_CALL_DESCRIPTION.test(program.description ?? '')
  );
}

/** True when the listing names this county, not only the whole state. */
export function isLocalProgram(program: Program, page: CountyPage): boolean {
  return serviceAreasForProgram(program).some(
    (area) => area.state === page.state && area.county === page.county,
  );
}

/** True when the listing serves every county of the state. */
export function isStatewideProgram(program: Program, state: CountyPage['state']): boolean {
  return serviceAreasForProgram(program).some((area) => area.state === state && area.county === null);
}

/** Highest priority first, then the listing that serves fewer counties, then by name. */
function byPriority(a: Program, b: Program): number {
  return (
    b.priority_score - a.priority_score ||
    serviceAreasForProgram(a).length - serviceAreasForProgram(b).length ||
    a.program_name.localeCompare(b.program_name) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

const WAITLIST_ORDER: Record<WaitlistEntry['status'], number> = { open: 0, limited: 1, unknown: 2, closed: 3 };

/** Open lists first, then the list checked most recently. */
function byOpenness(a: WaitlistEntry, b: WaitlistEntry): number {
  return (
    WAITLIST_ORDER[a.status] - WAITLIST_ORDER[b.status] ||
    (b.last_checked || '').localeCompare(a.last_checked || '') ||
    a.agency.localeCompare(b.agency) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

export interface DirectoryLink {
  category: string;
  label: string;
  /** Listings the directory shows for this county and category, statewide ones included. */
  count: number;
  url: string;
}

export interface CategoryGroup {
  category: string;
  label: string;
  /** The few listings shown on the county page. */
  items: Program[];
  link: DirectoryLink;
}

export interface CountyHelp {
  /** Local front doors first, then one statewide line such as 211. */
  firstCalls: Program[];
  hasLocalFirstCall: boolean;
  /** Every waiting list that serves the county, open ones first. */
  waitlists: WaitlistEntry[];
  openWaitlists: number;
  rentHelp: { items: Program[]; links: DirectoryLink[] };
  shelter: { items: Program[]; links: DirectoryLink[] };
  otherCategories: CategoryGroup[];
  properties: AffordableProperty[];
  propertyCount: number;
  statewide: Program[];
  statewideCount: number;
  /** Listings that name this county. */
  localCount: number;
}

const RENT_CATEGORIES = ['rent_assistance', 'eviction_prevention'];
const SHELTER_CATEGORIES = ['emergency_shelter'];

/** The resource directory, filtered to the county and, when it has that filter, the category. */
export function countyDirectoryUrl(page: CountyPage, category?: string): string {
  const need = RESOURCE_NEEDS.find((option) => option.value === `category:${category}`)?.value;
  return directoryUrl({
    query: '',
    need: need ?? 'all',
    area: { state: page.state, county: page.county },
    household: null,
    sort: 'relevance',
    invalidLink: false,
  });
}

export function countyHelp(
  page: CountyPage,
  programs: readonly Program[],
  waitlists: readonly WaitlistEntry[],
  properties: readonly AffordableProperty[],
): CountyHelp {
  const serving = programs.filter((program) => programServesArea(program, page.state, page.county));
  const local = serving.filter((program) => isLocalProgram(program, page)).sort(byPriority);
  const statewideAll = serving.filter((program) => !isLocalProgram(program, page)).sort(byPriority);

  const localFirstCalls = local.filter(isFirstCall).slice(0, FIRST_CALL_LIMIT);
  const statewideFirstCalls = statewideAll.filter(isFirstCall).slice(0, 1);
  const firstCalls = [...localFirstCalls, ...statewideFirstCalls];
  const shown = new Set(firstCalls.map((program) => program.id));

  const linkFor = (category: string): DirectoryLink => ({
    category,
    label: categoryLabel(category),
    count: serving.filter((program) => programCategory(program) === category).length,
    url: countyDirectoryUrl(page, category),
  });
  // A first call that also gives rent help or shelter is listed again here, so
  // these sections never look empty when help exists.
  const section = (categories: string[]) => ({
    items: local
      .filter((program) => categories.includes(programCategory(program)))
      .slice(0, SECTION_LIMIT),
    links: categories.map(linkFor).filter((link) => link.count > 0),
  });

  const known: string[] = DIRECTORY_CATEGORIES;
  const otherCategories = [...new Set(local.map(programCategory))]
    .filter((category) => !RENT_CATEGORIES.includes(category) && !SHELTER_CATEGORIES.includes(category))
    .sort((a, b) => {
      const [left, right] = [known.indexOf(a), known.indexOf(b)];
      return (left < 0 ? known.length : left) - (right < 0 ? known.length : right) || a.localeCompare(b);
    })
    .map((category): CategoryGroup => ({
      category,
      label: categoryLabel(category),
      items: local
        .filter((program) => programCategory(program) === category && !shown.has(program.id))
        .slice(0, OTHER_CATEGORY_LIMIT),
      link: linkFor(category),
    }))
    // A category whose only listings are already shown as first calls adds nothing.
    .filter((group) => group.items.length > 0);

  const servedWaitlists = waitlists
    .filter((waitlist) => waitlist.agency.trim() && waitlistServesCounty(waitlist, page.county))
    .sort(byOpenness);
  const countyProperties = properties
    .filter((property) => property.state === page.state && property.county === page.county)
    .sort((a, b) => b.priority_score - a.priority_score || a.name.localeCompare(b.name));
  const statewide = statewideAll.filter((program) => !shown.has(program.id));

  return {
    firstCalls,
    hasLocalFirstCall: localFirstCalls.length > 0,
    waitlists: servedWaitlists,
    openWaitlists: servedWaitlists.filter((waitlist) => waitlist.status === 'open').length,
    rentHelp: section(RENT_CATEGORIES),
    shelter: section(SHELTER_CATEGORIES),
    otherCategories,
    properties: countyProperties.slice(0, PROPERTY_LIMIT),
    propertyCount: countyProperties.length,
    statewide: statewide.slice(0, STATEWIDE_LIMIT),
    statewideCount: statewide.length,
    localCount: local.length,
  };
}

export interface CountyCounts {
  page: CountyPage;
  /** Listings that name the county. */
  resources: number;
  openWaitlists: number;
}

/** The numbers shown next to each county on the Oregon index. */
export function countyCounts(
  pages: readonly CountyPage[],
  programs: readonly Program[],
  waitlists: readonly WaitlistEntry[],
): CountyCounts[] {
  return pages.map((page) => ({
    page,
    resources: programs.filter((program) => isLocalProgram(program, page)).length,
    openWaitlists: waitlists.filter(
      (waitlist) => waitlist.status === 'open' && waitlistServesCounty(waitlist, page.county),
    ).length,
  }));
}
