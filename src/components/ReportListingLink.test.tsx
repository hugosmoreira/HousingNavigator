import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import ReportListingLink from './ReportListingLink';
import ResourceDetailView from './ResourceDetailView';
import WaitlistDetail from '../pages/WaitlistDetail';
import AffordablePropertyDetail from '../pages/AffordablePropertyDetail';
import { CONTACT_EMAIL } from '../lib/contact';
import { affordablePropertyPath, affordablePropertySlug, waitlistPath, waitlistSlug } from '../lib/entityRoutes';
import type { AffordableProperty, Program, WaitlistEntry } from '../types';

const program: Program = {
  id: 'resource-database-uuid', route_id: 'tenant-clinic', program_name: 'Tenant rights clinic',
  county: 'Multnomah', state: 'OR', category: 'legal_aid', who_it_helps: [], application_method: 'phone',
  referral_required: false, phone: '', website: 'https://example.org/clinic', status: 'unknown',
  status_confidence: 'low', priority_score: 1, notes: '', last_verified: '2026-09-12',
};
const waitlist: WaitlistEntry = {
  id: 'waitlist-database-uuid', route_id: 'cedar-homes', agency: 'Cedar Housing & Homes',
  county: 'King', status: 'open', last_checked: '2026-09-11', website: 'https://example.org/cedar',
};
const property: AffordableProperty = {
  id: 'property-database-uuid', route_id: 'pine-court', name: 'Pine Court Apartments',
  property_type: 'affordable_apartments', city: 'Salem', county: 'Marion', state: 'OR',
  ami_levels: [], bedroom_types: [], audiences: [], last_verified: '2026-09-10', priority_score: 1,
};

const route = vi.hoisted(() => ({ slug: '' }));
vi.mock('react-router-dom', async (original) => ({
  ...(await original<typeof import('react-router-dom')>()),
  useParams: () => ({ slug: route.slug }),
}));
vi.mock('../hooks/useWaitlists', () => ({ useWaitlists: () => ({ waitlists: [waitlist], loading: false, error: null }) }));
vi.mock('../hooks/useAffordableProperties', () => ({ useAffordableProperties: () => ({ properties: [property], loading: false, error: null }) }));

function render(element: React.ReactNode): string {
  return renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);
}

/** The correction link's decoded subject and body, read back from the page. */
function correction(html: string): { subject: string | null; body: string | null } {
  const hrefs = [...html.matchAll(/href="(mailto:[^"]+)"/g)].map((match) => match[1].replace(/&amp;/g, '&'));
  expect(hrefs).toHaveLength(1);
  expect(hrefs[0].startsWith(`mailto:${CONTACT_EMAIL}?`)).toBe(true);
  const fields = new URLSearchParams(hrefs[0].slice(hrefs[0].indexOf('?') + 1));
  return { subject: fields.get('subject'), body: fields.get('body') };
}

describe('ReportListingLink', () => {
  it('prefills the listing name and canonical page address in a mailto link', () => {
    const html = render(<ReportListingLink name="Tenant rights clinic" path="/resources/tenant-rights-clinic--tenant-clinic/" />);
    expect(html).toContain('Something wrong or out of date? Tell us.');
    expect(correction(html)).toEqual({
      subject: 'Correction: Tenant rights clinic',
      body: 'Listing: https://housingnavigator.us/resources/tenant-rights-clinic--tenant-clinic/\r\n\r\nWhat is wrong:\r\n',
    });
  });

  it('offers the contact page for people without a mail app', () => {
    const html = render(<ReportListingLink name="Any listing" path="/waitlist/any--1/" />);
    expect(html).toMatch(/<a [^>]*href="\/contact\/"[^>]*>Other ways to reach us<\/a>/);
  });

  it('gives both links a 44px touch target and a visible keyboard focus style', () => {
    const html = render(<ReportListingLink name="Any listing" path="/waitlist/any--1/" />);
    const links = html.match(/<a [^>]*>/g) ?? [];
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toContain('min-h-11');
      expect(link).toContain('focus-visible:outline-2');
    }
  });
});

describe('correction link on each detail page', () => {
  it('appears on a resource page with that resource name and address', () => {
    expect(correction(render(<ResourceDetailView program={program} />))).toEqual({
      subject: 'Correction: Tenant rights clinic',
      body: 'Listing: https://housingnavigator.us/resources/tenant-rights-clinic--tenant-clinic/\r\n\r\nWhat is wrong:\r\n',
    });
  });

  it('appears on a waitlist page with that waitlist name and address', () => {
    route.slug = waitlistSlug(waitlist);
    expect(correction(render(<WaitlistDetail />))).toEqual({
      subject: 'Correction: Cedar Housing & Homes',
      body: `Listing: https://housingnavigator.us${waitlistPath(waitlist)}\r\n\r\nWhat is wrong:\r\n`,
    });
  });

  it('appears on a property page with that property name and address', () => {
    route.slug = affordablePropertySlug(property);
    expect(correction(render(<AffordablePropertyDetail />))).toEqual({
      subject: 'Correction: Pine Court Apartments',
      body: `Listing: https://housingnavigator.us${affordablePropertyPath(property)}\r\n\r\nWhat is wrong:\r\n`,
    });
  });
});
