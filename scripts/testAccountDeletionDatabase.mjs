// Isolated real PostgreSQL (PGlite) test of what deleting an account removes.
// It runs the unmodified migrations 0004 (the personal tables) and 0018 (the
// administrator audit trail), then deletes an auth user the way the
// `delete-account` Edge Function does. Never connects to Supabase.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const db = new PGlite({ extensions: { pgcrypto } });
const read = (name) => readFileSync(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8');
const leavingId = '10000000-0000-4000-8000-000000000001';
const stayingId = '10000000-0000-4000-8000-000000000002';
const adminId = '10000000-0000-4000-8000-000000000003';
const resourceId = '20000000-0000-4000-8000-000000000001';
const PERSONAL = [
  ['profiles', 'id'],
  ['saved_resources', 'user_id'],
  ['waitlist_alerts', 'user_id'],
  ['notification_events', 'user_id'],
];
let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log('PASS ' + name);
}
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
const count = (table, column, id) => scalar(`select count(*)::int from public.${table} where ${column} = $1`, [id]);
async function asRole(role, fn) {
  await db.exec('set role ' + role);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
}

try {
  // ---------- what 0004 and 0018 expect to find, and nothing more ----------
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text);
    create function auth.uid() returns uuid language sql as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    create function public.set_updated_at() returns trigger language plpgsql as $$
      begin new.updated_at = now(); return new; end $$;
    create table public.resources(id uuid primary key);
    create table public.waitlists(id text primary key);
    create table public.admin_users(user_id uuid primary key references auth.users(id) on delete cascade);
    create function public.is_admin() returns boolean language sql security definer set search_path = '' as $$
      select exists(select 1 from public.admin_users where user_id = auth.uid()) $$;
  `);

  await test('migrations 0004 and 0018 apply unmodified', async () => {
    await db.exec(read('0004_public_users.sql'));
    await db.exec(read('0018_admin_user_management.sql'));
  });

  await db.query('insert into public.resources values($1)', [resourceId]);
  await db.query("insert into public.waitlists values('wl-1')");
  await db.query(
    "insert into auth.users values($1,'leaving@example.com'),($2,'staying@example.com'),($3,'admin@example.com')",
    [leavingId, stayingId, adminId],
  );
  await db.query('insert into public.admin_users values($1)', [adminId]);
  for (const id of [leavingId, stayingId]) {
    await db.query('insert into public.saved_resources(user_id, resource_id) values($1,$2)', [id, resourceId]);
    await db.query("insert into public.waitlist_alerts(user_id, waitlist_id) values($1,'wl-1')", [id]);
    await db.query(
      "insert into public.notification_events(user_id, event_type, title) values($1,'waitlist_status_change','A list opened')",
      [id],
    );
  }
  // An administrator once blocked and unblocked the account that is leaving.
  await db.query(
    "insert into public.admin_user_actions(actor_user_id, target_user_id, target_email, action) values($1,$2,'leaving@example.com','block'),($1,$2,'leaving@example.com','unblock')",
    [adminId, leavingId],
  );

  await test('signing up made a profile, and both people have a row in every personal table', async () => {
    for (const id of [leavingId, stayingId]) {
      for (const [table, column] of PERSONAL) assert.equal(await count(table, column, id), 1, table);
    }
    assert.equal(await scalar('select email from public.profiles where id = $1', [leavingId]), 'leaving@example.com');
  });

  await test('the function can read the three tables it checks afterwards', async () => {
    await asRole('service_role', async () => {
      for (const [table, column] of PERSONAL.slice(0, 3)) {
        assert.equal(await count(table, column, leavingId), 1, table);
      }
      assert.equal(await scalar('select count(*)::int from public.admin_users where user_id = $1', [leavingId]), 0);
    });
  });

  await test('deleting the auth user removes every personal row of that person', async () => {
    await db.query('delete from auth.users where id = $1', [leavingId]);
    for (const [table, column] of PERSONAL) assert.equal(await count(table, column, leavingId), 0, table);
    assert.equal(
      await scalar("select count(*)::int from public.profiles where email = 'leaving@example.com'"),
      0,
      'the email address is gone from profiles',
    );
  });

  await test('nobody else loses anything, and the listings stay', async () => {
    for (const [table, column] of PERSONAL) assert.equal(await count(table, column, stayingId), 1, table);
    assert.equal(await scalar('select count(*)::int from public.resources'), 1);
    assert.equal(await scalar('select count(*)::int from public.waitlists'), 1);
    assert.equal(await scalar('select count(*)::int from public.admin_users'), 1);
  });

  await test('kept on purpose: the record of an administrator action on the account', async () => {
    // /delete-account/ on the website tells people this record is kept.
    assert.equal(
      await scalar('select count(*)::int from public.admin_user_actions where target_user_id = $1', [leavingId]),
      2,
    );
  });

  await test('deleting the same account again changes nothing', async () => {
    await db.query('delete from auth.users where id = $1', [leavingId]);
    for (const [table, column] of PERSONAL) assert.equal(await count(table, column, stayingId), 1, table);
  });

  console.log(`\n${passed} account deletion database tests passed`);
} finally {
  await db.close();
}
