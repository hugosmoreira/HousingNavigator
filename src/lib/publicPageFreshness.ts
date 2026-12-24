// Shared by the Netlify functions, the build and the admin screens.
// Never imported by public pages, so it stays out of the initial bundle.
import { PUBLICATION_TIMEOUT_MS, publicationDigest, type PublicationRequest } from './resourcePublication';

export const PUBLIC_PAGES_MANIFEST_PATH = '/.well-known/public-pages.json';
/** The automatic refresh waits until this long passes with no new change. */
export const QUIET_PERIOD_MS = 10 * 60_000;
/** The automatic refresh starts at most one build in this time. */
export const AUTO_GAP_MS = 60 * 60_000;
/** A requested build that is not live after this time has probably failed. */
export const BUILD_TIMEOUT_MS = PUBLICATION_TIMEOUT_MS;
/** The nightly refresh should have picked up changes older than this. */
export const WAITING_TOO_LONG_MS = 36 * 3_600_000;
/** The scheduled function rebuilds after 7 days; one more day is a warning. */
export const BUILD_TOO_OLD_MS = 8 * 86_400_000;

// The automatic waitlist checker writes a new "last checked" date about once a
// day. That date alone must not start a build every night (see migration 0033).
export const WAITLIST_DIGEST_IGNORED = ['last_checked'];
export const PROPERTY_DIGEST_IGNORED = ['waitlist_last_checked'];

/** Written by scripts/writePublicPagesManifest.ts from the exact build snapshot. */
export interface PublicPagesManifest {
  version: 1;
  generated_at: string;
  digests: { resources: string; waitlists: string; properties: string };
}
export interface PublicContentDigests {
  resources: string;
  waitlists: string;
  properties: string;
  /** One digest for all public content. Stored with each build request. */
  all: string;
}
export type RefreshSource = 'admin' | 'auto' | 'schedule';
/** Result of public.public_page_freshness() (migration 0033). */
export interface PublicPageFreshness {
  now: string;
  waiting_count: number;
  waiting_since: string | null;
  last_change_at: string | null;
  last_change_id: number;
  sources: string[];
  deployed_at: string | null;
  last_auto_request_at: string | null;
  schedule: {
    last_run_at: string | null;
    last_result: string | null;
    last_request_at: string | null;
    key_hash: string | null;
  };
  request: (PublicationRequest & { source: RefreshSource; confirmed_at: string | null }) | null;
}
export type PublicPagesState = 'up_to_date' | 'waiting' | 'requested' | 'attention';
export type PublicPagesReason =
  | 'current' | 'changes_waiting' | 'building'
  | 'start_failed' | 'build_missing' | 'built_but_differs'
  | 'waiting_too_long' | 'build_too_old' | 'no_evidence';
export interface PublicPagesStatus {
  state: PublicPagesState;
  reason: PublicPagesReason;
  waiting_since: string | null;
  waiting_count: number;
  sources: string[];
  requested_at: string | null;
  request_source: RefreshSource | null;
  /** True when changes were saved after the build that is running now. */
  more_changes: boolean;
  /** True when the pages already match and a requested rebuild is still running. */
  rebuild_running: boolean;
  /** Build time of the pages that are live now. */
  deployed_at: string | null;
  /** When the open admin site will ask for a refresh by itself, if it will. */
  auto_refresh_at: string | null;
  /** The same moment, as a delay from the server clock. Safe when the browser clock is wrong. */
  auto_refresh_in_ms: number | null;
  schedule_last_run_at: string | null;
  schedule_ready: boolean;
}

/** Order-independent digest of a list of public records. */
export async function listDigest<T extends { id: string }>(
  items: readonly T[], ignored: readonly string[] = [],
): Promise<string> {
  const skip = new Set(['route_id', ...ignored]);
  const entries = await Promise.all(items.map(async item => [
    item.id,
    await publicationDigest(Object.fromEntries(Object.entries(item).filter(([key]) => !skip.has(key)))),
  ] as const));
  return publicationDigest(Object.fromEntries(entries));
}
export async function publicContentDigests<W extends { id: string }, P extends { id: string }>(
  resourcesDigest: string, waitlists: readonly W[], properties: readonly P[],
): Promise<PublicContentDigests> {
  const digests = {
    resources: resourcesDigest,
    waitlists: await listDigest(waitlists, WAITLIST_DIGEST_IGNORED),
    properties: await listDigest(properties, PROPERTY_DIGEST_IGNORED),
  };
  return { ...digests, all: await publicationDigest(digests) };
}
export function validPublicPagesManifest(value: unknown): value is PublicPagesManifest {
  const manifest = value as PublicPagesManifest | null;
  const hex = (text: unknown) => typeof text === 'string' && /^[0-9a-f]{64}$/.test(text);
  return !!manifest && manifest.version === 1 && typeof manifest.generated_at === 'string' &&
    Number.isFinite(Date.parse(manifest.generated_at)) && !!manifest.digests &&
    hex(manifest.digests.resources) && hex(manifest.digests.waitlists) && hex(manifest.digests.properties);
}
/** True: deployed pages match. False: they differ. Null: the live site gave no evidence. */
export function pagesMatch(manifest: PublicPagesManifest | null, digests: PublicContentDigests): boolean | null {
  if (!manifest) return null;
  return manifest.digests.resources === digests.resources &&
    manifest.digests.waitlists === digests.waitlists &&
    manifest.digests.properties === digests.properties;
}

