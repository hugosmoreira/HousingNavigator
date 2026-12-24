import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Waitlist from './Waitlist';
import type { WaitlistEntry } from '../types';

const data = vi.hoisted(() => ({ waitlists: [] as WaitlistEntry[], clientReady: true }));
vi.mock('../hooks/useWaitlists', () => ({ useWaitlists: () => ({ waitlists: data.waitlists, loading: false, error: null }) }));
vi.mock('../hooks/useClientReady', () => ({ useClientReady: () => data.clientReady }));
vi.mock('../auth/UserDataContext', () => ({ useUserData: () => ({ isWaitlistFollowed: () => false, toggleWaitlistAlert: async () => {} }) }));

function render(state?: unknown) {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[{ pathname: '/waitlist/', state }]}><Waitlist /></MemoryRouter>);
}
function titles(html: string) {
  return [...html.matchAll(/<h2[^>]*><a[^>]*>(.*?)<\/a><\/h2>/g)].map(match => match[1]);
}
const agency = (index: number) => `Housing authority ${String(index).padStart(2, '0')}`;

beforeEach(() => {
  data.clientReady = true;
  data.waitlists = Array.from({ length: 67 }, (_, index): WaitlistEntry => ({
    id: `wl-${index}`, agency: agency(index), county: index % 2 ? 'Lane' : 'Marion',
    status: 'open', last_checked: '2026-12-01', website: 'https://example.org/waitlist',
  }));
});

describe('waitlists that serve several counties', () => {
  const options = (html: string) => {
    const menu = html.match(/<span class="sr-only">Filter by county<\/span><select[^>]*>(.*?)<\/select>/)?.[1] ?? '';
    return [...menu.matchAll(/<option[^>]*>(.*?)<\/option>/g)].map(match => match[1]);
  };
  beforeEach(() => {
    data.waitlists = [
      { id: 'regional', agency: 'Regional authority', county: 'Union', served_counties: ['Baker', 'Grant', 'Wallowa'],
        status: 'open', last_checked: '2026-12-01', website: 'https://example.org/regional' },
      { id: 'two', agency: 'Two county authority', county: 'Linn', served_counties: ['Benton'],
        status: 'open', last_checked: '2026-12-01', website: 'https://example.org/two' },
      { id: 'one', agency: 'One county authority', county: 'Lane',
        status: 'open', last_checked: '2026-12-01', website: 'https://example.org/one' },
    ];
  });
  it('offers every served county in the county menu', () => {
    expect(options(render())).toEqual([
      'All counties', 'Baker County', 'Benton County', 'Grant County', 'Lane County',
      'Linn County', 'Union County', 'Wallowa County',
    ]);
  });
  it('shows the main county and a short count on the card, with the full list for screen readers', () => {
    const html = render();
    expect(html).toContain('Union County <span aria-hidden="true">+3 counties</span>');
    expect(html).toContain('<span class="sr-only">. Serves Baker, Grant, Union and Wallowa counties</span>');
    expect(html).toContain('Linn County <span aria-hidden="true">+1 county</span>');
    expect(html).toMatch(/>Lane County<\/span>/);
  });
});

describe('waitlist tracker paging', () => {
  it('shows the first 20 of 67 waitlists and offers 20 more', () => {
    const html = render();
    expect(titles(html)).toEqual(Array.from({ length: 20 }, (_, index) => agency(index)));
    expect(html).toContain('Showing 20 of 67');
    expect(html).toContain('>Show 20 more</button>');
    expect(html).toContain('67 waitlists are listed as open');
  });
  it('returns to the same cards with the browser Back button', () => {
    const html = render({ shown: { key: 'all|all|all', count: 60 } });
    expect(titles(html)).toHaveLength(60);
    expect(html).toContain('>Show 7 more</button>');
  });
  it('starts again at 20 when the saved count belongs to other filters', () => {
    expect(titles(render({ shown: { key: 'open|Lane|all', count: 60 } }))).toHaveLength(20);
  });
  it('prerenders the first 20 and hydrates to the same HTML', () => {
    const prerendered = render();
    data.clientReady = false;
    expect(render({ shown: { key: 'all|all|all', count: 60 } })).toBe(prerendered);
  });
  it('has no paging control for a short list', () => {
    data.waitlists = data.waitlists.slice(0, 12);
    const html = render();
    expect(titles(html)).toHaveLength(12);
    expect(html).not.toContain('Showing');
    expect(html).not.toContain('more</button>');
  });
});
