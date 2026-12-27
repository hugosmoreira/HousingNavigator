// Why a check failed, as short stable codes. Pure: no network, no database.
//
// Two different things can go wrong, and they must never be mixed up:
//   * ai_*   : OUR AI service failed (no credit, bad key, rate limit, outage).
//              This says nothing about the listing. It must not count against it.
//   * page_* : the PROVIDER'S page could not be read. This counts against the
//              listing, and after a few times it goes to "Check by hand".
//
// Only short fixed messages leave this file. API keys and provider error
// bodies are never stored or logged.

export const AI_SERVICE_REASONS = [
  'ai_no_credit',
  'ai_spend_limit',
  'ai_auth',
  'ai_model_not_found',
  'ai_rate_limited',
  'ai_unavailable',
] as const;
export type AiServiceReason = typeof AI_SERVICE_REASONS[number];

export const PAGE_FAILURE_REASONS = [
  'page_blocked',
  'page_not_found',
  'page_error',
  'page_timeout',
  'page_unreachable',
  'page_too_large',
  'page_unreadable',
  'no_source',
  'compare_failed',
] as const;
export type PageFailureReason = typeof PAGE_FAILURE_REASONS[number];

/** Plain-English text for every reason the checkers can record. Used by the admin pages and the health email. */
export const CHECK_REASON_LABELS: Record<string, string> = {
  ai_no_credit: 'The AI account has no credit.',
  ai_spend_limit: 'The AI account reached its monthly spending limit.',
  ai_auth: 'The AI key is missing or was not accepted.',
  ai_model_not_found: 'The AI model name was not accepted.',
  ai_rate_limited: 'The AI service limited our requests.',
  ai_unavailable: 'The AI service did not answer.',
  page_blocked: 'The website refused our request.',
  page_not_found: 'The page was not found.',
  page_error: 'The website answered with an error.',
  page_timeout: 'The website took too long to answer.',
  page_unreachable: 'The website could not be reached.',
  page_too_large: 'The page is too large to read.',
  page_unreadable: 'The page has too little readable text, or it asks for a robot check.',
  no_source: 'This listing has no source link.',
  compare_failed: 'The AI answer could not be used.',
  page_unchanged: 'The page did not change. No AI call was needed.',
  rejected_before: 'A person already rejected this change for the same page text.',
  quote_not_found: 'The AI answered, but its quote is not in the page text. The answer was not used.',
  auto_applied: 'The checker changed the status itself. Two reads, at least half a day apart, found the same change, and a second reader agreed.',
  second_reader_kept: 'The first reader found a change, but the second, stronger reader read the recorded status. Nothing was changed.',
  second_reader_unsure: 'The first reader found a change, but the second reader was not sure. Nothing was changed.',
  // Older log rows have no reason. They only have the action or outcome name.
  confirmed: 'The status was confirmed.',
  suggested: 'A possible status change was found.',
  uncertain: 'The page was read, but the result was not clear.',
  fetch_failed: 'The page could not be opened.',
  insufficient_content: 'The page has too little readable text.',
  classify_failed: 'The AI answer could not be used.',
  service_problem: 'The AI service had a problem.',
  unchanged: 'The page still matches the listing.',
  changed: 'The page differs from the listing.',
  unreadable: 'The page could not be read.',
  edit_conflict: 'The listing was edited during the check.',
};

export function checkReasonLabel(reason: string | null | undefined): string {
  if (!reason) return 'No reason was recorded.';
  return CHECK_REASON_LABELS[reason] ?? reason.replaceAll('_', ' ');
}

export function isAiServiceReason(value: unknown): value is AiServiceReason {
  return typeof value === 'string' && (AI_SERVICE_REASONS as readonly string[]).includes(value);
}

function withStatus(message: string, status: number | null): string {
  return status ? `${message.replace(/\.$/, '')} (HTTP ${status}).` : message;
}

/** Our AI service failed. Carries a stable reason and a short safe message, never the provider's error body. */
export class AiServiceError extends Error {
  reason: AiServiceReason;
  status: number | null;
  constructor(reason: AiServiceReason, status: number | null = null) {
    super(withStatus(CHECK_REASON_LABELS[reason], status));
    this.name = 'AiServiceError';
    this.reason = reason;
    this.status = status;
  }
}

/**
 * The log text for an AI answer that was not used because its quote is not in
 * the page text. It keeps the answer and the start of the quote, so a person
 * can see whether the AI or our page text was at fault.
 */
export function quoteNotFoundMessage(status: string, confidence: number, quote: string): string {
  const shortStatus = status.replace(/[^a-z_]/gi, '').slice(0, 20) || 'nothing';
  const shortQuote = quote.replace(/\s+/g, ' ').trim();
  const shown = shortQuote.length > 200 ? `${shortQuote.slice(0, 200)}...` : shortQuote;
  const amount = Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)).toFixed(2) : '0.00';
  return shown
    ? `The AI answered ${shortStatus} (confidence ${amount}), but its quote is not in the page text: "${shown}"`
    : `The AI answered ${shortStatus} (confidence ${amount}) and gave no quote.`;
}

/** The AI answered, but the answer could not be used (cut off, empty, or not valid JSON). Not a service problem. */
export class AiOutputError extends Error {
  constructor(message = 'The AI answer could not be used.') {
    super(message);
    this.name = 'AiOutputError';
  }
}

/**
 * Map an AI API failure to a service reason. Returns null for a failure that
 * belongs to one request (for example a page that is too long), because
 * stopping every check for that would block the whole queue.
 */
