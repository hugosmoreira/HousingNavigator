import { describe, expect, it } from 'vitest';
import {
  countyListText,
  waitlistCountyLabels,
  waitlistCountyOptions,
  waitlistCoverageText,
} from './waitlistCoverage';

const fourCounties = { county: 'Union', served_counties: ['Baker', 'Grant', 'Wallowa'] };

describe('waitlist coverage in plain words', () => {
  it('writes one, two and many counties', () => {
    expect(countyListText([])).toBe('');
    expect(countyListText(['Lane'])).toBe('Lane County');
    expect(countyListText(['Linn', 'Benton'])).toBe('Linn and Benton counties');
    expect(countyListText(['Baker', 'Grant', 'Union', 'Wallowa'])).toBe('Baker, Grant, Union and Wallowa counties');
  });

  it('lists every served county from A to Z', () => {
    expect(waitlistCoverageText(fourCounties)).toBe('Baker, Grant, Union and Wallowa counties');
    expect(waitlistCoverageText({ county: 'Lane' })).toBe('Lane County');
    expect(waitlistCoverageText({ county: 'Lane', served_counties: [] })).toBe('Lane County');
  });

  it('keeps the card label short: the main county and a count', () => {
    expect(waitlistCountyLabels(fourCounties)).toEqual({ main: 'Union County', more: '+3 counties' });
    expect(waitlistCountyLabels({ county: 'Linn', served_counties: ['Benton'] })).toEqual({ main: 'Linn County', more: '+1 county' });
    expect(waitlistCountyLabels({ county: 'Lane' })).toEqual({ main: 'Lane County', more: null });
    // A repeat of the main county is not another county.
    expect(waitlistCountyLabels({ county: 'Lane', served_counties: ['Lane County'] }).more).toBeNull();
  });

  it('offers every served county once in the county menu', () => {
    expect(waitlistCountyOptions([
      fourCounties,
      { county: 'Lane' },
      { county: 'Baker' },
      { county: 'Deschutes', served_counties: ['Crook', 'Jefferson'] },
    ])).toEqual(['Baker', 'Crook', 'Deschutes', 'Grant', 'Jefferson', 'Lane', 'Union', 'Wallowa']);
    expect(waitlistCountyOptions([])).toEqual([]);
  });
});
