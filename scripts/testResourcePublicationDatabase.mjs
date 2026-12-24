// Isolated PostgreSQL tests; no network, credentials or production records.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated;
  create function public.is_admin() returns boolean language sql as $$
    select coalesce(current_setting('test.admin', true),'false') = 'true' $$;
  grant usage on schema public to anon, authenticated;
`);
await db.exec(readFileSync(new URL('../supabase/migrations/0028_resource_publication_refresh.sql', import.meta.url), 'utf8'));
const scalar = async (sql, values = []) => Object.values((await db.query(sql, values)).rows[0])[0];
const claim = hash => scalar('select claim_resource_publication_refresh($1)', [hash.repeat(64)]);
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('PASS ' + name); };
await db.exec('set role anon');
await test('anonymous users cannot read or claim publication requests', async () => {
  await assert.rejects(() => db.query('select * from resource_publication_refresh'), /permission denied/);
  await assert.rejects(() => claim('a'), /permission denied/);
});
await db.exec('set role authenticated');
await test('non-admin accounts cannot claim or finish a refresh', async () => {
  await assert.rejects(() => claim('a'), /Admin access required/);
  await assert.rejects(() => db.query("select finish_resource_publication_refresh(gen_random_uuid(),'accepted')"), /Admin access required/);
  assert.equal(await scalar('select count(*)::int from resource_publication_refresh'), 0);
});
await db.exec("select set_config('test.admin','true',false)");
let first;
await test('admin claims once; duplicate and different rapid clicks cannot create extra builds', async () => {
  first = await claim('a'); assert.equal(first.claimed, true);
  assert.deepEqual(await claim('a'), { claimed: false, reason: 'already_requested' });
  assert.deepEqual(await claim('b'), { claimed: false, reason: 'cooldown' });
});
await test('admins cannot directly bypass the claim throttle', async () => {
  await assert.rejects(() => db.query('delete from resource_publication_refresh'), /permission denied/);
});
await test('invalid digest and outcome are refused', async () => {
  await assert.rejects(() => scalar("select claim_resource_publication_refresh('invalid')"), /Invalid content digest/);
  await assert.rejects(() => db.query("select finish_resource_publication_refresh($1,'live')", [first.request_id]), /Invalid refresh outcome/);
});
await test('an old receipt cannot complete a newer request', async () => {
  await db.exec('reset role');
  await db.exec("update resource_publication_refresh set requested_at=now()-interval '2 minutes'");
  await db.exec('set role authenticated');
  const next = await claim('b'); assert.equal(next.claimed, true);
  await db.query("select finish_resource_publication_refresh($1,'accepted')", [first.request_id]);
  assert.equal(await scalar('select outcome from resource_publication_refresh'), 'requested');
  await db.query("select finish_resource_publication_refresh($1,'failed')", [next.request_id]);
  assert.equal(await scalar('select outcome from resource_publication_refresh'), 'failed');
});
await test('failed requests can be retried after one minute; accepted receipts stay private', async () => {
  assert.deepEqual(await claim('b'), { claimed: false, reason: 'cooldown' });
  await db.exec('reset role');
  await db.exec("update resource_publication_refresh set requested_at=now()-interval '2 minutes'");
  await db.exec('set role authenticated');
  const retry = await claim('b'); assert.equal(retry.claimed, true);
  await db.query("select finish_resource_publication_refresh($1,'accepted')", [retry.request_id]);
  assert.equal(await scalar('select outcome from resource_publication_refresh'), 'accepted');
  await db.exec("select set_config('test.admin','false',false)");
  assert.equal(await scalar('select count(*)::int from resource_publication_refresh'), 0);
});
await test('accepted but unconfirmed builds can be retried after timeout', async () => {
  await db.exec('reset role');
  await db.exec("update resource_publication_refresh set requested_at=now()-interval '16 minutes'");
  await db.exec("set role authenticated; select set_config('test.admin','true',false)");
  assert.equal((await claim('b')).claimed, true);
});
await db.close();

// ---------------------------------------------------------------------------
// Migration 0033: public pages follow every admin change. Second database, so
// the 0028 checks above keep running against 0028 alone.
// ---------------------------------------------------------------------------
const pages = new PGlite();
const migration = name => readFileSync(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8');
await pages.exec(`
  create role anon; create role authenticated;
  create function public.is_admin() returns boolean language sql as $$
    select coalesce(current_setting('test.admin', true),'false') = 'true' $$;
  grant usage on schema public to anon, authenticated;
  create table public.resources (
    id uuid primary key default gen_random_uuid(), name text not null, who_it_helps text[] not null default '{}',
    last_verified date, internal_notes text, published boolean not null default false,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now());
  create table public.affordable_properties (
    id uuid primary key default gen_random_uuid(), name text not null, internal_notes text,
    published boolean not null default false,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now());
  create table public.waitlists (
    id text primary key, housing_authority text not null, status text not null default 'unknown',
    last_checked date, internal_notes text, auto_check_enabled boolean not null default true,
    check_failures integer not null default 0, last_auto_check_at timestamptz,
    check_page_hash text, check_model_read_at timestamptz,
    published boolean not null default false,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now());
  grant select, insert, update, delete on public.resources, public.affordable_properties, public.waitlists to authenticated;
