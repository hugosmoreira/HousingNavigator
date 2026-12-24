import { describe, expect, it } from 'vitest';
import { madeForHousehold, RESOURCE_GROUP_LABELS, RESOURCE_GROUPS, resourceGroups } from './resourceGroups';
import { RESOURCE_HOUSEHOLDS } from '../utils/resourceDirectoryState';
import type { HouseholdType } from '../types';

const groups = (who_it_helps: HouseholdType[]) => resourceGroups({ who_it_helps });

describe('"who it serves" groups', () => {
  it('has the four groups, each with a tag and a filter option', () => {
    expect([...RESOURCE_GROUPS]).toEqual(['youth', 'veteran', 'senior', 'tribal']);
    for (const group of RESOURCE_GROUPS) {
      expect(RESOURCE_GROUP_LABELS[group]).toMatch(/^For /);
      expect(RESOURCE_HOUSEHOLDS.some((option) => option.value === group)).toBe(true);
    }
  });

  it('tags a listing made for one group', () => {
    expect(groups(['veteran'])).toEqual(['veteran']);
    expect(groups(['family', 'veteran'])).toEqual(['veteran']);
    expect(groups(['senior', 'disability'])).toEqual(['senior']);
    expect(groups(['youth'])).toEqual(['youth']);
    expect(groups(['family', 'youth'])).toEqual(['youth']);
  });

  it('does not tag a general listing that names veterans and older adults among everyone', () => {
    expect(groups(['single_adult', 'family', 'senior', 'veteran', 'disability'])).toEqual([]);
    expect(groups(['single_adult', 'senior', 'veteran', 'disability'])).toEqual([]);
    expect(groups(['single_adult', 'family'])).toEqual([]);
    expect(groups([])).toEqual([]);
    expect(resourceGroups({ who_it_helps: undefined as unknown as HouseholdType[] })).toEqual([]);
  });

  it('always tags youth and tribal, because they are only set on purpose', () => {
    expect(groups(['single_adult', 'family', 'senior', 'veteran', 'disability', 'tribal'])).toEqual(['tribal']);
    expect(groups(['single_adult', 'youth'])).toEqual(['youth']);
  });

  it('knows when a listing is made for the group chosen in the filter', () => {
    expect(madeForHousehold({ who_it_helps: ['veteran'] }, 'veteran')).toBe(true);
    expect(madeForHousehold({ who_it_helps: ['single_adult', 'veteran'] }, 'veteran')).toBe(false);
    expect(madeForHousehold({ who_it_helps: ['veteran'] }, 'senior')).toBe(false);
    expect(madeForHousehold({ who_it_helps: ['family'] }, 'family')).toBe(false); // a household type, not a group
    expect(madeForHousehold({ who_it_helps: ['veteran'] }, null)).toBe(false);
  });
});
