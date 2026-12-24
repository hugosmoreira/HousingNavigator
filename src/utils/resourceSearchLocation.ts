import { ANYWHERE_PLACES, EVERYDAY_PLACES, normalizePlace, SEARCH_LOCATIONS } from '../data/searchLocations';
import type { ServiceArea } from '../types';

export interface ResourceSearchLocation {
  /** The words to search for once a recognized place is taken out. */
  text: string;
  mention: string | null;
  choices: ServiceArea[];
  /**
   * resolved: `choices` is the area to search. A city in several counties
   * resolves to all of them. ambiguous: the visitor must pick one of `choices`.
   * suggestion and unrecognized: no area is applied and the search covers
   * every area, so an unknown place is never a dead end.
   */
  status: 'none' | 'resolved' | 'ambiguous' | 'suggestion' | 'unrecognized';
}

const NEED_WORDS = new Set(('rent rental assistance help housing affordable shelter eviction utility utilities ' +
  'moving movers truck furniture internet legal voucher vouchers section 8 senior seniors veteran veterans ' +
  'disability disabled family families children with for need i me my').split(' '));
function isNeedPhrase(text: string): boolean {
  return !!text && text.split(' ').every(word => NEED_WORDS.has(word));
}

// Longest boundary alias first: "Spokane Valley" must not become "Spokane".
const BOUNDARY_PLACES = [...SEARCH_LOCATIONS.keys()].filter(alias => alias.length > 2)
  .sort((a, b) => b.length - a.length);
const LONGEST_PLACE_WORDS = Math.max(...[...SEARCH_LOCATIONS.keys()].map(alias => alias.split(' ').length));

// "Vancouver BC", "Portland Maine", "Salem MA": a place name followed by one of
// these is somewhere else. Codes that are also words or abbreviations (in, me,
// or, ok, hi, oh, pa, la, de, al, mo, co, ne, va, md, mt) are left out on purpose.
const ELSEWHERE = new Set(('bc canada dc alabama alaska arizona az arkansas california ca colorado connecticut ct ' +
  'delaware florida fl georgia ga hawaii idaho id illinois il indiana iowa ia kansas ks kentucky ky louisiana ' +
  'maine maryland massachusetts ma michigan mi minnesota mn mississippi ms missouri montana nebraska nevada nv ' +
  'nh nj nm ny nc nd ohio oklahoma pennsylvania ri sc sd tennessee tn texas tx utah ut vermont vt virginia wv ' +
  'wisconsin wi wyoming wy').split(' '));
const ELSEWHERE_TWO_WORDS = /^(?:new (?:hampshire|jersey|mexico|york)|(?:north|south) (?:carolina|dakota)|west virginia|rhode island)$/;
function isElsewhere(words: string[], index: number): boolean {
  return ELSEWHERE.has(words[index]) || ELSEWHERE_TWO_WORDS.test(`${words[index]} ${words[index + 1]}`);
}

