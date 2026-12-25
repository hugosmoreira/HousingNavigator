import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  loadUsageReport,
  usageCountyLabel,
  usagePageLabel,
  usageSummaryText,
  USAGE_PERIODS,
  type UsageCountyRow,
  type UsageReport,
} from '../usageReport';

/**
 * Usage totals (migration 0036): how often pages and listings are opened, and
 * how often a phone number or a provider's website is used. Read-only.
 */

const KIND_LABEL = { resource: 'Resource', waitlist: 'Waitlist', property: 'Property' } as const;
const KIND_EDIT = { resource: 'resources', waitlist: 'waitlists', property: 'properties' } as const;
const number = (value: number) => Number(value ?? 0).toLocaleString('en-US');

function Tile({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <div className="rounded-2xl border border-surface-container-highest bg-surface-container-lowest p-4">
      <p className="text-xs font-semibold uppercase tracking-wider text-on-surface-variant">{label}</p>
      <p className="mt-1 font-headline text-2xl font-bold tracking-tight">{number(value)}</p>
      {note && <p className="mt-1 text-xs text-on-surface-variant">{note}</p>}
    </div>
  );
}

const th = 'px-3 py-2.5 font-semibold';
const td = 'px-3 py-2.5';
const right = 'text-right tabular-nums';

