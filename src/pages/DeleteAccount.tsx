import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, Database, ListChecks, Mail, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { CONTACT_PATH, contactMailto } from '../lib/contact';

const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';
const linkClass =
  `font-semibold text-primary underline underline-offset-2 hover:text-primary-dim ${FOCUS_RING}`;

/** Written by the dashboard after a delete; see services/accountDeletion.ts. */
const DELETED_HASH = '#deleted';

/**
 * How to delete a Housing Navigator account, what is deleted and what is
 * kept. The app stores (Apple, Google Play) ask for this page at a public
 * address, so it must be readable without an account and without the app.
 */
export default function DeleteAccount() {
  // Read after the first render, so the page a search engine or a store
  // reviewer loads is the same as the one built ahead of time.
  const [justDeleted, setJustDeleted] = useState(false);
  useEffect(() => {
    if (window.location.hash === DELETED_HASH) setJustDeleted(true);
  }, []);

  return (
    <div className="bg-surface min-h-screen py-16">
      <div className="max-w-3xl mx-auto px-6 lg:px-12">
        {justDeleted && (
          <div
            role="status"
            className="mb-8 flex items-start gap-3 rounded-2xl border border-primary/30 bg-primary/5 p-5 text-on-surface"
          >
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            <p className="leading-relaxed">
              <span className="font-semibold">Your account is deleted.</span>{' '}
              You are signed out. You can still search the directory without an account.
            </p>
          </div>
        )}

        <header className="mb-12">
          <p className="text-sm font-semibold uppercase tracking-wider text-primary mb-3">
            Your account
          </p>
          <h1 className="text-4xl lg:text-[2.75rem] font-headline font-bold text-on-surface mb-4 tracking-tight">
            Delete your Housing Navigator account
          </h1>
          <p className="text-lg text-on-surface-variant font-body leading-relaxed">
            You can delete your account at any time. It is free and you do not
            have to give a reason. This page is for the Housing Navigator
            website and the Housing Navigator app for iPhone and Android.
          </p>
        </header>

        <Section icon={<ListChecks className="w-5 h-5" />} title="Three ways to delete your account">
          <h3 className="font-semibold text-on-surface">In the app</h3>
          <ol className="list-decimal space-y-2 pl-5">
            <li>Open the Housing Navigator app and sign in.</li>
            <li>Go to Account.</li>
            <li>Choose "Delete my account" and confirm.</li>
          </ol>

          <h3 className="font-semibold text-on-surface pt-2">On this website</h3>
          <ol className="list-decimal space-y-2 pl-5">
            <li>
              <Link to="/login" className={linkClass}>Sign in</Link> and open your{' '}
              <Link to="/dashboard" className={linkClass}>dashboard</Link>.
            </li>
            <li>Go to the bottom of the page.</li>
            <li>Choose "Delete my account", type DELETE and confirm.</li>
          </ol>

          <h3 className="font-semibold text-on-surface pt-2">By email</h3>
          <p>
            If you cannot sign in,{' '}
            <a
              href={contactMailto({
                subject: 'Delete my Housing Navigator account',
                body: 'Please delete my Housing Navigator account.\n\nI am writing from the email address of the account.\n',
              })}
              className={linkClass}
            >
              send us an email
            </a>{' '}
            from the email address of your account. Write that you want the
            account deleted. We do not need any other information.
          </p>
        </Section>

        <Section icon={<Clock className="w-5 h-5" />} title="How long it takes">
          <ul className="list-disc space-y-2 pl-5">
            <li>In the app and on the website: at once.</li>
            <li>
              By email: a person does it by hand. We delete the account within
              30 days and we answer your email when it is done.
            </li>
          </ul>
          <p>
            It cannot be undone. If you want an account again later, you can
            make a new one with the same email address.
          </p>
        </Section>

        <Section icon={<Trash2 className="w-5 h-5" />} title="What is deleted">
          <ul className="list-disc space-y-2 pl-5">
            <li>Your account: your email address, your password and your sign-in.</li>
            <li>Your name and your home county, if you gave them.</li>
            <li>Your saved resources.</li>
            <li>The waitlists you follow. You get no more alert emails.</li>
            <li>Your notification history.</li>
            <li>Your notification settings.</li>
          </ul>
        </Section>

        <Section icon={<Database className="w-5 h-5" />} title="What is kept">
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <span className="font-semibold text-on-surface">Daily totals of how the site is used.</span>{' '}
              Each total is one number for one day, such as how many times a
              page was opened. It was never linked to you, so it cannot be
              linked to you now.
            </li>
            <li>
              <span className="font-semibold text-on-surface">Emails you sent us.</span>{' '}
              They stay in our mailbox so we can answer. Ask us to delete them
              and we do.
            </li>
            <li>
              <span className="font-semibold text-on-surface">A record of an administrator action.</span>{' '}
              If an administrator ever invited or blocked your account, a
              short note of that action stays, with the email address of the
              account. We keep it to protect the site from misuse. Most
              accounts have no such record.
            </li>
            <li>
              <span className="font-semibold text-on-surface">Backups.</span>{' '}
              The company that hosts our database may hold backup copies for a
              short time. They are removed on its own schedule.
            </li>
          </ul>
          <p>
            The public listings are not yours or ours to delete: they describe
            organizations and programs, not people.
          </p>
        </Section>

        <Section icon={<Mail className="w-5 h-5" />} title="Delete only part of it, or ask a question">
          <p>
            You do not have to delete the account to remove one thing. In your
            dashboard you can remove a saved resource, stop following a
            waitlist, or turn off email alerts.
          </p>
          <p>
            Questions? Use the email address on the{' '}
            <Link to={CONTACT_PATH} className={linkClass}>Contact</Link> page. Our{' '}
            <Link to="/privacy/" className={linkClass}>privacy policy</Link>{' '}
            says what we collect.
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
