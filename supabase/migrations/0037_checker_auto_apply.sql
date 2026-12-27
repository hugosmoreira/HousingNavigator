-- Housing Navigator: the checkers apply clear changes by themselves.
--
-- Problem
-- -------
-- Both checkers only suggested. A person had to approve every change at
-- /admin/review and in Resources. The project has one admin. In December 2026
-- a waitlist change had waited 64 days, 49 resource changes waited, and 118
-- listings waited for one click that said "the page still matches". The
-- public pages stayed wrong or looked old, and a reminder email came every day.
--
-- Fix
-- ---
-- A switch, public.checker_automation, one row. Both parts are ON after this
-- migration. Switch a part off with one UPDATE (see docs/CHECKER_HEALTH.md).
--
-- Waitlists (when waitlist_auto_apply is on):
--   * The checker still writes a suggestion on the first read. It never
--     changes a status on one read.
--   * When a later read, at least half a day after the first, finds the same
--     change, with a quote that is on the page and high confidence, the
--     checker calls auto_apply_waitlist_suggestion(). The rules are in
--     supabase/functions/_shared/waitlistAutoApply.ts.
--   * The function checks again, under a row lock, that the waitlist is
--     published and still has the status the suggestion started from. Then it
--     sets the status, the date and a new public note. The old note described
--     the old status; it is kept in previous_public_notes.
--   * The status change runs the existing trigger (0009/0010). So people who
--     follow a list get the alert email when it opens, the same as after an
--     approval by a person.
--   * A suggestion that was not seen again for 14 days is closed ('expired').
--
-- Resources (when resource_auto_apply is on):
--   * "Page still matches": the listing's last_verified date is set to the day
--     the page was read. No click.
--   * A change with a quote for every field (description, who qualifies, cost,
--     public note, phone, how to apply, referral) is applied. These are the
--     same fields and the same checks as the Accept button (0026).
--   * "Not sure" results are no longer put in the review list. The attempt is
--     still logged, and the listing keeps its old date.
--   * NOT automatic: a closure notice, and a change of service area. They stay
--     in the list in Resources for a person. A finding that a person dismissed
--     is never applied.
--
-- One-time clean-up at the end of this migration:
--   * every listing that waits under "Page still matches" gets its date,
--   * every waiting "not sure" finding is closed,
--   * every waiting waitlist suggestion starts its half-day clock.
-- No waitlist status is changed by this migration, so no email is sent.
--
-- Order: apply this migration first, then deploy check-waitlist-status,
-- check-resource-sources and checker-health.
--
-- Safe to run twice.
begin;

-- ---------------------------------------------------------------------------
-- 1. The switch
-- ---------------------------------------------------------------------------

create table if not exists public.checker_automation (
  id boolean primary key default true check (id),
  waitlist_auto_apply boolean not null default true,
  resource_auto_apply boolean not null default true,
  updated_at timestamptz not null default now()
);
comment on table public.checker_automation is
  'One row. waitlist_auto_apply: the waitlist checker may change a status itself. resource_auto_apply: the resource checker may confirm dates and apply quoted changes itself. Set a column to false to go back to review by a person.';

insert into public.checker_automation (id) values (true) on conflict (id) do nothing;

alter table public.checker_automation enable row level security;
revoke all on public.checker_automation from public, anon, authenticated;
grant select on public.checker_automation to authenticated;
grant select on public.checker_automation to service_role;
drop policy if exists checker_automation_admin_read on public.checker_automation;
create policy checker_automation_admin_read on public.checker_automation
  for select to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------------
-- 2. Waitlist suggestions: when a change was first seen, and who applied it
-- ---------------------------------------------------------------------------

alter table public.waitlist_status_suggestions
  add column if not exists agreeing_since timestamptz,
  add column if not exists auto_applied boolean not null default false,
  add column if not exists previous_public_notes text;
comment on column public.waitlist_status_suggestions.agreeing_since is
  'When the checker first saw this exact change (same recorded and same suggested status). A change is applied automatically only when it is seen again at least half a day later.';
