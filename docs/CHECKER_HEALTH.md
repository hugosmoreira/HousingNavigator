# Checker health (migration 0032)

Two checkers read official pages for us:

- The **waitlist checker** reads each waitlist page about once a day.
- The **resource checker** reads each resource page every 14 or 30 days.

Both use an AI service to compare the page with our listing. This document
explains what happens when something goes wrong, and how the owner is told.

## Why this exists

In December 2026 the AI account had no credit for eleven days. Every check
failed. Nobody was told. The waitlist checker logged the failures as
"classify failed". The resource checker would have recorded the same problem as
"the page could not be read", and it would have delayed each listing.

Now the two cases are kept apart, and a daily health check sends an email when
something is wrong.

## Two kinds of failure

| Kind | Reason codes | Meaning | Counts against the listing? |
| --- | --- | --- | --- |
| AI service problem | `ai_no_credit`, `ai_spend_limit`, `ai_auth`, `ai_model_not_found`, `ai_rate_limited`, `ai_unavailable` | Our AI service failed. The page may be fine. | No |
| Page problem | `page_blocked`, `page_not_found`, `page_error`, `page_timeout`, `page_unreachable`, `page_too_large`, `page_unreadable`, `no_source`, `compare_failed` | The page of the provider could not be read or compared. | Yes |

The reason is saved with every check:

- `waitlist_status_checks.reason` (new action `service_problem`)
- `resource_source_attempts.reason` (new outcome `service_problem`)

What each AI reason means:

| Reason | Meaning | What to do |
| --- | --- | --- |
| `ai_no_credit` | The AI account has no credit. | Add credit in the Anthropic console (Billing). |
| `ai_spend_limit` | The account reached its monthly spending limit. | Raise the limit, or wait for the next month. |
| `ai_auth` | The key is missing or was not accepted. | Save a new key as the `ANTHROPIC_API_KEY` function secret. |
| `ai_model_not_found` | The model name was not accepted. | Fix or remove the `CLAUDE_MODEL` function secret. |
| `ai_rate_limited` | The service limited our requests. | Nothing, if it is rare. |
| `ai_unavailable` | The service did not answer, or answered with a server error. | Nothing, if it is rare. |

When an AI service problem happens:

1. It is logged **once** with its reason and a short fixed message. The key and
   the full error text of the AI service are never stored or logged.
2. The listing is **not** marked as failed. Its failure count does not grow.
   It keeps its place in line, with no retry delay.
3. The rest of that run stops. The first listing of each run goes alone, so an
   outage costs one failed call, not one call per listing.
4. Scheduled runs of **both** checkers then wait before they try again:
   55 minutes after a credit, limit, key or model problem, and 25 minutes after
   a rate limit or an outage. An admin's own "check now" never waits.
5. After the wait, one listing is tried again. If it works, everything
   continues by itself. Nothing has to be switched on again.

One kind of AI error is not a service problem: the AI rejects a single request
(for example the page is too long), or its answer cannot be used. That is
recorded against that one listing with the reason `compare_failed`, and the
run continues.

## The daily health check

- **What runs:** pg_cron calls `public.invoke_checker_health()` once a day at
  15:20 UTC (early morning, Pacific time). It calls the `checker-health` Edge
  Function with the same internal secret the two checkers use.
- **What it reads:** `public.checker_health_report()`. This looks at the last
  24 hours: how many checks worked and failed, by reason, for both checkers;
  whether the cron jobs exist and are active; how old the oldest item in each
  review list is; how many listings wait under "Page still matches" and under
  "Check by hand".
- **What it sends:** ONE plain email to the address in the `ADMIN_ALERT_EMAIL`
  function secret, and only when something is wrong. No email on a good day.
  The same problem is reported again the next day until it is fixed.

You get an email when at least one of these is true:

| Problem | Rule |
| --- | --- |
| AI service problem | Any `ai_*` problem in the last 24 hours. The email says if checks worked again afterwards. |
| No waitlist check worked | Zero successful waitlist checks in 24 hours, and at least one waitlist is monitored. |
| No resource check worked | Zero successful resource checks in 24 hours, and at least one listing is overdue. "Overdue" means due for more than 2 days, and not a page that is already known to be unreadable. |
| Many pages started to fail | At least 50% of the listings tried in 24 hours started to fail, and at least 5 listings were tried. A listing "started to fail" when it failed today, did not work today, and did not fail in the 7 days before. |
| A schedule is off | The `check-waitlist-status` or `check-resource-sources` cron job is missing or not active. |

