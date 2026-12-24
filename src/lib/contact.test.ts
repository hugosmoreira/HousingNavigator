import { describe, expect, it } from 'vitest';
import {
  CONTACT_EMAIL,
  CONTACT_PATH,
  canonicalListingUrl,
  contactMailto,
  listingCorrectionMailto,
} from './contact';
import { SITE_URL as METADATA_SITE_URL } from './pageMetadata';
import { SITE_URL } from './siteUrl';

function fields(mailto: string): URLSearchParams {
  return new URLSearchParams(mailto.slice(mailto.indexOf('?') + 1));
}

describe('contact address', () => {
  it('uses the one public address and the prerendered contact route', () => {
    expect(CONTACT_EMAIL).toBe('housingnavigatorus@gmail.com');
    expect(CONTACT_PATH).toBe('/contact/');
  });

  it('keeps one canonical origin for metadata and listing links', () => {
    expect(METADATA_SITE_URL).toBe(SITE_URL);
    expect(SITE_URL).toBe('https://housingnavigator.us');
  });
});

describe('contactMailto', () => {
  it('returns a bare address when there is nothing to prefill', () => {
    expect(contactMailto()).toBe(`mailto:${CONTACT_EMAIL}`);
    expect(contactMailto({ subject: '   ', body: '' })).toBe(`mailto:${CONTACT_EMAIL}`);
  });

  it('percent-encodes the subject and body and never uses "+" for a space', () => {
    const mailto = contactMailto({ subject: 'Rent help & more?', body: 'Line one\nLine two' });
    expect(mailto).toBe(
      `mailto:${CONTACT_EMAIL}?subject=Rent%20help%20%26%20more%3F&body=Line%20one%0D%0ALine%20two`,
    );
    expect(mailto).not.toContain('+');
  });

  it('normalizes every line-break style to CRLF', () => {
    expect(contactMailto({ body: 'a\r\nb\rc\nd' })).toBe(`mailto:${CONTACT_EMAIL}?body=a%0D%0Ab%0D%0Ac%0D%0Ad`);
  });
});

describe('listingCorrectionMailto', () => {
  it('names the listing and gives its canonical page address', () => {
    const mailto = listingCorrectionMailto('Tenant rights clinic', '/resources/tenant-rights-clinic--abc/');
    expect(mailto.startsWith(`mailto:${CONTACT_EMAIL}?subject=`)).toBe(true);
    const parsed = fields(mailto);
    expect(parsed.get('subject')).toBe('Correction: Tenant rights clinic');
    expect(parsed.get('body')).toBe(
      'Listing: https://housingnavigator.us/resources/tenant-rights-clinic--abc/\r\n\r\nWhat is wrong:\r\n',
    );
  });

  it('keeps names with symbols and accents intact', () => {
    const parsed = fields(listingCorrectionMailto('Armonía  Apartments — 1BR & 2BR', '/waitlist/armonia--x/'));
    expect(parsed.get('subject')).toBe('Correction: Armonía Apartments — 1BR & 2BR');
  });

  it('still works for an unnamed listing or a path without a leading slash', () => {
    const parsed = fields(listingCorrectionMailto('  ', 'affordable-housing/home--1/'));
    expect(parsed.get('subject')).toBe('Correction');
    expect(parsed.get('body')).toContain('Listing: https://housingnavigator.us/affordable-housing/home--1/');
    expect(canonicalListingUrl('/waitlist/a--b/')).toBe('https://housingnavigator.us/waitlist/a--b/');
  });
});
