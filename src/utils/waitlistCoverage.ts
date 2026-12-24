import type { WaitlistEntry } from '../types';
import { waitlistCounties } from './waitlistCounties';

type CountySource = Pick<WaitlistEntry, 'county' | 'served_counties'>;

const byName = (a: string, b: string) => a.localeCompare(b);

/** "Union County", "Linn and Benton counties", "Baker, Grant, Union and Wallowa counties". */
export function countyListText(counties: readonly string[]): string {
  if (counties.length === 0) return '';
  if (counties.length === 1) return `${counties[0]} County`;
  return `${counties.slice(0, -1).join(', ')} and ${counties[counties.length - 1]} counties`;
}

/** Every county the waitlist serves, in plain words and in A to Z order. */
export function waitlistCoverageText(waitlist: CountySource): string {
  return countyListText([...waitlistCounties(waitlist)].sort(byName));
}

/** Short label for a card: the main county, and how many other counties. */
export function waitlistCountyLabels(waitlist: CountySource): { main: string; more: string | null } {
  const [main = '', ...others] = waitlistCounties(waitlist);
  return {
    main: main ? `${main} County` : '',
    more: others.length === 0
      ? null
      : `+${others.length} ${others.length === 1 ? 'county' : 'counties'}`,
  };
}

/** Every county that at least one waitlist serves, A to Z, for the county menu. */
export function waitlistCountyOptions(waitlists: readonly CountySource[]): string[] {
  const names = new Map<string, string>();
  for (const waitlist of waitlists) {
    for (const county of waitlistCounties(waitlist)) {
      const key = county.toLowerCase();
      if (!names.has(key)) names.set(key, county);
    }
  }
  return [...names.values()].sort(byName);
}
