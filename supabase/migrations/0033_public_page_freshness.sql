-- Housing Navigator: public pages follow every admin change (extends 0028).
--
-- The public pages are static files built by Netlify. A listing changed after
-- the last build is only in the database until the next build. Before this
-- migration a build started only when an admin pressed "Refresh public pages"
-- on the Resources screen.
--
-- How it works now:
--
--   1. A cheap trigger on resources, waitlists and affordable_properties writes
--      one row to public_page_changes when a change can be seen by the public:
--      a published row is created, edited or deleted, or a row is published or
--      unpublished. Drafts and internal columns write nothing. The trigger
--      never blocks or fails a save: any error inside it becomes a warning.
--   2. The Netlify function (netlify/functions/resource-publication.ts) reads
--      this list for the admin status box. It also compares the saved public
--      content with the content of the deployed build. When they match, it
--      clears the list (report_public_pages_deployed).
--   3. A build is requested through ONE gate, public_page_refresh_decision().
--      It is reached by three callers:
--        'admin'    the "Refresh public pages" button;
--        'auto'     the open admin site, after a quiet period;
--        'schedule' the nightly Netlify Scheduled Function.
--      The database decides. The caller only starts a build after a claim.
--
-- Coalescing rules (all enforced here, not in the browser):
--   * One build at a time. While a requested build has not been seen on the
--     live site, and it is younger than 15 minutes, no other build starts.
--     Changes saved meanwhile stay in the list for the next build.
--   * 60 seconds between any two requests (same as 0028).
--   * 'auto' waits until 10 minutes pass with no new change, starts at most
--     one build an hour, and never repeats a request for the same content.
--   * 'schedule' starts at most one build per 20 hours, and only when the
--     pages are out of date or the deployed build is older than 7 days.
--
-- Not counted as a change: waitlists.last_checked. The automatic waitlist
-- checker writes that date about once a day for every waitlist. Counting it
-- would start a build every night. Visitors still see the new date, because
-- pages load live data. The prerendered copy gets it with the next build.
--
-- The scheduled function has no admin session. It proves itself with a key
-- that the admin function derives from the build hook secret. Only the SHA-256
-- of that key is stored here (register_public_page_scheduler), so this table
-- never holds the hook or anything that can start a build.
--
-- Additive and safe to run twice. Requires 0028.
begin;

-- 1. Public changes that are not in a confirmed build yet. Insert-only for the
--    trigger, so two saves never wait for each other.
create table if not exists public.public_page_changes (
  id         bigint generated always as identity primary key,
  changed_at timestamptz not null default clock_timestamp(),
  source     text not null
);
alter table public.public_page_changes enable row level security;
revoke all on public.public_page_changes from public, anon, authenticated;
comment on table public.public_page_changes is
  'Public content changes that are not yet in a confirmed build. No policies on purpose: read and written only by the SECURITY DEFINER functions of migration 0033.';

-- 2. One private row of bookkeeping.
create table if not exists public.public_page_state (
  singleton                boolean primary key default true check (singleton),
  deployed_at              timestamptz,
  last_auto_request_at     timestamptz,
  last_schedule_run_at     timestamptz,
  last_schedule_result     text,
  last_schedule_request_at timestamptz,
  scheduler_key_hash       text check (scheduler_key_hash is null or scheduler_key_hash ~ '^[0-9a-f]{64}$')
);
insert into public.public_page_state (singleton) values (true) on conflict (singleton) do nothing;
alter table public.public_page_state enable row level security;
revoke all on public.public_page_state from public, anon, authenticated;
comment on table public.public_page_state is
  'Private bookkeeping for public page refreshes. deployed_at is the build time read from the live site. No policies on purpose.';

-- 3. The 0028 request row also remembers who asked and when the build was seen.
alter table public.resource_publication_refresh
  add column if not exists source text not null default 'admin',
  add column if not exists confirmed_at timestamptz;
alter table public.resource_publication_refresh
  drop constraint if exists resource_publication_refresh_source_check;
alter table public.resource_publication_refresh
  add constraint resource_publication_refresh_source_check
  check (source in ('admin', 'auto', 'schedule'));

