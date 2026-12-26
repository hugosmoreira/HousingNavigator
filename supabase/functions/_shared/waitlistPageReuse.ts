// Skip the AI call for a waitlist page that has not changed. Pure: no network, no database.
//
// After the AI confirms the recorded status, the checker stores a hash of the
// page text. On a later check, if the page text and the recorded status are
// both the same, the checker confirms again without asking the AI. The AI
// reads the page again at least every WAITLIST_REUSE_MAX_DAYS days.

/** Increase when the classifier prompt or page clean-up changes, so old hashes stop matching. */
export const WAITLIST_PAGE_POLICY_VERSION = 4;
/** The longest time a stored confirmation may be reused before the AI must read the page again. */
export const WAITLIST_REUSE_MAX_DAYS = 7;

export interface WaitlistPageState {
  check_page_hash?: string | null;
  check_page_status?: string | null;
  check_page_evidence?: string | null;
  check_model_read_at?: string | null;
}

/** Hash of everything the classifier sees: the waitlist name, the program name and the page text. */
export async function waitlistPageHash(
  waitlist: { housing_authority: string; program_name: string | null },
  pageText: string,
): Promise<string> {
  const normalized = pageText.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const input = JSON.stringify([
    WAITLIST_PAGE_POLICY_VERSION, waitlist.housing_authority, waitlist.program_name ?? '', normalized,
  ]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * True only when the page is unchanged, the last AI read confirmed the status
 * that is still recorded, and that read is recent enough.
 */
export function canReuseWaitlistConfirmation(
  state: WaitlistPageState | null | undefined,
  pageHash: string,
  recordedStatus: string,
  now = Date.now(),
): boolean {
  if (!state || !pageHash || !state.check_page_hash || state.check_page_hash !== pageHash) return false;
  if (!state.check_page_status || state.check_page_status !== recordedStatus) return false;
  const readAt = state.check_model_read_at ? Date.parse(state.check_model_read_at) : Number.NaN;
  if (!Number.isFinite(readAt) || readAt > now) return false;
  return now - readAt < WAITLIST_REUSE_MAX_DAYS * 24 * 60 * 60_000;
}

/** What to store after an AI read. Only a confirmation is stored; anything else clears the stored page. */
export function waitlistPageStateAfterRead(
  confirmed: boolean,
  pageHash: string,
  status: string,
  evidence: string,
  nowIso: string,
): Required<WaitlistPageState> {
  return confirmed
    ? { check_page_hash: pageHash, check_page_status: status, check_page_evidence: evidence || null, check_model_read_at: nowIso }
    : { check_page_hash: null, check_page_status: null, check_page_evidence: null, check_model_read_at: null };
}

/** The newest suggestion that a person rejected for a waitlist. Migration 0035 adds page_hash. */
export interface RejectedSuggestion {
  previous_status?: string | null;
  suggested_status?: string | null;
  page_hash?: string | null;
}

/**
 * True when a person already rejected this same change for this same page text:
 * the same recorded status, the same suggested status and the same page hash.
 * Rejections from before migration 0035 have no page hash and never match.
 */
export function wasRejectedForSamePage(
  rejected: RejectedSuggestion | null | undefined,
  pageHash: string,
  recordedStatus: string,
  detectedStatus: string,
): boolean {
  if (!rejected || !pageHash || !rejected.page_hash) return false;
  return rejected.page_hash === pageHash
    && rejected.previous_status === recordedStatus
    && rejected.suggested_status === detectedStatus;
}
