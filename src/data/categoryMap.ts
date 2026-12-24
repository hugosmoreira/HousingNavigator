/**
 * Directory category taxonomy + lookup tables.
 *
 * Two normalisation paths feed `DirectoryCategory`:
 *   1. CSV `category` strings (free-text written by data curators) →
 *      `csvToDirectoryCategory(raw)`
 *   2. Legacy `ProgramCategory` enum used by the deterministic engine →
 *      `legacyToDirectoryCategory(legacy)` (kept in `legacyCategoryMap.ts`,
 *      the only part the first-load bundle needs)
 *
 * Add new CSV strings to `CSV_CATEGORY_MAP` rather than to a switch statement
 * so future CSV uploads only need a one-line edit here.
 */

import type { DirectoryCategory } from '../types';

export { legacyToDirectoryCategory } from './legacyCategoryMap';

/**
 * Public order: the admin form and the "Help needed" list both follow it.
 * "First call" comes first because it answers "who do I call first".
 */
export const DIRECTORY_CATEGORIES: DirectoryCategory[] = [
  'coordinated_entry',
  'rent_assistance',
  'eviction_prevention',
  'emergency_shelter',
  'outreach',
  'case_management',
  'rapid_rehousing',
  'housing_authority',
  'public_housing',
  'section8_waitlist',
  'legal_aid',
  'supportive_services',
];

/**
 * `outreach` and `case_management` are easy to mix up, so the labels say how
 * the help reaches a person. Street outreach: a team comes to you. Case
 * management and navigation: you call or visit a worker who helps you plan
 * and apply. `supportive_services` holds what fits no other category.
 */
export const DIRECTORY_CATEGORY_LABELS: Record<DirectoryCategory, string> = {
  coordinated_entry: 'First call',
  rent_assistance: 'Rent assistance',
  eviction_prevention: 'Eviction prevention',
  emergency_shelter: 'Emergency shelter',
  outreach: 'Street outreach',
  case_management: 'Case management and navigation',
  rapid_rehousing: 'Rapid rehousing',
  housing_authority: 'Housing authority',
  public_housing: 'Public housing',
  section8_waitlist: 'Section 8 waitlists',
  legal_aid: 'Legal aid',
  supportive_services: 'Supportive services',
};

export const DIRECTORY_CATEGORY_DESCRIPTIONS: Record<DirectoryCategory, string> = {
  coordinated_entry: 'The first place to call in your area. They ask what you need and send you to the right program.',
  rent_assistance: 'Help paying rent, utilities, or move-in costs.',
  eviction_prevention: 'Stay in your home: mediation, back-rent, hardship support.',
  emergency_shelter: 'A bed tonight or short-term shelter.',
  outreach: 'Teams that come to people who live outside or in a vehicle.',
  case_management: 'A worker who helps you make a plan, fill in forms and look for housing.',
  rapid_rehousing: 'Short-term subsidies to move quickly into stable housing.',
  housing_authority: 'The local public agency that runs vouchers and public housing.',
  public_housing: 'Public housing units and other homes with lower rent.',
  section8_waitlist: 'Housing Choice Voucher and other waitlists.',
  legal_aid: 'Free or low-cost lawyers for eviction and tenant issues.',
  supportive_services: 'Other support, such as benefits, health care, internet and household goods.',
};

const CSV_CATEGORY_MAP: Record<string, DirectoryCategory> = {
  // Direct matches
  'rent assistance': 'rent_assistance',
  'rental assistance': 'rent_assistance',
  'deposit/move-in assistance': 'rent_assistance',
  'deposit assistance': 'rent_assistance',
  'move-in assistance': 'rent_assistance',
  'eviction prevention': 'eviction_prevention',
  'emergency shelter': 'emergency_shelter',
  'family shelter': 'emergency_shelter',
  'youth shelter': 'emergency_shelter',
  'domestic violence shelter': 'emergency_shelter',
  shelter: 'emergency_shelter',
  outreach: 'outreach',
  'outreach teams': 'outreach',
  'street outreach': 'outreach',
  'rapid rehousing': 'rapid_rehousing',
  'rapid re-housing': 'rapid_rehousing',
  'public housing': 'public_housing',
  'affordable housing': 'public_housing',
  'affordable housing waitlists': 'public_housing',
  'section 8': 'section8_waitlist',
  'section 8 waitlist': 'section8_waitlist',
  'section 8 waitlists': 'section8_waitlist',
  'housing choice voucher': 'section8_waitlist',
  voucher: 'section8_waitlist',
  'long-term housing waitlist': 'section8_waitlist',
  'long term housing waitlist': 'section8_waitlist',
  'legal aid': 'legal_aid',
  'tenant legal help': 'legal_aid',
  'tenant rights': 'legal_aid',
  'first call': 'coordinated_entry',
  'coordinated entry': 'coordinated_entry',
  'coordinated access': 'coordinated_entry',
  'housing authority': 'housing_authority',
  'case management': 'case_management',
  'case management and navigation': 'case_management',
  'housing navigation': 'case_management',
  'supportive services': 'supportive_services',
  'comprehensive support': 'supportive_services',
  'transitional housing': 'supportive_services',
  // A group is not a category. Set who the listing serves on the record.
  'veteran housing support': 'supportive_services',
  'senior housing support': 'supportive_services',
  'disability housing support': 'supportive_services',
};

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function csvToDirectoryCategory(raw: string): DirectoryCategory {
  const key = normalize(raw);
  if (CSV_CATEGORY_MAP[key]) return CSV_CATEGORY_MAP[key];

  // Loose fallback: substring contains. Prefer the most specific keyword.
  if (key.includes('eviction')) return 'eviction_prevention';
  if (key.includes('legal') || key.includes('tenant')) return 'legal_aid';
  if (key.includes('outreach')) return 'outreach';
  if (key.includes('voucher') || key.includes('section 8')) return 'section8_waitlist';
  if (key.includes('housing authority')) return 'housing_authority';
  if (key.includes('public housing') || key.includes('affordable housing')) {
    return 'public_housing';
  }
  if (key.includes('rapid')) return 'rapid_rehousing';
  if (key.includes('shelter')) return 'emergency_shelter';
  if (key.includes('rent') || key.includes('deposit')) return 'rent_assistance';
  if (key.includes('coordinated')) return 'coordinated_entry';
  if (key.includes('case manag') || key.includes('navigation')) return 'case_management';
  return 'supportive_services';
}

export function directoryCategoryLabel(category: DirectoryCategory): string {
  return DIRECTORY_CATEGORY_LABELS[category];
}
