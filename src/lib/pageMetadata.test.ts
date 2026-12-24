import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  INDEXABLE_PAGE_METADATA,
  resolvePageMetadata,
  SOCIAL_IMAGE_ALT,
  SOCIAL_IMAGE_URL,
  SITE_URL,
} from './pageMetadata';

describe('page metadata', () => {
  it('normalizes trailing slashes and returns the route canonical', () => {
    expect(resolvePageMetadata('/resources/')).toMatchObject({
      path: '/resources',
      index: true,
      canonicalUrl: `${SITE_URL}/resources/`,
      title: 'Find Oregon & Washington housing resources | Housing Navigator',
      openGraphType: 'website',
      socialImageUrl: SOCIAL_IMAGE_URL,
      socialImageAlt: SOCIAL_IMAGE_ALT,
    });
  });

  it('keeps the root canonical trailing slash', () => {
    expect(resolvePageMetadata('/').canonicalUrl).toBe(`${SITE_URL}/`);
  });

  it('keeps indexable titles within Bing\'s 70-character recommendation', () => {
    for (const metadata of Object.values(INDEXABLE_PAGE_METADATA)) {
      expect(metadata.title.length).toBeLessThanOrEqual(70);
    }
  });

  it('keeps the non-JavaScript shell title within the same limit', () => {
    const source = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    const title = source.match(/<title>(.*?)<\/title>/)?.[1];
    expect(title).toBeTruthy();
    expect(title?.length).toBeLessThanOrEqual(70);
  });

  it('publishes canonical metadata for supported local housing pages', () => {
    expect(resolvePageMetadata('/housing-help/multnomah-county/rent-assistance/')).toMatchObject({
      title: 'Rent assistance in Multnomah County | Housing Navigator',
      index: true,
      canonicalUrl: `${SITE_URL}/housing-help/multnomah-county/rent-assistance/`,
    });
    expect(resolvePageMetadata('/housing-help/clark-county/rent-assistance')).toMatchObject({
      title: 'Rent assistance in Clark County, WA | Housing Navigator',
      index: true,
      canonicalUrl: `${SITE_URL}/housing-help/clark-county/rent-assistance/`,
    });
  });

  it('publishes its own title, description and canonical for every county page and the Oregon index', () => {
    expect(resolvePageMetadata('/housing-help/baker-county/')).toMatchObject({
      title: 'Housing help in Baker County, Oregon | Housing Navigator',
      index: true,
      canonicalUrl: `${SITE_URL}/housing-help/baker-county/`,
    });
    expect(resolvePageMetadata('/housing-help/oregon')).toMatchObject({
      title: 'Housing help in Oregon by county | Housing Navigator',
      index: true,
      canonicalUrl: `${SITE_URL}/housing-help/oregon/`,
    });
    // The two older county pages keep the title search engines already know.
    expect(resolvePageMetadata('/housing-help/multnomah-county/').title).toBe(
      'Housing help in Multnomah County | Housing Navigator',
    );
    expect(resolvePageMetadata('/housing-help/clark-county/').title).toBe(
      'Housing help in Clark County, WA | Housing Navigator',
    );

    const housingHelp = Object.entries(INDEXABLE_PAGE_METADATA).filter(([path]) =>
      path.startsWith('/housing-help/'),
    );
    // 36 Oregon counties, Clark County, the Oregon index and 7 service pages.
    expect(housingHelp).toHaveLength(45);
    expect(new Set(housingHelp.map(([, metadata]) => metadata.title)).size).toBe(45);
    expect(new Set(housingHelp.map(([, metadata]) => metadata.description)).size).toBe(45);
    for (const [path, metadata] of housingHelp) {
      expect(metadata.description.length, path).toBeLessThanOrEqual(160);
    }
  });

  it('does not make service pages for the new counties, or pages for unknown counties', () => {
    for (const path of [
      '/housing-help/baker-county/rent-assistance/',
      '/housing-help/washington-county/emergency-shelter/',
      '/housing-help/king-county/',
      '/housing-help/not-a-county/',
      '/oregon/',
    ]) {
      expect(resolvePageMetadata(path), path).toMatchObject({
        index: false,
        canonicalUrl: null,
        title: 'Page not found | Housing Navigator',
      });
    }
  });

  it('marks private and unknown routes noindex without a canonical', () => {
    expect(resolvePageMetadata('/dashboard')).toMatchObject({
      index: false,
      canonicalUrl: null,
    });
    expect(resolvePageMetadata('/not-a-real-route')).toMatchObject({
      index: false,
      canonicalUrl: null,
      title: 'Page not found | Housing Navigator',
    });
  });

  it('lists every indexable route in the sitemap', () => {
    const sitemap = readFileSync(new URL('../../public/sitemap.xml', import.meta.url), 'utf8');
    for (const path of Object.keys(INDEXABLE_PAGE_METADATA)) {
      const url = `${SITE_URL}${path === '/' ? '/' : `${path}/`}`;
      expect(sitemap).toContain(`<loc>${url}</loc>`);
    }
  });
});
