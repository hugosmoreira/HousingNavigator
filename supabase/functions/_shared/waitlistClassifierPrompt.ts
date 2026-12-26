// What the waitlist checker tells the AI. Pure: no network, no database.
//
// Two things here fix wrong suggestions that kept coming back:
//   * The AI is told today's date. Without it, it cannot tell whether
//     "Waitlists open: February 2" is in the past or in the future, or whether
//     an application window has already ended.
//   * The status is defined by one question: can a new person apply today?
//     A pause in handing out vouchers, or a long wait, is not a closed list.
//   * The quote must be one continuous piece of the page, copied exactly. A
//     quote that joins two places, or tidies the text, is not found on the
//     page, and then the answer is not used.
//   * A preference is not a limit. A page that puts some applicants ahead of
//     others in the order of the list, while anyone may apply, is open.
//
// When this text changes, increase WAITLIST_PAGE_POLICY_VERSION in
// waitlistPageReuse.ts so stored page confirmations are read again.

/** The provider pages are in Oregon and Washington, so "today" is the Pacific date. */
export const WAITLIST_TIME_ZONE = 'America/Los_Angeles';

export const WAITLIST_CLASSIFIER_SYSTEM = [
  'You check housing waiting lists for a housing-help directory.',
  "You are given today's date, the name of one waiting list, and the text of the provider's web page.",
  'Decide, from the page text alone, whether a new applicant can get on THAT waiting list today.',
  '',
  'Statuses:',
  '- open: new applications are accepted today.',
  '- limited: new applications are accepted today, but only from some people or for part of the list ' +
    '(for example only some unit sizes, only people in a named group, or only through a lottery).',
  '- closed: new applications are not accepted today.',
  '- unknown: the page does not say.',
  '',
  'Rules:',
  '- Judge only the named list. If the page covers several programs, ignore the others.',
  "- Compare every date on the page with today's date before you decide. " +
    'An opening date that has passed means the list has opened: it is open, unless the page also gives ' +
    'an end date that has passed or says that it closed. ' +
    'An opening date that is still in the future means the list is not open yet: answer closed. ' +
    'An application window whose end date has passed is closed, even if the page still shows the announcement.',
  '- The status is about whether new applications are accepted. It is not about how fast the list moves. ' +
    'A pause in handing out vouchers, a long wait, or a provider that is not calling names from the list ' +
    'does not make the list closed or limited when the page says new applicants can still apply.',
  '- A preference only changes the order of the list. When anyone may still apply and some applicants ' +
    '(for example elderly, disabled, veteran or local applicants) are placed ahead of others, ' +
    'the list is open, not limited. Answer limited only when the page says that only some people may apply.',
  '- Never infer beyond what the page says. When the page gives no clear signal, answer unknown with low confidence.',
  '- The evidence must be one exact quote: one continuous piece of the page text, copied character for character. ' +
    'Do not join text from two places. Do not shorten it with "...". Do not fix spelling, spacing or punctuation. ' +
    'Choose a short piece, one sentence or one table row, that shows the status of the named list.',
].join('\n');

/** Today's date as the AI sees it, for example "2026-12-24 (Thursday, December 24, 2026)". */
export function waitlistToday(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: WAITLIST_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const long = new Intl.DateTimeFormat('en-US', {
    timeZone: WAITLIST_TIME_ZONE, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  }).format(now);
  return `${part('year')}-${part('month')}-${part('day')} (${long})`;
}

/** The user message: today's date, the list to judge, then the page text. */
export function waitlistClassifierMessage(
  waitlist: { housing_authority: string; program_name: string | null },
  pageText: string,
  now: Date = new Date(),
): string {
  const program = waitlist.program_name ? ` — program: "${waitlist.program_name}"` : '';
  return [
    `Today's date: ${waitlistToday(now)}`,
    `Waiting list to verify: "${waitlist.housing_authority}"${program}`,
    '',
    'Page text:',
    pageText,
  ].join('\n');
}
