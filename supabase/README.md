# Housing Navigator — Supabase backend

Schema, seed data, migrations, and operational notes for the Supabase
project that powers Housing Navigator.

## Layout

```
supabase/
├── migrations/
│   ├── 0001_init.sql                    # programs (legacy), decision_rules, waitlists, resource_submissions
│   ├── 0002_admin_catalog.sql           # resources, waitlists extensions, admin_users, RLS
│   └── 0003_admin_users_policy_fix.sql # only needed if DB ran an older 0002 (recursive policy)
├── seed.sql                   # generated from src/data/*.json (do not hand-edit)
└── README.md
```

## First-time setup

1. Create a Supabase project, grab the URL + anon key + service-role key.
2. Apply schema migrations **in order** (`0001` → `0002`, then `0003` only if applicable):

   ```bash
   supabase link --project-ref <ref>
   supabase db push
   ```

   From the Dashboard **SQL** tab: run the full **`0001_init.sql`**, then the full **`0002_admin_catalog.sql`**.
   If Supabase reports `relation "public.admin_users" does not exist` when you run `0003`,
   **`0002` was skipped** — run `0002` first (that file creates `admin_users`).

3. Add the public-side env vars to `.env`:

   ```
   VITE_SUPABASE_URL=https://<project>.supabase.co
   VITE_SUPABASE_ANON_KEY=<anon key>
   VITE_USE_SUPABASE=true
   ```

4. Import the bundled catalog into a new project using the service-role
   key. The key must NOT use a `VITE_` prefix — it stays server-side. Put
   `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `.env.local` (or the
   shell), then review the dry run before writing:

   ```bash
   npm run import:supabase          # dry run: reads live tables, prints the full plan
   npm run import:supabase -- --apply \
     --expected-project-ref <project-ref> \
     --confirm APPLY:<project-ref>
   ```

   The import only adds rows that do not exist yet, and every added row
   starts unpublished; publish them in the admin CMS. Existing resources
   and waitlists are never updated or deleted, so it is safe against a live
   project. `--reset` is not supported, because deleting resources would
   also delete users' saved bookmarks.

   Later CSV imports (`npm run import:resources -- --csv <file>` and
   `npm run import:waitlists -- --csv <file>`) follow the same rules: dry
   run by default, `--apply` needs the same two confirmation flags, and
   existing rows only get empty columns filled. The waitlist import changes
   a live status only with `--overwrite-status`, because moving a published
   list to open emails its followers.

## Creating the first admin

The admin CMS at `/admin` is gated by `public.admin_users`. Add your
account once it exists in Supabase Auth:

1. In the Supabase dashboard, go to **Authentication → Users → Add user**
   and create the admin email + password.
2. Copy the new user's UUID (visible on the user detail page).
3. Promote the user in the SQL editor:

   ```sql
   insert into public.admin_users (user_id) values ('<paste uuid>');
   ```

4. Visit `/admin/login` and sign in with the email + password.

To revoke admin access, `delete from public.admin_users where user_id = '<uuid>';`
(the auth user remains and can be removed separately).

## Admin dashboard user management

Migration `0018_admin_user_management.sql` and the `admin-users` Edge Function
power `/admin/users`. The browser sends the signed-in administrator JWT; the
function verifies both the token and `admin_users` membership before using the
server-only Auth Admin API. Never put the service-role or secret key in a
`VITE_` environment variable.

```bash
supabase db push
supabase functions deploy admin-users --no-verify-jwt
```

Successful invitations, blocks, unblocks, and deletions are recorded in
`admin_user_actions`. Administrator accounts are protected from block/delete
operations in this interface.

## Self-service account deletion

The `delete-account` Edge Function lets a signed-in person delete their own
account, from the mobile app (Account → Delete my account) and from the
website dashboard. Apple and Google require this of any app with accounts.
The public page `/delete-account/` says what is deleted and what is kept.

The function checks the caller's token itself, refuses administrator and
blocked accounts, deletes the Auth user, and answers `{"deleted":true}` only
after it has read `profiles`, `saved_resources` and `waitlist_alerts` and
found no row left. The rows go through `on delete cascade` on `auth.users`
(migration 0004), so no migration is needed. It needs no secret beyond the
Supabase defaults and logs nothing personal.

```bash
supabase functions deploy delete-account --no-verify-jwt
```

The request rules are in `supabase/functions/_shared/accountDeletion.ts`
(tests: `src/security/accountDeletion.test.ts`); the cascade is proved on the
real migration by `scripts/testAccountDeletionDatabase.mjs`.

## Property address lookup

The `geocode-address` Edge Function powers *Find on map* in the affordable
property form. It verifies the administrator JWT and `admin_users` membership,
asks the U.S. Census Bureau geocoder (public domain, no key) for one address,
and returns the match. It stores nothing and needs no secrets beyond the
Supabase defaults. Migration 0029 must be applied first, because the form
saves the location columns.

```bash
supabase functions deploy geocode-address --no-verify-jwt
```

## Row level security

Policies live in `migrations/0002_admin_catalog.sql`:

- `resources` and `waitlists`: `anon` and `authenticated` can `SELECT`
  rows where `published = true`. Admins (rows in `admin_users`) get full
  read/write across all rows.
- `admin_users`: each authenticated user may `SELECT` only their own row
  (`user_id = auth.uid()`). Promote admins by inserting UUIDs via SQL /
  Dashboard.
- `decision_rules`: world-readable per `0001_init.sql` (rules feed the
  recommendation engine and are not editable from the CMS yet).
- `resource_submissions`: service-role only. Reserved for future AI
  ingestion.

`is_admin()` is a `security definer` helper used by every admin policy
so RLS checks against `admin_users` cannot recurse.

## Statewide resource service areas

Migration `0019_resource_service_areas.sql` adds normalized, multi-county
coverage for Oregon and Washington resources. It backfills the existing
catalog, keeps the legacy primary `state`/`county` fields compatible, and adds
the aggregated `service_areas` field to `resources_public` and
`resources_admin`.

Administrators replace a resource's complete area list through the validated
`replace_resource_service_areas` RPC. Public callers can read areas only for
published resources; all area mutations remain admin-only. See
[`docs/RESOURCE_SERVICE_AREAS.md`](../docs/RESOURCE_SERVICE_AREAS.md).

## Re-running the static seed (optional)

The legacy `programs` table still exists. To seed it from the bundled
JSON on a local or fresh project, run the commands below. The seed also
inserts `decision_rules` and `waitlists` rows. Every insert uses
`ON CONFLICT DO NOTHING`, so a rerun adds missing rows but never
overwrites existing ones:

```bash
npm run seed:generate
psql "$DATABASE_URL" -f supabase/seed.sql
```

The application no longer reads this table — `supabaseDataService`
points at `resources`.

## Automated waitlist status checking (migration 0012)

Migration `0012_auto_status_checks.sql` + the `check-waitlist-status`
Edge Function re-verify each published waitlist against its own
`source_url` about once a day, in **suggest mode**: detected status
changes wait in `/admin/review` and nothing is published (and no
subscriber is emailed) until an admin approves. Approval reuses the
existing alert pipeline from `0009`/`0010` unchanged.

One-time setup after applying the migration:

```bash
# 1. Deploy the checker (no JWT verify: cron authenticates via shared secret)
supabase functions deploy check-waitlist-status --no-verify-jwt

