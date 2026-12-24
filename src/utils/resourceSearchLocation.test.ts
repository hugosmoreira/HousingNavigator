import { describe, expect, it } from 'vitest';
import { COUNTIES_BY_STATE, SUPPORTED_STATES } from '../data/serviceAreas';
import { parseResourceLocation, resourceSearchContext } from './resourceSearchLocation';

describe('location recognition', () => {
  it.each([
    ['rent help in Spokane', 'rent help', 'WA', 'Spokane'],
    ['rent help Spokane', 'rent help', 'WA', 'Spokane'],
    ['Spokane rent help', 'rent help', 'WA', 'Spokane'],
    ['Spokane Valley rent assistance', 'rent assistance', 'WA', 'Spokane'],
    ['utility help Jackson County OR', 'utility help', 'OR', 'Jackson'],
    ['moving truck in Bend', 'moving truck', 'OR', 'Deschutes'],
    ['help with move in costs in Bend', 'help with move in costs', 'OR', 'Deschutes'],
    ['utility help in Jackson County', 'utility help', 'OR', 'Jackson'],
    ['Rent help near SPOKANE, wa!', 'Rent help', 'WA', 'Spokane'],
    ['shelter around Tacoma for families', 'shelter for families', 'WA', 'Pierce'],
    ['housing in Bend for people in crisis', 'housing for people in crisis', 'OR', 'Deschutes'],
    ['rent in Benton County, Oregon', 'rent', 'OR', 'Benton'],
    ['rent in Benton County WA', 'rent', 'WA', 'Benton'],
    ['help in Washington County', 'help', 'OR', 'Washington'],
    ['help in Washington state', 'help', 'WA', null],
    ['housing in Oregon', 'housing', 'OR', null],
    ['Seattle', '', 'WA', 'King'],
    ['Spokane Valley', '', 'WA', 'Spokane'],
  ])('%s separates place and service words', (query, text, state, county) => {
    expect(parseResourceLocation(query)).toMatchObject({ text, status: 'resolved', choices: [{ state, county }] });
  });

  it('supports every county with an explicit state without guessing shared names', () => {
    for (const state of SUPPORTED_STATES) for (const county of COUNTIES_BY_STATE[state]) {
      expect(parseResourceLocation(`rent in ${county} County, ${state}`).choices).toEqual([{ state, county }]);
    }
  });

  it.each(['Benton', 'Columbia', 'Douglas', 'Grant', 'Jefferson', 'Lincoln'])('requires a state for %s County', county => {
    const result = resourceSearchContext(`help in ${county} County`);
    expect(result.needsChoice).toBe(true);
    expect(result.choices).toEqual([{ state: 'OR', county }, { state: 'WA', county }]);
  });

  it('does not collapse a multi-county city into the main county', () => {
    // Every county is searched at once; none is picked for the visitor.
    for (const query of ['rent in Portland', 'rent help PDX']) {
      expect(resourceSearchContext(query)).toMatchObject({ status: 'resolved', needsChoice: false, location: null });
      expect(resourceSearchContext(query).locations).toEqual([
        { state: 'OR', county: 'Multnomah' }, { state: 'OR', county: 'Washington' }, { state: 'OR', county: 'Clackamas' },
      ]);
    }
  });

  it('still asks which state for a city name shared by Oregon and Washington', () => {
    for (const query of ['rent in Redmond', 'Redmond', 'emergency shelter Redmond']) {
      expect(resourceSearchContext(query)).toMatchObject({ status: 'ambiguous', needsChoice: true, locations: [] });
      expect(parseResourceLocation(query).choices).toEqual([
        { state: 'OR', county: 'Deschutes' }, { state: 'WA', county: 'King' },
      ]);
    }
    expect(resourceSearchContext('shelter in Redmond, OR').location).toEqual({ state: 'OR', county: 'Deschutes' });
    expect(resourceSearchContext('shelter in Redmond WA').location).toEqual({ state: 'WA', county: 'King' });
  });

  it.each(['Spokne', 'Spokaen', 'Spoknae'])('offers confirmation for the typo %s', place => {
    const result = resourceSearchContext(`rent in ${place}`);
    expect(result.status).toBe('suggestion');
    // Offered, never applied, and never a reason to show nothing.
    expect(result.needsChoice).toBe(false);
    expect(result.locations).toEqual([]);
    expect(result.text).toBe(`rent in ${place}`);
    expect(result.choices).toContainEqual({ state: 'WA', county: 'Spokane' });
  });

  it.each(['Boston', 'Vancouver BC', 'Spokane Idaho', 'Washington DC', 'Portland Maine', 'Salem, MA', 'Albany New York'])('does not call unrelated results local to %s, and does not hide every result either', place => {
    const result = resourceSearchContext(`rent near ${place}`);
    expect(result).toMatchObject({ status: 'unrecognized', mention: place, needsChoice: false, locations: [], text: `rent near ${place}` });
  });

  it.each(['rent help near me', 'shelter near here', 'food in my area', 'help in Spanish', 'ayuda en español in español'])('shows no place notice for %s', query => {
    expect(parseResourceLocation(query)).toMatchObject({ text: query, status: 'none', mention: null });
  });

  it.each(['Washington Tenants Union', 'Oregon Law Center', 'Multnomah County Joint Office of Homeless Services', 'evicton', 'help with move in costs', 'help in person', 'walk-in shelter', 'rent help'])('keeps ordinary keyword/provider searches intact: %s', query => {
    expect(parseResourceLocation(query)).toMatchObject({ text: query, status: 'none', mention: null });
  });

  it('manual county, state or All explicitly overrides a conflicting query location', () => {
    expect(resourceSearchContext('rent in Spokane', { state: 'OR', county: 'Jackson' })).toMatchObject({
      text: 'rent', manual: true, needsChoice: false, location: { state: 'OR', county: 'Jackson' },
    });
    expect(resourceSearchContext('rent in Benton County', { state: 'WA', county: null }).needsChoice).toBe(false);
    expect(resourceSearchContext('rent in Spokane', null)).toMatchObject({ manual: true, location: null, text: 'rent' });
    expect(resourceSearchContext('rent in Spokane', undefined).location).toEqual({ state: 'WA', county: 'Spokane' });
  });

  it('searches both of two requested places instead of choosing the last one', () => {
    for (const query of ['rent in Spokane or near Seattle', 'rent near Seattle and Spokane']) {
      const result = resourceSearchContext(query);
      expect(result).toMatchObject({ text: 'rent', status: 'resolved', needsChoice: false, location: null });
      expect(result.locations).toHaveLength(2);
      expect(result.locations).toEqual(expect.arrayContaining([{ state: 'WA', county: 'Spokane' }, { state: 'WA', county: 'King' }]));
    }
    expect(resourceSearchContext('moving from Medford to Salem')).toMatchObject({
      text: 'moving', locations: [{ state: 'OR', county: 'Jackson' }, { state: 'OR', county: 'Marion' }, { state: 'OR', county: 'Polk' }],
    });
  });

  it('keeps every word as a keyword when two "in" phrases name no place', () => {
    expect(resourceSearchContext('help in Spanish in winter')).toMatchObject({
      status: 'unrecognized', needsChoice: false, locations: [], text: 'help in Spanish in winter',
    });
  });

  it.each(['Outside In – Young Adult Day Program', 'Just in Case Oregon - Free Mailed Naloxone', 'aging in place',
    'Community in Action - Rental Assistance and Housing Programs', 'Housing Authority of Yamhill County'])('preserves the non-geographic phrase %s', query => {
    expect(parseResourceLocation(query)).toMatchObject({ text: query, status: 'none', mention: null });
  });
});