export function aiReasonFromHttp(
  status: number,
  errorType = '',
  errorCode = '',
  message = '',
): AiServiceReason | null {
  if (status === 402 || errorType === 'billing_error') return 'ai_no_credit';
  if (errorCode === 'enforced_spend_limit_reached') return 'ai_spend_limit';
  // An empty balance arrives as a plain 400 with no error code, so its text is the only signal.
  if (status === 400 && /credit balance/i.test(message)) return 'ai_no_credit';
  if (status === 401 || status === 403 || errorType === 'authentication_error' || errorType === 'permission_error') {
    return 'ai_auth';
  }
  if (status === 404 || errorType === 'not_found_error') return 'ai_model_not_found';
  if (status === 429 || errorType === 'rate_limit_error') return 'ai_rate_limited';
  if (status === 408 || status >= 500 || ['api_error', 'overloaded_error', 'timeout_error'].includes(errorType)) {
    return 'ai_unavailable';
  }
  return null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Build the error for a failed raw HTTP call to the AI API. `body` is the parsed JSON error body, if any. */
export function aiErrorFromResponse(status: number, body: unknown): Error {
  const error = (body as { error?: { type?: unknown; message?: unknown; details?: { error_code?: unknown } } } | null)?.error;
  const reason = aiReasonFromHttp(status, text(error?.type), text(error?.details?.error_code), text(error?.message));
  return reason ? new AiServiceError(reason, status) : new AiOutputError(`The AI service rejected this request (HTTP ${status}).`);
}

export interface AiServiceProblem {
  reason: AiServiceReason;
  message: string;
}

/**
 * Decide whether a thrown value is an AI service problem. Works for our own
 * AiServiceError and, by shape, for errors of the official SDK (status, type,
 * parsed error body). Anything else returns null.
 */
export function aiServiceProblem(failure: unknown): AiServiceProblem | null {
  if (!failure || typeof failure !== 'object') return null;
  const error = failure as {
    name?: unknown; reason?: unknown; status?: unknown; type?: unknown; message?: unknown;
    error?: { error?: { type?: unknown; message?: unknown; details?: { error_code?: unknown } } };
    constructor?: { name?: unknown };
  };
  if (error.name === 'AiServiceError' && isAiServiceReason(error.reason)) {
    return { reason: error.reason, message: text(error.message) || CHECK_REASON_LABELS[error.reason] };
  }
  const body = error.error?.error;
  if (typeof error.status === 'number') {
    const reason = aiReasonFromHttp(
      error.status,
      text(error.type) || text(body?.type),
      text(body?.details?.error_code),
      text(body?.message) || text(error.message),
    );
    return reason ? { reason, message: withStatus(CHECK_REASON_LABELS[reason], error.status) } : null;
  }
  // SDK connection and timeout errors have no HTTP status.
  const kind = `${text(error.constructor?.name)} ${text(error.name)}`;
  if (/APIConnection|ConnectionTimeout/.test(kind) || /^(Connection error|Request timed out)/.test(text(error.message))) {
    return { reason: 'ai_unavailable', message: CHECK_REASON_LABELS.ai_unavailable };
  }
  return null;
}

/**
 * A short message that is safe to store for a failed AI call that is not a
 * service problem. An SDK error with an HTTP status carries the provider's
 * error body in its message, so only the status is kept.
 */
export function safeAiFailureMessage(failure: unknown): string {
  const error = failure as { status?: unknown; message?: unknown } | null;
  if (typeof error?.status === 'number') return `The AI service rejected this request (HTTP ${error.status}).`;
  return (text(error?.message) || CHECK_REASON_LABELS.compare_failed).slice(0, 200);
}

export interface PageFailure {
  reason: PageFailureReason;
  message: string;
}

/**
 * Describe why a provider page could not be read or compared. The message is
 * safe to show: it never repeats DNS answers, addresses or response bodies.
 */
export function pageFailure(failure: unknown): PageFailure {
  const error = failure as { name?: unknown; message?: unknown } | null;
  const name = text(error?.name);
  const message = text(error?.message);
  const make = (reason: PageFailureReason, status: number | null = null): PageFailure => ({
    reason, message: withStatus(CHECK_REASON_LABELS[reason], status),
  });
  if (name === 'AiOutputError' || name === 'SyntaxError') return make('compare_failed');
  if (message === 'missing_source' || /no usable http/i.test(message)) return make('no_source');
  if (message === 'unreadable_source' || /page text too short/i.test(message)) return make('page_unreadable');
  if (name === 'TimeoutError' || name === 'AbortError' || /timed out|aborted/i.test(message)) return make('page_timeout');
  if (/page too large/i.test(message)) return make('page_too_large');
  const http = /^HTTP (\d{3})\b/.exec(message);
  if (http && !/redirect/i.test(message)) {
    const status = Number(http[1]);
    if ([401, 403, 406, 429, 451].includes(status)) return make('page_blocked', status);
    if (status === 404 || status === 410) return make('page_not_found', status);
    return make('page_error', status);
  }
  return make('page_unreachable');
}

/**
 * The result a resource check records when it could not finish.
 * An AI service problem gets its own status, with no retry delay for the listing.
 */
export function failedSourceCheck(failure: unknown, retryDelayMs: number, now = Date.now()): Record<string, unknown> {
  const service = aiServiceProblem(failure);
  if (service) return { status: 'service_problem', reason: service.reason, error: service.message };
  const page = pageFailure(failure);
  return {
    status: 'unreadable', reason: page.reason, error: page.message,
    retry_after: new Date(now + retryDelayMs).toISOString(),
  };
}
