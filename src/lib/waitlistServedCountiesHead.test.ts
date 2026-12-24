import { describe, expect, it, vi } from 'vitest';
import type { WaitlistEntry } from '../types';

// Two example lists stand in for the bundled snapshot.
const waitlists = vi.hoisted((): WaitlistEntry[] => [
  {
    id: 'example-regional__voucher', agency: 'Example Regional Housing Authority',
    county: 'Union', served_counties: ['Baker', 'Grant', 'Wallowa'],
    status: 'open', last_checked: '2026-12-01', website: 'https://example.org/voucher',
  },
  {
    id: 'example-county__voucher', agency: 'Example County Housing Authority',
    county: 'Lane', status: 'closed', last_checked: '2026-12-01', website: 'https://example.org/lane',
  },
]);
vi.mock('../data/waitlists.json', () => ({ default: waitlists }));

import { waitlistPath } from './entityRoutes';
import { resolvePageMetadata } from './pageMetadata';
import { resolveStructuredData, type StructuredDataNode } from './structuredData';

function serviceNode(waitlist: WaitlistEntry): StructuredDataNode {
  const document = resolveStructuredData(waitlistPath(waitlist));
  return document!['@graph'].find((node) => node['@type'] === 'Service')!;
}

describe('page head of a waitlist that serves several counties', () => {
  it('names every served county in the structured data, main county first', () => {
    const service = serviceNode(waitlists[0]);
    expect(service.areaServed).toEqual([
      { '@type': 'AdministrativeArea', name: 'Union County' },
      { '@type': 'AdministrativeArea', name: 'Baker County' },
      { '@type': 'AdministrativeArea', name: 'Grant County' },
      { '@type': 'AdministrativeArea', name: 'Wallowa County' },
    ]);
    expect(service.description).toBe(
      'Affordable housing waitlist information for Baker, Grant, Union and Wallowa counties.',
    );
  });

  it('keeps one area for a waitlist with one county', () => {
    const service = serviceNode(waitlists[1]);
    expect(service.areaServed).toEqual({ '@type': 'AdministrativeArea', name: 'Lane County' });
    expect(service.description).toBe('Affordable housing waitlist information for Lane County.');
  });

  it('names the served counties in the page description', () => {
    expect(resolvePageMetadata(waitlistPath(waitlists[0])).description).toContain(
      'in Baker, Grant, Union and Wallowa counties.',
    );
    expect(resolvePageMetadata(waitlistPath(waitlists[1])).description).toContain('in Lane County.');
  });
});
