// Isolated PostgreSQL tests of migration 0034 (other counties a waitlist
// serves) on top of the unmodified 0020; no network, credentials or production
// records. The public page trigger is the real text of migration 0033.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const migration = (name) => readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const db = new PGlite();

// Just enough of the earlier schema for 0020 to install.
await db.exec(`
  create role anon; create role authenticated;
  create function public.is_admin() returns boolean language sql as $$
    select coalesce(current_setting('test.admin', true),'false') = 'true' $$;
  grant usage on schema public to anon, authenticated;
  create schema app_private;
  grant usage on schema app_private to authenticated;
  create function public.set_updated_at() returns trigger language plpgsql as $$
    begin new.updated_at = clock_timestamp(); return new; end $$;
  create table public.waitlists (
    id text primary key, housing_authority text, program_name text, county text, city text,
    state text, status text not null default 'unknown', application_link text, source_url text,
    last_checked date, notes text, public_notes text, internal_notes text,
    published boolean not null default false,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    auto_check_enabled boolean not null default true, check_failures integer not null default 0,
    last_auto_check_at timestamptz
  );
  create trigger waitlists_set_updated_at before update on public.waitlists
    for each row execute function public.set_updated_at();
  create table public.waitlist_status_history (waitlist_id text, new_status text, changed_at timestamptz);
  create function app_private.waitlists_admin_rows() returns setof public.waitlists
    language sql stable security definer set search_path = '' as $$
    select w.* from public.waitlists w where public.is_admin() $$;
  grant execute on function app_private.waitlists_admin_rows() to authenticated;
`);
await db.exec(migration('0020_affordable_properties.sql'));

// After 0020: the row policies of 0002, the table grants a hosted project gives
// by default, the checker columns of 0032 (added after the admin view was
// made, so the view does not have them), and the public page trigger of 0033.
const pages = migration('0033_public_page_freshness.sql');
const cut = (pattern) => {
  const found = pages.match(pattern);
  assert.ok(found, 'migration 0033 no longer contains ' + pattern);
  return found[0];
};
await db.exec(`
  alter table public.waitlists enable row level security;
  create policy waitlists_public_read on public.waitlists for select to anon, authenticated using (published = true);
  create policy waitlists_admin_read on public.waitlists for select to authenticated using (public.is_admin());
  create policy waitlists_admin_insert on public.waitlists for insert to authenticated with check (public.is_admin());
  create policy waitlists_admin_update on public.waitlists for update to authenticated
    using (public.is_admin()) with check (public.is_admin());
  grant insert, update, delete on public.waitlists to anon, authenticated;
  alter table public.waitlists
    add column check_page_hash text, add column check_page_status text,
    add column check_page_evidence text, add column check_model_read_at timestamptz;
  create table public.public_page_changes (
    id bigint generated always as identity primary key,
    changed_at timestamptz not null default clock_timestamp(), source text not null);
  -- A status change sends alert emails in production. Here it fails the test.
  create function public.no_status_change() returns trigger language plpgsql as $$
    begin raise exception 'status must not be written'; end $$;
  create trigger on_waitlist_status_change after update of status on public.waitlists
    for each row execute function public.no_status_change();
`);
await db.exec(cut(/create or replace function public\.mark_public_pages_changed\(\)[\s\S]*?\n\$\$;/));
await db.exec(cut(/create trigger mark_public_pages_changed\s+after insert or update or delete on public\.waitlists[\s\S]*?\);/));
await db.exec(`
  insert into public.waitlists (id, housing_authority, program_name, county, state, status, published, internal_notes) values
    ('wl-union', 'Example Regional Housing Authority', 'Housing Choice Voucher', 'Union', 'OR', 'open', true, 'staff only'),
    ('wl-linn', 'Example Two County Housing Authority', null, 'Linn', 'OR', 'closed', true, null),
    ('wl-draft', 'Example Draft Authority', null, 'Coos', 'OR', 'unknown', false, null);
  delete from public.public_page_changes;
`);