describe('Oregon cities and communities', () => {
  const or = (...counties: string[]) => counties.map(county => ({ state: 'OR', county }));

  it.each([
    ['Salem', ['Marion', 'Polk']],
    ['Medford', ['Jackson']],
    ['Eugene', ['Lane']],
    ['The Dalles', ['Wasco']],
    ['Dalles', ['Wasco']],
    ['McMinnville', ['Yamhill']],
    ['Milton-Freewater', ['Umatilla']],
    ['St. Helens', ['Columbia']],
    ['Saint Helens', ['Columbia']],
    ['Mt. Angel', ['Marion']],
    ['Albany', ['Linn', 'Benton']],
    ['Lake Oswego', ['Clackamas', 'Multnomah', 'Washington']],
    ['Tualatin', ['Washington', 'Clackamas']],
    ['Wilsonville', ['Clackamas', 'Washington']],
    ['Mill City', ['Linn', 'Marion']],
    ['Idanha', ['Marion', 'Linn']],
    ['Gates', ['Marion', 'Linn']],
    ['Willamina', ['Yamhill', 'Polk']],
    ['Rivergrove', ['Clackamas', 'Washington']],
    ['Milwaukie', ['Clackamas']],
    ['Aloha', ['Washington']],
    ['Warm Springs', ['Jefferson']],
    ['White City', ['Jackson']],
    ['Grand Ronde', ['Polk', 'Yamhill']],
  ])('%s alone searches %j', (query, counties) => {
    expect(parseResourceLocation(query)).toMatchObject({ text: '', status: 'resolved', choices: or(...counties) });
  });

  it.each([
    ['rent help Medford', 'rent help', ['Jackson']],
    ['Medford rent help', 'rent help', ['Jackson']],
    ['rent help in Salem', 'rent help', ['Marion', 'Polk']],
    ['rent help in Salem today', 'rent help today', ['Marion', 'Polk']],
    ['shelter eugene', 'shelter', ['Lane']],
    ['section 8 klamath falls', 'section 8', ['Klamath']],
    ['emergency shelter Medford tonight', 'emergency shelter tonight', ['Jackson']],
    ['food pantry near Roseburg', 'food pantry', ['Douglas']],
    ['Astoria warming center', 'warming center', ['Clatsop']],
    ['low income apartments Hermiston, OR', 'low income apartments', ['Umatilla']],
    ['dental care la grande oregon', 'dental care', ['Union']],
    ['motel voucher Pendleton or Hermiston', 'motel voucher', ['Umatilla']],
    ['tenant rights Corvallis for students', 'tenant rights for students', ['Benton']],
    ['Salem Housing Authority', 'Housing Authority', ['Marion', 'Polk']],
    ['shelter in Jackson County tonight', 'shelter tonight', ['Jackson']],
    ['shelter in downtown Eugene', 'shelter in downtown', ['Lane']],
  ])('%s keeps "%s" as the search words', (query, text, counties) => {
    expect(parseResourceLocation(query)).toMatchObject({ text, status: 'resolved', choices: or(...counties) });
  });

  describe('a county name always wins over a city of the same word', () => {
    it.each([
      ['Wasco', 'Wasco'], ['Wheeler', 'Wheeler'], ['Union', 'Union'], ['Wasco, OR', 'Wasco'], ['Wheeler Oregon', 'Wheeler'],
      ['rent help Wasco', 'Wasco'], ['shelter in Wheeler', 'Wheeler'], ['Hood River', 'Hood River'], ['Tillamook', 'Tillamook'],
    ])('%s is %s County', (query, county) => {
      expect(parseResourceLocation(query)).toMatchObject({ status: 'resolved', choices: or(county) });
    });

    it('Jefferson is Jefferson County, in Oregon or Washington, never the city in Marion County', () => {
      expect(parseResourceLocation('Jefferson')).toMatchObject({
        status: 'ambiguous', choices: [{ state: 'OR', county: 'Jefferson' }, { state: 'WA', county: 'Jefferson' }],
      });
      expect(parseResourceLocation('Jefferson, OR').choices).toEqual(or('Jefferson'));
    });

    it.each([
      ['city of Jefferson', 'Marion'], ['Jefferson city', 'Marion'], ['City of Wasco', 'Sherman'], ['Wasco city', 'Sherman'],
      ['city of Wheeler, OR', 'Tillamook'], ['rent help city of Wasco', 'Sherman'], ['city of Jefferson food bank', 'Marion'],
      ['City of Union', 'Union'], ['city of Adams', 'Umatilla'], ['Adams, OR', 'Umatilla'], ['shelter in Adams Oregon', 'Umatilla'],
      ['City of Bend', 'Deschutes'], ['city of Salem housing', 'Marion'],
    ])('%s is the city, in %s County', (query, county) => {
      expect(parseResourceLocation(query).status).toBe('resolved');
      expect(parseResourceLocation(query).choices[0]).toEqual({ state: 'OR', county });
    });

    it('Adams alone is the Washington county, and unincorporated places have no "city of" form', () => {
      expect(parseResourceLocation('Adams').choices).toEqual([{ state: 'WA', county: 'Adams' }]);
      expect(parseResourceLocation('city of Aloha').status).toBe('none');
    });
  });

  it.each([
    ['West Linn', ['Clackamas']], ['rent help West Linn', ['Clackamas']], ['West Linn food pantry', ['Clackamas']],
    ['Lake Oswego', ['Clackamas', 'Multnomah', 'Washington']], ['Lake Oswego food pantry', ['Clackamas', 'Multnomah', 'Washington']],
    ['Grants Pass', ['Josephine']], ['shelter Grants Pass', ['Josephine']],
    ['Hood River', ['Hood River']], ['Hood River warming shelter', ['Hood River']],
    ['Oregon City', ['Clackamas']], ['Oregon City food pantry', ['Clackamas']], ['rent help Oregon City', ['Clackamas']],
    ['Baker City', ['Baker']], ['Lincoln City', ['Lincoln']], ['Lincoln City food pantry', ['Lincoln']],
    ['Coos Bay', ['Coos']], ['Klamath Falls', ['Klamath']], ['Columbia City', ['Columbia']],
    ['North Bend', ['Coos']], ['North Bend warming shelter', ['Coos']], ['Junction City', ['Lane']],
    ['Spokane Valley food pantry', ['Spokane']],
  ])('the longest name wins: %s', (query, counties) => {
    const state = query.startsWith('Spokane') ? 'WA' : 'OR';
    expect(parseResourceLocation(query)).toMatchObject({ status: 'resolved', choices: counties.map(county => ({ state, county })) });
  });

  describe('everyday-word place names', () => {
    it.each([
      'senior sisters program', 'Sisters of the Road cafe', 'knee bend exercises', 'sandy soil cleanup', 'echo program',
      'clogged drain repair', 'veterans monument fund', 'family unity program', 'tenant union', 'Washington Tenants Union',
      'Joseph House shelter', 'independence for seniors', 'financial independence class', 'Gates Foundation grant',
      'food banks', 'furniture banks', 'halfway house', 'halfway housing', 'Enterprise Community Partners',
      'Union Gospel Mission', 'talent show', 'seaside motel vouchers', 'St Paul Lutheran shelter', 'home sweet home',
      'Fairview apartments', 'Lakeside village apartments', 'Phoenix rising program', 'burns and wound care',
      'detroit style', 'mitchell family fund', 'aloha spirit', 'boring paperwork help', 'Lebanon refugee support',
      'senior sisters', 'sisters with children', 'independence for seniors', 'family unity', 'housing enterprise',
    ])('%s is searched as typed, in every area', query => {
      expect(resourceSearchContext(query)).toMatchObject({ text: query, needsChoice: false, locations: [] });
    });

    it.each([
      'senior sisters program', 'Sisters of the Road cafe', 'food banks', 'halfway house', 'tenant union',
      'Enterprise Community Partners', 'St Paul Lutheran shelter', 'home sweet home', 'Fairview apartments',
    ])('%s does not even offer a place', query => {
      expect(parseResourceLocation(query)).toMatchObject({ text: query, status: 'none', mention: null });
    });

    it.each([
      ['rent help Bend', 'Bend', 'Deschutes'], ['bend rent help', 'bend', 'Deschutes'], ['section 8 Dallas', 'Dallas', 'Polk'],
      ['Sandy shelter', 'Sandy', 'Clackamas'], ['senior housing Lebanon', 'Lebanon', 'Linn'], ['rent help Sweet Home', 'Sweet Home', 'Linn'],
      ['senior sisters', 'sisters', 'Deschutes'], ['halfway housing', 'halfway', 'Baker'],
    ])('%s offers %s as a choice without applying it', (query, mention, county) => {
      expect(parseResourceLocation(query)).toEqual({ text: query, mention, choices: or(county), status: 'suggestion' });
    });

    it.each([
      ['Bend', '', 'Deschutes'], ['Sisters', '', 'Deschutes'], ['Sandy', '', 'Clackamas'], ['Echo', '', 'Umatilla'],
      ['Independence', '', 'Polk'], ['Halfway', '', 'Baker'], ['Banks', '', 'Washington'], ['Sweet Home', '', 'Linn'],
      ['Bend, OR', '', 'Deschutes'], ['Sisters Oregon', '', 'Deschutes'], ['Dallas, Oregon', '', 'Polk'],
      ['emergency shelter Bend Oregon', 'emergency shelter', 'Deschutes'], ['Lebanon Oregon food pantry', 'food pantry', 'Linn'],
      ['food pantry in Bend', 'food pantry', 'Deschutes'], ['warming shelter near Burns', 'warming shelter', 'Harney'],
      ['dental care around Seaside', 'dental care', 'Clatsop'], ['food pantry in Sandy for families', 'food pantry for families', 'Clackamas'],
      ['city of Sisters warming shelter', 'warming shelter', 'Deschutes'],
      ['food pantry in Bend tonight', 'food pantry tonight', 'Deschutes'], ['help near Sandy today for seniors', 'help today for seniors', 'Clackamas'],
      ['rent help Bend, OR', 'rent help', 'Deschutes'], ['Sandy Oregon shelter', 'shelter', 'Clackamas'],
    ])('%s is the place', (query, text, county) => {
      expect(parseResourceLocation(query)).toMatchObject({ text, status: 'resolved', choices: or(county) });
    });
  });

  it.each(['Salem Massachusetts', 'Portland Maine rent help', 'Springfield, Illinois', 'Ontario Canada', 'Newport, Rhode Island', 'Albany NY'])('%s is not an Oregon place', query => {
    expect(parseResourceLocation(query).status).toBe('none');
  });

  it.each(['Medford VA clinic', 'Roseburg in winter', 'Eugene or Springfield', 'Astoria me and my kids'])('%s is still the Oregon place', query => {
    expect(parseResourceLocation(query).status).toBe('resolved');
  });
});
