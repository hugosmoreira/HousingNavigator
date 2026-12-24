import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SITE,
  MAX_BUILD_AGE_DAYS,
  WWW_SITE,
  findPublicDataSettings,
  formatReport,
  listingPathsFromSitemap,
  pickListing,
  runProductionCheck,
  scriptPathsFromHtml,
} from './checkProduction.mjs';

const NOW = new Date('2026-12-24T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const DATA_URL = `https://${'abcdefghij'.repeat(2)}.supabase.co`;
// Made-up values, assembled here so no key-shaped text sits in the repository.
const PUBLIC_KEY = ['sb', 'publishable', 'x'.repeat(30)].join('_');
const PRIVATE_KEY = ['sb', 'secret', 'x'.repeat(30)].join('_');
const fakeJwt = (role) =>
  [{ alg: 'HS256', typ: 'JWT' }, { iss: 'supabase', role, iat: 1700000000 }, { signature: 'not-a-real-signature' }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.');

const SECURITY_HEADERS = {
  'content-type': 'text/html; charset=UTF-8',
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
};
const builtPage = '<html><head><title>Housing Navigator</title></head><body><div id="root" data-ssr="true"><h1>Listing</h1></div><script type="module" crossorigin src="/assets/index-abc123.js"></script></body></html>';
const shellPage = '<html><head><title>Housing Navigator</title></head><body><div id="root"></div><script type="module" crossorigin src="/assets/index-abc123.js"></script></body></html>';
const html = (body, status = 200, headers = SECURITY_HEADERS) => new Response(body, { status, headers });
const text = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/plain' } });
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const LISTINGS = {
  resources: ['/resources/rent-help--1/', '/resources/food-box--2/', '/resources/legal-aid--3/'],
  waitlists: ['/waitlist/home-forward--1/'],
  properties: ['/affordable-housing/cedar-court--1/'],
};

/** A fake live site and data service. Each test changes only what it needs. */
function fakeSite({
  counts = { resources: 191, waitlists: 67, properties: 13 },
  builtAt = new Date(NOW.getTime() - 2 * DAY_MS).toISOString(),
  entryScript = `const u="${DATA_URL}",k="${PUBLIC_KEY}";import("./assets/Other-zz9.js")`,
  routes = {},
  dataStatus = 200,
} = {}) {
  const requests = [];
  const sitemap = `<urlset>${['/', '/resources/', ...Object.values(LISTINGS).flat()]
    .map((path) => `<url><loc>${DEFAULT_SITE}${path}</loc></url>`)
    .join('')}</urlset>`;
  const site = {
    '/': () => html(builtPage),
    '/resources/': () => html(builtPage),
    '/login': () => html(shellPage),
    '/sitemap.xml': () => text(sitemap),
    '/e060bb774e804994906a00517eb1de56.txt': () => text('e060bb774e804994906a00517eb1de56\n'),
    '/.well-known/housing-navigator-deploy.txt': () => text('014fe1de99c049d35b9cc431234180ef8d96d556\n'),
    '/assets/index-abc123.js': () => text(entryScript),
    '/build-info.json': () =>
      json({
        builtAt,
        commit: '014fe1de99c049d35b9cc431234180ef8d96d556',
        counts: { resources: 191, waitlists: 67, properties: 13 },
      }),
    ...Object.fromEntries(Object.values(LISTINGS).flat().map((path) => [path, () => html(builtPage)])),
    ...routes,
  };
  const views = {
    resources_public: counts.resources,
    waitlists_public: counts.waitlists,
    affordable_properties_public: counts.properties,
  };

  const fetchImpl = async (address, init) => {
    const url = new URL(address);
    requests.push({ url, headers: init?.headers ?? {} });
    if (url.origin === WWW_SITE) return html(builtPage);
    if (url.origin === DATA_URL) {
      if (dataStatus !== 200) return json({ message: 'refused' }, dataStatus);
      const view = url.pathname.replace('/rest/v1/', '');
      const limit = Number(url.searchParams.get('limit'));
      const offset = Number(url.searchParams.get('offset'));
      const size = Math.max(0, Math.min(limit, views[view] - offset));
      return json(Array.from({ length: size }, (_, index) => ({ id: offset + index })));
    }
    const route = site[url.pathname];
    return route ? route(url) : html('<html><head><title>Not found</title></head></html>', 404);
  };
  return { fetchImpl, requests };
}

const check = (site) => runProductionCheck({ fetchImpl: site.fetchImpl, now: NOW, retryDelayMs: 0 });

describe('production check', () => {
  it('passes a healthy site without warnings', async () => {
    const site = fakeSite();

    const report = await check(site);

    expect(report.failures).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.passed).toEqual([
      '/ is up and built',
      '/resources/ is up and built',
      '/login is up',
      'https://www.housingnavigator.us leads to the site',
      'IndexNow key and deploy marker are in place',
      `${pickListing(LISTINGS.resources, NOW)} is a built resource page (1 of 3 in the sitemap)`,
      '/waitlist/home-forward--1/ is a built waitlist page (1 of 1 in the sitemap)',
      '/affordable-housing/cedar-court--1/ is a built affordable property page (1 of 1 in the sitemap)',
      'Public data can be read: 191 resources, 67 waitlists, 13 affordable properties',
      'Last build was 2 day(s) ago (2026-12-22T12:00:00.000Z, commit 014fe1d)',
    ]);
  });

  it('reads the public data like a browser: public key, published rows only, in pages', async () => {
    const site = fakeSite({ counts: { resources: 1200, waitlists: 67, properties: 13 } });

    const report = await check(site);

    const dataRequests = site.requests.filter((request) => request.url.origin === DATA_URL);
    expect(dataRequests.filter((request) => request.url.pathname.endsWith('/resources_public'))).toHaveLength(3);
    for (const request of dataRequests) {
      expect(request.url.searchParams.get('published')).toBe('eq.true');
      expect(request.url.searchParams.get('order')).toBe('id');
      expect(request.headers).toEqual({ apikey: PUBLIC_KEY, Authorization: `Bearer ${PUBLIC_KEY}` });
    }
    expect(report.failures).toEqual([]);
    expect(report.passed).toContain(
      'Public data can be read: 1200 resources, 67 waitlists, 13 affordable properties',
    );
  });

  it('fails when a listing page from the sitemap is only the app shell', async () => {
    const path = pickListing(LISTINGS.resources, NOW);
    const report = await check(fakeSite({ routes: { [path]: () => html(shellPage) } }));

    expect(report.failures).toEqual([
      `The resource page ${path} is only the empty app shell, not a built page. It is in the sitemap, so the last site build is missing or incomplete.`,
    ]);
  });

  it('fails when a listing page from the sitemap is missing', async () => {
    const report = await check(
      fakeSite({ routes: { '/waitlist/home-forward--1/': () => html('Not found', 404) } }),
    );

    expect(report.failures).toEqual([
      'The waitlist page /waitlist/home-forward--1/ returned HTTP 404. It is in the sitemap, so visitors and search engines get an error.',
    ]);
  });

  it('fails when the sitemap is gone or lists no listing pages', async () => {
    const gone = await check(fakeSite({ routes: { '/sitemap.xml': () => text('', 404) } }));
    expect(gone.failures).toEqual([
      '/sitemap.xml returned HTTP 404, so no listing page could be chosen for testing.',
    ]);

    const empty = await check(
      fakeSite({ routes: { '/sitemap.xml': () => text(`<urlset><url><loc>${DEFAULT_SITE}/</loc></url></urlset>`) } }),
    );
    expect(empty.failures).toEqual([
      'The sitemap lists no resource pages. The last site build is missing or incomplete.',
      'The sitemap lists no waitlist pages. The last site build is missing or incomplete.',
      'The sitemap lists no affordable property pages. The last site build is missing or incomplete.',
    ]);
  });

  it('fails when a main page is only the app shell or loses a security header', async () => {
    const shell = await check(fakeSite({ routes: { '/resources/': () => html(shellPage) } }));
    expect(shell.failures).toEqual([
      '/resources/ is only the empty app shell. It should arrive with its content already in the page. The last site build may have failed.',
    ]);

    const { 'x-content-type-options': _removed, ...weaker } = SECURITY_HEADERS;
    const header = await check(fakeSite({ routes: { '/login': () => html(shellPage, 200, weaker) } }));
    expect(header.failures).toEqual(['/login is missing the security header x-content-type-options: nosniff']);

    // A problem on the home page is reported once. The data is still checked.
    const home = await check(fakeSite({ routes: { '/': () => html(builtPage, 200, weaker) } }));
    expect(home.failures).toEqual(['/ is missing the security header x-content-type-options: nosniff']);
    expect(home.passed).toContain(
      'Public data can be read: 191 resources, 67 waitlists, 13 affordable properties',
    );
  });

  it('fails when the public data cannot be read', async () => {
    const report = await check(fakeSite({ dataStatus: 401 }));

    expect(report.failures).toEqual([
      "The public resources data cannot be read the way a visitor's browser reads it: Could not read resources_public: the data service answered HTTP 401 on page 1. Visitors only see the listings from the last build.",
      "The public waitlists data cannot be read the way a visitor's browser reads it: Could not read waitlists_public: the data service answered HTTP 401 on page 1. Visitors only see the listings from the last build.",
      "The public affordable properties data cannot be read the way a visitor's browser reads it: Could not read affordable_properties_public: the data service answered HTTP 401 on page 1. Visitors only see the listings from the last build.",
    ]);
    expect(report.warnings).toEqual([]);
  });

  it('fails when a public list comes back empty', async () => {
    const report = await check(fakeSite({ counts: { resources: 191, waitlists: 0, properties: 13 } }));

    expect(report.failures).toEqual([
      "The public waitlists data cannot be read the way a visitor's browser reads it: The public list of waitlists is empty. Visitors only see the listings from the last build.",
    ]);
  });

  it('fails when the site ships no public data settings', async () => {
    const report = await check(fakeSite({ entryScript: 'console.log("no settings here")' }));

    expect(report.failures).toEqual([
      "The public data settings were not found in the site's JavaScript. The site may have been built without its data connection, so visitors only see the listings from the last build.",
    ]);
  });

  it('finds the settings in a file the first script loads on demand', async () => {
    const report = await check(
      fakeSite({
        entryScript: 'import("./assets/client-9f8e7d.js");import("./assets/maplibre-1a2b3c.js")',
        routes: { '/assets/client-9f8e7d.js': () => text(`const u="${DATA_URL}",k="${PUBLIC_KEY}"`) },
      }),
    );

    expect(report.failures).toEqual([]);
  });

  it('fails loudly when the site ships a private key', async () => {
    const report = await check(fakeSite({ entryScript: `const u="${DATA_URL}",k="${PRIVATE_KEY}"` }));

    expect(report.failures).toEqual([
      "The site's JavaScript contains a private data key. Anyone can copy it. Replace that key now and rebuild the site.",
    ]);
  });

  it(`fails when the last build is more than ${MAX_BUILD_AGE_DAYS} days old`, async () => {
    const old = await check(fakeSite({ builtAt: new Date(NOW.getTime() - 15 * DAY_MS).toISOString() }));
    expect(old.failures).toEqual([
      'The site was last built 15 days ago, on 2026-12-09. It should be rebuilt at least once a week. Builds may be failing, and listings added since then have no page of their own.',
    ]);

    const justInside = await check(
      fakeSite({ builtAt: new Date(NOW.getTime() - MAX_BUILD_AGE_DAYS * DAY_MS + 60_000).toISOString() }),
    );
    expect(justInside.failures).toEqual([]);

    const justOutside = await check(
      fakeSite({ builtAt: new Date(NOW.getTime() - MAX_BUILD_AGE_DAYS * DAY_MS - 60_000).toISOString() }),
    );
    expect(justOutside.failures).toHaveLength(1);
  });

  it('fails when build-info.json is missing or broken', async () => {
    const missing = await check(fakeSite({ routes: { '/build-info.json': () => html('Not found', 404) } }));
    expect(missing.failures).toEqual([
      'The site has no /build-info.json file, so the age of the last build is unknown. Either the site has not been rebuilt since this check was added, or the last build failed.',
    ]);

    const broken = await check(fakeSite({ routes: { '/build-info.json': () => html(shellPage) } }));
    expect(broken.failures).toEqual([
      'build-info.json is not in the expected format. The age of the last build is unknown.',
    ]);
  });

  it('asks for build-info.json past any cache', async () => {
    const site = fakeSite();
    await check(site);

    const request = site.requests.find((entry) => entry.url.pathname === '/build-info.json');
    expect(request.url.searchParams.get('t')).toBe(String(NOW.getTime()));
  });

  it('warns, without failing, when listings changed since the build', async () => {
    const report = await check(fakeSite({ counts: { resources: 194, waitlists: 67, properties: 12 } }));

    expect(report.failures).toEqual([]);
    expect(report.warnings).toEqual([
      'Listings changed since the last build on 2026-12-22 (resources: 191 when built, 194 now; affordable properties: 13 when built, 12 now). Added listings get their own page at the next build.',
    ]);
  });

  it('checks the www address only for the real site', async () => {
    const site = fakeSite();
    const report = await runProductionCheck({
      baseUrl: 'https://deploy-preview-1--example.netlify.app/',
      fetchImpl: site.fetchImpl,
      now: NOW,
    });

    expect(report.failures).toEqual([]);
    expect(site.requests.some((request) => request.url.origin === WWW_SITE)).toBe(false);
    expect(site.requests.every((request) => request.url.origin !== DEFAULT_SITE)).toBe(true);
  });

  it('reports a site that cannot be reached at all', async () => {
    const report = await runProductionCheck({
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
      now: NOW,
      retryDelayMs: 0,
    });

    expect(report.passed).toEqual([]);
    expect(report.failures).toContain('/ could not be reached (fetch failed).');
    expect(report.failures).toContain('The public data was not checked because the home page did not load.');
  });

  it('tries a lost connection again before it calls the site down', async () => {
    const site = fakeSite();
    const seen = new Set();
    const report = await runProductionCheck({
      // The first request for every address fails. The second one works.
      fetchImpl: async (url, init) => {
        const key = String(url);
        if (!seen.has(key)) {
          seen.add(key);
          throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
        }
        return site.fetchImpl(url, init);
      },
      now: NOW,
      retryDelayMs: 0,
    });

    expect(report.failures).toEqual([]);
  });

  it('names the network reason when every try fails', async () => {
    const report = await runProductionCheck({
      fetchImpl: async () => {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      },
      now: NOW,
      retryDelayMs: 0,
    });

    expect(report.failures).toContain('/ could not be reached (fetch failed, ECONNRESET).');
  });
});

describe('production check workflow', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const workflow = read('.github/workflows/production-uptime.yml');
  const sources = ['checkProduction.mjs', 'readAllRows.mjs', 'buildInfo.mjs'].map((file) =>
    read(`scripts/${file}`),
  );

  it('uses no stored credentials, private key or build hook', () => {
    expect(workflow).not.toMatch(/pull_request_target|secrets\.|SERVICE_ROLE|BUILD_HOOK/i);
    expect(workflow).toMatch(/^  contents: read$/m);
    expect(workflow).toContain('persist-credentials: false');
    for (const source of sources) {
      // The scripts read no key from the environment. They only detect a private key on the site.
      expect(source).not.toMatch(/SERVICE_ROLE_KEY|BUILD_HOOK|process\.env\.\w*(KEY|TOKEN|SECRET)/);
    }
  });

  it('runs the script straight from the checkout, without installing packages', () => {
    expect(workflow).toContain('run: node scripts/checkProduction.mjs');
    expect(workflow).not.toMatch(/npm (ci|install)/);
    expect(workflow).toContain('timeout-minutes: 5');
    for (const source of sources) {
      const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]);
      for (const name of imports) expect(name).toMatch(/^(node:[a-z/]+|\.\/[A-Za-z]+\.mjs)$/);
    }
  });

  it('alerts with one issue and does not fail the run, so an outage is one notice and not one every 15 minutes', () => {
    expect(workflow).not.toMatch(/run: exit 1/);
    expect(workflow).toContain('continue-on-error: true');
    expect(workflow).toContain("if: steps.uptime.outcome == 'failure'");
    expect(workflow).toContain('assignees: [context.repo.owner]');
    expect(workflow).toContain('if (!existing) {');
  });

  it('serves build-info.json without caching and keeps it out of search results', () => {
    expect(read('netlify.toml')).toMatch(
      /for = "\/build-info\.json"\s+\[headers\.values\]\s+Cache-Control = "no-store, max-age=0"\s+X-Robots-Tag = "noindex, nofollow"/,
    );
  });
});

