/// <reference lib="deno.ns" />
// @ts-expect-error Deno resolves npm specifiers.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { fetchPublicHttpText } from '../_shared/checkerSecurity.ts';
import {
  buildSourcePlan, canReuseSourceAnalysis, findingFingerprint, retryDelayMs,
  SOURCE_FIELDS, SOURCE_CHECK_POLICY_VERSION, sourceDigest, sourcePageText,
} from '../_shared/resourceSourceChecks.ts';
import { compareResourceSource } from '../_shared/resourceSourceExtractor.ts';
import { failedSourceCheck } from '../_shared/checkFailureReasons.ts';
import { scheduledRunPause } from '../_shared/checkerHealth.ts';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-client-info, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status=200) => new Response(JSON.stringify(body), {
  status, headers: { ...headers, 'Content-Type': 'application/json' },
});
const RESOURCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Scheduled runs check a few listings per tick, in parallel, to stay well inside the function time limit.
const SCHEDULED_BATCH = 2;

/** Constant-time comparison for the cron secret (same helper as the waitlist checker). */
async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const viewA = new Uint8Array(hashA);
  const viewB = new Uint8Array(hashB);
  let difference = 0;
  for (let i = 0; i < viewA.length; i++) difference |= viewA[i] ^ viewB[i];
  return difference === 0;
}

type CheckResponse = { code: number; body: Record<string, unknown> };

/** Compare ONE stored resource with its stored source. Records evidence; never edits the listing. */
// deno-lint-ignore no-explicit-any
async function checkResource(admin: any, apiKey: string, id: string, trigger: 'admin-requested'|'scheduled'): Promise<CheckResponse> {
  const { data: resource,error: resourceError } = await admin.from('resources')
    .select('id,name,category,description,who_qualifies,cost_details,public_notes,phone,application_method,referral_required,source_url,website,updated_at,published')
    .eq('id',id).maybeSingle();
  if (resourceError) return { code:500,body:{ error:'Resource lookup failed.' } };
  if (!resource) return { code:404,body:{ error:'Resource not found.' } };
  const { data: areas,error: areaError } = await admin.from('resource_service_areas')
    .select('state,county').eq('resource_id',id).order('sort_order');
  if (areaError) return { code:500,body:{ error:'Service-area lookup failed.' } };
  const { data: previous,error: stateError } = await admin.from('resource_source_states')
    .select('*').eq('resource_id',id).maybeSingle();
  if (stateError) return { code:500,body:{ error:'Source-check history unavailable.' } };
  const { data: lease,error: leaseError } = await admin.rpc('claim_resource_source_check',{ p_resource_id:id });
  if (leaseError) return { code:500,body:{ error:'Could not start source check.' } };
  if (!lease) return { code:200,body:{ status:'deferred',message:'Already being checked or waiting before retrying.',retry_after:previous?.retry_after } };
  let result: Record<string,unknown>;
  try {
    const sourceUrl = resource.source_url || resource.website;
    if (!sourceUrl) throw new Error('missing_source');
    const fetched = await fetchPublicHttpText(sourceUrl,{
      signal:AbortSignal.timeout(15_000),
      headers:{ 'User-Agent':`HousingNavigatorSourceCheck/1.0 (+https://housingnavigator.us; ${trigger})`,
        Accept:'text/html,application/xhtml+xml' },
    });
    const page = sourcePageText(fetched.text);
    if (page.length<250 || page.length>45_000 ||
        /verify you are human|enable javascript and cookies to continue|checking your browser/i.test(page)) {
      throw new Error('unreadable_source');
    }
    const comparison: Record<string,unknown> = { name:resource.name,category:resource.category };
    for (const field of SOURCE_FIELDS) comparison[field] = field === 'service_area' ? areas : resource[field];
    comparison.source_url=sourceUrl;
    const hash=await sourceDigest(page);
    const signature=await sourceDigest(JSON.stringify([SOURCE_CHECK_POLICY_VERSION,comparison]));
    const metadata={ source_hash:hash,resource_signature:signature,source_url:fetched.finalUrl };
    if (canReuseSourceAnalysis(previous,hash,signature)) {
      // No LLM call, no new finding, no public verification-date change.
      result={ ...metadata,status:previous.last_status,reason:'page_unchanged' };
    } else {
      // The default is the low-cost model. Production sets its own model with these secrets.
      const assessment=await compareResourceSource(apiKey,
        Deno.env.get('RESOURCE_SOURCE_MODEL') ?? Deno.env.get('RESOURCE_CURATION_MODEL') ??
        Deno.env.get('CLAUDE_MODEL') ?? 'claude-haiku-5-5',comparison,page);
      const plan=buildSourcePlan(comparison,assessment,page);
      result={ ...metadata,status:plan.status,kind:plan.kind,review_only:plan.reviewOnly,
        summary:plan.summary,before_fields:comparison,proposed_fields:plan.patch,evidence:plan.evidence };
      if (plan.status!=='unchanged') result.fingerprint=await findingFingerprint(fetched.finalUrl,plan,comparison,hash);
    }
  } catch (failure) {
    // Avoid exposing DNS/private-address details or treating a fetch failure as closure.
    // A page that could not be read is 'unreadable' and its retry is delayed. A failure of OUR AI
    // service is 'service_problem': it does not count against the listing and has no retry delay.
    result=failedSourceCheck(failure,retryDelayMs((previous?.failure_count ?? 0)+1));
  }
  const { data: status,error: saveError }=await admin.rpc('complete_resource_source_check',{
    p_resource_id:id,p_lease_token:lease,p_expected_updated_at:resource.updated_at,p_result:result,
  });
  if (saveError) return { code:500,body:{ error:'Could not save the check. No public content was changed.' } };
  return { code:200,body:{ status,resource_id:id,reason:result.reason,message:result.error ?? result.summary ?? 'Source check recorded.' } };
}

