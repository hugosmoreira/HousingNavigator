import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import ForOrganizations from './ForOrganizations';
import { analyticsPageForPath } from '../lib/analytics';
import { CONTACT_EMAIL } from '../lib/contact';
import { INDEXABLE_PAGE_METADATA, resolvePageMetadata } from '../lib/pageMetadata';

const html = renderToStaticMarkup(<MemoryRouter><ForOrganizations /></MemoryRouter>);
const text = html.replace(/<[^>]*>/g, ' ').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
const links = [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map(([, href]) => href.replace(/&amp;/g, '&'));

describe('page for organizations', () => {
  it('has one heading that names the page', () => {
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>For housing and service organizations<\/h1>/);
  });

  it('says what the site is and what it is not', () => {
    expect(text).toContain('free public directory');
    expect(text).toContain('it costs nothing to be listed');
    expect(text).toContain('We are not a housing provider and we are not a government agency.');
    expect(text).toContain('We do not take applications.');
  });

  it('tells staff how to check and correct a listing', () => {
    expect(text).toContain('Something wrong or out of date? Tell us.');
    expect(links).toEqual(expect.arrayContaining(['/resources/', '/waitlist/', '/affordable-housing/', '/housing-help/oregon/', '/contact/', '/privacy/']));
    expect(links.some((href) => href.startsWith(`mailto:${CONTACT_EMAIL}?subject=`))).toBe(true);
  });

  it('is honest about dates: checked against a source, never "verified"', () => {
    expect(text).toContain('shows the date we last checked the listing against it');
    expect(text).toContain('A date shows when we last checked, not that a program has funds or openings today.');
    expect(text).not.toMatch(/verif/i);
    expect(text).not.toMatch(/guarantee|always up to date|real[- ]time/i);
  });

  it('promises only what the contact page promises', () => {
    expect(text).toContain('We try to fix reported errors within a few days.');
    expect(readFileSync(new URL('./Contact.tsx', import.meta.url), 'utf8').replace(/\s+/g, ' '))
      .toContain('We try to fix reported errors within a few days.');
  });

  it('asks for no money and names no single organization', () => {
    expect(text).not.toMatch(/\$|price|pricing|sponsor|donat|subscription/i);
    expect(text).not.toMatch(/housing authority of|county government|city of/i);
  });

  it('explains the printed sheet with the words on the county page', () => {
    expect(text).toContain('choose "Print a one-page sheet"');
    expect(readFileSync(new URL('./CountyHelp.tsx', import.meta.url), 'utf8')).toContain('Print a one-page sheet');
  });

  it('is a public page: it has a title, is in the sitemap and is counted by name only', () => {
    const metadata = resolvePageMetadata('/for-organizations/');
    expect(metadata.title).toBe('For housing and service organizations | Housing Navigator');
    expect(metadata.index).toBe(true);
    expect(Object.keys(INDEXABLE_PAGE_METADATA)).toContain('/for-organizations');
    expect(analyticsPageForPath('/for-organizations/')).toBe('for_organizations');
  });
});
