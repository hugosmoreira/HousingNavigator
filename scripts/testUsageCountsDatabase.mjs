// Isolated real PostgreSQL (PGlite) tests for usage counts (migration 0036).
// Never connects to Supabase.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
const read=(name)=>readFileSync(new URL('../supabase/migrations/'+name,import.meta.url),'utf8');
const adminId='10000000-0000-4000-8000-000000000001';
const userId='10000000-0000-4000-8000-000000000002';
const resourceId='20000000-0000-4000-8000-000000000001';
const draftId='20000000-0000-4000-8000-000000000002';
const propertyId='30000000-0000-4000-8000-000000000001';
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
// The browser's call: anon, named arguments like PostgREST sends them.
const record=(event,kind=null,subject=null,state=null,county=null,role='anon')=>asRole(role,'',()=>db.query(
  'select public.record_usage(p_event=>$1,p_kind=>$2,p_subject=>$3,p_state=>$4,p_county=>$5)',[event,kind,subject,state,county]));
const counts=()=>rows('select event,kind,subject,state,county,count from usage_counts order by event,kind,subject,state,county');
const report=(days=30)=>asRole('authenticated',adminId,()=>scalar('select public.usage_report($1)',[days]));

// ---------- the tables 0036 reads, with the columns it uses ----------
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth;
  create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql as $$
    select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  create table public.admin_users(user_id uuid primary key);
  create function public.is_admin() returns boolean language sql security definer set search_path='' as $$
    select exists(select 1 from public.admin_users where user_id=auth.uid()) $$;
  grant usage on schema auth,public to anon,authenticated,service_role;
  create table public.resources(id uuid primary key,name text not null,county text not null,state text,published boolean not null default false);
  create table public.waitlists(id text primary key,housing_authority text not null,program_name text,county text not null,state text,published boolean not null default false);
  create table public.affordable_properties(id uuid primary key,name text not null,county text not null,state text not null,published boolean not null default false);
  create table public.profiles(id uuid primary key,created_at timestamptz not null default now());
  create table public.waitlist_alerts(user_id uuid not null,waitlist_id text not null references public.waitlists(id),created_at timestamptz not null default now());
  create table public.saved_resources(user_id uuid not null,resource_id uuid not null,created_at timestamptz not null default now());
