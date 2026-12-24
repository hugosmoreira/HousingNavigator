import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicationStatus } from '../lib/resourcePublication';
import type { PublicPagesStatus } from '../lib/publicPageFreshness';
import {
  describePublicPages, nextPublicPagesCheck, resourcePageLabel, savedNote,
} from './publicPages';

const api = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock('./resourcePublication', () => ({ checkResourcePublication: api.check }));

const pages = (patch: Partial<PublicPagesStatus> = {}): PublicPagesStatus => ({
  state: 'up_to_date', reason: 'current', waiting_since: null, waiting_count: 0, sources: [],
  requested_at: null, request_source: null, more_changes: false, rebuild_running: false,
  deployed_at: '2026-12-24T10:23:00Z', auto_refresh_at: null, auto_refresh_in_ms: null,
  schedule_last_run_at: '2026-12-24T10:23:00Z', schedule_ready: true, ...patch,
});
const status = (patch: Partial<PublicationStatus> = {}): PublicationStatus => ({
  state: 'live', message: 'Published resource content matches the deployed pages and sitemap.',
  resources: { one: 'live', two: 'needs_attention' }, changed_count: 0, removed_count: 0,
  requested_at: null, configured: true, pages: pages(), ...patch,
});
const waiting = pages({
  state: 'waiting', reason: 'changes_waiting', waiting_since: '2026-12-24T17:35:00Z', waiting_count: 2,
  sources: ['waitlists'], auto_refresh_at: '2026-12-24T18:06:00Z', auto_refresh_in_ms: 360_000,
});
const requested = pages({ state: 'requested', reason: 'building', requested_at: '2026-12-24T17:58:00Z', request_source: 'admin' });
const format = (iso: string) => '<' + iso.slice(11, 16) + '>';

describe('words for the public page status', () => {
  it('uses the three plain sentences the admin was promised', () => {
    expect(describePublicPages(pages(), true, format)).toMatchObject({ tone: 'ok', title: 'Public pages are up to date.', detail: 'Last rebuilt: <10:23>.' });
    const waitingText = describePublicPages(waiting, true, format);
    expect(waitingText.title).toBe('Changes are waiting for the next refresh (since <17:35>).');
    expect(waitingText.detail).toContain('starts by itself at about <18:06>');
    expect(waitingText.detail).toContain('every night');
    expect(describePublicPages(requested, true, format).title).toBe('Refresh requested at <17:58>.');
  });
  it('says so when a rebuild of pages that already match is running', () => {
    const text = describePublicPages(pages({ rebuild_running: true, requested_at: '2026-12-24T17:58:00Z' }), true, format);
    expect(text).toMatchObject({ tone: 'ok', detail: 'Last rebuilt: <10:23>. A rebuild requested at <17:58> is running.' });
  });
  it('says so when newer changes wait behind a running build', () => {
    expect(describePublicPages({ ...requested, more_changes: true }, true, format).detail).toContain('go out with the next refresh');
    expect(describePublicPages(requested, true, format).detail).not.toContain('next refresh');
  });
  it('turns a build that did not arrive into a clear warning with the next step', () => {
    const missing = describePublicPages(pages({ state: 'attention', reason: 'build_missing', requested_at: '2026-12-24T17:00:00Z' }), true, format);
    expect(missing.tone).toBe('warn');
    expect(missing.title).toBe('Refresh requested at <17:00>, but the public pages were not rebuilt.');
    expect(missing.detail).toContain('The build probably failed.');
    expect(missing.detail).toContain('Your data is saved.');
    expect(missing.detail).toContain('Netlify');
  });
  it('has a warning for every other problem', () => {
    const titles = (['start_failed', 'built_but_differs', 'waiting_too_long', 'build_too_old', 'no_evidence'] as const)
      .map(reason => describePublicPages(pages({ state: 'attention', reason, requested_at: '2026-12-24T17:00:00Z', waiting_since: '2026-12-22T09:00:00Z' }), true, format));
    expect(titles.every(text => text.tone === 'warn' && text.title && text.detail)).toBe(true);
    expect(titles[0].title).toBe('The refresh could not start (<17:00>).');
    expect(titles[2].title).toBe('Changes have been waiting since <09:00>.');
    expect(titles[3].title).toBe('The public pages were last rebuilt on <10:23>.');
  });
  it('explains waiting changes without a start time, and on a site that cannot refresh', () => {
    expect(describePublicPages({ ...waiting, waiting_since: null }, true, format).title).toBe('Changes are waiting for the next refresh.');
    expect(describePublicPages(waiting, false, format).detail).toBe('A refresh can only start from the live admin site.');
    expect(describePublicPages({ ...waiting, auto_refresh_at: null }, true, format).detail).toContain('runs every night');
  });
  it('reports the nightly check and never calls a listing verified', () => {
    expect(describePublicPages(pages(), true, format).note).toBe('Nightly check last ran: <10:23>.');
    expect(describePublicPages(pages({ schedule_last_run_at: null }), true, format).note).toContain('has not run yet');
    expect(describePublicPages(pages({ schedule_ready: false }), true, format).note).toContain('not set up yet');
    const everything = [pages(), waiting, requested].map(p => JSON.stringify(describePublicPages(p, true, format)) + savedNote(p)).join(' ');
    expect(everything.toLowerCase()).not.toContain('verified');
  });
  it('tells the editor what happens after a save', () => {
    expect(savedNote(waiting)).toContain('refresh by themselves');
    expect(savedNote(pages())).toBe('The public pages already match.');
    expect(savedNote(requested)).toContain('A refresh is running.');
    expect(savedNote(pages({ state: 'attention', reason: 'build_missing' }))).toContain('need attention');
  });
  it('labels each resource row', () => {
    expect(resourcePageLabel(status(), 'one')).toBe('Live');
    expect(resourcePageLabel(status(), 'two')).toBe('Needs attention');
    expect(resourcePageLabel(status({ pages: waiting }), 'two')).toBe('Waiting for refresh');
    expect(resourcePageLabel(status({ pages: waiting }), 'one')).toBe('Live');
    expect(resourcePageLabel(status({ pages: null, resources: { two: 'publishing' } }), 'two')).toBe('Publishing');
    expect(resourcePageLabel(status(), 'missing')).toBe('Not confirmed');
    expect(resourcePageLabel(null, 'one')).toBe('Not confirmed');
  });
});

