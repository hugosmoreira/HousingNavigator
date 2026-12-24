import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../auth/PublicAuthContext', () => ({
  usePublicAuth: () => ({ isAuthed: false, configured: true, signOut: vi.fn() }),
}));

import Accessibility from './Accessibility';
import Contact from './Contact';
import Help from './Help';
import Mission from './Mission';
import Privacy from './Privacy';
import Layout from '../components/Layout';
import { analyticsPageForPath } from '../lib/analytics';
import { CONTACT_EMAIL } from '../lib/contact';
import { INDEXABLE_PAGE_METADATA, resolvePageMetadata } from '../lib/pageMetadata';
import { resolveStructuredData } from '../lib/structuredData';

function render(element: React.ReactNode): string {
  return renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);
}
function plainText(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
}
/** [href, visible text] for every link. */
function links(html: string): Array<[string, string]> {
  return [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(([, href, inner]) => [
    href.replace(/&amp;/g, '&'),
    plainText(inner),
  ]);
}

describe('contact page', () => {
  const html = render(<Contact />);
  const text = plainText(html);

  it('has one heading that names the page', () => {
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>Contact Housing Navigator<\/h1>/);
  });

  it('says what to write about', () => {
    for (const reason of [
      'A listing is wrong or out of date.',
      'We are missing a program or a waiting list.',
      'You work at an organization and want to check your listing.',
      'You had a problem using the site',
    ]) expect(text).toContain(reason);
  });

  it('is clear that we are not a housing provider and points to the provider and 211', () => {
    expect(text).toContain('We are not a housing provider. We cannot take applications. We cannot check your place on a waiting list.');
    expect(text).toContain('To apply, contact the provider shown on the listing.');
    expect(text).toContain('For urgent help, call 211 .');
    expect(links(html)).toContainEqual(['tel:211', '211']);
  });

  it('shows the address as a mailto link and offers an Email us button', () => {
    expect(links(html)).toContainEqual([`mailto:${CONTACT_EMAIL}`, CONTACT_EMAIL]);
    const button = links(html).find(([, label]) => label === 'Email us');
    expect(button?.[0].startsWith(`mailto:${CONTACT_EMAIL}?subject=`)).toBe(true);
  });

  it('sets expectations and warns against sending private documents', () => {
    expect(text).toContain('We read every message. We try to fix reported errors within a few days.');
    expect(text).toContain('Please do not send Social Security numbers or other private documents.');
  });

  it('gives every link a 44px touch target and a visible keyboard focus style', () => {
    const tags = html.match(/<a [^>]*>/g) ?? [];
    expect(tags).toHaveLength(3);
    for (const tag of tags) {
      expect(tag).toMatch(/min-h-1[12]/);
      expect(tag).toContain('focus-visible:outline-2');
    }
  });
});

describe('contact page wiring', () => {
  it('is an indexable page with its own title, canonical address and breadcrumb', () => {
    expect(INDEXABLE_PAGE_METADATA['/contact']).toBeDefined();
    expect(resolvePageMetadata('/contact/')).toMatchObject({
      title: 'Contact Housing Navigator',
      index: true,
      canonicalUrl: 'https://housingnavigator.us/contact/',
    });
    const breadcrumb = resolveStructuredData('/contact/')?.['@graph'].find((node) => node['@type'] === 'BreadcrumbList');
    expect(JSON.stringify(breadcrumb)).toContain('"name":"Contact"');
  });

  it('is in the committed sitemap and counted as a public page view', () => {
    const sitemap = readFileSync(new URL('../../public/sitemap.xml', import.meta.url), 'utf8');
    expect(sitemap).toContain('<loc>https://housingnavigator.us/contact/</loc>');
    expect(analyticsPageForPath('/contact/')).toBe('contact');
  });

  it('is linked from the footer next to the other site pages', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/resources/']}>
        <Routes>
          <Route path="/" element={<Layout />}>
            <Route path="*" element={<p>page</p>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    const footer = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));
    expect(links(footer)).toContainEqual(['/contact/', 'Contact']);
    expect(links(footer)).toContainEqual(['/privacy/', 'Privacy Policy']);
  });
});

describe('pages that tell people how to reach us', () => {
  it.each([
    ['Privacy', <Privacy />, 'Contact'],
    ['Accessibility', <Accessibility />, 'Contact us'],
    ['Help', <Help />, 'Contact page'],
  ] as const)('%s links to the contact page, not to a page with no contact details', (_name, page, label) => {
    const html = render(page);
    expect(links(html)).toContainEqual(['/contact/', label]);
    expect(html).not.toContain('href="/mission"');
    expect(plainText(html)).not.toMatch(/contact details on the About|Contact the maintainers|on our roadmap/i);
  });

  it('Help explains the listing correction link', () => {
    expect(plainText(render(<Help />))).toContain('Something wrong or out of date? Tell us.');
  });

  it('Accessibility lists the skip link as in place, not as future work', () => {
    const html = render(<Accessibility />);
    const [inPlace, planned] = html.split('What we are working on next');
    expect(plainText(inPlace)).toContain('A "Skip to content" link is the first keyboard stop on every page.');
    expect(planned).not.toMatch(/skip/i);
  });
});

describe('about page', () => {
  const text = plainText(render(<Mission />));

  it('describes the service area as Oregon and Washington', () => {
    expect(text).toContain('Finding housing help in Oregon and Washington');
    expect(text).toContain('Serving Oregon and Washington');
    expect(text).not.toMatch(/PDX|Portland and Vancouver/);
  });

  it('uses plain words instead of jargon', () => {
    expect(text).not.toMatch(/ecosystem|sanctuary/i);
  });
});