// Suggestions only: never silently correct geography. Includes transpositions.
function oneEditAway(a: string, b: string): boolean {
  if (a.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    return a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  return a.length < b.length ? a.slice(i) === b.slice(i + 1) : a.slice(i + 1) === b.slice(i);
}

function addAreas(choices: ServiceArea[], areas: ServiceArea[]) {
  for (const area of areas) {
    if (!choices.some(item => item.state === area.state && item.county === area.county)) choices.push(area);
  }
}

function suggestions(place: string): ServiceArea[] {
  const choices: ServiceArea[] = [];
  for (const [alias, areas] of SEARCH_LOCATIONS) {
    if (oneEditAway(place, alias)) addAreas(choices, areas);
  }
  return choices;
}

/** One city can lie in several counties of a state. A name shared across
 * states (Redmond, Benton County) or with a whole state (Washington) is a
 * question for the visitor, never a guess. */
function needsChoice(areas: ServiceArea[]): boolean {
  return areas.length > 1 && areas.some(area => area.county === null || area.state !== areas[0].state);
}

function located(text: string, mention: string, areas: ServiceArea[]): ResourceSearchLocation {
  return { text, mention, choices: areas, status: needsChoice(areas) ? 'ambiguous' : 'resolved' };
}

/** City and community names that are places wherever they appear. The longest
 * name at each word wins and is then skipped whole, so "West Linn" is never
 * Linn County and "Tillamook County Community Action" stays a provider search.
 */
function placesAnywhere(query: string): ResourceSearchLocation | null {
  const shown = query.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/);
  const words = shown.map(word => word.toLowerCase());
  const names: string[] = [];
  const rest: string[] = [];
  const areas: ServiceArea[] = [];
  let unclear: ResourceSearchLocation | null = null;
  const restAt: number[] = [];
  for (let start = 0; start < words.length;) {
    let length = Math.min(LONGEST_PLACE_WORDS, words.length - start);
    while (length > 0 && !SEARCH_LOCATIONS.has(words.slice(start, start + length).join(' '))) length--;
    const alias = words.slice(start, start + length).join(' ');
    if (length && ANYWHERE_PLACES.has(alias) && !isElsewhere(words, start + length)) {
      const found = SEARCH_LOCATIONS.get(alias)!;
      const name = shown.slice(start, start + length).join(' ');
      // "in Salem", "Portland or Vancouver": the joining word is not a keyword.
      for (let before = start - 1; restAt.at(-1) === before && /^(?:in|near|around|or|and|to|from)$/.test(words[before]); before--) {
        rest.pop();
        restAt.pop();
      }
      if (needsChoice(found)) unclear ??= located('', name, found);
      names.push(name);
      addAreas(areas, found);
    } else {
      for (let at = start; at < start + (length || 1); at++) {
        rest.push(shown[at]);
        restAt.push(at);
      }
    }
    start += length || 1;
  }
  if (!names.length) return null;
  const text = rest.join(' ');
  return unclear ? { ...unclear, text } : { text, mention: names.join(' '), choices: areas, status: 'resolved' };
}

/** Find the place in a search and separate it from the service words.
 *
 * A phrase counts as a place when:
 * 1. it is the whole search ("Bend", "Jackson County OR");
 * 2. it follows "in", "near" or "around" ("rent help in Bend");
 * 3. it starts or ends the search and every other word is a basic need word
 *    ("Spokane rent help", "utility help Jackson County");
 * 4. it is a city or community name that is not an everyday word, anywhere in
 *    the search ("emergency shelter Medford tonight").
 * County words and state names only count under 1 to 3, so they are not mined
 * from provider names such as Washington Tenants Union. Towns named with an
 * everyday word (Bend, Sisters, Echo) only count under 1 and 2; under 3 they
 * are offered as a choice instead. docs/LOCATION_SEARCH.md has the full rules.
 */
