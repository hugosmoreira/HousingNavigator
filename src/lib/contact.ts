import { SITE_URL } from './siteUrl';

/** The one public address for corrections, missing listings and site problems. */
export const CONTACT_EMAIL = 'housingnavigatorus@gmail.com';

/** Public contact page, written the way the prerendered route is served. */
export const CONTACT_PATH = '/contact/';

export interface MailtoOptions {
  subject?: string;
  body?: string;
}

/**
 * RFC 6068 wants percent-encoding (a space is %20, never "+") and CRLF line
 * breaks in the body. Mail apps on older phones follow it strictly.
 */
function encodeMailtoValue(value: string): string {
  return encodeURIComponent(value.replace(/\r\n|\r|\n/g, '\r\n'));
}

/** Build a `mailto:` link to the contact address with an optional subject and body. */
export function contactMailto({ subject, body }: MailtoOptions = {}): string {
  const fields = [
    subject?.trim() ? `subject=${encodeMailtoValue(subject.trim())}` : '',
    body ? `body=${encodeMailtoValue(body)}` : '',
  ].filter(Boolean);
  return `mailto:${CONTACT_EMAIL}${fields.length ? `?${fields.join('&')}` : ''}`;
}

/** Absolute canonical URL for a site path such as `/resources/some-listing/`. */
export function canonicalListingUrl(path: string): string {
  return `${SITE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

/**
 * A ready-to-send correction email for one listing. The listing's own page
 * address goes in the body so we can find the record without asking again.
 */
export function listingCorrectionMailto(listingName: string, listingPath: string): string {
  const name = listingName.replace(/\s+/g, ' ').trim();
  return contactMailto({
    subject: name ? `Correction: ${name}` : 'Correction',
    body: `Listing: ${canonicalListingUrl(listingPath)}\n\nWhat is wrong:\n`,
  });
}
