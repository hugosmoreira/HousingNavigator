// When may the waitlist checker change a status by itself? Pure: no network, no database.
//
// Before migration 0037 every detected change waited for a person. Nobody
// looked for weeks, so the public status stayed wrong. Now a change is applied
// without a person when ALL of this is true:
//   * automatic changes are switched on (public.checker_automation),
//   * the AI's quote was found in the page text,
//   * the first reader's confidence is at least FIRST_READER_MIN_CONFIDENCE,
//   * a second read, at least half a day after the first, says the same,
//   * a person did not undo this same change in the last 30 days,
//   * a second, stronger reader (another model) reads the same page and finds
//     the same change, also with a quote and high confidence.
// Anything else stays a suggestion, as before. Nothing is ever applied on one read.
//
// Why the second reader: on 2026-12-26 and 2026-12-27 the first reader read
// "Waitlists Open: February 2, 2026 ... is now accepting ... preapplications"
// as closed, with confidence 0.95 and a quote that was on the page. Two reads
// and a quote do not stop a reader that is wrong the same way each day.
import { WAITLIST_STATUS_LABEL, type WaitlistStatus } from './waitlistTransitions.ts';
import { WAITLIST_TIME_ZONE } from './waitlistClassifierPrompt.ts';

/**
 * The second, stronger reader must be at least this sure. This is the limit
 * that decides whether a status changes.
 */
export const AUTO_APPLY_MIN_CONFIDENCE = 0.9;
/**
 * The first, low-cost reader only screens: a change it sees twice goes to the
 * second reader when its confidence is at least this. It is the same limit as
 * a confirmation. It was 0.9 while the first reader was claude-haiku-4-5,
 * which answered 0.95 for almost everything. claude-haiku-5-5 answers 0.70 to
 * 0.85 for a table row that plainly says "Closed" (seen 2026-12-27), so 0.9
 * would have stopped every automatic change.
 */
export const FIRST_READER_MIN_CONFIDENCE = 0.6;
/** The same change must be seen again at least this many hours after it was first seen. */
export const AUTO_APPLY_MIN_AGREE_HOURS = 12;
/** After a person sets the status back, the same change is not applied again for this many days. */
export const AUTO_APPLY_REVERT_MEMORY_DAYS = 30;
/** A suggestion that was not seen again for this many days is closed. */
export const SUGGESTION_EXPIRE_DAYS = 14;

/** The open suggestion for a waitlist, if there is one. */
export interface PendingSuggestion {
  id: string;
  previous_status?: string | null;
  suggested_status?: string | null;
  /** When the checker first saw this exact change (migration 0037). */
  agreeing_since?: string | null;
}

/** The newest change the checker applied by itself for a waitlist. */
export interface LastAutoChange {
  previous_status?: string | null;
  suggested_status?: string | null;
  reviewed_at?: string | null;
}

/** What the second reader answered. The quote is already checked against the page. */
export interface SecondReading {
  status: string;
  confidence: number;
  evidence: string;
  evidenceVerified: boolean;
}

export type SecondReaderVerdict = 'agrees' | 'keeps_recorded' | 'unsure';

/**
 * agrees: the second reader found the same change. Only then is it applied.
 * keeps_recorded: the second reader found the recorded status. The suggestion is rejected.
 * unsure: anything else, including no answer. Nothing changes and the suggestion waits.
 */
export function secondReaderVerdict(
  second: SecondReading | null | undefined,
  recorded: string,
  detected: string,
): SecondReaderVerdict {
  if (!second || !second.evidenceVerified || !second.evidence.trim()) return 'unsure';
  if (!(second.confidence >= AUTO_APPLY_MIN_CONFIDENCE)) return 'unsure';
  if (second.status === detected && detected !== recorded) return 'agrees';
  if (second.status === recorded) return 'keeps_recorded';
  return 'unsure';
}

export type AutoApplyDecision =
  | 'apply'
  | 'off'
  | 'unverified'
  | 'low_confidence'
  | 'wait_second_read'
  | 'reverted_by_person';

/**
 * When the checker first saw this exact change. A suggestion for a different
 * change (or none) starts the clock now.
 */
export function agreeingSince(
  pending: PendingSuggestion | null | undefined,
  recorded: string,
  detected: string,
  nowIso: string,
): string {
  if (pending && pending.previous_status === recorded && pending.suggested_status === detected
      && typeof pending.agreeing_since === 'string' && Number.isFinite(Date.parse(pending.agreeing_since))) {
    return pending.agreeing_since;
  }
  return nowIso;
}

/**
 * True when the newest automatic change was this same change, and the recorded
 * status is back to what it was before. Only a person can have done that.
 */
export function wasRevertedByPerson(
  lastAuto: LastAutoChange | null | undefined,
  recorded: string,
  detected: string,
  now = Date.now(),
): boolean {
  if (!lastAuto || lastAuto.previous_status !== recorded || lastAuto.suggested_status !== detected) return false;
  const at = lastAuto.reviewed_at ? Date.parse(lastAuto.reviewed_at) : Number.NaN;
  if (!Number.isFinite(at)) return true;
  return now - at < AUTO_APPLY_REVERT_MEMORY_DAYS * 24 * 60 * 60_000;
}

export function autoApplyDecision(input: {
  enabled: boolean;
  recorded: string;
  detected: string;
  confidence: number;
  evidence: string;
  evidenceVerified: boolean;
  /** From agreeingSince(). */
  agreeingSince: string;
  lastAuto?: LastAutoChange | null;
  now?: number;
}): AutoApplyDecision {
  const now = input.now ?? Date.now();
  if (!input.enabled) return 'off';
  if (!input.evidenceVerified || !input.evidence.trim()) return 'unverified';
  if (!(input.confidence >= FIRST_READER_MIN_CONFIDENCE)) return 'low_confidence';
  const since = Date.parse(input.agreeingSince);
  if (!Number.isFinite(since) || now - since < AUTO_APPLY_MIN_AGREE_HOURS * 60 * 60_000) return 'wait_second_read';
  if (wasRevertedByPerson(input.lastAuto, input.recorded, input.detected, now)) return 'reverted_by_person';
  return 'apply';
}

/**
 * The public note that replaces the old one when a status is changed
 * automatically. The old note described the old status, so it cannot stay.
 * It is kept in waitlist_status_suggestions.previous_public_notes.
 */
export function autoStatusNote(status: WaitlistStatus, evidence: string, now: Date = new Date()): string {
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone: WAITLIST_TIME_ZONE, year: 'numeric', month: 'long', day: 'numeric',
  }).format(now);
  const quote = evidence.replace(/\s+/g, ' ').trim();
  const short = quote.length > 280 ? `${quote.slice(0, 277).trimEnd()}...` : quote;
  return `An automatic check of the provider's page set this status to ${WAITLIST_STATUS_LABEL[status]} on ${date}. ` +
    `The page said: "${short}" Check the official page before you rely on this.`;
}

/** One line for the email that tells the admin what was changed. */
export function autoChangeLine(change: {
  name: string; previous: WaitlistStatus; next: WaitlistStatus; evidence: string; alertsFollowers: boolean;
}): string {
  const quote = change.evidence.replace(/\s+/g, ' ').trim().slice(0, 200);
  return `- ${change.name}: ${WAITLIST_STATUS_LABEL[change.previous]} to ${WAITLIST_STATUS_LABEL[change.next]}. ` +
    `The page said: "${quote}"` +
    (change.alertsFollowers ? ' People who follow this list get an alert email.' : '');
}
