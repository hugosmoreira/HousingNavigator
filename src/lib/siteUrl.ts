/**
 * The site's canonical public origin, with no trailing slash.
 *
 * This lives in its own module, with no imports, so a page can build a
 * canonical link without loading the catalog-backed metadata resolvers in
 * pageMetadata.ts. The value is a constant, never read from `window`, so the
 * prerendered HTML and the hydrated page always agree.
 */
export const SITE_URL = 'https://housingnavigator.us';
