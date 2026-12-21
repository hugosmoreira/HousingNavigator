-- Housing Navigator: scheduled source checks for published resources.
--
-- The manual "Check for updates" button (0026) now also runs on a schedule:
--
--   pg_cron (twice an hour)
--     -> public.invoke_resource_source_check()                  [this migration]
--     -> Edge Function check-resource-sources (internal secret)
--          asks public.due_resource_source_checks() for at most a few
--          published resources whose last readable comparison is older than
--          14 days (emergency shelter, rent assistance, eviction prevention)
--          or 30 days (everything else); never-checked records go first.
--          Each one goes through the existing claim/complete RPCs, so changes
--          and closures become pending findings exactly as with the button.
--     -> Admin reviews findings in Resources (unchanged from 0026).
--
-- Nothing public is edited by the schedule. A listing whose official page still
-- supports it is offered to the admin, who can mark it checked in one click
-- (confirm_unchanged_resource_checks). That sets last_verified to the date the
-- page was read. A listing edited after its check is not offered until it is
-- checked again.
--
-- Operational steps (once, out of band, because they carry a URL):
--   select vault.create_secret(
--     'https://<project-ref>.supabase.co/functions/v1/check-resource-sources',
--     'internal_source_check_fn_url',
--     'destination for the scheduled resource source checker');
--   supabase functions deploy check-resource-sources --no-verify-jwt
-- INTERNAL_TRIGGER_SECRET (function secret + Vault internal_trigger_secret) and
-- ANTHROPIC_API_KEY are shared with the waitlist checker and already set.
-- Without the Vault URL each tick logs a warning and does nothing.
begin;

-- 1. Remember which version of the listing was compared.
alter table public.resource_source_states
  add column if not exists checked_resource_updated_at timestamptz;
comment on column public.resource_source_states.checked_resource_updated_at is
  'resources.updated_at of the version last compared successfully. A later edit means the listing must be checked again before its date can be confirmed.';

-- 2. Same as 0026, plus checked_resource_updated_at. Still never edits public resources.
create or replace function public.complete_resource_source_check(
  p_resource_id uuid,p_lease_token uuid,p_expected_updated_at timestamptz,p_result jsonb
) returns text language plpgsql set search_path='' as $$
declare
  v_row public.resources;
  v_state public.resource_source_states;
  v_status text := p_result->>'status';
  v_fingerprint text := p_result->>'fingerprint';
begin
  select * into v_row from public.resources where id=p_resource_id for update;
  if not found then return 'deleted'; end if;
  select * into v_state from public.resource_source_states where resource_id=p_resource_id for update;
  if v_state.lease_token is distinct from p_lease_token then return 'superseded_request'; end if;
  if v_row.updated_at is distinct from p_expected_updated_at then v_status := 'edit_conflict'; end if;
  if v_status not in ('unchanged','changed','uncertain','unreadable','edit_conflict') then
    raise exception 'Invalid source check outcome';
  end if;
  insert into public.resource_source_attempts(resource_id,outcome,source_hash,error)
    values(p_resource_id,v_status,p_result->>'source_hash',p_result->>'error');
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

-- 3. How often each kind of listing is re-read. Crisis help changes fastest.
create or replace function public.resource_source_check_interval(p_category text)
returns interval language sql immutable set search_path='' as $$
  select case when p_category in ('emergency_shelter','rent_assistance','eviction_prevention')
    then interval '14 days' else interval '30 days' end;
$$;

-- 4. The database, not the caller, decides what is due. Leases and retry delays from 0026 still apply.
create or replace function public.due_resource_source_checks(p_limit integer default 2)
returns setof uuid language sql stable set search_path='' as $$
  select r.id
    from public.resources r
    left join public.resource_source_states s on s.resource_id=r.id
   where r.published
     and nullif(btrim(coalesce(r.source_url,r.website,'')),'') is not null
     and (s.lease_until is null or s.lease_until<now())
     and (s.retry_after is null or s.retry_after<=now())
     and (s.last_success_at is null
          or s.last_success_at<now()-public.resource_source_check_interval(r.category))
   order by s.last_success_at asc nulls first, r.priority_score desc, r.id
   limit least(greatest(coalesce(p_limit,2),1),5);
$$;

