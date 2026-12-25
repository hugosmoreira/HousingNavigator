-- Housing Navigator: usage counts, with no personal data.
--
-- The site could not show how much it is used. Listing pages were not counted
-- at all. This migration adds daily totals that the site itself keeps:
--
--   page_view      a public page was opened (the page name; for a county page
--                  also the county)
--   listing_view   a resource, waitlist or property page was opened
--   phone_click    a phone number on a listing was tapped
--   website_click  a link to the provider's own website was opened
--   county_filter  a list was filtered by one county
--
-- What is stored: one row per day and per counted thing, with a number.
-- What is NOT stored: no visitor, no account, no IP address, no time of day,
-- no search text, no address of the page the visitor came from. A row cannot
-- be linked to a person, because it is only a total.
--
-- How it is written: the browser calls public.record_usage(). That function
-- checks every value and adds 1 to a row. Nobody can read or write the table
-- directly. For a listing event the county comes from the listing in the
-- database, not from the browser, and the listing must be published.
--
-- How it is read: admins call public.usage_report(days).
--
-- Limits, on purpose:
--   * Anyone can call record_usage, so the numbers can be pushed up by a
--     script. They show interest, not exact people. To keep such a script from
--     filling the table, at most 3000 different rows are created per day, and
--     one row stops at 1,000,000.
--   * The site counts a thing once per page load, and not for a browser that
--     asks not to be tracked. That logic is in the site (src/lib/usage.ts).
--
-- No existing table changes. No trigger. Safe to run twice.
begin;

create table if not exists public.usage_counts (
  day     date    not null,
  event   text    not null check (event in ('page_view','listing_view','phone_click','website_click','county_filter')),
  -- listing events: resource | waitlist | property. county_filter: which list. page_view: ''.
  kind    text    not null default '',
  -- page_view: the page name. listing events: the listing id. county_filter: ''.
  subject text    not null default '',
  state   text    not null default '',
  county  text    not null default '',
  count   integer not null default 0 check (count >= 0),
  primary key (day, event, kind, subject, state, county)
);

comment on table public.usage_counts is
  'Daily usage totals. No visitor, account, IP address or time of day. Written only by record_usage(), read only by usage_report().';

