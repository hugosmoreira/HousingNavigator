/**
 * Chooses the lines of the printed county sheet: one page with who to call
 * first, waiting lists, rent help, shelter and statewide lines.
 *
 * It only reads what the county page already chose (utils/countyHelp.ts), so
 * the sheet and the page never disagree. Pure: no clock, no browser.
 */

import type { CountyPage } from '../data/countyPages';
import { STATE_NAMES } from '../data/serviceAreas';
import { formatPreviewDate, previewStatus } from '../lib/homePreviews';
import { SITE_URL } from '../lib/siteUrl';
import type { Program } from '../types';
import type { CountyHelp } from './countyHelp';

/** A sheet is one page. More waiting lists than this are named as a number. */
export const SHEET_WAITLIST_LIMIT = 8;
export const SHEET_STATEWIDE_LIMIT = 4;

export interface SheetLine {
  name: string;
  phone: string;
}

export interface SheetWaitlist {
  name: string;
  status: string;
  /** "Dec 1, 2026", or null when no date is recorded. */
  checked: string | null;
}

export interface CountySheet {
  title: string;
  firstCalls: SheetLine[];
  waitlists: SheetWaitlist[];
  /** Waiting lists that did not fit on the sheet. */
  moreWaitlists: number;
  rentHelp: SheetLine[];
  shelter: SheetLine[];
  statewide: SheetLine[];
  /** The county page, without "https://", short enough to type. */
  pageAddress: string;
}

const line = (program: Program): SheetLine => ({ name: program.program_name, phone: program.phone?.trim() ?? '' });

export function countySheet(page: CountyPage, help: CountyHelp): CountySheet {
  const shown = new Set(help.firstCalls.map((program) => program.id));
  return {
    title: `Housing help in ${page.county} County, ${STATE_NAMES[page.state]}`,
    firstCalls: help.firstCalls.map(line),
    waitlists: help.waitlists.slice(0, SHEET_WAITLIST_LIMIT).map((waitlist) => ({
      name: waitlist.agency,
      status: previewStatus(waitlist).label,
      checked: formatPreviewDate(waitlist.last_checked ?? ''),
    })),
    moreWaitlists: Math.max(0, help.waitlists.length - SHEET_WAITLIST_LIMIT),
    rentHelp: help.rentHelp.items.map(line),
    shelter: help.shelter.items.map(line),
    // A statewide line that is already a first call is not printed twice.
    statewide: help.statewide.filter((program) => !shown.has(program.id) && program.phone?.trim())
      .slice(0, SHEET_STATEWIDE_LIMIT).map(line),
    pageAddress: `${SITE_URL.replace(/^https?:\/\//, '')}${page.path}/`,
  };
}
