// Checker health policy: what counts as a problem, and what the alert email says.
// Pure: no network, no database. Shared by the checker-health function, the two
// checkers and the admin dashboard, so the email and the dashboard always agree.
import { checkReasonLabel, isAiServiceReason } from './checkFailureReasons.ts';

// ---------------------------------------------------------------------------
// Thresholds. Change them here. They are explained in docs/CHECKER_HEALTH.md.
// ---------------------------------------------------------------------------

/** The health check looks at this many hours of checker activity. */
export const HEALTH_WINDOW_HOURS = 24;
/** Alert when at least this share of the listings tried in the window started to fail in the window. */
export const NEW_FAILURE_SHARE_ALERT = 0.5;
/** Do not judge the share on fewer listings than this. */
export const NEW_FAILURE_MIN_LISTINGS = 5;
/** Alert when a possible waitlist status change has waited this many days for review. */
export const WAITLIST_SUGGESTION_MAX_AGE_DAYS = 2;
/** Alert when a resource change has waited this many days for review. */
export const RESOURCE_FINDING_MAX_AGE_DAYS = 7;
/**
 * After an AI service problem, scheduled runs wait this many minutes before
 * they try again. Problems that need the owner (credit, key, model name) wait
 * longer than problems that usually pass by themselves.
 */
export const AI_PAUSE_MINUTES: Record<string, number> = {
  ai_no_credit: 55,
  ai_spend_limit: 55,
  ai_auth: 55,
  ai_model_not_found: 55,
  ai_rate_limited: 25,
  ai_unavailable: 25,
};

// ---------------------------------------------------------------------------
// Report shape (built by public.checker_health_report() in migration 0032)
// ---------------------------------------------------------------------------

export interface CheckerActivity {
  ok: number;
  failed: number;
  service_problems: number;
  reused: number;
  by_reason: Record<string, number>;
  last_ok_at: string | null;
  last_attempt_at: string | null;
  listings_ok: number;
  listings_newly_failed: number;
}
export interface ReviewQueueState {
  pending: number;
  oldest_at: string | null;
}
export interface ScheduleJob {
  name: string;
  exists: boolean;
  active: boolean;
  schedule: string | null;
}
export interface CheckerHealthReport {
  generated_at: string;
  window_hours: number;
  waitlist: CheckerActivity & { monitored: number };
  resource: CheckerActivity & { overdue: number };
  schedules: { available: boolean; jobs: ScheduleJob[] };
  review: {
    waitlist_suggestions: ReviewQueueState;
    resource_findings: ReviewQueueState;
    page_still_matches: number;
    hand_check_resources: number;
    hand_check_waitlists: number;
  };
  ai_problem: { reason: string; last_at: string; count: number; recovered: boolean } | null;
}

export interface HealthProblem {
  code: string;
  /** One short sentence that says what is wrong. */
  title: string;
  /** One or two short sentences with the numbers. */
  detail: string;
  /** What the owner should do. */
  action: string;
}

const SCHEDULE_NAMES: Record<string, string> = {
  'check-waitlist-status': 'waitlist checker',
  'check-resource-sources': 'resource checker',
  'checker-health': 'daily health check',
};
/** The two checkers. The health job is shown, but it cannot report itself as missing by email. */
const REQUIRED_SCHEDULES = ['check-waitlist-status', 'check-resource-sources'];

const AI_ACTIONS: Record<string, string> = {
  ai_no_credit: 'Add credit in the Anthropic console (Billing). Checks start again by themselves within about one hour.',
  ai_spend_limit: 'Raise the monthly limit in the Anthropic console, or wait for the next month.',
  ai_auth: 'Create a new key in the Anthropic console and save it as the ANTHROPIC_API_KEY function secret.',
  ai_model_not_found: 'Set the CLAUDE_MODEL function secret to a current model name, or remove it to use the default.',
  ai_rate_limited: 'Nothing to do if it happens rarely. If it repeats every day, raise the rate limit in the Anthropic console.',
  ai_unavailable: 'Nothing to do if it happens rarely. The checkers try again by themselves.',
};

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function ageDays(iso: string | null, now: number): number {
  const time = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(time) ? (now - time) / 86_400_000 : 0;
}

function newFailureShare(activity: CheckerActivity): { share: number; total: number } {
  const total = activity.listings_ok + activity.listings_newly_failed;
  return { share: total > 0 ? activity.listings_newly_failed / total : 0, total };
}

