# Publication: how saved changes reach the public pages

The public pages are static files. Netlify builds them from the published
data in Supabase. A change saved in the admin site is in the database at once,
but the static pages and the sitemap change only when a new build finishes.

Since migration `0033` the public pages follow every admin change by
themselves. This covers resources, waitlists and affordable properties. It
also covers approvals in the review queue, approved source findings and
**Mark as checked**. Nobody has to remember to press a button.

## What the admin sees

Every admin screen has one **Public website** bar at the top. It shows one of
these states:

| The bar says | Meaning |
| --- | --- |
| **Public pages are up to date.** | The deployed pages contain exactly the saved public data. |
| **Changes are waiting for the next refresh (since ...).** | Something public was saved after the last build. |
| **Refresh requested at ...** | A build is running. It takes about 5 minutes. |
| A yellow warning | A build did not arrive, could not start, or is overdue. The text says what to do. |

The bar also has two buttons. **Check status** only reads. **Refresh public
pages** asks for a build now. It becomes **Retry refresh** after a warning.

"Up to date" is never a guess. It needs proof: the content digests in the
deployed file `/.well-known/public-pages.json` must equal the digests of the
saved public data. A build receipt or a time stamp alone is not enough. "Up to
date" says nothing about whether a provider's information is correct.

New listings do not have to wait for a build to be reachable. Their address
works at once because the page loads live data. The build adds the prerendered
copy and the sitemap entry, which search engines read.

## How a refresh starts

There are three ways. All three go through one gate in the database
(`public_page_refresh_decision`, migration `0033`). The caller starts a build
only after the database says yes.

1. **By itself, after a quiet period.** While the admin site is open, it asks
   for a refresh 10 minutes after the last saved change. Many saves in a short
   time therefore make one build.
2. **Every night.** A Netlify Scheduled Function
   (`netlify/functions/public-pages-schedule.ts`) runs at 10:23 UTC. That is
   2:23 or 3:23 in the morning, Pacific time. It builds only when the pages
   are out of date, or when the deployed build is older than 7 days.
3. **By hand.** The **Refresh public pages** button.

### The rules that keep builds few

Netlify build minutes cost money, so the database enforces these rules:

- **One build at a time.** After a request, no other build starts until that
  build is seen on the live site, or 15 minutes pass. Changes saved in that
  time wait. They go out with the next refresh, which starts by itself.
- **60 seconds** between any two requests.
- The automatic refresh waits for **10 quiet minutes**, starts **at most one
  build an hour**, and never asks twice for the same content. If its build
  fails, a person must press **Retry refresh**.
- The nightly function starts **at most one build per night**.
- If the pages already match the saved data, no automatic build starts.

### What counts as a change

A trigger on `resources`, `waitlists` and `affordable_properties` records a
change when the public can see it:

- a published row is created, edited or deleted;
- a row is published or unpublished.

These do **not** count: drafts, internal notes, and the bookkeeping columns of
the automatic waitlist checker. The trigger is small. If it ever fails, the
save still succeeds.

One public field is left out on purpose: the **last checked** date of a
waitlist. The automatic checker writes it about once a day for every waitlist.
If it counted, a build would run every night. Visitors still see the new date
at once, because pages load live data. The prerendered copy gets the date with
the next build, at most 7 days later.

Service areas of a resource live in their own table and have no trigger. The
content comparison still finds such a change. The bar then says "Changes are
waiting" without a start time.

## When a build fails or does not run

- **Refresh requested, but the pages were not rebuilt.** No new build reached
  the live site within 15 minutes. The build probably failed. Open Netlify,
  then **Deploys**, to read the error. Then press **Retry refresh**.
- **The refresh could not start.** Netlify did not accept the request. Press
  **Retry refresh**.
- **Changes have been waiting since ...** Changes waited more than 36 hours.
  The nightly function did not run.
- **The public pages were last rebuilt on ...** The build is older than 8
  days. The weekly rebuild did not run.
