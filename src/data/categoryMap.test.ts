import { describe, expect, it } from 'vitest';
import {
  csvToDirectoryCategory, DIRECTORY_CATEGORIES, DIRECTORY_CATEGORY_DESCRIPTIONS, DIRECTORY_CATEGORY_LABELS,
  directoryCategoryLabel, legacyToDirectoryCategory,
} from './categoryMap';
import { programFromResourceRow } from '../services/data/mappers';
import type { ResourceRow } from '../services/data/dbTypes';
import type { DirectoryCategory, ProgramCategory } from '../types';

const row: ResourceRow = {
  id: 'r', name: 'Example line', category: 'coordinated_entry', county: 'Lane', city: null, state: 'OR',
  description: null, who_qualifies: null, who_it_helps: ['youth', 'tribal'], application_method: 'phone',
  referral_required: false, phone: null, website: null, address: null, source_url: null, source_type: null,
  last_verified: null, public_notes: null, internal_notes: null, priority_score: 0, published: true,
  service_areas: [{ state: 'OR', county: 'Lane' }], service_tags: [],
};

describe('directory categories', () => {
  it('lists every category once, with "First call" at the top', () => {
    expect(DIRECTORY_CATEGORIES).toEqual([
      'coordinated_entry', 'rent_assistance', 'eviction_prevention', 'emergency_shelter', 'outreach',
      'case_management', 'rapid_rehousing', 'housing_authority', 'public_housing', 'section8_waitlist',
      'legal_aid', 'supportive_services',
    ]);
    expect(new Set(DIRECTORY_CATEGORIES).size).toBe(DIRECTORY_CATEGORIES.length);
  });

  it('gives every category its own label and description', () => {
    expect(Object.keys(DIRECTORY_CATEGORY_LABELS).sort()).toEqual([...DIRECTORY_CATEGORIES].sort());
    expect(Object.keys(DIRECTORY_CATEGORY_DESCRIPTIONS).sort()).toEqual([...DIRECTORY_CATEGORIES].sort());
    const labels = DIRECTORY_CATEGORIES.map(directoryCategoryLabel);
    expect(new Set(labels).size).toBe(labels.length);
    for (const category of DIRECTORY_CATEGORIES) expect(DIRECTORY_CATEGORY_DESCRIPTIONS[category].length).toBeGreaterThan(20);
  });

  it('names the three categories split from supportive services', () => {
    // County pages select "first call" listings with this exact key.
    expect(DIRECTORY_CATEGORY_LABELS.coordinated_entry).toBe('First call');
    expect(DIRECTORY_CATEGORY_LABELS.housing_authority).toBe('Housing authority');
    expect(DIRECTORY_CATEGORY_LABELS.case_management).toBe('Case management and navigation');
    expect(DIRECTORY_CATEGORY_LABELS.supportive_services).toBe('Supportive services');
  });

  it('keeps street outreach and case management apart in the wording', () => {
    expect(DIRECTORY_CATEGORY_LABELS.outreach).toBe('Street outreach');
    expect(DIRECTORY_CATEGORY_DESCRIPTIONS.outreach).toContain('come to people');
    expect(DIRECTORY_CATEGORY_DESCRIPTIONS.case_management).toContain('worker');
    expect(DIRECTORY_CATEGORY_DESCRIPTIONS.supportive_services).not.toMatch(/case management|navigation/i);
  });

  it.each([
    ['Coordinated Entry', 'coordinated_entry'],
    ['coordinated access', 'coordinated_entry'],
    ['First call', 'coordinated_entry'],
    ['Coordinated intake line', 'coordinated_entry'],
    ['Housing Authority', 'housing_authority'],
    ['Regional housing authority office', 'housing_authority'],
    ['Case management', 'case_management'],
    ['Housing navigation', 'case_management'],
    ['Case manager services', 'case_management'],
    ['Street outreach', 'outreach'],
    ['Public housing', 'public_housing'],
    ['Section 8 waitlist', 'section8_waitlist'],
    ['Supportive services', 'supportive_services'],
    ['Veteran housing support', 'supportive_services'],
    ['Something else', 'supportive_services'],
    ['', 'supportive_services'],
  ] as Array<[string, DirectoryCategory]>)('maps the CSV text "%s" to %s', (raw, category) => {
    expect(csvToDirectoryCategory(raw)).toBe(category);
  });

  it('reads the new categories and groups from a database row', () => {
    expect(programFromResourceRow(row)).toMatchObject({
      directory_category: 'coordinated_entry', category: 'comprehensive_support', raw_category: 'coordinated_entry',
      who_it_helps: ['youth', 'tribal'],
    });
    expect(programFromResourceRow({ ...row, category: 'housing_authority' })).toMatchObject({
      directory_category: 'housing_authority', category: 'long_term_housing_waitlist' });
    expect(programFromResourceRow({ ...row, category: 'case_management' })).toMatchObject({
      directory_category: 'case_management', category: 'comprehensive_support' });
  });

  it('shows a category it does not know as supportive services, so an older build keeps working', () => {
    expect(programFromResourceRow({ ...row, category: 'a_future_category' }).directory_category).toBe('supportive_services');
  });

  it('still maps every legacy category to a known directory category', () => {
    const legacy: ProgramCategory[] = ['emergency_shelter', 'transitional_housing', 'rental_assistance', 'legal_aid',
      'long_term_housing_waitlist', 'eviction_prevention', 'comprehensive_support'];
    for (const category of legacy) expect(DIRECTORY_CATEGORIES).toContain(legacyToDirectoryCategory(category));
    expect(legacyToDirectoryCategory('comprehensive_support')).toBe('supportive_services');
  });
});
