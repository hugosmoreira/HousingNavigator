import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import CountyPrintSheet from '../components/CountyPrintSheet';
import CountySponsorLine from '../components/CountySponsorLine';
import DirectoryCard from '../components/DirectoryCard';
import PhoneLink from '../components/PhoneLink';
import { countyLabel, countyPageText, neighbouringCountyPages, OREGON_INDEX_TEXT } from '../data/countyPageContent';
import {
  COUNTY_PAGES, findCountyPage, isOregonIndexPath, OREGON_COUNTY_PAGES, OREGON_INDEX_PATH, type CountyPage,
} from '../data/countyPages';
import { countySponsor, sampleSponsor, sponsorText, type CountySponsor } from '../data/countySponsors';
import { STATE_NAMES } from '../data/serviceAreas';
import { useAffordableProperties } from '../hooks/useAffordableProperties';
import { usePrograms } from '../hooks/usePrograms';
import { useWaitlists } from '../hooks/useWaitlists';
import { affordablePropertyPath, resourcePath, waitlistPath } from '../lib/entityRoutes';
import { formatPreviewDate, previewStatus } from '../lib/homePreviews';
import {
  categoryLabel, countyCounts, countyHelp, isStatewideProgram, programCategory, WAITLIST_LIMIT, type DirectoryLink,
} from '../utils/countyHelp';
import { countySheet } from '../utils/countySheet';
import { directoryUrl } from '../utils/resourceDirectoryState';
import { waitlistCounties } from '../utils/waitlistCounties';
import type { Program, WaitlistEntry, WaitlistStatus } from '../types';
import NotFound from './NotFound';

const linkClass = 'text-sm font-semibold text-primary hover:text-primary-dim';
const noteClass = 'text-sm text-on-surface-variant';
const rowClass = 'rounded-xl border border-surface-container-highest bg-surface-container-lowest px-4 py-3';

const STATUS_CLASS: Record<WaitlistStatus, string> = {
  open: 'bg-emerald-50 text-emerald-700',
  limited: 'bg-amber-50 text-amber-700',
  closed: 'bg-surface-container-highest text-on-surface-variant',
  unknown: 'bg-surface-container-high text-on-surface-variant',
};

/** The Oregon index, a county page, or the not-found page for any other address. */
export default function CountyHelp() {
  const { pathname } = useLocation();
  if (isOregonIndexPath(pathname)) return <OregonIndex />;
  const page = findCountyPage(pathname);
  return page ? <CountyHelpPage key={page.path} page={page} /> : <NotFound />;
}

