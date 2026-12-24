import { describe, expect, it } from 'vitest';
import {
  daysSince, isOldDate, OLD_AFTER_DAYS, oldDateMessage, propertyCheckedDate, siteDay, type DatedListing,
} from './listingAge';

describe('when a listing date counts as old', () => {
  it('keeps the limits in one place: 90 days, and 30 days for a waitlist', () => {
    expect(OLD_AFTER_DAYS).toEqual({ resource: 90, property: 90, waitlist: 30 });
  });

  it.each([
    ['resource', '2026-09-25', false], // exactly 90 days before 2026-12-24
    ['resource', '2026-09-24', true],
    ['property', '2026-09-25', false],
    ['property', '2026-09-24', true],
    ['waitlist', '2026-11-24', false], // exactly 30 days
    ['waitlist', '2026-11-23', true],
    ['waitlist', '2026-09-25', true], // old for a waitlist, not yet for a resource
  ] as Array<[DatedListing, string, boolean]>)('%s checked %s: old is %s', (kind, date, old) => {
    expect(isOldDate(kind, date, '2026-12-24')).toBe(old);
  });

  it('shows nothing for a missing, unreadable or future date', () => {
    for (const date of [undefined, null, '', '   ', 'soon', '2026-02-31', '2026-13-01', '2027-01-15']) {
      expect(isOldDate('waitlist', date, '2026-12-24')).toBe(false);
    }
    expect(daysSince('2027-01-15', '2026-12-24')).toBe(-22);
    expect(daysSince('2026-12-24', 'not a day')).toBeNull();
  });

  it('counts whole calendar days across daylight saving and leap days', () => {
    expect(daysSince('2026-03-07', '2026-03-09')).toBe(2); // clocks change on March 8
    expect(daysSince('2026-10-31', '2026-11-02')).toBe(2); // clocks change on November 1
    expect(daysSince('2028-02-28', '2028-03-01')).toBe(2); // leap year
    expect(daysSince('2025-12-24', '2026-12-24')).toBe(365);
  });

  it('reads "today" as the west coast day, whatever the time zone of the machine', () => {
    // 05:00 UTC on December 25 is still the evening of December 24 in Oregon.
    expect(siteDay(new Date('2026-12-25T05:00:00Z'))).toBe('2026-12-24');
    expect(siteDay(new Date('2026-12-25T08:00:00Z'))).toBe('2026-12-25');
    // Summer time: midnight is at 07:00 UTC.
    expect(siteDay(new Date('2026-07-01T06:59:59Z'))).toBe('2026-06-30');
    expect(siteDay(new Date('2026-07-01T07:00:00Z'))).toBe('2026-07-01');
    expect(siteDay()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('turns a full timestamp into its west coast day before counting', () => {
    expect(daysSince('2026-12-24T07:00:07.336553+00:00', '2026-12-24')).toBe(1);
    expect(daysSince('2026-12-24T08:00:00Z', '2026-12-24')).toBe(0);
  });

  it('uses the waitlist limit on a property card that shows the waitlist date', () => {
    expect(propertyCheckedDate({ waitlist_last_checked: '2026-11-20', last_verified: '2026-08-27' }))
      .toEqual({ kind: 'waitlist', date: '2026-11-20' });
    expect(propertyCheckedDate({ last_verified: '2026-08-27' })).toEqual({ kind: 'property', date: '2026-08-27' });
    expect(propertyCheckedDate({ waitlist_last_checked: '', last_verified: undefined }))
      .toEqual({ kind: 'property', date: undefined });
  });

  it('says it in plain words and never claims the listing is verified', () => {
    expect(oldDateMessage('resource')).toBe('Checked over 90 days ago. Call to confirm.');
    expect(oldDateMessage('property')).toBe('Checked over 90 days ago. Call to confirm.');
    expect(oldDateMessage('waitlist')).toBe('Checked over 30 days ago. Call to confirm.');
    for (const kind of Object.keys(OLD_AFTER_DAYS) as DatedListing[]) {
      expect(oldDateMessage(kind).toLowerCase()).not.toContain('verif');
    }
  });
});
