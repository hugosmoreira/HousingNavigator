import { describe, expect, it } from 'vitest';
import { countyPageFor, OREGON_COUNTY_PAGES } from '../data/countyPages';
import type { AffordableProperty, Program, WaitlistEntry } from '../types';
import {
  categoryLabel,
  countyCounts,
  countyDirectoryUrl,
  countyHelp,
  FIRST_CALL_LIMIT,
  isFirstCall,
  isLocalProgram,
  OTHER_CATEGORY_LIMIT,
  PROPERTY_LIMIT,
  SECTION_LIMIT,
  STATEWIDE_LIMIT,
} from './countyHelp';

const baker = countyPageFor('OR', 'Baker')!;
const clark = countyPageFor('WA', 'Clark')!;

const base: Program = {
  id: 'base', program_name: 'Example provider', county: 'Baker', state: 'OR',
  service_areas: [{ state: 'OR', county: 'Baker' }],
  category: 'comprehensive_support', directory_category: 'supportive_services',
  who_it_helps: [], application_method: 'phone', referral_required: false,
  phone: '541-555-0100', website: '', status: 'unknown', status_confidence: 'low',
  priority_score: 5, notes: '', last_verified: '2026-12-01',
};
const program = (id: string, patch: Partial<Program> = {}): Program => ({ ...base, id, program_name: id, ...patch });
const statewide = (id: string, patch: Partial<Program> = {}) =>
  program(id, { county: 'Other', service_areas: [{ state: 'OR', county: null }], ...patch });
const waitlist = (id: string, patch: Partial<WaitlistEntry> = {}): WaitlistEntry => ({
  id, agency: id, county: 'Baker', status: 'open', last_checked: '2026-12-01', website: '', ...patch,
});
const property = (id: string, patch: Partial<AffordableProperty> = {}): AffordableProperty => ({
  id, name: id, property_type: 'affordable_apartments', city: 'Baker City', county: 'Baker', state: 'OR',
  ami_levels: [], bedroom_types: [], audiences: [], last_verified: '2026-12-01', priority_score: 1, ...patch,
});

describe('isFirstCall', () => {
  it('accepts the coordinated entry category before any listing has it', () => {
    // The category is compared as text: it is added to the type separately.
    expect(isFirstCall(program('a', { directory_category: 'coordinated_entry' as Program['directory_category'] }))).toBe(true);
    expect(isFirstCall(program('b', { raw_category: 'Coordinated Entry' }))).toBe(true);
  });

  it.each([
    'Example County Coordinated Entry',
    'Example County Coordinated Housing Access',
    'Example Agency - Coordinated Entry Assessment (Two Counties)',
    'Example Alliance - Coordinated-Entry Access Points',
    '211info Oregon',
    'Washington 2-1-1',
  ])('accepts a front door named in the listing name: %s', (name) => {
    expect(isFirstCall(program('named', { program_name: name }))).toBe(true);
  });

  it.each([
    'Example Agency is the community action agency for Example County. Housing staff talk with people who may lose housing.',
    'A walk-in coordinated entry site where people who are homeless can get a housing assessment.',
    "Example County's coordinated entry program for people who need housing or shelter.",
    'Centralized intake for emergency shelter and housing assistance in Example County.',
  ])('accepts a description that says what the listing is: %s', (description) => {
    expect(isFirstCall(program('described', { description }))).toBe(true);
    expect(isFirstCall(program('rent', { description, directory_category: 'rent_assistance' }))).toBe(true);
  });

  it.each([
    'Program enrollment comes through county coordinated-access systems.',
    'There is no walk-in access; call 211 for screening and coordinated intake.',
    'You get in by doing the housing assessment and waiting for a room.',
    'Longer-term programs pick people from the coordinated entry waitlist.',
    'Free online classes from a community action group.',
  ])('rejects a description that only points to another front door: %s', (description) => {
    expect(isFirstCall(program('pointer', { description }))).toBe(false);
  });

  it('does not read the description of a shelter, a law office, a housing provider or a utility program', () => {
    const description = 'Example Agency is the community action agency for Example County.';
    for (const directory_category of ['emergency_shelter', 'legal_aid', 'public_housing', 'section8_waitlist'] as const) {
      expect(isFirstCall(program('other', { description, directory_category })), directory_category).toBe(false);
    }
    expect(isFirstCall(program('energy', { description, service_tags: ['utility_help'] }))).toBe(false);
  });

  it('does not read notes, eligibility text or ordinary names', () => {
    expect(isFirstCall(program('notes', { notes: 'Referred through Coordinated Entry. Call 211.' }))).toBe(false);
    expect(isFirstCall(program('who', { eligibility_summary: 'People assessed by coordinated entry.' }))).toBe(false);
    expect(isFirstCall(program('Example Community Action - Energy Assistance'))).toBe(false);
    expect(isFirstCall(program('Suite 211 Legal Clinic A2110'))).toBe(false);
  });
});

