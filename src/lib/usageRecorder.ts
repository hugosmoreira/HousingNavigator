/**
 * The working part of the usage counts (see usage.ts and docs/USAGE_COUNTS.md).
 *
 * The browser asks the database to add 1 to a daily total. Nothing about the
 * visitor is sent: no account, no address of the page, no search text.
 *
 * Rules kept here:
 *   - a thing is counted once per page load;
 *   - nothing is counted for a browser that asks not to be tracked, or for an
 *     automated browser;
 *   - a failure is silent. Counting must never break a page.
 *
 * It uses fetch, not the database client, so that client is not loaded for it.
 */
import type { UsageDetail, UsageEvent } from './usage';

/** True when the browser asks not to be tracked (Do Not Track or Global Privacy Control), or is automated. */
export function usageIsOff(nav: Navigator | undefined = typeof navigator === 'undefined' ? undefined : navigator): boolean {
  if (!nav) return true;
  const flags = nav as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
  return flags.webdriver === true
    || flags.globalPrivacyControl === true
    || flags.doNotTrack === '1' || flags.doNotTrack === 'yes' || flags.msDoNotTrack === '1';
}

export interface UsageRecorderOptions {
  /** The database address and its public key. Without both, nothing is sent. */
  url?: string | null;
  key?: string | null;
  /** Asked before every count. True means: do not count. */
  isOff: () => boolean;
  send: (url: string, init: RequestInit) => Promise<unknown>;
}

/** Builds the function that sends one count. Each recorder remembers what it already sent. */
export function createUsageRecorder(options: UsageRecorderOptions) {
  const sent = new Set<string>();
  return function record(event: UsageEvent, detail: UsageDetail = {}): void {
    try {
      const { url, key } = options;
      if (!url || !key || options.isOff()) return;
      const id = [event, detail.kind, detail.subject, detail.state, detail.county].join('|');
      if (sent.has(id)) return;
      sent.add(id);
      void options.send(`${url.replace(/\/+$/, '')}/rest/v1/rpc/record_usage`, {
        method: 'POST',
        // The request may finish after the visitor has left for the provider's site.
        keepalive: true,
        headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          p_event: event,
          p_kind: detail.kind ?? null,
          p_subject: detail.subject ?? null,
          p_state: detail.state ?? null,
          p_county: detail.county ?? null,
        }),
      }).catch(() => undefined);
    } catch {
      // Counting is optional.
    }
  };
}

/** The recorder of the live site. */
export const recordUsage = createUsageRecorder({
  url: import.meta.env.VITE_SUPABASE_URL as string | undefined,
  key: import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined,
  isOff: () => import.meta.env.SSR || typeof window === 'undefined' || usageIsOff(),
  send: (url, init) => fetch(url, init),
});

const MAP_HOSTS = /(^|\.)(google\.[a-z.]+|maps\.apple\.com|openstreetmap\.org|bing\.com)$/i;

/**
 * What a click on a link inside a listing counts as: a phone call, a visit to
 * the provider's website, or nothing (a link inside this site, a map, an email).
 */
export function usageClickKind(href: string | null | undefined, siteHost: string): 'phone_click' | 'website_click' | null {
  if (!href) return null;
  if (/^tel:/i.test(href)) return 'phone_click';
  if (!/^https?:\/\//i.test(href)) return null;
  try {
    const host = new URL(href).hostname.toLowerCase();
    return host === siteHost.toLowerCase() || MAP_HOSTS.test(host) ? null : 'website_click';
  } catch {
    return null;
  }
}

interface ClickedElement {
  closest?: (selector: string) => ClickedElement | null;
  getAttribute?: (name: string) => string | null;
}
type ClickListener = (event: { target: unknown }) => void;
interface ClickRoot {
  addEventListener: (type: 'click', listener: ClickListener, capture: boolean) => void;
  removeEventListener: (type: 'click', listener: ClickListener, capture: boolean) => void;
}

/** One click listener for the whole page. Returns a function that removes it. */
export function watchUsageClicks(
  root: ClickRoot = document as unknown as ClickRoot,
  siteHost: string = window.location.hostname,
  record: (event: UsageEvent, detail: UsageDetail) => void = recordUsage,
): () => void {
  const onClick: ClickListener = (event) => {
    const target = event.target as ClickedElement | null;
    const link = target?.closest?.('a[href]');
    const holder = link?.closest?.('[data-usage-id]');
    if (!link || !holder) return;
    const kind = holder.getAttribute?.('data-usage-kind');
    const id = holder.getAttribute?.('data-usage-id');
    const click = usageClickKind(link.getAttribute?.('href'), siteHost);
    if (click && kind && id) record(click, { kind, subject: id });
  };
  root.addEventListener('click', onClick, true);
  return () => root.removeEventListener('click', onClick, true);
}
