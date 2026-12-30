import type { CountyPage } from '../data/countyPages';
import { sponsorLead, type CountySponsor } from '../data/countySponsors';

/**
 * Names the sponsor of a county page. It always says that it is a sponsor and
 * that a sponsor does not change the listings. The sample says it is a sample.
 */
export default function CountySponsorLine({ page, sponsor }: { page: CountyPage; sponsor: CountySponsor }) {
  const name = <span className="font-bold text-on-surface">{sponsor.name}</span>;
  return (
    <div data-county-sponsor className="rounded-xl border border-primary/30 bg-primary/5 px-4 py-3">
      <p className="text-xs font-bold uppercase tracking-wide text-primary">
        County sponsor{sponsor.sample && ' · Sample'}
      </p>
      <p className="mt-1 text-base text-on-surface [overflow-wrap:anywhere]">
        {sponsorLead(page)}{' '}
        {sponsor.url
          ? <a href={sponsor.url} target="_blank" rel="sponsored noreferrer noopener" className="underline underline-offset-2 hover:text-primary">{name}</a>
          : name}
      </p>
      <p className="mt-1 text-sm text-on-surface-variant">
        {sponsor.sample
          ? 'This is a sample. This county has no sponsor yet. Your name and a link to your website would be here, and on the printed sheet. '
          : 'A sponsor helps pay to keep this site free. '}
        A sponsor does not choose what is listed or the order.
      </p>
    </div>
  );
}
