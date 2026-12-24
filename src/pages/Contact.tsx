import { AlertCircle, ListChecks, Mail } from 'lucide-react';
import PhoneLink from '../components/PhoneLink';
import { CONTACT_EMAIL, contactMailto } from '../lib/contact';

const REASONS: string[] = [
  'A listing is wrong or out of date.',
  'We are missing a program or a waiting list.',
  'You work at an organization and want to check your listing.',
  'You had a problem using the site, such as with a screen reader or on your phone.',
];

const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

export default function Contact() {
  return (
    <div className="bg-surface min-h-screen py-16">
      <div className="max-w-3xl mx-auto px-6 lg:px-12">
        <header className="mb-12">
          <p className="text-sm font-semibold uppercase tracking-wider text-primary mb-3">
            Contact
          </p>
          <h1 className="text-4xl lg:text-[2.75rem] font-headline font-bold text-on-surface mb-4 tracking-tight">
            Contact Housing Navigator
          </h1>
          <p className="text-lg text-on-surface-variant font-body leading-relaxed">
            Tell us when something on this site is wrong or missing. You can
            reach us by email.
          </p>
        </header>

        <Section icon={<ListChecks className="w-5 h-5" />} title="What to write to us about">
          <ul className="list-disc space-y-2 pl-5">
            {REASONS.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </Section>

        <Section icon={<AlertCircle className="w-5 h-5" />} title="What we cannot do">
          <p>
            We are not a housing provider. We cannot take applications. We
            cannot check your place on a waiting list.
          </p>
          <p>To apply, contact the provider shown on the listing.</p>
          <p>
            For urgent help, call{' '}
            <PhoneLink
              phone="211"
              className={`inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-2 hover:text-primary-dim ${FOCUS_RING}`}
            >
              211
            </PhoneLink>
            .
          </p>
        </Section>

        <Section icon={<Mail className="w-5 h-5" />} title="Email us">
          <p>
            Our email address is{' '}
            <a
              href={contactMailto()}
              className={`inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-2 [overflow-wrap:anywhere] hover:text-primary-dim ${FOCUS_RING}`}
            >
              {CONTACT_EMAIL}
            </a>
          </p>
          <p>
            <a
              href={contactMailto({ subject: 'Message for Housing Navigator' })}
              className={`inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-primary px-6 py-3 text-base font-semibold text-on-primary hover:bg-primary-dim transition-colors ${FOCUS_RING}`}
            >
              <Mail className="w-5 h-5" aria-hidden="true" /> Email us
            </a>
          </p>
          <p>
            We read every message. We try to fix reported errors within a few
            days.
          </p>
          <p className="font-semibold text-on-surface">
            Please do not send Social Security numbers or other private
            documents.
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