describe('what the open admin site does next', () => {
  it('asks for the automatic refresh only when the server says when, and never in a tight loop', () => {
    expect(nextPublicPagesCheck(status({ pages: waiting }), null)).toEqual({ action: 'auto', delayMs: 360_000 });
    expect(nextPublicPagesCheck(status({ pages: { ...waiting, auto_refresh_in_ms: 0 } }), null)).toEqual({ action: 'auto', delayMs: 5_000 });
    // The database just said no: wait at least two minutes before asking again.
    expect(nextPublicPagesCheck(status({ pages: { ...waiting, auto_refresh_in_ms: 0 } }), 10_000)).toEqual({ action: 'auto', delayMs: 110_000 });
  });
  it('never asks for a build from a preview site, or when a person must decide', () => {
    expect(nextPublicPagesCheck(status({ pages: waiting, configured: false }), null)?.action).toBe('status');
    expect(nextPublicPagesCheck(status({ pages: { ...waiting, auto_refresh_at: null, auto_refresh_in_ms: null } }), null)?.action).toBe('status');
    expect(nextPublicPagesCheck(status({ pages: pages({ state: 'attention', reason: 'build_missing' }) }), null)).toEqual({ action: 'status', delayMs: 600_000 });
  });
  it('watches a running build closely and an idle site slowly', () => {
    expect(nextPublicPagesCheck(status({ pages: requested }), null)).toEqual({ action: 'status', delayMs: 15_000 });
    expect(nextPublicPagesCheck(status(), null)).toEqual({ action: 'status', delayMs: 600_000 });
  });
  it('keeps the earlier behavior before migration 0033', () => {
    expect(nextPublicPagesCheck(status({ pages: null, state: 'publishing' }), null)).toEqual({ action: 'status', delayMs: 15_000 });
    expect(nextPublicPagesCheck(status({ pages: null, state: 'needs_attention' }), null)).toBeNull();
    expect(nextPublicPagesCheck(status({ pages: undefined }), null)).toBeNull();
    expect(nextPublicPagesCheck(null, null)).toBeNull();
  });
});

