/**
 * "Who it serves" groups: youth, veterans, older adults, tribal communities.
 *
 * A group is not a category. A rent program for veterans is still rent
 * assistance, so the group works with every category. Groups are stored in
 * the existing `who_it_helps` list (plain text values, no extra column).
 */
import type { HouseholdType, Program } from '../types';

export const RESOURCE_GROUPS = ['youth', 'veteran', 'senior', 'tribal'] as const satisfies readonly HouseholdType[];
export type ResourceGroup = (typeof RESOURCE_GROUPS)[number];

/** Short tag shown on a card and a detail page. */
export const RESOURCE_GROUP_LABELS: Record<ResourceGroup, string> = {
  youth: 'For youth and young adults',
  veteran: 'For veterans',
  senior: 'For older adults',
  tribal: 'For Native and tribal communities',
};

function isGroup(value: HouseholdType | null): value is ResourceGroup {
  return (RESOURCE_GROUPS as readonly unknown[]).includes(value);
}

/**
 * The groups a listing is made for.
 *
 * `youth` and `tribal` are only set on purpose, so they always count.
 * `senior` and `veteran` are different: most general listings name them next
 * to `single_adult` only to say "everyone". They count only when the listing
 * does not name `single_adult`.
 */
export function resourceGroups(program: Pick<Program, 'who_it_helps'>): ResourceGroup[] {
  const served = program.who_it_helps ?? [];
  const general = served.includes('single_adult');
  return RESOURCE_GROUPS.filter((group) =>
    served.includes(group) && (group === 'youth' || group === 'tribal' || !general));
}

/** True when the listing is made for the group chosen in the "Who it's for" filter. */
export function madeForHousehold(program: Pick<Program, 'who_it_helps'>, household: HouseholdType | null): boolean {
  return isGroup(household) && resourceGroups(program).includes(household);
}