`);
await pages.exec(migration('0028_resource_publication_refresh.sql'));
const one = async (sql, values = []) => Object.values((await pages.query(sql, values)).rows[0])[0];
const freshness = () => one('select public_page_freshness()');
const waiting = async () => (await freshness()).waiting_count;
const asAdmin = () => pages.exec("set role authenticated; select set_config('test.admin','true',false)");
const asOwner = () => pages.exec('reset role');
const asAnon = () => pages.exec("set role anon; select set_config('test.admin','false',false)");
const digestOf = letter => letter.repeat(64);
const claimPages = (letter, source = 'admin', deployedAt = null, differs = null) =>
  one('select claim_public_page_refresh($1,$2,$3,$4)', [digestOf(letter), source, deployedAt, differs]);
// Move the clock by editing stored times as the table owner.
const ageRequest = async interval => { await asOwner(); await pages.query('update resource_publication_refresh set requested_at = requested_at - $1::interval', [interval]); await asAdmin(); };
const ageChanges = async interval => { await asOwner(); await pages.query('update public_page_changes set changed_at = changed_at - $1::interval', [interval]); await asAdmin(); };
const clearAll = async () => { await asOwner(); await pages.exec('delete from public_page_changes; delete from resource_publication_refresh; update public_page_state set deployed_at=null,last_auto_request_at=null,last_schedule_run_at=null,last_schedule_result=null,last_schedule_request_at=null'); await asAdmin(); };
const minutesAgo = minutes => new Date(Date.now() - minutes * 60_000).toISOString();

await test('0033 applies, and applies a second time without changes', async () => {
  await pages.exec(migration('0033_public_page_freshness.sql'));
  await pages.exec(migration('0033_public_page_freshness.sql'));
  assert.equal(await one('select count(*)::int from public_page_state'), 1);
  assert.equal(await one("select count(*)::int from pg_trigger where tgname='mark_public_pages_changed'"), 3);
});
await test('0033: visitors and non-admin accounts cannot read the state or ask for a build', async () => {
  await asAnon();
  await assert.rejects(() => pages.query('select * from public_page_changes'), /permission denied/);
  await assert.rejects(() => pages.query('select * from public_page_state'), /permission denied/);
  await assert.rejects(() => pages.query('select public_page_freshness()'), /permission denied/);
  await assert.rejects(() => claimPages('a'), /permission denied/);
  await assert.rejects(() => pages.query("select public_page_refresh_decision($1,'admin',null,null)", [digestOf('a')]), /permission denied/);
  await pages.exec('set role authenticated');
  await assert.rejects(() => pages.query('select * from public_page_changes'), /permission denied/);
  await assert.rejects(() => pages.query('select public_page_freshness()'), /Admin access required/);
  await assert.rejects(() => claimPages('a'), /Admin access required/);
  await assert.rejects(() => pages.query('select report_public_pages_deployed(now(), true, 999)'), /Admin access required/);
  await assert.rejects(() => pages.query('select register_public_page_scheduler($1)', [digestOf('a')]), /Admin access required/);
  await assert.rejects(() => pages.query("select public_page_refresh_decision($1,'admin',null,null)", [digestOf('a')]), /permission denied/);
  await assert.rejects(() => pages.query("select run_public_page_schedule($1,$1)", [digestOf('a')]), /permission denied/);
});
await asAdmin();
await test('0033: drafts and internal fields do not mark the public pages', async () => {
  await pages.exec(`
    insert into resources(id,name,published) values ('00000000-0000-4000-8000-000000000001','Draft',false);
    update resources set name='Draft edited', internal_notes='private' where name='Draft';
    insert into resources(id,name,published) values ('00000000-0000-4000-8000-000000000002','Live',true);
    insert into waitlists(id,housing_authority,published) values ('w1','Authority',true);
    insert into affordable_properties(id,name,published) values ('00000000-0000-4000-8000-000000000003','Home',true);
  `);
  assert.equal(await waiting(), 3);
  await clearAll();
  await pages.exec(`
    update resources set internal_notes='only staff see this', updated_at=now() where name='Live';
    update resources set name=name where name='Live';
    update affordable_properties set internal_notes='staff', updated_at=now();
    update waitlists set internal_notes='staff', check_failures=check_failures+1, last_auto_check_at=now(),
      auto_check_enabled=false, last_checked=current_date, updated_at=now(),
      check_page_hash='abc', check_model_read_at=now();
    delete from resources where name='Draft edited';
  `);
  assert.equal(await waiting(), 0);
});
await test('0033: every change the public can see is recorded once, with its table', async () => {
  await pages.exec("update resources set last_verified=current_date where name='Live'");
  await pages.exec("update resources set who_it_helps='{family}' where name='Live'");
  await pages.exec("update waitlists set status='open', last_checked=current_date where id='w1'");
  await pages.exec("update affordable_properties set name='Home 2'");
  assert.equal(await waiting(), 4);
  assert.deepEqual((await freshness()).sources.sort(), ['affordable_properties', 'resources', 'waitlists']);
  await clearAll();
  await pages.exec("update waitlists set published=false where id='w1'"); // unpublish
  await pages.exec("update waitlists set status='closed' where id='w1'"); // now a draft: silent
  await pages.exec("update waitlists set published=true where id='w1'");  // publish
  await pages.exec("delete from affordable_properties");                   // delete a published row
  assert.equal(await waiting(), 3);
  await clearAll();
});
await test('0033: a broken change list never fails an admin save', async () => {
  await asOwner();
  await pages.exec('alter table public_page_changes rename to public_page_changes_away');
  await asAdmin();
  await pages.exec("update resources set name='Live edited' where name='Live'");
  assert.equal(await one("select name from resources where published"), 'Live edited');
  await asOwner();
  await pages.exec('alter table public_page_changes_away rename to public_page_changes');
  await asAdmin();
  assert.equal(await waiting(), 0);
});
await test('0033: the admin status reads the list; proof of a matching build clears only what was compared', async () => {
  await pages.exec("update resources set name='Live A' where published");
  const before = await freshness();
  assert.equal(before.waiting_count, 1);
  assert.ok(before.waiting_since && before.last_change_at);
  assert.equal(before.request, null);
  await pages.exec("update resources set name='Live B' where published"); // saved during the comparison
  const kept = await one('select report_public_pages_deployed($1, false, $2)', [minutesAgo(1), before.last_change_id]);
  assert.equal(kept.waiting_count, 2); // no proof: nothing is cleared
  const after = await one('select report_public_pages_deployed($1, true, $2)', [minutesAgo(1), before.last_change_id]);
  assert.equal(after.waiting_count, 1);
  assert.ok(Date.parse(after.deployed_at) < Date.now());
  const ignored = await one('select report_public_pages_deployed($1, false, null)', [new Date(Date.now() + 3_600_000).toISOString()]);
  assert.equal(ignored.deployed_at, after.deployed_at); // a build time in the future is not believed
  await clearAll();
});
await test('0033: one build at a time; later changes wait until that build is live', async () => {
  const first = await claimPages('a');
  assert.equal(first.claimed, true);
  assert.deepEqual(await claimPages('a'), { claimed: false, reason: 'already_requested' });
  assert.deepEqual(await claimPages('b'), { claimed: false, reason: 'in_progress' });
  assert.deepEqual(await claimPages('b', 'auto', null, true), { claimed: false, reason: 'in_progress' });
  assert.deepEqual(await one('select claim_resource_publication_refresh($1)', [digestOf('b')]), { claimed: false, reason: 'in_progress' });
  await pages.query("select finish_resource_publication_refresh($1,'accepted')", [first.request_id]);
  // A build older than the request proves nothing.
  await ageRequest('3 minutes');
  assert.deepEqual(await claimPages('b', 'admin', minutesAgo(10)), { claimed: false, reason: 'in_progress' });
  // A build made after the request ends the wait.
  const second = await claimPages('b', 'admin', minutesAgo(1));
  assert.equal(second.claimed, true);
  const state = await freshness();
  assert.equal(state.request.source, 'admin');
  assert.equal(state.request.confirmed_at, null);
  assert.deepEqual(await claimPages('c'), { claimed: false, reason: 'in_progress' });
});
await test('0033: a build that never arrives stops blocking after 15 minutes; a failed start after one minute', async () => {
  await ageRequest('16 minutes');
  const retry = await claimPages('b');
  assert.equal(retry.claimed, true);
  await pages.query("select finish_resource_publication_refresh($1,'failed')", [retry.request_id]);
  assert.deepEqual(await claimPages('b'), { claimed: false, reason: 'cooldown' });
  await ageRequest('2 minutes');
  assert.equal((await claimPages('b')).claimed, true);
  await assert.rejects(() => claimPages('b', 'schedule'), /Invalid refresh source/);
  await assert.rejects(() => one("select claim_public_page_refresh('bad')"), /Invalid content digest/);
  await clearAll();
});
await test('0033: the automatic refresh waits for a quiet period and never repeats itself', async () => {
  assert.deepEqual(await claimPages('a', 'auto'), { claimed: false, reason: 'up_to_date' });
  await pages.exec("update resources set name='Live C' where published");
  assert.deepEqual(await claimPages('a', 'auto', null, true), { claimed: false, reason: 'settling' });
  await ageChanges('9 minutes');
  assert.deepEqual(await claimPages('a', 'auto', null, true), { claimed: false, reason: 'settling' });
  await ageChanges('2 minutes');
  // Proof that the pages already match wins over the list.
  assert.deepEqual(await claimPages('a', 'auto', null, false), { claimed: false, reason: 'up_to_date' });
  const auto = await claimPages('a', 'auto', null, true);
  assert.equal(auto.claimed, true);
  assert.equal((await freshness()).request.source, 'auto');
  // The build fails. The same content is never requested again automatically.
  await pages.query("select finish_resource_publication_refresh($1,'failed')", [auto.request_id]);
  await ageRequest('20 minutes');
  assert.deepEqual(await claimPages('a', 'auto', null, true), { claimed: false, reason: 'already_requested' });
  // New content within the hour waits; after the hour it may build.
  assert.deepEqual(await claimPages('b', 'auto', null, true), { claimed: false, reason: 'auto_limit' });
  await asOwner();
  await pages.exec("update public_page_state set last_auto_request_at = now() - interval '61 minutes'");
  await asAdmin();
  assert.equal((await claimPages('b', 'auto', null, true)).claimed, true);
  // Content that differs with an empty list (for example service areas) also counts.
  await clearAll();
  assert.equal((await claimPages('c', 'auto', null, true)).claimed, true);
  await clearAll();
});
const key = digestOf('7');
const keyHash = await one("select encode(sha256(convert_to($1,'UTF8')),'hex')", [key]);
const runSchedule = (letter, deployedAt = null, differs = null, useKey = key) =>
  one('select run_public_page_schedule($1,$2,$3,$4)', [useKey, digestOf(letter), deployedAt, differs]);
await test('0033: the nightly function needs the key that an admin registered', async () => {
  await asAnon();
  await assert.rejects(() => runSchedule('a'), /Scheduler key not accepted/);
  await asAdmin();
  await assert.rejects(() => pages.query("select register_public_page_scheduler('short')"), /Invalid scheduler key hash/);
  await pages.query('select register_public_page_scheduler($1)', [keyHash]);
  assert.equal((await freshness()).schedule.key_hash, keyHash);
  await asAnon();
  await assert.rejects(() => runSchedule('a', null, null, digestOf('8')), /Scheduler key not accepted/);
  await assert.rejects(() => runSchedule('a', null, null, keyHash), /Scheduler key not accepted/); // the stored hash is not the key
  await assert.rejects(() => pages.query("select finish_public_page_schedule($1, gen_random_uuid(), 'accepted')", [digestOf('8')]), /Scheduler key not accepted/);
  await assert.rejects(() => pages.query('select * from public_page_state'), /permission denied/);
});
await test('0033: the nightly build runs only when pages are out of date or older than 7 days, once a night', async () => {
  assert.deepEqual(await runSchedule('a', minutesAgo(60), false), { claimed: false, reason: 'up_to_date' });
  assert.deepEqual(await runSchedule('a', minutesAgo(60)), { claimed: false, reason: 'up_to_date' }); // no proof, empty list
  await asAdmin();
  assert.equal((await freshness()).schedule.last_result, 'up_to_date');
  await pages.exec("update resources set name='Live D' where published");
  await asAnon();
  // No proof either way: the database's own list decides.
  const night = await runSchedule('a', minutesAgo(60));
  assert.equal(night.claimed, true);
  await pages.query("select finish_public_page_schedule($1,$2,'accepted')", [key, night.request_id]);
  await asAdmin();
  const state = await freshness();
  assert.equal(state.request.source, 'schedule');
  assert.equal(state.request.outcome, 'accepted');
  assert.equal(state.schedule.last_result, 'requested');
  await ageRequest('30 minutes');
  await asAnon();
  assert.deepEqual(await runSchedule('b', minutesAgo(60), true), { claimed: false, reason: 'already_ran' });
  // The next night. The weekly rebuild runs even when everything matches.
  await asOwner();
  await pages.exec("update public_page_state set last_schedule_request_at = now() - interval '21 hours'; update resource_publication_refresh set requested_at = now() - interval '21 hours'");
  await asAnon();
  assert.deepEqual(await runSchedule('a', minutesAgo(60 * 24 * 6), false), { claimed: false, reason: 'up_to_date' });
  const weekly = await runSchedule('a', minutesAgo(60 * 24 * 8), false);
  assert.equal(weekly.claimed, true);
  await pages.query("select finish_public_page_schedule($1,$2,'failed')", [key, weekly.request_id]);
  await asAdmin();
  assert.equal((await freshness()).schedule.last_result, 'failed');
  assert.equal((await freshness()).request.outcome, 'failed');
});
await test('0033: content that was built and still differs is not rebuilt every night', async () => {
  await clearAll();
  const manual = await claimPages('e', 'admin');
  await pages.query("select finish_resource_publication_refresh($1,'accepted')", [manual.request_id]);
  await ageRequest('30 minutes');
  await asAnon();
  // The build for this content is live (newer than the request), yet it still differs.
  assert.deepEqual(await runSchedule('e', minutesAgo(20), true), { claimed: false, reason: 'built_but_differs' });
  // Different content is a real change: build.
  assert.equal((await runSchedule('f', minutesAgo(20), true)).claimed, true);
  // The next night the live site gives no proof and the list is not empty.
  // The build for this content was already requested: do not repeat it.
  await asAdmin();
  await pages.exec("update resources set name='Live E' where published");
  await asOwner();
  await pages.exec("update public_page_state set last_schedule_request_at = now() - interval '21 hours'; update resource_publication_refresh set requested_at = now() - interval '21 hours', confirmed_at = null, outcome = 'accepted'");
  await asAnon();
  assert.deepEqual(await runSchedule('f'), { claimed: false, reason: 'no_evidence' });
  assert.equal((await runSchedule('9')).claimed, true);
  await asAdmin();
});
await pages.close();
console.log(passed + ' publication database checks passed.');
