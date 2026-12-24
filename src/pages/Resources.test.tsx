import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Resources from './Resources';
import ResourceDetailView from '../components/ResourceDetailView';
import { LOCAL_LANDING_PAGES, localLandingPrograms } from '../data/localLandingPages';
import type { Program } from '../types';

const data = vi.hoisted(() => ({ programs: [] as Program[], error: null as Error | null, clientReady: true }));
vi.mock('../hooks/usePrograms', () => ({ usePrograms: () => ({ ...data, loading: false }) }));
vi.mock('../hooks/useClientReady', () => ({ useClientReady: () => data.clientReady }));
vi.mock('../auth/UserDataContext', () => ({ useUserData: () => ({ isResourceSaved: () => false, toggleResource: async () => {} }) }));

const base: Program = {
  id: 'test', program_name: 'Example provider', county: 'Multnomah', state: 'OR',
  category: 'comprehensive_support', directory_category: 'supportive_services', who_it_helps: [],
  application_method: 'phone', referral_required: false, phone: '503-555-0100', website: 'https://example.org/help',
  status: 'unknown', status_confidence: 'low', priority_score: 3, notes: '', last_verified: '2026-09-04',
};
function render(path = '/resources/', query = '', shown?: { key: string; count: number }) {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[{ pathname: path.split('?')[0], search: path.includes('?') ? '?' + path.split('?')[1] : '', state: { resourceQuery: query, shown } }]}><Resources /></MemoryRouter>);
}
function titles(html: string) {
  return [...html.matchAll(/<h3[^>]*><a[^>]*>(.*?)<\/a><\/h3>/g)].map(match => match[1]);
}
beforeEach(() => {
  data.error = null;
  data.clientReady = true;
  data.programs = [
    { ...base, id: 'or-mover', program_name: 'Local moving crew', service_tags: ['moving_help'], service_areas: [{ state: 'OR', county: 'Multnomah' }] },
    { ...base, id: 'wa-mover', program_name: 'Washington moving crew', service_tags: ['moving_help'], service_areas: [{ state: 'WA', county: 'King' }] },
    { ...base, id: 'or-rent', program_name: 'Oregon rent program', directory_category: 'rent_assistance', service_areas: [{ state: 'OR', county: null }] },
    { ...base, id: 'internet', program_name: 'Student internet program', service_tags: ['internet_assistance'], service_areas: [{ state: 'OR', county: null }, { state: 'WA', county: null }] },
  ];
});
describe('resource-first directory rendering', () => {
  it('matches the prerendered HTML before applying browser-only filters and saved query', () => {
    data.clientReady = false;
    expect(render('/resources/?area=WA:King&need=service:moving_help', 'moving')).toBe(render('/resources/'));
    expect(render('/housing-help/clark-county/?area=OR:Multnomah', 'moving')).toBe(render('/housing-help/clark-county/'));
  });
  it('offers a filtered return link without putting private search words in its URL', () => {
    const html = renderToStaticMarkup(<MemoryRouter><ResourceDetailView program={base}
      returnTo={{ url: '/resources/?area=OR%3AMultnomah&need=service%3Amoving_help', query: 'private words' }} /></MemoryRouter>);
    expect(html).toContain('Back to results');
    expect(html).toContain('href="/resources/?area=OR%3AMultnomah&amp;need=service%3Amoving_help"');
    expect(html).not.toContain('private words');
    const direct = renderToStaticMarkup(<MemoryRouter><ResourceDetailView program={base} /></MemoryRouter>);
    expect(direct).toContain('Back to all resources');
  });
  it('puts search, need, area and real cards on one page without a county detour or instruction panels', () => {
    const html = render();
    for (const text of ['Search resources', 'Help needed', 'Area', 'Moving help', 'Internet assistance', 'Local moving crew']) expect(html).toContain(text);
    for (const text of ['Browse by area', 'How to use this page', 'Before you contact a program', 'verified listings', 'Latest review', 'More filters', 'overflow-x-auto']) expect(html).not.toContain(text);
    expect(html.indexOf('Help needed')).toBeLessThan(html.indexOf('<article'));
    expect(titles(html)).toHaveLength(4);
    expect(html).toContain('tel:+15035550100');
    expect(html).toContain('Last verified Sep 4, 2026');
  });
  it('selects a need directly without requiring an additional category selection', () => {
    expect(titles(render('/resources/?need=service:moving_help&area=OR:Multnomah'))).toEqual(['Local moving crew']);
    expect(titles(render('/resources/?need=service:internet_assistance&area=WA:King'))).toEqual(['Student internet program']);
  });
  it.each(LOCAL_LANDING_PAGES)('renders the same filters and expected county/service listings at $path', page => {
    const html = render(page.path);
    expect(html).toContain(page.heading);
    expect(html).toContain('Help needed');
    expect(titles(html)).toEqual(localLandingPrograms(page, data.programs).map(program => program.program_name));
    expect(html).not.toContain('How to use this page');
  });
  it('offers the county page once one county with a page is chosen, and not before', () => {
    const link = 'County page: who to call first, waiting lists, rent help and shelter';
    expect(render('/resources/?area=OR:Jackson')).toContain(`<a class="font-semibold text-primary hover:underline" href="/housing-help/jackson-county/" data-discover="true">Jackson ${link}</a>`);
    expect(render('/resources/?area=WA:Clark')).toContain('href="/housing-help/clark-county/"');
    expect(render('/housing-help/multnomah-county/rent-assistance/')).toContain('href="/housing-help/multnomah-county/"');
    for (const path of ['/resources/', '/resources/?area=OR', '/resources/?area=WA:King', '/resources/?area=WA:Multnomah']) {
      expect(render(path), path).not.toContain(link);
    }
  });
  it('leaves unknown county links on the not-found page', () => {
    expect(titles(render('/housing-help/not-a-county/'))).toEqual([]);
    expect(render('/housing-help/not-a-county/')).not.toContain('Help needed');
  });
  it('asks for location clarification without suggesting there is no assistance', () => {
    const html = render('/resources/', 'moving in Benton County');
    expect(html).toContain('Which area did you mean');
    expect(html).toContain('Benton County, OR</button>');
    expect(html).toContain('Benton County, WA</button>');
    expect(titles(html)).toEqual([]);
    expect(html).not.toContain('No matching resources');
  });
  it('does not show unrelated results for malformed area links', () => {
    const html = render('/resources/?area=WA:Multnomah');
    expect(titles(html)).toEqual([]);
    expect(html).toContain('unrecognized filter');
  });
  it('keeps statewide support and distinguishes an empty directory result from no available help', () => {
    expect(titles(render('/resources/?area=OR:Jackson&need=category:rent_assistance'))).toEqual(['Oregon rent program']);
    const html = render('/resources/?area=WA:Clark&need=service:moving_help');
    expect(html).toContain('No matching resources');
    expect(html).toContain('does not mean help is unavailable');
  });
  it('shows the safe cached cards when a refresh fails', () => {
    data.error = new Error('network unavailable');
    const html = render();
    expect(html).toContain('couldn’t refresh');
    expect(titles(html)).toHaveLength(4);
    expect(html).not.toContain('network unavailable');
  });
  it('offers the new categories and groups, and tags a listing made for one group', () => {
    data.programs = [
      { ...base, id: 'vet-rent', program_name: 'Veteran rent program', directory_category: 'rent_assistance', who_it_helps: ['veteran'] },
      { ...base, id: 'general-rent', program_name: 'General rent program', directory_category: 'rent_assistance', priority_score: 9,
        who_it_helps: ['single_adult', 'family', 'senior', 'veteran', 'disability'] },
      { ...base, id: 'line', program_name: 'County housing line', directory_category: 'coordinated_entry', who_it_helps: ['single_adult', 'family'] },
      { ...base, id: 'tribal', program_name: 'Tribal housing office', directory_category: 'housing_authority', who_it_helps: ['single_adult', 'family', 'tribal'] },
    ];
    const html = render();
    for (const option of ['First call', 'Housing authority']) {
      expect(html).toContain('>' + option + '</option>');
    }
    // A need with no listing stays out of the menu, unless a link selects it.
    for (const option of ['Street outreach', 'Case management and navigation', 'Legal aid']) {
      expect(html).not.toContain('>' + option + '</option>');
    }
    expect(render('/resources/?need=category:case_management')).toContain('>Case management and navigation</option>');
    expect(html.indexOf('>First call</option>')).toBeLessThan(html.indexOf('>Rent assistance</option>'));
    expect(html).toContain('For veterans');
    expect(html).toContain('For Native and tribal communities');
    expect(html.match(/For veterans/g)).toHaveLength(1); // not on the general listing
    expect(titles(render('/resources/?need=category:coordinated_entry'))).toEqual(['County housing line']);
    expect(titles(render('/resources/?need=category:housing_authority&household=tribal'))).toEqual(['Tribal housing office']);
    const open = render('/resources/?household=youth');
    expect(open).toContain('Who it&#x27;s for: Youth and young adults');
    expect(titles(open)).toEqual([]);
  });
  it('lists the programs made for the chosen group before the general ones', () => {
    data.programs = [
      { ...base, id: 'general', program_name: 'General rent program', directory_category: 'rent_assistance', priority_score: 9,
        who_it_helps: ['single_adult', 'family', 'senior', 'veteran', 'disability'] },
      { ...base, id: 'vet', program_name: 'Veteran rent program', directory_category: 'rent_assistance', priority_score: 1, who_it_helps: ['veteran'] },
      { ...base, id: 'senior', program_name: 'Older adult help', who_it_helps: ['senior'] },
    ];
    expect(titles(render('/resources/'))).toEqual(['General rent program', 'Older adult help', 'Veteran rent program']);
    expect(titles(render('/resources/?household=veteran'))).toEqual(['Veteran rent program', 'General rent program']);
    expect(titles(render('/resources/?household=veteran&need=category:rent_assistance'))).toEqual(['Veteran rent program', 'General rent program']);
    expect(titles(render('/resources/?household=veteran&sort=alpha'))).toEqual(['General rent program', 'Veteran rent program']);
  });
  it('adds a calm note to a card whose date is old, in the server HTML', () => {
    data.programs = [
      { ...base, id: 'old', program_name: 'Old listing', last_verified: '2020-01-15' },
      { ...base, id: 'new', program_name: 'New listing', last_verified: '2999-01-01' },
    ];
    const html = render();
    expect(html.match(/Checked over 90 days ago\. Call to confirm\./g)).toHaveLength(1);
    expect(html).toContain('Last verified Jan 15, 2020'); // the existing label stays as it is
  });
  it('keeps a selected household visible even with its selector collapsed', () => {
    const html = render('/resources/?household=family');
    expect(html).toContain('Families');
    expect(html).toContain('aria-expanded="false"');
  });
});