-- 5. Listings whose page still matches, ready for one-click confirmation.
create or replace function public.resource_checks_awaiting_confirmation()
returns table(resource_id uuid,resource_name text,checked_on date,source_url text)
language plpgsql stable security definer set search_path='' as $$
#variable_conflict use_column
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  return query
  select r.id,r.name,(s.last_success_at at time zone 'America/Los_Angeles')::date,coalesce(r.source_url,r.website)
    from public.resources r
    join public.resource_source_states s on s.resource_id=r.id
   where r.published
     and s.last_status='unchanged'
     and s.checked_resource_updated_at=r.updated_at
     and (r.last_verified is null or r.last_verified<(s.last_success_at at time zone 'America/Los_Angeles')::date)
     and not exists(select 1 from public.resource_source_findings f where f.resource_id=r.id and f.resolution='pending')
   order by r.name;
end; $$;

-- 6. Human confirmation. Re-checks every condition under a row lock, so a listing
-- edited after it was displayed is skipped, never stamped.
create or replace function public.confirm_unchanged_resource_checks(p_resource_ids uuid[])
returns integer language plpgsql security definer set search_path='' as $$
declare
  v_id uuid;
  v_checked date;
  v_count integer := 0;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  if p_resource_ids is null or cardinality(p_resource_ids)=0 then return 0; end if;
  if cardinality(p_resource_ids)>500 then raise exception 'Confirm at most 500 listings at a time'; end if;
  for v_id in select distinct unnest(p_resource_ids) loop
    select (s.last_success_at at time zone 'America/Los_Angeles')::date into v_checked
      from public.resources r
      join public.resource_source_states s on s.resource_id=r.id
     where r.id=v_id
       and r.published
       and s.last_status='unchanged'
       and s.checked_resource_updated_at=r.updated_at
       and (r.last_verified is null or r.last_verified<(s.last_success_at at time zone 'America/Los_Angeles')::date)
       and not exists(select 1 from public.resource_source_findings f where f.resource_id=r.id and f.resolution='pending')
       for update of r,s;
    continue when not found;
    update public.resources set last_verified=v_checked where id=v_id;
    update public.resource_source_states set last_confirmed_at=now() where resource_id=v_id;
    v_count := v_count+1;
  end loop;
  return v_count;
end; $$;

revoke all on function public.resource_source_check_interval(text) from public,anon,authenticated;
grant execute on function public.resource_source_check_interval(text) to service_role;
revoke all on function public.due_resource_source_checks(integer) from public,anon,authenticated;
grant execute on function public.due_resource_source_checks(integer) to service_role;
revoke all on function public.resource_checks_awaiting_confirmation() from public,anon;
grant execute on function public.resource_checks_awaiting_confirmation() to authenticated;
revoke all on function public.confirm_unchanged_resource_checks(uuid[]) from public,anon;
grant execute on function public.confirm_unchanged_resource_checks(uuid[]) to authenticated;

-- 7. Cron: same pattern and secret as invoke_waitlist_status_check (0012).
create or replace function public.invoke_resource_source_check()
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
   where name = 'internal_source_check_fn_url'
   limit 1;

  if secret is null or fn_url is null then
    raise warning 'invoke_resource_source_check: Vault config missing (need internal_trigger_secret + internal_source_check_fn_url); skipping';
    return;
  end if;

  perform net.http_post(
    url     := fn_url,
    headers := jsonb_build_object(
      'Content-Type',      'application/json',
      'x-internal-secret', secret
    ),
    body    := jsonb_build_object('source', 'cron')
  );
end;
$$;

revoke all on function public.invoke_resource_source_check()
  from public, anon, authenticated;

do $$
begin
  create extension if not exists pg_cron;
exception when others then
  raise warning '0031: could not enable pg_cron (%). Enable it in the dashboard and schedule check-resource-sources manually.', sqlerrm;
end $$;

do $$
declare
  jid int;
begin
  select jobid into jid from cron.job where jobname = 'check-resource-sources' limit 1;
  if jid is not null then
    perform cron.unschedule(jid);
  end if;
  -- Offset from the waitlist checker (every 15 minutes) so the two do not start together.
  perform cron.schedule(
    'check-resource-sources',
    '7,37 * * * *',
    'select public.invoke_resource_source_check()'
  );
exception when others then
  raise warning '0031: could not schedule cron job (%). Schedule it manually: select cron.schedule(''check-resource-sources'', ''7,37 * * * *'', ''select public.invoke_resource_source_check()'');', sqlerrm;
end $$;

notify pgrst,'reload schema';
commit;