const rows = async (sql, values = []) => (await db.query(sql, values)).rows;
const scalar = async (sql, values = []) => Object.values((await rows(sql, values))[0])[0];
const as = async (role, admin, fn) => {
  await db.exec(`set role ${role}; select set_config('test.admin', '${admin}', false)`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role; select set_config('test.admin', 'false', false)");
  }
};
const columnsOf = async (view) => (await rows(`select column_name from information_schema.columns
  where table_schema = 'public' and table_name = $1 order by ordinal_position`, [view])).map((row) => row.column_name);
const changes = () => scalar('select count(*)::int from public.public_page_changes');
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('PASS ' + name); };

const before = {
  rows: await rows('select id, status, updated_at::text as updated_at from public.waitlists order by id'),
  publicColumns: await columnsOf('waitlists_public'),
  adminColumns: await columnsOf('waitlists_admin'),
};

await test('migration applies, and applies a second time', async () => {
  await db.exec(migration('0034_waitlist_served_counties.sql'));
  await db.exec("update public.waitlists set served_counties = '{Baker,Grant,Wallowa}' where id = 'wl-union'");
  await db.exec('delete from public.public_page_changes');
  const updated = await scalar("select updated_at::text from public.waitlists where id = 'wl-union'");
  before.rows.find((row) => row.id === 'wl-union').updated_at = updated;
  await db.exec(migration('0034_waitlist_served_counties.sql'));
  assert.deepEqual(await scalar("select served_counties from public.waitlists where id = 'wl-union'"), ['Baker', 'Grant', 'Wallowa']);
});

await test('the migration changes no row: same status, same updated_at, no public page change', async () => {
  assert.deepEqual(await rows('select id, status, updated_at::text as updated_at from public.waitlists order by id'), before.rows);
  assert.deepEqual(await scalar("select served_counties from public.waitlists where id = 'wl-linn'"), []);
  assert.equal(await changes(), 0);
  const column = (await rows(`select data_type, is_nullable, column_default from information_schema.columns
    where table_schema = 'public' and table_name = 'waitlists' and column_name = 'served_counties'`))[0];
  assert.deepEqual(column, { data_type: 'ARRAY', is_nullable: 'NO', column_default: "'{}'::text[]" });
});

await test('the public view keeps its 0020 columns in order and adds served_counties last', async () => {
  const columns = await columnsOf('waitlists_public');
  assert.deepEqual(columns, [...before.publicColumns, 'served_counties']);
  assert.equal(columns.includes('internal_notes'), false);
});

await test('the admin view keeps its columns, adds served_counties, and gains no checker column', async () => {
  const columns = await columnsOf('waitlists_admin');
  assert.deepEqual(columns, [...before.adminColumns, 'served_counties']);
  assert.equal(columns.includes('internal_notes'), true);
  assert.equal(columns.includes('check_page_hash'), false);
});

await test('visitors read the column through the public view, for published rows only', async () => {
  await as('anon', 'false', async () => {
    assert.deepEqual(
      await rows('select id, county, served_counties from public.waitlists_public order by id'),
      [
        { id: 'wl-linn', county: 'Linn', served_counties: [] },
        { id: 'wl-union', county: 'Union', served_counties: ['Baker', 'Grant', 'Wallowa'] },
      ],
    );
    await assert.rejects(() => db.query('select * from public.waitlists'), /permission denied/);
    await assert.rejects(() => db.query('select internal_notes from public.waitlists'), /permission denied/);
    await assert.rejects(() => db.query('select * from public.waitlists_admin'), /permission denied/);
  });
  await as('authenticated', 'false', async () => {
    assert.equal(await scalar('select count(*)::int from public.waitlists_public'), 2);
    assert.equal(await scalar('select count(*)::int from public.waitlists_admin'), 0);
  });
});