function checkedText(date: string | undefined): string {
  const checked = formatPreviewDate(date ?? '');
  return checked ? `Checked on ${checked} against its source` : 'Check date not recorded';
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function PageHeader({ heading, children }: { heading: string; children: ReactNode }) {
  return <section aria-labelledby="county-heading" className="border-b border-surface-container-highest bg-surface-container-lowest">
    <div className="max-w-6xl mx-auto px-5 sm:px-6 lg:px-12 pt-6 pb-5 lg:pt-8">
      <h1 id="county-heading" className="text-2xl lg:text-3xl font-headline font-bold text-on-surface tracking-tight mb-3">
        {heading}
      </h1>
      <div className="max-w-3xl space-y-2 text-base text-on-surface-variant leading-relaxed">{children}</div>
    </div>
  </section>;
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <section aria-labelledby={id} className="py-5 lg:py-6">
    <h2 id={id} className="text-xl font-headline font-bold text-on-surface tracking-tight mb-3">{title}</h2>
    {children}
  </section>;
}

function Cards({ programs }: { programs: Program[] }) {
  return <div className="grid grid-cols-1 md:grid-cols-2 gap-4 lg:gap-5">
    {programs.map((program) => <DirectoryCard key={program.id} program={program} />)}
  </div>;
}

function Call211() {
  return <PhoneLink phone="211" className="font-semibold text-primary hover:underline">Call 211</PhoneLink>;
}

function DirectoryLinks({ links, place }: { links: DirectoryLink[]; place: string }) {
  if (!links.length) return null;
  return <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
    {links.map((link) => <li key={link.category}>
      <Link to={link.url} className={linkClass}>
        {link.label}: see {link.count === 1 ? '1 listing' : `all ${link.count}`} for {place}
      </Link>
    </li>)}
  </ul>;
}

function WaitlistRow({ waitlist }: { waitlist: WaitlistEntry }) {
  const { status, label } = previewStatus(waitlist);
  const counties = waitlistCounties(waitlist);
  return <li className={`${rowClass} flex flex-wrap items-center justify-between gap-4`}>
    <div className="min-w-0">
      <Link to={waitlistPath(waitlist)} className="font-headline font-bold text-on-surface text-sm hover:text-primary [overflow-wrap:anywhere]">
        {waitlist.agency}
      </Link>
      <p className="text-xs text-on-surface-variant">
        {checkedText(waitlist.last_checked)}
        {counties.length > 1 && ` · Serves ${counties.join(', ')} counties`}
      </p>
    </div>
    <span className={`shrink-0 px-2.5 py-1 rounded-md text-xs font-bold ${STATUS_CLASS[status]}`}>{label}</span>
  </li>;
}

function ProgramLine({ program, showCategory = false }: { program: Program; showCategory?: boolean }) {
  return <li className="text-sm text-on-surface-variant [overflow-wrap:anywhere]">
    <Link to={resourcePath(program)} className="font-semibold text-primary hover:underline">{program.program_name}</Link>
    {showCategory && ` · ${categoryLabel(programCategory(program))}`}
    {program.phone && <> · <PhoneLink phone={program.phone} className="hover:text-primary" /></>}
  </li>;
}

function CountyHelpPage({ page }: { page: CountyPage }) {
  const { programs, error } = usePrograms();
  const { waitlists } = useWaitlists();
  const { properties } = useAffordableProperties();
  const [allWaitlists, setAllWaitlists] = useState(false);
  const help = countyHelp(page, programs, waitlists, properties);
  const text = countyPageText(page);
  const place = countyLabel(page);
  const stateName = STATE_NAMES[page.state];
  const shownWaitlists = allWaitlists ? help.waitlists : help.waitlists.slice(0, WAITLIST_LIMIT);
  const neighbours = neighbouringCountyPages(page);
  // A real sponsor is in the saved page. The sample is asked for in the address,
  // which the saved page never has, so it is added only in the browser.
  const { search } = useLocation();
  const [sample, setSample] = useState<CountySponsor | null>(null);
  useEffect(() => setSample(sampleSponsor(page, search)), [page, search]);
  const sponsor = countySponsor(page) ?? sample;
  // The printed sheet exists only in the browser, so the saved page does not hold
  // every listing twice. The date is set again just before each print.
  const [printedOn, setPrintedOn] = useState<string | null>(null);
  useEffect(() => {
    const update = () => setPrintedOn(new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }));
    update();
    window.addEventListener('beforeprint', update);
    return () => window.removeEventListener('beforeprint', update);
  }, []);

  return <>
  {printedOn && <CountyPrintSheet sheet={countySheet(page, help)} printedOn={printedOn}
    sponsorLine={sponsor ? sponsorText(page, sponsor) : undefined} />}
  <div className="bg-surface min-h-[calc(100vh-80px)] print:hidden">
    <PageHeader heading={text.heading}>
      <p>
        This page is for people who live in {page.county} County, {stateName}. It shows who to call first,
        housing waiting lists, rent help and shelter.
      </p>
      <p className="text-sm">
        Each listing shows the date we last checked it against its source. Help can change, so call the provider to confirm.
      </p>
      <p>
        <button type="button" onClick={() => window.print()}
          className="min-h-11 rounded-xl border border-primary bg-surface-container-lowest px-5 text-sm font-semibold text-primary hover:bg-primary/10">
          Print a one-page sheet
        </button>
      </p>
      {sponsor && <CountySponsorLine page={page} sponsor={sponsor} />}
    </PageHeader>

    <div className="max-w-6xl mx-auto px-5 sm:px-6 lg:px-12 py-2 lg:py-3 divide-y divide-surface-container-highest">
      {error && <p role="alert" className="my-4 rounded-xl border border-error/30 p-4 text-sm text-error">
        We could not refresh the listings. This page shows the last saved information. Confirm details with the provider.
      </p>}

      <Section id="first-calls" title="First calls">
        {help.firstCalls.length > 0 && <p className={`${noteClass} mb-4`}>
          {help.hasLocalFirstCall
            ? 'Start here. These places ask about your situation and tell you which programs you can use.'
            : `We have no local intake listing for ${place} yet. This line can tell you who to call.`}
        </p>}
        {help.firstCalls.length > 0 ? <Cards programs={help.firstCalls} />
          : <p className={noteClass}>We have no first-call listing for {place} yet. <Call211 />.</p>}
      </Section>

      <Section id="waitlists" title={`Housing waiting lists for ${place}`}>
        {help.waitlists.length > 0 ? <>
          <p className={`${noteClass} mb-4`}>
            {plural(help.openWaitlists, 'list is', 'lists are')} recorded as open out of {help.waitlists.length}. Open lists come first.
          </p>
          <ul className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {shownWaitlists.map((waitlist) => <WaitlistRow key={waitlist.id} waitlist={waitlist} />)}
          </ul>
          {help.waitlists.length > WAITLIST_LIMIT && !allWaitlists && <button type="button" onClick={() => setAllWaitlists(true)}
            className="mt-4 min-h-11 rounded-xl border border-primary bg-surface-container-lowest px-6 text-sm font-semibold text-primary hover:bg-primary/10">
            Show all {help.waitlists.length} waiting lists for {place}
          </button>}
        </> : <p className={noteClass}>We have no waiting list for {place} yet.</p>}
        <p className="mt-4"><Link to="/waitlist/" className={linkClass}>Open the waitlist tracker for all areas</Link></p>
      </Section>

      <Section id="rent-help" title="Rent help">
        {help.rentHelp.items.length > 0 ? <>
          <p className={`${noteClass} mb-4`}>Help to pay rent or a deposit, or to stop an eviction.</p>
          <Cards programs={help.rentHelp.items} />
        </> : <p className={noteClass}>We have no local rent help listing for {place} yet. <Call211 />.</p>}
        <DirectoryLinks links={help.rentHelp.links} place={place} />
      </Section>

      <Section id="shelter" title="Shelter">
        {help.shelter.items.length > 0 ? <Cards programs={help.shelter.items} />
          : <p className={noteClass}>We have no local shelter listing for {place} yet. <Call211 />.</p>}
        <DirectoryLinks links={help.shelter.links} place={place} />
      </Section>

      {help.otherCategories.length > 0 && <Section id="more-help" title={`More help in ${place}`}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-5">
          {help.otherCategories.map((group) => <div key={group.category}>
            <h3 className="font-headline font-bold text-on-surface mb-2">{group.label}</h3>
            <ul className="space-y-1.5">
              {group.items.map((program) => <ProgramLine key={program.id} program={program} />)}
            </ul>
            <DirectoryLinks links={[group.link]} place={place} />
          </div>)}
        </div>
      </Section>}

      {help.properties.length > 0 && <Section id="properties" title={`Affordable apartments in ${place}`}>
        <ul className="space-y-1.5">
          {help.properties.map((property) => <li key={property.id} className="text-sm text-on-surface-variant [overflow-wrap:anywhere]">
            <Link to={affordablePropertyPath(property)} className="font-semibold text-primary hover:underline">{property.name}</Link>
            {` · ${property.city} · ${checkedText(property.last_verified)}`}
          </li>)}
        </ul>
        <p className="mt-4"><Link to="/affordable-housing/" className={linkClass}>
          Open the affordable apartment list for all areas
        </Link></p>
      </Section>}

      {help.statewide.length > 0 && <Section id="statewide" title={`Help for every ${stateName} county`}>
        <p className={`${noteClass} mb-3`}>These programs serve all of {stateName}, so they also serve {place}.</p>
        <ul className="space-y-1.5">
          {help.statewide.map((program) => <ProgramLine key={program.id} program={program} showCategory />)}
        </ul>
        <p className="mt-4"><Link to={directoryUrl({ query: '', need: 'all', area: { state: page.state, county: page.county }, household: null, sort: 'relevance', invalidLink: false })} className={linkClass}>
          See every listing that serves {place}
        </Link></p>
      </Section>}

      <Section id="nearby" title="Nearby counties">
        <ul className="flex flex-wrap gap-x-6 gap-y-2">
          {neighbours.map((neighbour) => <li key={neighbour.path}>
            <Link to={`${neighbour.path}/`} className={linkClass}>{countyLabel(neighbour, page.state)}</Link>
          </li>)}
          <li><Link to={`${OREGON_INDEX_PATH}/`} className={linkClass}>All Oregon counties</Link></li>
        </ul>
      </Section>
    </div>
  </div>
  </>;
}