-- 4. The trigger. TG_ARGV[0] lists the columns the public never sees.
create or replace function public.mark_public_pages_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_ignored text[] := pg_catalog.string_to_array(coalesce(tg_argv[0], ''), ',');
begin
  if tg_op = 'INSERT' then
    if not new.published then return null; end if;
  elsif tg_op = 'DELETE' then
    if not old.published then return null; end if;
  else
    if not old.published and not new.published then return null; end if;
    if old.published and new.published
       and (pg_catalog.to_jsonb(old) - v_ignored) = (pg_catalog.to_jsonb(new) - v_ignored) then
      return null;
    end if;
  end if;
  insert into public.public_page_changes (source) values (tg_table_name);
  return null;
exception when others then
  -- Bookkeeping must never fail an admin save.
  raise warning 'mark_public_pages_changed skipped: %', sqlerrm;
  return null;
end;
$$;
revoke all on function public.mark_public_pages_changed() from public, anon, authenticated;

drop trigger if exists mark_public_pages_changed on public.resources;
create trigger mark_public_pages_changed
  after insert or update or delete on public.resources
  for each row execute function public.mark_public_pages_changed('internal_notes,created_at,updated_at');

drop trigger if exists mark_public_pages_changed on public.affordable_properties;
create trigger mark_public_pages_changed
  after insert or update or delete on public.affordable_properties
  for each row execute function public.mark_public_pages_changed('internal_notes,created_at,updated_at');

drop trigger if exists mark_public_pages_changed on public.waitlists;
-- The last four names are the checker's page memory (migration 0032). A name
-- that does not exist yet is simply ignored. Trigger arguments must be one
-- plain string.
create trigger mark_public_pages_changed
  after insert or update or delete on public.waitlists
  for each row execute function public.mark_public_pages_changed(
    'internal_notes,created_at,updated_at,auto_check_enabled,check_failures,last_auto_check_at,last_checked,check_page_hash,check_page_status,check_page_evidence,check_model_read_at');

-- 5. Internal helpers. Not executable by any client role.

-- Remember the newest build seen on the live site. A build made after the
-- last request ends that request's "build is running" window.
create or replace function public.public_pages_note_deployed(p_deployed_at timestamptz)
returns void language plpgsql set search_path = '' as $$
begin
  if p_deployed_at is null or p_deployed_at > now() + interval '10 minutes' then return; end if;
  update public.public_page_state
     set deployed_at = greatest(coalesce(deployed_at, p_deployed_at), p_deployed_at)
   where singleton;
  update public.resource_publication_refresh
     set confirmed_at = p_deployed_at
   where singleton and outcome <> 'failed' and confirmed_at is null
     and p_deployed_at > requested_at;
end;
$$;

create or replace function public.public_page_freshness_json()
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'now', now(),
    'waiting_count', (select count(*) from public.public_page_changes),
    'waiting_since', (select min(changed_at) from public.public_page_changes),
    'last_change_at', (select max(changed_at) from public.public_page_changes),
    'last_change_id', (select coalesce(max(id), 0) from public.public_page_changes),
    'sources', (select coalesce(pg_catalog.jsonb_agg(distinct source), '[]'::jsonb) from public.public_page_changes),
    'deployed_at', s.deployed_at,
    'last_auto_request_at', s.last_auto_request_at,
    'schedule', pg_catalog.jsonb_build_object(
      'last_run_at', s.last_schedule_run_at,
      'last_result', s.last_schedule_result,
      'last_request_at', s.last_schedule_request_at,
      'key_hash', s.scheduler_key_hash),
    'request', (
      select pg_catalog.jsonb_build_object(
        'request_id', r.request_id, 'content_digest', r.content_digest,
        'requested_at', r.requested_at, 'outcome', r.outcome,
        'source', r.source, 'confirmed_at', r.confirmed_at)
        from public.resource_publication_refresh r where r.singleton)
  )
  from public.public_page_state s where s.singleton;
$$;