await test('an admin reads and saves the column; other people cannot save it', async () => {
  await as('authenticated', 'true', async () => {
    assert.deepEqual(await scalar("select served_counties from public.waitlists_admin where id = 'wl-union'"), ['Baker', 'Grant', 'Wallowa']);
    await db.query("update public.waitlists set served_counties = $1 where id = 'wl-linn'", [['Benton']]);
    await db.query(`insert into public.waitlists (id, housing_authority, county, state, served_counties)
                    values ('wl-new', 'Example New Authority', 'Klamath', 'OR', $1)`, [['Lake']]);
  });
  assert.deepEqual(await scalar("select served_counties from public.waitlists where id = 'wl-linn'"), ['Benton']);
  assert.deepEqual(await scalar("select served_counties from public.waitlists where id = 'wl-new'"), ['Lake']);
  for (const role of ['anon', 'authenticated']) {
    await as(role, 'false', async () => {
      const result = await db.query("update public.waitlists set served_counties = '{Lane}' where id = 'wl-linn'");
      assert.equal(result.affectedRows, 0);
      await assert.rejects(() => db.query(`insert into public.waitlists (id, housing_authority, county, served_counties)
                                           values ('wl-bad', 'x', 'Lane', '{}')`), /row-level security/);
    });
  }
  assert.deepEqual(await scalar("select served_counties from public.waitlists where id = 'wl-linn'"), ['Benton']);
});

await test('the check keeps the list clean', async () => {
  const save = (value) => db.query("update public.waitlists set served_counties = $1::text[] where id = 'wl-draft'", [value]);
  for (const good of [[], ['Curry'], ['Hood River', 'Wasco', 'Sherman'], ['Pend Oreille', 'Grays Harbor', 'Walla Walla']]) {
    await save(good);
  }
  const tooMany = Array.from({ length: 41 }, (_, index) => 'County' + String.fromCharCode(65 + (index % 26)) + (index > 25 ? 'x' : ''));
  for (const bad of [
    [''], [' '], ['Curry', ''], [' Curry'], ['Curry '], ['Curry County'], ['curry county', 'Coos'],
    ['Curry|Coos'], ['Curry', null], ['1st'], ['C'.repeat(41)], tooMany,
  ]) {
    await assert.rejects(() => save(bad), /waitlists_served_counties_check/, JSON.stringify(bad));
  }
  await assert.rejects(
    () => db.query("update public.waitlists set served_counties = '{{Curry,Coos},{Lane,Linn}}' where id = 'wl-draft'"),
    /waitlists_served_counties_check/,
  );
  await assert.rejects(
    () => db.query("update public.waitlists set served_counties = null where id = 'wl-draft'"),
    /not-null constraint/,
  );
  await save(Array.from({ length: 40 }, (_, index) => 'Name' + String.fromCharCode(65 + (index % 26)) + (index > 25 ? 'x' : '')));
  await save([]);
});

await test('a change on a published waitlist is a public page change; drafts and check dates are not', async () => {
  await db.exec('delete from public.public_page_changes');
  await db.exec("update public.waitlists set served_counties = '{Curry}' where id = 'wl-draft'");
  await db.exec("update public.waitlists set last_checked = current_date where id = 'wl-union'");
  await db.exec("update public.waitlists set served_counties = served_counties where id = 'wl-union'");
  assert.equal(await changes(), 0);
  await db.exec("update public.waitlists set served_counties = '{Baker,Grant}' where id = 'wl-union'");
  assert.equal(await changes(), 1);
  assert.equal(await scalar('select source from public.public_page_changes'), 'waitlists');
});

await test('a guarded patch of this one column works, never writes status, and refuses a stale row', async () => {
  const guard = await scalar("select updated_at::text from public.waitlists where id = 'wl-union'");
  const patch = (stamp) => db.query(
    "update public.waitlists set served_counties = $1 where id = 'wl-union' and updated_at = $2::timestamptz",
    [['Baker', 'Grant', 'Wallowa'], stamp],
  );
  assert.equal((await patch(guard)).affectedRows, 1);
  assert.equal((await patch(guard)).affectedRows, 0);
  assert.equal(await scalar("select status from public.waitlists where id = 'wl-union'"), 'open');
  // The fixture trigger proves the point: writing status would have failed.
  await assert.rejects(() => db.exec("update public.waitlists set status = 'closed' where id = 'wl-union'"), /status must not be written/);
});

await db.close();
console.log(passed + ' waitlist served-counties PostgreSQL checks passed; no external database used.');