function topFailureReason(activity: CheckerActivity): string {
  const failures = Object.entries(activity.by_reason)
    .filter(([reason]) => /^(page_|no_source|compare_failed|fetch_failed|insufficient_content|classify_failed|unreadable)/.test(reason))
    .sort((a, b) => b[1] - a[1]);
  return failures.length ? ` Most common reason: ${checkReasonLabel(failures[0][0])}` : '';
}

/** Every problem the owner should know about. An empty list means all is fine and no email is sent. */
export function evaluateCheckerHealth(report: CheckerHealthReport, now = Date.now()): HealthProblem[] {
  const problems: HealthProblem[] = [];
  const hours = report.window_hours;

  // 1. Our AI service failed. Always reported, because the checkers stop without it.
  const ai = report.ai_problem;
  if (ai && ai.count > 0) {
    problems.push({
      code: ai.reason,
      title: checkReasonLabel(ai.reason),
      detail: `This happened ${plural(ai.count, 'time')} in the last ${hours} hours. ` + (ai.recovered
        ? 'Checks worked again after the last problem.'
        : 'No check has worked with the AI since then. Checks that need the AI are waiting.'),
      action: AI_ACTIONS[ai.reason] ?? 'Check the Anthropic console.',
    });
  }

  // 2. Schedules that are missing or switched off.
  if (report.schedules.available) {
    for (const name of REQUIRED_SCHEDULES) {
      const job = report.schedules.jobs.find((item) => item.name === name);
      if (job?.exists && job.active) continue;
      problems.push({
        code: `schedule_off:${name}`,
        title: `The ${SCHEDULE_NAMES[name]} schedule is ${job?.exists ? 'switched off' : 'missing'}.`,
        detail: 'Nothing is checked automatically while the schedule is off.',
        action: 'Switch it on again in Supabase (see "How to pause and resume" in docs/CHECKER_HEALTH.md).',
      });
    }
  }

  // 3. Nothing worked at all.
  if (report.waitlist.ok === 0 && report.waitlist.monitored > 0) {
    problems.push({
      code: 'no_waitlist_success',
      title: `No waitlist check worked in the last ${hours} hours.`,
      detail: `${plural(report.waitlist.monitored, 'waitlist')} should be checked every day. ` +
        `${plural(report.waitlist.failed + report.waitlist.service_problems, 'check')} failed.`,
      action: 'Open the admin dashboard and look at "Checker status".',
    });
  }
  if (report.resource.ok === 0 && report.resource.overdue > 0) {
    problems.push({
      code: 'no_resource_success',
      title: `No resource check worked in the last ${hours} hours.`,
      detail: `${plural(report.resource.overdue, 'listing')} ${report.resource.overdue === 1 ? 'is' : 'are'} overdue for a check.`,
      action: 'Open the admin dashboard and look at "Checker status".',
    });
  }

  // 4. Many pages started to fail at the same time. Pages that already failed before are not counted.
  for (const [code, label, activity] of [
    ['waitlist_new_failures', 'waitlist', report.waitlist],
    ['resource_new_failures', 'resource', report.resource],
  ] as const) {
    const { share, total } = newFailureShare(activity);
    if (total >= NEW_FAILURE_MIN_LISTINGS && share >= NEW_FAILURE_SHARE_ALERT) {
      problems.push({
        code,
        title: `Many ${label} pages started to fail.`,
        detail: `${activity.listings_newly_failed} of ${total} ${label} pages tried in the last ${hours} hours could not be read, and they worked before.` +
          topFailureReason(activity),
        action: 'This usually means a problem on our side, not on every website. Tell your developer.',
      });
    }
  }

  // 5. Review items that waited too long.
  const suggestionAge = ageDays(report.review.waitlist_suggestions.oldest_at, now);
  if (report.review.waitlist_suggestions.pending > 0 && suggestionAge >= WAITLIST_SUGGESTION_MAX_AGE_DAYS) {
    problems.push({
      code: 'old_waitlist_suggestion',
      title: `A possible waitlist status change has waited ${plural(Math.floor(suggestionAge), 'day')} for review.`,
      detail: `${plural(report.review.waitlist_suggestions.pending, 'waitlist change')} ${report.review.waitlist_suggestions.pending === 1 ? 'is' : 'are'} waiting.`,
      action: 'Open the review queue and approve or reject.',
    });
  }
  const findingAge = ageDays(report.review.resource_findings.oldest_at, now);
  if (report.review.resource_findings.pending > 0 && findingAge >= RESOURCE_FINDING_MAX_AGE_DAYS) {
    problems.push({
      code: 'old_resource_finding',
      title: `A resource change has waited ${plural(Math.floor(findingAge), 'day')} for review.`,
      detail: `${plural(report.review.resource_findings.pending, 'resource change')} ${report.review.resource_findings.pending === 1 ? 'is' : 'are'} waiting.`,
      action: 'Open Resources in the admin and look at "Changes to review".',
    });
  }
  return problems;
}

