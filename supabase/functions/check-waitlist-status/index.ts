// Supabase Edge Function — `check-waitlist-status`
//
// The automated half of the waitlist tracker (migration 0012). On a cron
// tick (or an admin's "check now"), it re-verifies waitlist statuses against
// each row's own source URL:
//
//   1. Pick the rows most overdue for a check (auto_check_enabled, published,
//      has a URL, last attempt > CHECK_INTERVAL_HOURS ago).
//   2. Fetch the page politely (honest User-Agent, 15s timeout, size cap).
//   3. Classify the text with Claude (structured output: status, confidence
//      0..1, and a verbatim evidence quote from the page).
//   4. Decide:
//        * detected == recorded  -> bump last_checked (freshness for free),
//          reset failure counter, supersede any stale pending suggestion.
//        * detected != recorded  -> upsert ONE pending row in
//          waitlist_status_suggestions. A person can approve it in
//          /admin/review (RPC in 0012).
//          A change that a person already rejected for the same page text
//          is not queued again (migration 0035).
//        * AUTOMATIC CHANGES (migration 0037): when automatic changes are on,
//          the quote was found on the page, the first reader is at least
//          fairly sure (it only screens), and a
//          second read at least half a day later says the same, the checker
//          asks a SECOND, STRONGER READER (CLAUDE_VERIFY_MODEL) to read the
//          same page. Only when it finds the same change does the checker
//          apply it, through the database function
//          auto_apply_waitlist_suggestion. When the second reader finds the
//          recorded status instead, the suggestion is rejected and
//          remembered. The rules are in _shared/waitlistAutoApply.ts.
//          Nothing is applied on one read, or by the first reader alone.
//          The status change fires the existing alert pipeline (0009/0010),
//          the same as an approval by a person.
//        * unsure / unreadable   -> log only.
//   5. Every attempt is recorded in waitlist_status_checks; consecutive
//      fetch failures increment waitlists.check_failures so broken URLs
//      surface in the admin UI.
//   6. Automatic changes on: email the admins what was changed (nothing to
//      do). Automatic changes off: email a review nudge for new suggestions.
//
// Security:
//   * Two callers: the DB cron function (x-internal-secret, compared in
//     constant time) or an admin JWT re-validated against admin_users.
//     Deployed with --no-verify-jwt, so this block is the only gate.
//   * The classifier only ever reads PUBLIC web pages the admin already
//     entered as source_url; nothing user-generated reaches the model.
//
// Failure modes:
//   * AI service problem (no credit, missing or bad key, rate limit, outage)
//     -> logged once as service_problem with an ai_* reason, the row goes
//     back in line (no failure count, no delay) and the rest of the run
//     stops. Scheduled runs then wait before trying again.
//   * Page fetch errors and unusable AI answers affect only that row's log entry.
//   * The function never edits waitlists.status directly — only last_checked
//     and health counters. A status changes only through a database function:
//     a person's approval, or auto_apply_waitlist_suggestion (0037), which
//     checks again under a row lock that the change still fits.
//
// Deploy:
//   supabase functions deploy check-waitlist-status --no-verify-jwt
//   supabase secrets set ANTHROPIC_API_KEY=...
//   supabase secrets set CLAUDE_MODEL=<model>                 # optional; default claude-haiku-5-5
//   supabase secrets set CLAUDE_VERIFY_MODEL=<model>          # optional; default claude-opus-5-6.
//     The second reader. It runs only when a change is about to be applied.
//   (INTERNAL_TRIGGER_SECRET, APP_URL, RESEND_* are shared with
//   send-waitlist-alert; see migration 0012 header for the Vault URL.)

// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference lib="deno.ns" />

