import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import CountyPrintSheet from './CountyPrintSheet';
import CountySponsorLine from './CountySponsorLine';
import { findCountyPage } from '../data/countyPages';
import { COUNTY_SPONSORS, countySponsor, sampleSponsor, sponsorText, SPONSOR_SAMPLE_QUERY } from '../data/countySponsors';
import type { CountySheet } from '../utils/countySheet';

const klamath = findCountyPage('/housing-help/klamath-county/')!;
const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('county sponsors', () => {
  it('has no sponsor for any county yet', () => {
    expect(COUNTY_SPONSORS).toEqual({});
    expect(countySponsor(klamath)).toBeNull();
  });

  it('shows the sample only when the address asks for it', () => {
    expect(sampleSponsor(klamath, '')).toBeNull();
    expect(sampleSponsor(klamath, '?sponsor=')).toBeNull();
    expect(sampleSponsor(klamath, '?sponsor=Some%20Bank')).toBeNull();
    expect(sampleSponsor(klamath, SPONSOR_SAMPLE_QUERY)).toEqual({ name: 'Your organization', sample: true });
  });

  it('never takes the sponsor name from the address', () => {
    const sponsor = sampleSponsor(klamath, '?sponsor=sample&name=Some%20Bank&sponsor=Other');
    expect(sponsor?.name).toBe('Your organization');
  });

  it('writes the line for the printed sheet', () => {
    expect(sponsorText(klamath, { name: 'Example Credit Union' })).toBe('Free in Klamath County thanks to Example Credit Union.');
    expect(sponsorText(klamath, sampleSponsor(klamath, SPONSOR_SAMPLE_QUERY)!))
      .toBe('Free in Klamath County thanks to Your organization (sample).');
  });
});

describe('county sponsor line', () => {
  it('marks the sample as a sample and says the county has no sponsor', () => {
    const html = renderToStaticMarkup(<CountySponsorLine page={klamath} sponsor={sampleSponsor(klamath, SPONSOR_SAMPLE_QUERY)!} />);
    expect(text(html)).toContain('County sponsor · Sample');
    expect(text(html)).toContain('Free in Klamath County thanks to Your organization');
    expect(text(html)).toContain('This is a sample. This county has no sponsor yet.');
    expect(text(html)).toContain('A sponsor does not choose what is listed or the order.');
    expect(html).not.toContain('<a ');
  });

  it('names a real sponsor, links its website as sponsored, and says what a sponsor cannot do', () => {
    const html = renderToStaticMarkup(
      <CountySponsorLine page={klamath} sponsor={{ name: 'Example Credit Union', url: 'https://example.org/' }} />,
    );
    expect(text(html)).toContain('County sponsor');
    expect(text(html)).not.toContain('Sample');
    expect(text(html)).toContain('Free in Klamath County thanks to Example Credit Union');
    expect(html).toContain('<a href="https://example.org/" target="_blank" rel="sponsored noreferrer noopener"');
    expect(text(html)).toContain('A sponsor helps pay to keep this site free. A sponsor does not choose what is listed or the order.');
  });
});

describe('printed sheet', () => {
  const sheet: CountySheet = {
    title: 'Housing help in Klamath County, Oregon', firstCalls: [], waitlists: [], moreWaitlists: 0,
    rentHelp: [], shelter: [], statewide: [], pageAddress: 'housingnavigator.us/housing-help/klamath-county/',
  };

  it('has no sponsor line without a sponsor', () => {
    const html = renderToStaticMarkup(<CountyPrintSheet sheet={sheet} printedOn="December 29, 2026" />);
    expect(html).not.toContain('data-print-sponsor');
    expect(html).not.toContain('thanks to');
  });

  it('prints the sponsor line at the foot of the sheet', () => {
    const html = renderToStaticMarkup(
      <CountyPrintSheet sheet={sheet} printedOn="December 29, 2026" sponsorLine="Free in Klamath County thanks to Example Credit Union." />,
    );
    expect(text(html).trimEnd().endsWith('Free in Klamath County thanks to Example Credit Union.')).toBe(true);
  });
});