describe('statewide city search', () => {
  beforeEach(() => {
    data.programs = [
      { ...base, id: 'washington', program_name: 'Washington County rent help', directory_category: 'rent_assistance', service_areas: [{ state: 'OR', county: 'Washington' }] },
      { ...base, id: 'jackson', program_name: 'Rogue Valley rent help', directory_category: 'rent_assistance', service_areas: [{ state: 'OR', county: 'Jackson' }] },
      { ...base, id: 'marion', program_name: 'Mid-Valley rent help', directory_category: 'rent_assistance', service_areas: [{ state: 'OR', county: 'Marion' }] },
      { ...base, id: 'polk', program_name: 'Polk County food pantry', service_areas: [{ state: 'OR', county: 'Polk' }] },
      { ...base, id: 'statewide', program_name: 'Oregon rent help line', directory_category: 'rent_assistance', service_areas: [{ state: 'OR', county: null }] },
      { ...base, id: 'king', program_name: 'King County rent help', directory_category: 'rent_assistance', service_areas: [{ state: 'WA', county: 'King' }] },
    ];
  });
  it.each(['rent help Medford', 'Medford rent help', 'rent help in Medford'])('%s shows Jackson County and statewide help, not another county first', query => {
    const html = render('/resources/', query);
    expect(titles(html).sort()).toEqual(['Oregon rent help line', 'Rogue Valley rent help']);
    expect(html).toContain('Searching services covering Jackson County, OR, including statewide services.');
    expect(html).toContain('<option value="OR:Jackson" selected="">Jackson County, OR</option>');
    expect(html).toContain('2 resources');
  });
  it('searches both counties for "rent help in Salem" instead of stopping at "Choose an area"', () => {
    const html = render('/resources/', 'rent help in Salem');
    expect(titles(html).sort()).toEqual(['Mid-Valley rent help', 'Oregon rent help line']);
    expect(html).not.toContain('Choose an area');
    expect(html).not.toContain('Choose filters to see resources');
    expect(html).toContain('<option value="search" selected="">Marion and Polk counties, OR</option>');
    expect(html).toContain('Marion County, OR</button>');
    expect(html).toContain('Polk County, OR</button>');
    expect(titles(render('/resources/', 'Salem')).sort()).toEqual(['Mid-Valley rent help', 'Oregon rent help line', 'Polk County food pantry']);
  });
  it('searches every area when the place is not one we know', () => {
    const html = render('/resources/', 'rent help in Mapleton');
    expect(titles(html)).toHaveLength(5);
    expect(html).toContain('this search covers all areas');
    expect(html).toContain('<option value="all" selected="">Oregon &amp; Washington</option>');
    expect(html).not.toContain('Choose filters to see resources');
  });
  it('lets an empty city search widen to every area', () => {
    const html = render('/resources/', 'food pantry Medford');
    expect(html).toContain('No matching resources for Jackson County, OR');
    expect(html).toContain('Search all areas');
    expect(titles(render('/resources/?area=all', 'food pantry Medford'))).toEqual(['Polk County food pantry']);
  });
});

