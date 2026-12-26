import catalogData from '../data/catalog.json';
import waitlistsData from '../data/waitlists.json';
import affordablePropertiesData from '../data/affordableProperties.json';
import { housingHelpPageTexts } from '../data/countyPageContent';
import { LOCAL_LANDING_PAGES } from '../data/localLandingPages';
import { serviceAreaSummary, serviceAreasForProgram } from '../data/serviceAreas';
import {
  findResourceBySlug,
  findAffordablePropertyBySlug,
  findWaitlistBySlug,
  affordablePropertyPath,
  resourcePath,
  waitlistPath,
} from './entityRoutes';
import { liveListingMetadata } from './liveListingMetadata';
import type { AffordableProperty, Program, WaitlistEntry } from '../types';
import { waitlistCoverageText } from '../utils/waitlistCoverage';
import { SITE_URL } from './siteUrl';

export { SITE_URL };
export const SOCIAL_IMAGE_URL = `${SITE_URL}/social-card.png`;
export const SOCIAL_IMAGE_ALT =
  'Housing Navigator — find housing help and track waitlists';

const STATIC_PROGRAMS = catalogData as unknown as Program[];
const STATIC_WAITLISTS = waitlistsData as unknown as WaitlistEntry[];
const STATIC_AFFORDABLE_PROPERTIES = affordablePropertiesData as unknown as AffordableProperty[];

export interface PageMetadata {
  title: string;
  description: string;
  index: boolean;
}

export interface ResolvedPageMetadata extends PageMetadata {
  canonicalUrl: string | null;
  path: string;
  openGraphType: 'website';
  socialImageUrl: string;
  socialImageAlt: string;
}

export const INDEXABLE_PAGE_METADATA: Record<string, PageMetadata> = {
  '/': {
    title: 'Housing Help & Waitlists in Oregon & Washington | Housing Navigator',
    description:
      'Search rent assistance, shelter, legal aid, affordable apartment, and housing waitlist information across Oregon and Washington.',
    index: true,
  },
  '/resources': {
    title: 'Find Oregon & Washington housing resources | Housing Navigator',
    description:
      'Search rent assistance, shelter, eviction prevention, legal aid, and affordable housing resources across Oregon and Washington.',
    index: true,
  },
  '/affordable-housing': {
    title: 'Affordable apartments in Oregon & Washington | Housing Navigator',
    description:
      'Find income-restricted apartment properties, bedroom sizes, eligibility, income limits, and application information in Oregon and Washington.',
    index: true,
  },
  '/waitlist': {
    title: 'Track affordable housing waitlists | Housing Navigator',
    description:
      'Check affordable housing and voucher waitlist statuses and follow openings across Oregon and Washington.',
    index: true,
  },
  '/mission': {
    title: 'Why Housing Navigator exists | Housing Navigator',
    description:
      'Learn why Housing Navigator is making local housing resources and waitlist information easier to find and understand.',
    index: true,
  },
  '/help': {
    title: 'Housing search help | Housing Navigator',
    description:
      'Learn how to use the directory, follow waitlists, save resources, and understand common housing terms.',
    index: true,
  },
  '/accessibility': {
    title: 'Accessibility | Housing Navigator',
    description: 'Read Housing Navigator\'s accessibility commitment and supported features.',
    index: true,
  },
  '/contact': {
    title: 'Contact Housing Navigator',
    description:
      'Tell Housing Navigator about a wrong or out-of-date listing, a missing program or waiting list, or a problem using the site.',
    index: true,
  },
  '/for-organizations': {
    title: 'For housing and service organizations | Housing Navigator',
    description:
      'For staff of housing and service organizations: check your listing, tell us about a change, and print a county sheet for the people you serve.',
    index: true,
  },
  '/delete-account': {
    title: 'Delete your account | Housing Navigator',
    description:
      'How to delete your Housing Navigator account in the app, on the website or by email, what is deleted and what is kept.',
    index: true,
  },
  '/privacy': {
    title: 'Privacy policy | Housing Navigator',
    description: 'Learn what Housing Navigator collects and how information is handled.',
    index: true,
  },
  '/terms': {
    title: 'Terms of service | Housing Navigator',
    description: 'Read the plain-language terms for using Housing Navigator.',
    index: true,
  },
  // The Oregon index and one page for each county, made from the county list.
  // The hand-written pages below keep their own title and description.
  ...Object.fromEntries(
    housingHelpPageTexts().map((page) => [
      page.path,
      {
        title: page.title,
        description: page.description,
        index: true,
      },
    ]),
  ),
  ...Object.fromEntries(
    LOCAL_LANDING_PAGES.map((page) => [
      page.path,
      {
        title: page.title,
        description: page.description,
        index: true,
      },
    ]),
  ),
};

