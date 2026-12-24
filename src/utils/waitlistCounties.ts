import type { WaitlistEntry } from '../types';

type CountySource = Pick<WaitlistEntry, 'county' | 'served_counties'>;

const key = (county: string) => county.trim().replace(/\s+county$/i, '').toLowerCase();

/** Every county a waitlist serves: its main county first, then the others, with no repeats. */
export function waitlistCounties(waitlist: CountySource): string[] {
  const seen = new Set<string>();
  const counties: string[] = [];
  for (const county of [waitlist.county, ...(waitlist.served_counties ?? [])]) {
    const name = county?.trim();
    if (!name || seen.has(key(name))) continue;
    seen.add(key(name));
    counties.push(name);
  }
  return counties;
}

/** True when the waitlist serves the county. "Baker" and "Baker County" mean the same. */
export function waitlistServesCounty(waitlist: CountySource, county: string): boolean {
  const wanted = key(county);
  return wanted !== '' && waitlistCounties(waitlist).some((name) => key(name) === wanted);
}
