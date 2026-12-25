import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import CountyPrintSheet from '../components/CountyPrintSheet';
import { COUNTY_PAGES } from '../data/countyPages';
import type { Program, WaitlistEntry } from '../types';
import { countyHelp } from './countyHelp';
import { countySheet, SHEET_STATEWIDE_LIMIT, SHEET_WAITLIST_LIMIT } from './countySheet';

const baker = COUNTY_PAGES.find((page) => page.county === 'Baker' && page.state === 'OR')!;
const base: Program = {
  id: 'base', program_name: 'Example provider', county: 'Baker', state: 'OR',
  service_areas: [{ state: 'OR', county: 'Baker' }],
  category: 'comprehensive_support', directory_category: 'supportive_services', who_it_helps: [],
  application_method: 'phone', referral_required: false, phone: '541-555-0100', website: '',
  status: 'unknown', status_confidence: 'low', priority_score: 5, notes: '', last_verified: '2026-12-01',
};
const program = (name: string, patch: Partial<Program> = {}): Program => ({ ...base, id: name, program_name: name, ...patch });
const statewide = (name: string, patch: Partial<Program> = {}) =>
  program(name, { county: 'Other', service_areas: [{ state: 'OR', county: null }], ...patch });
const waitlist = (agency: string, patch: Partial<WaitlistEntry> = {}): WaitlistEntry => ({
  id: agency, agency, county: 'Baker', status: 'open', last_checked: '2026-12-01', website: '', ...patch,
});

const programs = [
  program('Baker Coordinated Entry', { priority_score: 9, phone: '541-555-0101' }),
  program('Baker rent help', { directory_category: 'rent_assistance', phone: '541-555-0102' }),
  program('Baker shelter', { directory_category: 'emergency_shelter', phone: '541-555-0103' }),
  statewide('211info Oregon', { phone: '211' }),
  statewide('State tenant line', { directory_category: 'legal_aid', phone: '800-555-0104' }),
  statewide('State line without a phone', { directory_category: 'legal_aid', phone: '' }),
  program('Lane shelter', { county: 'Lane', directory_category: 'emergency_shelter', service_areas: [{ state: 'OR', county: 'Lane' }] }),
];
const waitlists = [
  waitlist('Closed list', { status: 'closed', last_checked: '2026-11-03' }),
  waitlist('Open list'),
  waitlist('List without a date', { status: 'limited', last_checked: '' }),
  waitlist('Lane list', { county: 'Lane' }),
];
const sheetFor = (lists = waitlists, listings = programs) => countySheet(baker, countyHelp(baker, listings, lists, []));

describe('printed county sheet: what goes on it', () => {
  const sheet = sheetFor();

  it('names the county and gives the short address of its page', () => {
    expect(sheet.title).toBe('Housing help in Baker County, Oregon');
    expect(sheet.pageAddress).toBe('housingnavigator.us/housing-help/baker-county/');
  });

  it('lists the first calls with their phone numbers', () => {
    expect(sheet.firstCalls[0]).toEqual({ name: 'Baker Coordinated Entry', phone: '541-555-0101' });
    expect(sheet.firstCalls.map((line) => line.name)).toContain('211info Oregon');
  });

  it('lists the waiting lists of this county, open ones first, with status and date', () => {
    expect(sheet.waitlists).toEqual([
      { name: 'Open list', status: 'Listed open', checked: 'Dec 1, 2026' },
      { name: 'List without a date', status: 'Limited applications', checked: null },
      { name: 'Closed list', status: 'Listed closed', checked: 'Nov 3, 2026' },
    ]);
    expect(sheet.moreWaitlists).toBe(0);
  });

  it('keeps rent help and shelter local', () => {
    expect(sheet.rentHelp).toEqual([{ name: 'Baker rent help', phone: '541-555-0102' }]);
    expect(sheet.shelter).toEqual([{ name: 'Baker shelter', phone: '541-555-0103' }]);
  });

  it('prints a statewide line once, and only when it has a phone number', () => {
    const names = sheet.statewide.map((line) => line.name);
    expect(names).toContain('State tenant line');
    expect(names).not.toContain('State line without a phone');
    // 211 is already a first call.
    expect(names).not.toContain('211info Oregon');
    expect(sheet.statewide.length).toBeLessThanOrEqual(SHEET_STATEWIDE_LIMIT);
  });

  it('stays one page: extra waiting lists become a number', () => {
    const many = Array.from({ length: SHEET_WAITLIST_LIMIT + 5 }, (_, index) => waitlist(`List ${String(index).padStart(2, '0')}`));
    const long = sheetFor(many);
    expect(long.waitlists).toHaveLength(SHEET_WAITLIST_LIMIT);
    expect(long.moreWaitlists).toBe(5);
  });
});

describe('printed county sheet: the page', () => {
  const render = (sheet = sheetFor()) =>
    renderToStaticMarkup(createElement(CountyPrintSheet, { sheet, printedOn: 'December 24, 2026' }));
  const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

  it('is hidden on screen and shown on paper', () => {
    expect(render()).toMatch(/^<div class="hidden print:block[^"]*"/);
  });

  it('shows the day it was printed and tells the reader to call first', () => {
    const page = text(render());
    expect(page).toContain('Printed on December 24, 2026.');
    expect(page).toContain('Call before you go');
    expect(page).toContain('housingnavigator.us/housing-help/baker-county/');
    expect(page).toContain('It is not a housing provider and does not take applications.');
  });

  it('writes phone numbers out and has no link, because paper cannot be clicked', () => {
    const html = render();
    expect(text(html)).toContain('Baker Coordinated Entry 541-555-0101');
    expect(html).not.toContain('<a ');
  });

  it('says "we checked on", never "verified"', () => {
    const page = text(render());
    expect(page).toContain('We checked on');
    expect(page).toContain('No date');
    expect(page).not.toMatch(/verified/i);
  });

  it('still helps when the county has no listing', () => {
    const page = text(render(sheetFor([], [])));
    expect(page).toContain('Call 211. They can tell you who to call in this county.');
    expect(page).toContain('We have no waiting list for this county yet.');
    expect(page).not.toContain('Statewide lines');
  });

  it('counts the waiting lists that did not fit', () => {
    const many = Array.from({ length: SHEET_WAITLIST_LIMIT + 1 }, (_, index) => waitlist(`List ${String(index).padStart(2, '0')}`));
    expect(text(render(sheetFor(many)))).toContain('1 more waiting list is on the website.');
  });
});