const PRIVATE_PAGE_METADATA: Record<string, PageMetadata> = {
  '/login': {
    title: 'Sign in | Housing Navigator',
    description: 'Sign in to manage saved housing resources and waitlist alerts.',
    index: false,
  },
  '/signup': {
    title: 'Create an account | Housing Navigator',
    description: 'Create an account to manage saved housing resources and waitlist alerts.',
    index: false,
  },
  '/forgot-password': {
    title: 'Reset your password | Housing Navigator',
    description: 'Request a Housing Navigator password reset link.',
    index: false,
  },
  '/auth/confirm': {
    title: 'Confirm your email | Housing Navigator',
    description: 'Confirm the email address for your Housing Navigator account.',
    index: false,
  },
  '/reset-password': {
    title: 'Choose a new password | Housing Navigator',
    description: 'Choose a new password for your Housing Navigator account.',
    index: false,
  },
  '/dashboard': {
    title: 'Your dashboard | Housing Navigator',
    description: 'Manage saved housing resources and waitlist alerts.',
    index: false,
  },
  // Kept out of search results while the map is evaluated. To launch it, move
  // this entry to INDEXABLE_PAGE_METADATA and follow docs/MAP_EXPLORER.md.
  '/map': {
    title: 'Explore the affordable housing map | Housing Navigator',
    description:
      'Explore affordable apartment properties across Portland on an interactive 2D and 3D map.',
    index: false,
  },
};

const NOT_FOUND_METADATA: PageMetadata = {
  title: 'Page not found | Housing Navigator',
  description: 'The requested Housing Navigator page could not be found.',
  index: false,
};