// @ts-expect-error — `npm:` imports are Deno-only; bundled by supabase CLI.
import { createClient } from 'npm:@supabase/supabase-js@2';
// @ts-expect-error — `npm:` imports are Deno-only; bundled by supabase CLI.
import Anthropic from 'npm:@anthropic-ai/sdk';
// @ts-expect-error — Deno std http
import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { isMeaningfulUpgrade, type WaitlistStatus } from '../_shared/waitlistTransitions.ts';
import {
  agreeingSince,
  autoApplyDecision,
  secondReaderVerdict,
  autoChangeLine,
  autoStatusNote,
  SUGGESTION_EXPIRE_DAYS,
  type LastAutoChange,
  type PendingSuggestion,
} from '../_shared/waitlistAutoApply.ts';
import {
  buildAdminNudgePayloads,
  fetchPublicHttpText,
  verifyEvidenceQuote,
} from '../_shared/checkerSecurity.ts';
import {
  aiServiceProblem,
  CHECK_REASON_LABELS,
  pageFailure,
  quoteNotFoundMessage,
  safeAiFailureMessage,
  type AiServiceProblem,
} from '../_shared/checkFailureReasons.ts';
import { scheduledRunPause } from '../_shared/checkerHealth.ts';
import { waitlistPageText } from '../_shared/waitlistPageText.ts';
import {
  canReuseWaitlistConfirmation,
  waitlistPageHash,
  waitlistPageStateAfterRead,
  wasRejectedForSamePage,
  type RejectedSuggestion,
  type WaitlistPageState,
} from '../_shared/waitlistPageReuse.ts';
import {
  WAITLIST_CLASSIFIER_SYSTEM,
  waitlistClassifierMessage,
} from '../_shared/waitlistClassifierPrompt.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface CheckableWaitlist extends WaitlistPageState {
  id: string;
  housing_authority: string;
  program_name: string | null;
  status: WaitlistStatus;
  source_url: string | null;
  application_link: string | null;
  check_failures: number;
  last_auto_check_at: string | null;
}

interface Classification {
  status: WaitlistStatus;
  confidence: number;
  evidence: string;
  evidenceVerified: boolean;
  /** What the AI answered when its quote was not found in the page text. Recorded, never acted on. */
  discarded?: { status: string; confidence: number; quote: string };
}

type CheckAction =
  | 'confirmed'
  | 'suggested'
  | 'uncertain'
  | 'insufficient_content'
  | 'fetch_failed'
  | 'classify_failed'
  | 'service_problem';

// One run of the function. When our AI service fails, the reason is kept here
// so that no other row in the run calls the AI.
interface RunState {
  serviceReason: string | null;
  /** Automatic changes are switched on (public.checker_automation, migration 0037). */
  autoApply: boolean;
  /** The stronger model that must agree before a status is changed. */
  verifyModel: string;
}

// Tunables. Confidence gates are deliberately conservative: a wrong "open"
// suggestion wastes admin attention, so unsure results are logged, not queued.
const CHECK_INTERVAL_HOURS = 20; // each row re-checked roughly daily
const BATCH_SIZE = Number(Deno.env.get('CHECK_BATCH_SIZE') ?? '10');
const FETCH_TIMEOUT_MS = 15_000;
const MAX_PAGE_CHARS = 12_000; // ~3k tokens of page text for the classifier
const MIN_PAGE_CHARS = 300; // below this the page is likely JS-rendered
const CONFIRM_MIN_CONFIDENCE = 0.6;
const SUGGEST_MIN_CONFIDENCE = 0.5;
const CONCURRENCY = 3;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-client-info, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...CORS_HEADERS },
  });
}

// Constant-time secret comparison (same rationale as send-waitlist-alert).
async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

async function fetchPageText(url: string, appUrl: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const { text } = await fetchPublicHttpText(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': `HousingNavigatorStatusBot/1.0 (+${appUrl}; automated waitlist status verification)`,
        'Accept': 'text/html,application/xhtml+xml',
      },
    });
    // HTML to text: _shared/waitlistPageText.ts.
    return waitlistPageText(text).slice(0, MAX_PAGE_CHARS);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Classification via the Claude API (structured output)
// ---------------------------------------------------------------------------

const CLASSIFICATION_SCHEMA = {
  type: 'object',
  properties: {
    status: {
      type: 'string',
      enum: ['open', 'closed', 'limited', 'unknown'],
      description:
        'open = new applications are accepted today; closed = not accepted today; ' +
        'limited = accepted today only from some people or for part of the list; ' +
        'unknown = the page does not say.',
    },
    confidence: {
      type: 'number',
      description:
        'How certain the page supports the status, from 0 (guess) to 1 ' +
        '(the page states it explicitly).',
    },
    evidence: {
      type: 'string',
      description:
        'Verbatim quote from the page text that supports the status. ' +
        'Empty string if there is no supporting text.',
    },
  },
  required: ['status', 'confidence', 'evidence'],
  additionalProperties: false,
} as const;