alter table public.usage_counts enable row level security;
-- No policy: with row level security on, no client role can read or write a row.
revoke all on public.usage_counts from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Write: one checked +1
-- ---------------------------------------------------------------------------
create or replace function public.record_usage(
  p_event   text,
  p_kind    text default null,
  p_subject text default null,
  p_state   text default null,
  p_county  text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_day     date := (pg_catalog.now() at time zone 'America/Los_Angeles')::date;
  v_event   text := coalesce(p_event, '');
  v_kind    text := coalesce(p_kind, '');
  v_subject text := coalesce(p_subject, '');
  v_state   text := coalesce(p_state, '');
  v_county  text := coalesce(p_county, '');
  v_found   boolean := false;
begin
  -- Anything that does not fit is dropped without an error: a counter must
  -- never break a page.
  if v_event = 'page_view' then
    if v_subject !~ '^[a-z][a-z0-9_]{0,79}$' then return; end if;
    v_kind := '';
    if v_state = '' and v_county = '' then
      null;
    elsif v_state !~ '^(OR|WA)$' or v_county !~ '^[A-Za-z][A-Za-z .''-]{1,39}$' then
      return;
    end if;

  elsif v_event in ('listing_view', 'phone_click', 'website_click') then
    if pg_catalog.length(v_subject) > 200 then return; end if;
    -- The county is read from the published listing. The browser's value is ignored.
    if v_kind = 'resource' then
      if v_subject !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return; end if;
      select true, coalesce(r.state, ''), coalesce(r.county, '') into v_found, v_state, v_county
        from public.resources r where r.id = v_subject::uuid and r.published;
    elsif v_kind = 'waitlist' then
      select true, coalesce(w.state, ''), coalesce(w.county, '') into v_found, v_state, v_county
        from public.waitlists w where w.id = v_subject and w.published;
    elsif v_kind = 'property' then
      if v_subject !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return; end if;
      select true, coalesce(p.state, ''), coalesce(p.county, '') into v_found, v_state, v_county
        from public.affordable_properties p where p.id = v_subject::uuid and p.published;
    else
      return;
    end if;
    if not coalesce(v_found, false) then return; end if;

  elsif v_event = 'county_filter' then
    if v_kind not in ('resources', 'waitlists', 'properties') then return; end if;
    if v_state !~ '^(OR|WA)?$' or v_county !~ '^[A-Za-z][A-Za-z .''-]{1,39}$' then return; end if;
    v_subject := '';

  else
    return;
  end if;

  update public.usage_counts u
     set count = least(u.count + 1, 1000000)
   where u.day = v_day and u.event = v_event and u.kind = v_kind
     and u.subject = v_subject and u.state = v_state and u.county = v_county;
  if found then return; end if;

  -- A new row. Stop at 3000 different rows per day, so a script cannot fill the table.
  if (select pg_catalog.count(*) from public.usage_counts u where u.day = v_day) >= 3000 then return; end if;

  insert into public.usage_counts as u (day, event, kind, subject, state, county, count)
  values (v_day, v_event, v_kind, v_subject, v_state, v_county, 1)
  on conflict (day, event, kind, subject, state, county)
  do update set count = least(u.count + 1, 1000000);
end;
$$;

revoke all on function public.record_usage(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_usage(text, text, text, text, text) to anon, authenticated;

comment on function public.record_usage(text, text, text, text, text) is
  'Adds 1 to a daily usage total after checking every value. Stores nothing about the caller.';

-- ---------------------------------------------------------------------------
-- Read: the admin report
-- ---------------------------------------------------------------------------
create or replace function public.usage_report(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days  integer := least(greatest(coalesce(p_days, 30), 1), 366);
  v_to    date := (pg_catalog.now() at time zone 'America/Los_Angeles')::date;
  v_from  date;
  v_since timestamptz;
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;
  v_from := v_to - (v_days - 1);
  v_since := (v_from::timestamp at time zone 'America/Los_Angeles');

  return pg_catalog.jsonb_build_object(
    'days', v_days,
    'from_day', v_from,
    'to_day', v_to,
    'first_day', (select pg_catalog.min(u.day) from public.usage_counts u),
    'totals', (
      select pg_catalog.jsonb_build_object(
        'page_view',     coalesce(pg_catalog.sum(u.count) filter (where u.event = 'page_view'), 0),
        'listing_view',  coalesce(pg_catalog.sum(u.count) filter (where u.event = 'listing_view'), 0),
        'phone_click',   coalesce(pg_catalog.sum(u.count) filter (where u.event = 'phone_click'), 0),
        'website_click', coalesce(pg_catalog.sum(u.count) filter (where u.event = 'website_click'), 0),
        'county_filter', coalesce(pg_catalog.sum(u.count) filter (where u.event = 'county_filter'), 0))
      from public.usage_counts u where u.day between v_from and v_to),
    'by_day', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(d) order by d.day), '[]'::jsonb) from (
        select u.day,
               coalesce(pg_catalog.sum(u.count) filter (where u.event = 'page_view'), 0) as page_view,
               coalesce(pg_catalog.sum(u.count) filter (where u.event = 'listing_view'), 0) as listing_view,
               coalesce(pg_catalog.sum(u.count) filter (where u.event = 'phone_click'), 0) as phone_click,
               coalesce(pg_catalog.sum(u.count) filter (where u.event = 'website_click'), 0) as website_click
          from public.usage_counts u where u.day between v_from and v_to group by u.day) d),
    'pages', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p) order by p.views desc, p.page), '[]'::jsonb) from (
        select u.subject as page, pg_catalog.sum(u.count) as views
          from public.usage_counts u
         where u.day between v_from and v_to and u.event = 'page_view'
         group by u.subject order by 2 desc, 1 limit 60) p),
    'counties', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) order by c.total desc, c.state, c.county), '[]'::jsonb) from (
        select x.state, x.county,
               pg_catalog.sum(x.county_page_views) as county_page_views,
               pg_catalog.sum(x.listing_views) as listing_views,
               pg_catalog.sum(x.phone_clicks) as phone_clicks,
               pg_catalog.sum(x.website_clicks) as website_clicks,
               pg_catalog.sum(x.filter_uses) as filter_uses,
               pg_catalog.sum(x.follows) as follows,
               pg_catalog.sum(x.new_follows) as new_follows,
               pg_catalog.sum(x.county_page_views + x.listing_views + x.phone_clicks + x.website_clicks + x.filter_uses) as total
          from (
            select u.state, u.county,
                   case when u.event = 'page_view' then u.count else 0 end as county_page_views,
                   case when u.event = 'listing_view' then u.count else 0 end as listing_views,
                   case when u.event = 'phone_click' then u.count else 0 end as phone_clicks,
                   case when u.event = 'website_click' then u.count else 0 end as website_clicks,
                   case when u.event = 'county_filter' then u.count else 0 end as filter_uses,
                   0 as follows, 0 as new_follows
              from public.usage_counts u
             where u.day between v_from and v_to and u.county <> ''
            union all
            -- Waitlist follows come from the real table, not from a counter.
            select coalesce(w.state, ''), w.county, 0, 0, 0, 0, 0,
                   1, case when a.created_at >= v_since then 1 else 0 end
              from public.waitlist_alerts a join public.waitlists w on w.id = a.waitlist_id
          ) x
         group by x.state, x.county) c),
    'listings', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l) order by l.views desc, l.phone_clicks desc, l.name), '[]'::jsonb) from (
        select t.kind, t.id, t.state, t.county, t.views, t.phone_clicks, t.website_clicks,
               coalesce(
                 (select r.name from public.resources r where t.kind = 'resource' and r.id::text = t.id),
                 (select pg_catalog.concat_ws(', ', w.housing_authority, w.program_name) from public.waitlists w where t.kind = 'waitlist' and w.id = t.id),
                 (select p.name from public.affordable_properties p where t.kind = 'property' and p.id::text = t.id),
                 '(removed listing)') as name
          from (
            select u.kind, u.subject as id, pg_catalog.max(u.state) as state, pg_catalog.max(u.county) as county,
                   coalesce(pg_catalog.sum(u.count) filter (where u.event = 'listing_view'), 0) as views,
                   coalesce(pg_catalog.sum(u.count) filter (where u.event = 'phone_click'), 0) as phone_clicks,
                   coalesce(pg_catalog.sum(u.count) filter (where u.event = 'website_click'), 0) as website_clicks
              from public.usage_counts u
             where u.day between v_from and v_to and u.event in ('listing_view', 'phone_click', 'website_click')
             group by u.kind, u.subject
             order by 5 desc, 6 desc limit 100) t) l),
    'people', pg_catalog.jsonb_build_object(
      'accounts', (select pg_catalog.count(*) from public.profiles),
      'new_accounts', (select pg_catalog.count(*) from public.profiles p where p.created_at >= v_since),
      'waitlist_follows', (select pg_catalog.count(*) from public.waitlist_alerts),
      'new_waitlist_follows', (select pg_catalog.count(*) from public.waitlist_alerts a where a.created_at >= v_since),
      'people_following', (select pg_catalog.count(distinct a.user_id) from public.waitlist_alerts a),
      'saved_resources', (select pg_catalog.count(*) from public.saved_resources),
      'new_saved_resources', (select pg_catalog.count(*) from public.saved_resources s where s.created_at >= v_since))
  );
end;
$$;

revoke all on function public.usage_report(integer) from public, anon, authenticated;
grant execute on function public.usage_report(integer) to authenticated;

comment on function public.usage_report(integer) is
  'Admin only. Usage totals for the last N days (1 to 366), by day, page, county and listing, plus counts of accounts and follows.';

notify pgrst, 'reload schema';
commit;