export function parseResourceLocation(query: string): ResourceSearchLocation {
  const trimmed = query.trim();
  const none: ResourceSearchLocation = { text: trimmed, mention: null, choices: [], status: 'none' };
  const normalized = normalizePlace(query);
  if (!normalized) return none;

  const whole = SEARCH_LOCATIONS.get(normalized);
  if (whole) return located('', trimmed, whole);

  const clauses = [...query.matchAll(/\b(?:in|near|around)\s+/gi)].filter(match => {
    const prefix = query.slice(0, match.index).trim();
    const tail = query.slice(match.index + match[0].length);
    // Preserve move-in/drop-in services, Outside In, "Just in Case" and Community in Action.
    // "near me", "in my area" and "in Spanish" name no place, so they get no place notice.
    return !/\b(?:move|sign|walk|drop|outside)[ -]?$/i.test(prefix) &&
      !/^(?:person|crisis|need|advance|place|case|action|me|here|my|spanish|english|espa[nñ]ol)(?![\p{L}\p{N}])/iu.test(tail);
  });
  let unmatched = '';
  let afterPlace: (shown: string[], length: number) => string = () => '';
  if (clauses.length === 1) {
    const [clause] = clauses;
    const prefix = query.slice(0, clause.index).trim();
    const tail = query.slice(clause.index + clause[0].length);
    // Keep household/service qualifiers after the place in keyword ranking.
    const [place, ...qualifiers] = tail.split(/\s+(?=for\s|with\s)/i);
    const exact = SEARCH_LOCATIONS.get(normalizePlace(place));
    if (exact) return located([prefix, ...qualifiers].join(' ').trim(), place.trim(), exact);
    unmatched = place.trim();
    afterPlace = (shown, length) => [prefix, ...shown.slice(length), ...qualifiers].join(' ').trim();
  } else if (clauses.length > 1) {
    unmatched = query.slice(clauses[0].index).trim();
  } else {
    const boundary = BOUNDARY_PLACES.find(alias =>
      (normalized.startsWith(alias + ' ') && isNeedPhrase(normalized.slice(alias.length + 1))) ||
      (normalized.endsWith(' ' + alias) && isNeedPhrase(normalized.slice(0, -alias.length - 1))),
    );
    if (boundary) {
      const areas = SEARCH_LOCATIONS.get(boundary)!;
      const first = normalized.startsWith(boundary + ' ');
      const words = trimmed.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/);
      const size = boundary.split(' ').length;
      const mention = (first ? words.slice(0, size) : words.slice(-size)).join(' ');
      // "Bend rent help" may mean the city, "senior sisters" does not: an
      // everyday word is offered as a choice and the search is left as typed.
      if (EVERYDAY_PLACES.has(boundary)) return { text: trimmed, mention, choices: areas, status: 'suggestion' };
      return located(first ? normalized.slice(boundary.length + 1) : normalized.slice(0, -boundary.length - 1), mention, areas);
    }
  }

  const anywhere = placesAnywhere(query);
  if (anywhere) return anywhere;

  if (clauses.length === 1) {
    // "in Bend tonight", "near Jackson County today": after "in", any place
    // name that starts the phrase counts, and the words after it are kept.
    const shown = unmatched.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/);
    const words = shown.map(word => word.toLowerCase());
    for (let length = Math.min(LONGEST_PLACE_WORDS, words.length - 1); length > 0; length--) {
      const alias = words.slice(0, length).join(' ');
      const areas = alias.length > 2 ? SEARCH_LOCATIONS.get(alias) : undefined;
      if (!areas) continue;
      if (isElsewhere(words, length)) break;
      return located(afterPlace(shown, length), shown.slice(0, length).join(' '), areas);
    }
  }

  // Only a bare county, not an arbitrary organization name, gets spelling
  // suggestions. "Housing Authority of Yamhill County" has none and stays a name.
  const county = !unmatched && /^[\p{L}\s]+\s+county(?:\s*,?\s*(?:or|wa|oregon|washington))?[.!?]?$/iu.test(trimmed);
  if (!unmatched && !county) return none;
  const mention = unmatched || trimmed;
  const choices = clauses.length > 1 ? [] : suggestions(normalizePlace(mention));
  if (county && !choices.length) return none;
  // The words after "in" may not be a place at all ("help in Spanish"), so the
  // whole search stays as keywords and nothing is filtered out.
  return { text: trimmed, mention, choices, status: choices.length ? 'suggestion' : 'unrecognized' };
}

/** undefined = follow the query; null = explicitly search all areas. */
export function resourceSearchContext(query: string, override?: ServiceArea | null) {
  const parsed = parseResourceLocation(query);
  const manual = override !== undefined;
  const locations = manual ? (override ? [override] : []) : parsed.status === 'resolved' ? parsed.choices : [];
  return {
    ...parsed, manual,
    /** Every area the search covers. Empty means all of Oregon and Washington. */
    locations,
    /** The one area the search covers, when there is exactly one. */
    location: locations.length === 1 ? locations[0] : null,
    needsChoice: !manual && parsed.status === 'ambiguous',
  };
}