Items that wait in a review list do **not** send an email (changed in migration
0037). The checkers now apply clear changes by themselves, and what is left in
a list is optional. The counts are still in the email and on the dashboard.

Why "started to fail" and not all failures: about one page in nine blocks
robots, and those pages are tried again every day. Counting them would send an
email every day. They are handled by "Check by hand" instead.

The numbers are constants at the top of
`supabase/functions/_shared/checkerHealth.ts`. Change them there and deploy the
three functions again.

If `ADMIN_ALERT_EMAIL`, `RESEND_API_KEY` or `RESEND_FROM` is missing, the
function logs a warning and sends nothing. It does not fail.

## Automatic changes (migration 0037)

Until December 2026 both checkers only suggested. A person had to approve each
change. The project has one admin, and nobody looked: one waitlist change waited
64 days, and a reminder email came every day. A wrong public status for two
months is worse than a small risk of a wrong automatic change. So the checkers
now apply clear changes by themselves.

**Waitlists.** The checker changes a status itself when all of this is true:

- A read found a change and wrote a suggestion. This first read never applies.
- A later read, at least **12 hours** after the first, found the same change.
- The first reader's quote is in the page text, and its confidence is **0.6**
  or more. The first reader only screens. It was 0.9 until the daily model
  changed from `claude-haiku-4-5` to `claude-haiku-5-5` on December 27, 2026:
  the old model answered 0.95 for almost everything, the new one answers 0.70
  to 0.85 for a table row that plainly says "Closed".
- A person did not set this same change back in the last **30 days**.
- A **second, stronger reader** reads the same page and finds the same change,
  also with a quote that is on the page and confidence **0.9** or more. This
  is the limit that decides. See "The
  second reader" below.
- The waitlist is published and still has the status the suggestion started
  from. The database function checks this again under a row lock.

What happens then:

- The status and the "last checked" date change.
- The public note is replaced by a dated line with the quote, for example:
  `An automatic check of the provider's page set this status to Closed on
  December 27, 2026. The page said: "..." Check the official page before you
  rely on this.` The old note described the old status. It is kept in
  `waitlist_status_suggestions.previous_public_notes`.
- People who follow the list get the alert email when a list opens, the same
  as after an approval by a person.
- The admins get one email that lists what changed. It asks for nothing.
- The log row has the action `suggested` and the reason `auto_applied`.
- The change is listed in the admin under **Review queue → Changed
  automatically** for 30 days.

A change the checker is less sure about stays a suggestion. You can approve or
reject it, or ignore it. A suggestion that the checker does not see again for
14 days is closed (`expired`).

### The second reader

The daily checks use a low-cost AI model. It can be wrong the same way two days
in a row. On December 26 and 27, 2026 it read this text as **closed**, with
confidence 0.95 and a quote that was on the page:

> Waitlists Open: February 2, 2026. The Northwest Oregon Housing Authority is
> now accepting Project-Based Voucher preapplications ...

Two reads and a quote do not stop that. So before a status changes, a stronger
model reads the same page with the same instructions:

| The second reader says | What happens |
| --- | --- |
| The same change, with a quote on the page, confidence 0.9 or more | The change is applied. The public note uses the second reader's quote. |
| The recorded status, with a quote on the page, confidence 0.9 or more | Nothing changes. The suggestion is rejected and its page is remembered, so the same page text is not suggested again. The date moves, because a strong reader confirmed the status. Log reason: `second_reader_kept`. |
| Anything else, or no answer | Nothing changes. The suggestion waits and is tried again at the next read. Log reason: `second_reader_unsure`. |

- **Model:** function secret `CLAUDE_VERIFY_MODEL`. Without it the checker uses
  `claude-opus-5-6`. A wrong model name is safe: the second reader then never
  answers, and nothing is applied.
- **Cost:** it runs only when every other rule has passed, so a few times a
  week at most. One read is one page (at most 12,000 characters) and a short
  answer, a few cents.
- **Data:** only the text of a public provider page is sent. `claude-opus-5-6`
  needs the default 30-day data retention on the AI account.
- **Failure:** if the AI service fails or refuses, the result is "not sure".

To see what the second reader decided:

