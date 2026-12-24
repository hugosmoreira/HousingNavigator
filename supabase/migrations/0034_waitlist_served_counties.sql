-- Housing Navigator: a waitlist can serve more than one county.
--
-- A waitlist row holds one county (`waitlists.county`). Many housing
-- authorities serve several counties with the same list. A visitor who filters
-- the waitlist page by one of the other counties saw nothing.
--
-- This migration adds `waitlists.served_counties`: the OTHER counties the same
-- list serves. `county` stays the main county. The names are counties of the
-- row's own `state`, written like `county` (for example 'Baker', not
-- 'Baker County').
--
-- What changes:
--   1. New column on public.waitlists, default '{}' (no other county).
--   2. A check that keeps the list clean.
--   3. public.waitlists_public returns the column (added at the end).
--   4. public.waitlists_admin returns the column (added at the end). Its other
--      columns stay exactly as they are.
--   5. anon and authenticated may read the new column, like the other public
--      columns. Reading the base table as a whole stays revoked.
--
-- What does not change:
--   * Admin writes. Admins save waitlists straight to the table. The table
--     grant covers every column, and the row policies of migration 0002
--     (waitlists_admin_insert / waitlists_admin_update) decide who may write.
--     So an admin can save the new column and nobody else can.
--   * Alerts and follows. They match on the waitlist id, never on a county.
--   * No row is updated here, so no trigger runs and no email is sent.
--
-- Public pages (migration 0033): the trigger mark_public_pages_changed on
-- waitlists counts every column that is not in its ignored list. This column
-- is not in that list, so a change to it on a published waitlist is a public
-- change and the pages are rebuilt. That is intended. Nothing to change there.
--
-- Additive and safe to run twice. Code that does not know the column keeps
-- working. Requires 0020 (view shape) and 0013 (app_private.waitlists_admin_rows).
begin;

-- 1. The column.
alter table public.waitlists
  add column if not exists served_counties text[] not null default '{}';

comment on column public.waitlists.served_counties is
  'Other counties this waitlist serves, in the row''s own state. The main county stays in county. Names are written like county, for example Baker.';

-- 2. Keep the list clean: one flat list, at most 40 names, no null, no empty
--    name, no space at the start or end, each name 1 to 40 characters, and no
--    "County" at the end of a name. A check cannot loop over a list, so the
--    names are joined and tested as one text: first with nothing between them
--    (only letters, spaces, '.', '-' and the apostrophe are allowed, so no name
--    can hold a '|'), then with '|' between them. A null name becomes an empty
--    name, which fails the pattern.
alter table public.waitlists
  drop constraint if exists waitlists_served_counties_check;
alter table public.waitlists
  add constraint waitlists_served_counties_check check (
    cardinality(served_counties) = 0
    or (
      array_ndims(served_counties) = 1
      and cardinality(served_counties) <= 40
      and array_position(served_counties, null) is null
      and array_to_string(served_counties, '', '') !~ '[^A-Za-z .''-]'
      and array_to_string(served_counties, '|', '')
          ~ '^[A-Za-z]([A-Za-z .''-]{0,38}[A-Za-z.])?(\|[A-Za-z]([A-Za-z .''-]{0,38}[A-Za-z.])?)*$'
      and array_to_string(served_counties, '|', '') !~* ' county(\||$)'
    )
  );

-- 3. Column grant. The public view runs with the caller's rights
--    (security_invoker), so the caller needs to read this column.
grant select (served_counties) on public.waitlists to anon, authenticated;

-- 4. Public view: the 0020 definition, plus the new column at the end.
--    `create or replace view` can only add columns at the end.
create or replace view public.waitlists_public
  with (security_invoker = true) as
  select
    w.id, w.housing_authority, w.program_name, w.county, w.city, w.state,
    w.status, w.application_link, w.source_url, w.last_checked, w.notes,
    w.public_notes, w.published, w.created_at, w.updated_at,
    (
      select max(h.changed_at)
        from public.waitlist_status_history h
       where h.waitlist_id = w.id
         and h.new_status = 'open'
    ) as last_opened_at,
    w.waitlist_type,
    w.affordable_property_id,
    w.served_counties
  from public.waitlists w;

-- 5. Admin view. It was made with `select *`, and a view keeps the column list
--    it had on that day. So the view must be made again to see a new column.
--    A plain `select *` would also add the checker's page memory columns of
--    migration 0032, which the admin screens do not need. This block keeps the
--    view's columns exactly as they are and adds only served_counties.
do $$
declare
  v_columns text;
begin
  select pg_catalog.string_agg(pg_catalog.format('r.%I', a.attname), ', ' order by a.attnum)
    into v_columns
    from pg_catalog.pg_attribute a
   where a.attrelid = pg_catalog.to_regclass('public.waitlists_admin')
     and a.attnum > 0
     and not a.attisdropped
     and a.attname <> 'served_counties';
  if v_columns is null then
    v_columns := 'r.*';
  else
    v_columns := v_columns || ', r.served_counties';
  end if;
  execute pg_catalog.format(
    'create or replace view public.waitlists_admin
       with (security_invoker = true, security_barrier = true) as
       select %s from app_private.waitlists_admin_rows() r',
    v_columns);
end;
$$;

-- Same grants as 0020. `create or replace view` keeps them; stated again so
-- the result does not depend on what ran before.
revoke all on public.waitlists_public from public, anon, authenticated;
revoke all on public.waitlists_admin from public, anon, authenticated;
grant select on public.waitlists_public to anon, authenticated;
grant select on public.waitlists_admin to authenticated;

notify pgrst, 'reload schema';
commit;
