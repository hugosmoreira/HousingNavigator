/**
 * Titles, descriptions and neighbours for the county pages and the Oregon
 * index. Made from the county list in countyPages.ts. This file is larger than
 * that list, so nothing that loads with the first page may import it.
 */

import { STATE_NAMES } from './serviceAreas';
import {
  COUNTY_PAGES,
  OREGON_COUNTY_PAGES,
  OREGON_INDEX_PATH,
  countyPageFor,
  type CountyPage,
} from './countyPages';

export interface PageText {
  path: string;
  title: string;
  heading: string;
  description: string;
}

/** "Baker County" in its own state, "Clark County, Washington" from another state. */
export function countyLabel(page: CountyPage, fromState: CountyPage['state'] = page.state): string {
  return page.state === fromState
    ? `${page.county} County`
    : `${page.county} County, ${STATE_NAMES[page.state]}`;
}

export function countyPageText(page: CountyPage): PageText {
  const stateName = STATE_NAMES[page.state];
  const place = `${page.county} County, ${stateName}`;
  return {
    path: page.path,
    title: `Housing help in ${place} | Housing Navigator`,
    // Oregon is the main state of the site, so only other states are named.
    heading: page.state === 'OR' ? `Housing help in ${page.county} County` : `Housing help in ${place}`,
    description:
      `Who to call first, housing waiting lists, rent help and shelter for ${place}. ` +
      'Each listing shows the date we last checked it.',
  };
}

export const OREGON_INDEX_TEXT: PageText = {
  path: OREGON_INDEX_PATH,
  title: 'Housing help in Oregon by county | Housing Navigator',
  heading: 'Housing help in Oregon by county',
  description:
    `Choose one of the ${OREGON_COUNTY_PAGES.length} Oregon counties to see who to call first, ` +
    'housing waiting lists, rent help and shelter for that county.',
};

/** Every generated page, for metadata, the sitemap and prerendering. */
export function housingHelpPageTexts(): PageText[] {
  return [OREGON_INDEX_TEXT, ...COUNTY_PAGES.map(countyPageText)];
}

// Oregon counties that share a border. Each pair is listed on both sides; a
// test checks that.
const OREGON_NEIGHBOURS: Record<string, string[]> = {
  Baker: ['Grant', 'Malheur', 'Union', 'Wallowa'],
  Benton: ['Lane', 'Lincoln', 'Linn', 'Polk'],
  Clackamas: ['Hood River', 'Marion', 'Multnomah', 'Wasco', 'Washington', 'Yamhill'],
  Clatsop: ['Columbia', 'Tillamook', 'Washington'],
  Columbia: ['Clatsop', 'Multnomah', 'Washington'],
  Coos: ['Curry', 'Douglas'],
  Crook: ['Deschutes', 'Grant', 'Harney', 'Jefferson', 'Wheeler'],
  Curry: ['Coos', 'Douglas', 'Josephine'],
  Deschutes: ['Crook', 'Harney', 'Jefferson', 'Klamath', 'Lake', 'Lane', 'Linn'],
  Douglas: ['Coos', 'Curry', 'Jackson', 'Josephine', 'Klamath', 'Lane'],
  Gilliam: ['Morrow', 'Sherman', 'Wasco', 'Wheeler'],
  Grant: ['Baker', 'Crook', 'Harney', 'Malheur', 'Morrow', 'Umatilla', 'Union', 'Wheeler'],
  Harney: ['Crook', 'Deschutes', 'Grant', 'Lake', 'Malheur'],
  'Hood River': ['Clackamas', 'Multnomah', 'Wasco'],
  Jackson: ['Douglas', 'Josephine', 'Klamath'],
  Jefferson: ['Crook', 'Deschutes', 'Linn', 'Marion', 'Wasco', 'Wheeler'],
  Josephine: ['Curry', 'Douglas', 'Jackson'],
  Klamath: ['Deschutes', 'Douglas', 'Jackson', 'Lake', 'Lane'],
  Lake: ['Deschutes', 'Harney', 'Klamath'],
  Lane: ['Benton', 'Deschutes', 'Douglas', 'Klamath', 'Lincoln', 'Linn'],
  Lincoln: ['Benton', 'Lane', 'Polk', 'Tillamook'],
  Linn: ['Benton', 'Deschutes', 'Jefferson', 'Lane', 'Marion', 'Polk'],
  Malheur: ['Baker', 'Grant', 'Harney'],
  Marion: ['Clackamas', 'Jefferson', 'Linn', 'Polk', 'Wasco', 'Yamhill'],
  Morrow: ['Gilliam', 'Grant', 'Umatilla', 'Wheeler'],
  Multnomah: ['Clackamas', 'Columbia', 'Hood River', 'Washington'],
  Polk: ['Benton', 'Lincoln', 'Linn', 'Marion', 'Tillamook', 'Yamhill'],
  Sherman: ['Gilliam', 'Wasco'],
  Tillamook: ['Clatsop', 'Lincoln', 'Polk', 'Washington', 'Yamhill'],
  Umatilla: ['Grant', 'Morrow', 'Union', 'Wallowa'],
  Union: ['Baker', 'Grant', 'Umatilla', 'Wallowa'],
  Wallowa: ['Baker', 'Umatilla', 'Union'],
  Wasco: ['Clackamas', 'Gilliam', 'Hood River', 'Jefferson', 'Marion', 'Sherman', 'Wheeler'],
  Washington: ['Clackamas', 'Clatsop', 'Columbia', 'Multnomah', 'Tillamook', 'Yamhill'],
  Wheeler: ['Crook', 'Gilliam', 'Grant', 'Jefferson', 'Morrow', 'Wasco'],
  Yamhill: ['Clackamas', 'Marion', 'Polk', 'Tillamook', 'Washington'],
};

// Clark County, Washington is across the Columbia River from these two.
const ACROSS_THE_RIVER_FROM_CLARK = ['Columbia', 'Multnomah'];

/** Pages of the counties next to this one. Counties without a page are left out. */
export function neighbouringCountyPages(page: CountyPage): CountyPage[] {
  const pages: Array<CountyPage | null> =
    page.state === 'OR'
      ? [
          ...(OREGON_NEIGHBOURS[page.county] ?? []).map((county) => countyPageFor('OR', county)),
          ACROSS_THE_RIVER_FROM_CLARK.includes(page.county) ? countyPageFor('WA', 'Clark') : null,
        ]
      : page.county === 'Clark'
        ? ACROSS_THE_RIVER_FROM_CLARK.map((county) => countyPageFor('OR', county))
        : [];
  return pages.filter((candidate): candidate is CountyPage => candidate !== null);
}