comment on column public.waitlist_status_suggestions.auto_applied is
  'True when the checker applied the change itself (status approved, reviewed_by null).';
comment on column public.waitlist_status_suggestions.previous_public_notes is
  'The public note of the waitlist before an automatic change replaced it.';

-- One more status: expired. Replace the old check, whatever name it has.
do $$
declare
  c record;
begin
  for c in
    select conname
      from pg_catalog.pg_constraint
     where conrelid = 'public.waitlist_status_suggestions'::regclass
       and contype = 'c'
       and pg_catalog.pg_get_constraintdef(oid) like '%superseded%'
  loop
    execute pg_catalog.format('alter table public.waitlist_status_suggestions drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.waitlist_status_suggestions
  add constraint waitlist_status_suggestions_status_check check (status in (
    'pending', 'approved', 'rejected', 'superseded', 'expired'
  ));

-- ---------------------------------------------------------------------------
-- 3. The checker applies one waitlist suggestion
--
-- Service role only. Everything is checked again here, under row locks, so a
-- status edited by a person a moment ago is never overwritten.
-- Returns: applied | off | not_pending | stale
-- ---------------------------------------------------------------------------

create or replace function public.auto_apply_waitlist_suggestion(
  p_suggestion_id uuid,
  p_note text
) returns text language plpgsql set search_path = '' as $$
declare
  s public.waitlist_status_suggestions;
  w public.waitlists;
  v_on boolean;
  v_note text := nullif(btrim(left(coalesce(p_note, ''), 700)), '');
begin
  select a.waitlist_auto_apply into v_on from public.checker_automation a;
  if not coalesce(v_on, false) then return 'off'; end if;

  select * into s
    from public.waitlist_status_suggestions
   where id = p_suggestion_id and status = 'pending'
     for update;
  if not found then return 'not_pending'; end if;

  select * into w from public.waitlists where id = s.waitlist_id for update;
  if not found then return 'not_pending'; end if;

  if not coalesce(w.published, false)
     or w.status::text is distinct from s.previous_status
     or s.suggested_status not in ('open', 'closed', 'limited')
     or s.suggested_status = w.status::text
     or not coalesce(s.evidence_verified, false)
     or nullif(btrim(coalesce(s.evidence, '')), '') is null then
    return 'stale';
  end if;

  update public.waitlists
     set status = s.suggested_status,
         last_checked = (now() at time zone 'America/Los_Angeles')::date,
         check_failures = 0,
         public_notes = coalesce(v_note, public_notes)
   where id = w.id;

  update public.waitlist_status_suggestions
     set status = 'approved',
         auto_applied = true,
         previous_public_notes = w.public_notes,
         reviewed_at = now(),
         reviewed_by = null,
         updated_at = now()
   where id = s.id;

  return 'applied';
end;
$$;

revoke all on function public.auto_apply_waitlist_suggestion(uuid, text) from public, anon, authenticated;
grant execute on function public.auto_apply_waitlist_suggestion(uuid, text) to service_role;

-- A suggestion that the checker did not see again for p_days days is closed.
create or replace function public.expire_stale_waitlist_suggestions(p_days integer default 14)
returns integer language plpgsql set search_path = '' as $$
declare
  v_count integer;
begin
  update public.waitlist_status_suggestions
     set status = 'expired', updated_at = now()
   where status = 'pending'
     and updated_at < now() - make_interval(days => least(greatest(coalesce(p_days, 14), 2), 365));
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.expire_stale_waitlist_suggestions(integer) from public, anon, authenticated;
grant execute on function public.expire_stale_waitlist_suggestions(integer) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Resources
-- ---------------------------------------------------------------------------

alter table public.resource_source_findings
  add column if not exists auto_applied boolean not null default false;
comment on column public.resource_source_findings.auto_applied is
  'True when the checker applied the proposed fields itself (resolution accepted, resolved_by null).';

-- The checker writes these columns itself now. The grant names them one by one.
grant update (last_verified, description, who_qualifies, cost_details, public_notes,
              phone, application_method, referral_required)
  on public.resources to service_role;

-- May this finding be applied without a person? The same checks as the Accept
-- button in resolve_resource_source_finding (0026), as a yes or no.
create or replace function public.resource_finding_can_auto_apply(
  p_kind text, p_review_only boolean, p_proposed jsonb, p_evidence jsonb
) returns boolean language plpgsql immutable set search_path = '' as $$
declare
  v_key text;
  v_value jsonb;
begin
  if p_kind is distinct from 'changes' or coalesce(p_review_only, true) then return false; end if;
  if p_proposed is null or jsonb_typeof(p_proposed) <> 'object' or p_proposed = '{}'::jsonb then return false; end if;
  for v_key, v_value in select * from jsonb_each(p_proposed) loop
    if v_key not in ('description','who_qualifies','cost_details','public_notes','phone','application_method','referral_required') then
      return false;
    end if;
    if v_key = 'referral_required' then
      if jsonb_typeof(v_value) <> 'boolean' then return false; end if;
    elsif jsonb_typeof(v_value) <> 'string' or length(v_value #>> '{}') > 2000 or length(btrim(v_value #>> '{}')) = 0 then
      return false;
    end if;
    if v_key = 'application_method' and (v_value #>> '{}') not in ('walk_in','phone','online','referral') then
      return false;
    end if;
    if nullif(coalesce(p_evidence, '{}'::jsonb) ->> v_key, '') is null then return false; end if;
  end loop;
  return true;
end;
$$;

revoke all on function public.resource_finding_can_auto_apply(text, boolean, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.resource_finding_can_auto_apply(text, boolean, jsonb, jsonb) to service_role;

-- Same function as 0032, plus the automatic parts. With the switch off it
-- behaves exactly as 0032.
create or replace function public.complete_resource_source_check(
  p_resource_id uuid,p_lease_token uuid,p_expected_updated_at timestamptz,p_result jsonb
) returns text language plpgsql set search_path='' as $$
declare
  v_row public.resources;
  v_state public.resource_source_states;
  v_finding public.resource_source_findings;
  v_status text := p_result->>'status';
  v_fingerprint text := p_result->>'fingerprint';
  v_reason text := p_result->>'reason';
  v_auto boolean := false;
  v_applied boolean := false;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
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
  v_auto := coalesce((select a.resource_auto_apply from public.checker_automation a),false);
  insert into public.resource_source_attempts(resource_id,outcome,source_hash,error,reason)
    values(p_resource_id,v_status,p_result->>'source_hash',p_result->>'error',v_reason);
  if v_auto and v_status='uncertain' then
    -- "Not sure" is not a change. Nothing is put in the review list. Older
    -- "not sure" findings are closed; a closure or a change that waits stays.
    update public.resource_source_findings set resolution='superseded',resolved_at=now()
      where resource_id=p_resource_id and resolution='pending' and kind='uncertain';
  elsif v_status in ('changed','uncertain') and v_fingerprint is not null then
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
    if v_auto and v_status='changed' then
      -- Apply the change when every field has a quote. Only a finding that
      -- still waits: one that a person dismissed keeps its answer.
      select * into v_finding from public.resource_source_findings
        where resource_id=p_resource_id and fingerprint=v_fingerprint for update;
      if found and v_finding.resolution='pending'
         and public.resource_finding_can_auto_apply(v_finding.kind,v_finding.review_only,v_finding.proposed_fields,v_finding.evidence) then
        update public.resources set
          description=coalesce(v_finding.proposed_fields->>'description',description),
          who_qualifies=coalesce(v_finding.proposed_fields->>'who_qualifies',who_qualifies),
          cost_details=coalesce(v_finding.proposed_fields->>'cost_details',cost_details),
          public_notes=coalesce(v_finding.proposed_fields->>'public_notes',public_notes),
          phone=coalesce(v_finding.proposed_fields->>'phone',phone),
          application_method=coalesce(v_finding.proposed_fields->>'application_method',application_method),
          referral_required=coalesce((v_finding.proposed_fields->>'referral_required')::boolean,referral_required)
          where id=p_resource_id;
        update public.resource_source_findings set
          resolution='accepted',auto_applied=true,resolved_at=now(),resolved_by=null
          where id=v_finding.id;
        v_applied := true;
      end if;
    end if;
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
    -- After an automatic change the listing is different, so the stored comparison is forgotten (as after Accept in 0026).
    resource_signature=case when v_applied then null
      when v_status in ('unchanged','changed','uncertain') then p_result->>'resource_signature' else resource_signature end,
    last_confirmed_at=case when v_applied then now() else last_confirmed_at end,
    failure_count=case when v_status='unreadable' then failure_count+1 else 0 end,
    retry_after=case when v_status='unreadable' then (p_result->>'retry_after')::timestamptz
      else now()+interval '1 minute' end,
    last_error=p_result->>'error',lease_until=null,lease_token=null
  where resource_id=p_resource_id;
  -- The page still matches: set the date, as the "Confirm" button did (0031).
  if v_auto and v_status='unchanged' and v_row.published
     and (v_row.last_verified is null or v_row.last_verified<v_today)
     and not exists(select 1 from public.resource_source_findings f where f.resource_id=p_resource_id and f.resolution='pending') then
    update public.resources set last_verified=v_today where id=p_resource_id;
    update public.resource_source_states set
      last_confirmed_at=now(),
      checked_resource_updated_at=(select r.updated_at from public.resources r where r.id=p_resource_id)
      where resource_id=p_resource_id;
  end if;
  if v_applied then return 'auto_applied'; end if;
  if v_status in ('changed','uncertain') then
    if exists(select 1 from public.resource_source_findings where resource_id=p_resource_id and resolution='pending') then
      return 'needs_review';
    end if;
    if v_auto and v_status='uncertain' then return 'uncertain'; end if;
    return 'already_reviewed';
  end if;
  return v_status;
end; $$;

revoke all on function public.complete_resource_source_check(uuid,uuid,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.complete_resource_source_check(uuid,uuid,timestamptz,jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 5. One-time clean-up of what waits today
-- ---------------------------------------------------------------------------

-- 5a. Waiting waitlist suggestions start their half-day clock at their last
--     detection. The checker applies one only after it reads the page again.
update public.waitlist_status_suggestions
   set agreeing_since = updated_at
 where status = 'pending' and agreeing_since is null;

do $$
declare
  v_resource record;
  v_checked date;
begin
  if not coalesce((select a.resource_auto_apply from public.checker_automation a), false) then
    return;
  end if;

  -- 5b. "Not sure" findings are closed. They proposed nothing.
  update public.resource_source_findings
     set resolution = 'superseded', resolved_at = now()
   where resolution = 'pending' and kind = 'uncertain';

  -- 5c. "Page still matches": the same rule as confirm_unchanged_resource_checks (0031).
  for v_resource in
    select r.id, (s.last_success_at at time zone 'America/Los_Angeles')::date as checked_on
      from public.resources r
      join public.resource_source_states s on s.resource_id = r.id
     where r.published
       and s.last_status = 'unchanged'
       and s.checked_resource_updated_at = r.updated_at
       and (r.last_verified is null or r.last_verified < (s.last_success_at at time zone 'America/Los_Angeles')::date)
       and not exists (select 1 from public.resource_source_findings f
                        where f.resource_id = r.id and f.resolution = 'pending')
       for update of r, s
  loop
    v_checked := v_resource.checked_on;
    update public.resources set last_verified = v_checked where id = v_resource.id;
    update public.resource_source_states
       set last_confirmed_at = now(),
           checked_resource_updated_at = (select r.updated_at from public.resources r where r.id = v_resource.id)
     where resource_id = v_resource.id;
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