# 2. Function secrets. INTERNAL_TRIGGER_SECRET must equal the Vault value
#    created for 0009. CLAUDE_MODEL is optional. Without it both checkers
#    use the low-cost default claude-haiku-5-5 (since migration 0032).
#    Production sets CLAUDE_MODEL itself, and that value wins.
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
supabase secrets set CLAUDE_MODEL=<model name>   # optional

# 3. Vault: tell the cron function where the checker lives (SQL editor):
#    select vault.create_secret(
#      'https://<project-ref>.supabase.co/functions/v1/check-waitlist-status',
#      'internal_check_fn_url',
#      'destination for the scheduled waitlist status checker');
```

Operational notes:

- The cron job (`check-waitlist-status`, every 15 min) only processes
  rows whose last attempt is older than ~20 h, oldest first, in batches
  of `CHECK_BATCH_SIZE` (default 10) — so a tick with nothing due is a
  single cheap SELECT.
- `waitlists.auto_check_enabled` opts a row out; `check_failures >= 3`
  shows an "URL check failing" hint in the admin list.
- Pages that render client-side (RentCafe-style portals) log
  `insufficient_content` and appear under "Check health" on
  `/admin/review` — those still need a manual look.
- An AI service problem (no credit, bad key, rate limit, outage) is logged
  as `service_problem` and never counts against a waitlist. A daily health
  check emails the owner when something is wrong. See
  [docs/CHECKER_HEALTH.md](../docs/CHECKER_HEALTH.md).
- "Run checker now" on `/admin/review` invokes the function with the
  admin's JWT for an immediate batch — handy for testing end to end.