function shorten(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

function resolveDetailMetadata(path: string): PageMetadata | null {
  const propertyMatch = path.match(/^\/affordable-housing\/([^/]+)$/);
  if (propertyMatch) {
    const property = findAffordablePropertyBySlug(STATIC_AFFORDABLE_PROPERTIES, propertyMatch[1]);
    if (!property || normalizePagePath(affordablePropertyPath(property)) !== path) return null;
    const summary = property.description || property.eligibility_summary ||
      `Affordable apartment information for ${property.name} in ${property.city}, ${property.state}.`;
    return {
      title: shorten(`${property.name} | Housing Navigator`, 65),
      description: shorten(summary, 155),
      index: true,
    };
  }

  const resourceMatch = path.match(/^\/resources\/([^/]+)$/);
  if (resourceMatch) {
    const program = findResourceBySlug(STATIC_PROGRAMS, resourceMatch[1]);
    if (!program || normalizePagePath(resourcePath(program)) !== path) return null;
    const summary =
      program.description ||
      program.eligibility_summary ||
      program.notes ||
      `Housing assistance information for ${serviceAreaSummary(serviceAreasForProgram(program))}.`;
    return {
      title: shorten(`${program.program_name} | Housing Navigator`, 65),
      description: shorten(summary, 155),
      index: true,
    };
  }

  const waitlistMatch = path.match(/^\/waitlist\/([^/]+)$/);
  if (waitlistMatch) {
    const waitlist = findWaitlistBySlug(STATIC_WAITLISTS, waitlistMatch[1]);
    if (!waitlist || normalizePagePath(waitlistPath(waitlist)) !== path) return null;
    const summary = waitlist.notes ||
      `Check the latest reported housing waitlist status for ${waitlist.agency} in ${waitlistCoverageText(waitlist)}.`;
    return {
      title: shorten(`${waitlist.agency} waitlist | Housing Navigator`, 65),
      description: shorten(summary, 155),
      index: true,
    };
  }

  return null;
}

export function normalizePagePath(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  const normalized = pathname.replace(/\/+$/, '');
  return normalized || '/';
}

export function resolvePageMetadata(pathname: string): ResolvedPageMetadata {
  const path = normalizePagePath(pathname);
  const metadata =
    INDEXABLE_PAGE_METADATA[path] ??
    liveListingMetadata(path, resolveDetailMetadata(path)) ??
    PRIVATE_PAGE_METADATA[path] ??
    NOT_FOUND_METADATA;

  return {
    ...metadata,
    path,
    openGraphType: 'website',
    socialImageUrl: SOCIAL_IMAGE_URL,
    socialImageAlt: SOCIAL_IMAGE_ALT,
    canonicalUrl: metadata.index
      ? `${SITE_URL}${path === '/' ? '/' : `${path}/`}`
      : null,
  };
}

function upsertMeta(
  documentRef: Document,
  attribute: 'name' | 'property',
  key: string,
  content: string,
) {
  let element = documentRef.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
  if (!element) {
    element = documentRef.createElement('meta');
    element.setAttribute(attribute, key);
    documentRef.head.appendChild(element);
  }
  element.setAttribute('content', content);
}

function updateCanonical(documentRef: Document, canonicalUrl: string | null) {
  const canonicalLinks = Array.from(
    documentRef.querySelectorAll<HTMLLinkElement>('link[rel="canonical"]'),
  );

  if (!canonicalUrl) {
    canonicalLinks.forEach((link) => link.remove());
    return;
  }

  const canonical = canonicalLinks.shift() ?? documentRef.createElement('link');
  canonical.setAttribute('rel', 'canonical');
  canonical.setAttribute('href', canonicalUrl);
  if (!canonical.isConnected) documentRef.head.appendChild(canonical);
  canonicalLinks.forEach((link) => link.remove());
}

export function applyPageMetadata(pathname: string, documentRef: Document = document) {
  const metadata = resolvePageMetadata(pathname);
  const pageUrl =
    metadata.canonicalUrl ??
    `${SITE_URL}${metadata.path === '/' ? '/' : metadata.path}`;
  const robots = metadata.index
    ? 'index,follow,max-image-preview:large'
    : 'noindex,nofollow';

  documentRef.title = metadata.title;
  upsertMeta(documentRef, 'name', 'description', metadata.description);
  upsertMeta(documentRef, 'name', 'robots', robots);
  upsertMeta(documentRef, 'property', 'og:title', metadata.title);
  upsertMeta(documentRef, 'property', 'og:description', metadata.description);
  upsertMeta(documentRef, 'property', 'og:url', pageUrl);
  upsertMeta(documentRef, 'property', 'og:type', metadata.openGraphType);
  upsertMeta(documentRef, 'property', 'og:image', metadata.socialImageUrl);
  upsertMeta(documentRef, 'property', 'og:image:secure_url', metadata.socialImageUrl);
  upsertMeta(documentRef, 'property', 'og:image:type', 'image/png');
  upsertMeta(documentRef, 'property', 'og:image:width', '1200');
  upsertMeta(documentRef, 'property', 'og:image:height', '630');
  upsertMeta(documentRef, 'property', 'og:image:alt', metadata.socialImageAlt);
  upsertMeta(documentRef, 'name', 'twitter:card', 'summary_large_image');
  upsertMeta(documentRef, 'name', 'twitter:title', metadata.title);
  upsertMeta(documentRef, 'name', 'twitter:description', metadata.description);
  upsertMeta(documentRef, 'name', 'twitter:image', metadata.socialImageUrl);
  upsertMeta(documentRef, 'name', 'twitter:image:alt', metadata.socialImageAlt);
  updateCanonical(documentRef, metadata.canonicalUrl);
}
