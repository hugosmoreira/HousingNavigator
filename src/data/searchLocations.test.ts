import { describe, expect, it } from 'vitest';
import {
  EVERYDAY_WORD_PLACES, OREGON_CITIES, OREGON_PLACE_SPELLINGS, OREGON_UNINCORPORATED_PLACES,
} from './oregonCities';
import { ANYWHERE_PLACES, EVERYDAY_PLACES, normalizePlace, SEARCH_LOCATIONS } from './searchLocations';
import { COUNTIES_BY_STATE } from './serviceAreas';

const places = [...OREGON_CITIES, ...OREGON_UNINCORPORATED_PLACES];

describe('Oregon city table', () => {
  it('lists the 241 incorporated cities once each, in Oregon counties', () => {
    expect(OREGON_CITIES).toHaveLength(241);
    expect(new Set(places.map(([name]) => normalizePlace(name))).size).toBe(places.length);
    for (const [name, ...counties] of places) {
      expect(counties.length, name).toBeGreaterThan(0);
      expect(new Set(counties).size, name).toBe(counties.length);
      for (const county of counties) expect(COUNTIES_BY_STATE.OR, `${name}: ${county}`).toContain(county);
    }
  });

  it('gives every Oregon county at least one city', () => {
    const covered = new Set(OREGON_CITIES.flatMap(([, ...counties]) => counties));
    expect([...covered].sort()).toEqual([...COUNTIES_BY_STATE.OR].sort());
  });

  // The 11 cities in Portland State University's table of cities located in
  // more than one county, most populous part first.
  it('lists every county of the cities that cross a county line, and no others', () => {
    expect(OREGON_CITIES.filter(place => place.length > 2)).toEqual([
      ['Albany', 'Linn', 'Benton'],
      ['Gates', 'Marion', 'Linn'],
      ['Idanha', 'Marion', 'Linn'],
      ['Lake Oswego', 'Clackamas', 'Multnomah', 'Washington'],
      ['Mill City', 'Linn', 'Marion'],
      ['Portland', 'Multnomah', 'Washington', 'Clackamas'],
      ['Rivergrove', 'Clackamas', 'Washington'],
      ['Salem', 'Marion', 'Polk'],
      ['Tualatin', 'Washington', 'Clackamas'],
      ['Willamina', 'Yamhill', 'Polk'],
      ['Wilsonville', 'Clackamas', 'Washington'],
    ]);
  });

  // Checked by hand against the Oregon Blue Book city list on 2026-12-23.
  it.each([
    ['Astoria', 'Clatsop'], ['Baker City', 'Baker'], ['Bend', 'Deschutes'], ['Brookings', 'Curry'], ['Burns', 'Harney'],
    ['Condon', 'Gilliam'], ['Coos Bay', 'Coos'], ['Corvallis', 'Benton'], ['Enterprise', 'Wallowa'], ['Eugene', 'Lane'],
    ['Fossil', 'Wheeler'], ['Grants Pass', 'Josephine'], ['Heppner', 'Morrow'], ['Hillsboro', 'Washington'],
    ['Hood River', 'Hood River'], ['Jefferson', 'Marion'], ['John Day', 'Grant'], ['Klamath Falls', 'Klamath'],
    ['La Grande', 'Union'], ['Lakeview', 'Lake'], ['Madras', 'Jefferson'], ['McMinnville', 'Yamhill'], ['Medford', 'Jackson'],
    ['Moro', 'Sherman'], ['Newport', 'Lincoln'], ['Ontario', 'Malheur'], ['Oregon City', 'Clackamas'], ['Pendleton', 'Umatilla'],
    ['Prineville', 'Crook'], ['Roseburg', 'Douglas'], ['St. Helens', 'Columbia'], ['The Dalles', 'Wasco'], ['Tillamook', 'Tillamook'],
    ['Wasco', 'Sherman'], ['Wheeler', 'Tillamook'], ['Gresham', 'Multnomah'], ['Dallas', 'Polk'], ['Gaston', 'Washington'],
    ['Milwaukie', 'Clackamas'], ['Greenhorn', 'Baker'],
  ])('%s is in %s County', (city, county) => {
    expect(OREGON_CITIES.find(([name]) => name === city)).toEqual([city, county]);
  });

  it('only names real places in the everyday-word and spelling lists', () => {
    const names = new Set(places.map(([name]) => name));
    expect(new Set(EVERYDAY_WORD_PLACES).size).toBe(EVERYDAY_WORD_PLACES.length);
    for (const name of EVERYDAY_WORD_PLACES) expect(names, name).toContain(name);
    for (const [spelling, name] of OREGON_PLACE_SPELLINGS) {
      expect(names, spelling).toContain(name);
      expect(names, spelling).not.toContain(spelling);
    }
  });
});