```sql
select waitlist_id, checked_at, action, reason, error
  from public.waitlist_status_checks
 where reason in ('auto_applied', 'second_reader_kept', 'second_reader_unsure')
 order by checked_at desc
 limit 50;
```

**If an automatic change is wrong:** open the waitlist in the admin, set the
status back and fix the note. The checker sees that a person set it back and
does not make the same change again for 30 days. It keeps a suggestion instead.

**Resources.**

- **The page still matches:** the listing's "last verified" date is set to the
  day the page was read. No click.
- **A change with a quote for every field** (description, who qualifies, cost,
  public note, phone, how to apply, referral) is applied. These are the same
  fields and the same checks as the Accept button. A new phone number is
  applied only when its digits are on the page.
- **"Not sure" results** are no longer put in the list. The attempt is still
  logged. The listing keeps its old date, so the public page shows honestly
  that nobody confirmed it.
- **Not automatic:** a closure notice and a change of service area. They wait
  in **Resources → Changes to review**. A change that a person dismissed is
  never applied.

The rules for waitlists are in
`supabase/functions/_shared/waitlistAutoApply.ts`. The rules for resources are
in `complete_resource_source_check()` in migration 0037.

### The risk, said plainly

The AI can read a page wrong. Two reads on different days, a quote that must be
on the page, the confidence limit and a second, stronger reader make this rare,
not impossible. A wrong
"open" sends followers an email about a list that is closed. The email and the
public note both point to the official page. Every automatic change is recorded
and can be set back.

### Switch it off or on

SQL editor in Supabase. `false` goes back to review by a person:

```sql
update public.checker_automation set waitlist_auto_apply = false, updated_at = now();
update public.checker_automation set resource_auto_apply = false, updated_at = now();
-- See the switch.
select * from public.checker_automation;
```

### See what was changed automatically

```sql
select w.housing_authority, w.program_name, s.previous_status, s.suggested_status,
       s.reviewed_at, s.evidence, s.previous_public_notes
  from public.waitlist_status_suggestions s
  join public.waitlists w on w.id = s.waitlist_id
 where s.auto_applied
 order by s.reviewed_at desc;

select resource_name, before_fields, proposed_fields, evidence, resolved_at
  from public.resource_source_findings
 where auto_applied
 order by resolved_at desc;
```

### Steps for 0037

1. Apply migration `0037_checker_auto_apply.sql` in the SQL editor. It changes
   no waitlist status and sends no email. It does a one-time clean-up: every
   listing under "Page still matches" gets its date, and every waiting "not
   sure" finding is closed. It is safe to run twice.
2. Deploy the three functions. This must come after step 1.

   ```bash
   supabase functions deploy check-waitlist-status --no-verify-jwt
   supabase functions deploy check-resource-sources --no-verify-jwt
   supabase functions deploy checker-health --no-verify-jwt
   ```

3. Release the website (normal Netlify release) for the "Changed
   automatically" list.
4. Check the next day: suggestions that waited are applied when the checker
   reads their page again and still finds the same change.

Rollback: set both switches to `false`. The functions then work as before
0037. The daily email about waiting items does not come back; that rule was
removed from `checkerHealth.ts`.

## What the admin sees

- **Dashboard, "Automation health":** a "Checker status" box shows the same
  problems as the email, with what to do, and the numbers of the last 24 hours.
  When the AI account has no credit, the box says "The AI account has no
  credit."
- **"Check now" buttons:** when the AI service fails, the message says that
  this is a problem with our AI service and not with the page.
- **Review queue and Resources:** a "Check by hand" list (next section).

## Check by hand

Some websites always block robots. The checker can never read them. These
listings would keep an old date forever.

A listing is on the list when all of this is true:

- It is published.
- **Resource:** the last 3 or more reads in a row failed. **Waitlist:** the last
  3 or more checks in a row could not read the page. AI service problems are
  not counted.
- Its date is old. For a resource: older than its own check interval (14 days
  for shelter, rent and eviction help, 30 days for everything else). For a
  waitlist: older than 7 days.

Each row shows the listing, a link to the page, the last try, the reason and
the date it was last checked. The button **I checked this page by hand today**
sets the date of the listing to today (Pacific time). The column is
`last_verified` for a resource and `last_checked` for a waitlist. Nothing else
changes. Every use is saved in `listing_hand_checks`.

A listing with a change waiting for review has no button. Review the change
first. A listing leaves the list when its date is set. It comes back when the
date is old again and the page still cannot be read.

