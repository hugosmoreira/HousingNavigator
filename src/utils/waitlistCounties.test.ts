import { describe, expect, it } from 'vitest';
import { waitlistCounties, waitlistServesCounty } from './waitlistCounties';

describe('waitlist counties', () => {
  it('lists the main county first and drops repeats', () => {
    expect(waitlistCounties({ county: 'Union', served_counties: ['Baker', 'union', 'Grant', ' Wallowa '] }))
      .toEqual(['Union', 'Baker', 'Grant', 'Wallowa']);
  });

  it('works for a waitlist with one county', () => {
    expect(waitlistCounties({ county: 'Lane' })).toEqual(['Lane']);
    expect(waitlistServesCounty({ county: 'Lane' }, 'Lane County')).toBe(true);
    expect(waitlistServesCounty({ county: 'Lane' }, 'Linn')).toBe(false);
  });

  it('matches every served county, with or without the word County', () => {
    const list = { county: 'Union', served_counties: ['Baker', 'Grant'] };
    expect(waitlistServesCounty(list, 'baker')).toBe(true);
    expect(waitlistServesCounty(list, 'Grant County')).toBe(true);
    expect(waitlistServesCounty(list, '')).toBe(false);
  });
});