- **Rebuilt, but still different.** A build arrived and the pages still do not
  match. This needs a developer. The nightly function does not repeat such a
  build every night.

Your saved data is never changed by a refresh, and a failed build never removes
a page that is already live.

## Deployment steps for the owner

Do these once, in this order, after the pull request is merged.

1. **Wait for the Netlify deploy to finish.** The site works before the next
   steps. Until step 2 the bar shows the earlier status for resource pages
   only, and says that waitlist and property pages are not checked yet.
2. **Apply migration `0033`.** In Supabase, open the SQL editor. Paste the
   whole file `supabase/migrations/0033_public_page_freshness.sql` and run it.
   It is safe to run twice. Migration `0028` must already be applied (it is).
3. **Open the live admin site and sign in.** This first visit also prepares
   the nightly check: the admin function registers a key for it. The bar
   should show "Public pages are up to date" and, below it, "The nightly check
   is ready. It has not run yet."
4. **Try it.** Edit the public notes of one published waitlist and save. The
   bar should say "Changes are waiting for the next refresh". Press **Refresh
   public pages**. The bar should say "Refresh requested at ...", and about 5
   minutes later "Public pages are up to date".
5. **Netlify setting 1: email when a deploy fails.** In Netlify, open the
   project, then **Project configuration** (older screens say **Site
   configuration**) → **Notifications** → **Emails and webhooks** → **Deploy
   notifications** → **Add notification** → **Email notification**. Choose
   the event **Deploy failed** and enter your own address.
6. **Netlify setting 2: see the nightly function.** In Netlify, open the
   project, then **Logs** → **Functions**. The function
   `public-pages-schedule` should be in the list with the label **Scheduled**
   and the time of its next run. You can press **Run now** once. Its log then
   shows one line such as
   `public-pages-schedule {"ran":true,"build":false,"reason":"up_to_date"}`.

No new secret or environment variable is needed. The nightly function uses the
same `RESOURCE_PUBLISH_BUILD_HOOK`, `VITE_SUPABASE_URL` and
`VITE_SUPABASE_ANON_KEY` as the button. All three must keep the **Functions**
scope.

If the build hook is ever replaced, open the live admin site once afterwards.
That registers the nightly check again.

### Words in the nightly function log

`requested` (a build started), `up_to_date`, `already_ran`, `in_progress`,
`built_but_differs`, `no_evidence`, `not_registered` (do step 3), `database_not_ready` (do
step 2), `no_build_hook`, `not_production`, `empty_public_data` (a public view
returned nothing, so no build was started), `hook_failed`, `error`.

### Going back

Revert the pull request. Migration `0033` can stay: without the new code its
trigger only adds rows to a private list. To stop that too, run
`drop trigger mark_public_pages_changed on public.resources;` and the same for
`public.waitlists` and `public.affordable_properties`.

## Preview before saving

**Preview resource** in the resource editor opens an admin-only dialog with
**Directory card** and **Detail page** views. It uses the same
`DirectoryCardView` and `ResourceDetailView` components as the public site,
with the current editor values (including unsaved changes). Preview is not a
save or publication action. Links and the bookmark action are disabled; closing
the preview or pressing Escape returns to the editor without discarding edits.

The preview lives inside the existing protected editor, not a public draft URL.
It performs no additional data request, writes nothing to browser storage or the
database, and maps the record through `programFromResourceRow`, which excludes
internal notes. Public notes appear on the detail page; cards use them only as a
fallback when the description is blank. Existing public data loading, RLS,
publication checks and sitemap are unchanged by the preview.

**Preview release (September 6):** this was a frontend-only change. No
migration, backend function or scheduled task was required for it. Deploying it
does not publish draft records. Keep publication approval separate from the
preview check.

## How it is built

- `netlify/functions/resource-publication.ts`: checks the caller's Supabase
  session and admin membership. Reads only the anonymous public views. Claims
  a refresh in the database, then POSTs the secret Netlify build hook. The
  browser never receives the hook or a service-role credential.
