// Nightly check: rebuild the public pages only when it is needed.
//
// Netlify runs this function on the schedule below, on the published
// production deploy only. It uses the same content comparison, the same
// database gate and the same build-hook secret as the admin "Refresh public
// pages" button (see docs/RESOURCE_PUBLICATION.md). It takes no input. The
// database decides whether a build may start: at most one scheduled build per
// night, and only when the pages are out of date or older than 7 days.
import { pagesMatch } from '../../src/lib/publicPageFreshness';
import {
  json, productionOrigins, readPagesManifest, readPublicContent, schedulerKey, startBuild,
  supabaseApi, validBuildHook, type SoftResult,
} from '../lib/publicPages';

const TIMEOUT_MS = 6_000; // Scheduled functions must finish within 30 seconds.

export function createScheduleHandler(
  env: Record<string, string | undefined>, fetcher: typeof fetch = fetch,
) {
  return async (): Promise<Response> => {
    const skipped = (reason: string) => json({ ran: false, build: false, reason });
    const supabase = env.VITE_SUPABASE_URL?.replace(/\/$/, '');
    const apikey = env.VITE_SUPABASE_ANON_KEY;
    const hook = env.RESOURCE_PUBLISH_BUILD_HOOK;
    if (!supabase || !apikey) return skipped('not_configured');
    // The hook secret exists only in the production context.
    if (!validBuildHook(hook)) return skipped('no_build_hook');
    try {
      if (env.URL && !productionOrigins.includes(new URL(env.URL).origin)) return skipped('not_production');
    } catch { return skipped('not_production'); }
    // No admin session here: every read is the anonymous public view.
    const api = supabaseApi(supabase, apikey, 'Bearer ' + apikey, fetcher, TIMEOUT_MS);
    try {
      const [content, pagesManifest] = await Promise.all([
        readPublicContent(api), readPagesManifest(fetcher, TIMEOUT_MS),
      ]);
      // The build refuses an empty snapshot, so a build now would only fail.
      if (content.empty) return skipped('empty_public_data');
      const current = pagesMatch(pagesManifest, content.digests);
      const key = await schedulerKey(hook!);
      const claim = await api<SoftResult<{ claimed: boolean; request_id?: string; reason?: string }>>(
        '/rest/v1/rpc/run_public_page_schedule', {
          p_key: key, p_digest: content.digests.all,
          p_deployed_at: pagesManifest?.generated_at ?? null,
          p_content_differs: current === null ? null : !current,
        }, { soft: true });
      // 404: migration 0033 is not applied. 401/403: no admin has opened the
      // admin site since the hook was set, so the key is not registered yet.
      if (!claim.ok || !claim.data) {
        return skipped(claim.status === 404 ? 'database_not_ready'
          : claim.status === 401 || claim.status === 403 ? 'not_registered' : 'database_error');
      }
      if (!claim.data.claimed || !claim.data.request_id) {
        return json({ ran: true, build: false, reason: claim.data.reason ?? 'not_needed' });
      }
      const accepted = await startBuild(hook!, fetcher, claim.data.request_id, 'Nightly public page refresh', TIMEOUT_MS);
      await api('/rest/v1/rpc/finish_public_page_schedule', {
        p_key: key, p_request_id: claim.data.request_id, p_outcome: accepted ? 'accepted' : 'failed',
      }, { soft: true });
      return json({ ran: true, build: accepted, reason: accepted ? 'requested' : 'hook_failed' }, accepted ? 200 : 502);
    } catch {
      // Never include the hook, the key or transport details in a response or log.
      return json({ ran: false, build: false, reason: 'error' }, 503);
    }
  };
}

export default async () => {
  const response = await createScheduleHandler(process.env)();
  // Shown in the Netlify function log. Contains only the outcome words above.
  console.log('public-pages-schedule ' + await response.clone().text());
  return response;
};

// Every night at 10:23 UTC (about 2:23 or 3:23 in the morning, Pacific time).
export const config = { schedule: '23 10 * * *' };
