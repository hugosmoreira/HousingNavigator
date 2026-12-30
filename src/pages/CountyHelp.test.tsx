import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CountyHelp from './CountyHelp';
import type { AffordableProperty, Program, WaitlistEntry } from '../types';

const data = vi.hoisted(() => ({
  programs: [] as Program[], waitlists: [] as WaitlistEntry[], properties: [] as AffordableProperty[],
  error: null as Error | null,
}));
vi.mock('../hooks/usePrograms', () => ({ usePrograms: () => ({ programs: data.programs, error: data.error, loading: false, settled: true }) }));
vi.mock('../hooks/useWaitlists', () => ({ useWaitlists: () => ({ waitlists: data.waitlists, error: null, loading: false, settled: true }) }));
vi.mock('../hooks/useAffordableProperties', () => ({ useAffordableProperties: () => ({ properties: data.properties, error: null, loading: false, settled: true }) }));
vi.mock('../auth/UserDataContext', () => ({ useUserData: () => ({ isResourceSaved: () => false, toggleResource: async () => {} }) }));

const base: Program = {
  id: 'base', program_name: 'Example provider', county: 'Baker', state: 'OR',
  service_areas: [{ state: 'OR', county: 'Baker' }],
  category: 'comprehensive_support', directory_category: 'supportive_services', who_it_helps: [],
  application_method: 'phone', referral_required: false, phone: '541-555-0100', website: '',
  status: 'unknown', status_confidence: 'low', priority_score: 5, notes: '', last_verified: '2026-12-01',
};
const program = (name: string, patch: Partial<Program> = {}): Program => ({ ...base, id: name, program_name: name, ...patch });
const waitlist = (agency: string, patch: Partial<WaitlistEntry> = {}): WaitlistEntry => ({
  id: agency, agency, county: 'Baker', status: 'open', last_checked: '2026-12-01', website: '', ...patch,
});

function render(path: string): string {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[path]}><CountyHelp /></MemoryRouter>);
}
function section(html: string, id: string): string {
  const start = html.indexOf(`<section aria-labelledby="${id}"`);
  return start < 0 ? '' : html.slice(start, html.indexOf('</section>', start));
}
const headings = (html: string, tag: string) =>
  [...html.matchAll(new RegExp(`<${tag}[^>]*>(.*?)</${tag}>`, 'g'))].map((match) => match[1].replace(/<[^>]+>/g, ''));

beforeEach(() => {
  data.error = null;
  data.programs = [
    program('Baker Coordinated Entry', { priority_score: 9 }),
    program('Baker rent help', { directory_category: 'rent_assistance' }),
    program('Baker shelter', { directory_category: 'emergency_shelter' }),
    program('Baker legal aid', { directory_category: 'legal_aid' }),
    program('211info Oregon', { county: 'Other', phone: '211', service_areas: [{ state: 'OR', county: null }] }),
    program('State tenant line', { county: 'Other', directory_category: 'legal_aid', service_areas: [{ state: 'OR', county: null }] }),
    program('Lane shelter', { county: 'Lane', directory_category: 'emergency_shelter', service_areas: [{ state: 'OR', county: 'Lane' }] }),
  ];
  data.waitlists = [
    waitlist('Baker closed list', { status: 'closed' }),
    waitlist('Baker open list'),
    waitlist('Regional open list', { county: 'Union', served_counties: ['Baker'] }),
    waitlist('Lane list', { county: 'Lane' }),
  ];
  data.properties = [{
    id: 'p1', name: 'Baker Court Apartments', property_type: 'affordable_apartments', city: 'Baker City',
    county: 'Baker', state: 'OR', ami_levels: [], bedroom_types: [], audiences: [], last_verified: '2026-11-15', priority_score: 1,
  }];
});