-- The single gate for every build request.
create or replace function public.public_page_refresh_decision(
  p_digest text, p_source text, p_deployed_at timestamptz, p_content_differs boolean
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v public.resource_publication_refresh;
  v_found boolean;
  s public.public_page_state;
  v_waiting boolean;
  v_last_change timestamptz;
  v_need boolean;
  v_id uuid;
  v_now timestamptz;
  v_no constant jsonb := pg_catalog.jsonb_build_object('claimed', false);
begin
  if p_digest is null or p_digest !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid content digest';
  end if;
  if p_source is null or p_source not in ('admin', 'auto', 'schedule') then
    raise exception 'Invalid refresh source';
  end if;
  -- Same lock as 0028: one decision at a time across all sessions.
  perform pg_catalog.pg_advisory_xact_lock(628028);
  insert into public.public_page_state (singleton) values (true) on conflict (singleton) do nothing;
  perform public.public_pages_note_deployed(p_deployed_at);
  select * into v from public.resource_publication_refresh where singleton;
  v_found := found;
  select * into s from public.public_page_state where singleton;
  select count(*) > 0, max(changed_at) into v_waiting, v_last_change from public.public_page_changes;

  -- One build at a time.
  if v_found and v.outcome <> 'failed' and v.confirmed_at is null
     and v.requested_at > now() - interval '15 minutes' then
    return v_no || pg_catalog.jsonb_build_object('reason',
      case when v.content_digest = p_digest then 'already_requested' else 'in_progress' end);
  end if;
  if v_found and v.requested_at > now() - interval '60 seconds' then
    return v_no || pg_catalog.jsonb_build_object('reason', 'cooldown');
  end if;

  if p_source = 'auto' then
    -- Proof that the pages match wins over the change list.
    if p_content_differs is false or not (v_waiting or coalesce(p_content_differs, false)) then
      return v_no || pg_catalog.jsonb_build_object('reason', 'up_to_date');
    end if;
    if v_last_change is not null and v_last_change > now() - interval '10 minutes' then
      return v_no || pg_catalog.jsonb_build_object('reason', 'settling');
    end if;
    -- A failed or unfinished build for the same content needs a person.
    if v_found and v.content_digest = p_digest then
      return v_no || pg_catalog.jsonb_build_object('reason', 'already_requested');
    end if;
    if s.last_auto_request_at is not null and s.last_auto_request_at > now() - interval '60 minutes' then
      return v_no || pg_catalog.jsonb_build_object('reason', 'auto_limit');
    end if;
  elsif p_source = 'schedule' then
    if s.last_schedule_request_at is not null and s.last_schedule_request_at > now() - interval '20 hours' then
      return v_no || pg_catalog.jsonb_build_object('reason', 'already_ran');
    end if;
    v_need := coalesce(p_content_differs, v_waiting);
    if coalesce(p_deployed_at, s.deployed_at) < now() - interval '7 days' then
      null; -- Weekly rebuild: always allowed.
    elsif not v_need then
      return v_no || pg_catalog.jsonb_build_object('reason', 'up_to_date');
    elsif v_found and v.content_digest = p_digest and v.confirmed_at is not null then
      -- A build for exactly this content was already deployed. Building again
      -- every night would not help; the admin status shows a warning instead.
      return v_no || pg_catalog.jsonb_build_object('reason', 'built_but_differs');
    elsif v_found and v.content_digest = p_digest and v.outcome <> 'failed' and p_content_differs is null then
      -- A build for this content was already requested, and the live site
      -- gives no proof either way. Do not repeat it night after night.
      return v_no || pg_catalog.jsonb_build_object('reason', 'no_evidence');
    end if;
  end if;

  v_id := gen_random_uuid();
  v_now := clock_timestamp();
  insert into public.resource_publication_refresh
    (singleton, request_id, content_digest, requested_at, outcome, source, confirmed_at)
    values (true, v_id, p_digest, v_now, 'requested', p_source, null)
    on conflict (singleton) do update set request_id = excluded.request_id,
      content_digest = excluded.content_digest, requested_at = excluded.requested_at,
      outcome = excluded.outcome, source = excluded.source, confirmed_at = null;
  update public.public_page_state set
    last_auto_request_at = case when p_source = 'auto' then v_now else last_auto_request_at end,
    last_schedule_request_at = case when p_source = 'schedule' then v_now else last_schedule_request_at end
   where singleton;
  return pg_catalog.jsonb_build_object('claimed', true, 'request_id', v_id);
end;
$$;

create or replace function public.public_page_scheduler_key_ok(p_key text)
returns boolean language sql stable set search_path = '' as $$
  select p_key is not null and p_key ~ '^[0-9a-f]{64}$' and exists (
    select 1 from public.public_page_state s
     where s.singleton and s.scheduler_key_hash =
       pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_key, 'UTF8')), 'hex'));
$$;