describe('production check helpers', () => {
  it('keeps only one-level listing paths from the sitemap', () => {
    const xml = [
      'https://housingnavigator.us/',
      'https://housingnavigator.us/resources/',
      'https://housingnavigator.us/resources/rent-help--1/',
      'https://housingnavigator.us/resources/a/b/',
      'https://housingnavigator.us/waitlist/home-forward--1/',
      'https://housingnavigator.us/affordable-housing/cedar-court--1/',
      'https://housingnavigator.us/housing-help/multnomah-county/',
      'not a url',
    ]
      .map((loc) => `<url><loc>${loc}</loc></url>`)
      .join('');

    expect(listingPathsFromSitemap(xml)).toEqual({
      resources: ['/resources/rent-help--1/'],
      waitlists: ['/waitlist/home-forward--1/'],
      properties: ['/affordable-housing/cedar-court--1/'],
    });
  });

  it('moves to the next listing every 15 minutes', () => {
    const paths = ['/a/', '/b/', '/c/'];
    const picks = [0, 15, 30, 45].map((minutes) =>
      pickListing(paths, new Date(Date.UTC(2026, 11, 24, 0, minutes))),
    );

    expect(new Set(picks.slice(0, 3)).size).toBe(3);
    expect(picks[3]).toBe(picks[0]);
    expect(pickListing(paths, new Date(Date.UTC(2026, 11, 24, 0, 14)))).toBe(picks[0]);
  });

  it('lists only same-site script files', () => {
    const page = [
      '<link rel="modulepreload" crossorigin href="/assets/vendor-1.js">',
      '<link rel="stylesheet" href="/assets/index-1.css">',
      '<script type="module" crossorigin src="/assets/index-1.js"></script>',
      '<script src="https://elsewhere.example/tracker.js"></script>',
      '<script src="//elsewhere.example/tracker.js"></script>',
      '<script type="application/ld+json">{}</script>',
    ].join('');

    expect(scriptPathsFromHtml(page)).toEqual(['/assets/index-1.js', '/assets/vendor-1.js']);
  });

  it('accepts either kind of public key and needs the address too', () => {
    expect(findPublicDataSettings(`a="${DATA_URL}";b="${PUBLIC_KEY}"`)).toEqual({ url: DATA_URL, key: PUBLIC_KEY });
    expect(findPublicDataSettings(`a="${DATA_URL}";b="${fakeJwt('anon')}"`)).toEqual({
      url: DATA_URL,
      key: fakeJwt('anon'),
    });
    expect(findPublicDataSettings(`b="${PUBLIC_KEY}"`)).toBeNull();
    expect(findPublicDataSettings(`a="${DATA_URL}"`)).toBeNull();
  });

  it('refuses a private key of either kind', () => {
    expect(() => findPublicDataSettings(`a="${DATA_URL}";b="${PRIVATE_KEY}"`)).toThrow('private data key');
    expect(() => findPublicDataSettings(`a="${DATA_URL}";b="${fakeJwt('service_role')}"`)).toThrow(
      'private data key',
    );
  });

  it('writes a short report for the workflow summary and the incident issue', () => {
    expect(
      formatReport({ passed: ['/ is up and built'], warnings: ['Listings changed.'], failures: ['/login is down.'] }, DEFAULT_SITE),
    ).toBe(
      [
        '**The production check failed for https://housingnavigator.us.**',
        '',
        'Failed:',
        '- /login is down.',
        '',
        'Warnings:',
        '- Listings changed.',
        '',
        'Passed:',
        '- / is up and built',
        '',
      ].join('\n'),
    );
    expect(formatReport({ passed: [], warnings: [], failures: [] }, DEFAULT_SITE)).toBe(
      '**https://housingnavigator.us passed the production check.**\n',
    );
  });
});
