// Isolated real PostgreSQL (PGlite) tests for checker health (migrations 0032 and 0035).
// Never connects to Supabase. pg_cron and Vault are absent here, so 0032 must degrade to warnings.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
const read=(name)=>readFileSync(new URL('../supabase/migrations/'+name,import.meta.url),'utf8');
const adminId='10000000-0000-4000-8000-000000000001';
const userId='10000000-0000-4000-8000-000000000002';
let passed=0;
async function test(name,fn){await fn();passed++;console.log('PASS '+name);}
const rows=async(sql,args=[])=>(await db.query(sql,args)).rows;
const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
async function asRole(role,user,fn){
  await db.exec('set role '+role);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user||'']);
  try{return await fn();}finally{await db.exec('reset role');}
}
async function rejects(fn,pattern,label){
  let message='';
  try{await fn();}catch(error){message=error.message;}
  assert.match(message,pattern,label);
}
const day=(value)=>value===null?null:new Date(value).toISOString().slice(0,10);

// ---------- schema before 0032: real migrations where possible ----------
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth; create schema app_private;
  create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql as $$
    select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  create table public.admin_users(user_id uuid primary key);
  create function public.is_admin() returns boolean language sql security definer set search_path='' as $$
    select exists(select 1 from public.admin_users where user_id=auth.uid()) $$;
  create function public.set_updated_at() returns trigger language plpgsql as $$
    begin new.updated_at=now();return new;end $$;
  grant usage on schema auth,public to anon,authenticated,service_role;
  grant usage on schema app_private to authenticated;
`);
const resourceDDL=read('0002_admin_catalog.sql').split('create table if not exists public.resources')[1].split('create index')[0];
await db.exec('create table if not exists public.resources'+resourceDDL);
const waitlistDDL=read('0001_init.sql').split('create table if not exists public.waitlists')[1].split('create index')[0];
await db.exec('create table if not exists public.waitlists'+waitlistDDL);
await db.exec(`
  create trigger set_updated_at before update on public.resources for each row execute function public.set_updated_at();
  alter table public.resources enable row level security;
  create policy resource_read on public.resources for select using(published or public.is_admin());
  grant select(id,name,category,county,city,state,description,who_qualifies,who_it_helps,
    application_method,referral_required,phone,website,address,source_url,source_type,
    last_verified,public_notes,priority_score,published,created_at,updated_at) on resources to anon,authenticated;
  grant all on resources to service_role;
  create table public.resource_service_areas(
    id uuid primary key default gen_random_uuid(),resource_id uuid references resources(id),
    state text,county text,sort_order smallint);
  grant select on public.resource_service_areas to anon,authenticated;
  grant all on public.resource_service_areas to service_role;
  create function app_private.resources_admin_rows() returns setof public.resources
    language sql stable security definer set search_path='' as $$
    select r.* from public.resources r where public.is_admin() $$;
  grant execute on function app_private.resources_admin_rows() to authenticated;
  -- Waitlists as after 0002: published flag; the admin view reads rows through a function (0013).
  alter table public.waitlists add column published boolean not null default false;
  alter table public.waitlists enable row level security;
  create policy waitlist_read on public.waitlists for select using(published or public.is_admin());
  grant select(id,housing_authority,program_name,county,status,application_link,source_url,last_checked,published)
    on public.waitlists to anon,authenticated;
  create function app_private.waitlists_admin_rows() returns setof public.waitlists
    language sql stable security definer set search_path='' as $$
    select w.* from public.waitlists w where public.is_admin() $$;
  grant execute on function app_private.waitlists_admin_rows() to authenticated;
`);
await db.exec(read('0012_auto_status_checks.sql'));
await db.exec(`
  create view public.waitlists_admin with (security_invoker=true,security_barrier=true) as
    select * from app_private.waitlists_admin_rows();
  grant select on public.waitlists_admin to authenticated;
  -- From 0016 and 0023.
  grant select,update on public.waitlists to service_role;
  grant insert on public.waitlist_status_checks to service_role;
  grant select,insert,update on public.waitlist_status_suggestions to service_role;
  alter table public.waitlist_status_checks add column if not exists evidence_verified boolean not null default false;
  alter table public.waitlist_status_suggestions add column if not exists evidence_verified boolean not null default false;