function OregonIndex() {
  const { programs } = usePrograms();
  const { waitlists } = useWaitlists();
  const counts = countyCounts(OREGON_COUNTY_PAGES, programs, waitlists);
  const statewide = programs.filter((program) => isStatewideProgram(program, 'OR')).length;
  const otherStates = COUNTY_PAGES.filter((page) => page.state !== 'OR');

  return <div className="bg-surface min-h-[calc(100vh-80px)]">
    <PageHeader heading={OREGON_INDEX_TEXT.heading}>
      <p>
        Choose your county. Each county page shows who to call first, housing waiting lists, rent help and shelter.
      </p>
    </PageHeader>

    <div className="max-w-6xl mx-auto px-5 sm:px-6 lg:px-12 py-5 lg:py-6">
      <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {counts.map(({ page, resources, openWaitlists }) => <li key={page.path}>
          <Link to={`${page.path}/`} className={`${rowClass} block hover:border-primary/40`}>
            <span className="block font-headline font-bold text-on-surface">{countyLabel(page)}</span>
            <span className="block text-sm text-on-surface-variant">
              {resources > 0 ? plural(resources, 'local resource', 'local resources') : 'No local listing yet'}
              {openWaitlists > 0 && ` · ${plural(openWaitlists, 'open waiting list', 'open waiting lists')}`}
            </span>
          </Link>
        </li>)}
      </ul>

      <div className="mt-6 space-y-2 text-sm text-on-surface-variant">
        {statewide > 0 && <p>
          {plural(statewide, 'more resource serves', 'more resources serve')} every Oregon county.{' '}
          <Link to="/resources/?area=OR" className={linkClass}>See all Oregon resources</Link>
        </p>}
        {otherStates.map((page) => <p key={page.path}>
          We also have a page for{' '}
          <Link to={`${page.path}/`} className={linkClass}>{countyLabel(page, 'OR')}</Link>.
        </p>)}
      </div>
    </div>
  </div>;
}
