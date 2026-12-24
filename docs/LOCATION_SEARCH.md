# Location-aware resource search

Implemented and locally verified September 6, 2026 (Pacific), on
`codex/location-aware-resource-search`. Release checks, preview verification,
and the final production audit are tracked in
[PR 41](https://github.com/hugosmoreira/HousingNavigator/pull/41).

**Updated December 23, 2026 for the statewide catalog.** Search now knows every
incorporated Oregon city, a place can appear anywhere in the search words, and
an unknown place no longer hides every result. The sections "Statewide update",
"Which words count as a place" and "Oregon city table" below describe the
current behavior. Where an older section disagrees with them, they win.

## Statewide update (December 2026)

The catalog grew from the Portland area to all 36 Oregon counties on December 1,
2026, but search still knew five Oregon cities. Three failures were reproduced
in tests before the change:

- `Salem` was not a place, so it only matched listings containing that word.
- `rent help Medford` matched keywords loosely across both states and could
  rank a Washington County program first.
- `rent help in Salem` showed no results and "Choose an area". Any words after
  "in", "near" or "around" that were not a known place did this, including
  `rent help near me` and the provider name `Community in Action`. So did any
  search ending in "County" that was not exactly a county, such as
  `Housing Authority of Yamhill County`.

What changed:

- **All 241 incorporated Oregon cities** and 21 unincorporated communities are
  recognized, each with its county or counties (`src/data/oregonCities.ts`).
- **A place plus words works in any order**: `rent help Medford`,
  `Medford rent help`, `rent help in Medford`, `emergency shelter Medford
  tonight`. The place sets the area, including statewide services, and the other
  words are the search. A place alone shows everything for its area.
- **A city in more than one county searches all of them.** `Salem` covers Marion
  and Polk counties and `Portland` or `PDX` covers Multnomah, Washington and
  Clackamas. Results show at once, and one button per county narrows the search.
  The Area control shows the combined area. Before this change Portland stopped
  and asked for a county first. Two named places are combined the same way:
  `moving from Medford to Salem` covers Jackson, Marion and Polk counties.
- **No dead end.** When the words after "in", "near" or "around" are not a known
  place, the whole search runs as keywords across every area and a visible line
  says so. A likely typo (`rent in Spokne`) does the same and offers the
  correction as a button. Only a name that means two different places still
  stops and asks: Redmond (Oregon or Washington), the six county names both
  states share, and Washington (the state or the Oregon county).
- **Search all areas** is offered when a search with an area finds nothing.
- The Area control lists only counties that have a listing of their own, plus
  the three broad choices. A county reached by a link or by typing its name is
  added to the list while it is selected.
- `/resources/` and `/waitlist/` show 20 cards, then "Show 20 more". The count
  is kept in the browser history entry, not the URL, so Back returns to the same
  cards and position. Any new search, filter or sort starts again at 20.

Search words still never go in the URL.

## Which words count as a place

`parseResourceLocation` in `src/utils/resourceSearchLocation.ts` applies these
in order. The first one that matches decides.

1. **The whole search is a place**: `Bend`, `Jackson County OR`, `city of Wasco`.
2. **It follows "in", "near" or "around"**: `rent help in Bend`,
   `shelter near Burns for families`, `food pantry in Bend tonight`. The place
   must come first after that word.
3. **It starts or ends the search and every other word is a basic need word**
   (rent, help, housing, shelter, eviction, utility, moving, furniture, internet,
   legal, voucher, section 8, senior, veteran, disability, family and a few
   joining words): `utility help Jackson County`, `Spokane rent help`.
4. **It is a city or community name that is not an everyday word, anywhere in
   the search**: `emergency shelter Medford tonight`, `Salem Housing Authority`.

County words (`Lane`, `Union`, `Jackson County`) and state names count only
under rules 1 to 3, as before. That keeps `Washington Tenants Union`,
`Oregon Law Center` and `Tillamook County Community Action` as provider searches.

### Longest name first

At each word the longest known name wins and is then skipped as a whole.
`West Linn` is never Linn County, `Lake Oswego` is never Lake County,
`Oregon City` is never all of Oregon, `North Bend` is never Bend, and
`Lincoln City`, `Baker City` and `Columbia City` are the cities.

### A county name always wins

Ten city names are also county names. The bare word always means the county:

| Typed | Means |
| --- | --- |
| `Jefferson` | Jefferson County. Both states have one, so the visitor is asked which. Never the city in Marion County. |
| `Wasco`, `Wasco, OR` | Wasco County. The city of Wasco is in Sherman County. |
| `Wheeler`, `Wheeler, OR` | Wheeler County. The city of Wheeler is in Tillamook County. |
| `Adams` | Adams County, Washington. `Adams, OR` is the Oregon city, because Oregon has no Adams County. |
| `Hood River`, `Tillamook`, `Umatilla`, `Union`, `Wallowa`, `Yamhill` | The county, which is also where the city is. |

To reach the city, type `city of Jefferson` or `Jefferson city`. "City of"
works for every incorporated city and nowhere else: `city of Aloha` is not a
place because Aloha is unincorporated. `Clackamas` is the county; the
unincorporated community of that name is not listed separately.

### Everyday-word place names

Some towns are named with a word people also use for something else: Bend,
Sisters, Sandy, Echo, Drain, Powers, Unity, Joseph, Independence, Banks,
Halfway, Sweet Home and others. The full list is `EVERYDAY_WORD_PLACES` in
`src/data/oregonCities.ts`, 85 names, kept explicit so it can be reviewed.

A name on that list changes the search area only when the search says it is a
place:

- it is the whole search: `Bend`, `Sisters`;
- it follows "in", "near" or "around": `food pantry in Bend`;
- the state is spelled out after it, anywhere in the search:
  `emergency shelter Bend Oregon`;
- it is written `Bend, OR` and the rest is need words (rule 3). `OR` is not
  trusted in the middle of a search, where it may be the word "or";
- it is written `city of Sisters`.

Otherwise it is an ordinary word: `senior sisters program`, `food banks`,
`halfway house`, `tenant union`, `home sweet home`, `Gates Foundation grant`.

One case is in between. When the word starts or ends the search and everything
else is a need word (`rent help Bend`, `Sandy shelter`, but also
`senior sisters` and `independence for seniors`), the search runs across every
area as typed and the place is **offered as a button**, never applied. Before
this change that case applied Bend or Sisters without asking.

Every other name in the city table is recognized anywhere (rule 4), including
names that are well-known places elsewhere such as Salem, Springfield, Albany,
Newport and Ontario. A name followed by another state, province or "Canada" is
left alone: `Portland Maine`, `Salem, MA`, `Vancouver BC`, `Albany New York`.

## Oregon city table

`src/data/oregonCities.ts` holds the data. `src/data/searchLocations.ts` turns
it into `SEARCH_LOCATIONS`, the same lookup the county and Washington entries
use. Both are part of the Resources page bundle, not the first-page bundle.

Sources, all retrieved December 23, 2026:

1. [U.S. Census Bureau, 2020 place-by-county file for Oregon](https://www2.census.gov/geo/docs/reference/codes2020/place/st41_or_place2020.txt):
   names, whether a place is incorporated, and counties. 241 incorporated
   places, counting Greenhorn, which it marks inactive.
2. [Oregon Blue Book, Incorporated Cities](https://sos.oregon.gov/blue-book/government/pages/cities.aspx):
   241 cities. Every name matches the Census file. Counties match for 234. The
   other 7 are cities in more than one county where the Blue Book names one.
3. Portland State University Population Research Center,
   [2019 Annual Population Report Tables](https://www.pdx.edu/population-research/population-research/sites/g/files/znldhr3261/files/2020-08/2019%20Annual%20Population%20Report%20Tables.pdf)
   (April 2020),
   Table 5, cities located in more than one county: Albany, Gates, Idanha,
   Lake Oswego, Mill City, Portland, Rivergrove, Salem, Tualatin, Willamina and
   Wilsonville. These 11 list every county, most populous part first.

Three county edges that only the Census file lists are left out, because neither
Oregon source puts any of the city there: Gaston in Yamhill County, Milwaukie in
Multnomah County, and Greenhorn in Grant County. Listing them would add a whole
extra county of listings to a search for a city whose residents do not live there.

The 21 unincorporated communities are Census-designated places from source 1:
Aloha, Altamont, Beavercreek, Bethany, Boring, Bull Mountain, Cedar Hills,
Cedar Mill, Damascus, Deschutes River Woods, Four Corners, Grand Ronde,
Hayesville, Oak Grove, Oatfield, Raleigh Hills, Sunriver, Terrebonne, Tumalo,
Warm Springs and White City. Cedar Mill is mapped to Washington County only;
the Census file also lists a Multnomah County edge.

Washington still has only the six cities listed under "City mapping evidence".
Mount Vernon and North Bend therefore mean the Oregon cities.

### Adding a place

1. Confirm the county or counties in an official source. For a city in more
   than one county, list every county where residents live, largest part first.
2. Add one row to `OREGON_CITIES` or `OREGON_UNINCORPORATED_PLACES`. For
   another way of writing a name already in the table (`Mt Angel`), add a row
   to `OREGON_PLACE_SPELLINGS` instead.
3. If the name is an everyday word, a given name, a surname or a well-known
   place elsewhere, add it to `EVERYDAY_WORD_PLACES`. When unsure, add it: the
   place still works alone, after "in", with the state, and as an offered button.
4. Check for a same-name place in Washington. If one exists and Washington
   listings cover it, add it to `WASHINGTON_CITIES` so the visitor is asked.
5. Run `npm test`. `src/data/searchLocations.test.ts` fails if a name is
   listed twice, names an unknown county, or gives one name to two different
   places without asking. Add the new name to a table in
   `src/utils/resourceSearchLocation.test.ts` when it has a new kind of clash.

## Problem and scope

A read-only probe of the 67 published resources reproduced three failures:
`rent help in Spokane` ranked ACCESS (Jackson County, Oregon) first;
`moving truck in Bend` ranked NeighborLink PDX (Multnomah County) first;
`utility help in Jackson County` ranked Clark Public Utilities first.
Location previously contributed only a small keyword score.

This change makes recognized location a coverage constraint before keyword
ranking. It does not change provider information, dates, publishing flags,
waitlists, affordable properties, the database schema, or background jobs.
No AI service, geocoder, location permission, or new dependency was added.

## Behavior

- Explicit `in`, `near`, and `around` clauses are separated from service words.
  `near` means county service coverage, not a distance/radius search.
- A known place by itself browses its area. Common need phrases also work with
  a leading/trailing place, e.g. `Spokane rent help` and `rent help Spokane`.
  Arbitrary words in organization names are not treated as location filters.
- Every Oregon/Washington county is recognized, including state-qualified
  county names. (Since December 2026 the Area control lists only counties with
  a listing of their own; every county can still be typed or linked.)
- Statewide resources are included for counties in that state. Explicit
  `service_areas` take precedence over a provider's office location. Existing
  legacy county/state fallback behavior in `serviceAreasForProgram` is retained;
  this release does not reclassify legacy data or infer geography from addresses.
- Shared county names such as Benton require a state. Washington by itself can
  mean Washington State or Washington County, Oregon; the user chooses.
  Redmond requires a state. (Since December 2026 Portland/PDX searches its
  three counties at once instead of requiring one.)
- A likely one-character location typo offers a confirmation button instead of
  silently changing the location. (Since December 2026 an unknown location or
  a typo no longer empties the results: the search covers every area and says
  so. Two requested places are searched together.)
- The active area is shown below the search field and reflected in the existing
  state/county controls. Manual selections persist while typing and explicitly
  override a conflicting query location. **Use location from search** resumes
  automatic recognition. **Oregon and Washington** explicitly removes the area
  constraint and displays that override; results are not silently broadened.
- Keyword synonyms, category/service/household filters and sorting remain in
  place. Empty-state search suggestions retain the selected area. Reset all
  filters clears both the query and the manual location choice.
- A zero-result message says there are no matching directory listings, not
  that no assistance exists. Outside-area alternatives are not mixed into
  scoped results; the visitor must explicitly change/remove the area filter.

## Modules

- `src/data/searchLocations.ts`: reviewed city aliases and county/state lookup.
- `src/utils/resourceSearchLocation.ts`: pure recognition, clarification and
  manual-override context, independent of React or provider data.
- `src/utils/resourceSearch.ts`: applies coverage, then existing keyword ranking.
- `src/components/ResourceLocationNotice.tsx`: accessible status and choices.
- `src/pages/Resources.tsx`: wires existing controls to the same search context.

The third `searchPrograms` argument is optional: omitted/undefined location
follows the query, a `ServiceArea` explicitly selects coverage, and `null`
explicitly searches all areas. Callers that need location feedback should use
`resourceSearchContext` rather than treating every empty result as a catalog gap.

## City mapping evidence and expansion

The initial city list is deliberately explicit, not generated from office
addresses. Checked official sources:

- [Deschutes County](https://www.deschutescounty.gov/administration/page/about-deschutes-county):
  Bend, La Pine, Redmond and Sisters.
- [King County city list](https://kingcounty.gov/en/dept/dph/about-king-county/about-public-health/jurisdictions/king-county-cities-towns):
  Seattle and Redmond, Washington.
- [Spokane's civic guide](https://static.spokanecity.org/documents/about/government/civic-zine/a-civic-guide-for-neighbors-zine-english-spreads.pdf)
  and [county city list](https://www.spokanecounty.gov/5610/Cities-Towns):
  Spokane and Spokane Valley.
- [Pierce County city list](https://www.piercecountywa.gov/3815/Cities-and-Towns): Tacoma.
- [Clark County community health assessment](https://clark.wa.gov/sites/default/files/media/document/2024-05/final_clark-county-cha_feb-24.pdf): Vancouver.
- [Portland voter resources](https://www.portland.gov/vote/resources): the city's
  three counties; PDX is a convenience alias and does not imply airport proximity.

To add another city, follow "Adding a place" above. An unlisted place can still
be searched with the Area control, and typing it never hides results. ZIP
codes, arbitrary addresses, distance ("near" means the same county), complete
natural-language understanding and other states are outside this work.

## Verification

- Regression tests first reproduced the old failures; the new suite passes
  **362 tests across 31 files**, including 64 additional cases over the release
  baseline. All county/state combinations are exercised inside the geography test.
- Fresh `npm ci` and `npm run check` passed on Node 22.20.0 in an isolated
  temporary checkout. TypeScript, 14 source-review SQL checks, eight publication
  SQL checks, offline build (95 routes), and all bundle budgets passed.
- A second full gate with public/anonymous production reads passed with
  **67 resources, 13 affordable properties, 21 waitlists and 119 routes**.
  Production-profile budgets: initial JS 273.9 KiB raw / 86.8 KiB gzip, CSS
  9.8 KiB gzip, largest deferred JS 202.8 KiB. Existing SSR import warnings remain.
- Browser checks used the actual Resources page, an ignored snapshot of public
  data, and mocked save/auth hooks: Spokane, Bend, Jackson County, ambiguous
  Benton County, spelling confirmation, manual override persistence, resuming
  query location, sorting, reset, clearing text, and empty-state recovery passed.
- All 67 published provider names were checked against the parser: none were
  treated as locations. Browser searches for Outside In and Just in Case Oregon
  still ranked the named provider first.
- At a 390-by-844 viewport, keyboard Tab/Enter selected the spelling suggestion,
  controls remained usable, and there was no page-level horizontal overflow.
  A 1280-by-900 desktop check also passed without page-level overflow.
  The duplicate native/custom clear icon found in this check was removed.
  No browser console errors were observed. This is responsive desktop-browser
  testing, not a physical iOS/Android or screen-reader certification.
- Generated catalogs and local harnesses stay outside the change. No provider
  records were edited and no live verification timestamps were refreshed.

On the sampled catalog, Spokane's rent query now returns only geographically
eligible statewide tenant-help results, not Jackson/Clark County providers;
Bend's moving query returns the statewide TA-DVS listing, not Portland-only
NeighborLink; Jackson's utility query ranks ACCESS first. These observations
test geographic correctness, not fresh provider verification or guaranteed
eligibility. The existing broad keyword matcher can still return related
tenant-rights help for rent queries; service-intent precision is separate work.

## Release handoff

Release checklist for PR 41: run the required GitHub and Netlify preview checks,
repeat the browser cases on that preview, and merge without bypassing main's
required check. Match the production marker to the merge commit, compare the
public publication manifest, and compare every resource, service-area,
affordable-property and waitlist row against the private pre-release baseline.
The baseline contains 67 published resources and six hidden drafts; it is never
committed. Record the final deployment and preservation results on PR 41.

After that production receipt is complete, follow with the admin review-workflow
step in `IMPROVEMENT_PLAN.md`; do not combine it into this search change.
