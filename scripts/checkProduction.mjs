// Production check for housingnavigator.us. Read-only: it only requests public
// pages and the public listing data, exactly as a visitor's browser does.
//
// It fails when:
//   - a main page is down, is not the app, or has lost a security header;
//   - a listing page from the sitemap is missing or is only the empty app shell;
//   - the public listing data cannot be read;
//   - the last site build is more than MAX_BUILD_AGE_DAYS old.
// It warns, without failing, when listings changed since the last build.
//
// The public data address and public key are read from the site's own
// JavaScript, where every visitor's browser already gets them. Nothing secret
// is stored in the repository or in the workflow. See docs/PRODUCTION_CHECK.md.
//
// Run with: `node scripts/checkProduction.mjs` (no `npm ci` needed).

import { appendFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILD_INFO_PATH, parseBuildInfo } from './buildInfo.mjs';
import { readAllRows } from './readAllRows.mjs';

export const DEFAULT_SITE = 'https://housingnavigator.us';
export const WWW_SITE = 'https://www.housingnavigator.us';
/** The site is rebuilt at least once a week. One extra day allows for a late run. */
export const MAX_BUILD_AGE_DAYS = 8;
/** Present in every page that was built with its content. Absent from the empty app shell. */
export const PRERENDER_MARKER = 'data-ssr="true"';

const USER_AGENT = 'HousingNavigator-Uptime/2.0';
const REQUEST_TIMEOUT_MS = 15_000;
// One lost connection is not an outage: a request is tried this many times.
const REQUEST_ATTEMPTS = 3;
const RETRY_DELAY_MS = 2_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ROTATION_MS = 15 * 60 * 1000;
const INDEXNOW_KEY = 'e060bb774e804994906a00517eb1de56';
const MAX_EXTRA_SCRIPTS = 40;

const REQUIRED_HEADERS = {
  'content-security-policy': ["default-src 'self'", "frame-ancestors 'none'"],
  'strict-transport-security': ['max-age=31536000'],
  'x-content-type-options': ['nosniff'],
};

const PAGES = [
  { path: '/', prerendered: true },
  { path: '/resources/', prerendered: true },
  // Account pages are served as the app shell on purpose.
  { path: '/login', prerendered: false },
];

const LISTING_KINDS = [
  { key: 'resources', one: 'resource', many: 'resources', prefix: '/resources/', view: 'resources_public' },
  { key: 'waitlists', one: 'waitlist', many: 'waitlists', prefix: '/waitlist/', view: 'waitlists_public' },
  {
    key: 'properties',
    one: 'affordable property',
    many: 'affordable properties',
    prefix: '/affordable-housing/',
    view: 'affordable_properties_public',
  },
];

const PRIVATE_KEY_FOUND =
  "The site's JavaScript contains a private data key. Anyone can copy it. Replace that key now and rebuild the site.";

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** The short network reason behind a failed request, for example ECONNRESET. Never an address or a key. */
function causeOf(error) {
  const cause = error instanceof Error ? error.cause : undefined;
  const code = cause && typeof cause === 'object' ? (cause.code ?? cause.name) : undefined;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(code) ? `, ${code}` : '';
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Wraps fetch so that a request that fails on the network is tried again,
 * because one lost connection is not an outage. Every try gets its own time
 * limit. An answer from the server, including an error page, is returned at
 * once and is never retried. All requests of this check are reads.
 */
function withRetries(fetchImpl, retryDelayMs) {
  return async (url, init = {}) => {
    let lastError;
    for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt += 1) {
      try {
        return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      } catch (error) {
        lastError = error;
        if (attempt < REQUEST_ATTEMPTS) await pause(retryDelayMs * attempt);
      }
    }
    throw lastError;
  };
}

