import {
  publicationStatus, type PublicationRequest,
} from '../../src/lib/resourcePublication';
import {
  pagesMatch, publicPagesStatus, type PublicPageFreshness,
} from '../../src/lib/publicPageFreshness';
import {
  json, productionOrigins, readPagesManifest, readPublicContent, readResourceDigests,
  readResourceManifest, RequestError, schedulerKey, sha256Hex, startBuild, supabaseApi,
  validBuildHook, type SoftResult,
} from '../lib/publicPages';

export { validBuildHook };

const ACTIONS = ['status', 'refresh', 'auto'] as const;
type Action = typeof ACTIONS[number];

export function createPublicationHandler(
  env: Record<string, string | undefined>, fetcher: typeof fetch = fetch,
) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    const authorization = request.headers.get('authorization');
    if (!authorization?.startsWith('Bearer ')) return json({ error: 'Sign in as an administrator.' }, 401);
    const supabase = env.VITE_SUPABASE_URL?.replace(/\/$/, '');
    const apikey = env.VITE_SUPABASE_ANON_KEY;
    if (!supabase || !apikey) return json({ error: 'Publication service is not configured.' }, 503);
    const hook = env.RESOURCE_PUBLISH_BUILD_HOOK;
    // The hook is configured only for production. CONTEXT is build-time only;
    // additionally refuse refresh requests served from preview/local origins.
    const configured = productionOrigins.includes(new URL(request.url).origin) && validBuildHook(hook);
    const api = supabaseApi(supabase, apikey, authorization, fetcher);
    try {
      const bodyText = await request.text();
      if (bodyText.length > 100) throw new RequestError('Invalid publication request.', 400);
      let body: { action?: string };
      try { body = JSON.parse(bodyText); } catch { throw new RequestError('Invalid publication request.', 400); }
      if (!body || typeof body !== 'object' || Object.keys(body).some(k => k !== 'action') ||
        !ACTIONS.includes(body.action as Action)) throw new RequestError('Invalid publication request.', 400);
      const action = body.action as Action;
      await api('/auth/v1/user');
      if (await api('/rest/v1/rpc/is_admin', {}) !== true) throw new RequestError('Admin access required.', 403);
      if (action !== 'status' && !configured) {
        throw new RequestError('Refresh is only configured on the production website. Your saved data is unchanged.', 503);
      }
      // Migration 0033. Read the change cursor BEFORE the content, so a change
      // saved while this request runs is never cleared by mistake.
      const freshnessResult = await api<SoftResult<PublicPageFreshness>>(
        '/rest/v1/rpc/public_page_freshness', {}, { soft: true });
      if (!freshnessResult.ok && freshnessResult.status !== 404) {
        throw new RequestError('Could not access publication data. Check your admin session and database setup.', freshnessResult.status === 401 ? 401 : 503);
      }
      const freshness = freshnessResult.data;

      if (!freshness) {
        // Before migration 0033: the 0028 flow, resource pages only. An
        // automatic request does nothing here.
        // Read only the anonymous public view, including every page, never drafts or internal notes.
        const { current, digest } = await readResourceDigests(api);
        const manifest = await readResourceManifest(fetcher);
        if (action === 'refresh') {
          const claim = await api('/rest/v1/rpc/claim_resource_publication_refresh', { p_digest: digest });
          if (claim.claimed) {
            const accepted = await startBuild(hook!, fetcher, claim.request_id, 'Admin resource publication');
            await api('/rest/v1/rpc/finish_resource_publication_refresh', {
              p_request_id: claim.request_id, p_outcome: accepted ? 'accepted' : 'failed',
            });
            if (!accepted) throw new RequestError('Your data is saved, but the website refresh failed. Retry in one minute.', 502);
          } else if (claim.reason === 'cooldown') {
            throw new RequestError('Your data is saved. Another refresh was just requested; retry in one minute to include these changes.', 429);
          }
        }
        const states = await api('/rest/v1/resource_publication_refresh?select=request_id,content_digest,requested_at,outcome&singleton=eq.true');
        const state = (states[0] ?? null) as PublicationRequest | null;
        return json({ ...publicationStatus(current, digest, manifest, state), configured, pages: null });
      }

      // Resources, waitlists and affordable properties, as a visitor sees them.
      const [content, manifest, pagesManifest] = await Promise.all([
        readPublicContent(api), readResourceManifest(fetcher), readPagesManifest(fetcher),
      ]);
      const current = pagesMatch(pagesManifest, content.digests);
      const deployedAt = pagesManifest?.generated_at ?? null;
      if (configured) {
        // Let the nightly function prove itself to the database. Self-healing
        // when the build hook is replaced: the next admin visit registers again.
        const keyHash = await sha256Hex(await schedulerKey(hook!));
        if (freshness.schedule?.key_hash !== keyHash) {
          await api('/rest/v1/rpc/register_public_page_scheduler', { p_key_hash: keyHash }, { soft: true });
        }
      }
      // Proof that the pages already match means an automatic build is not needed.
      if (action === 'refresh' || (action === 'auto' && current !== true)) {
        const claim = await api('/rest/v1/rpc/claim_public_page_refresh', {
          p_digest: content.digests.all, p_source: action === 'auto' ? 'auto' : 'admin',
          p_deployed_at: deployedAt, p_content_differs: current === null ? null : !current,
        });
        if (claim.claimed) {
          const accepted = await startBuild(hook!, fetcher, claim.request_id,
            action === 'auto' ? 'Automatic public page refresh' : 'Admin resource publication');
          await api('/rest/v1/rpc/finish_resource_publication_refresh', {
            p_request_id: claim.request_id, p_outcome: accepted ? 'accepted' : 'failed',
          });
          // An automatic request reports the failure through the status below.
          if (!accepted && action === 'refresh') throw new RequestError('Your data is saved, but the website refresh failed. Retry in one minute.', 502);
        } else if (action === 'refresh' && claim.reason === 'cooldown') {
          throw new RequestError('Your data is saved. Another refresh was just requested; retry in one minute to include these changes.', 429);
        }
      }
      const reported = await api<PublicPageFreshness>('/rest/v1/rpc/report_public_pages_deployed', {
        p_deployed_at: deployedAt, p_current: current === true, p_through_change_id: freshness.last_change_id,
      });
      // Requests now store one digest for all public content. The per-resource
      // labels still compare against the resource digest.
      const state: PublicationRequest | null = reported.request && reported.request.content_digest === content.digests.all
        ? { ...reported.request, content_digest: content.digests.resources } : reported.request;
      return json({
        ...publicationStatus(content.resources, content.digests.resources, manifest, state),
        configured,
        pages: publicPagesStatus({ freshness: reported, current, contentDigest: content.digests.all, deployedAt }),
      });
    } catch (error) {
      return json({
        error: error instanceof RequestError ? error.message : 'Publication could not be checked. Your saved data is unchanged; retry from Resources.',
      }, error instanceof RequestError ? error.status : 503);
    }
  };
}
export default (request: Request) => createPublicationHandler(process.env)(request);
