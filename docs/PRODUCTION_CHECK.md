# Production check

A scheduled check that looks at the live site every 15 minutes (at minutes 7, 22, 37 and 52) and opens a
GitHub issue when something is wrong.

- Workflow: `.github/workflows/production-uptime.yml`
- Script: `scripts/checkProduction.mjs`
- Run it by hand: `node scripts/checkProduction.mjs`

It is read-only. It requests public pages and the public listing data, the
same way a visitor's browser does. It writes nothing and changes no setting.
It takes a few seconds.

## The one step for the owner

The workflow has been turned off in GitHub since July. Turn it on once:

1. Open the repository on GitHub.
2. Go to **Actions**, then **Production uptime**.
3. Click **Enable workflow**.

Turn it on after this change is live. Before the first build that includes
this change, the site has no `build-info.json` file and the check fails with
"The site has no /build-info.json file".

## What it tests

| Test | It fails when |
| --- | --- |
| Main pages | `/`, `/resources/` or `/login` is down, is not the app, or has lost a security header. |
| Built pages | `/` or `/resources/` arrives as the empty app shell instead of a page with its content. |
| Listing pages | One resource page, one waitlist page and one affordable property page from the sitemap is missing or is only the empty app shell. A different page of each kind is tested every 15 minutes. |
| Public data | The public lists of resources, waitlists and affordable properties cannot be read, or one of them is empty. |
| Last build | The last site build is more than 8 days old, or the site has no `build-info.json`. |
| Other files | The `www` address, the IndexNow key file or the deploy marker is wrong. |

It also **warns, without failing**, when the number of public listings is not
the number the site was built with. That is normal for a short time after a
listing is published or removed. The next build clears it.

## What each failure means

**"... returned HTTP ..." or "... could not be reached"**
The site or one page is down. Check the Netlify status and the latest deploy.

**"... is only the empty app shell"**
The page opens, but its content is not in the page that the server sends.
Search engines and visitors on slow connections get an empty page at first.
The last build failed or was incomplete. Open Netlify, read the latest deploy
log and start a new deploy.

**"The sitemap lists no ... pages"**
The build produced no listing pages of that kind. Treat it like the failure
above.

**"The public ... data cannot be read the way a visitor's browser reads it"**
The live listing data did not answer. Visitors still see the listings from
the last build, but nothing newer. Check that the Supabase project is running
and that the public key in the Netlify settings is still the current one.

**"The public data settings were not found in the site's JavaScript"**
The site was built without its data connection. Check that
`VITE_USE_SUPABASE`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are set
in Netlify, then start a new deploy.

**"The site's JavaScript contains a private data key"**
A key that must stay private was built into the site. Replace that key in
Supabase at once, put the public key in the Netlify settings, and rebuild.

**"The site was last built N days ago"**
Builds have stopped. The site should be rebuilt at least once a week. Listings
added since the last build have no page of their own, and removed listings
are still shown. Open Netlify and read the latest deploy log. A failed
`npm run check` step is the usual cause.

**"The site has no /build-info.json file"**
Either the site has not been rebuilt since this check was added, or the last
build failed before it finished.

**"... is missing the security header ..."**
A header from `netlify.toml` is no longer sent. Check recent changes to that
file.

## How the issue works

When the check fails, the workflow opens one issue titled
"[Uptime] Housing Navigator production check failed". The issue lists what
failed in plain words. While that issue is open, later failures do not open
another one. When the check passes again, the workflow adds a comment and
closes the issue.

The issue is the only alert. It is assigned to the repository owner, so GitHub
sends one notice when it opens and one when it closes. The workflow run itself
stays green when the check fails. A red run would send a "run failed" email
every 15 minutes for as long as the problem lasts. A run turns red only when
the workflow itself breaks, for example when it cannot open the issue.

Warnings do not open an issue. They appear in the workflow run summary.

## How it reads the public data

The check uses no stored credentials. It reads the data address and the
public key from the site's own JavaScript, which every visitor's browser
downloads anyway. This has two benefits:

- Nothing has to be saved in GitHub or kept up to date.
- The check uses exactly the settings that visitors get. If the site was
  built with a wrong key or without its data connection, the check fails.

It then reads the three public lists in pages, as the site does.

## build-info.json

Every build writes `build-info.json` into the site
(`scripts/prerender.ts`, with the shape defined in `scripts/buildInfo.mjs`):

```json
{
  "builtAt": "2026-12-24T08:00:00.000Z",
  "commit": "014fe1de99c049d35b9cc431234180ef8d96d556",
  "counts": { "resources": 191, "waitlists": 67, "properties": 13 }
}
```

- `builtAt` is the time of the build.
- `commit` is the commit Netlify built (`COMMIT_REF`), or `null` for a local
  build.
- `counts` are the numbers of listings in the build.

It is a plain file, not a page. It is not in the sitemap. `netlify.toml`
tells browsers and search engines not to cache or index it.

## Reading lists in pages

The data service returns at most 1,000 rows for one request. It gives no
error when it cuts a list short. So every place that reads a whole list of
listings asks for 500 rows at a time, in a fixed order, until a page comes
back with fewer than 500 rows. If any page fails, the whole read fails. A
caller never gets part of a list.

- `src/lib/readAllPages.ts` is for code that uses the data client: the site,
  the admin screens and the import scripts. The code itself sits in
  `supabase/functions/_shared/readAllPages.ts`, so the Edge Functions run the
  same helper.
- `scripts/readAllRows.mjs` is for scripts that call the data address
  directly: the build snapshot, the release tools and this check.

A new read of a whole table or view should use one of these two helpers.

The public pages load the first helper on demand
(`src/services/data/supabaseDataService.ts`). A normal import would add to
the first-load script, which is at its size limit.

An Edge Function change only takes effect when that function is deployed.
`curate-resources` now reads in pages and needs a deploy for that.
