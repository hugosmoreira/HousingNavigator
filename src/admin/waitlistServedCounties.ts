import { COUNTIES_BY_STATE } from '../data/serviceAreas';
import type { SupportedState } from '../types';

/** Counties an admin can tick as "other counties served": the state's counties without the main county. */
export function otherCountyChoices(state: SupportedState, mainCounty: string): string[] {
  return COUNTIES_BY_STATE[state].filter((county) => county !== mainCounty);
}

/**
 * The list to save: only counties of the waitlist's state, never the main
 * county, no repeats, in the state's A to Z order.
 */
export function cleanServedCounties(
  selected: readonly string[] | null | undefined,
  state: SupportedState,
  mainCounty: string,
): string[] {
  const chosen = new Set(selected ?? []);
  return otherCountyChoices(state, mainCounty).filter((county) => chosen.has(county));
}

/** Saved names that are not counties of this state. They are removed on save, so the form shows them first. */
export function unknownServedCounties(
  selected: readonly string[] | null | undefined,
  state: SupportedState,
): string[] {
  return (selected ?? []).filter((county) => !COUNTIES_BY_STATE[state].includes(county));
}

export function toggleServedCounty(selected: readonly string[], county: string): string[] {
  return selected.includes(county)
    ? selected.filter((name) => name !== county)
    : [...selected, county];
}