describe('search location lookup', () => {
  it('finds every place by name, by "name, OR" and by "name Oregon"', () => {
    const countyWords = new Set(Object.values(COUNTIES_BY_STATE).flat().map(normalizePlace));
    for (const [name, ...counties] of places) {
      const areas = counties.map(county => ({ state: 'OR', county }));
      const key = normalizePlace(name);
      // Redmond is also a Washington city, and ten names are county words.
      if (name !== 'Redmond' && !countyWords.has(key)) expect(SEARCH_LOCATIONS.get(key), name).toEqual(areas);
      if (!countyWords.has(key)) {
        expect(SEARCH_LOCATIONS.get(`${key} or`), name).toEqual(areas);
        expect(SEARCH_LOCATIONS.get(`${key} oregon`), name).toEqual(areas);
      }
    }
    for (const [name, ...counties] of OREGON_CITIES) {
      if (name === 'Redmond') continue;
      expect(SEARCH_LOCATIONS.get(`city of ${normalizePlace(name)}`), name).toEqual(counties.map(county => ({ state: 'OR', county })));
    }
    expect(SEARCH_LOCATIONS.get('city of redmond')).toEqual([{ state: 'OR', county: 'Deschutes' }, { state: 'WA', county: 'King' }]);
    expect(SEARCH_LOCATIONS.has('city of aloha')).toBe(false);
  });

  it('keeps the word for the county when a city shares it', () => {
    const shared = OREGON_CITIES.map(([name]) => name).filter(name => COUNTIES_BY_STATE.OR.includes(name) || COUNTIES_BY_STATE.WA.includes(name));
    expect(shared.sort()).toEqual(['Adams', 'Hood River', 'Jefferson', 'Tillamook', 'Umatilla', 'Union', 'Wallowa', 'Wasco', 'Wheeler', 'Yamhill']);
    for (const name of shared) {
      const state = COUNTIES_BY_STATE.OR.includes(name) ? 'OR' : 'WA';
      expect(SEARCH_LOCATIONS.get(normalizePlace(name)), name).toContainEqual({ state, county: name });
      expect(SEARCH_LOCATIONS.get(normalizePlace(name))!.every(area => area.county === name), name).toBe(true);
    }
  });

  it('never mixes two different places under one name without asking', () => {
    const acrossStates = new Set<string>();
    for (const [alias, areas] of SEARCH_LOCATIONS) {
      if (areas.length < 2) continue;
      if (areas.some(area => area.state !== areas[0].state || area.county === null)) {
        acrossStates.add(alias.replace(/ county$/, ''));
        continue;
      }
      // One state, several counties: it must be one place that crosses a county line.
      const sameCounties = places.filter(([, ...counties]) => counties.length === areas.length
        && counties.every((county, index) => areas[index].county === county));
      expect(sameCounties.length, alias).toBeGreaterThan(0);
    }
    expect([...acrossStates].sort()).toEqual(['benton', 'city of redmond', 'columbia', 'douglas', 'grant', 'jefferson', 'lincoln', 'redmond', 'washington']);
  });

  it('recognizes everyday-word places anywhere only with the state spelled out or "city of"', () => {
    for (const word of EVERYDAY_WORD_PLACES.map(normalizePlace)) {
      expect(ANYWHERE_PLACES.has(word), word).toBe(false);
      expect(ANYWHERE_PLACES.has(`${word} or`), word).toBe(false);
      expect(ANYWHERE_PLACES.has(`${word} oregon`), word).toBe(true);
      // Adams and Union are county words: the county rule applies to them instead.
      expect(EVERYDAY_PLACES.has(word), word).toBe(word !== 'adams' && word !== 'union');
    }
    for (const word of ['medford', 'klamath falls', 'city of bend', 'city of wasco', 'wasco city', 'pdx', 'seattle', 'hood river']) {
      expect(ANYWHERE_PLACES.has(word), word).toBe(true);
    }
    for (const word of ['jefferson', 'wasco', 'wheeler', 'adams', 'union', 'lane', 'jackson county', 'oregon', 'washington']) {
      expect(ANYWHERE_PLACES.has(word), word).toBe(false);
    }
  });
});
