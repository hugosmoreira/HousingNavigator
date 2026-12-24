import { describe, expect, it } from 'vitest';
import { listDigest, WAITLIST_DIGEST_IGNORED } from '../../lib/publicPageFreshness';
import type { WaitlistRow } from './dbTypes';
import { waitlistFromRow } from './mappers';

// The row as the public view returns it today, before migration 0034.
const row: WaitlistRow = {
  id: 'example-authority__housing-choice-voucher',
  housing_authority: 'Example Regional Housing Authority',
  program_name: 'Housing Choice Voucher',
  county: 'Union',
  city: 'La Grande',
  state: 'OR',
  status: 'open',
  application_link: 'https://example.org/apply',
  source_url: 'https://example.org/waitlist',
  last_checked: '2026-12-01',
  notes: null,
  public_notes: 'Apply online.',
  internal_notes: null,
  published: true,
};

describe('waitlistFromRow and the other counties a list serves', () => {
  it('reads a row from a database that does not have the column yet', () => {
    const waitlist = waitlistFromRow(row);
    expect(waitlist.county).toBe('Union');
    expect(waitlist.served_counties).toBeUndefined();
    expect(JSON.parse(JSON.stringify(waitlist))).not.toHaveProperty('served_counties');
  });

  it('treats an empty or null list as no other county', () => {
    expect(waitlistFromRow({ ...row, served_counties: [] }).served_counties).toBeUndefined();
    expect(waitlistFromRow({ ...row, served_counties: null }).served_counties).toBeUndefined();
  });

  it('keeps the other counties in their saved order', () => {
    expect(waitlistFromRow({ ...row, served_counties: ['Baker', 'Grant', 'Wallowa'] }).served_counties)
      .toEqual(['Baker', 'Grant', 'Wallowa']);
  });

  it('drops blanks, repeats and the main county', () => {
    const untidy = ['Baker', ' ', 'Union County', 'baker', ' Grant ', null] as unknown as string[];
    expect(waitlistFromRow({ ...row, served_counties: untidy }).served_counties).toEqual(['Baker', 'Grant']);
    expect(waitlistFromRow({ ...row, served_counties: ['Union'] }).served_counties).toBeUndefined();
  });

  it('gives the same public page digest before and after the migration adds an empty column', async () => {
    const before = await listDigest([waitlistFromRow(row)], WAITLIST_DIGEST_IGNORED);
    const after = await listDigest([waitlistFromRow({ ...row, served_counties: [] })], WAITLIST_DIGEST_IGNORED);
    const filled = await listDigest([waitlistFromRow({ ...row, served_counties: ['Baker'] })], WAITLIST_DIGEST_IGNORED);
    expect(after).toBe(before);
    expect(filled).not.toBe(before);
  });
});