async function get(context, path, accept) {
  const url = /^https?:\/\//.test(path) ? path : `${context.baseUrl}${path}`;
  try {
    return await context.fetchImpl(url, {
      headers: { Accept: accept, 'User-Agent': USER_AGENT },
      redirect: 'follow',
    });
  } catch (error) {
    throw new Error(`${path} could not be reached (${messageOf(error)}${causeOf(error)}).`);
  }
}

/** Runs one group of checks. A thrown error becomes one failure in its report. */
async function section(run) {
  const report = { passed: [], warnings: [], failures: [] };
  try {
    await run(report);
  } catch (error) {
    report.failures.push(messageOf(error));
  }
  return report;
}

// --- Pages -----------------------------------------------------------------

/** Requests a page. Fails only when the page does not open at all. */
async function loadPage(context, path) {
  const response = await get(context, path, 'text/html');
  if (!response.ok) {
    throw new Error(`${path} returned HTTP ${response.status}. Visitors cannot open this page.`);
  }
  return { response, body: await response.text() };
}

/** Checks that a page that opened is the app, with its security headers and, where expected, its content. */
function inspectPage({ path, prerendered }, { response, body }) {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('text/html')) {
    throw new Error(`${path} was served as "${contentType}", not as a web page.`);
  }
  if (!body.includes('id="root"') || !body.includes('<title>')) {
    throw new Error(`${path} is not a Housing Navigator page: the app shell is missing.`);
  }
  for (const [header, requiredValues] of Object.entries(REQUIRED_HEADERS)) {
    const value = (response.headers.get(header) ?? '').toLowerCase();
    for (const requiredValue of requiredValues) {
      if (!value.includes(requiredValue.toLowerCase())) {
        throw new Error(`${path} is missing the security header ${header}: ${requiredValue}`);
      }
    }
  }
  if (prerendered && !body.includes(PRERENDER_MARKER)) {
    throw new Error(
      `${path} is only the empty app shell. It should arrive with its content already in the page. The last site build may have failed.`,
    );
  }
}

async function checkTextFile(context, path, expected, problem) {
  const response = await get(context, path, 'text/plain');
  const body = (await response.text()).trim();
  if (!response.ok || !expected.test(body)) throw new Error(problem);
}

// --- Listing pages -----------------------------------------------------------

/**
 * Listing pages named in a sitemap, by kind. Only paths are kept, so the check
 * always asks the site it was pointed at.
 *
 * @param {string} xml
 * @returns {{ resources: string[], waitlists: string[], properties: string[] }}
 */
export function listingPathsFromSitemap(xml) {
  const paths = { resources: [], waitlists: [], properties: [] };
  for (const match of xml.matchAll(/<loc>([\s\S]*?)<\/loc>/gi)) {
    let pathname;
    try {
      pathname = new URL(match[1].trim()).pathname;
    } catch {
      continue;
    }
    for (const kind of LISTING_KINDS) {
      if (!pathname.startsWith(kind.prefix)) continue;
      const rest = pathname.slice(kind.prefix.length).replace(/\/$/, '');
      if (rest && !rest.includes('/')) paths[kind.key].push(pathname);
    }
  }
  return paths;
}

/**
 * Picks one listing. The choice moves to the next listing every 15 minutes,
 * so over a few days every listing page is tested.
 *
 * @param {string[]} paths
 * @param {Date} now
 */
export function pickListing(paths, now) {
  return paths[Math.floor(now.getTime() / ROTATION_MS) % paths.length];
}