- `netlify/functions/public-pages-schedule.ts`: the nightly function. It has no
  admin session and reads only what a visitor can read. It proves itself to
  the database with a key that is a one-way hash of the build hook. The
  database stores only a hash of that key. The key cannot start a build.
- `netlify/lib/publicPages.ts`: code shared by both functions. `startBuild` is
  the only place that calls the hook.
- Migration `0028`: one private request row, admin-only reads and guarded RPCs.
- Migration `0033`: the change list, the trigger, the single gate for build
  requests, and the functions for the admin status and the nightly function.
  The earlier `claim_resource_publication_refresh` now goes through the same
  gate, so there is one set of rules.
- The build writes two files from the exact rendered snapshot:
  `/.well-known/resource-publication.json` (one digest per resource page, used
  for the Status column in Resources) and `/.well-known/public-pages.json`
  (one digest each for resources, waitlists and properties, written by
  `scripts/writePublicPagesManifest.ts`). Both hold public data only, are
  never cached and are excluded from indexing.
- Anonymous visitors and non-admin users cannot trigger builds. Preview and
  local deployments cannot request production refreshes. Errors never expose
  the hook.

One limit to know: a build that was already running when a request was made
can end the "one build at a time" wait a little early. It never causes a false
"up to date", because that state needs matching content.

## Configuration

Create one Netlify build hook for this project, default branch `main`. Store
the URL as the secret `RESOURCE_PUBLISH_BUILD_HOOK`, production context only,
with Functions scope (the project's plan can also include Builds/Runtime).
Never use a VITE_ prefix. Existing VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
must include Functions scope. Netlify's CONTEXT is not a runtime function
variable; production-only secret configuration and allowed production request
origins enforce the deployment boundary.

Official references: [Netlify build hooks](https://docs.netlify.com/build/configure-builds/build-hooks/),
[function environment variables](https://docs.netlify.com/build/functions/environment-variables/)
and [scheduled functions](https://docs.netlify.com/build/functions/scheduled-functions/).

## Tests and tools

`npm run check` runs typechecking, application tests, the isolated database
suites, and the build. To run only the publication database suite, use
`node scripts/testResourcePublicationDatabase.mjs`. It tests migration `0028`
alone and then `0028` with `0033`, in a local PGlite database.
Use `scripts/auditPublicationRelease.mjs` before/after with an explicit local
env and new ignored snapshot path; it performs no database writes.
Run `scripts/verifyResourcePublication.ts` with the explicit local public
Supabase environment to compare the deployed manifest, every resource detail
page, sitemap and unauthenticated refresh rejection against current public data.

Recovery: revert the UI/function integration if needed, retain the additive
tables, and use the existing Netlify manual deployment workflow. Never
restore deleted listings from an old snapshot to repair publication.

## Verification

December 2026, migration `0033` (public pages follow every change):

- TypeScript passed; 1142 tests across 70 files passed. 62 of them are new:
  the page state, the content digests, both Netlify functions against a copy
  of the database rules, the admin wording, the timing of the open admin site
  and the status bar.
- 20 isolated PostgreSQL checks passed in the publication suite: the 8 checks
  for `0028` alone, and 12 for `0033` (privacy, the trigger, one build at a
  time, the quiet period, the nightly rules and the scheduler key).
- A build from live public data produced digests that equal a fresh anonymous
  read of the same data, for all three kinds of listing.
- Not tested without production access: a real build hook request, the
  Netlify schedule itself, and the two Netlify settings in the steps above.

September 2026, migration `0028` (resource pages):

- TypeScript passed; 269 tests across 27 files passed, including 20 publication
  checks (authentication, safe hooks, duplicate/cooldown handling, failed builds,
  removals, same-commit content changes and evidence-backed Live state).
- Eight isolated PostgreSQL checks passed against migration 0028: RLS, admin
  authorization, claim throttling, stale receipts, failure retry and timeout.
- Browser fixtures verified draft save without refresh, publish/save ordering,
  Publishing to Live, failed refresh with saved-data messaging and retry, and
  a 390px panel without horizontal overflow. No production records were used.