describe('area choices', () => {
  it('lists only counties that have a listing of their own, and keeps the three broad choices', () => {
    const html = render();
    const options = [...html.matchAll(/<option value="((?:OR|WA):[^"]+)"/g)].map(match => match[1]);
    expect(options).toEqual(['OR:Multnomah', 'WA:King']);
    for (const text of ['Oregon &amp; Washington', 'All Oregon counties', 'All Washington counties']) expect(html).toContain(text);
  });
  it('still shows a linked or searched county that has no listing of its own', () => {
    const linked = render('/resources/?area=OR:Jackson');
    expect(linked).toContain('<option value="OR:Jackson" selected="">Jackson County, OR</option>');
    expect(linked).toContain('<option value="OR:Multnomah">');
    expect(titles(linked)).toEqual(['Oregon rent program', 'Student internet program']);
    expect(linked).not.toContain('unrecognized filter');
    const searched = render('/resources/', 'Yakima County');
    expect(searched).toContain('<option value="WA:Yakima" selected="">Yakima County, WA</option>');
    expect(titles(searched)).toEqual(['Student internet program']);
    const empty = render('/resources/?area=WA:Yakima&need=service:moving_help');
    expect(empty).toContain('No matching resources for Yakima County, WA');
  });
});

describe('show 20, then more', () => {
  const name = (index: number) => `Provider ${String(index).padStart(3, '0')}`;
  beforeEach(() => {
    data.programs = Array.from({ length: 45 }, (_, index) => ({
      ...base, id: `p${index}`, program_name: name(index), service_areas: [{ state: 'OR' as const, county: index < 30 ? 'Lane' : 'Marion' }],
    }));
  });
  it('renders the first 20 cards, the full count and the next step', () => {
    const html = render();
    expect(titles(html)).toEqual(Array.from({ length: 20 }, (_, index) => name(index)));
    expect(html).toMatch(/<h2 id="resource-results-heading" role="status" aria-live="polite"[^>]*>45 resources<\/h2>/);
    expect(html).toContain('Showing 20 of 45');
    expect(html).toContain('>Show 20 more</button>');
  });
  it('shows the cards revealed earlier when the visitor comes back to this list', () => {
    const html = render('/resources/', '', { key: '/resources/', count: 40 });
    expect(titles(html)).toHaveLength(40);
    expect(html).toContain('Showing 40 of 45');
    expect(html).toContain('>Show 5 more</button>');
  });
  it('starts again at 20 for another filter, sort or area', () => {
    for (const path of ['/resources/?area=OR%3ALane', '/resources/?sort=alpha', '/resources/?need=category%3Asupportive_services']) {
      const html = render(path, '', { key: '/resources/', count: 40 });
      expect(titles(html), path).toHaveLength(20);
    }
    expect(render('/resources/?area=OR%3ALane')).toContain('Showing 20 of 30');
  });
  it('prerenders the first 20 and hydrates to the same HTML', () => {
    const prerendered = render();
    data.clientReady = false;
    expect(render('/resources/?sort=alpha', 'provider', { key: '/resources/', count: 40 })).toBe(prerendered);
    expect(titles(prerendered)).toHaveLength(20);
  });
  it('has no paging control when everything fits', () => {
    const html = render('/resources/?area=OR%3AMarion');
    expect(titles(html)).toHaveLength(15);
    expect(html).not.toContain('Showing');
  });
});
