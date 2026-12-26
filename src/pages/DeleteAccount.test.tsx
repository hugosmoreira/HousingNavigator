import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ session: { user: { id: 'someone' } } as { user: { id: string } } | null }));
vi.mock('../auth/PublicAuthContext', () => ({ usePublicAuth: () => auth }));

import DeleteAccount from './DeleteAccount';
import Privacy from './Privacy';
import DeleteAccountPanel from './dashboard/DeleteAccountPanel';
import { analyticsPageForPath } from '../lib/analytics';
import { CONTACT_EMAIL } from '../lib/contact';
import { INDEXABLE_PAGE_METADATA, resolvePageMetadata } from '../lib/pageMetadata';
import {
  ACCOUNT_DELETED_HASH,
  DELETE_ACCOUNT_PATH,
  DELETE_CONFIRMATION_WORD,
} from '../services/accountDeletion';

const render = (node: React.ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
const plain = (html: string) =>
  html.replace(/<[^>]*>/g, ' ').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
const linksOf = (html: string) =>
  [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map(([, href]) => href.replace(/&amp;/g, '&'));

const html = render(<DeleteAccount />);
const text = plain(html);
const links = linksOf(html);
const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

describe('page that says how to delete an account', () => {
  it('has one heading that names the page and the product', () => {
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>Delete your Housing Navigator account<\/h1>/);
    expect(text).toContain('the Housing Navigator app for iPhone and Android');
  });

  it('gives three ways: the app, the website and email', () => {
    expect(text).toContain('In the app');
    expect(text).toContain('Go to Account.');
    expect(text).toContain('Choose "Delete my account" and confirm.');
    expect(text).toContain('On this website');
    expect(links).toEqual(expect.arrayContaining(['/login', '/dashboard']));
    expect(text).toContain('By email');
    const mail = links.find((href) => href.startsWith(`mailto:${CONTACT_EMAIL}?subject=`));
    expect(mail).toBeDefined();
    expect(decodeURIComponent(mail ?? '')).toContain('Delete my Housing Navigator account');
  });

  it('asks for nothing but the request itself', () => {
    expect(text).toContain('you do not have to give a reason');
    expect(text).toContain('We do not need any other information.');
    expect(html).not.toMatch(/<form|<input|<textarea/);
  });

  it('uses the words the dashboard uses', () => {
    const panel = plain(render(<DeleteAccountPanel />));
    expect(panel).toContain('Delete my account');
    expect(text).toContain(`Choose "Delete my account", type ${DELETE_CONFIRMATION_WORD} and confirm.`);
    expect(source('src/pages/dashboard/DeleteAccountPanel.tsx')).toContain(
      'To confirm, type {DELETE_CONFIRMATION_WORD} in capital letters',
    );
  });

  it('says how long it takes and that it cannot be undone', () => {
    expect(text).toContain('In the app and on the website: at once.');
    expect(text).toContain('We delete the account within 30 days');
    expect(text).toContain('It cannot be undone.');
  });

  it('lists what is deleted, matching the tables the account owns', () => {
    for (const item of [
      'your email address, your password and your sign-in',
      'Your name and your home county, if you gave them.',
      'Your saved resources.',
      'The waitlists you follow.',
      'Your notification history.',
      'Your notification settings.',
    ]) {
      expect(text).toContain(item);
    }
    // The four tables, by the names the migration gives them.
    const migration = source('supabase/migrations/0004_public_users.sql');
    for (const table of ['profiles', 'saved_resources', 'waitlist_alerts', 'notification_events']) {
      expect(migration).toContain(`create table if not exists public.${table} (`);
    }
  });

  it('is honest about what is kept', () => {
    expect(text).toContain('Daily totals of how the site is used.');
    expect(text).toContain('It was never linked to you');
    expect(text).toContain('Emails you sent us.');
    expect(text).toContain('A record of an administrator action.');
    expect(text).toContain('Backups.');
    expect(text).not.toMatch(/guarantee|immediately and permanently|all (of )?your data/i);
    // The record that is kept exists, and holds what the page says it holds.
    expect(source('supabase/migrations/0018_admin_user_management.sql')).toMatch(/target_email\s+text not null/);
  });

  it('says a person can remove one thing without deleting the account', () => {
    expect(text).toContain('remove a saved resource, stop following a waitlist, or turn off email alerts');
    expect(links).toEqual(expect.arrayContaining(['/contact/', '/privacy/']));
  });

  it('shows "your account is deleted" only after the page has loaded', () => {
    // The built page must be the same for everyone; the notice is added in
    // the browser when the address ends in the mark the dashboard writes.
    expect(text).not.toContain('Your account is deleted.');
    expect(source('src/pages/DeleteAccount.tsx')).toContain(`const DELETED_HASH = '${ACCOUNT_DELETED_HASH}';`);
    expect(source('src/pages/DeleteAccount.tsx')).toContain('window.location.hash === DELETED_HASH');
  });

  it('is a public page: it has a title, a route, a place in the sitemap, and no visit counting', () => {
    expect(DELETE_ACCOUNT_PATH).toBe('/delete-account/');
    const metadata = resolvePageMetadata(DELETE_ACCOUNT_PATH);
    expect(metadata.title).toBe('Delete your account | Housing Navigator');
    expect(metadata.index).toBe(true);
    expect(Object.keys(INDEXABLE_PAGE_METADATA)).toContain('/delete-account');
    expect(source('public/sitemap.xml')).toContain('<loc>https://housingnavigator.us/delete-account/</loc>');
    expect(source('src/AppRoutes.tsx')).toContain('<Route path="delete-account"');
    // Account pages are not counted (privacy page: "not sent from account … pages").
    expect(analyticsPageForPath(DELETE_ACCOUNT_PATH)).toBeNull();
  });

  it('is linked from the privacy page', () => {
    const privacy = render(<Privacy />);
    expect(linksOf(privacy)).toContain('/delete-account/');
    expect(plain(privacy)).toContain('You can delete your account at any time');
  });
});

describe('delete panel on the dashboard', () => {
  it('starts closed: one button, no form, nothing typed', () => {
    auth.session = { user: { id: 'someone' } };
    const panel = render(<DeleteAccountPanel />);
    expect(panel).not.toMatch(/<form|<input/);
    expect(panel.match(/<button/g)).toHaveLength(1);
    expect(plain(panel)).toContain('It cannot be undone.');
    expect(linksOf(panel)).toContain('/delete-account/');
  });

  it('cannot be started without a session', () => {
    auth.session = null;
    expect(render(<DeleteAccountPanel />)).toMatch(/<button[^>]*disabled=""/);
    auth.session = { user: { id: 'someone' } };
  });

  it('is the last panel of the dashboard', () => {
    const dashboard = source('src/pages/Dashboard.tsx');
    expect(dashboard.lastIndexOf('<DeleteAccountPanel />')).toBeGreaterThan(
      dashboard.lastIndexOf('<NotificationSettingsPanel />'),
    );
  });
});
