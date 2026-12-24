import { describe, expect, it } from 'vitest';
import {
  COUNTY_PAGES,
  countyPageFor,
  findCountyPage,
  housingHelpAnalyticsPage,
  isOregonIndexPath,
  OREGON_COUNTY_PAGES,
  OREGON_INDEX_PATH,
} from './countyPages';
import {
  countyLabel,
  countyPageText,
  housingHelpPageTexts,
  neighbouringCountyPages,
  OREGON_INDEX_TEXT,
} from './countyPageContent';
import { LOCAL_LANDING_PAGES } from './localLandingPages';
import { COUNTIES_BY_STATE } from './serviceAreas';

describe('county pages', () => {
  it('has one page for each Oregon county and one for Clark County, Washington', () => {
    expect(OREGON_COUNTY_PAGES.map((page) => page.county)).toEqual(COUNTIES_BY_STATE.OR);
    expect(OREGON_COUNTY_PAGES).toHaveLength(36);
    expect(COUNTY_PAGES.filter((page) => page.state === 'WA').map((page) => page.county)).toEqual(['Clark']);
    expect(new Set(COUNTY_PAGES.map((page) => page.path)).size).toBe(COUNTY_PAGES.length);
    for (const page of COUNTY_PAGES) expect(page.path).toMatch(/^\/housing-help\/[a-z]+(-[a-z]+)*-county$/);
  });

  it('finds a county page with or without the closing slash', () => {
    expect(findCountyPage('/housing-help/hood-river-county/')).toMatchObject({ county: 'Hood River', state: 'OR' });
    expect(findCountyPage('/housing-help/baker-county')).toMatchObject({ county: 'Baker', state: 'OR' });
    expect(findCountyPage('/housing-help/clark-county/')).toMatchObject({ county: 'Clark', state: 'WA' });
    expect(countyPageFor('OR', 'Washington')?.path).toBe('/housing-help/washington-county');
  });

  it('has no page for an unknown county, another Washington county or a deeper address', () => {
    for (const path of [
      '/housing-help/not-a-county/',
      '/housing-help/king-county/',
      '/housing-help/baker/',
      '/housing-help/',
      '/housing-help/baker-county/rent-assistance/',
      '/resources/baker-county/',
      '/baker-county/',
    ]) {
      expect(findCountyPage(path), path).toBeNull();
    }
    expect(countyPageFor('WA', 'King')).toBeNull();
    expect(countyPageFor('WA', 'Baker')).toBeNull();
  });

  it('knows the Oregon index address', () => {
    expect(OREGON_INDEX_PATH).toBe('/housing-help/oregon');
    expect(isOregonIndexPath('/housing-help/oregon/')).toBe(true);
    expect(isOregonIndexPath('/housing-help/oregon-county/')).toBe(false);
    expect(findCountyPage('/housing-help/oregon/')).toBeNull();
  });
});

describe('analytics names for /housing-help/ pages', () => {
  it('keeps the name of every hand-written page', () => {
    for (const page of LOCAL_LANDING_PAGES) {
      expect(housingHelpAnalyticsPage(`${page.path}/`), page.path).toBe(
        `housing_help_${page.county.toLowerCase()}_${page.service ?? 'all'}`,
      );
    }
  });

  it('names the new county pages and the index', () => {
    expect(housingHelpAnalyticsPage('/housing-help/baker-county/')).toBe('housing_help_baker_all');
    expect(housingHelpAnalyticsPage('/housing-help/hood-river-county')).toBe('housing_help_hood_river_all');
    expect(housingHelpAnalyticsPage('/housing-help/oregon/')).toBe('housing_help_oregon');
  });

  it('has no name for a page that does not exist', () => {
    for (const path of [
      '/housing-help/not-a-county/',
      '/housing-help/baker-county/rent-assistance/',
      '/housing-help/clark-county/affordable-housing/',
      '/housing-help/oregon/rent-assistance/',
      '/housing-help/multnomah-county/rent-assistance/extra/',
      '/housing-help/',
      '/resources/',
    ]) {
      expect(housingHelpAnalyticsPage(path), path).toBeNull();
    }
  });
});

describe('county page texts', () => {
  it('gives every generated page its own title, heading and short description', () => {
    const texts = housingHelpPageTexts();
    expect(texts).toHaveLength(COUNTY_PAGES.length + 1);
    expect(new Set(texts.map((text) => text.title)).size).toBe(texts.length);
    expect(new Set(texts.map((text) => text.description)).size).toBe(texts.length);
    for (const text of texts) {
      expect(text.title.length, text.title).toBeLessThanOrEqual(65);
      expect(text.description.length, text.description).toBeLessThanOrEqual(160);
      expect(`${text.title} ${text.heading} ${text.description}`).not.toMatch(/verified|complete|all programs/i);
    }
  });

  it('names the state where two counties could be confused', () => {
    expect(countyPageText(countyPageFor('OR', 'Washington')!)).toMatchObject({
      title: 'Housing help in Washington County, Oregon | Housing Navigator',
      heading: 'Housing help in Washington County',
    });
    expect(countyPageText(countyPageFor('WA', 'Clark')!).heading).toBe('Housing help in Clark County, Washington');
    expect(countyLabel(countyPageFor('WA', 'Clark')!, 'OR')).toBe('Clark County, Washington');
    expect(countyLabel(countyPageFor('OR', 'Baker')!)).toBe('Baker County');
    expect(OREGON_INDEX_TEXT.description).toContain('36 Oregon counties');
  });

  it('keeps the headings of the two older county pages', () => {
    for (const page of LOCAL_LANDING_PAGES.filter((candidate) => !candidate.service)) {
      expect(countyPageText(findCountyPage(page.path)!).heading).toBe(page.heading);
    }
  });
});

describe('neighbouring counties', () => {
  it('gives every Oregon county at least two neighbours, and each pair on both sides', () => {
    for (const page of OREGON_COUNTY_PAGES) {
      const neighbours = neighbouringCountyPages(page);
      expect(neighbours.length, page.county).toBeGreaterThanOrEqual(2);
      expect(neighbours.map((neighbour) => neighbour.path)).not.toContain(page.path);
      expect(new Set(neighbours.map((neighbour) => neighbour.path)).size).toBe(neighbours.length);
      for (const neighbour of neighbours) {
        expect(
          neighbouringCountyPages(neighbour).map((candidate) => candidate.path),
          `${neighbour.county} should list ${page.county}`,
        ).toContain(page.path);
      }
    }
  });

  it('links Clark County, Washington with the two Oregon counties across the river', () => {
    const clark = countyPageFor('WA', 'Clark')!;
    expect(neighbouringCountyPages(clark).map((page) => page.county)).toEqual(['Columbia', 'Multnomah']);
    expect(neighbouringCountyPages(countyPageFor('OR', 'Columbia')!)).toContain(clark);
    expect(neighbouringCountyPages(countyPageFor('OR', 'Baker')!)).not.toContain(clark);
  });
});
