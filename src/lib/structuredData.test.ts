import { describe, expect, it } from 'vitest';
import {
  STATIC_PROGRAMS,
  STATIC_WAITLISTS,
  STATIC_AFFORDABLE_PROPERTIES,
} from '../services/data/staticDataService';
import { COUNTY_PAGES, countyPageFor } from '../data/countyPages';
import { countyHelp } from '../utils/countyHelp';
import { affordablePropertyPath, resourcePath, waitlistPath } from './entityRoutes';
import {
  resolveStructuredData,
  serializeStructuredData,
  type StructuredDataDocument,
  type StructuredDataNode,
} from './structuredData';

function nodeByType(
  document: StructuredDataDocument,
  type: string,
): StructuredDataNode {
  const node = document['@graph'].find((candidate) => candidate['@type'] === type);
  expect(node, `Expected a ${type} node`).toBeDefined();
  return node!;
}

describe('structured data', () => {
  it('publishes stable site identity and organization information', () => {
    const document = resolveStructuredData('/');
    expect(document?.['@context']).toBe('https://schema.org');

    const website = nodeByType(document!, 'WebSite');
    expect(website).toMatchObject({
      name: 'Housing Navigator',
      alternateName: 'HousingNavigator.us',
      url: 'https://housingnavigator.us/',
      publisher: { '@id': 'https://housingnavigator.us/#organization' },
    });

    const organization = nodeByType(document!, 'Organization');
    expect(organization.logo).toMatchObject({
      url: 'https://housingnavigator.us/apple-touch-icon.png',
      width: 180,
      height: 180,
    });
  });

  it('describes the resource directory as a complete item list', () => {
    const document = resolveStructuredData('/resources/');
    const page = nodeByType(document!, 'CollectionPage');
    const list = nodeByType(document!, 'ItemList');

    expect(page.mainEntity).toEqual({
      '@id': 'https://housingnavigator.us/resources/#item-list',
    });
    expect(list.numberOfItems).toBe(STATIC_PROGRAMS.length);
    expect(list.itemListElement).toHaveLength(STATIC_PROGRAMS.length);
    expect((list.itemListElement as StructuredDataNode[])[0]).toMatchObject({
      position: 1,
      name: STATIC_PROGRAMS[0].program_name,
      url: `https://housingnavigator.us${resourcePath(STATIC_PROGRAMS[0])}`,
    });
  });

  it('links a resource page to its third-party service and review source', () => {
    const program = STATIC_PROGRAMS[0];
    const document = resolveStructuredData(resourcePath(program));
    const page = nodeByType(document!, 'ItemPage');
    const service = nodeByType(document!, 'Service');
    const breadcrumb = nodeByType(document!, 'BreadcrumbList');

    expect(page).toMatchObject({
      dateModified: program.last_verified,
      citation: program.source_url || program.website,
      reviewedBy: { '@id': 'https://housingnavigator.us/#organization' },
      mainEntity: {
        '@id': `https://housingnavigator.us${resourcePath(program)}#service`,
      },
    });
    expect(service).toMatchObject({
      name: program.program_name,
      url: program.website,
      areaServed: {
        name: `${program.county} County, ${program.state === 'WA' ? 'Washington' : 'Oregon'}`,
      },
    });
    expect(breadcrumb.itemListElement).toHaveLength(3);
    expect((breadcrumb.itemListElement as StructuredDataNode[])[1]).toMatchObject({
      name: 'Housing resources',
      item: 'https://housingnavigator.us/resources/',
    });
  });

  it('describes a local landing page as a filtered resource collection', () => {
    const path = '/housing-help/multnomah-county/rent-assistance/';
    const document = resolveStructuredData(path);
    const page = nodeByType(document!, 'CollectionPage');
    const list = nodeByType(document!, 'ItemList');
    const breadcrumb = nodeByType(document!, 'BreadcrumbList');
    const expectedPrograms = STATIC_PROGRAMS.filter(
      (program) =>
        program.county === 'Multnomah' &&
        program.directory_category === 'rent_assistance',
    );

    expect(page.mainEntity).toEqual({
      '@id': 'https://housingnavigator.us/housing-help/multnomah-county/rent-assistance/#item-list',
    });
    expect(list.numberOfItems).toBe(expectedPrograms.length);
    expect(list.itemListElement).toHaveLength(expectedPrograms.length);
    expect(breadcrumb.itemListElement).toHaveLength(4);
    expect((breadcrumb.itemListElement as StructuredDataNode[])[2]).toMatchObject({
      name: 'Multnomah County',
      item: 'https://housingnavigator.us/housing-help/multnomah-county/',
    });
  });

  it('describes a county page as a collection of what the page shows', () => {
    const page = countyPageFor('OR', 'Multnomah')!;
    const document = resolveStructuredData(`${page.path}/`);
    const help = countyHelp(page, STATIC_PROGRAMS, STATIC_WAITLISTS, STATIC_AFFORDABLE_PROPERTIES);
    const list = nodeByType(document!, 'ItemList');
    const breadcrumb = nodeByType(document!, 'BreadcrumbList');
    const names = (list.itemListElement as StructuredDataNode[]).map((item) => item.name);

    expect(nodeByType(document!, 'CollectionPage').mainEntity).toEqual({
      '@id': 'https://housingnavigator.us/housing-help/multnomah-county/#item-list',
    });
    expect(names.slice(0, help.firstCalls.length)).toEqual(help.firstCalls.map((program) => program.program_name));
    for (const waitlist of help.waitlists) expect(names).toContain(waitlist.agency);
    for (const property of help.properties) expect(names).toContain(property.name);
    expect(new Set((list.itemListElement as StructuredDataNode[]).map((item) => item.url)).size).toBe(names.length);
    expect(names.length).toBeGreaterThan(0);
    // Far fewer than every listing that serves the county: the page is short.
    expect(names.length).toBeLessThanOrEqual(40);
    expect((breadcrumb.itemListElement as StructuredDataNode[]).map((item) => item.item)).toEqual([
      'https://housingnavigator.us/',
      'https://housingnavigator.us/housing-help/oregon/',
      'https://housingnavigator.us/housing-help/multnomah-county/',
    ]);
  });

  it('gives every county page and the Oregon index structured data, so each can be prerendered', () => {
    for (const page of COUNTY_PAGES) {
      const document = resolveStructuredData(`${page.path}/`);
      expect(document, page.path).not.toBeNull();
      nodeByType(document!, 'CollectionPage');
      nodeByType(document!, 'BreadcrumbList');
      nodeByType(document!, 'ItemList');
    }
    const index = resolveStructuredData('/housing-help/oregon/');
    const list = nodeByType(index!, 'ItemList');
    expect(list.numberOfItems).toBe(36);
    expect((list.itemListElement as StructuredDataNode[])[0]).toMatchObject({
      name: 'Housing help in Baker County',
      url: 'https://housingnavigator.us/housing-help/baker-county/',
    });
    expect(resolveStructuredData('/housing-help/not-a-county/')).toBeNull();
    expect(resolveStructuredData('/housing-help/baker-county/rent-assistance/')).toBeNull();
  });

  it('describes a waitlist page with its source review date and hierarchy', () => {
    const waitlist = STATIC_WAITLISTS[0];
    const document = resolveStructuredData(waitlistPath(waitlist));
    const page = nodeByType(document!, 'ItemPage');
    const service = nodeByType(document!, 'Service');

    expect(page).toMatchObject({
      dateModified: waitlist.last_checked,
      citation: waitlist.website,
      reviewedBy: { '@id': 'https://housingnavigator.us/#organization' },
    });
    expect(service).toMatchObject({
      name: waitlist.program_name || waitlist.agency,
      serviceType: 'Affordable housing waitlist',
      url: waitlist.website,
    });
  });

  it('describes the affordable housing directory and physical properties', () => {
    const collection = resolveStructuredData('/affordable-housing/');
    const list = nodeByType(collection!, 'ItemList');
    expect(list.numberOfItems).toBe(STATIC_AFFORDABLE_PROPERTIES.length);

    const property = STATIC_AFFORDABLE_PROPERTIES[0];
    const document = resolveStructuredData(affordablePropertyPath(property));
    const page = nodeByType(document!, 'ItemPage');
    const apartment = nodeByType(document!, 'ApartmentComplex');
    expect(page).toMatchObject({
      dateModified: property.last_verified,
      citation: property.source_url || property.website,
    });
    expect(apartment).toMatchObject({
      name: property.name,
      numberOfAccommodationUnits: property.total_units,
      address: { addressLocality: property.city, addressRegion: property.state },
    });
  });

  it('does not publish schema for private or unknown routes', () => {
    expect(resolveStructuredData('/login')).toBeNull();
    expect(resolveStructuredData('/not-a-real-page')).toBeNull();
    expect(resolveStructuredData('/resources/not-a-real-resource/')).toBeNull();
  });

  it('serializes data without allowing a closing script tag', () => {
    const document: StructuredDataDocument = {
      '@context': 'https://schema.org',
      '@graph': [{ '@type': 'Thing', name: '</script><script>alert(1)</script>' }],
    };
    const serialized = serializeStructuredData(document);

    expect(serialized).not.toContain('<');
    expect(JSON.parse(serialized)['@graph'][0].name).toBe(
      '</script><script>alert(1)</script>',
    );
  });
});