async function checkListingPages(context, report) {
  const response = await get(context, '/sitemap.xml', 'application/xml');
  if (!response.ok) {
    throw new Error(`/sitemap.xml returned HTTP ${response.status}, so no listing page could be chosen for testing.`);
  }
  const paths = listingPathsFromSitemap(await response.text());
  // One page of each kind, requested together and reported in a fixed order.
  const results = await Promise.all(
    LISTING_KINDS.map((kind) =>
      section(async (result) => {
        if (paths[kind.key].length === 0) {
          throw new Error(
            `The sitemap lists no ${kind.one} pages. The last site build is missing or incomplete.`,
          );
        }
        const path = pickListing(paths[kind.key], context.now);
        const page = await get(context, path, 'text/html');
        if (!page.ok) {
          throw new Error(
            `The ${kind.one} page ${path} returned HTTP ${page.status}. It is in the sitemap, so visitors and search engines get an error.`,
          );
        }
        if (!(await page.text()).includes(PRERENDER_MARKER)) {
          throw new Error(
            `The ${kind.one} page ${path} is only the empty app shell, not a built page. It is in the sitemap, so the last site build is missing or incomplete.`,
          );
        }
        result.passed.push(`${path} is a built ${kind.one} page (1 of ${paths[kind.key].length} in the sitemap)`);
      }),
    ),
  );
  for (const result of results) {
    report.passed.push(...result.passed);
    report.failures.push(...result.failures);
  }
}

// --- Public data -------------------------------------------------------------

/** Same-site script files that a page loads at once. */
export function scriptPathsFromHtml(html) {
  const paths = [
    ...[...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)].map((match) => match[1]),
    ...[...html.matchAll(/<link\b[^>]*>/gi)]
      .filter((match) => /\brel="modulepreload"/i.test(match[0]))
      .map((match) => /\bhref="([^"]+)"/i.exec(match[0])?.[1] ?? ''),
  ];
  return [...new Set(paths.filter((path) => /^\/[^/].*\.js$/.test(path)))];
}

function keyRole(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).role ?? null;
  } catch {
    return null;
  }
}

/**
 * Finds the public data address and public key that the site ships to every
 * browser. Throws if the file contains a private key instead: that must never
 * reach a browser.
 *
 * @param {string} javascript
 * @returns {{ url: string, key: string } | null}
 */
export function findPublicDataSettings(javascript) {
  if (/sb_secret_[A-Za-z0-9_-]{20,}/.test(javascript)) throw new Error(PRIVATE_KEY_FOUND);
  let key = /sb_publishable_[A-Za-z0-9_-]{20,}/.exec(javascript)?.[0] ?? null;
  for (const match of javascript.matchAll(/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}/g)) {
    const role = keyRole(match[0]);
    if (role === 'service_role') throw new Error(PRIVATE_KEY_FOUND);
    if (!key && role === 'anon') key = match[0];
  }
  const url = /https:\/\/[a-z0-9]{20}\.supabase\.co/.exec(javascript)?.[0] ?? null;
  return url && key ? { url, key } : null;
}

async function readScripts(context, paths) {
  return Promise.all(
    paths.map(async (path) => {
      const response = await get(context, path, 'text/javascript');
      return response.ok ? response.text() : '';
    }),
  );
}

async function findSettingsOnSite(context, homeHtml) {
  const first = scriptPathsFromHtml(homeHtml);
  const scripts = await readScripts(context, first);
  for (const script of scripts) {
    const settings = findPublicDataSettings(script);
    if (settings) return settings;
  }
  // The settings normally sit in the first script. If a later change moves
  // them, look in the smaller files that script loads on demand.
  const seen = new Set(first);
  const more = [
    ...new Set(
      scripts.flatMap((script) =>
        [...script.matchAll(/assets\/[\w.-]+\.js/g)].map((match) => `/${match[0]}`),
      ),
    ),
  ]
    .filter((path) => !seen.has(path) && !/maplibre|listings-data/.test(path))
    .slice(0, MAX_EXTRA_SCRIPTS);
  for (const script of await readScripts(context, more)) {
    const settings = findPublicDataSettings(script);
    if (settings) return settings;
  }
  throw new Error(
    "The public data settings were not found in the site's JavaScript. The site may have been built without its data connection, so visitors only see the listings from the last build.",
  );
}

