import { COUNTIES_BY_STATE, STATE_NAMES, SUPPORTED_STATES } from './serviceAreas';
import {
  EVERYDAY_WORD_PLACES, OREGON_CITIES, OREGON_PLACE_SPELLINGS, OREGON_UNINCORPORATED_PLACES,
  type PlaceCounties,
} from './oregonCities';
import type { ServiceArea, SupportedState } from '../types';

// Explicit geography, never inferred from a provider's office or description.
// Oregon places live in ./oregonCities. City/county references and the rules
// for adding a place: docs/LOCATION_SEARCH.md.
const WASHINGTON_CITIES: readonly PlaceCounties[] = [
  ['Redmond', 'King'],
  ['Spokane', 'Spokane'],
  ['Spokane Valley', 'Spokane'],
  ['Seattle', 'King'],
  ['Tacoma', 'Pierce'],
  ['Vancouver', 'Clark'],
];

export function normalizePlace(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** Every phrase that names an area, with the area or areas it can mean. */
export const SEARCH_LOCATIONS = new Map<string, ServiceArea[]>();

/**
 * The phrases in SEARCH_LOCATIONS that name a place wherever they appear in a
 * search ("emergency shelter Medford tonight"). Everything else needs the
 * search to say it is a place: see parseResourceLocation.
 */
export const ANYWHERE_PLACES = new Set<string>();

/**
 * Town names that are also everyday words (Bend, Sisters, Echo), as typed with
 * no state. At the start or end of a search they are offered as a choice, not
 * applied. The list itself is EVERYDAY_WORD_PLACES in ./oregonCities.
 */
export const EVERYDAY_PLACES = new Set<string>();

function add(alias: string, area: ServiceArea, anywhere = false) {
  const key = normalizePlace(alias);
  const existing = SEARCH_LOCATIONS.get(key) ?? [];
  if (!existing.some(item => item.state === area.state && item.county === area.county)) {
    SEARCH_LOCATIONS.set(key, [...existing, area]);
  }
  if (anywhere) ANYWHERE_PLACES.add(key);
}

/** "Bend OR", "Bend Oregon", "OR Bend", "Oregon Bend". */
function stateForms(alias: string, state: SupportedState): string[] {
  return [state, STATE_NAMES[state]].flatMap(name => [`${alias} ${name}`, `${name} ${alias}`]);
}

// States and counties first: a word that is a county name always means the county.
const countyWords = new Set<string>();
for (const state of SUPPORTED_STATES) {
  const area = { state, county: null };
  for (const alias of [state, STATE_NAMES[state], `${STATE_NAMES[state]} state`]) add(alias, area);
  for (const county of COUNTIES_BY_STATE[state]) {
    countyWords.add(normalizePlace(county));
    for (const alias of [county, `${county} County`]) {
      add(alias, { state, county });
      for (const form of stateForms(alias, state)) add(form, { state, county });
    }
  }
}

const everydayWords = new Set(EVERYDAY_WORD_PLACES.map(normalizePlace));

function addPlace(
  alias: string, state: SupportedState, counties: readonly string[],
  options: { everyday: boolean; city: boolean },
) {
  const key = normalizePlace(alias);
  const areas = counties.map(county => ({ state, county }));
  const stateName = STATE_NAMES[state].toLowerCase();
  // Jefferson, Wasco, Wheeler (Oregon) and Adams (Washington) are counties
  // first. The bare word stays the county, and so does any state form the
  // county already owns ("Wasco, OR"). "City of Wasco" and "Wasco city" reach
  // the city. When city and county share a name and a place (Hood River,
  // Tillamook, Union), the word already means the right area.
  const countyWord = countyWords.has(key);
  const countyAreas = SEARCH_LOCATIONS.get(key) ?? [];
  const sameArea = countyAreas.length === 1 && areas.length === 1
    && countyAreas[0].state === state && countyAreas[0].county === areas[0].county;
  const forms = stateForms(alias, state).filter(form => !countyWord || sameArea || !SEARCH_LOCATIONS.has(normalizePlace(form)));
  for (const area of areas) {
    if (!countyWord || sameArea) add(alias, area, !options.everyday);
    if (!countyWord && options.everyday) EVERYDAY_PLACES.add(key);
    // "Bend Oregon" is explicit. "Bend or" may be the word "or", so it is not.
    for (const form of forms) add(form, area, !options.everyday || normalizePlace(form) === `${key} ${stateName}`);
    if (!options.city) continue;
    for (const form of [`city of ${alias}`, `city of ${alias} ${state}`, `city of ${alias} ${stateName}`]) add(form, area, true);
    if (countyWord) for (const form of [`${alias} city`, `${alias} city ${state}`, `${alias} city ${stateName}`]) add(form, area, true);
  }
}

const oregonPlaces = new Map<string, { counties: readonly string[]; city: boolean }>();
for (const [places, city] of [[OREGON_CITIES, true], [OREGON_UNINCORPORATED_PLACES, false]] as const) {
  for (const [name, ...counties] of places) {
    oregonPlaces.set(name, { counties, city });
    addPlace(name, 'OR', counties, { everyday: everydayWords.has(normalizePlace(name)), city });
  }
}
for (const [spelling, name] of OREGON_PLACE_SPELLINGS) {
  const place = oregonPlaces.get(name);
  if (!place) throw new Error(`Unknown place for the spelling "${spelling}": ${name}`);
  addPlace(spelling, 'OR', place.counties, { everyday: everydayWords.has(normalizePlace(name)), city: false });
}
for (const [name, ...counties] of WASHINGTON_CITIES) {
  addPlace(name, 'WA', counties, { everyday: false, city: true });
}
