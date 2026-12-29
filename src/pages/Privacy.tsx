import { Shield, Database, Cookie, KeyRound, Mail } from 'lucide-react';
import { Link } from 'react-router-dom';
import { CONTACT_PATH } from '../lib/contact';

const LAST_UPDATED = 'December 2026';

export default function Privacy() {
  return (
    <div className="bg-surface min-h-screen py-16">
      <div className="max-w-3xl mx-auto px-6 lg:px-12">
        <header className="mb-12">
          <p className="text-sm font-semibold uppercase tracking-wider text-primary mb-3">
            Privacy
          </p>
          <h1 className="text-4xl lg:text-[2.75rem] font-headline font-bold text-on-surface mb-4 tracking-tight">
            How we handle your information
          </h1>
          <p className="text-lg text-on-surface-variant font-body leading-relaxed">
            Housing Navigator is a public directory. We try to collect as little
            personal information as possible — and to be honest about what we do
            collect.
          </p>
          <p className="text-sm text-on-surface-variant mt-4">
            Last updated · {LAST_UPDATED}
          </p>
        </header>

        <Section icon={<Database className="w-5 h-5" />} title="What we collect">
          <p>
            Browsing the public directory does not require an account. We do not
            ask for your name, address, income, or household details to view
            resources or waitlists.
          </p>
          <p>
            If you create an account, Supabase stores your email, login data,
            optional display name and home county, saved resources, waitlist
            follows, and notification preferences. If you contact us, we keep
            the message and contact information you choose to share so we can
            reply and follow up.
          </p>
        </Section>

        <Section
          icon={<Cookie className="w-5 h-5" />}
          title="Analytics and cookies"
        >
          <p>
            If you sign in, your browser stores a login session so you stay
            signed in, even after you close the window, until you choose Sign
            out. On a shared or public computer, always sign out when you are
            done. Directory filters live in the page address and are not saved
            between visits.
          </p>
          <p>
            We use PostHog in cookieless mode to count visits to a short list of
            public pages. Page-view events do not include full URLs, search
            terms, form values, or resource or waitlist selections, and are not
            sent from account, dashboard, or admin pages. On the map, we also
            count how often each City-financed building is opened — the
            building only, never your search, filters, or map position — so
            we know which buildings to check next. Automatic click
            tracking, user profiles, session replay, heatmaps, and vendor error
            capture are disabled. If the app crashes, we send only a coarse
            error category and page group — never the error message, stack
            trace, full URL, form value, or account information. The browser's
            Do Not Track setting is respected.
          </p>
          <p>
            We also keep our own daily totals: how many times a page or a
            listing was opened, how many times a phone number or a link to a
            provider's website was used, and how many times a list was
            filtered by a county. Each total is one number for one day. It is
            not linked to you: we store no account, no IP address, no time of
            day and no search text with it. A browser that sends Do Not Track
            or Global Privacy Control is not counted.
          </p>
          <p>
            Cloudflare Turnstile helps protect sign-in, signup, password reset,
            and admin login from automated abuse. Cloudflare processes browser,
            device, and network signals needed to decide whether a request is
            likely human; Housing Navigator receives a short-lived verification
            token rather than a traditional puzzle response.
          </p>
        </Section>

        <Section
          icon={<KeyRound className="w-5 h-5" />}
          title="Accounts and authentication"
        >
          <p>
            Public accounts and the volunteer admin area use Supabase Auth.
            Passwords are handled by Supabase rather than stored in the Housing
            Navigator application database. Admin tools require both a valid
            account and membership in our admin allowlist.
          </p>
          <p>
            You can browse the public directory without an account. An account
            is needed only for personal features such as saving resources,
            following waitlists, and managing notifications.
          </p>
          <p>
            You can delete your account at any time: in the app, in your
            dashboard on this website, or by email.{' '}
            <Link className="text-primary font-semibold hover:underline" to="/delete-account/">
              Delete your account
            </Link>{' '}
            says how, what is deleted and what is kept.
          </p>
        </Section>

        <Section
          icon={<Shield className="w-5 h-5" />}
          title="Resource accuracy"
        >
          <p>
            The directory is maintained by volunteers and partner organizations.
            Information about programs, waitlists, eligibility, and openings
            changes frequently. We label each entry with a "last verified" date
            so you can see how fresh it is.
          </p>
          <p>
            Listing a program on Housing Navigator does not guarantee
            availability, eligibility, or funding. Always confirm directly with
            the agency before relying on a service.
          </p>
        </Section>

        <Section icon={<Mail className="w-5 h-5" />} title="Contact">
          <p>
            Questions about how we handle information, requests to remove your
            email from our records, or anything else — write to us using
            the email address on the{' '}
            <Link className="text-primary font-semibold hover:underline" to={CONTACT_PATH}>
              Contact
            </Link>{' '}
            page.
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
        <span className="w-9 h-9 rounded-xl bg-secondary-container/50 text-tertiary-dim flex items-center justify-center">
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
