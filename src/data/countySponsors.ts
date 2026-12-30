/**
 * County sponsors: an organization that helps pay to keep the site free and is
 * named on one county page and on its printed sheet.
 *
 * A sponsor never changes what is listed, the order, or any status. An
 * organization that is listed on the site cannot be a sponsor.
 *
 * To name a sponsor, add one line to COUNTY_SPONSORS. The key is the county
 * page slug, for example 'klamath-county'.
 *
 * This file loads only with a county page.
 */

import type { CountyPage } from './countyPages';

export interface CountySponsor {
  /** The name as the sponsor writes it. */
  name: string;
  /** The sponsor's own website. */
  url?: string;
  /** True for the placeholder shown on the sample page. Never set for a real sponsor. */
  sample?: boolean;
}

/** No county has a sponsor yet. */
export const COUNTY_SPONSORS: Record<string, CountySponsor> = {};

/** Added to a county page address to see where a sponsor's name would be. */
export const SPONSOR_SAMPLE_QUERY = '?sponsor=sample';

const SAMPLE_SPONSOR: CountySponsor = { name: 'Your organization', sample: true };

/** The sponsor of a county page, or null when it has none. */
export function countySponsor(page: CountyPage): CountySponsor | null {
  return COUNTY_SPONSORS[page.slug] ?? null;
}

/**
 * The placeholder sponsor, when the address asks for the sample and the county
 * has no sponsor. The name is fixed: an address can never put its own words on
 * the page.
 */
export function sampleSponsor(page: CountyPage, search: string): CountySponsor | null {
  if (countySponsor(page)) return null;
  return new URLSearchParams(search).get('sponsor') === 'sample' ? SAMPLE_SPONSOR : null;
}

/** "Free in Klamath County thanks to": the words before the sponsor's name. */
export function sponsorLead(page: CountyPage): string {
  return `Free in ${page.county} County thanks to`;
}

/** The whole line as plain text, for the printed sheet. */
export function sponsorText(page: CountyPage, sponsor: CountySponsor): string {
  return `${sponsorLead(page)} ${sponsor.name}${sponsor.sample ? ' (sample)' : ''}.`;
}