revoke all on function public.public_pages_note_deployed(timestamptz) from public, anon, authenticated;
revoke all on function public.public_page_freshness_json() from public, anon, authenticated;
revoke all on function public.public_page_refresh_decision(text, text, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.public_page_scheduler_key_ok(text) from public, anon, authenticated;

-- 6. Admin functions.

create or replace function public.public_page_freshness()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return public.public_page_freshness_json();
end;
$$;

-- p_current means: the caller compared the saved public content with the
-- deployed build and they match. p_through_change_id is last_change_id as read
-- BEFORE that comparison, so a change saved during the comparison is kept.
create or replace function public.report_public_pages_deployed(
  p_deployed_at timestamptz, p_current boolean default false, p_through_change_id bigint default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform pg_catalog.pg_advisory_xact_lock(628028);
  insert into public.public_page_state (singleton) values (true) on conflict (singleton) do nothing;
  perform public.public_pages_note_deployed(p_deployed_at);
  if p_current is true and p_through_change_id is not null then
    delete from public.public_page_changes where id <= p_through_change_id;
  end if;
  return public.public_page_freshness_json();
end;
$$;

create or replace function public.claim_public_page_refresh(
  p_digest text, p_source text default 'admin',
  p_deployed_at timestamptz default null, p_content_differs boolean default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required'; end if;
  if p_source is null or p_source not in ('admin', 'auto') then
    raise exception 'Invalid refresh source';
  end if;
  return public.public_page_refresh_decision(p_digest, p_source, p_deployed_at, p_content_differs);
end;
$$;

-- The 0028 entry point now goes through the same gate, so there is only one
-- set of rules. Same name, arguments and grants as before.
create or replace function public.claim_resource_publication_refresh(p_digest text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required'; end if;
  return public.public_page_refresh_decision(p_digest, 'admin', null, null);
end;
$$;

create or replace function public.register_public_page_scheduler(p_key_hash text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid scheduler key hash';
  end if;
  insert into public.public_page_state (singleton, scheduler_key_hash) values (true, p_key_hash)
    on conflict (singleton) do update set scheduler_key_hash = excluded.scheduler_key_hash;
end;
$$;

-- 7. Scheduled function. It calls with the public anon key, so these two are
--    open to anon, and every call must carry the registered scheduler key.

create or replace function public.run_public_page_schedule(
  p_key text, p_digest text,
  p_deployed_at timestamptz default null, p_content_differs boolean default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  if not public.public_page_scheduler_key_ok(p_key) then
    raise exception 'Scheduler key not accepted' using errcode = '42501';
  end if;
  v := public.public_page_refresh_decision(p_digest, 'schedule', p_deployed_at, p_content_differs);
  update public.public_page_state set
    last_schedule_run_at = now(),
    last_schedule_result = case when (v->>'claimed')::boolean then 'requested' else v->>'reason' end
   where singleton;
  return v;
end;
$$;

create or replace function public.finish_public_page_schedule(
  p_key text, p_request_id uuid, p_outcome text
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.public_page_scheduler_key_ok(p_key) then
    raise exception 'Scheduler key not accepted' using errcode = '42501';
  end if;
  if p_outcome is null or p_outcome not in ('accepted', 'failed') then
    raise exception 'Invalid refresh outcome';
  end if;
  update public.resource_publication_refresh set outcome = p_outcome
   where singleton and request_id = p_request_id and outcome = 'requested' and source = 'schedule';
  if found and p_outcome = 'failed' then
    update public.public_page_state set last_schedule_result = 'failed' where singleton;
  end if;
end;
$$;

revoke all on function public.public_page_freshness() from public, anon, authenticated;
revoke all on function public.report_public_pages_deployed(timestamptz, boolean, bigint) from public, anon, authenticated;
revoke all on function public.claim_public_page_refresh(text, text, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.claim_resource_publication_refresh(text) from public, anon, authenticated;
revoke all on function public.register_public_page_scheduler(text) from public, anon, authenticated;
revoke all on function public.run_public_page_schedule(text, text, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.finish_public_page_schedule(text, uuid, text) from public, anon, authenticated;
grant execute on function public.public_page_freshness() to authenticated;
grant execute on function public.report_public_pages_deployed(timestamptz, boolean, bigint) to authenticated;
grant execute on function public.claim_public_page_refresh(text, text, timestamptz, boolean) to authenticated;
grant execute on function public.claim_resource_publication_refresh(text) to authenticated;
grant execute on function public.register_public_page_scheduler(text) to authenticated;
grant execute on function public.run_public_page_schedule(text, text, timestamptz, boolean) to anon;
grant execute on function public.finish_public_page_schedule(text, uuid, text) to anon;

notify pgrst, 'reload schema';
commit;
