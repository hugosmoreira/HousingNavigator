-- Housing Navigator: checker health.
--
-- Background. For eleven days the AI account had no credit. The waitlist
-- checker logged every failure as "classify_failed" and nobody was told. The
-- resource checker would have recorded the same situation as "the provider's
-- page could not be read" and delayed each listing, as if the website were
-- blocked. This migration separates the two cases and adds a daily health check.
--
--   1. A reason on every check. "ai_*" means OUR AI service failed (no credit,
--      bad key, rate limit, outage). "page_*" means the provider's page could
--      not be read. An AI service problem never counts against a listing.
--   2. public.checker_health_report(): one JSON report of the last 24 hours.
--      pg_cron (once a day)
--        -> public.invoke_checker_health()
--        -> Edge Function checker-health (internal secret)
--        -> ONE email, only when something is wrong.
--      The admin dashboard reads the same report (public.admin_checker_health()).
--   3. "Check by hand": published listings whose page failed to be read 3 or
--      more times in a row, and an admin action that stamps today's date.
--   4. Waitlists remember the page the AI last confirmed, so an unchanged page
--      is confirmed again without an AI call (at most 7 days).
--
-- Additive and safe to run twice. Nothing public is edited by this migration.
--
-- Operational steps (once, out of band, because they carry a URL or an address):
--   select vault.create_secret(
--     'https://<project-ref>.supabase.co/functions/v1/checker-health',
--     'internal_checker_health_fn_url',
--     'destination for the daily checker health check');
--   supabase secrets set ADMIN_ALERT_EMAIL=<the address that receives alerts>
--   supabase functions deploy checker-health --no-verify-jwt
-- Without the Vault URL the daily tick logs a warning and does nothing.
-- Full steps: docs/CHECKER_HEALTH.md.
begin;

-- ---------------------------------------------------------------------------
-- 1. Reasons on both check logs
-- ---------------------------------------------------------------------------

alter table public.waitlist_status_checks add column if not exists reason text;
comment on column public.waitlist_status_checks.reason is
  'Short stable code. ai_* = our AI service failed; page_* = the page could not be read; page_unchanged = confirmed without an AI call. Null on rows written before 0032.';

alter table public.resource_source_attempts add column if not exists reason text;
comment on column public.resource_source_attempts.reason is
  'Short stable code. ai_* = our AI service failed; page_* = the page could not be read; page_unchanged = earlier comparison reused. Null on rows written before 0032.';

-- The waitlist log gets one more action: service_problem. Replace the old check,
-- whatever name it has, and add the new one.
do $$
declare
  c record;
