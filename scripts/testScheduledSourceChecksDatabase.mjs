// Isolated real PostgreSQL (PGlite) tests for scheduled source checks (migration 0031).
// Never connects to Supabase. pg_cron and Vault are absent here, so 0031 must degrade to warnings.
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
`);
await db.exec(read('0024_resource_service_tags.sql'));
await db.exec(read('0026_resource_source_checks.sql'));
await test('migration 0031 applies without pg_cron or Vault (warnings only)',()=>db.exec(read('0031_scheduled_resource_source_checks.sql')));
await db.query('insert into auth.users values($1),($2)',[adminId,userId]);
await db.query('insert into admin_users values($1)',[adminId]);

const id=(n)=>'30000000-0000-4000-8000-'+String(n).padStart(12,'0');
async function addResource(n,{category='supportive_services',published=true,source='https://provider.example/'+n,priority=0,lastVerified=null}={}){
  await db.query(`insert into resources(id,name,category,county,state,source_url,published,priority_score,last_verified)
    values($1,$2,$3,'Lane','OR',$4,$5,$6,$7)`,[id(n),'Resource '+n,category,source,published,priority,lastVerified]);
}
async function setState(n,{daysAgo=null,status='unchanged',retryAfter=null,leaseUntil=null,edited=false}={}){
  await db.query(`insert into resource_source_states(resource_id,last_status,last_success_at,retry_after,lease_until,checked_resource_updated_at)
    select r.id,$2,case when $3::int is null then null else now()-make_interval(days=>$3::int) end,$4::timestamptz,$5::timestamptz,
      case when $6::boolean then r.updated_at-interval '1 hour' else r.updated_at end
    from resources r where r.id=$1`,[id(n),status,daysAgo,retryAfter,leaseUntil,edited]);
}
const due=(limit)=>asRole('service_role','',async()=>(await rows(
  limit===undefined?'select due_resource_source_checks() as id':'select due_resource_source_checks($1) as id',
  limit===undefined?[]:[limit])).map((r)=>r.id));

// ---------- which listings are due ----------
await addResource(1,{category:'emergency_shelter',priority:5});            // never checked
await addResource(2,{priority:9});                                          // never checked, higher priority
await addResource(3,{category:'rent_assistance'}); await setState(3,{daysAgo:20});   // crisis: 14-day interval
await addResource(4);                              await setState(4,{daysAgo:20});   // 30-day interval, not due
await addResource(5);                              await setState(5,{daysAgo:40});   // overdue
await addResource(6,{published:false});                                     // draft
await addResource(7,{source:null});                                         // nothing to read
await addResource(8); await setState(8,{status:'unreadable',retryAfter:new Date(Date.now()+3600_000).toISOString()});
await addResource(9); await setState(9,{status:'not_checked',leaseUntil:new Date(Date.now()+60_000).toISOString()});

await test('due list: never-checked first by priority, then oldest; crisis help every 14 days',async()=>{
  assert.deepEqual(await due(5),[id(2),id(1),id(5),id(3)]);
});
await test('the categories split from supportive services keep the 30-day interval',async()=>{
  for(const category of ['coordinated_entry','housing_authority','case_management','supportive_services']){
    assert.equal(await scalar("select resource_source_check_interval($1)=interval '30 days'",[category]),true,category);
  }
  assert.equal(await scalar("select resource_source_check_interval('rent_assistance')=interval '14 days'"),true);
});
await test('due list excludes drafts, missing sources, retry delays and active leases',async()=>{
  const all=await due(5);
  for(const n of [4,6,7,8,9]) assert.ok(!all.includes(id(n)),'resource '+n+' should not be due');
});
await test('due list defaults to 2 and caps the batch between 1 and 5',async()=>{
  assert.equal((await due()).length,2);
  assert.equal((await due(0)).length,1);
  assert.equal((await due(-3)).length,1);
  for(let n=20;n<28;n++) await addResource(n);
  assert.equal((await due(99)).length,5);
  await db.query('delete from resources where id = any($1::uuid[])',[[...Array(8)].map((_,i)=>id(20+i))]);
});
await test('only the service role can list due listings',async()=>{
  await rejects(()=>asRole('anon','',()=>rows('select due_resource_source_checks(2)')),/permission denied/i,'anon');
  await rejects(()=>asRole('authenticated',adminId,()=>rows('select due_resource_source_checks(2)')),/permission denied/i,'admin user');
});
await test('the cron entry point is not callable by clients and skips cleanly without Vault',async()=>{
  await rejects(()=>asRole('anon','',()=>rows('select invoke_resource_source_check()')),/permission denied/i,'anon');
  await rejects(()=>asRole('authenticated',adminId,()=>rows('select invoke_resource_source_check()')),/permission denied/i,'admin user');
});

// ---------- recording which version was compared ----------
await test('a readable check records the compared version; an unreadable one keeps the old version',async()=>{
  await db.query('update resource_source_states set retry_after=null,lease_until=null where resource_id=$1',[id(4)]);
  const version=await scalar('select updated_at from resources where id=$1',[id(4)]);
  await asRole('service_role','',async()=>{
    const token=await scalar('select claim_resource_source_check($1)',[id(4)]);
    assert.equal(await scalar('select complete_resource_source_check($1,$2,$3,$4::jsonb)',
      [id(4),token,version,JSON.stringify({status:'unchanged',source_hash:'h1',resource_signature:'s1'})]),'unchanged');
  });
  const recorded=await scalar('select checked_resource_updated_at from resource_source_states where resource_id=$1',[id(4)]);
  assert.equal(new Date(recorded).getTime(),new Date(version).getTime());
  await db.query('update resource_source_states set retry_after=null where resource_id=$1',[id(4)]);
  await asRole('service_role','',async()=>{
    const token=await scalar('select claim_resource_source_check($1)',[id(4)]);
    assert.equal(await scalar('select complete_resource_source_check($1,$2,$3,$4::jsonb)',
      [id(4),token,version,JSON.stringify({status:'unreadable',error:'blocked',retry_after:new Date(Date.now()+60_000).toISOString()})]),'unreadable');
  });
  const after=await scalar('select checked_resource_updated_at from resource_source_states where resource_id=$1',[id(4)]);
  assert.equal(new Date(after).getTime(),new Date(version).getTime(),'unreadable must not move the compared version');
  assert.equal(await scalar('select last_verified from resources where id=$1',[id(4)]),null,'the checker never stamps the public date');
});

// ---------- one-click confirmation ----------
const old='2026-08-27';
await addResource(40,{lastVerified:old}); await setState(40,{daysAgo:3});                 // offered
await addResource(41,{lastVerified:old}); await setState(41,{daysAgo:3,edited:true});     // edited after check
await addResource(42,{lastVerified:old}); await setState(42,{daysAgo:3});                 // pending finding
await db.query(`insert into resource_source_findings(resource_id,resource_name,fingerprint,kind,source_url,base_updated_at,before_fields,proposed_fields,evidence,summary)
  values($1,'Resource 42','f42','changes','https://provider.example/42',now(),'{}','{}','{}','Review')`,[id(42)]);
await addResource(43); await setState(43,{daysAgo:3});
await db.query("update resources set last_verified=(now()-interval '3 days')::date + 1 where id=$1",[id(43)]);   // already newer
await db.query('update resource_source_states set checked_resource_updated_at=(select updated_at from resources where id=$1) where resource_id=$1',[id(43)]);
await addResource(44,{lastVerified:old}); await setState(44,{daysAgo:3,status:'changed'});  // differences found
await addResource(45,{published:false,lastVerified:old}); await setState(45,{daysAgo:3});   // draft
const awaiting=()=>asRole('authenticated',adminId,async()=>(await rows('select * from resource_checks_awaiting_confirmation()')));

await test('only unchanged, unedited, published listings with an older date are offered',async()=>{
  const list=await awaiting();
  const ids=list.map((r)=>r.resource_id);
  assert.ok(ids.includes(id(40)),'resource 40 should be offered');
  for(const n of [41,42,43,44,45]) assert.ok(!ids.includes(id(n)),'resource '+n+' should not be offered');
  const expected=await scalar("select (last_success_at at time zone 'America/Los_Angeles')::date::text from resource_source_states where resource_id=$1",[id(40)]);
  const row=list.find((r)=>r.resource_id===id(40));
  assert.equal(new Date(row.checked_on).toISOString().slice(0,10),expected);
  assert.equal(row.source_url,'https://provider.example/40');
});
await test('non-admins cannot list or confirm',async()=>{
  await rejects(()=>asRole('authenticated',userId,()=>rows('select * from resource_checks_awaiting_confirmation()')),/Admin access required/,'list');
  await rejects(()=>asRole('authenticated',userId,()=>rows('select confirm_unchanged_resource_checks($1)',[[id(40)]])),/Admin access required/,'confirm');
  await rejects(()=>asRole('anon','',()=>rows('select confirm_unchanged_resource_checks($1)',[[id(40)]])),/permission denied/i,'anon');
});
await test('confirming stamps only eligible listings with the date the page was read',async()=>{
  const before=(await rows('select * from resources where id=$1',[id(40)]))[0];
  const count=await asRole('authenticated',adminId,()=>scalar('select confirm_unchanged_resource_checks($1)',[[id(40),id(41),id(42),id(43),id(44),id(45),id(40)]]));
  assert.equal(count,1);
  const after=(await rows('select * from resources where id=$1',[id(40)]))[0];
  const checked=await scalar("select (last_success_at at time zone 'America/Los_Angeles')::date::text from resource_source_states where resource_id=$1",[id(40)]);
  assert.equal(new Date(after.last_verified).toISOString().slice(0,10),checked);
  for(const key of ['name','description','phone','public_notes','published','source_url']) assert.deepEqual(after[key],before[key],key+' must not change');
  assert.ok(await scalar('select last_confirmed_at from resource_source_states where resource_id=$1',[id(40)]),'confirmation time recorded');
  for(const n of [41,42,44,45]) assert.equal(new Date(await scalar('select last_verified from resources where id=$1',[id(n)])).toISOString().slice(0,10),old,'resource '+n+' untouched');
});
await test('confirming again changes nothing; oversized requests are refused',async()=>{
  assert.equal(await asRole('authenticated',adminId,()=>scalar('select confirm_unchanged_resource_checks($1)',[[id(40)]])),0);
  assert.ok(!(await awaiting()).some((r)=>r.resource_id===id(40)),'a confirmed listing is no longer offered');
  const many=[...Array(501)].map((_,i)=>id(1000+i));
  await rejects(()=>asRole('authenticated',adminId,()=>rows('select confirm_unchanged_resource_checks($1)',[many])),/at most 500/,'cap');
  assert.equal(await asRole('authenticated',adminId,()=>scalar('select confirm_unchanged_resource_checks($1)',[[]])),0);
});
await test('a listing edited after confirmation is not offered until it is checked again',async()=>{
  await addResource(46,{lastVerified:old}); await setState(46,{daysAgo:2});
  assert.ok((await awaiting()).some((r)=>r.resource_id===id(46)));
  await db.query("update resources set phone='541-555-0100' where id=$1",[id(46)]);
  assert.ok(!(await awaiting()).some((r)=>r.resource_id===id(46)));
  assert.equal(await asRole('authenticated',adminId,()=>scalar('select confirm_unchanged_resource_checks($1)',[[id(46)]])),0);
});
console.log(passed+' scheduled source-check database tests passed');