// `secondReader` is the stronger model that reads a page again before a status
// is changed. Same instructions and same question, so its answer is its own
// reading and not an opinion about the first answer. It gets more room and is
// told to think harder; it runs a few times a week at most.
async function classifyPage(
  anthropic: Anthropic,
  model: string,
  wl: CheckableWaitlist,
  pageText: string,
  secondReader = false,
): Promise<Classification> {
  const response = await anthropic.messages.create({
    model,
    // Room for the short JSON answer plus the thinking that current models do by default.
    max_tokens: secondReader ? 16000 : 4096,
    // The instructions, and today's date in the message: _shared/waitlistClassifierPrompt.ts.
    system: WAITLIST_CLASSIFIER_SYSTEM,
    messages: [{ role: 'user', content: waitlistClassifierMessage(wl, pageText) }],
    output_config: {
      ...(secondReader ? { effort: 'high' } : {}),
      format: { type: 'json_schema', schema: CLASSIFICATION_SCHEMA },
    },
  });

  if (response.stop_reason === 'refusal') {
    throw new Error('classifier refused the request');
  }
  if (response.stop_reason === 'schema_enforcement_failed') {
    throw new Error('classifier answer did not match the schema');
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error('classifier output truncated');
  }
  const textBlock = response.content.find(
    (b: { type: string }) => b.type === 'text',
  ) as { text: string } | undefined;
  if (!textBlock) {
    throw new Error('classifier returned no text block');
  }
  const parsed = JSON.parse(textBlock.text) as Omit<Classification, 'evidenceVerified'>;
  const evidence = verifyEvidenceQuote(pageText, String(parsed.evidence ?? ''));
  if (parsed.status !== 'unknown' && !evidence) {
    // The quote is not on the page, so the answer is not used. It is kept for
    // the log, so a person can see what happened.
    return {
      status: 'unknown', confidence: 0, evidence: '', evidenceVerified: false,
      discarded: {
        status: String(parsed.status),
        confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0)),
        quote: String(parsed.evidence ?? ''),
      },
    };
  }
  return {
    status: parsed.status,
    confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0)),
    evidence: evidence ?? '',
    evidenceVerified: evidence !== null,
  };
}

// ---------------------------------------------------------------------------
// Per-waitlist check
// ---------------------------------------------------------------------------

interface AppliedChange {
  name: string;
  previous: WaitlistStatus;
  next: WaitlistStatus;
  evidence: string;
  alertsFollowers: boolean;
}

interface CheckOutcome {
  waitlistId: string;
  action: CheckAction;
  newSuggestion: boolean;
  /** Set when the checker changed the status itself. The log action stays 'suggested'. */
  applied?: AppliedChange;
}