begin
  for c in
    select conname
      from pg_catalog.pg_constraint
     where conrelid = 'public.waitlist_status_checks'::regclass
       and contype = 'c'
       and pg_catalog.pg_get_constraintdef(oid) like '%classify_failed%'
  loop
    execute pg_catalog.format('alter table public.waitlist_status_checks drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.waitlist_status_checks
  add constraint waitlist_status_checks_action_check check (action in (
    'confirmed', 'suggested', 'uncertain',
    'insufficient_content', 'fetch_failed', 'classify_failed',
    'service_problem'
  ));

create index if not exists waitlist_status_checks_checked_at_idx
  on public.waitlist_status_checks (checked_at desc);
create index if not exists resource_source_attempts_checked_at_idx
  on public.resource_source_attempts (checked_at desc);
create index if not exists resource_source_attempts_resource_idx
  on public.resource_source_attempts (resource_id, checked_at desc);

-- ---------------------------------------------------------------------------
-- 2. Waitlists remember the page the AI last confirmed
--
-- Operational columns, like check_failures (0012). The public views list their
-- columns, and anon/authenticated column grants do not include these.
-- ---------------------------------------------------------------------------

alter table public.waitlists
  add column if not exists check_page_hash text,
  add column if not exists check_page_status text,
  add column if not exists check_page_evidence text,
  add column if not exists check_model_read_at timestamptz;
comment on column public.waitlists.check_page_hash is
  'Hash of the page text the AI last confirmed. Same hash and same recorded status means the next check needs no AI call. Null after any result that is not a confirmation.';
comment on column public.waitlists.check_model_read_at is
  'When the AI last read and confirmed this page. A stored confirmation is reused for at most 7 days.';

-- ---------------------------------------------------------------------------
-- 3. Resource checks: a new outcome for AI service problems
--
-- Same function as 0031, plus:
--   * outcome 'service_problem' (reason ai_*). It records the attempt and
--     releases the lease. It does NOT touch last_status, failure_count,
--     retry_after, last_error or any finding: the listing is not to blame and
--     stays first in line for the next run.
--   * the reason is stored with every attempt.
-- Still never edits public resources.
-- ---------------------------------------------------------------------------

create or replace function public.complete_resource_source_check(
  p_resource_id uuid,p_lease_token uuid,p_expected_updated_at timestamptz,p_result jsonb
) returns text language plpgsql set search_path='' as $$
declare
  v_row public.resources;
  v_state public.resource_source_states;
  v_status text := p_result->>'status';
  v_fingerprint text := p_result->>'fingerprint';
  v_reason text := p_result->>'reason';
begin
  select * into v_row from public.resources where id=p_resource_id for update;
  if not found then return 'deleted'; end if;
  select * into v_state from public.resource_source_states where resource_id=p_resource_id for update;
  if v_state.lease_token is distinct from p_lease_token then return 'superseded_request'; end if;
  if v_reason is not null and v_reason !~ '^[a-z][a-z_]{1,39}$' then v_reason := null; end if;
  if v_status='service_problem' then
    if v_reason is null or v_reason !~ '^ai_' then raise exception 'Invalid service problem reason'; end if;
    insert into public.resource_source_attempts(resource_id,outcome,reason,error)
      values(p_resource_id,'service_problem',v_reason,left(p_result->>'error',300));
    update public.resource_source_states set last_attempted_at=now(),lease_until=null,lease_token=null
      where resource_id=p_resource_id;
    return 'service_problem';
  end if;
  if v_row.updated_at is distinct from p_expected_updated_at then v_status := 'edit_conflict'; end if;
  if v_status not in ('unchanged','changed','uncertain','unreadable','edit_conflict') then
    raise exception 'Invalid source check outcome';
  end if;
  insert into public.resource_source_attempts(resource_id,outcome,source_hash,error,reason)
    values(p_resource_id,v_status,p_result->>'source_hash',p_result->>'error',v_reason);
  if v_status in ('changed','uncertain') and v_fingerprint is not null then
    update public.resource_source_findings set resolution='superseded',resolved_at=now()
      where resource_id=p_resource_id and resolution='pending' and fingerprint<>v_fingerprint;
    insert into public.resource_source_findings(
      resource_id,resource_name,fingerprint,kind,review_only,source_url,base_updated_at,
      before_fields,proposed_fields,evidence,summary
    ) values (
      p_resource_id,v_row.name,v_fingerprint,p_result->>'kind',
      coalesce((p_result->>'review_only')::boolean,true),p_result->>'source_url',v_row.updated_at,
      p_result->'before_fields',p_result->'proposed_fields',p_result->'evidence',p_result->>'summary'
    ) on conflict(resource_id,fingerprint) do update set
      last_seen_at=now(),
      base_updated_at=case when resource_source_findings.resolution='pending' then excluded.base_updated_at else resource_source_findings.base_updated_at end,
      before_fields=case when resource_source_findings.resolution='pending' then excluded.before_fields else resource_source_findings.before_fields end,
      proposed_fields=case when resource_source_findings.resolution='pending' then excluded.proposed_fields else resource_source_findings.proposed_fields end,
      evidence=case when resource_source_findings.resolution='pending' then excluded.evidence else resource_source_findings.evidence end;
  elsif v_status='unchanged' then
    update public.resource_source_findings set resolution='superseded',resolved_at=now()
      where resource_id=p_resource_id and resolution='pending';
  end if;
  update public.resource_source_states set
    last_attempted_at=now(),
    last_success_at=case when v_status in ('unchanged','changed','uncertain') then now() else last_success_at end,
    checked_resource_updated_at=case when v_status in ('unchanged','changed','uncertain') then v_row.updated_at else checked_resource_updated_at end,
    last_status=v_status,
    source_hash=case when v_status in ('unchanged','changed','uncertain') then p_result->>'source_hash' else source_hash end,
    resource_signature=case when v_status in ('unchanged','changed','uncertain') then p_result->>'resource_signature' else resource_signature end,
    failure_count=case when v_status='unreadable' then failure_count+1 else 0 end,
    retry_after=case when v_status='unreadable' then (p_result->>'retry_after')::timestamptz
      else now()+interval '1 minute' end,
    last_error=p_result->>'error',lease_until=null,lease_token=null
  where resource_id=p_resource_id;
  if v_status in ('changed','uncertain') then
    if exists(select 1 from public.resource_source_findings where resource_id=p_resource_id and resolution='pending') then
      return 'needs_review';
    end if;
    return 'already_reviewed';
  end if;
  return v_status;
end; $$;

revoke all on function public.complete_resource_source_check(uuid,uuid,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.complete_resource_source_check(uuid,uuid,timestamptz,jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 4. The newest AI service problem, for the pause between scheduled runs
--
-- Both checkers share one AI account, so a problem seen by one pauses both.
-- The Edge Functions decide how long to wait (_shared/checkerHealth.ts).
-- ---------------------------------------------------------------------------

create or replace function public.checker_last_ai_problem()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('reason',coalesce(p.reason,'ai_unavailable'),'occurred_at',p.at)
    from (
      select c.reason,c.checked_at as at from public.waitlist_status_checks c
       where c.action='service_problem' and c.checked_at>now()-interval '3 hours'
      union all
      select a.reason,a.checked_at from public.resource_source_attempts a
       where a.outcome='service_problem' and a.checked_at>now()-interval '3 hours'
    ) p
   order by p.at desc
   limit 1;
$$;

revoke all on function public.checker_last_ai_problem() from public,anon,authenticated;
grant execute on function public.checker_last_ai_problem() to service_role;

-- ---------------------------------------------------------------------------
-- 5. "Check by hand"
--
-- Rule (also in docs/CHECKER_HEALTH.md):
--   * Resource: published, and the last 3 or more reads in a row failed
--     (resource_source_states.failure_count >= 3). AI service problems never
--     raise that count.
--   * Waitlist: published, and the last 3 or more checks in a row could not
--     read the page (fetch_failed or insufficient_content). AI service
--     problems are ignored when counting.
--   * And the public date is old: a resource was last checked longer ago than
--     its own check interval (14 or 30 days, 0031); a waitlist longer ago
--     than 7 days. A listing leaves the list when its date is stamped and
--     comes back when the date is old again and the page still cannot be read.
-- ---------------------------------------------------------------------------

create table if not exists public.listing_hand_checks (
  id           bigint generated always as identity primary key,
  kind         text not null check (kind in ('resource','waitlist')),
  listing_id   text not null,
  listing_name text,
  checked_on   date not null,
  checked_at   timestamptz not null default now(),
  checked_by   uuid references auth.users(id) on delete set null
);
comment on table public.listing_hand_checks is
  'Audit log: an admin said "I checked this page by hand today". Written only by mark_listing_checked_by_hand().';
create index if not exists listing_hand_checks_listing_idx
  on public.listing_hand_checks (kind, listing_id, checked_at desc);

alter table public.listing_hand_checks enable row level security;
revoke all on public.listing_hand_checks from public,anon,authenticated;
grant select on public.listing_hand_checks to authenticated;
grant select on public.listing_hand_checks to service_role;
drop policy if exists listing_hand_checks_admin_read on public.listing_hand_checks;
create policy listing_hand_checks_admin_read on public.listing_hand_checks
  for select to authenticated using (public.is_admin());

-- The rule itself. Internal: no admin gate here, so it is not callable by clients.
create or replace function public.checker_hand_check_candidates()
returns table(
  kind text,listing_id text,listing_name text,source_url text,last_attempt_at timestamptz,
  reason text,detail text,failed_reads integer,last_checked_on date,has_pending_review boolean
) language sql stable set search_path='' as $$
  with today as (select (now() at time zone 'America/Los_Angeles')::date as d),
  ranked as (
    select c.waitlist_id,c.action,c.reason,c.error,c.checked_at,
           row_number() over (partition by c.waitlist_id order by c.checked_at desc,c.id desc) as rn
      from public.waitlist_status_checks c
     where c.action<>'service_problem' and c.checked_at>now()-interval '90 days'
  ),
  streaks as (
    select r.waitlist_id,
           coalesce(min(r.rn) filter (where r.action not in ('fetch_failed','insufficient_content'))-1,count(*))::integer as failed_reads
      from ranked r
     group by r.waitlist_id
  )
  select 'resource'::text,r.id::text,r.name,coalesce(r.source_url,r.website),s.last_attempted_at,
         coalesce((select a.reason from public.resource_source_attempts a
                    where a.resource_id=r.id and a.outcome='unreadable'
                    order by a.checked_at desc,a.id desc limit 1),'unreadable'),
         s.last_error,s.failure_count,r.last_verified,
         exists(select 1 from public.resource_source_findings f where f.resource_id=r.id and f.resolution='pending')
    from public.resources r
    join public.resource_source_states s on s.resource_id=r.id
    cross join today t
   where r.published
     and s.failure_count>=3
     and (r.last_verified is null
          or r.last_verified<(t.d-public.resource_source_check_interval(r.category))::date)
  union all
  select 'waitlist'::text,w.id,
         case when nullif(btrim(coalesce(w.program_name,'')),'') is null then w.housing_authority
              else w.housing_authority||' — '||w.program_name end,
         coalesce(w.source_url,w.application_link),l.checked_at,
         coalesce(l.reason,l.action),l.error,k.failed_reads,w.last_checked,
         exists(select 1 from public.waitlist_status_suggestions g where g.waitlist_id=w.id and g.status='pending')
    from public.waitlists w
    join streaks k on k.waitlist_id=w.id
    join ranked l on l.waitlist_id=w.id and l.rn=1
    cross join today t
   where w.published
     and k.failed_reads>=3
     and (w.last_checked is null or w.last_checked<t.d-7);
$$;

revoke all on function public.checker_hand_check_candidates() from public,anon,authenticated;
grant execute on function public.checker_hand_check_candidates() to service_role;

-- The admin's list.
create or replace function public.listings_to_check_by_hand()
returns table(
  kind text,listing_id text,listing_name text,source_url text,last_attempt_at timestamptz,
  reason text,detail text,failed_reads integer,last_checked_on date,has_pending_review boolean
) language plpgsql stable security definer set search_path='' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  return query
  select c.kind,c.listing_id,c.listing_name,c.source_url,c.last_attempt_at,
         c.reason,c.detail,c.failed_reads,c.last_checked_on,c.has_pending_review
    from public.checker_hand_check_candidates() c
   order by c.kind,c.last_checked_on asc nulls first,c.listing_name;
end; $$;

-- "I checked this page by hand today." Stamps the listing's date and nothing
-- else. Re-checks the rule under a row lock. A listing with a pending change
-- is skipped: the admin must review that change first.
-- Returns: checked | pending_review | not_listed | not_found.
create or replace function public.mark_listing_checked_by_hand(p_kind text,p_listing_id text)
returns text language plpgsql security definer set search_path='' as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_uuid uuid;
  v_name text;
  v_pending boolean;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  if p_kind is null or p_kind not in ('resource','waitlist') then raise exception 'Invalid listing kind'; end if;
  if p_listing_id is null or length(p_listing_id)>200 then return 'not_found'; end if;
  if p_kind='resource' then
    begin
      v_uuid := p_listing_id::uuid;
    exception when others then
      return 'not_found';
    end;
    perform 1 from public.resources r where r.id=v_uuid for update;
    if not found then return 'not_found'; end if;
  else
    perform 1 from public.waitlists w where w.id=p_listing_id for update;
    if not found then return 'not_found'; end if;
  end if;
  select c.listing_name,c.has_pending_review into v_name,v_pending
    from public.checker_hand_check_candidates() c
   where c.kind=p_kind and c.listing_id=p_listing_id;
  if not found then return 'not_listed'; end if;
  if v_pending then return 'pending_review'; end if;
  if p_kind='resource' then
    update public.resources set last_verified=v_today where id=v_uuid;
    update public.resource_source_states set last_confirmed_at=now() where resource_id=v_uuid;
  else
    update public.waitlists set last_checked=v_today where id=p_listing_id;
  end if;
  insert into public.listing_hand_checks(kind,listing_id,listing_name,checked_on,checked_by)
    values(p_kind,p_listing_id,v_name,v_today,auth.uid());
  return 'checked';
end; $$;

revoke all on function public.listings_to_check_by_hand() from public,anon;
grant execute on function public.listings_to_check_by_hand() to authenticated;
revoke all on function public.mark_listing_checked_by_hand(text,text) from public,anon;
grant execute on function public.mark_listing_checked_by_hand(text,text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. The health report (service role only)
--
-- "worked" means the page was read and the AI gave an answer (or an unchanged
-- page was confirmed again). "failed" means the page could not be read or the
-- AI answer could not be used. AI service problems are counted on their own.
--
-- listings_newly_failed counts listings that failed in the window, did not
-- work in the window, and did NOT fail in the 7 days before it. Pages that
-- always block robots fail every day; they are known and must not hide a new
-- problem or cause a daily alert.
-- ---------------------------------------------------------------------------

create or replace function public.checker_health_report(p_hours integer default 24)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_hours integer := least(greatest(coalesce(p_hours,24),1),168);
  v_since timestamptz := now()-make_interval(hours => least(greatest(coalesce(p_hours,24),1),168));
  v_before timestamptz;
  v_waitlist jsonb;
  v_resource jsonb;
  v_jobs jsonb := '[]'::jsonb;
  v_cron_available boolean := false;
  v_review jsonb;
  v_ai jsonb;
begin
  v_before := v_since-interval '7 days';

  -- Waitlist checks.
  select jsonb_build_object(
      'ok',count(*) filter (where c.checked_at>=v_since and c.action in ('confirmed','suggested','uncertain')),
      'failed',count(*) filter (where c.checked_at>=v_since and c.action in ('fetch_failed','insufficient_content','classify_failed')),
      'service_problems',count(*) filter (where c.checked_at>=v_since and c.action='service_problem'),
      'reused',count(*) filter (where c.checked_at>=v_since and c.reason='page_unchanged'),
      'last_ok_at',max(c.checked_at) filter (where c.action in ('confirmed','suggested','uncertain')),
      'last_attempt_at',max(c.checked_at),
      'listings_ok',count(distinct c.waitlist_id) filter (where c.checked_at>=v_since and c.action in ('confirmed','suggested','uncertain')))
    into v_waitlist
    from public.waitlist_status_checks c
   where c.checked_at>now()-interval '90 days';
  v_waitlist := v_waitlist || jsonb_build_object(
    'by_reason',(select coalesce(jsonb_object_agg(x.reason,x.n),'{}'::jsonb) from (
        select case when c.action in ('confirmed','suggested','uncertain') then c.action else coalesce(c.reason,c.action) end as reason,
               count(*) as n
          from public.waitlist_status_checks c where c.checked_at>=v_since group by 1) x),
    'listings_newly_failed',(select count(*) from (
        select c.waitlist_id from public.waitlist_status_checks c
         where c.checked_at>=v_since group by c.waitlist_id
        having count(*) filter (where c.action in ('fetch_failed','insufficient_content','classify_failed'))>0
           and count(*) filter (where c.action in ('confirmed','suggested','uncertain'))=0) f
       where not exists(select 1 from public.waitlist_status_checks p
                         where p.waitlist_id=f.waitlist_id and p.checked_at>=v_before and p.checked_at<v_since
                           and p.action in ('fetch_failed','insufficient_content','classify_failed'))),
    'monitored',(select count(*) from public.waitlists w
                  where w.published and w.auto_check_enabled
                    and nullif(btrim(coalesce(w.source_url,w.application_link,'')),'') is not null));

  -- Resource checks.
  select jsonb_build_object(
      'ok',count(*) filter (where a.checked_at>=v_since and a.outcome in ('unchanged','changed','uncertain')),
      'failed',count(*) filter (where a.checked_at>=v_since and a.outcome='unreadable'),
      'service_problems',count(*) filter (where a.checked_at>=v_since and a.outcome='service_problem'),
      'reused',count(*) filter (where a.checked_at>=v_since and a.reason='page_unchanged'),
      'last_ok_at',max(a.checked_at) filter (where a.outcome in ('unchanged','changed','uncertain')),
      'last_attempt_at',max(a.checked_at),
      'listings_ok',count(distinct a.resource_id) filter (where a.checked_at>=v_since and a.outcome in ('unchanged','changed','uncertain')))
    into v_resource
    from public.resource_source_attempts a
   where a.checked_at>now()-interval '90 days';
  v_resource := v_resource || jsonb_build_object(
    'by_reason',(select coalesce(jsonb_object_agg(x.reason,x.n),'{}'::jsonb) from (
        select case when a.outcome in ('unchanged','changed','uncertain') then a.outcome else coalesce(a.reason,a.outcome) end as reason,
               count(*) as n
          from public.resource_source_attempts a where a.checked_at>=v_since group by 1) x),
    'listings_newly_failed',(select count(*) from (
        select a.resource_id from public.resource_source_attempts a
         where a.checked_at>=v_since and a.resource_id is not null group by a.resource_id
        having count(*) filter (where a.outcome='unreadable')>0
           and count(*) filter (where a.outcome in ('unchanged','changed','uncertain'))=0) f
       where not exists(select 1 from public.resource_source_attempts p
                         where p.resource_id=f.resource_id and p.checked_at>=v_before and p.checked_at<v_since
                           and p.outcome='unreadable')),
    -- Due for more than 2 days and not a known unreadable page: the checker should have reached it.
    'overdue',(select count(*) from public.resources r
                 left join public.resource_source_states s on s.resource_id=r.id
                where r.published
                  and nullif(btrim(coalesce(r.source_url,r.website,'')),'') is not null
                  and coalesce(s.failure_count,0)<3
                  and (s.last_success_at is null
                       or s.last_success_at<now()-public.resource_source_check_interval(r.category)-interval '2 days')));

  -- Schedules. pg_cron may be missing (local tests) or unreadable; then the status is "not available".
  if to_regclass('cron.job') is not null then
    begin
      execute $q$
        select coalesce(jsonb_agg(jsonb_build_object(
                 'name',n.name,'exists',j.jobname is not null,'active',coalesce(j.active,false),'schedule',j.schedule)
                 order by n.ord),'[]'::jsonb)
          from unnest(array['check-waitlist-status','check-resource-sources','checker-health'])
               with ordinality as n(name,ord)
          left join cron.job j on j.jobname=n.name
      $q$ into v_jobs;
      v_cron_available := true;
    exception when others then
      v_jobs := '[]'::jsonb;
      v_cron_available := false;
    end;
  end if;

  -- What waits for the admin.
  v_review := jsonb_build_object(
    'waitlist_suggestions',(select jsonb_build_object('pending',count(*),'oldest_at',min(g.created_at))
                              from public.waitlist_status_suggestions g where g.status='pending'),
    'resource_findings',(select jsonb_build_object('pending',count(*),'oldest_at',min(f.created_at))
                           from public.resource_source_findings f where f.resolution='pending'),
    -- Same rule as resource_checks_awaiting_confirmation() in 0031.
    'page_still_matches',(select count(*) from public.resources r
                            join public.resource_source_states s on s.resource_id=r.id
                           where r.published and s.last_status='unchanged'
                             and s.checked_resource_updated_at=r.updated_at
                             and (r.last_verified is null or r.last_verified<(s.last_success_at at time zone 'America/Los_Angeles')::date)
                             and not exists(select 1 from public.resource_source_findings f
                                             where f.resource_id=r.id and f.resolution='pending')),
    'hand_check_resources',(select count(*) from public.checker_hand_check_candidates() c where c.kind='resource'),
    'hand_check_waitlists',(select count(*) from public.checker_hand_check_candidates() c where c.kind='waitlist'));

  -- The newest AI service problem in the window, and whether an AI check worked after it.
  select jsonb_build_object('reason',coalesce(p.reason,'ai_unavailable'),'last_at',p.at,'count',p.total,
           'recovered',
             exists(select 1 from public.waitlist_status_checks c
                     where c.checked_at>p.at and c.action in ('confirmed','suggested','uncertain')
                       and c.reason is distinct from 'page_unchanged')
             or exists(select 1 from public.resource_source_attempts a
                        where a.checked_at>p.at and a.outcome in ('unchanged','changed','uncertain')
                          and a.reason is distinct from 'page_unchanged'))
    into v_ai
    from (
      select q.reason,q.at,count(*) over () as total
        from (
          select c.reason,c.checked_at as at from public.waitlist_status_checks c
           where c.action='service_problem' and c.checked_at>=v_since
          union all
          select a.reason,a.checked_at from public.resource_source_attempts a
           where a.outcome='service_problem' and a.checked_at>=v_since
        ) q
       order by q.at desc
       limit 1
    ) p;

  return jsonb_build_object(
    'generated_at',now(),'window_hours',v_hours,
    'waitlist',v_waitlist,'resource',v_resource,
    'schedules',jsonb_build_object('available',v_cron_available,'jobs',v_jobs),
    'review',v_review,'ai_problem',v_ai);
end; $$;

revoke all on function public.checker_health_report(integer) from public,anon,authenticated;
grant execute on function public.checker_health_report(integer) to service_role;

-- The same report for the admin dashboard.
create or replace function public.admin_checker_health()
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  return public.checker_health_report(24);
end; $$;

revoke all on function public.admin_checker_health() from public,anon;
grant execute on function public.admin_checker_health() to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Cron: once a day. Same pattern and secret as invoke_resource_source_check (0031).
--    select public.invoke_checker_health(true);  -- sends a test email even when all is fine
-- ---------------------------------------------------------------------------

create or replace function public.invoke_checker_health(p_test boolean default false)
returns void
language plpgsql
security definer
set search_path = public, extensions, net, vault
as $$
declare
  secret text;
  fn_url text;
begin
  select decrypted_secret into secret
    from vault.decrypted_secrets
   where name = 'internal_trigger_secret'
   limit 1;

  select decrypted_secret into fn_url
    from vault.decrypted_secrets
   where name = 'internal_checker_health_fn_url'
   limit 1;

  if secret is null or fn_url is null then
    raise warning 'invoke_checker_health: Vault config missing (need internal_trigger_secret + internal_checker_health_fn_url); skipping';
    return;
  end if;

  perform net.http_post(
    url     := fn_url,
    headers := jsonb_build_object(
      'Content-Type',      'application/json',
      'x-internal-secret', secret
    ),
    body    := jsonb_build_object('source', 'cron', 'test', coalesce(p_test, false))
  );
end;
$$;

revoke all on function public.invoke_checker_health(boolean)
  from public, anon, authenticated;

do $$
begin
  create extension if not exists pg_cron;
exception when others then
  raise warning '0032: could not enable pg_cron (%). Enable it in the dashboard and schedule checker-health manually.', sqlerrm;
end $$;

-- Only the new job is touched. The two checker jobs keep their state (on, off or paused).
do $$
declare
  jid int;
begin
  select jobid into jid from cron.job where jobname = 'checker-health' limit 1;
  if jid is not null then
    perform cron.unschedule(jid);
  end if;
  -- 15:20 UTC is early morning Pacific time, all year.
  perform cron.schedule(
    'checker-health',
    '20 15 * * *',
    'select public.invoke_checker_health()'
  );
exception when others then
  raise warning '0032: could not schedule cron job (%). Schedule it manually: select cron.schedule(''checker-health'', ''20 15 * * *'', ''select public.invoke_checker_health()'');', sqlerrm;
end $$;

notify pgrst,'reload schema';
commit;