`);
await db.exec(read('0024_resource_service_tags.sql'));
await db.exec(read('0026_resource_source_checks.sql'));
await db.exec(read('0031_scheduled_resource_source_checks.sql'));
await db.query('insert into auth.users values($1),($2)',[adminId,userId]);
await db.query('insert into admin_users values($1)',[adminId]);
// A log row written before 0032 must survive it.
await db.query("insert into waitlists(id,housing_authority,county,published) values('old','Old Authority','Lane',true)");
await db.query("insert into waitlist_status_checks(waitlist_id,action,error) values('old','classify_failed','old row')");

await test('migration 0032 applies without pg_cron or Vault (warnings only)',()=>db.exec(read('0032_checker_health.sql')));
await test('migration 0032 is safe to run twice',async()=>{
  await db.exec(read('0032_checker_health.sql'));
  assert.equal(await scalar("select count(*)::int from pg_constraint where conrelid='public.waitlist_status_checks'::regclass and contype='c' and pg_get_constraintdef(oid) like '%classify_failed%'"),1);
  assert.equal(await scalar("select count(*)::int from waitlist_status_checks where waitlist_id='old' and reason is null"),1,'old rows are kept');
});

const id=(n)=>'30000000-0000-4000-8000-'+String(n).padStart(12,'0');
async function addResource(n,{category='supportive_services',published=true,source='https://provider.example/'+n,lastVerified=null}={}){
  await db.query(`insert into resources(id,name,category,county,state,source_url,published,last_verified)
    values($1,$2,$3,'Lane','OR',$4,$5,$6)`,[id(n),'Resource '+n,category,source,published,lastVerified]);
}
async function setState(n,{daysAgo=null,status='unchanged',failures=0,error=null}={}){
  await db.query(`insert into resource_source_states(resource_id,last_status,last_success_at,last_attempted_at,failure_count,last_error,checked_resource_updated_at)
    select r.id,$2,case when $3::int is null then null else now()-make_interval(days=>$3::int) end,now()-interval '1 hour',$4,$5,r.updated_at
    from resources r where r.id=$1`,[id(n),status,daysAgo,failures,error]);
}
const attempt=(n,outcome,hoursAgo,reason=null)=>db.query(
  `insert into resource_source_attempts(resource_id,outcome,reason,checked_at) values($1,$2,$3,now()-make_interval(mins=>$4::int))`,
  [id(n),outcome,reason,Math.round(hoursAgo*60)]);
async function addWaitlist(key,{published=true,lastChecked=null,program=null,enabled=true}={}){
  await db.query(`insert into waitlists(id,housing_authority,program_name,county,source_url,published,last_checked,auto_check_enabled)
    values($1,$2,$3,'Lane',$4,$5,$6,$7)`,[key,'Authority '+key,program,'https://authority.example/'+key,published,lastChecked,enabled]);
}
const check=(key,action,hoursAgo,reason=null,error=null)=>db.query(
  `insert into waitlist_status_checks(waitlist_id,action,reason,error,checked_at) values($1,$2,$3,$4,now()-make_interval(mins=>$5::int))`,
  [key,action,reason,error,Math.round(hoursAgo*60)]);
const today=await scalar("select (now() at time zone 'America/Los_Angeles')::date::text");
const daysBefore=(n)=>scalar("select ((now() at time zone 'America/Los_Angeles')::date-$1::int)::text",[n]);

// ---------- 1. reasons on the logs ----------
await test('the waitlist log accepts service_problem with a reason and still rejects unknown actions',async()=>{
  await addWaitlist('log');
  await asRole('service_role','',()=>db.query(
    "insert into waitlist_status_checks(waitlist_id,action,reason,error) values('log','service_problem','ai_no_credit','The AI account has no credit (HTTP 400).')"));
  await rejects(()=>db.query("insert into waitlist_status_checks(waitlist_id,action) values('log','made_up')"),/check constraint/i,'unknown action');
  await db.query("delete from waitlist_status_checks where waitlist_id='log'");
  await db.query("delete from waitlists where id='log'");
});

// ---------- 2. an AI service problem does not count against the listing ----------
const complete=(n,result)=>asRole('service_role','',async()=>{
  const version=await scalar('select updated_at from resources where id=$1',[id(n)]);
  const token=await scalar('select claim_resource_source_check($1)',[id(n)]);
  assert.ok(token,'lease for resource '+n);
  return scalar('select complete_resource_source_check($1,$2,$3,$4::jsonb)',[id(n),token,version,JSON.stringify(result)]);
});
const state=async(n)=>(await rows('select * from resource_source_states where resource_id=$1',[id(n)]))[0];
await addResource(1);
await test('a service problem keeps the status, failure count, retry time and error of the listing',async()=>{
  assert.equal(await complete(1,{status:'unreadable',reason:'page_blocked',error:'The website refused our request (HTTP 403).',retry_after:new Date(Date.now()-1000).toISOString()}),'unreadable');
  const before=await state(1);
  assert.equal(before.failure_count,1);
  assert.equal(await complete(1,{status:'service_problem',reason:'ai_no_credit',error:'The AI account has no credit (HTTP 400).'}),'service_problem');
  const after=await state(1);
  assert.equal(after.failure_count,1,'no failure count increase');
  assert.equal(after.last_status,'unreadable','status unchanged');
  assert.equal(after.last_error,before.last_error,'error unchanged');
  assert.equal(String(after.retry_after),String(before.retry_after),'no new retry delay');
  assert.equal(after.lease_token,null,'lease released');
  assert.equal(after.lease_until,null);
  const logged=await rows('select outcome,reason,error from resource_source_attempts where resource_id=$1 order by id',[id(1)]);
  assert.deepEqual(logged.map((r)=>[r.outcome,r.reason]),[['unreadable','page_blocked'],['service_problem','ai_no_credit']]);
  assert.equal(logged[1].error,'The AI account has no credit (HTTP 400).');
  assert.equal(await scalar('select last_verified from resources where id=$1',[id(1)]),null,'the checker never stamps the public date');
});
await test('after a service problem the listing is still first in line',async()=>{
  const due=await asRole('service_role','',async()=>(await rows('select due_resource_source_checks(5) as id')).map((r)=>r.id));
  assert.ok(due.includes(id(1)));
});
await test('a service problem needs an ai_ reason; other outcomes keep working and store their reason',async()=>{
  await rejects(()=>complete(1,{status:'service_problem',reason:'page_blocked'}),/Invalid service problem reason/,'wrong reason');
  await db.query('update resource_source_states set lease_until=null,lease_token=null where resource_id=$1',[id(1)]);
  await rejects(()=>complete(1,{status:'service_problem'}),/Invalid service problem reason/,'missing reason');
  await db.query('update resource_source_states set lease_until=null,lease_token=null where resource_id=$1',[id(1)]);
  await rejects(()=>complete(1,{status:'made_up'}),/Invalid source check outcome/,'unknown outcome');
  await db.query('update resource_source_states set lease_until=null,lease_token=null where resource_id=$1',[id(1)]);
  assert.equal(await complete(1,{status:'unchanged',reason:'page_unchanged',source_hash:'h',resource_signature:'s'}),'unchanged');
  const after=await state(1);
  assert.equal(after.failure_count,0);
  assert.equal(after.last_status,'unchanged');
  assert.equal(await scalar('select reason from resource_source_attempts where resource_id=$1 order by id desc limit 1',[id(1)]),'page_unchanged');
  await db.query('update resource_source_states set retry_after=null where resource_id=$1',[id(1)]);
  assert.equal(await complete(1,{status:'unchanged',reason:'<script>'}),'unchanged');
  assert.equal(await scalar('select reason from resource_source_attempts where resource_id=$1 order by id desc limit 1',[id(1)]),null,'a malformed reason is dropped');
});
await test('a service problem leaves a pending finding alone',async()=>{
  await addResource(2);
  assert.equal(await complete(2,{status:'changed',fingerprint:'f2',kind:'changes',review_only:false,source_url:'https://provider.example/2',
    before_fields:{},proposed_fields:{phone:'541-555-0100'},evidence:{phone:'Call 541-555-0100'},summary:'Phone changed',source_hash:'h',resource_signature:'s'}),'needs_review');
  await db.query('update resource_source_states set retry_after=null where resource_id=$1',[id(2)]);
  assert.equal(await complete(2,{status:'service_problem',reason:'ai_unavailable',error:'The AI service did not answer.'}),'service_problem');
  assert.equal(await scalar("select count(*)::int from resource_source_findings where resource_id=$1 and resolution='pending'",[id(2)]),1);
  assert.equal((await state(2)).last_status,'changed');
});

// ---------- 3. pause after an AI service problem ----------
await test('only the service role reads the newest AI problem, across both logs',async()=>{
  await rejects(()=>asRole('anon','',()=>rows('select checker_last_ai_problem()')),/permission denied/i,'anon');
  await rejects(()=>asRole('authenticated',adminId,()=>rows('select checker_last_ai_problem()')),/permission denied/i,'admin user');
  await db.query('delete from resource_source_attempts');
  assert.equal(await asRole('service_role','',()=>scalar('select checker_last_ai_problem()')),null);
  await addWaitlist('pause');
  await check('pause','service_problem',2,'ai_rate_limited');
  await attempt(1,'service_problem',0.5,'ai_no_credit');
  await check('pause','service_problem',4,'ai_auth');
  const last=await asRole('service_role','',()=>scalar('select checker_last_ai_problem()'));
  assert.equal(last.reason,'ai_no_credit');
  assert.ok(Date.now()-Date.parse(last.occurred_at)<45*60_000);
  await db.exec("delete from resource_source_attempts; delete from waitlist_status_checks where waitlist_id='pause'");
  await check('pause','service_problem',4,'ai_auth');
  assert.equal(await asRole('service_role','',()=>scalar('select checker_last_ai_problem()')),null,'older than three hours');
  await db.exec("delete from waitlist_status_checks where waitlist_id='pause'; delete from waitlists where id='pause'");
});

// ---------- 4. check by hand ----------
const old=await daysBefore(60);
await addResource(10,{lastVerified:old}); await setState(10,{status:'unreadable',failures:3,error:'The website refused our request (HTTP 403).'});
await attempt(10,'unreadable',30,'page_blocked'); await attempt(10,'service_problem',1,'ai_no_credit');
await addResource(11,{lastVerified:old}); await setState(11,{status:'unreadable',failures:2});            // not yet 3 in a row
await addResource(12,{lastVerified:await daysBefore(10)}); await setState(12,{status:'unreadable',failures:5});   // date still fresh (30-day listing)
await addResource(13,{category:'emergency_shelter',lastVerified:await daysBefore(20)}); await setState(13,{status:'unreadable',failures:4}); // 14-day listing
await addResource(14,{published:false,lastVerified:old}); await setState(14,{status:'unreadable',failures:6});    // draft
await addResource(15,{lastVerified:old}); await setState(15,{status:'unreadable',failures:3});            // pending finding
await db.query(`insert into resource_source_findings(resource_id,resource_name,fingerprint,kind,source_url,base_updated_at,before_fields,proposed_fields,evidence,summary)
  values($1,'Resource 15','f15','changes','https://provider.example/15',now(),'{}','{}','{}','Review')`,[id(15)]);
await addResource(16); await setState(16,{status:'unreadable',failures:3});                                // never checked: no date
await addResource(17,{lastVerified:old}); await setState(17,{daysAgo:2,status:'unchanged',failures:0});    // readable

await addWaitlist('blocked',{lastChecked:old,program:'Voucher'});
await check('blocked','confirmed',200); await check('blocked','fetch_failed',72,'page_blocked','HTTP 403');
await check('blocked','insufficient_content',48,'page_unreadable','page text too short'); await check('blocked','fetch_failed',26,'page_blocked','HTTP 403');
await check('blocked','service_problem',2,'ai_no_credit');                                              // ignored when counting
await addWaitlist('twice',{lastChecked:old}); await check('twice','confirmed',80); await check('twice','fetch_failed',50); await check('twice','fetch_failed',26);
await addWaitlist('recovered',{lastChecked:old});
await check('recovered','fetch_failed',100); await check('recovered','fetch_failed',76); await check('recovered','fetch_failed',52); await check('recovered','confirmed',28);
await addWaitlist('fresh',{lastChecked:await daysBefore(3)}); for(const h of [72,48,26]) await check('fresh','fetch_failed',h);
await addWaitlist('draft',{published:false,lastChecked:old}); for(const h of [72,48,26]) await check('draft','fetch_failed',h);
await addWaitlist('pending',{lastChecked:old}); for(const h of [72,48,26]) await check('pending','insufficient_content',h);
await db.query("insert into waitlist_status_suggestions(waitlist_id,previous_status,suggested_status) values('pending','unknown','open')");
await addWaitlist('oldlog',{lastChecked:old}); for(const h of [72,48,26]) await check('oldlog','fetch_failed',h,null,'HTTP 403');   // rows from before 0032

const handList=()=>asRole('authenticated',adminId,()=>rows('select * from listings_to_check_by_hand()'));
await test('check by hand lists published listings with 3 failed reads in a row and an old date',async()=>{
  const list=await handList();
  assert.deepEqual(list.filter((r)=>r.kind==='resource').map((r)=>r.listing_id).sort(),[id(10),id(13),id(15),id(16)]);
  assert.deepEqual(list.filter((r)=>r.kind==='waitlist').map((r)=>r.listing_id).sort(),['blocked','oldlog','pending']);
  const resource=list.find((r)=>r.listing_id===id(10));
  assert.equal(resource.listing_name,'Resource 10');
  assert.equal(resource.source_url,'https://provider.example/10');
  assert.equal(resource.reason,'page_blocked');
  assert.equal(resource.detail,'The website refused our request (HTTP 403).');
  assert.equal(resource.failed_reads,3);
  assert.equal(day(resource.last_checked_on),old);
  assert.equal(resource.has_pending_review,false);
  assert.ok(resource.last_attempt_at);
  assert.equal(list.find((r)=>r.listing_id===id(15)).has_pending_review,true);
  assert.equal(list.find((r)=>r.listing_id===id(16)).last_checked_on,null);
  const waitlist=list.find((r)=>r.listing_id==='blocked');
  assert.equal(waitlist.listing_name,'Authority blocked — Voucher');
  assert.equal(waitlist.source_url,'https://authority.example/blocked');
  assert.equal(waitlist.reason,'page_blocked');
  assert.equal(waitlist.detail,'HTTP 403');
  assert.equal(waitlist.failed_reads,3,'AI service problems are not failed reads');
  assert.equal(list.find((r)=>r.listing_id==='oldlog').reason,'fetch_failed','rows without a reason show their action');
  assert.equal(list.find((r)=>r.listing_id==='pending').has_pending_review,true);
});
await test('only admins can list or mark; the internal rule is not callable by clients',async()=>{
  await rejects(()=>asRole('authenticated',userId,()=>rows('select * from listings_to_check_by_hand()')),/Admin access required/,'list');
  await rejects(()=>asRole('anon','',()=>rows('select * from listings_to_check_by_hand()')),/permission denied/i,'anon list');
  await rejects(()=>asRole('authenticated',userId,()=>rows("select mark_listing_checked_by_hand('resource',$1)",[id(10)])),/Admin access required/,'mark');
  await rejects(()=>asRole('anon','',()=>rows("select mark_listing_checked_by_hand('resource',$1)",[id(10)])),/permission denied/i,'anon mark');
  await rejects(()=>asRole('authenticated',adminId,()=>rows('select * from checker_hand_check_candidates()')),/permission denied/i,'internal rule');
  await rejects(()=>asRole('authenticated',userId,()=>rows('select * from listing_hand_checks')),/^$/,'non-admin read returns no error');
  assert.equal(day(await scalar('select last_verified from resources where id=$1',[id(10)])),old);
});
const mark=(kind,listing,user=adminId)=>asRole('authenticated',user,()=>scalar('select mark_listing_checked_by_hand($1,$2)',[kind,listing]));
await test('marking a resource stamps today and nothing else, and writes an audit row',async()=>{
  const before=(await rows('select * from resources where id=$1',[id(10)]))[0];
  assert.equal(await mark('resource',id(10)),'checked');
  const after=(await rows('select * from resources where id=$1',[id(10)]))[0];
  assert.equal(day(after.last_verified),today);
  for(const key of ['name','description','phone','public_notes','published','source_url','category']) assert.deepEqual(after[key],before[key],key+' must not change');
  assert.ok((await state(10)).last_confirmed_at,'confirmation time recorded');
  assert.equal((await state(10)).failure_count,3,'the page is still unreadable');
  const audit=await rows("select * from listing_hand_checks where kind='resource'");
  assert.equal(audit.length,1);
  assert.equal(audit[0].listing_id,id(10));
  assert.equal(audit[0].listing_name,'Resource 10');
  assert.equal(audit[0].checked_by,adminId);
  assert.equal(day(audit[0].checked_on),today);
  assert.ok(!(await handList()).some((r)=>r.listing_id===id(10)),'a stamped listing leaves the list');
  assert.equal(await mark('resource',id(10)),'not_listed','marking again does nothing');
});
await test('marking a waitlist stamps last_checked only',async()=>{
  const before=(await rows("select * from waitlists where id='blocked'"))[0];
  assert.equal(await mark('waitlist','blocked'),'checked');
  const after=(await rows("select * from waitlists where id='blocked'"))[0];
  assert.equal(day(after.last_checked),today);
  for(const key of ['status','housing_authority','program_name','source_url','published','check_failures']) assert.deepEqual(after[key],before[key],key+' must not change');
  assert.equal(await scalar("select count(*)::int from listing_hand_checks where kind='waitlist' and listing_id='blocked'"),1);
  assert.ok(!(await handList()).some((r)=>r.listing_id==='blocked'));
});
await test('listings with a pending change, outside the list, unknown or malformed are skipped',async()=>{
  assert.equal(await mark('resource',id(15)),'pending_review');
  assert.equal(await mark('waitlist','pending'),'pending_review');
  assert.equal(await mark('resource',id(17)),'not_listed');
  assert.equal(await mark('resource',id(11)),'not_listed');
  assert.equal(await mark('resource',id(14)),'not_listed','drafts are never stamped');
  assert.equal(await mark('waitlist','twice'),'not_listed');
  assert.equal(await mark('resource',id(999)),'not_found');
  assert.equal(await mark('resource','not-a-uuid'),'not_found');
  assert.equal(await mark('waitlist','missing'),'not_found');
  await rejects(()=>mark('property','x'),/Invalid listing kind/,'kind');
  for(const n of [11,14,15,17]) assert.equal(day(await scalar('select last_verified from resources where id=$1',[id(n)])),old,'resource '+n+' untouched');
  assert.equal(day(await scalar("select last_checked from waitlists where id='pending'")),old);
  assert.equal(await scalar('select count(*)::int from listing_hand_checks'),2);
});
await test('admins read the audit log; nobody writes it directly',async()=>{
  assert.equal((await asRole('authenticated',adminId,()=>rows('select * from listing_hand_checks'))).length,2);
  assert.equal((await asRole('authenticated',userId,()=>rows('select * from listing_hand_checks'))).length,0);
  await rejects(()=>asRole('authenticated',adminId,()=>db.query("insert into listing_hand_checks(kind,listing_id,checked_on) values('waitlist','x',current_date)")),/permission denied/i,'insert');
  await rejects(()=>asRole('anon','',()=>rows('select * from listing_hand_checks')),/permission denied/i,'anon');
});

// ---------- 5. waitlists remember the confirmed page ----------
await test('the service role stores the confirmed page; the public and the admin view do not see it',async()=>{
  await asRole('service_role','',()=>db.query(
    "update waitlists set check_page_hash='abc',check_page_status='open',check_page_evidence='Applications are open.',check_model_read_at=now() where id='twice'"));
  assert.equal(await scalar("select check_page_hash from waitlists where id='twice'"),'abc');
  await rejects(()=>asRole('anon','',()=>rows('select check_page_hash from waitlists')),/permission denied/i,'anon');
  const adminRow=(await asRole('authenticated',adminId,()=>rows("select * from waitlists_admin where id='twice'")))[0];
  assert.ok(adminRow,'the admin view still works after new columns');
  assert.ok(!('check_page_hash' in adminRow));
});

// ---------- 6. the health report ----------
await db.exec("delete from resource_source_attempts; delete from waitlist_status_checks; delete from listing_hand_checks");
const report=()=>asRole('service_role','',()=>scalar('select checker_health_report()'));
await test('the report is for the service role; admins use their own entry point',async()=>{
  await rejects(()=>asRole('anon','',()=>rows('select checker_health_report()')),/permission denied/i,'anon');
  await rejects(()=>asRole('authenticated',adminId,()=>rows('select checker_health_report(24)')),/permission denied/i,'admin direct');
  await rejects(()=>asRole('authenticated',userId,()=>rows('select admin_checker_health()')),/Admin access required/,'non-admin');
  await rejects(()=>asRole('anon','',()=>rows('select admin_checker_health()')),/permission denied/i,'anon admin');
  const viaAdmin=await asRole('authenticated',adminId,()=>scalar('select admin_checker_health()'));
  assert.equal(viaAdmin.window_hours,24);
  await rejects(()=>asRole('anon','',()=>rows('select invoke_checker_health()')),/permission denied/i,'cron entry anon');
  await rejects(()=>asRole('authenticated',adminId,()=>rows('select invoke_checker_health(true)')),/permission denied/i,'cron entry admin');
});
await test('an empty log reports zeros, no AI problem and unknown schedules',async()=>{
  const r=await report();
  assert.equal(r.waitlist.ok,0); assert.equal(r.waitlist.failed,0); assert.equal(r.waitlist.service_problems,0);
  assert.deepEqual(r.waitlist.by_reason,{}); assert.equal(r.waitlist.last_ok_at,null);
  assert.equal(r.resource.ok,0); assert.deepEqual(r.resource.by_reason,{});
  assert.equal(r.ai_problem,null);
  assert.deepEqual(r.schedules,{available:false,jobs:[]});
});
await test('the report counts worked, failed and AI problems by reason for both checkers',async()=>{
  // Waitlists, last 24 hours.
  await check('twice','confirmed',2); await check('twice','confirmed',1,'page_unchanged');
  await check('recovered','suggested',3); await check('fresh','uncertain',4);
  await check('blocked','fetch_failed',5,'page_blocked','HTTP 403');           // also failed 2 days ago: known
  await check('blocked','fetch_failed',50,'page_blocked','HTTP 403');
  await check('oldlog','fetch_failed',6);                                       // no reason; first failure: new
  await check('pending','classify_failed',7,'compare_failed');                 // new, but worked later
  await check('pending','confirmed',6.5);
  await check('draft','service_problem',8,'ai_no_credit'); await check('draft','service_problem',9,'ai_no_credit');
  await check('fresh','confirmed',30);                                          // outside the window
  // Resources, last 24 hours.
  await attempt(17,'unchanged',2); await attempt(1,'unchanged',3,'page_unchanged'); await attempt(2,'changed',4);
  await attempt(10,'unreadable',5,'page_blocked'); await attempt(10,'unreadable',40,'page_blocked');   // known
  await attempt(11,'unreadable',6,'page_timeout');                                                      // new
  await attempt(12,'service_problem',7,'ai_rate_limited');
  await attempt(13,'edit_conflict',8);
  const r=await report();
  assert.equal(r.window_hours,24);
  assert.equal(r.waitlist.ok,5); assert.equal(r.waitlist.failed,3); assert.equal(r.waitlist.service_problems,2);
  assert.equal(r.waitlist.reused,1);
  assert.deepEqual(r.waitlist.by_reason,{confirmed:3,suggested:1,uncertain:1,page_blocked:1,fetch_failed:1,compare_failed:1,ai_no_credit:2});
  assert.equal(r.waitlist.listings_ok,4,'twice, recovered, fresh, pending');
  assert.equal(r.waitlist.listings_newly_failed,1,'only oldlog: blocked failed before, pending worked later');
  assert.ok(Date.now()-Date.parse(r.waitlist.last_ok_at)<90*60_000);
  assert.equal(r.resource.ok,3); assert.equal(r.resource.failed,2); assert.equal(r.resource.service_problems,1);
  assert.equal(r.resource.reused,1);
  assert.deepEqual(r.resource.by_reason,{unchanged:2,changed:1,page_blocked:1,page_timeout:1,ai_rate_limited:1,edit_conflict:1});
  assert.equal(r.resource.listings_ok,3);
  assert.equal(r.resource.listings_newly_failed,1,'only resource 11: resource 10 failed before');
});
await test('the report names the newest AI problem and whether a later AI check worked',async()=>{
  let r=await report();
  assert.equal(r.ai_problem.reason,'ai_rate_limited');
  assert.equal(r.ai_problem.count,3);
  assert.equal(r.ai_problem.recovered,true,'checks worked after the last problem');
  await attempt(12,'service_problem',0.2,'ai_no_credit');
  await check('twice','confirmed',0.1,'page_unchanged');                        // a reused confirmation proves nothing about the AI
  r=await report();
  assert.equal(r.ai_problem.reason,'ai_no_credit');
  assert.equal(r.ai_problem.count,4);
  assert.equal(r.ai_problem.recovered,false);
  await attempt(17,'unchanged',0.05);
  assert.equal((await report()).ai_problem.recovered,true);
});
await test('the report shows what waits for the admin',async()=>{
  await db.query("update waitlist_status_suggestions set created_at=now()-interval '3 days 2 hours' where waitlist_id='pending'");
  await db.query("update resource_source_findings set created_at=now()-interval '9 days' where resource_id=$1",[id(15)]);
  const r=await report();
  assert.equal(r.review.waitlist_suggestions.pending,1);
  assert.ok(Math.abs((Date.now()-Date.parse(r.review.waitlist_suggestions.oldest_at))/86_400_000-3.08)<0.05);
  assert.equal(r.review.resource_findings.pending,2,'resources 2 and 15');
  assert.ok((Date.now()-Date.parse(r.review.resource_findings.oldest_at))/86_400_000>8.9);
  assert.equal(r.review.page_still_matches,2,'resources 1 and 17');
  const offered=await asRole('authenticated',adminId,()=>rows('select resource_id from resource_checks_awaiting_confirmation()'));
  assert.equal(offered.length,r.review.page_still_matches,'same rule as the 0031 list');
  assert.equal(r.review.hand_check_resources,3,'13, 15 and 16; 10 was stamped');
  assert.equal(r.review.hand_check_waitlists,(await handList()).filter((x)=>x.kind==='waitlist').length);
  assert.equal(r.waitlist.monitored,6,'published, switched on and with a link: not the draft, not the one without a link');
});
await test('overdue counts listings the checker should have reached, not known unreadable pages',async()=>{
  // Published with a source: 1 (read now), 2 (read now), 10 (3 failures), 11 (2 failures, never read), 12 (5), 13 (4), 15 (3), 16 (3), 17 (read 2 days ago).
  assert.equal((await report()).resource.overdue,1,'only resource 11');
  await addResource(20); await setState(20,{daysAgo:31});                    // 30-day listing, inside the 2-day grace
  await addResource(21); await setState(21,{daysAgo:33});                    // past the grace
  await addResource(22,{category:'rent_assistance'}); await setState(22,{daysAgo:17});   // 14-day listing, past the grace
  await addResource(23);                                                     // never tried
  await addResource(24,{source:null});                                       // nothing to read
  assert.equal((await report()).resource.overdue,4,'11, 21, 22 and 23');
});
await test('the report reads the schedules when pg_cron is there',async()=>{
  await db.exec(`create schema cron;
    create table cron.job(jobid bigint generated always as identity primary key,jobname text,schedule text,active boolean not null default true);
    insert into cron.job(jobname,schedule,active) values('check-waitlist-status','*/15 * * * *',true),('check-resource-sources','7,37 * * * *',false);`);
  const r=await report();
  assert.equal(r.schedules.available,true);
  assert.deepEqual(r.schedules.jobs,[
    {name:'check-waitlist-status',exists:true,active:true,schedule:'*/15 * * * *'},
    {name:'check-resource-sources',exists:true,active:false,schedule:'7,37 * * * *'},
    {name:'checker-health',exists:false,active:false,schedule:null},
  ]);
});
await test('the window can be changed and is capped',async()=>{
  const r=await asRole('service_role','',()=>scalar('select checker_health_report(48)'));
  assert.equal(r.window_hours,48);
  assert.equal(r.waitlist.ok,7,'includes the confirmation from 30 hours ago');
  assert.equal((await asRole('service_role','',()=>scalar('select checker_health_report(100000)'))).window_hours,168);
  assert.equal((await asRole('service_role','',()=>scalar('select checker_health_report(0)'))).window_hours,1);
});
// ---------- 7. migration 0035: the page of a suggestion ----------
await test('migration 0035 applies, twice, and leaves old suggestions without a page hash',async()=>{
  const before=await scalar('select count(*)::int from waitlist_status_suggestions');
  assert.ok(before>0,'there is a suggestion from before 0035');
  await db.exec(read('0035_suggestion_page_hash.sql'));
  await db.exec(read('0035_suggestion_page_hash.sql'));
  assert.equal(await scalar('select count(*)::int from waitlist_status_suggestions'),before);
  assert.equal(await scalar('select count(*)::int from waitlist_status_suggestions where page_hash is not null'),0);
});
await test('the service role stores the page hash; admins read it; nobody else reads or writes it',async()=>{
  await asRole('service_role','',()=>db.query("update waitlist_status_suggestions set page_hash='abc' where waitlist_id='pending'"));
  const seen=await asRole('authenticated',adminId,()=>rows("select page_hash from waitlist_status_suggestions where waitlist_id='pending'"));
  assert.equal(seen[0].page_hash,'abc');
  assert.equal((await asRole('authenticated',userId,()=>rows('select page_hash from waitlist_status_suggestions'))).length,0);
  await rejects(()=>asRole('anon','',()=>rows('select page_hash from waitlist_status_suggestions')),/permission denied/i,'anon');
  await rejects(()=>asRole('authenticated',adminId,()=>db.query("update waitlist_status_suggestions set page_hash='x'")),/permission denied/i,'admins do not write it');
});
// ---------- 8. migration 0037: the checkers apply clear changes by themselves ----------
// As after 0002 (public note) and 0016 (the service role updates listings).
await db.exec('alter table public.waitlists add column if not exists public_notes text');
const finding=(n,kind,{reviewOnly=true,proposed={},evidence={},fingerprint='f-'+n+'-'+kind,resolution='pending'}={})=>db.query(
  `insert into resource_source_findings(resource_id,resource_name,fingerprint,kind,review_only,source_url,base_updated_at,before_fields,proposed_fields,evidence,summary,resolution)
   select r.id,r.name,$2,$3,$4,'https://provider.example/x',r.updated_at,'{}'::jsonb,$5::jsonb,$6::jsonb,'summary',$7 from resources r where r.id=$1`,
  [id(n),fingerprint,kind,reviewOnly,JSON.stringify(proposed),JSON.stringify(evidence),resolution]);
const release=(n)=>db.query('update resource_source_states set retry_after=null,lease_until=null,lease_token=null where resource_id=$1',[id(n)]);
const changed=(n,proposed,{reviewOnly=false,kind='changes',fingerprint='auto-'+n,evidence=null}={})=>complete(n,{
  status:'changed',kind,review_only:reviewOnly,fingerprint,source_url:'https://provider.example/'+n,source_hash:'h'+n,resource_signature:'s'+n,
  before_fields:{},proposed_fields:proposed,summary:'Changed.',
  evidence:evidence??{identity:'Resource '+n,...Object.fromEntries(Object.keys(proposed).map((key)=>[key,'A quote for '+key]))},
});
const suggest=async(key,{from='closed',to='open',verified=true,evidence='Applications are open.',ageDays=0,note='Old note.',published=true}={})=>{
  await addWaitlist(key,{published});
  await db.query('update waitlists set status=$2,public_notes=$3,check_failures=2 where id=$1',[key,from,note]);
  return scalar(`insert into waitlist_status_suggestions(waitlist_id,previous_status,suggested_status,evidence,evidence_verified,updated_at)
    values($1,$2,$3,$4,$5,now()-make_interval(days=>$6::int)) returning id`,[key,from,to,evidence,verified,ageDays]);
};
const apply=(suggestionId,note='New note.')=>asRole('service_role','',()=>scalar('select auto_apply_waitlist_suggestion($1,$2)',[suggestionId,note]));

// Waiting items from before the migration: a listing whose page still matches, a "not sure" finding, a closure.
await addResource(901); await setState(901,{daysAgo:1});
await addResource(902); await setState(902,{daysAgo:1,status:'uncertain'}); await finding(902,'uncertain');
await addResource(903); await setState(903,{daysAgo:1,status:'changed'}); await finding(903,'closure',{evidence:{closure:'This program has closed.'}});
const statusesBefore=await rows('select id,status from waitlists order by id');

await test('migration 0037 applies, twice, and changes no waitlist status',async()=>{
  await db.exec(read('0037_checker_auto_apply.sql'));
  await db.exec(read('0037_checker_auto_apply.sql'));
  assert.deepEqual(await rows('select id,status from waitlists order by id'),statusesBefore);
  assert.deepEqual(await rows('select waitlist_auto_apply,resource_auto_apply from checker_automation'),[{waitlist_auto_apply:true,resource_auto_apply:true}]);
  assert.equal(await scalar("select count(*)::int from waitlist_status_suggestions where status='pending' and agreeing_since is null"),0,'waiting suggestions start their clock');
  assert.equal(await scalar("select count(*)::int from pg_constraint where conrelid='public.waitlist_status_suggestions'::regclass and contype='c' and pg_get_constraintdef(oid) like '%superseded%'"),1);
});
await test('the clean-up dates listings whose page still matches, closes "not sure" findings and keeps a closure',async()=>{
  assert.equal(day(await scalar('select last_verified from resources where id=$1',[id(901)])),await daysBefore(1),'the day the page was read');
  assert.equal(await scalar("select resolution from resource_source_findings where resource_id=$1",[id(902)]),'superseded');
  assert.equal(await scalar("select resolution from resource_source_findings where resource_id=$1",[id(903)]),'pending');
  assert.equal(await scalar('select last_verified from resources where id=$1',[id(903)]),null,'a listing with a closure notice gets no date');
  const report=await asRole('service_role','',()=>scalar('select checker_health_report()'));
  assert.equal(report.review.page_still_matches,0);
});
await test('only admins read the switch, and only the database owner changes it',async()=>{
  assert.equal((await asRole('authenticated',adminId,()=>rows('select * from checker_automation'))).length,1);
  assert.equal((await asRole('authenticated',userId,()=>rows('select * from checker_automation'))).length,0);
  await rejects(()=>asRole('anon','',()=>rows('select * from checker_automation')),/permission denied/i,'anon');
  await rejects(()=>asRole('authenticated',adminId,()=>db.query('update checker_automation set waitlist_auto_apply=false')),/permission denied/i,'admin update');
  await rejects(()=>asRole('service_role','',()=>db.query('update checker_automation set waitlist_auto_apply=false')),/permission denied/i,'service role update');
  await rejects(()=>db.query('insert into checker_automation(id) values(false)'),/check constraint/i,'one row only');
});
await test('the checker applies a waitlist change: status, date, new note, old note kept',async()=>{
  const s=await suggest('auto-open');
  assert.equal(await apply(s,'  New note.  '),'applied');
  const w=(await rows("select status,last_checked,public_notes,check_failures from waitlists where id='auto-open'"))[0];
  assert.deepEqual({...w,last_checked:day(w.last_checked)},{status:'open',last_checked:today,public_notes:'New note.',check_failures:0});
  const row=(await rows('select status,auto_applied,previous_public_notes,reviewed_by,reviewed_at from waitlist_status_suggestions where id=$1',[s]))[0];
  assert.equal(row.status,'approved'); assert.equal(row.auto_applied,true); assert.equal(row.previous_public_notes,'Old note.');
  assert.equal(row.reviewed_by,null); assert.ok(row.reviewed_at);
  assert.equal(await apply(s),'not_pending','a second call does nothing');
});
await test('an empty note keeps the old public note',async()=>{
  const s=await suggest('auto-nonote',{from:'open',to:'closed'});
  assert.equal(await apply(s,'   '),'applied');
  assert.equal(await scalar("select public_notes from waitlists where id='auto-nonote'"),'Old note.');
});
await test('it refuses a change that no longer fits, and changes nothing',async()=>{
  const edited=await suggest('auto-edited');
  await db.query("update waitlists set status='limited' where id='auto-edited'");   // a person edited the status meanwhile
  assert.equal(await apply(edited),'stale');
  assert.equal(await apply(await suggest('auto-unverified',{verified:false})),'stale');
  assert.equal(await apply(await suggest('auto-noquote',{evidence:'  '})),'stale');
  assert.equal(await apply(await suggest('auto-unpublished',{published:false})),'stale');
  assert.equal(await apply(await suggest('auto-unknown',{from:'open',to:'unknown'})),'stale');
  assert.equal(await apply('99999999-0000-4000-8000-000000000000'),'not_pending');
  assert.deepEqual((await rows("select id,status,public_notes from waitlists where id like 'auto-%' and id not in ('auto-open','auto-nonote') order by id")),[
    {id:'auto-edited',status:'limited',public_notes:'Old note.'},{id:'auto-noquote',status:'closed',public_notes:'Old note.'},
    {id:'auto-unknown',status:'open',public_notes:'Old note.'},{id:'auto-unpublished',status:'closed',public_notes:'Old note.'},
    {id:'auto-unverified',status:'closed',public_notes:'Old note.'}]);
  assert.equal(await scalar("select count(*)::int from waitlist_status_suggestions where waitlist_id like 'auto-%' and status='pending'"),5);
});
await test('only the service role can apply or expire; a person keeps the review function',async()=>{
  const s=await suggest('auto-roles');
  for(const [role,user] of [['anon',''],['authenticated',userId],['authenticated',adminId]]){
    await rejects(()=>asRole(role,user,()=>scalar('select auto_apply_waitlist_suggestion($1,$2)',[s,'x'])),/permission denied/i,role+' apply');
    await rejects(()=>asRole(role,user,()=>scalar('select expire_stale_waitlist_suggestions(14)')),/permission denied/i,role+' expire');
  }
  await asRole('authenticated',adminId,()=>scalar('select (review_waitlist_suggestion($1,false)).status',[s]));
  assert.equal(await scalar('select status from waitlist_status_suggestions where id=$1',[s]),'rejected');
});
await test('with the switch off nothing is applied',async()=>{
  const s=await suggest('auto-off');
  await db.query('update checker_automation set waitlist_auto_apply=false');
  assert.equal(await apply(s),'off');
  assert.equal(await scalar("select status from waitlists where id='auto-off'"),'closed');
  await db.query('update checker_automation set waitlist_auto_apply=true');
  assert.equal(await apply(s),'applied');
});
await test('a suggestion not seen for 14 days is closed; a newer one stays',async()=>{
  const oldOne=await suggest('auto-old',{ageDays:15});
  const fresh=await suggest('auto-fresh',{ageDays:13});
  const before=await scalar("select count(*)::int from waitlist_status_suggestions where status='pending' and updated_at<now()-interval '14 days'");
  assert.equal(await asRole('service_role','',()=>scalar('select expire_stale_waitlist_suggestions(14)')),before);
  assert.equal(await scalar('select status from waitlist_status_suggestions where id=$1',[oldOne]),'expired');
  assert.equal(await scalar('select status from waitlist_status_suggestions where id=$1',[fresh]),'pending');
  assert.equal(await scalar("select status from waitlists where id='auto-old'"),'closed','expiring changes no status');
});

await test('a page that still matches sets the date of the listing without a click',async()=>{
  await addResource(910,{lastVerified:await daysBefore(40)});
  assert.equal(await complete(910,{status:'unchanged',source_hash:'h',resource_signature:'s'}),'unchanged');
  assert.equal(day(await scalar('select last_verified from resources where id=$1',[id(910)])),today);
  assert.equal(await scalar('select s.checked_resource_updated_at=r.updated_at from resources r join resource_source_states s on s.resource_id=r.id where r.id=$1',[id(910)]),true);
  assert.equal((await asRole('authenticated',adminId,()=>rows('select * from resource_checks_awaiting_confirmation()'))).filter((r)=>r.resource_id===id(910)).length,0);
  // Not published: no date.
  await addResource(911,{published:false});
  await complete(911,{status:'unchanged',source_hash:'h',resource_signature:'s'});
  assert.equal(await scalar('select last_verified from resources where id=$1',[id(911)]),null);
});
await test('a change with a quote for every field is applied and recorded',async()=>{
  await addResource(920);
  await db.query("update resources set phone='503-555-0100',description='Old text.' where id=$1",[id(920)]);
  assert.equal(await changed(920,{phone:'503-555-0142',referral_required:true}),'auto_applied');
  const r=(await rows('select phone,description,referral_required,last_verified from resources where id=$1',[id(920)]))[0];
  assert.deepEqual(r,{phone:'503-555-0142',description:'Old text.',referral_required:true,last_verified:null});
  const f=(await rows('select resolution,auto_applied,resolved_by,before_fields from resource_source_findings where resource_id=$1',[id(920)]))[0];
  assert.equal(f.resolution,'accepted'); assert.equal(f.auto_applied,true); assert.equal(f.resolved_by,null);
  const s=(await rows('select resource_signature,last_status,last_confirmed_at from resource_source_states where resource_id=$1',[id(920)]))[0];
  assert.equal(s.resource_signature,null,'the next check compares again'); assert.equal(s.last_status,'changed'); assert.ok(s.last_confirmed_at);
});
await test('a closure, a service area change, a missing quote or a forbidden field waits for a person',async()=>{
  await addResource(930); await addResource(931); await addResource(932); await addResource(933); await addResource(934);
  assert.equal(await changed(930,{},{kind:'closure',reviewOnly:true,evidence:{closure:'This program has closed.'}}),'needs_review');
  assert.equal(await changed(931,{phone:'503-555-0142'},{reviewOnly:true}),'needs_review');
  assert.equal(await changed(932,{phone:'503-555-0142'},{evidence:{identity:'Resource 932'}}),'needs_review');
  assert.equal(await changed(933,{published:'false'}),'needs_review');
  assert.equal(await changed(934,{application_method:'send_password'}),'needs_review');
  assert.equal(await scalar("select count(*)::int from resource_source_findings where resource_id=any($1) and resolution='pending' and not auto_applied",[[930,931,932,933,934].map(id)]),5);
  assert.equal(await scalar('select count(*)::int from resources where id=any($1) and (phone is not null or not published)',[[930,931,932,933,934].map(id)]),0);
});
await test('a change that a person dismissed is not applied when it is seen again',async()=>{
  await addResource(940);
  await db.query('update checker_automation set resource_auto_apply=false');
  assert.equal(await changed(940,{phone:'503-555-0142'}),'needs_review','switch off: as before 0037');
  assert.equal(await scalar('select phone from resources where id=$1',[id(940)]),null);
  const findingId=await scalar('select id from resource_source_findings where resource_id=$1',[id(940)]);
  await asRole('authenticated',adminId,()=>scalar("select resolve_resource_source_finding($1,'dismiss',null)",[findingId]));
  await db.query('update checker_automation set resource_auto_apply=true');
  await release(940);
  assert.equal(await changed(940,{phone:'503-555-0142'}),'already_reviewed');
  assert.equal(await scalar('select phone from resources where id=$1',[id(940)]),null);
});
await test('"not sure" is logged, but it is not put in the review list',async()=>{
  await addResource(950);
  await finding(950,'uncertain',{fingerprint:'older-uncertain'});
  await finding(950,'closure',{fingerprint:'waiting-closure',evidence:{closure:'Closed.'}});
  const result={status:'uncertain',kind:'uncertain',review_only:true,fingerprint:'u-950',source_url:'https://provider.example/950',source_hash:'h',resource_signature:'s',before_fields:{},proposed_fields:{},evidence:{},summary:'Not sure.'};
  assert.equal(await complete(950,result),'needs_review','the closure still waits');
  assert.deepEqual(await rows('select fingerprint,resolution from resource_source_findings where resource_id=$1 order by fingerprint',[id(950)]),[
    {fingerprint:'older-uncertain',resolution:'superseded'},{fingerprint:'waiting-closure',resolution:'pending'}]);
  await addResource(951);
  assert.equal(await complete(951,result),'uncertain');
  assert.equal(await scalar('select count(*)::int from resource_source_findings where resource_id=$1',[id(951)]),0);
  assert.equal(await scalar("select count(*)::int from resource_source_attempts where resource_id=$1 and outcome='uncertain'",[id(951)]),1);
  assert.equal(await scalar('select last_verified from resources where id=$1',[id(951)]),null,'no date without a clear result');
});
await test('with the resource switch off, a matching page waits for the click again',async()=>{
  await db.query('update checker_automation set resource_auto_apply=false');
  await addResource(960);
  assert.equal(await complete(960,{status:'unchanged',source_hash:'h',resource_signature:'s'}),'unchanged');
  assert.equal(await scalar('select last_verified from resources where id=$1',[id(960)]),null);
  assert.equal((await asRole('authenticated',adminId,()=>rows('select * from resource_checks_awaiting_confirmation()'))).filter((r)=>r.resource_id===id(960)).length,1);
  await db.query('update checker_automation set resource_auto_apply=true');
});
console.log(passed+' checker health database tests passed');