async function checkOne(
  admin: ReturnType<typeof createClient>,
  anthropic: Anthropic | null,
  model: string,
  appUrl: string,
  wl: CheckableWaitlist,
  run: RunState,
): Promise<CheckOutcome> {
  const url = wl.source_url ?? wl.application_link;
  const now = new Date().toISOString();

  // Every attempt moves the scheduling cursor, so a failing row cannot
  // monopolize the batch day after day.
  await admin.from('waitlists').update({ last_auto_check_at: now }).eq('id', wl.id);

  async function log(
    action: CheckAction,
    extra: Partial<{
      detected_status: WaitlistStatus;
      confidence: number;
      evidence: string;
      evidence_verified: boolean;
      error: string;
      reason: string;
    }> = {},
  ) {
    const { error } = await admin.from('waitlist_status_checks').insert({
      waitlist_id: wl.id,
      checked_url: url,
      action,
      ...extra,
    });
    if (error) {
      console.error(`[check-waitlist-status] log insert failed for ${wl.id}: ${error.message}`);
    }
  }

  if (!url) {
    await log('fetch_failed', { error: 'no usable http(s) source_url or application_link', reason: 'no_source' });
    return { waitlistId: wl.id, action: 'fetch_failed', newSuggestion: false };
  }

  // ---- Fetch --------------------------------------------------------------
  let pageText: string;
  try {
    pageText = await fetchPageText(url, appUrl);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await log('fetch_failed', { error: message, reason: pageFailure(err).reason });
    await admin
      .from('waitlists')
      .update({ check_failures: wl.check_failures + 1 })
      .eq('id', wl.id);
    return { waitlistId: wl.id, action: 'fetch_failed', newSuggestion: false };
  }

  if (pageText.length < MIN_PAGE_CHARS) {
    await log('insufficient_content', {
      error: `page text too short (${pageText.length} chars); likely rendered client-side`,
      reason: 'page_unreadable',
    });
    return { waitlistId: wl.id, action: 'insufficient_content', newSuggestion: false };
  }

  // Our AI service failed, or already failed for another row in this run. That
  // says nothing about this waitlist: put the row back in line (no failure
  // count, no delay) and let the run stop. Only a real failure is logged.
  async function serviceProblem(problem: AiServiceProblem | null): Promise<CheckOutcome> {
    await admin
      .from('waitlists')
      .update({ last_auto_check_at: wl.last_auto_check_at })
      .eq('id', wl.id);
    if (problem) {
      run.serviceReason = problem.reason;
      await log('service_problem', { reason: problem.reason, error: problem.message });
    }
    return { waitlistId: wl.id, action: 'service_problem', newSuggestion: false };
  }

  // ---- Unchanged page: confirm again without the AI -------------------------
  // Same page text, same recorded status, and an AI read in the last 7 days
  // (see _shared/waitlistPageReuse.ts).
  const pageHash = await waitlistPageHash(wl, pageText);
  const reused = canReuseWaitlistConfirmation(wl, pageHash, wl.status);

  // ---- Classify -----------------------------------------------------------
  let result: Classification;
  if (reused) {
    const evidence = wl.check_page_evidence ?? '';
    result = { status: wl.status, confidence: 1, evidence, evidenceVerified: evidence !== '' };
  } else {
    if (run.serviceReason) return serviceProblem(null);
    if (!anthropic) {
      return serviceProblem({ reason: 'ai_auth', message: CHECK_REASON_LABELS.ai_auth });
    }
    try {
      result = await classifyPage(anthropic, model, wl, pageText);
    } catch (err) {
      const problem = aiServiceProblem(err);
      if (problem) return serviceProblem(problem);
      // Never the provider's error body: only a short safe message is stored.
      await log('classify_failed', { error: safeAiFailureMessage(err), reason: 'compare_failed' });
      return { waitlistId: wl.id, action: 'classify_failed', newSuggestion: false };
    }
  }

  const detected = result.status;
  const shared = reused
    ? {
        detected_status: detected,
        evidence: result.evidence,
        evidence_verified: result.evidenceVerified,
        reason: 'page_unchanged',
      }
    : {
        detected_status: detected,
        confidence: result.confidence,
        evidence: result.evidence,
        evidence_verified: result.evidenceVerified,
        ...(result.discarded
          ? {
              reason: 'quote_not_found',
              error: quoteNotFoundMessage(result.discarded.status, result.discarded.confidence, result.discarded.quote),
            }
          : {}),
      };

  // The URL works and the page was readable — clear the failure counter.
  // A result that is not a confirmation also forgets the stored page, so the
  // next check asks the AI again.
  const clearFailures = {
    ...(wl.check_failures > 0 ? { check_failures: 0 } : {}),
    ...(wl.check_page_hash ? waitlistPageStateAfterRead(false, pageHash, detected, '', now) : {}),
  };

  // Before migration 0037 the column agreeing_since does not exist, so it is
  // only asked for when automatic changes are on.
  const { data: pendingRow } = await admin
    .from('waitlist_status_suggestions')
    .select(run.autoApply ? 'id, previous_status, suggested_status, agreeing_since' : 'id')
    .eq('waitlist_id', wl.id)
    .eq('status', 'pending')
    .maybeSingle();
  const pending = pendingRow as PendingSuggestion | null;

  // ---- Same status: confirm freshness ---------------------------------
  if (detected === wl.status && result.confidence >= CONFIRM_MIN_CONFIDENCE) {
    await admin
      .from('waitlists')
      .update({
        last_checked: now.slice(0, 10),
        ...(wl.check_failures > 0 ? { check_failures: 0 } : {}),
        // Remember the page the AI confirmed. A reused confirmation keeps the date of that AI read.
        ...(reused ? {} : waitlistPageStateAfterRead(true, pageHash, detected, result.evidence, now)),
      })
      .eq('id', wl.id);
    if (pending) {
      // A previous detection is stale — the page reads as the recorded
      // status again, so pull it out of the review queue.
      await admin
        .from('waitlist_status_suggestions')
        .update({ status: 'superseded', updated_at: now })
        .eq('id', pending.id);
    }
    await log('confirmed', shared);
    return { waitlistId: wl.id, action: 'confirmed', newSuggestion: false };
  }

  // ---- Different status: queue for review ------------------------------
  // 'unknown' is never suggested: replacing a real status with "we could
  // not tell" is not an actionable review item.
  if (
    detected !== wl.status &&
    detected !== 'unknown' &&
    result.confidence >= SUGGEST_MIN_CONFIDENCE
  ) {
    // A person already said no to this same change for this same page text.
    // Asking again only fills the review queue: log it and move on. When the
    // page text or the recorded status changes, the change is suggested again.
    if (!pending) {
      const { data: rejected } = await admin
        .from('waitlist_status_suggestions')
        .select('previous_status, suggested_status, page_hash')
        .eq('waitlist_id', wl.id)
        .eq('status', 'rejected')
        .order('reviewed_at', { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();
      if (wasRejectedForSamePage(rejected as RejectedSuggestion | null, pageHash, wl.status, detected)) {
        if (Object.keys(clearFailures).length > 0) {
          await admin.from('waitlists').update(clearFailures).eq('id', wl.id);
        }
        await log('uncertain', { ...shared, reason: 'rejected_before' });
        return { waitlistId: wl.id, action: 'uncertain', newSuggestion: false };
      }
    }
    // When the checker first saw this exact change. Only written when automatic
    // changes are on, so the function still works before migration 0037.
    const since = agreeingSince(pending, wl.status, detected, now);
    const sinceColumn = run.autoApply ? { agreeing_since: since } : {};
    if (pending) {
      await admin
        .from('waitlist_status_suggestions')
        .update({
          previous_status: wl.status,
          suggested_status: detected,
          confidence: result.confidence,
          evidence: result.evidence,
          evidence_verified: result.evidenceVerified,
          checked_url: url,
          page_hash: pageHash,
          updated_at: now,
          ...sinceColumn,
        })
        .eq('id', pending.id);
    } else {
      const { error } = await admin.from('waitlist_status_suggestions').insert({
        waitlist_id: wl.id,
        previous_status: wl.status,
        suggested_status: detected,
        confidence: result.confidence,
        evidence: result.evidence,
        evidence_verified: result.evidenceVerified,
        checked_url: url,
        page_hash: pageHash,
        ...sinceColumn,
      });
      if (error) {
        console.error(
          `[check-waitlist-status] suggestion insert failed for ${wl.id}: ${error.message}`,
        );
      }
    }

    // ---- Automatic change (migration 0037) ------------------------------
    // Only for a suggestion that already existed: the first read never applies.
    const decisionInput = {
      enabled: run.autoApply && !!pending,
      recorded: wl.status,
      detected,
      confidence: result.confidence,
      evidence: result.evidence,
      evidenceVerified: result.evidenceVerified,
      agreeingSince: since,
    };
    if (pending && autoApplyDecision(decisionInput) === 'apply') {
      // Did a person set the status back after the checker made this same change?
      const { data: lastAuto } = await admin
        .from('waitlist_status_suggestions')
        .select('previous_status, suggested_status, reviewed_at')
        .eq('waitlist_id', wl.id)
        .eq('status', 'approved')
        .eq('auto_applied', true)
        .order('reviewed_at', { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();
      if (autoApplyDecision({ ...decisionInput, lastAuto: lastAuto as LastAutoChange | null }) === 'apply') {
        // ---- Second reader ------------------------------------------------
        // The first reader can be wrong twice in a row: in December 2026 it
        // read "Waitlists Open: February 2, 2026" as closed on two days. So a
        // stronger model reads the same page before anything changes. Any
        // failure here means "not sure", and nothing is applied.
        let second: Classification | null = null;
        let secondError = '';
        if (anthropic) {
          try {
            second = await classifyPage(anthropic, run.verifyModel, wl, pageText, true);
          } catch (err) {
            secondError = safeAiFailureMessage(err);
          }
        } else {
          secondError = CHECK_REASON_LABELS.ai_auth;
        }
        const verdict = secondReaderVerdict(second, wl.status, detected);

        if (verdict === 'keeps_recorded' && second) {
          // The stronger reader says the recorded status is right. That is a
          // confirmation, and the suggestion is rejected with its page hash, so
          // the same page text is not suggested again (migration 0035).
          await admin
            .from('waitlist_status_suggestions')
            .update({ status: 'rejected', reviewed_at: now, updated_at: now, page_hash: pageHash })
            .eq('id', pending.id);
          await admin
            .from('waitlists')
            .update({
              last_checked: now.slice(0, 10),
              ...(wl.check_failures > 0 ? { check_failures: 0 } : {}),
              ...waitlistPageStateAfterRead(true, pageHash, wl.status, second.evidence, now),
            })
            .eq('id', wl.id);
          await log('confirmed', {
            detected_status: wl.status,
            confidence: second.confidence,
            evidence: second.evidence,
            evidence_verified: true,
            reason: 'second_reader_kept',
            error: `The first reader said ${detected}. The second reader read the page as ${wl.status}. Nothing was changed.`,
          });
          return { waitlistId: wl.id, action: 'confirmed', newSuggestion: false };
        }

        if (verdict !== 'agrees' || !second) {
          if (Object.keys(clearFailures).length > 0) {
            await admin.from('waitlists').update(clearFailures).eq('id', wl.id);
          }
          await log('suggested', {
            ...shared,
            reason: 'second_reader_unsure',
            error: secondError
              ? `The second reader could not be asked: ${secondError}`
              : `The second reader answered ${second?.status ?? 'nothing'} (confidence ${second?.confidence ?? 0}). Nothing was changed.`,
          });
          return { waitlistId: wl.id, action: 'suggested', newSuggestion: false };
        }

        let outcome: unknown = null;
        try {
          const { data, error } = await admin.rpc('auto_apply_waitlist_suggestion', {
            p_suggestion_id: pending.id,
            p_note: autoStatusNote(detected, second.evidence),
          });
          if (error) {
            console.error(`[check-waitlist-status] automatic change failed for ${wl.id}: ${error.message}`);
          } else {
            outcome = data;
          }
        } catch (err) {
          console.error(
            `[check-waitlist-status] automatic change failed for ${wl.id}: ${err instanceof Error ? err.message : err}`,
          );
        }
        if (outcome === 'applied') {
          // The page now agrees with the recorded status: remember it, so the
          // next check of an unchanged page needs no AI call.
          await admin
            .from('waitlists')
            .update({
              ...(wl.check_failures > 0 ? { check_failures: 0 } : {}),
              ...waitlistPageStateAfterRead(true, pageHash, detected, second.evidence, now),
            })
            .eq('id', wl.id);
          await log('suggested', { ...shared, reason: 'auto_applied' });
          return {
            waitlistId: wl.id,
            action: 'suggested',
            newSuggestion: false,
            applied: {
              name: wl.program_name ? `${wl.housing_authority}, ${wl.program_name}` : wl.housing_authority,
              previous: wl.status,
              next: detected,
              evidence: second.evidence,
              alertsFollowers: isMeaningfulUpgrade(wl.status, detected),
            },
          };
        }
      }
    }

    if (Object.keys(clearFailures).length > 0) {
      await admin.from('waitlists').update(clearFailures).eq('id', wl.id);
    }
    await log('suggested', shared);
    return { waitlistId: wl.id, action: 'suggested', newSuggestion: !pending };
  }

  // ---- Unsure: log only -------------------------------------------------
  if (Object.keys(clearFailures).length > 0) {
    await admin.from('waitlists').update(clearFailures).eq('id', wl.id);
  }
  await log('uncertain', shared);
  return { waitlistId: wl.id, action: 'uncertain', newSuggestion: false };
}

// ---------------------------------------------------------------------------
// Admin nudge email (best effort — a failure here never fails the run)
// ---------------------------------------------------------------------------

async function notifyAdmins(
  admin: ReturnType<typeof createClient>,
  appUrl: string,
  newSuggestionCount: number,
  applied: AppliedChange[] = [],
): Promise<void> {
  const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');
  const RESEND_FROM = Deno.env.get('RESEND_FROM') ?? 'Housing Navigator <onboarding@resend.dev>';
  if (!RESEND_API_KEY) return;

  const { data: adminRows } = await admin.from('admin_users').select('user_id');
  const ids = (adminRows ?? []).map((r: { user_id: string }) => r.user_id);
  if (ids.length === 0) return;
  const { data: profiles } = await admin
    .from('profiles')
    .select('email')
    .in('id', ids);
  const emails = (profiles ?? [])
    .map((p: { email: string | null }) => p.email)
    .filter((e: string | null): e is string => !!e);
  if (emails.length === 0) return;

  const reviewUrl = `${appUrl.replace(/\/+$/, '')}/admin/review`;
  const noun = newSuggestionCount === 1 ? 'change' : 'changes';
  const sharedPayload = applied.length > 0
    ? {
        from: RESEND_FROM,
        subject: applied.length === 1
          ? 'Housing Navigator: 1 waitlist status was updated automatically'
          : `Housing Navigator: ${applied.length} waitlist statuses were updated automatically`,
        text: [
          'The checker read the provider pages twice, at least half a day apart.',
          'A second, stronger reader read them again and agreed. The site is updated.',
          'You do not need to do anything.',
          '',
          ...applied.map(autoChangeLine),
          '',
          'If a change is wrong, set the status back on the waitlist in the admin.',
          'The checker will not make the same change again for 30 days.',
          '',
          reviewUrl,
        ].join('\n'),
      }
    : {
        from: RESEND_FROM,
        subject: `Housing Navigator: ${newSuggestionCount} waitlist status ${noun} detected`,
        text: [
          `The automated status checker detected ${newSuggestionCount} possible waitlist status ${noun}.`,
          '',
          'Nothing has been published and no subscriber has been emailed —',
          'each change is waiting for your one-click review:',
          '',
          reviewUrl,
        ].join('\n'),
      };
  const payloads = buildAdminNudgePayloads(emails, sharedPayload);
  const results = await Promise.allSettled(
    payloads.map(async (payload) => {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'authorization': `Bearer ${RESEND_API_KEY}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error(`Resend HTTP ${response.status}`);
    }),
  );
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error(`[check-waitlist-status] admin nudge email failed: ${result.reason}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return json({ error: 'method not allowed' }, 405);
  }

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
  const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const APP_URL = Deno.env.get('APP_URL') ?? 'https://housing-navigator.local';
  const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY');
  // The default is the low-cost model. Production sets CLAUDE_MODEL itself.
  const CLAUDE_MODEL = Deno.env.get('CLAUDE_MODEL') ?? 'claude-haiku-5-5';
  // The second reader: the strongest model, used only when a status is about to change.
  const CLAUDE_VERIFY_MODEL = Deno.env.get('CLAUDE_VERIFY_MODEL') ?? 'claude-opus-5-6';

  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return json({ error: 'server misconfigured (missing supabase env)' }, 500);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // ---- AuthN / AuthZ: internal secret (cron) or admin JWT (check now) ----
  const INTERNAL_TRIGGER_SECRET = Deno.env.get('INTERNAL_TRIGGER_SECRET');
  const headerSecret = req.headers.get('x-internal-secret');
  const isInternal =
    !!INTERNAL_TRIGGER_SECRET &&
    !!headerSecret &&
    (await timingSafeEqual(headerSecret, INTERNAL_TRIGGER_SECRET));

  if (!isInternal) {
    const authz = req.headers.get('authorization') ?? '';
    const token = authz.replace(/^Bearer\s+/i, '').trim();
    if (!token) return json({ error: 'missing bearer token' }, 401);

    // Validate the JWT explicitly. `getUser()` without an argument resolves
    // the session from client-side storage — an edge function has none, so
    // supabase-js rejects with "Auth session missing" before ever asking the
    // auth server. Passing the token forces a real server-side check.
    const { data: userData, error: userErr } = await admin.auth.getUser(token);
    if (userErr || !userData?.user) {
      return json({ error: 'unauthorized' }, 401);
    }
    const { data: adminRow, error: adminErr } = await admin
      .from('admin_users')
      .select('user_id')
      .eq('user_id', userData.user.id)
      .maybeSingle();
    if (adminErr) return json({ error: 'admin lookup failed' }, 500);
    if (!adminRow) return json({ error: 'not admin' }, 403);
  }

  // ---- Pick the work ------------------------------------------------------
  let body: { waitlist_id?: string } = {};
  try {
    body = await req.json();
  } catch {
    // empty body is fine — cron sends {source: 'cron'}
  }

  const columns =
    'id, housing_authority, program_name, status, source_url, application_link, check_failures, ' +
    'last_auto_check_at, check_page_hash, check_page_status, check_page_evidence, check_model_read_at';

  let targets: CheckableWaitlist[] = [];
  if (body.waitlist_id) {
    // Admin "check now": one row, due-window ignored.
    const { data, error } = await admin
      .from('waitlists')
      .select(columns)
      .eq('id', body.waitlist_id)
      .maybeSingle();
    if (error) return json({ error: 'waitlist lookup failed' }, 500);
    if (!data) return json({ error: 'waitlist not found' }, 404);
    targets = [data as CheckableWaitlist];
  } else {
    // After an AI service problem (for example no credit), scheduled runs wait
    // before they try again. An admin's own run is never held back.
    const paused = isInternal ? await scheduledRunPause(admin) : null;
    if (paused) return json({ checked: 0, paused, message: 'waiting after an AI service problem' });
    const cutoff = new Date(Date.now() - CHECK_INTERVAL_HOURS * 3600 * 1000).toISOString();
    const { data, error } = await admin
      .from('waitlists')
      .select(columns)
      .eq('auto_check_enabled', true)
      .eq('published', true)
      .or(`last_auto_check_at.is.null,last_auto_check_at.lt.${cutoff}`)
      .order('last_auto_check_at', { ascending: true, nullsFirst: true })
      .limit(BATCH_SIZE);
    if (error) return json({ error: 'waitlist batch lookup failed' }, 500);
    targets = (data ?? []) as CheckableWaitlist[];
  }

  if (targets.length === 0) {
    return json({ checked: 0, message: 'nothing due' });
  }

  const anthropic = ANTHROPIC_API_KEY ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null;

  // Automatic changes (migration 0037). No row, or any error, means "off":
  // before the migration the table does not exist, and then every change
  // waits for a person, as before.
  let autoApply = false;
  try {
    const { data: automation, error: automationError } = await admin
      .from('checker_automation')
      .select('waitlist_auto_apply')
      .maybeSingle();
    autoApply = !automationError
      && (automation as { waitlist_auto_apply?: unknown } | null)?.waitlist_auto_apply === true;
  } catch {
    autoApply = false;
  }
  // A suggestion that was not seen again for two weeks is closed, so nothing
  // waits forever. Only on scheduled runs, and never a reason to fail.
  if (autoApply && isInternal) {
    try {
      await admin.rpc('expire_stale_waitlist_suggestions', { p_days: SUGGESTION_EXPIRE_DAYS });
    } catch {
      // ignored
    }
  }

  // ---- Run with small concurrency so one slow site can't eat the batch ----
  // The first row goes alone. If our AI service fails, the rest of the run is
  // skipped, so an outage costs one failed call and not one per waitlist.
  const run: RunState = { serviceReason: null, autoApply, verifyModel: CLAUDE_VERIFY_MODEL };
  const outcomes: CheckOutcome[] = [];
  for (let i = 0; i < targets.length && !run.serviceReason; ) {
    const chunk = targets.slice(i, i + (i === 0 ? 1 : CONCURRENCY));
    i += chunk.length;
    const results = await Promise.all(
      chunk.map((wl) =>
        checkOne(admin, anthropic, CLAUDE_MODEL, APP_URL, wl, run).catch((err) => {
          console.error(
            `[check-waitlist-status] unexpected failure for ${wl.id}: ${err instanceof Error ? err.message : err}`,
          );
          return { waitlistId: wl.id, action: 'classify_failed' as CheckAction, newSuggestion: false };
        }),
      ),
    );
    outcomes.push(...results);
  }

  const summary = {
    checked: outcomes.length,
    confirmed: outcomes.filter((o) => o.action === 'confirmed').length,
    suggested: outcomes.filter((o) => o.action === 'suggested' && !o.applied).length,
    applied: outcomes.filter((o) => o.applied).length,
    uncertain: outcomes.filter((o) => o.action === 'uncertain').length,
    failed: outcomes.filter(
      (o) => o.action === 'fetch_failed' || o.action === 'classify_failed',
    ).length,
    insufficient_content: outcomes.filter((o) => o.action === 'insufficient_content').length,
    service_problem: outcomes.filter((o) => o.action === 'service_problem').length,
    service_reason: run.serviceReason,
    outcomes,
  };

  // Automatic changes on: one email that says what was changed, and no review
  // nudge. Off: the review nudge, as before.
  const appliedChanges = outcomes.flatMap((o) => (o.applied ? [o.applied] : []));
  const newSuggestions = outcomes.filter((o) => o.newSuggestion).length;
  if (appliedChanges.length > 0) {
    await notifyAdmins(admin, APP_URL, 0, appliedChanges);
  } else if (newSuggestions > 0 && !autoApply) {
    await notifyAdmins(admin, APP_URL, newSuggestions);
  }

  return json(summary);
});