describe('shared public page store', () => {
  beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); api.check.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });
  const load = () => import('./publicPagesStore');

  it('runs checks one after another and folds repeated status checks into one', async () => {
    const store = await load();
    let release: (value: PublicationStatus) => void = () => undefined;
    api.check.mockImplementationOnce(() => new Promise<PublicationStatus>(resolve => { release = resolve; }));
    api.check.mockResolvedValue(status({ pages: waiting }));
    const first = store.runPublicPagesCheck('refresh');
    const second = store.runPublicPagesCheck('status');
    const third = store.runPublicPagesCheck('status');
    expect(third).toBe(second);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.check).toHaveBeenCalledTimes(1);
    release(status({ pages: requested }));
    expect((await first).pages?.state).toBe('requested');
    expect((await second).pages?.state).toBe('waiting');
    expect(api.check.mock.calls.map(call => call[0])).toEqual(['refresh', 'status']);
  });
  it('asks for the automatic refresh at the time the server gave, only while a status bar is open', async () => {
    const store = await load();
    api.check.mockResolvedValue(status({ pages: waiting }));
    await store.checkPublicPages();
    await vi.advanceTimersByTimeAsync(400_000);
    expect(api.check).toHaveBeenCalledTimes(1); // nothing on screen: no timers

    const stop = store.watchPublicPages();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.check).toHaveBeenCalledTimes(2);
    api.check.mockResolvedValue(status({ pages: requested }));
    await vi.advanceTimersByTimeAsync(359_000);
    expect(api.check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.check).toHaveBeenLastCalledWith('auto');
    // The build is running: status only, every 15 seconds.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.check).toHaveBeenLastCalledWith('status');
    stop();
    const count = api.check.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(api.check).toHaveBeenCalledTimes(count);
  });
  it('a save updates the bar once, even after several writes', async () => {
    const store = await load();
    api.check.mockResolvedValue(status());
    store.publicPagesChanged(); // no status bar yet: nothing to update
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.check).not.toHaveBeenCalled();
    const stop = store.watchPublicPages();
    await vi.advanceTimersByTimeAsync(0);
    store.publicPagesChanged(); store.publicPagesChanged(); store.publicPagesChanged();
    await vi.advanceTimersByTimeAsync(300);
    expect(api.check).toHaveBeenCalledTimes(2);
    stop();
  });
  it('after a resource save it does not start a build when the refresh is coalesced', async () => {
    const store = await load();
    api.check.mockResolvedValue(status({ pages: waiting }));
    expect(await store.refreshAfterResourceSave()).toMatch(/^Resource saved\. The public pages refresh by themselves/);
    expect(api.check.mock.calls.map(call => call[0])).toEqual(['status']);
  });
  it('after a resource save it keeps the immediate refresh before migration 0033', async () => {
    const store = await load();
    api.check.mockResolvedValue(status({ pages: null, message: 'Publishing saved changes.' }));
    expect(await store.refreshAfterResourceSave()).toBe('Resource saved. Publishing saved changes.');
    expect(api.check.mock.calls.map(call => call[0])).toEqual(['status', 'refresh']);
  });
  it('a failed check never tells the admin to save again', async () => {
    const store = await load();
    api.check.mockRejectedValue(new Error('Website refresh could not be confirmed.'));
    expect(await store.refreshAfterResourceSave()).toBe('Resource saved. Needs attention: Website refresh could not be confirmed.');
    expect(await store.checkPublicPages()).toBeNull();
  });
});

describe('public website status bar', () => {
  beforeEach(() => { vi.resetModules(); api.check.mockReset(); });
  async function render(value: PublicationStatus | Error) {
    const store = await import('./publicPagesStore');
    if (value instanceof Error) api.check.mockRejectedValue(value); else api.check.mockResolvedValue(value);
    await store.checkPublicPages();
    const { default: PublicPagesStatusBar } = await import('./components/PublicPagesStatusBar');
    return renderToStaticMarkup(<MemoryRouter><PublicPagesStatusBar /></MemoryRouter>);
  }
  it('shows the state and the manual button', async () => {
    const html = await render(status());
    expect(html).toContain('Public pages are up to date.');
    expect(html).toContain('Refresh public pages');
    expect(html).toContain('Check status');
    expect(html).not.toContain('Nightly check'); // small print only when something is pending
  });
  it('shows waiting changes with the nightly check, and a warning with Retry', async () => {
    const waitingHtml = await render(status({ pages: waiting }));
    expect(waitingHtml).toContain('Changes are waiting for the next refresh (since');
    expect(waitingHtml).toContain('Nightly check last ran');
    const warning = await render(status({ pages: pages({ state: 'attention', reason: 'build_missing', requested_at: '2026-12-24T17:00:00Z' }) }));
    expect(warning).toContain('but the public pages were not rebuilt.');
    expect(warning).toContain('Retry refresh');
    expect(warning).toContain('bg-yellow-50');
  });
  it('disables the button while a build is running', async () => {
    const html = await render(status({ pages: requested }));
    expect(html).toContain('Refresh requested at');
    expect(html).toMatch(/<button type="button" disabled=""[^>]*>Refresh public pages<\/button>/);
  });
  it('keeps working before migration 0033 with the earlier resource-only status', async () => {
    const html = await render(status({ pages: null, state: 'needs_attention', message: 'Saved content is not confirmed on the deployed pages.', changed_count: 2 }));
    expect(html).toContain('Needs attention — Saved content is not confirmed on the deployed pages.');
    expect(html).toContain('2 resource pages awaiting confirmation');
    expect(html).toContain('Retry refresh');
  });
  it('explains a failed check and a site that cannot refresh', async () => {
    expect(await render(new Error('Sign in again to check publication.'))).toContain('Sign in again to check publication.');
    const preview = await render(status({ configured: false }));
    expect(preview).toContain('Refresh is unavailable here.');
  });
});