Where: resources are in **Resources → Check for resource updates**. Waitlists
are in **Review queue → Check health**. For a resource, use **Refresh public
pages** afterwards so the public site shows the new date.

## Unchanged waitlist pages need no AI call

After the AI confirms the recorded status, the checker saves a hash of the page
text. At the next check:

- Same page text and same recorded status: the checker confirms again
  **without** an AI call. It updates the same things as a normal confirmation.
  The log row has the reason `page_unchanged`.
- Anything changed (the page text, the recorded status, the waitlist name):
  the AI reads the page again.
- At least every **7 days** the AI reads the page again, even when nothing
  changed.

"Last checked" only moves when the detected status equals the recorded status,
as before. A possible status change is never reused. It always comes from a
real AI read. It is applied only under the rules of "Automatic changes" above.

Unchanged pages are confirmed even while the AI service is down.

## How the waitlist checker reads a page (migration 0035)

In December 2026 the checker made the same wrong suggestions again and again:

- A page said "Waitlists open: February 2, 2026". The checker suggested
  "closed". It did not know today's date, so it could not tell that the
  opening date was in the past.
- A page announced an application window that had ended. The checker
  suggested "open", for the same reason.
- A page said "Waiting list paused" about handing out vouchers, and also "The
  waiting list is still open to new applicants". The checker suggested
  "limited".

Two changes fix this.

**1. What the AI is told** (`supabase/functions/_shared/waitlistClassifierPrompt.ts`):

- Every request starts with today's date, in Pacific time.
- The status answers one question: can a new person apply today?
- A past opening date means open, unless an end date has also passed. A
  future opening date means closed. A window that ended means closed.
- A pause in handing out vouchers, or a long wait, does not make a list
  closed or limited when the page says new applicants can still apply.

- A preference is not a limit. When anyone may apply and some applicants are
  placed ahead of others in the order of the list, the list is open. "Limited"
  is only for a page that says only some people may apply. This rule was added
  after the first real run: a page gave elderly and disabled applicants a
  preference, and the checker suggested "limited".
- The quote must be one continuous piece of the page text, copied exactly.
  The AI may not join two places, shorten with "..." or tidy the text.

Each time the instructions or the page text clean-up change,
`WAITLIST_PAGE_POLICY_VERSION` goes up. It is now 4. The AI reads every page
again once. After that, unchanged pages are
free again. A new version also changes every page hash, so a suggestion that
was rejected under the old instructions can be suggested once more.

**An answer whose quote is not on the page.** The AI must give a quote, and
the checker looks for that quote in the page text. When it is not there, the
answer is not used: the result is "not sure", and the status and its date stay
as they are. This check is strict on purpose. It stops an invented quote.

Two things were wrong around it, and both are fixed:

- The page text was sometimes damaged. Character codes such as `&#160;` stayed
  in the text, and a styling tag in the middle of a word left a gap
  ("Publ ic Notice"). A correct quote could never match such text. The
  clean-up is now in `supabase/functions/_shared/waitlistPageText.ts`: codes
  become characters, styling tags leave no gap, invisible characters are
  removed, and curly quote marks become straight ones. The quote check itself
  did not change.
- Nothing was recorded. Now the log row has the reason `quote_not_found`, and
  its error text shows what the AI answered and the start of its quote, for
  example: `The AI answered closed (confidence 0.95), but its quote is not in
  the page text: "..."`. The admin sees this text next to the waitlist. In the
  health numbers the row still counts as "uncertain".

To find these rows in the SQL editor:

```sql
select waitlist_id, checked_at, error
from public.waitlist_status_checks
where reason = 'quote_not_found'
order by checked_at desc
limit 50;
```

The resource checker has its own page text code. It was not changed here.

**2. A rejected suggestion is remembered.** Migration `0035` adds
`waitlist_status_suggestions.page_hash`. When a person rejects a suggestion,
the checker does not suggest the same change again while all three are the
same: the page text, the recorded status and the suggested status. It writes a
log row with the reason `rejected_before`. When the page text changes, it may
suggest the change again.

Limits of this memory:

- It works only for suggestions made after `0035`. Older ones have no page hash.
- A page that changes a little every day (a date, a counter) has a new hash
  every day. For such a page only the better instructions help.

### Steps for 0035