/** Reads every public list the way a browser does. Returns the row counts it could read. */
async function checkPublicData(context, report, homePage) {
  const loadedHome = await homePage.catch(() => null);
  if (loadedHome === null) {
    throw new Error('The public data was not checked because the home page did not load.');
  }
  const settings = await findSettingsOnSite(context, loadedHome.body);
  // The three lists are requested together and reported in a fixed order.
  const results = await Promise.all(
    LISTING_KINDS.map(async (kind) => {
      try {
        const rows = await readAllRows({
          baseUrl: settings.url,
          key: settings.key,
          table: kind.view,
          query: 'select=*&published=eq.true',
          timeoutMs: REQUEST_TIMEOUT_MS,
          fetchImpl: context.fetchImpl,
        });
        if (rows.length === 0) throw new Error(`The public list of ${kind.many} is empty.`);
        return { kind, count: rows.length };
      } catch (error) {
        return { kind, problem: messageOf(error) };
      }
    }),
  );
  const counts = {};
  for (const { kind, count, problem } of results) {
    if (problem === undefined) {
      counts[kind.key] = count;
    } else {
      report.failures.push(
        `The public ${kind.many} data cannot be read the way a visitor's browser reads it: ${problem} Visitors only see the listings from the last build.`,
      );
    }
  }
  if (Object.keys(counts).length === LISTING_KINDS.length) {
    report.passed.push(
      `Public data can be read: ${LISTING_KINDS.map((kind) => `${counts[kind.key]} ${kind.many}`).join(', ')}`,
    );
  }
  return counts;
}

// --- Last build --------------------------------------------------------------

async function checkLastBuild(context, report, liveCounts) {
  // The time in the address stops any cache from answering with an old copy.
  const response = await get(context, `${BUILD_INFO_PATH}?t=${context.now.getTime()}`, 'application/json');
  if (response.status === 404) {
    throw new Error(
      `The site has no ${BUILD_INFO_PATH} file, so the age of the last build is unknown. Either the site has not been rebuilt since this check was added, or the last build failed.`,
    );
  }
  if (!response.ok) {
    throw new Error(`${BUILD_INFO_PATH} returned HTTP ${response.status}, so the age of the last build is unknown.`);
  }
  let info;
  try {
    info = parseBuildInfo(await response.json().catch(() => null));
  } catch (error) {
    throw new Error(`${messageOf(error)} The age of the last build is unknown.`);
  }

  const builtOn = info.builtAt.slice(0, 10);
  const ageDays = (context.now.getTime() - Date.parse(info.builtAt)) / DAY_MS;
  if (ageDays > MAX_BUILD_AGE_DAYS) {
    report.failures.push(
      `The site was last built ${Math.floor(ageDays)} days ago, on ${builtOn}. It should be rebuilt at least once a week. Builds may be failing, and listings added since then have no page of their own.`,
    );
  } else {
    const age = ageDays < 1 ? 'less than a day' : `${Math.floor(ageDays)} day(s)`;
    report.passed.push(
      `Last build was ${age} ago (${info.builtAt}${info.commit ? `, commit ${info.commit.slice(0, 7)}` : ''})`,
    );
  }

  const live = await liveCounts;
  const changed = LISTING_KINDS.filter(
    (kind) => live[kind.key] !== undefined && live[kind.key] !== info.counts[kind.key],
  ).map((kind) => `${kind.many}: ${info.counts[kind.key]} when built, ${live[kind.key]} now`);
  if (changed.length > 0) {
    report.warnings.push(
      `Listings changed since the last build on ${builtOn} (${changed.join('; ')}). Added listings get their own page at the next build.`,
    );
  }
}

// --- The whole check ---------------------------------------------------------

/**
 * @param {{ baseUrl?: string, fetchImpl?: typeof fetch, now?: Date, retryDelayMs?: number }} [options]
 * @returns {Promise<{ passed: string[], warnings: string[], failures: string[] }>}
 */
