/**
 * Legacy `ProgramCategory` to directory category.
 *
 * This lives apart from `categoryMap.ts` on purpose. The first-load bundle
 * reaches this function through the landing page list, and a separate file
 * keeps the category labels and the CSV table out of that bundle.
 */
import type { DirectoryCategory, ProgramCategory } from '../types';

const LEGACY_CATEGORY_MAP: Record<ProgramCategory, DirectoryCategory> = {
  emergency_shelter: 'emergency_shelter',
  transitional_housing: 'supportive_services',
  rental_assistance: 'rent_assistance',
  legal_aid: 'legal_aid',
  long_term_housing_waitlist: 'section8_waitlist',
  eviction_prevention: 'eviction_prevention',
  comprehensive_support: 'supportive_services',
};

export function legacyToDirectoryCategory(category: ProgramCategory): DirectoryCategory {
  return LEGACY_CATEGORY_MAP[category];
}