`);
await db.query('insert into auth.users values($1),($2)',[adminId,userId]);
await db.query('insert into admin_users values($1)',[adminId]);
await db.query("insert into resources values($1,'Rent Help Office','Lane','OR',true),($2,'Draft Office','Lane','OR',false)",[resourceId,draftId]);
await db.query("insert into waitlists values('wl-1','Example Housing','Voucher','Baker','OR',true),('wl-draft','Draft Housing',null,'Baker','OR',false)");
await db.query("insert into affordable_properties values($1,'Maple Court','Clark','WA',true)",[propertyId]);

await test('migration 0036 applies, and applies a second time',async()=>{
  await db.exec(read('0036_usage_counts.sql'));
  await db.exec(read('0036_usage_counts.sql'));
});

await test('nobody reads or writes the table directly',async()=>{
  for(const role of ['anon','authenticated']){
    await rejects(()=>asRole(role,adminId,()=>rows('select * from usage_counts')),/permission denied/i,role+' read');
    await rejects(()=>asRole(role,adminId,()=>db.query("insert into usage_counts(day,event) values(current_date,'page_view')")),/permission denied/i,role+' write');
  }
});

await test('a page view adds 1 each time, for visitors with and without an account',async()=>{
  await record('page_view',null,'home');
  await record('page_view',null,'home');
  await record('page_view','ignored','home',null,null,'authenticated');
  assert.deepEqual(await counts(),[{event:'page_view',kind:'',subject:'home',state:'',county:'',count:3}]);
});

await test('a county page view keeps its county',async()=>{
  await record('page_view',null,'housing_help_baker_all','OR','Baker');
  await record('page_view',null,'housing_help_hood_river_all','OR','Hood River');
  const got=await rows("select subject,state,county,count from usage_counts where county<>'' order by subject");
  assert.deepEqual(got,[
    {subject:'housing_help_baker_all',state:'OR',county:'Baker',count:1},
    {subject:'housing_help_hood_river_all',state:'OR',county:'Hood River',count:1},
  ]);
});

await test('a listing event takes the county from the published listing, not from the browser',async()=>{
  await record('listing_view','resource',resourceId,'WA','Wrong');
  await record('phone_click','resource',resourceId);
  await record('website_click','waitlist','wl-1');
  await record('listing_view','waitlist','wl-1');
  await record('listing_view','property',propertyId);
  const got=await rows("select event,kind,subject,state,county,count from usage_counts where event<>'page_view' order by event,kind");
  assert.deepEqual(got,[
    {event:'listing_view',kind:'property',subject:propertyId,state:'WA',county:'Clark',count:1},
    {event:'listing_view',kind:'resource',subject:resourceId,state:'OR',county:'Lane',count:1},
    {event:'listing_view',kind:'waitlist',subject:'wl-1',state:'OR',county:'Baker',count:1},
    {event:'phone_click',kind:'resource',subject:resourceId,state:'OR',county:'Lane',count:1},
    {event:'website_click',kind:'waitlist',subject:'wl-1',state:'OR',county:'Baker',count:1},
  ]);
});

await test('a county filter is counted by list and county',async()=>{
  await record('county_filter','resources','ignored','OR','Lane');
  await record('county_filter','waitlists',null,null,'Baker');
  const got=await rows("select kind,subject,state,county,count from usage_counts where event='county_filter' order by kind");
  assert.deepEqual(got,[
    {kind:'resources',subject:'',state:'OR',county:'Lane',count:1},
    {kind:'waitlists',subject:'',state:'',county:'Baker',count:1},
  ]);
});

await test('anything that does not fit is dropped without an error',async()=>{
  const before=await scalar('select coalesce(sum(count),0)::int from usage_counts');
  const bad=[
    [null],['unknown_event',null,'home'],['page_view'],['page_view',null,'Home'],['page_view',null,'a b'],
    ['page_view',null,'/resources?q=someone'],['page_view',null,'x'.repeat(81)],
    ['page_view',null,'home','OR',null],['page_view',null,'home','CA','Lane'],['page_view',null,'home','OR',"Lane'; drop table x"],
    ['listing_view','resource',draftId],['listing_view','waitlist','wl-draft'],['listing_view','waitlist','no-such-list'],
    ['listing_view','resource','not-a-uuid'],['listing_view','property','not-a-uuid'],['listing_view','person',resourceId],
    ['listing_view',null,resourceId],['phone_click','waitlist','x'.repeat(201)],
    ['county_filter','people',null,'OR','Lane'],['county_filter','resources',null,'OR',null],
    ['county_filter','resources',null,'OR','97401'],['county_filter','resources',null,'XX','Lane'],
  ];
  for(const args of bad)await record(...args);
  assert.equal(await scalar('select coalesce(sum(count),0)::int from usage_counts'),before);
});

await test('nothing about the caller is stored',async()=>{
  const columns=(await rows("select column_name from information_schema.columns where table_name='usage_counts' order by 1")).map((r)=>r.column_name);
  assert.deepEqual(columns,['count','county','day','event','kind','state','subject']);
  await asRole('authenticated',userId,()=>db.query("select public.record_usage('page_view',null,'resources')"));
  assert.equal(await scalar("select count(*)::int from usage_counts where subject like '%'||$1||'%'",[userId]),0);
});

await test('the day is the Pacific date',async()=>{
  assert.deepEqual((await rows('select distinct day::text as day from usage_counts')).map((r)=>r.day),
    [await scalar("select ((now() at time zone 'America/Los_Angeles')::date)::text")]);
});

await test('one row stops at 1,000,000',async()=>{
  await db.query("update usage_counts set count=999999 where event='page_view' and subject='home'");
  await record('page_view',null,'home');
  await record('page_view',null,'home');
  assert.equal(await scalar("select count from usage_counts where event='page_view' and subject='home'"),1000000);
  await db.query("update usage_counts set count=3 where event='page_view' and subject='home'");
});

await test('at most 3000 different rows are created per day; known rows still count',async()=>{
  const have=await scalar('select count(*)::int from usage_counts');
  await db.query(`insert into usage_counts(day,event,subject,count)
    select (now() at time zone 'America/Los_Angeles')::date,'page_view','filler_'||n,1 from generate_series(1,$1) n`,[3000-have]);
  await record('page_view',null,'one_more_page');
  assert.equal(await scalar("select count(*)::int from usage_counts where subject='one_more_page'"),0);
  await record('page_view',null,'home');
  assert.equal(await scalar("select count from usage_counts where subject='home'"),4);
  await db.query("delete from usage_counts where subject like 'filler_%'");
});

await test('only admins read the report',async()=>{
  await rejects(()=>asRole('anon','',()=>rows('select public.usage_report(30)')),/permission denied/i,'anon');
  await rejects(()=>asRole('authenticated',userId,()=>rows('select public.usage_report(30)')),/not authorized/i,'a signed-in visitor');
  assert.equal((await report()).days,30);
});

await test('the report adds up totals, pages, counties and listings',async()=>{
  await db.query("insert into profiles(id,created_at) values($1,now()-interval '90 days'),($2,now())",[adminId,userId]);
  await db.query("insert into waitlist_alerts(user_id,waitlist_id,created_at) values($1,'wl-1',now()-interval '90 days'),($2,'wl-1',now())",[adminId,userId]);
  await db.query('insert into saved_resources(user_id,resource_id) values($1,$2)',[userId,resourceId]);
  // An older day, outside a 7-day report and inside a 30-day one.
  await db.query(`insert into usage_counts(day,event,kind,subject,state,county,count)
    values((now() at time zone 'America/Los_Angeles')::date-10,'listing_view','waitlist','wl-1','OR','Baker',40)`);
  const r=await report(30);
  assert.deepEqual(r.totals,{page_view:7,listing_view:43,phone_click:1,website_click:1,county_filter:2});
  assert.equal(r.by_day.length,2);
  assert.equal(r.by_day[0].listing_view,40);
  assert.deepEqual(r.pages[0],{page:'home',views:4});
  const baker=r.counties.find((c)=>c.county==='Baker'&&c.state==='OR');
  assert.deepEqual(baker,{state:'OR',county:'Baker',county_page_views:1,listing_views:41,phone_clicks:0,website_clicks:1,filter_uses:0,follows:2,new_follows:1,total:43});
  assert.equal(r.counties[0].county,'Baker','the busiest county comes first');
  const lane=r.counties.find((c)=>c.county==='Lane');
  assert.deepEqual([lane.listing_views,lane.phone_clicks,lane.filter_uses],[1,1,1]);
  assert.deepEqual(r.listings[0],{kind:'waitlist',id:'wl-1',state:'OR',county:'Baker',views:41,phone_clicks:0,website_clicks:1,name:'Example Housing, Voucher'});
  assert.equal(r.listings.find((l)=>l.kind==='resource').name,'Rent Help Office');
  assert.equal(r.listings.find((l)=>l.kind==='property').name,'Maple Court');
  assert.deepEqual(r.people,{accounts:2,new_accounts:1,waitlist_follows:2,new_waitlist_follows:1,people_following:2,saved_resources:1,new_saved_resources:1});
  const week=await report(7);
  assert.equal(week.totals.listing_view,3);
  assert.equal(week.by_day.length,1);
  assert.equal(week.counties.find((c)=>c.county==='Baker').new_follows,1);
});

await test('the number of days is kept between 1 and 366',async()=>{
  assert.equal((await report(0)).days,1);
  assert.equal((await report(100000)).days,366);
  assert.equal((await report(null)).days,30);
});

await test('a removed listing still shows in the report, without a name',async()=>{
  await db.query("update usage_counts set subject='wl-gone' where subject='wl-1' and event='website_click'");
  assert.equal((await report()).listings.find((l)=>l.id==='wl-gone').name,'(removed listing)');
});
console.log(passed+' usage count database tests passed');
