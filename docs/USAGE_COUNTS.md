# Usage counts (migration 0036)

The site keeps its own daily totals of how it is used. The admin reads them at
`/admin/usage`.

## Why this exists

Before this, only page views of a short list of pages were counted, in PostHog.
Listing pages were not counted at all. There was no count of phone taps,
website clicks or searches by county. An organization or a funder asks "who
uses this?", and there was no number to give.

## What is counted

| Event | When | What is kept with it |
| --- | --- | --- |
| `page_view` | A public page is opened. | The page name, for example `resources`. For a county page also the county. |
| `listing_view` | The page of a resource, waitlist or property is opened. | The listing and its county. |
| `phone_click` | A phone number inside a listing is tapped. | The listing and its county. |
| `website_click` | A link from a listing to the provider's own website is opened. | The listing and its county. |
| `county_filter` | A list is filtered by one county, or a search names a place in one county. | The list and the county. |

Links to a map and links inside this site do not count as a website click.

Follows and accounts are not counted this way. The report reads them from
their own tables.

## What is not kept

Each row is a total for one day: day, event, kind, subject, state, county and
a number. There is no visitor, no account, no IP address, no time of day, no
search text and no address of the page the visitor came from. A row cannot be
linked to a person.

The privacy page describes this in the section "Analytics and cookies".

## How it works

1. The browser calls the database function `record_usage` with the public key.
   The pages call small functions in `src/lib/usage.ts`. The work is in
   `src/lib/usageRecorder.ts`, which loads after the page and uses a plain
   request. So the first download stays small and the database client is not
   loaded for a count.
2. `record_usage` checks every value and adds 1 to a row of
   `public.usage_counts`. For a listing event it reads the county from the
   published listing. A value from the browser is not trusted. Anything that
   does not fit is dropped without an error.
3. Nobody can read or write the table directly. Admins read it through
   `usage_report(days)`.

In the site:

- `AnalyticsPageView` records page views and listens for clicks.
- The three listing pages record a listing view.
- An element that holds a listing carries `data-usage-kind` and
  `data-usage-id` (`usageListing()`). A click on a phone link or an outside
  link inside it is counted for that listing.
- The three list pages record a county filter.

## Rules in the browser

- A thing is counted once per page load.
- A browser that sends Do Not Track or Global Privacy Control is not counted.
- An automated browser is not counted.
- A failed request is silent. Counting never breaks a page.
- Nothing is counted on a build that reads the bundled data instead of the
  database.

## Limits

- **The numbers show interest, not people.** One person who opens five
  listings adds five. A reload counts again.
- **A script can push a number up.** `record_usage` is public, like every read
  of the public lists. To keep a script from filling the table, at most 3000
  different rows are created per day and one row stops at 1,000,000. A script
  can only count listings that are published.
- Counting starts on the day the new site version is live. There is no
  history before that.
- The day is the Pacific date.
- PostHog page views continue as before. The two numbers will not match
  exactly: the rules for who is counted are different.

## The admin screen

`/admin/usage` shows, for the last 7, 30, 90 or 365 days:

- totals for the five events;
- accounts, waitlist follows and saved resources;
- a table by county, with a "Copy" button that gives the county's numbers as
  plain text;
- the most opened listings;
- the pages.

## Deployment steps

1. Apply migration `0036`. In Supabase, open the SQL editor. Paste the whole
   file `supabase/migrations/0036_usage_counts.sql` and run it. It creates one
   table and two functions. It changes no existing table. It is safe to run
   twice.
2. Merge the pull request. Netlify builds the site.
3. Open a listing on the live site, then open `/admin/usage`. "Listings
   opened" should show at least 1.

Step 1 can also come after step 2. Until the migration is applied, the count
requests fail silently and `/admin/usage` says that the report could not be
read.

## How to switch it off

```sql
revoke execute on function public.record_usage(text, text, text, text, text) from anon, authenticated;
```

The site keeps working. To switch it on again:

```sql
grant execute on function public.record_usage(text, text, text, text, text) to anon, authenticated;
```

To delete the counts: `truncate public.usage_counts;`

## Tests

- `scripts/testUsageCountsDatabase.mjs`: 15 tests in a local PostgreSQL
  (PGlite). Who can read and write, every kind of bad value, the county taken
  from the listing, the daily limits, and the report.
- `src/lib/usageRecorder.test.ts`: what the browser sends, who is not
  counted, and click handling.
- `src/lib/usage.test.ts`: the functions the pages call.
- `src/admin/usageReport.test.ts`: labels and the text for copying.
