# Waitlists that serve several counties

A waitlist has one main county (`waitlists.county`). Many housing authorities
serve several counties with the same list. The field `served_counties` holds
the other counties.

## Data model

Migration `0034_waitlist_served_counties.sql` adds one column:

| Column | Meaning |
| --- | --- |
| `county` | The main county. Not changed. Used for sorting and the short label. |
| `served_counties` | The other counties the same list serves. A list of names, empty by default. |

Rules for `served_counties`:

- Only counties of the waitlist's own `state`. A waitlist has one state. When a
  provider also serves a county in the other state, that county is not stored
  here. Say it in the public notes.
- Names are written like `county`: `Baker`, not `Baker County`.
- Do not repeat the main county.
- Add a county only when the provider's own page names it.
- For a list of apartments, add the counties where those apartments are. Do
  not add every county the provider works in.

The database check refuses empty names, names with a space at the start or
end, names that end with "County", and lists with more than 40 names.

The public view `waitlists_public` and the admin view `waitlists_admin` both
return the new column. Nothing else in the views changes.

## Code

- Read coverage only with `waitlistCounties()` and `waitlistServesCounty()` in
  `src/utils/waitlistCounties.ts`. Do not compare `county` directly.
- `src/utils/waitlistCoverage.ts` turns the counties into text, for example
  "Serves Baker, Grant, Union and Wallowa counties".
- `waitlistFromRow` accepts a row without the column, so the site works before
  the migration is applied.

## Public behavior

- The county menu on the waitlist page offers every served county.
- Choosing a county shows every list that serves it.
- A card shows the main county and a count, for example "Union County +3
  counties". The detail page lists all the counties.
- Page descriptions and structured data name every served county.

## Admin workflow

1. Open **Admin → Waitlists** and edit a waitlist.
2. Under **Location**, choose the other counties under **Other counties
   served**. Only counties of the waitlist's state are offered.
3. Save. The admin list shows "Also serves: ..." under the main county.

A change on a published waitlist counts as a public change (migration 0033),
so the public pages are refreshed like after any other edit.

Before the migration is applied, the form shows a short note in place of the
field. Saving still works.

## Alerts and follows

No change. A person follows one waitlist by its id. Alert emails go to the
followers of that waitlist. Counties are not used to choose who gets an email.
Saving `served_counties` does not change `status`, so it sends no email.

## Deployment order

1. Deploy the site code. It works with or without the new column. Until
   step 2, a build prints one line saying that waitlists were read without
   `served_counties`. That is expected.
2. Apply migration `0034`. In Supabase, open the SQL editor. Paste the whole
   file `supabase/migrations/0034_waitlist_served_counties.sql` and run it. It
   updates no row and sends no email. It is safe to run twice. Migrations
   `0013` and `0020` must already be applied (they are).
3. Open **Admin → Waitlists** and edit one waitlist. The field **Other
   counties served** should now be there.
4. Fill `served_counties` for the lists that need it, in the admin form or
   with a reviewed script. Never include `status` in such a change.
5. Wait for the public pages to refresh, or press **Refresh public pages**.

Step 2 can also come before step 1. Older code ignores the new column.

If step 2 fails with "cannot drop columns from view" or "cannot change name of
view column", the public view in the database is not the one from migration
`0020`. Nothing was changed, because the migration runs as one transaction.
Compare the view with the migration before trying again.

## Tests

- `scripts/testWaitlistServedCountiesDatabase.mjs` runs the migration in an
  isolated database (part of `npm run test:database`).
- `src/utils/waitlistCoverage.test.ts`, `src/services/data/mappers.test.ts`,
  `src/pages/Waitlist.test.tsx`, `src/pages/WaitlistDetail.test.tsx`,
  `src/lib/waitlistServedCountiesHead.test.ts` and
  `src/admin/waitlistServedCounties.test.ts` cover the site code.