export async function runProductionCheck({
  baseUrl = DEFAULT_SITE,
  fetchImpl = fetch,
  now = new Date(),
  retryDelayMs = RETRY_DELAY_MS,
} = {}) {
  const context = {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    fetchImpl: withRetries(fetchImpl, retryDelayMs),
    now,
  };
  const [home, ...otherPages] = PAGES;
  // The home page is requested once. Its HTML also tells the data check which
  // script files to read.
  const homePage = loadPage(context, home.path);
  let resolveCounts;
  const liveCounts = new Promise((done) => {
    resolveCounts = done;
  });

  const reports = await Promise.all([
    section(async (report) => {
      inspectPage(home, await homePage);
      report.passed.push(`${home.path} is up and built`);
    }),
    ...otherPages.map((page) =>
      section(async (report) => {
        inspectPage(page, await loadPage(context, page.path));
        report.passed.push(`${page.path} is up${page.prerendered ? ' and built' : ''}`);
      }),
    ),
    section(async (report) => {
      if (context.baseUrl !== DEFAULT_SITE) return;
      const response = await get(context, `${WWW_SITE}/`, 'text/html');
      if (!response.ok || !(await response.text()).includes('id="root"')) {
        throw new Error(`${WWW_SITE} does not lead to the site.`);
      }
      report.passed.push(`${WWW_SITE} leads to the site`);
    }),
    section(async (report) => {
      await checkTextFile(
        context,
        `/${INDEXNOW_KEY}.txt`,
        new RegExp(`^${INDEXNOW_KEY}$`),
        'The IndexNow key file is missing or changed, so search engines will not accept update notices.',
      );
      await checkTextFile(
        context,
        '/.well-known/housing-navigator-deploy.txt',
        /^[0-9a-f]{40}$/i,
        'The deploy marker is missing or does not name a commit. The live site may not be a production build.',
      );
      report.passed.push('IndexNow key and deploy marker are in place');
    }),
    section((report) => checkListingPages(context, report)),
    section(async (report) => {
      let counts = {};
      try {
        counts = await checkPublicData(context, report, homePage);
      } finally {
        resolveCounts(counts);
      }
    }),
    section((report) => checkLastBuild(context, report, liveCounts)),
  ]);

  return {
    passed: reports.flatMap((report) => report.passed),
    warnings: reports.flatMap((report) => report.warnings),
    failures: reports.flatMap((report) => report.failures),
  };
}

/** The report as Markdown, for the workflow summary and the incident issue. */
export function formatReport(report, baseUrl) {
  const lines = [
    report.failures.length > 0
      ? `**The production check failed for ${baseUrl}.**`
      : `**${baseUrl} passed the production check.**`,
    '',
  ];
  if (report.failures.length > 0) {
    lines.push('Failed:', ...report.failures.map((line) => `- ${line}`), '');
  }
  if (report.warnings.length > 0) {
    lines.push('Warnings:', ...report.warnings.map((line) => `- ${line}`), '');
  }
  if (report.passed.length > 0) {
    lines.push('Passed:', ...report.passed.map((line) => `- ${line}`), '');
  }
  return lines.join('\n');
}

async function main() {
  const baseUrl = (process.env.UPTIME_URL ?? DEFAULT_SITE).replace(/\/+$/, '');
  const report = await runProductionCheck({ baseUrl });
  const inGitHub = process.env.GITHUB_ACTIONS === 'true';

  for (const line of report.passed) console.log(`OK ${line}`);
  for (const line of report.warnings) {
    console.warn(inGitHub ? `::warning title=Production check::${line}` : `WARNING ${line}`);
  }

  const markdown = formatReport(report, baseUrl);
  if (process.env.PRODUCTION_CHECK_REPORT) {
    writeFileSync(process.env.PRODUCTION_CHECK_REPORT, markdown, 'utf8');
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, 'utf8');
  }

  if (report.failures.length > 0) {
    console.error(`Production check failed:\n- ${report.failures.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log(`Housing Navigator is healthy at ${baseUrl}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Production check could not run: ${messageOf(error)}`);
    process.exitCode = 1;
  });
}