export default function AdminUsage() {
  const [days, setDays] = useState<number>(30);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setState('loading');
    void loadUsageReport(days).then((next) => {
      if (!active) return;
      setReport(next);
      setState(next ? 'ready' : 'unavailable');
    });
    return () => { active = false; };
  }, [days]);

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
    } catch {
      setCopied(null);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-6 py-10 lg:px-10">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-headline text-2xl font-bold tracking-tight">Usage</h1>
          <p className="mt-1 max-w-2xl text-sm text-on-surface-variant">
            How often the site is used. These are counts of actions, not of people. The site stores
            no visitor, no IP address and no search text with them.
          </p>
        </div>
        <label className="text-sm font-semibold">
          <span className="mr-2">Period</span>
          <select
            value={days}
            onChange={(event) => setDays(Number(event.target.value))}
            className="rounded-full border border-surface-container-highest bg-surface-container-lowest px-3 py-2 text-sm"
          >
            {USAGE_PERIODS.map((period) => <option key={period} value={period}>Last {period} days</option>)}
          </select>
        </label>
      </div>

      {state === 'loading' && <p className="text-sm text-on-surface-variant" role="status">Loading the counts…</p>}
      {state === 'unavailable' && (
        <div className="rounded-xl border border-error/30 bg-error/5 px-4 py-3 text-sm text-error" role="alert">
          The usage report could not be read. If migration 0036 is not applied yet, apply it first.
        </div>
      )}

      {state === 'ready' && report && (
        <>
          <p className="mb-4 text-sm text-on-surface-variant">
            {report.from_day} to {report.to_day}.{' '}
            {report.first_day
              ? `Counting started on ${report.first_day}.`
              : 'Nothing has been counted yet. Counting starts when the new site version is live.'}
          </p>

          <section aria-label="Totals" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Tile label="Pages opened" value={report.totals.page_view} />
            <Tile label="Listings opened" value={report.totals.listing_view} />
            <Tile label="Phone numbers tapped" value={report.totals.phone_click} />
            <Tile label="Provider websites opened" value={report.totals.website_click} />
            <Tile label="Searches by county" value={report.totals.county_filter} />
          </section>
          <section aria-label="People" className="mt-3 grid gap-3 sm:grid-cols-3">
            <Tile label="Accounts" value={report.people.accounts} note={`${number(report.people.new_accounts)} new in this period`} />
            <Tile
              label="Waitlist follows"
              value={report.people.waitlist_follows}
              note={`${number(report.people.people_following)} people · ${number(report.people.new_waitlist_follows)} new in this period`}
            />
            <Tile label="Saved resources" value={report.people.saved_resources} note={`${number(report.people.new_saved_resources)} new in this period`} />
          </section>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void copy(usageSummaryText(report), 'all')}
              className="rounded-full border border-surface-container-highest px-4 py-2 text-sm font-semibold hover:border-primary/40"
            >
              Copy these totals as text
            </button>
            <span className="text-sm text-on-surface-variant" role="status">{copied === 'all' ? 'Copied.' : ''}</span>
          </div>

          <h2 className="mt-10 font-headline text-lg font-bold tracking-tight">By county</h2>
          <p className="mt-1 text-sm text-on-surface-variant">
            A listing counts for its own county. "Follows" is the number of waitlist follows today, not only in this period.
          </p>
          <div className="mt-3 overflow-x-auto rounded-2xl border border-surface-container-highest">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-surface-container-low text-left text-xs uppercase tracking-wider text-on-surface-variant">
                <tr>
                  <th className={th}>County</th>
                  <th className={`${th} ${right}`}>County page</th>
                  <th className={`${th} ${right}`}>Listings opened</th>
                  <th className={`${th} ${right}`}>Phone</th>
                  <th className={`${th} ${right}`}>Website</th>
                  <th className={`${th} ${right}`}>Searches</th>
                  <th className={`${th} ${right}`}>Follows</th>
                  <th className={th}><span className="sr-only">Copy</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container-highest bg-surface-container-lowest">
                {report.counties.length === 0 && (
                  <tr><td colSpan={8} className="px-3 py-6 text-center text-on-surface-variant">No county has a count in this period.</td></tr>
                )}
                {report.counties.map((row: UsageCountyRow) => {
                  const key = `${row.state}:${row.county}`;
                  return (
                    <tr key={key}>
                      <th scope="row" className={`${td} text-left font-semibold`}>{usageCountyLabel(row)}</th>
                      <td className={`${td} ${right}`}>{number(row.county_page_views)}</td>
                      <td className={`${td} ${right}`}>{number(row.listing_views)}</td>
                      <td className={`${td} ${right}`}>{number(row.phone_clicks)}</td>
                      <td className={`${td} ${right}`}>{number(row.website_clicks)}</td>
                      <td className={`${td} ${right}`}>{number(row.filter_uses)}</td>
                      <td className={`${td} ${right}`}>{number(row.follows)}</td>
                      <td className={`${td} text-right`}>
                        <button
                          type="button"
                          onClick={() => void copy(usageSummaryText(report, row), key)}
                          className="text-sm font-semibold text-primary hover:underline"
                          aria-label={`Copy the totals for ${usageCountyLabel(row)}`}
                        >
                          {copied === key ? 'Copied' : 'Copy'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <h2 className="mt-10 font-headline text-lg font-bold tracking-tight">Most opened listings</h2>
          <div className="mt-3 overflow-x-auto rounded-2xl border border-surface-container-highest">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-surface-container-low text-left text-xs uppercase tracking-wider text-on-surface-variant">
                <tr>
                  <th className={th}>Listing</th>
                  <th className={th}>Kind</th>
                  <th className={th}>County</th>
                  <th className={`${th} ${right}`}>Opened</th>
                  <th className={`${th} ${right}`}>Phone</th>
                  <th className={`${th} ${right}`}>Website</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container-highest bg-surface-container-lowest">
                {report.listings.length === 0 && (
                  <tr><td colSpan={6} className="px-3 py-6 text-center text-on-surface-variant">No listing has a count in this period.</td></tr>
                )}
                {report.listings.map((row) => (
                  <tr key={`${row.kind}:${row.id}`}>
                    <th scope="row" className={`${td} text-left font-semibold`}>
                      <Link to={`/admin/${KIND_EDIT[row.kind]}/${encodeURIComponent(row.id)}/edit`} className="hover:text-primary hover:underline">
                        {row.name}
                      </Link>
                    </th>
                    <td className={td}>{KIND_LABEL[row.kind] ?? row.kind}</td>
                    <td className={td}>{usageCountyLabel(row)}</td>
                    <td className={`${td} ${right}`}>{number(row.views)}</td>
                    <td className={`${td} ${right}`}>{number(row.phone_clicks)}</td>
                    <td className={`${td} ${right}`}>{number(row.website_clicks)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2 className="mt-10 font-headline text-lg font-bold tracking-tight">Pages</h2>
          <div className="mt-3 overflow-x-auto rounded-2xl border border-surface-container-highest">
            <table className="w-full text-sm">
              <thead className="bg-surface-container-low text-left text-xs uppercase tracking-wider text-on-surface-variant">
                <tr><th className={th}>Page</th><th className={`${th} ${right}`}>Opened</th></tr>
              </thead>
              <tbody className="divide-y divide-surface-container-highest bg-surface-container-lowest">
                {report.pages.length === 0 && (
                  <tr><td colSpan={2} className="px-3 py-6 text-center text-on-surface-variant">No page has a count in this period.</td></tr>
                )}
                {report.pages.map((row) => (
                  <tr key={row.page}>
                    <th scope="row" className={`${td} text-left font-semibold`}>{usagePageLabel(row.page)}</th>
                    <td className={`${td} ${right}`}>{number(row.views)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="mt-8 text-sm text-on-surface-variant">
            Limits: a thing is counted once per page load. Browsers that ask not to be tracked are not counted.
            A script could push a number up, so read these as interest, not as exact visits.
          </p>
        </>
      )}
    </div>
  );
}