1. Apply migration `0035`. In Supabase, open the SQL editor. Paste the whole
   file `supabase/migrations/0035_suggestion_page_hash.sql` and run it. It adds
   one column and changes no row. It is safe to run twice.
2. Deploy the function. It must come after step 1, because the new code writes
   the new column.

   ```bash
   supabase functions deploy check-waitlist-status --no-verify-jwt
   ```

3. Check. On the admin dashboard, under "Check one waitlist now", choose a
   waitlist whose page shows a date and press "Check now". The result should
   match the page.

Rollback: deploy the function from the commit before this change. The column
can stay. The old code does not use it.

## Default AI model

When no model secret is set, both checkers now use `claude-haiku-5-5`. Before
0032 the fallback was `claude-opus-4-8`. Production sets `CLAUDE_MODEL` itself,
and that value still wins. The resource checker reads `RESOURCE_SOURCE_MODEL`
first, then `RESOURCE_CURATION_MODEL`, then `CLAUDE_MODEL`.

## Deployment steps

Do the steps in this order. Step 1 must come before step 4: the new functions
write the new columns.

1. **Apply the migration.** Run `supabase/migrations/0032_checker_health.sql`
   in the Supabase SQL editor. It only adds things, and it is safe to run
   twice. It does not touch the two checker schedules.
2. **Create the Vault secret** with the function URL (SQL editor). Use your
   own project ref:

   ```sql
   select vault.create_secret(
     'https://<project-ref>.supabase.co/functions/v1/checker-health',
     'internal_checker_health_fn_url',
     'destination for the daily checker health check');
   ```

3. **Set the address that receives alerts** (function secret, never in the
   repository):

   ```bash
   supabase secrets set ADMIN_ALERT_EMAIL=<your address>
   supabase secrets list   # RESEND_API_KEY, RESEND_FROM and INTERNAL_TRIGGER_SECRET must be in the list
   ```

   If `RESEND_FROM` is not in the list, set it to a sender that Resend accepts.
4. **Deploy the three functions:**

   ```bash
   supabase functions deploy checker-health --no-verify-jwt
   supabase functions deploy check-waitlist-status --no-verify-jwt
   supabase functions deploy check-resource-sources --no-verify-jwt
   ```

5. **Test the email** (SQL editor). This sends a test email even when nothing
   is wrong:

   ```sql
   select public.invoke_checker_health(true);
   ```

   The email should arrive within a minute or two. If it does not, open
   Edge Functions → checker-health → Logs in the Supabase dashboard. The log
   names the secret that is missing.
6. **Confirm the schedule:**

   ```sql
   select jobname, schedule, active from cron.job order by jobname;
   ```

   `checker-health` should be there with `20 15 * * *`.
7. **Release the website** (normal Netlify release) for the "Checker status"
   box and the "Check by hand" lists. Before 0032 is applied these parts are
   hidden and the rest works as before.

Useful checks afterwards (SQL editor):

```sql
-- The report the email is built from.
select jsonb_pretty(public.checker_health_report());

-- Checks of the last day, by reason.
select action, reason, count(*) from waitlist_status_checks
 where checked_at > now() - interval '1 day' group by 1, 2 order by 3 desc;
select outcome, reason, count(*) from resource_source_attempts
 where checked_at > now() - interval '1 day' group by 1, 2 order by 3 desc;
```

## How to pause and resume

```sql
-- Stop the daily health email.
select cron.unschedule('checker-health');
-- Start it again.
select cron.schedule('checker-health', '20 15 * * *', 'select public.invoke_checker_health()');

-- The two checkers (unchanged by 0032).
select cron.unschedule('check-waitlist-status');
select cron.schedule('check-waitlist-status', '*/15 * * * *', 'select public.invoke_waitlist_status_check()');
select cron.unschedule('check-resource-sources');
select cron.schedule('check-resource-sources', '7,37 * * * *', 'select public.invoke_resource_source_check()');
```

While a checker schedule is paused, the daily email says that the schedule is
missing. That is on purpose: a paused checker should not be forgotten. Pause
`checker-health` too if you do not want that reminder.

## Limits

- The health check runs inside the same Supabase project. If the whole project
  or pg_cron is down, no email is sent.
- The health job cannot report itself as missing. The dashboard shows it under
  "Schedules".
- A date set by hand means "a person looked at the page on that day". It does
  not confirm funding or openings.
- Log rows from before 0032 have no reason. The lists show their old action
  name instead.
