// Supabase Edge Function: `checker-health`
//
// Runs once a day (pg_cron -> public.invoke_checker_health(), migration 0032).
// It reads public.checker_health_report() and sends ONE plain email, only when
// something is wrong. What counts as wrong is decided in
// ../_shared/checkerHealth.ts (thresholds at the top of that file).
//
// Caller: only the database schedule, with the x-internal-secret header.
// There is no browser caller, so there are no CORS headers and no admin path.
// The admin dashboard reads the same report through public.admin_checker_health().
//
// Secrets (function secrets, never in the repository):
//   INTERNAL_TRIGGER_SECRET  shared with the two checkers (already set)
//   RESEND_API_KEY, RESEND_FROM, APP_URL  shared with send-waitlist-alert
//   ADMIN_ALERT_EMAIL        who receives the alert
// If ADMIN_ALERT_EMAIL, RESEND_API_KEY or RESEND_FROM is missing, the function
// logs a warning and sends nothing. No address is written in this file.
//
// Deploy: supabase functions deploy checker-health --no-verify-jwt
/// <reference lib="deno.ns" />
// @ts-expect-error Deno resolves npm specifiers.
import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  buildCheckerHealthEmail, evaluateCheckerHealth, HEALTH_WINDOW_HOURS, type CheckerHealthReport,
} from '../_shared/checkerHealth.ts';
import { timingSafeEqual } from '../_shared/internalSecret.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});
const ONE_ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

Deno.serve(async (request: Request) => {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const internalSecret = Deno.env.get('INTERNAL_TRIGGER_SECRET');
  if (!url || !serviceKey || !internalSecret) return json({ error: 'Health check is not configured.' }, 503);
  const headerSecret = request.headers.get('x-internal-secret');
  if (!headerSecret || !(await timingSafeEqual(headerSecret, internalSecret))) {
    return json({ error: 'Not allowed.' }, 401);
  }
  let test = false;
  try {
    test = (await request.json())?.test === true;
  } catch {
    // An empty body is a normal scheduled run.
  }

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await admin.rpc('checker_health_report', { p_hours: HEALTH_WINDOW_HOURS });
  if (error || !data || typeof data !== 'object') {
    console.error('[checker-health] could not read the health report');
    return json({ error: 'Could not read checker health.' }, 500);
  }
  const report = data as CheckerHealthReport;
  const problems = evaluateCheckerHealth(report);
  const codes = problems.map((problem) => problem.code);
  const healthy = problems.length === 0;
  if (healthy && !test) return json({ healthy, emailed: false, problems: codes });

  const to = (Deno.env.get('ADMIN_ALERT_EMAIL') ?? '').trim();
  const resendKey = Deno.env.get('RESEND_API_KEY');
  const from = (Deno.env.get('RESEND_FROM') ?? '').trim();
  if (!ONE_ADDRESS.test(to)) {
    console.warn('[checker-health] ADMIN_ALERT_EMAIL is missing or is not one email address. No alert was sent.');
    return json({ healthy, emailed: false, problems: codes, skipped: 'ADMIN_ALERT_EMAIL is not set' });
  }
  if (!resendKey) {
    console.warn('[checker-health] RESEND_API_KEY is missing. No alert was sent.');
    return json({ healthy, emailed: false, problems: codes, skipped: 'RESEND_API_KEY is not set' });
  }
  if (!from) {
    console.warn('[checker-health] RESEND_FROM is missing. No alert was sent.');
    return json({ healthy, emailed: false, problems: codes, skipped: 'RESEND_FROM is not set' });
  }

  const email = buildCheckerHealthEmail(
    report, problems, Deno.env.get('APP_URL') ?? 'https://housingnavigator.us', test,
  );
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${resendKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to, subject: email.subject, text: email.text }),
    });
    if (!response.ok) throw new Error(`Resend HTTP ${response.status}`);
  } catch (failure) {
    // Only a short status reaches the log. Never the key, the address or the response body.
    const message = failure instanceof Error && /^Resend HTTP \d{3}$/.test(failure.message) ? failure.message : 'request failed';
    console.error(`[checker-health] alert email failed: ${message}`);
    return json({ healthy, emailed: false, problems: codes, error: 'The alert email could not be sent.' }, 502);
  }
  return json({ healthy, emailed: true, problems: codes });
});
