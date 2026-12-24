import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import WaitlistDetail from './WaitlistDetail';
import { waitlistPath } from '../lib/entityRoutes';
import type { WaitlistEntry } from '../types';

const data = vi.hoisted(() => ({ waitlists: [] as WaitlistEntry[] }));
vi.mock('../hooks/useWaitlists', () => ({ useWaitlists: () => ({ waitlists: data.waitlists, settled: true, error: null }) }));
vi.mock('../hooks/useAffordableProperties', () => ({ useAffordableProperties: () => ({ properties: [] }) }));
vi.mock('../hooks/useListingLookup', () => ({ useListingLookup: () => 'found', WAITLIST_LISTINGS: {} }));

const base = { status: 'open', last_checked: '2026-12-01', website: 'https://example.org/waitlist' } as const;
const regional: WaitlistEntry = { ...base, id: 'regional', agency: 'Regional authority', county: 'Union', served_counties: ['Baker', 'Grant', 'Wallowa'] };
const single: WaitlistEntry = { ...base, id: 'single', agency: 'One county authority', county: 'Lane' };

function render(waitlist: WaitlistEntry) {
  data.waitlists = [regional, single];
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[waitlistPath(waitlist)]}>
      <Routes><Route path="/waitlist/:slug/" element={<WaitlistDetail />} /></Routes>
    </MemoryRouter>,
  );
}

describe('waitlist detail page and served counties', () => {
  it('says in plain words which counties the list serves', () => {
    const html = render(regional);
    expect(html).toContain('Serves Baker, Grant, Union and Wallowa counties.</p>');
    expect(html).toContain('Union County<span aria-hidden="true"> +3 counties</span>');
    expect(html.match(/Serves Baker, Grant, Union and Wallowa counties/g)).toHaveLength(2);
  });
  it('shows only the county for a list with one county', () => {
    const html = render(single);
    expect(html).not.toContain('Serves ');
    expect(html).not.toContain('+');
    expect(html.match(/Lane County/g)).toHaveLength(2);
  });
});
