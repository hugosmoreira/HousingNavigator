import { requireSupabase } from '../lib/supabaseClient';

/**
 * "Check by hand" (migration 0032): published listings whose page the checker
 * could not read 3 or more times in a row. The rule lives in the database.
 */
export type HandCheckKind = 'resource' | 'waitlist';

export interface HandCheckItem {
  kind: HandCheckKind;
  listing_id: string;
  listing_name: string;
  source_url: string | null;
  last_attempt_at: string | null;
  reason: string | null;
  detail: string | null;
  failed_reads: number;
  last_checked_on: string | null;
  has_pending_review: boolean;
}

export type HandCheckResult = 'checked' | 'pending_review' | 'not_listed' | 'not_found';

/** Returns null when the list is not available, for example before migration 0032 is applied. */
export async function loadHandChecks(kind: HandCheckKind): Promise<HandCheckItem[] | null> {
  try {
    const client = await requireSupabase();
    const { data, error } = await client.rpc('listings_to_check_by_hand');
    if (error || !Array.isArray(data)) return null;
    return (data as HandCheckItem[]).filter((item) => item.kind === kind);
  } catch {
    return null;
  }
}

/** Stamps today's date on the listing. Changes nothing else. */
export async function markCheckedByHand(kind: HandCheckKind, listingId: string): Promise<HandCheckResult> {
  const client = await requireSupabase();
  const { data, error } = await client.rpc('mark_listing_checked_by_hand', {
    p_kind: kind,
    p_listing_id: listingId,
  });
  if (error) throw new Error(error.message);
  return data as HandCheckResult;
}

export function handCheckResultMessage(result: HandCheckResult, name: string): string {
  if (result === 'checked') return `${name}: the date is now today.`;
  if (result === 'pending_review') return `${name}: a change is waiting for review. Review it first.`;
  if (result === 'not_listed') return `${name}: this listing no longer needs a check by hand.`;
  return `${name}: the listing was not found.`;
}
