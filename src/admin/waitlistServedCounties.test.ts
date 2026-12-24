import { describe, expect, it } from 'vitest';
import {
  cleanServedCounties,
  otherCountyChoices,
  toggleServedCounty,
  unknownServedCounties,
} from './waitlistServedCounties';

describe('other counties in the admin waitlist form', () => {
  it('offers the counties of the state, without the main county', () => {
    const choices = otherCountyChoices('OR', 'Union');
    expect(choices).toHaveLength(35);
    expect(choices).toContain('Baker');
    expect(choices).not.toContain('Union');
    expect(choices).not.toContain('Klickitat');
    expect(otherCountyChoices('WA', 'Clark')).toContain('Klickitat');
  });

  it('saves only counties of the state, never the main county, with no repeats', () => {
    expect(cleanServedCounties(['Wallowa', 'Union', 'Baker', 'Baker', 'Klickitat', ''], 'OR', 'Union'))
      .toEqual(['Baker', 'Wallowa']);
    expect(cleanServedCounties(null, 'OR', 'Union')).toEqual([]);
    expect(cleanServedCounties(undefined, 'WA', 'Clark')).toEqual([]);
  });

  it('names saved values that are not counties of the state', () => {
    expect(unknownServedCounties(['Baker', 'Klickitat', 'Baker County'], 'OR')).toEqual(['Klickitat', 'Baker County']);
    expect(unknownServedCounties(undefined, 'OR')).toEqual([]);
  });

  it('adds and removes one county', () => {
    expect(toggleServedCounty(['Baker'], 'Grant')).toEqual(['Baker', 'Grant']);
    expect(toggleServedCounty(['Baker', 'Grant'], 'Baker')).toEqual(['Grant']);
  });
});