describe('county page', () => {
  it('names no sponsor in the saved page, also when the address asks for the sample', () => {
    for (const path of ['/housing-help/baker-county/', '/housing-help/baker-county/?sponsor=sample']) {
      const html = render(path);
      expect(html).not.toContain('data-county-sponsor');
      expect(html).not.toContain('thanks to');
    }
  });

  it('has one h1 and its sections in the agreed order', () => {
    const html = render('/housing-help/baker-county/');
    expect(headings(html, 'h1')).toEqual(['Housing help in Baker County']);
    expect(headings(html, 'h2')).toEqual([
      'First calls',
      'Housing waiting lists for Baker County',
      'Rent help',
      'Shelter',
      'More help in Baker County',
      'Affordable apartments in Baker County',
      'Help for every Oregon county',
      'Nearby counties',
    ]);
    expect(html).toContain('This page is for people who live in Baker County, Oregon.');
  });

  it('shows the local front door first, then 211, as full cards with a phone link', () => {
    const first = section(render('/housing-help/baker-county/'), 'first-calls');
    expect(headings(first, 'h3')).toEqual(['Baker Coordinated Entry', '211info Oregon']);
    expect(first).toContain('Start here.');
    expect(first).toContain('href="tel:211"');
    expect(first).toContain('href="tel:+15415550100"');
  });

  it('lists waiting lists that serve the county, open ones first, with status and check date', () => {
    const lists = section(render('/housing-help/baker-county/'), 'waitlists');
    const names = [...lists.matchAll(/<a[^>]*href="\/waitlist\/[^"]+"[^>]*>(.*?)<\/a>/g)].map((match) => match[1]);
    expect(names).toEqual(['Baker open list', 'Regional open list', 'Baker closed list']);
    expect(lists).toContain('2 lists are recorded as open out of 3.');
    expect(lists).toContain('Listed open');
    expect(lists).toContain('Listed closed');
    expect(lists).toContain('Checked on Dec 1, 2026 against its source');
    expect(lists).toContain('Serves Union, Baker counties');
    expect(lists).not.toContain('Lane list');
    expect(lists).toContain('href="/waitlist/"');
  });

  it('shows only a few waiting lists until the visitor asks for all of them', () => {
    data.waitlists = Array.from({ length: 9 }, (_, index) => waitlist(`Baker list ${index}`));
    const lists = section(render('/housing-help/baker-county/'), 'waitlists');
    expect(lists.match(/href="\/waitlist\/[^"]+--/g)).toHaveLength(6);
    expect(lists).toContain('>Show all 9 waiting lists for Baker County</button>');
  });

  it('links each section to the same list in the directory', () => {
    const html = render('/housing-help/baker-county/');
    expect(section(html, 'rent-help')).toMatch(
      /href="\/resources\/\?area=OR%3ABaker&amp;need=category%3Arent_assistance"[^>]*>Rent assistance: see 1 listing for Baker County<\/a>/,
    );
    expect(section(html, 'shelter')).toContain('Emergency shelter: see 1 listing for Baker County');
    expect(section(html, 'shelter')).not.toContain('Lane shelter');
    expect(section(html, 'more-help')).toContain('Legal aid: see all 2 for Baker County');
    expect(section(html, 'more-help')).not.toContain('Baker Coordinated Entry');
    expect(section(html, 'statewide')).toContain('href="/resources/?area=OR%3ABaker"');
  });

  it('lists statewide programs and county properties in short form', () => {
    const html = render('/housing-help/baker-county/');
    expect(section(html, 'statewide')).toContain('State tenant line');
    expect(section(html, 'statewide')).not.toContain('211info Oregon');
    expect(section(html, 'statewide').match(/<article/g)).toBeNull();
    expect(section(html, 'properties')).toContain('Baker Court Apartments');
    expect(section(html, 'properties')).toContain('Checked on Nov 15, 2026 against its source');
  });

  it('links the neighbouring counties and the Oregon index', () => {
    const nearby = section(render('/housing-help/baker-county/'), 'nearby');
    const links = [...nearby.matchAll(/href="([^"]+)"[^>]*>(.*?)<\/a>/g)].map((match) => [match[1], match[2]]);
    expect(links).toEqual([
      ['/housing-help/grant-county/', 'Grant County'],
      ['/housing-help/malheur-county/', 'Malheur County'],
      ['/housing-help/union-county/', 'Union County'],
      ['/housing-help/wallowa-county/', 'Wallowa County'],
      ['/housing-help/oregon/', 'All Oregon counties'],
    ]);
    expect(section(render('/housing-help/columbia-county/'), 'nearby')).toContain('>Clark County, Washington</a>');
  });

  it('says so in plain words when a county has no listing for a section', () => {
    const html = render('/housing-help/harney-county/');
    expect(headings(html, 'h1')).toEqual(['Housing help in Harney County']);
    expect(section(html, 'first-calls')).toContain('We have no local intake listing for Harney County yet.');
    expect(headings(section(html, 'first-calls'), 'h3')).toEqual(['211info Oregon']);
    expect(section(html, 'waitlists')).toContain('We have no waiting list for Harney County yet.');
    expect(section(html, 'rent-help')).toContain('We have no local rent help listing for Harney County yet.');
    expect(section(html, 'shelter')).toContain('We have no local shelter listing for Harney County yet.');
    expect(section(html, 'shelter')).toContain('<a href="tel:211" class="font-semibold text-primary hover:underline">Call 211</a>');
    for (const id of ['more-help', 'properties']) expect(section(html, id)).toBe('');
    expect(headings(html, 'h2')).toContain('Help for every Oregon county');
  });

  it('still tells people to call 211 when the catalog is empty', () => {
    data.programs = [];
    data.waitlists = [];
    data.properties = [];
    const html = render('/housing-help/wheeler-county/');
    expect(section(html, 'first-calls')).toContain('We have no first-call listing for Wheeler County yet.');
    expect(section(html, 'first-calls')).toContain('href="tel:211"');
    expect(headings(html, 'h2')).toEqual(['First calls', 'Housing waiting lists for Wheeler County', 'Rent help', 'Shelter', 'Nearby counties']);
    expect(html).not.toContain('<article');
  });

  it('keeps the Clark County, Washington page with Washington statewide programs only', () => {
    data.programs.push(program('Washington tenant line', { state: 'WA', county: 'Other', service_areas: [{ state: 'WA', county: null }] }));
    const html = render('/housing-help/clark-county/');
    expect(headings(html, 'h1')).toEqual(['Housing help in Clark County, Washington']);
    expect(section(html, 'statewide')).toContain('Help for every Washington county');
    expect(section(html, 'statewide')).toContain('Washington tenant line');
    expect(html).not.toContain('State tenant line');
    expect(html).not.toContain('211info Oregon');
  });

  it('warns when the listings could not be refreshed, without the technical reason', () => {
    data.error = new Error('network unavailable');
    const html = render('/housing-help/baker-county/');
    expect(html).toContain('We could not refresh the listings.');
    expect(html).not.toContain('network unavailable');
  });

  it('never calls a listing verified in its own words', () => {
    // "Last verified" comes from the shared resource card, which this page does not change.
    const html = render('/housing-help/baker-county/').replace(/Last verified/g, '');
    expect(html).not.toMatch(/verified/i);
  });

  it('shows the not-found page for an unknown county', () => {
    for (const path of ['/housing-help/not-a-county/', '/housing-help/king-county/', '/housing-help/baker/']) {
      const html = render(path);
      expect(html, path).toContain('We couldn&#x27;t find that page.');
      expect(html, path).not.toContain('First calls');
    }
  });
});

describe('Oregon index', () => {
  it('lists all 36 counties with their counts and a link to each page', () => {
    const html = render('/housing-help/oregon/');
    expect(headings(html, 'h1')).toEqual(['Housing help in Oregon by county']);
    const links = [...html.matchAll(/href="(\/housing-help\/[a-z-]+-county\/)"/g)].map((match) => match[1]);
    expect(links).toHaveLength(37);
    expect(new Set(links).size).toBe(37);
    expect(links.slice(0, 2)).toEqual(['/housing-help/baker-county/', '/housing-help/benton-county/']);
    expect(links[36]).toBe('/housing-help/clark-county/');
    expect(html).toMatch(/Baker County<\/span><span[^>]*>4 local resources · 2 open waiting lists<\/span>/);
    expect(html).toMatch(/Lane County<\/span><span[^>]*>1 local resource · 1 open waiting list<\/span>/);
    expect(html).toMatch(/Harney County<\/span><span[^>]*>No local listing yet<\/span>/);
    expect(html).toContain('2 more resources serve every Oregon county.');
    expect(html).toContain('href="/resources/?area=OR"');
    expect(html).toContain('>Clark County, Washington</a>');
  });
});