const time = (value: string | null | undefined) => {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * One state for the admin. "Up to date" needs proof: the deployed content
 * digests equal the saved public content. A build receipt or a timestamp alone
 * never means up to date.
 */
export function publicPagesStatus(input: {
  freshness: PublicPageFreshness;
  /** Result of pagesMatch(). */
  current: boolean | null;
  /** PublicContentDigests.all for the saved public content. */
  contentDigest: string;
  /** generated_at of the deployed manifest, when it could be read. */
  deployedAt: string | null;
  now?: number;
}): PublicPagesStatus {
  const { freshness, current, contentDigest } = input;
  const now = input.now ?? time(freshness.now) ?? Date.now();
  const request = freshness.request;
  const deployedMs = Math.max(time(input.deployedAt) ?? 0, time(freshness.deployed_at) ?? 0) || null;
  const requestedMs = time(request?.requested_at);
  const age = requestedMs === null ? Infinity : now - requestedMs;
  const sameContent = !!request && request.content_digest === contentDigest;
  // A build made after the request has reached the live site.
  const built = !!request && (!!request.confirmed_at ||
    (deployedMs !== null && requestedMs !== null && deployedMs > requestedMs));
  const running = !!request && request.outcome !== 'failed' && age < BUILD_TIMEOUT_MS && (!built || sameContent);
  const waitingSinceMs = time(freshness.waiting_since);

  let state: PublicPagesState;
  let reason: PublicPagesReason;
  if (current === true) {
    const old = deployedMs !== null && now - deployedMs > BUILD_TOO_OLD_MS;
    state = old ? 'attention' : 'up_to_date';
    reason = old ? 'build_too_old' : 'current';
  } else if (running) {
    state = 'requested'; reason = 'building';
  } else if (request && sameContent && request.outcome === 'failed') {
    state = 'attention'; reason = 'start_failed';
  } else if (request && sameContent && !built) {
    state = 'attention'; reason = 'build_missing';
  } else if (request && sameContent && current === false) {
    state = 'attention'; reason = 'built_but_differs';
  } else if (current === null && freshness.waiting_count === 0) {
    state = 'attention'; reason = 'no_evidence';
  } else if (waitingSinceMs !== null && now - waitingSinceMs > WAITING_TOO_LONG_MS) {
    state = 'attention'; reason = 'waiting_too_long';
  } else {
    state = 'waiting'; reason = 'changes_waiting';
  }

  let autoAt: number | null = null;
  if (state === 'waiting' && !sameContent) {
    autoAt = Math.max(
      now,
      (time(freshness.last_change_at) ?? now - QUIET_PERIOD_MS) + QUIET_PERIOD_MS,
      (time(freshness.last_auto_request_at) ?? now - AUTO_GAP_MS) + AUTO_GAP_MS,
    );
  }
  const upToDate = current === true;
  return {
    state, reason,
    waiting_since: upToDate ? null : freshness.waiting_since,
    waiting_count: upToDate ? 0 : freshness.waiting_count,
    sources: upToDate ? [] : freshness.sources,
    requested_at: request?.requested_at ?? null,
    request_source: request?.source ?? null,
    more_changes: state === 'requested' && !sameContent,
    rebuild_running: upToDate && !!request && request.outcome !== 'failed' && !built && age < BUILD_TIMEOUT_MS,
    deployed_at: deployedMs === null ? null : new Date(deployedMs).toISOString(),
    auto_refresh_at: autoAt === null ? null : new Date(autoAt).toISOString(),
    auto_refresh_in_ms: autoAt === null ? null : autoAt - now,
    schedule_last_run_at: freshness.schedule?.last_run_at ?? null,
    schedule_ready: !!freshness.schedule?.key_hash,
  };
}