function activityLine(label: string, activity: CheckerActivity): string {
  return `${label}: ${activity.ok} worked, ${activity.failed} could not read the page, ${plural(activity.service_problems, 'AI problem')}.`;
}

function scheduleLine(report: CheckerHealthReport): string {
  if (!report.schedules.available) return 'Schedules: the status could not be read.';
  return 'Schedules: ' + report.schedules.jobs.map((job) =>
    `${SCHEDULE_NAMES[job.name] ?? job.name} ${job.exists ? (job.active ? 'on' : 'off') : 'missing'}`).join(', ') + '.';
}

/** The numbers behind the health state, as short lines. The email and the dashboard both show them. */
export function checkerHealthSummaryLines(report: CheckerHealthReport): string[] {
  const review = report.review;
  return [
    activityLine('Waitlist checks', report.waitlist),
    activityLine('Resource checks', report.resource),
    scheduleLine(report),
    `Waiting for you: ${plural(review.waitlist_suggestions.pending, 'waitlist change')}, ` +
      `${plural(review.resource_findings.pending, 'resource change')}, ` +
      `${review.page_still_matches} under "Page still matches", ` +
      `${review.hand_check_resources + review.hand_check_waitlists} to check by hand.`,
  ];
}

export interface HealthEmail {
  subject: string;
  text: string;
}

/** One plain-text email. `test` sends it even when nothing is wrong, so delivery can be tried. */
export function buildCheckerHealthEmail(
  report: CheckerHealthReport,
  problems: HealthProblem[],
  appUrl: string,
  test = false,
): HealthEmail {
  const adminUrl = `${appUrl.replace(/\/+$/, '')}/admin`;
  const lines: string[] = [];
  if (test) lines.push('This is a test of the daily health check email.', '');
  if (problems.length === 0) {
    lines.push('The daily health check found no problems.');
  } else {
    lines.push(`The daily health check found ${plural(problems.length, 'problem')}.`, '');
    problems.forEach((problem, index) => {
      lines.push(`${index + 1}. ${problem.title}`, `   ${problem.detail}`, `   What to do: ${problem.action}`, '');
    });
  }
  if (lines[lines.length - 1] !== '') lines.push('');
  lines.push(`Last ${report.window_hours} hours`, ...checkerHealthSummaryLines(report), '', `Admin: ${adminUrl}`, '',
    'This email is sent at most once a day, and only when something is wrong.');
  const subject = test
    ? 'Housing Navigator: health check test'
    : problems.length === 1
      ? `Housing Navigator: ${problems[0].title}`
      : `Housing Navigator: ${plural(problems.length, 'checker problem')} need attention`;
  return { subject: subject.replace(/\.$/, ''), text: lines.join('\n') };
}

/**
 * Should a scheduled run wait? `last` is the newest AI service problem recorded
 * by either checker. An admin's own "check now" never waits.
 */
export function aiPauseReason(
  last: { reason?: unknown; occurred_at?: unknown } | null | undefined,
  now = Date.now(),
): string | null {
  if (!last || !isAiServiceReason(last.reason) || typeof last.occurred_at !== 'string') return null;
  const at = Date.parse(last.occurred_at);
  if (!Number.isFinite(at) || at > now) return null;
  const minutes = AI_PAUSE_MINUTES[last.reason] ?? 25;
  return now - at < minutes * 60_000 ? last.reason : null;
}

/**
 * Ask the database for the newest AI service problem and decide whether a
 * scheduled run should wait. Any error means "do not wait": before migration
 * 0032 the database function does not exist, and that must not stop the checkers.
 */
export async function scheduledRunPause(
  client: { rpc: (name: string) => PromiseLike<{ data: unknown; error: unknown }> },
  now = Date.now(),
): Promise<string | null> {
  try {
    const { data, error } = await client.rpc('checker_last_ai_problem');
    if (error) return null;
    return aiPauseReason(data as { reason?: unknown; occurred_at?: unknown } | null, now);
  } catch {
    return null;
  }
}
