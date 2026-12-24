import { describe, expect, it } from 'vitest';
import {
  AI_SERVICE_REASONS,
  AiOutputError,
  AiServiceError,
  CHECK_REASON_LABELS,
  PAGE_FAILURE_REASONS,
  aiErrorFromResponse,
  aiReasonFromHttp,
  aiServiceProblem,
  checkReasonLabel,
  failedSourceCheck,
  isAiServiceReason,
  pageFailure,
  safeAiFailureMessage,
} from '../../supabase/functions/_shared/checkFailureReasons.ts';

// The real answer the AI service gave during the incident (HTTP 400, no error code).
const NO_CREDIT_BODY = {
  type: 'error',
  error: {
    type: 'invalid_request_error',
    message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
  },
};

describe('AI service reasons', () => {
  it.each([
    [400, NO_CREDIT_BODY, 'ai_no_credit'],
    [402, { error: { type: 'billing_error', message: 'x' } }, 'ai_no_credit'],
    [429, { error: { type: 'rate_limit_error', message: 'x', details: { error_code: 'enforced_spend_limit_reached' } } }, 'ai_spend_limit'],
    [401, { error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 'ai_auth'],
    [403, { error: { type: 'permission_error', message: 'x' } }, 'ai_auth'],
    [404, { error: { type: 'not_found_error', message: 'model: nope' } }, 'ai_model_not_found'],
    [429, { error: { type: 'rate_limit_error', message: 'x' } }, 'ai_rate_limited'],
    [500, { error: { type: 'api_error', message: 'x' } }, 'ai_unavailable'],
    [504, null, 'ai_unavailable'],
    [529, { error: { type: 'overloaded_error', message: 'Overloaded' } }, 'ai_unavailable'],
  ])('maps HTTP %i to a stable reason', (status, body, reason) => {
    const error = aiErrorFromResponse(status, body);
    expect(error).toBeInstanceOf(AiServiceError);
    expect((error as AiServiceError).reason).toBe(reason);
    expect(aiServiceProblem(error)).toEqual({ reason, message: error.message });
  });

  it('keeps a failure of one request apart from a service problem', () => {
    // A page that is too long, or a request the API rejects, must not stop every other check.
    for (const [status, type] of [[400, 'invalid_request_error'], [413, 'request_too_large'], [422, '']] as const) {
      expect(aiReasonFromHttp(status, type, '', 'prompt is too long')).toBeNull();
      const error = aiErrorFromResponse(status, { error: { type, message: 'prompt is too long' } });
      expect(error).toBeInstanceOf(AiOutputError);
      expect(aiServiceProblem(error)).toBeNull();
    }
  });

  it('never repeats the provider error text or a key in its message', () => {
    const error = aiErrorFromResponse(401, { error: { type: 'authentication_error', message: 'invalid x-api-key sk-ant-secret-value' } });
    expect(error.message).toBe('The AI key is missing or was not accepted (HTTP 401).');
    expect(aiErrorFromResponse(400, NO_CREDIT_BODY).message).toBe('The AI account has no credit (HTTP 400).');
    expect(aiErrorFromResponse(400, { error: { type: 'invalid_request_error', message: 'secret detail' } }).message)
      .toBe('The AI service rejected this request (HTTP 400).');
  });

  it('recognizes errors thrown by the official SDK by their shape', () => {
    const sdk = (status: number, body: unknown, message = `${status} ${JSON.stringify(body)}`) =>
      Object.assign(new Error(message), { status, error: body });
    expect(aiServiceProblem(sdk(400, NO_CREDIT_BODY))).toEqual({ reason: 'ai_no_credit', message: 'The AI account has no credit (HTTP 400).' });
    expect(aiServiceProblem(sdk(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }))?.reason).toBe('ai_auth');
    expect(aiServiceProblem(sdk(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }))?.reason).toBe('ai_rate_limited');
    expect(aiServiceProblem(sdk(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }))?.reason).toBe('ai_unavailable');
    expect(aiServiceProblem(sdk(400, { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long' } }))).toBeNull();
    class APIConnectionTimeoutError extends Error {}
    expect(aiServiceProblem(new APIConnectionTimeoutError('Request timed out.'))?.reason).toBe('ai_unavailable');
    expect(aiServiceProblem(new Error('Connection error.'))?.reason).toBe('ai_unavailable');
  });

  it('does not call ordinary failures a service problem', () => {
    for (const failure of [null, undefined, 'text', new Error('classifier output truncated'), new SyntaxError('bad json'), { status: 'x' }]) {
      expect(aiServiceProblem(failure)).toBeNull();
    }
  });

  it('stores only a short safe message for other AI failures', () => {
    const sdk = Object.assign(new Error('400 {"type":"error","error":{"message":"long provider text"}}'), { status: 400 });
    expect(safeAiFailureMessage(sdk)).toBe('The AI service rejected this request (HTTP 400).');
    expect(safeAiFailureMessage(new Error('classifier output truncated'))).toBe('classifier output truncated');
    expect(safeAiFailureMessage(new Error('x'.repeat(900)))).toHaveLength(200);
    expect(safeAiFailureMessage(null)).toBe('The AI answer could not be used.');
  });
});

describe('page failure reasons', () => {
  it.each([
    ['HTTP 403', 'page_blocked', 'The website refused our request (HTTP 403).'],
    ['HTTP 429', 'page_blocked', 'The website refused our request (HTTP 429).'],
    ['HTTP 404', 'page_not_found', 'The page was not found (HTTP 404).'],
    ['HTTP 503', 'page_error', 'The website answered with an error (HTTP 503).'],
    ['page too large', 'page_too_large', 'The page is too large to read.'],
    ['The operation timed out', 'page_timeout', 'The website took too long to answer.'],
    ['unreadable_source', 'page_unreadable', 'The page has too little readable text, or it asks for a robot check.'],
    ['missing_source', 'no_source', 'This listing has no source link.'],
    ['too many redirects', 'page_unreachable', 'The website could not be reached.'],
    ['private address 10.0.0.4 for internal.example', 'page_unreachable', 'The website could not be reached.'],
  ])('describes "%s"', (message, reason, text) => {
    expect(pageFailure(new Error(message))).toEqual({ reason, message: text });
  });

  it('treats an unusable AI answer as a failed comparison of this listing', () => {
    expect(pageFailure(new AiOutputError()).reason).toBe('compare_failed');
    expect(pageFailure(new SyntaxError('Unexpected token')).reason).toBe('compare_failed');
    expect(pageFailure(Object.assign(new Error('x'), { name: 'TimeoutError' })).reason).toBe('page_timeout');
  });

  it('never repeats addresses or host names from the original error', () => {
    const { message } = pageFailure(new Error('DNS for secret-host.internal resolved to 10.1.2.3'));
    expect(message).not.toMatch(/secret-host|10\.1\.2\.3/);
  });
});

describe('the result a resource check records', () => {
  const now = Date.parse('2026-12-24T12:00:00.000Z');

  it('records an AI service problem without a retry delay', () => {
    expect(failedSourceCheck(new AiServiceError('ai_no_credit', 400), 3_600_000, now)).toEqual({
      status: 'service_problem', reason: 'ai_no_credit', error: 'The AI account has no credit (HTTP 400).',
    });
  });

  it('records a page failure as unreadable with a delayed retry', () => {
    expect(failedSourceCheck(new Error('HTTP 403'), 3_600_000, now)).toEqual({
      status: 'unreadable', reason: 'page_blocked', error: 'The website refused our request (HTTP 403).',
      retry_after: '2026-12-24T13:00:00.000Z',
    });
  });
});

describe('labels', () => {
  it('has plain text for every reason, and says clearly when the account has no credit', () => {
    for (const reason of [...AI_SERVICE_REASONS, ...PAGE_FAILURE_REASONS]) {
      expect(CHECK_REASON_LABELS[reason], reason).toMatch(/^[A-Z].*\.$/);
    }
    expect(checkReasonLabel('ai_no_credit')).toBe('The AI account has no credit.');
    expect(checkReasonLabel('something_new')).toBe('something new');
    expect(checkReasonLabel(null)).toBe('No reason was recorded.');
    expect(isAiServiceReason('ai_auth')).toBe(true);
    expect(isAiServiceReason('page_blocked')).toBe(false);
  });

  it('never calls a listing "verified"', () => {
    expect(Object.values(CHECK_REASON_LABELS).join(' ')).not.toMatch(/verif/i);
  });

  it('uses reason codes the database accepts', () => {
    for (const reason of [...AI_SERVICE_REASONS, ...PAGE_FAILURE_REASONS, 'page_unchanged']) {
      expect(reason).toMatch(/^[a-z][a-z_]{1,39}$/);
    }
    for (const reason of AI_SERVICE_REASONS) expect(reason).toMatch(/^ai_/);
  });
});
