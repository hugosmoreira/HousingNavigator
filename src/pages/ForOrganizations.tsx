import { Building2, CalendarCheck, ListChecks, Mail, Printer, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { CONTACT_PATH, contactMailto } from '../lib/contact';
import { OREGON_INDEX_PATH } from '../data/countyPages';

const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';
const linkClass =
  `font-semibold text-primary underline underline-offset-2 hover:text-primary-dim ${FOCUS_RING}`;

/**
 * For staff of housing authorities, community agencies, libraries and other
 * organizations: what the site is, how to check and correct a listing, and
 * how to use it with the people they serve. It makes no claim the site
 * cannot keep: dates are "checked against the source", never more.
 */
export default function ForOrganizations() {
  return (
    <div className="bg-surface min-h-screen py-16">
      <div className="max-w-3xl mx-auto px-6 lg:px-12">
        <header className="mb-12">
          <p className="text-sm font-semibold uppercase tracking-wider text-primary mb-3">
            For organizations
          </p>
          <h1 className="text-4xl lg:text-[2.75rem] font-headline font-bold text-on-surface mb-4 tracking-tight">
            For housing and service organizations
          </h1>
          <p className="text-lg text-on-surface-variant font-body leading-relaxed">
            Housing Navigator is a free public directory of housing help in
            Oregon and Washington. This page is for staff. It explains how to
            check your listing and how to use the site with the people you
            serve.
          </p>
        </header>

        <Section icon={<Building2 className="w-5 h-5" />} title="What this site is">
          <ul className="list-disc space-y-2 pl-5">
            <li>A list of rent help, shelter, legal aid and other housing resources.</li>
            <li>A list of housing waiting lists that shows which ones are open now.</li>
            <li>A list of affordable apartment buildings.</li>
            <li>
              A page for every Oregon county, and for Clark County, Washington.{' '}
              <Link to={`${OREGON_INDEX_PATH}/`} className={linkClass}>See the county pages</Link>.
            </li>
          </ul>
          <p>
            Anyone can search without an account. It costs nothing to use, and
            it costs nothing to be listed.
          </p>
          <p>
            We are not a housing provider and we are not a government agency.
            We do not take applications. We send people to you.
          </p>
        </Section>

        <Section icon={<ListChecks className="w-5 h-5" />} title="Check your listing">
          <ol className="list-decimal space-y-2 pl-5">
            <li>
              Find your organization in{' '}
              <Link to="/resources/" className={linkClass}>resources</Link>,{' '}
              <Link to="/waitlist/" className={linkClass}>waiting lists</Link> or{' '}
              <Link to="/affordable-housing/" className={linkClass}>affordable housing</Link>.
            </li>
            <li>Open the listing. Read the phone number, the address, who can get help, and the status.</li>
            <li>
              If something is wrong, use the link "Something wrong or out of
              date? Tell us." on the listing. It opens an email to us with the
              listing already named.
            </li>
          </ol>
          <p>We read every message. We try to fix reported errors within a few days.</p>
          <p>
            If your program or waiting list is missing,{' '}
            <a href={contactMailto({ subject: 'A listing to add to Housing Navigator' })} className={linkClass}>
              send us an email
            </a>{' '}
            with a link to your own page about it.
          </p>
        </Section>

        <Section icon={<CalendarCheck className="w-5 h-5" />} title="How we keep listings current">
          <p>
            Every listing comes from a public source, most often your own
            website. The listing links to that source and shows the date we
            last checked the listing against it.
          </p>
          <ul className="list-disc space-y-2 pl-5">
            <li>We read the page of each waiting list about once a day.</li>
            <li>We read the page of each resource every two weeks or every month.</li>
            <li>Some websites block automatic reading. Those listings can be older. The date on the listing tells you.</li>
            <li>When a page seems to say something new, a person reviews the change before we publish it.</li>
          </ul>
          <p>
            This has limits. A date shows when we last checked, not that a
            program has funds or openings today. We ask every visitor to
            confirm with you before they apply.
          </p>
          <p>
            The fastest way to keep a waiting list correct is to tell us when
            it opens or closes. One short email is enough.
          </p>
        </Section>

        <Section icon={<Printer className="w-5 h-5" />} title="Use it with the people you serve">
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <span className="font-semibold text-on-surface">Share your county page.</span>{' '}
              It shows who to call first, waiting lists, rent help and shelter for one county.
            </li>
            <li>
              <span className="font-semibold text-on-surface">Print a county sheet.</span>{' '}
              Open a county page and choose "Print a one-page sheet". The sheet
              shows the day it was printed. You can also save it as a PDF.
            </li>
            <li>
              <span className="font-semibold text-on-surface">Tell people about waitlist alerts.</span>{' '}
              With a free account, a person can follow a waiting list and get
              an email when it opens.
            </li>
          </ul>
        </Section>

        <Section icon={<ShieldCheck className="w-5 h-5" />} title="What we do with information">
          <p>
            We publish only public information about organizations and
            programs. We do not collect information about the people you
            serve. We do not sell data.
          </p>
          <p>
            Read more in our <Link to="/privacy/" className={linkClass}>privacy policy</Link>.
          </p>
        </Section>

        <Section icon={<Mail className="w-5 h-5" />} title="Talk to us">
          <p>
            Do you have a correction, a question, or an idea that would make
            this more useful for your staff? We want to hear it.
          </p>
          <p>
            <Link
              to={CONTACT_PATH}
              className={`inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-primary px-6 py-3 text-base font-semibold text-on-primary hover:bg-primary-dim transition-colors ${FOCUS_RING}`}
            >
              <Mail className="w-5 h-5" aria-hidden="true" /> Contact us
            </Link>
          </p>
        </Section>
      </div>
    </div>
  );
}

function Section({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-6 bg-surface-container-lowest border border-surface-container-highest rounded-2xl p-8 lg:p-10">
      <div className="flex items-center gap-3 mb-4">
        <span className="w-9 h-9 rounded-xl bg-secondary-container/50 text-tertiary-dim flex items-center justify-center" aria-hidden="true">
          {icon}
        </span>
        <h2 className="text-xl font-headline font-bold text-on-surface tracking-tight">
          {title}
        </h2>
      </div>
      <div className="space-y-4 text-on-surface-variant leading-relaxed">
        {children}
      </div>
    </section>
  );
}