// Two callers: the database schedule (x-internal-secret) or an admin button with ONE existing ID.
// Neither caller can supply a URL or a public patch.
Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response(null, { headers });
  if (request.method !== 'POST') return json({ error: 'Method not allowed' },405);
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!url || !serviceKey || !apiKey) return json({ error: 'Source checks are not configured.' },503);
  const admin = createClient(url,serviceKey,{ auth: { persistSession:false,autoRefreshToken:false } });

  const internalSecret = Deno.env.get('INTERNAL_TRIGGER_SECRET');
  const headerSecret = request.headers.get('x-internal-secret');
  if (internalSecret && headerSecret && await timingSafeEqual(headerSecret,internalSecret)) {
    // Scheduled run: the database decides which published listings are due. The request body is ignored.
    // After an AI service problem (for example no credit), scheduled runs wait before they try again.
    const paused = await scheduledRunPause(admin);
    if (paused) return json({ checked:0,results:[],paused });
    const { data: due,error: dueError } = await admin.rpc('due_resource_source_checks',{ p_limit:SCHEDULED_BATCH });
    if (dueError) return json({ error:'Could not list due resources.' },500);
    const ids = (Array.isArray(due) ? due : []).filter((id): id is string => typeof id === 'string' && RESOURCE_ID.test(id));
    const runOne = async (id: string) => {
      try {
        const outcome = await checkResource(admin,apiKey,id,'scheduled');
        return { resource_id:id,status:outcome.body.status ?? 'error' };
      } catch {
        return { resource_id:id,status:'error' };
      }
    };
    // The first listing goes alone. If our AI service fails, the rest of this run is skipped.
    const results = ids.length ? [await runOne(ids[0])] : [];
    if (results.length && results[0].status !== 'service_problem') {
      results.push(...await Promise.all(ids.slice(1).map(runOne)));
    }
    return json({ checked:results.length,results });
  }

  const token = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i,'');
  const { data: user, error: userError } = await admin.auth.getUser(token);
  if (userError || !user?.user) return json({ error:'Sign in required.' },401);
  const { data: member,error: memberError } = await admin.from('admin_users').select('user_id')
    .eq('user_id',user.user.id).maybeSingle();
  if (memberError) return json({ error:'Admin access could not be checked.' },503);
  if (!member) return json({ error:'Admin access required.' },403);
  let id: string;
  try {
    const body = await request.json();
    if (Object.keys(body).some((key) => key !== 'resource_id')) throw new Error();
    id = body.resource_id;
    if (typeof id !== 'string' || !RESOURCE_ID.test(id)) throw new Error();
  } catch { return json({ error:'Supply one valid resource_id.' },400); }
  const outcome = await checkResource(admin,apiKey,id,'admin-requested');
  return json(outcome.body,outcome.code);
});