describe('countyHelp', () => {
  const programs: Program[] = [
    program('Low rent help', { directory_category: 'rent_assistance', priority_score: 1 }),
    program('Baker Coordinated Entry', { priority_score: 9 }),
    program('Top rent help', { directory_category: 'rent_assistance', priority_score: 8 }),
    program('Eviction help', { directory_category: 'eviction_prevention', priority_score: 7 }),
    program('Rent help 4', { directory_category: 'rent_assistance', priority_score: 6 }),
    program('Region legal aid', { directory_category: 'legal_aid',
      service_areas: [{ state: 'OR', county: 'Baker' }, { state: 'OR', county: 'Grant' }] }),
    program('Energy help'),
    program('Case management', { priority_score: 6 }),
    program('Furniture bank', { priority_score: 2 }),
    program('Grant shelter', { county: 'Grant', directory_category: 'emergency_shelter',
      service_areas: [{ state: 'OR', county: 'Grant' }] }),
    program('Washington shelter', { state: 'WA', directory_category: 'emergency_shelter',
      service_areas: [{ state: 'WA', county: 'Clark' }] }),
    statewide('211info Oregon', { priority_score: 90 }),
    statewide('State legal line', { directory_category: 'legal_aid', priority_score: 80 }),
    statewide('State shelter line', { directory_category: 'emergency_shelter', priority_score: 70 }),
  ];
  const help = countyHelp(baker, programs, [], []);
  const names = (items: Program[]) => items.map((item) => item.program_name);

  it('puts the local front door before the statewide line', () => {
    expect(names(help.firstCalls)).toEqual(['Baker Coordinated Entry', '211info Oregon']);
    expect(help.hasLocalFirstCall).toBe(true);
  });

  it('falls back to the statewide line, and says so, when the county has no front door', () => {
    const grant = countyHelp(countyPageFor('OR', 'Grant')!, programs, [], []);
    expect(names(grant.firstCalls)).toEqual(['211info Oregon']);
    expect(grant.hasLocalFirstCall).toBe(false);
    expect(countyHelp(clark, programs, [], []).firstCalls).toEqual([]);
  });

  it('shows at most three local front doors and one statewide line', () => {
    const many = [
      ...Array.from({ length: 5 }, (_, index) => program(`Coordinated Entry ${index}`)),
      statewide('211 line A'), statewide('211 line B'),
    ];
    const result = countyHelp(baker, many, [], []);
    expect(result.firstCalls).toHaveLength(FIRST_CALL_LIMIT + 1);
    expect(result.firstCalls.filter((item) => isLocalProgram(item, baker))).toHaveLength(FIRST_CALL_LIMIT);
  });

  it('lists a few local rent help listings, best first, with links that count statewide ones too', () => {
    expect(names(help.rentHelp.items)).toEqual(['Top rent help', 'Eviction help', 'Rent help 4']);
    expect(help.rentHelp.items).toHaveLength(SECTION_LIMIT);
    expect(help.rentHelp.links).toEqual([
      { category: 'rent_assistance', label: 'Rent assistance', count: 3,
        url: '/resources/?area=OR%3ABaker&need=category%3Arent_assistance' },
      { category: 'eviction_prevention', label: 'Eviction prevention', count: 1,
        url: '/resources/?area=OR%3ABaker&need=category%3Aeviction_prevention' },
    ]);
  });

  it('keeps shelter empty when only another county or the state has one, and still links the statewide one', () => {
    expect(help.shelter.items).toEqual([]);
    expect(help.shelter.links).toEqual([expect.objectContaining({ category: 'emergency_shelter', count: 1 })]);
    expect(countyHelp(clark, programs, [], []).shelter.links[0].count).toBe(1);
  });

  it('groups the other local listings by category, in directory order, without repeating a first call', () => {
    expect(help.otherCategories.map((group) => group.category)).toEqual(['legal_aid', 'supportive_services']);
    const support = help.otherCategories[1];
    expect(names(support.items)).toEqual(['Case management', 'Energy help']);
    expect(support.items).toHaveLength(OTHER_CATEGORY_LIMIT);
    // Local: coordinated entry, energy, case management and furniture. Statewide: 211.
    expect(support.link.count).toBe(5);
    expect(help.otherCategories[0].link).toMatchObject({ label: 'Legal aid', count: 2 });
  });

  it('lists statewide programs once, without the one already shown as a first call', () => {
    expect(names(help.statewide)).toEqual(['State legal line', 'State shelter line']);
    expect(help.statewideCount).toBe(2);
    const many = Array.from({ length: STATEWIDE_LIMIT + 3 }, (_, index) => statewide(`State program ${index}`));
    const result = countyHelp(baker, many, [], []);
    expect(result.statewide).toHaveLength(STATEWIDE_LIMIT);
    expect(result.statewideCount).toBe(STATEWIDE_LIMIT + 3);
  });

  it('counts only listings that name the county as local', () => {
    expect(help.localCount).toBe(9);
    expect(isLocalProgram(programs[5], baker)).toBe(true);
    expect(isLocalProgram(programs[11], baker)).toBe(false);
  });

  it('gives the same answer whatever order the records arrive in', () => {
    const reversed = countyHelp(baker, [...programs].reverse(), [], []);
    expect(names(reversed.firstCalls)).toEqual(names(help.firstCalls));
    expect(names(reversed.rentHelp.items)).toEqual(names(help.rentHelp.items));
    expect(reversed.otherCategories.map((group) => names(group.items))).toEqual(
      help.otherCategories.map((group) => names(group.items)),
    );
  });

  it('accepts a category that the directory does not know yet', () => {
    const future = program('Future listing', { directory_category: 'utility_assistance' as Program['directory_category'] });
    const result = countyHelp(baker, [future], [], []);
    expect(result.otherCategories).toEqual([expect.objectContaining({ category: 'utility_assistance', label: 'Utility assistance' })]);
    // Without that filter in the directory, the link shows the whole county.
    expect(result.otherCategories[0].link.url).toBe('/resources/?area=OR%3ABaker');
    expect(categoryLabel('legal_aid')).toBe('Legal aid');
  });

  it('puts open waiting lists first and reads other counties served', () => {
    const waitlists = [
      waitlist('Closed list', { status: 'closed', last_checked: '2026-12-20' }),
      waitlist('Unknown list', { status: 'unknown' }),
      waitlist('Old open list', { last_checked: '2026-10-01' }),
      waitlist('New open list', { last_checked: '2026-12-10' }),
      waitlist('Limited list', { status: 'limited' }),
      waitlist('Regional list', { county: 'Union', served_counties: ['Baker County', 'Grant'], last_checked: '2026-11-01' }),
      waitlist('Other county list', { county: 'Union' }),
      waitlist('   ', { county: 'Baker' }),
    ];
    const result = countyHelp(baker, [], waitlists, []);
    expect(result.waitlists.map((item) => item.agency)).toEqual([
      'New open list', 'Regional list', 'Old open list', 'Limited list', 'Unknown list', 'Closed list',
    ]);
    expect(result.openWaitlists).toBe(3);
  });

  it('lists a few properties of the county and state, and counts them', () => {
    const properties = [
      ...Array.from({ length: PROPERTY_LIMIT + 2 }, (_, index) => property(`Baker homes ${index}`, { priority_score: index })),
      property('Other county', { county: 'Grant' }),
      property('Other state', { state: 'WA' }),
    ];
    const result = countyHelp(baker, [], [], properties);
    expect(result.properties).toHaveLength(PROPERTY_LIMIT);
    expect(result.properties[0].name).toBe(`Baker homes ${PROPERTY_LIMIT + 1}`);
    expect(result.propertyCount).toBe(PROPERTY_LIMIT + 2);
  });

  it('returns empty sections, not errors, for a county without data', () => {
    const empty = countyHelp(baker, [], [], []);
    expect(empty).toMatchObject({
      firstCalls: [], hasLocalFirstCall: false, waitlists: [], openWaitlists: 0, otherCategories: [],
      properties: [], statewide: [], localCount: 0,
    });
    expect(empty.rentHelp).toEqual({ items: [], links: [] });
    expect(empty.shelter).toEqual({ items: [], links: [] });
  });

  it('builds directory links the directory accepts', () => {
    expect(countyDirectoryUrl(baker)).toBe('/resources/?area=OR%3ABaker');
    expect(countyDirectoryUrl(clark, 'emergency_shelter')).toBe('/resources/?area=WA%3AClark&need=category%3Aemergency_shelter');
    expect(countyDirectoryUrl(countyPageFor('OR', 'Hood River')!, 'legal_aid'))
      .toBe('/resources/?area=OR%3AHood+River&need=category%3Alegal_aid');
  });
});

describe('countyCounts', () => {
  it('counts local listings and open waiting lists for each county', () => {
    const counts = countyCounts(
      OREGON_COUNTY_PAGES,
      [program('a'), program('b', { service_areas: [{ state: 'OR', county: 'Baker' }, { state: 'OR', county: 'Union' }] }),
        statewide('c'), program('d', { state: 'WA', service_areas: [{ state: 'WA', county: 'Clark' }] })],
      [waitlist('open'), waitlist('closed', { status: 'closed' }),
        waitlist('regional', { county: 'Union', served_counties: ['Baker'] })],
    );
    expect(counts).toHaveLength(36);
    expect(counts.find((entry) => entry.page.county === 'Baker')).toMatchObject({ resources: 2, openWaitlists: 2 });
    expect(counts.find((entry) => entry.page.county === 'Union')).toMatchObject({ resources: 1, openWaitlists: 1 });
    expect(counts.find((entry) => entry.page.county === 'Lane')).toMatchObject({ resources: 0, openWaitlists: 0 });
  });
});
