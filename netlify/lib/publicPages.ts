// Server-side helpers shared by the admin function and the scheduled function.
// This folder is outside netlify/functions, so it is bundled but never served.
import {
  affordablePropertyFromRow, programFromResourceRow, waitlistFromRow,
} from '../../src/services/data/mappers';
import type { AffordablePropertyRow, ResourceRow, WaitlistRow } from '../../src/services/data/dbTypes';
import {
  PUBLICATION_MANIFEST_PATH, publicationDigest, resourceDigests, type PublicationManifest,
} from '../../src/lib/resourcePublication';
import {
  PUBLIC_PAGES_MANIFEST_PATH, publicContentDigests, validPublicPagesManifest,
  type PublicContentDigests, type PublicPagesManifest,
} from '../../src/lib/publicPageFreshness';

export const productionOrigin = 'https://housingnavigator.us';
export const productionOrigins = [productionOrigin, 'https://www.housingnavigator.us'];

export const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
export class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
export function validBuildHook(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.origin === 'https://api.netlify.com' &&
      /^\/build_hooks\/[a-f0-9]{24}$/.test(url.pathname) &&
      !url.search && !url.hash && !url.username && !url.password;
  } catch { return false; }
}

export interface ApiOptions {
  /** Read with the anonymous key, exactly as a visitor would. */
  publicRead?: boolean;
  /** Return the HTTP status instead of throwing when the call is refused or missing. */
  soft?: boolean;
}
export type Api = <T = any>(path: string, body?: unknown, options?: ApiOptions) => Promise<T>;
export type SoftResult<T = any> = { ok: boolean; status: number; data: T | null };

/** Calls Supabase as the signed-in caller, or as an anonymous visitor. */
export function supabaseApi(
  supabase: string, apikey: string, authorization: string, fetcher: typeof fetch, timeoutMs = 10_000,
): Api {
  return async (path: string, body?: unknown, options: ApiOptions = {}) => {
    const response = await fetcher(supabase + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { apikey, Authorization: options.publicRead ? 'Bearer ' + apikey : authorization,
        'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
    });
    if (options.soft) {
      const data = response.ok && response.status !== 204 ? await response.json() : null;
      return { ok: response.ok, status: response.status, data } as any;
    }
    if (!response.ok) throw new RequestError('Could not access publication data. Check your admin session and database setup.', response.status === 401 ? 401 : 503);
    return response.status === 204 ? null : response.json();
  };
}

/** Every published row of one anonymous public view. Never drafts or internal notes. */
export async function readPublicRows<T>(api: Api, view: string): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 500) {
    const page = await api('/rest/v1/' + view + '?select=*&published=eq.true&order=id&limit=500&offset=' + offset, undefined, { publicRead: true });
    if (!Array.isArray(page)) throw new Error('Invalid ' + view + ' response');
    rows.push(...page);
    if (page.length < 500) break;
    if (offset >= 49_500) throw new Error('Public snapshot limit reached');
  }
  return rows;
}
export async function readResourceDigests(api: Api) {
  const rows = await readPublicRows<ResourceRow>(api, 'resources_public');
  const current = await resourceDigests(rows.map(programFromResourceRow));
  return { current, digest: await publicationDigest(current), count: rows.length };
}
/** Digests of all saved public content, built with the same mappers as the build snapshot. */
export async function readPublicContent(api: Api): Promise<{
  resources: Record<string, string>; digests: PublicContentDigests; empty: boolean;
}> {
  const [resources, waitlists, properties] = await Promise.all([
    readResourceDigests(api),
    readPublicRows<WaitlistRow>(api, 'waitlists_public'),
    readPublicRows<AffordablePropertyRow>(api, 'affordable_properties_public'),
  ]);
  return {
    resources: resources.current,
    digests: await publicContentDigests(
      resources.digest, waitlists.map(waitlistFromRow), properties.map(affordablePropertyFromRow)),
    empty: !resources.count || !waitlists.length || !properties.length,
  };
}

async function readDeployedJson(fetcher: typeof fetch, path: string, timeoutMs: number): Promise<unknown> {
  try {
    const response = await fetcher(productionOrigin + path + '?check=' + Date.now(), {
      signal: AbortSignal.timeout(timeoutMs), cache: 'no-store',
    });
    return response.ok ? await response.json() : null;
  } catch { return null; /* Fail closed: missing evidence must never mean Live. */ }
}
export async function readResourceManifest(fetcher: typeof fetch, timeoutMs = 10_000): Promise<PublicationManifest | null> {
  const value = await readDeployedJson(fetcher, PUBLICATION_MANIFEST_PATH, timeoutMs) as PublicationManifest | null;
  return value && value.version === 1 && typeof value.digest === 'string' && value.resources &&
    typeof value.resources === 'object' ? value : null;
}
export async function readPagesManifest(fetcher: typeof fetch, timeoutMs = 10_000): Promise<PublicPagesManifest | null> {
  const value = await readDeployedJson(fetcher, PUBLIC_PAGES_MANIFEST_PATH, timeoutMs);
  return validPublicPagesManifest(value) ? value : null;
}

/** The only place that calls the build hook. Callers must hold a database claim first. */
export async function startBuild(
  hook: string, fetcher: typeof fetch, requestId: string, title: string, timeoutMs = 10_000,
): Promise<boolean> {
  try {
    const url = new URL(hook);
    url.searchParams.set('trigger_branch', 'main');
    url.searchParams.set('trigger_title', title);
    const response = await fetcher(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publication_request_id: requestId }),
      signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
    });
    return response.ok;
  } catch { return false; /* Do not expose secret hook URLs or transport error details. */ }
}

export async function sha256Hex(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}
/**
 * The scheduled function has no admin session. It shows the database this key
 * instead. The key is a one-way hash of the build hook, so it cannot start a
 * build, and the database stores only a hash of the key.
 */
export const schedulerKey = (hook: string) => sha256Hex('housing-navigator:public-pages-schedule:v1:' + hook);
