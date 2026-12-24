import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { describePublicPages, PUBLICATION_LABELS, type PublicPagesText } from '../publicPages';
import {
  checkPublicPages, recheckPublicPagesIfOlderThan, usePublicPages, watchPublicPages,
} from '../publicPagesStore';

const TONE: Record<PublicPagesText['tone'], { bar: string; dot: string }> = {
  ok: { bar: 'border-surface-container-highest bg-surface-container-lowest', dot: 'bg-green-500' },
  info: { bar: 'border-surface-container-highest bg-surface-container-lowest', dot: 'bg-amber-500' },
  warn: { bar: 'border-yellow-200 bg-yellow-50 text-yellow-900', dot: 'bg-red-500' },
};

/**
 * The one place that shows whether the public pages match the saved data.
 * AdminLayout renders it on every admin screen. All state lives in
 * publicPagesStore.ts.
 */
export default function PublicPagesStatusBar() {
  const { status, error, busy } = usePublicPages();
  const { pathname } = useLocation();
  useEffect(() => watchPublicPages(), []);
  useEffect(() => { recheckPublicPagesIfOlderThan(60_000); }, [pathname]);

  const pages = status?.pages ?? null;
  let text: PublicPagesText;
  if (error) {
    text = { tone: 'warn', title: 'The public pages could not be checked.', detail: error, note: '' };
  } else if (!status) {
    text = { tone: 'info', title: 'Checking the public pages…', detail: '', note: '' };
  } else if (pages) {
    text = describePublicPages(pages, status.configured);
  } else {
    // Before migration 0033 is applied: the earlier status, resource pages only.
    text = {
      tone: status.state === 'live' ? 'ok' : status.state === 'publishing' ? 'info' : 'warn',
      title: PUBLICATION_LABELS[status.state] + ' — ' + status.message,
      detail: status.state === 'live' ? '' : status.changed_count + ' resource pages awaiting confirmation' +
        (status.removed_count ? '; ' + status.removed_count + ' old pages awaiting removal' : '') +
        '. Waitlist and property pages are not checked yet.',
      note: '',
    };
  }
  const building = pages ? pages.state === 'requested' || pages.rebuild_running : status?.state === 'publishing';
  const retry = Boolean(error) || (pages ? pages.state === 'attention' : status?.state === 'needs_attention');
  const tone = TONE[text.tone];

  return (
    <section aria-label="Public website status" className={'border-b px-6 py-3 lg:px-10 ' + tone.bar}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 basis-80 text-sm">
          <p role="status" className="font-semibold">
            <span aria-hidden="true" className={'mr-2 inline-block h-2 w-2 rounded-full align-middle ' + tone.dot} />
            {text.title}
          </p>
          {text.detail && <p className="mt-1">{text.detail}</p>}
          {/* Small print: only while something is pending, or until the nightly check has run once. */}
          {text.note && (text.tone !== 'ok' || !pages?.schedule_last_run_at) && (
            <p className="mt-1 text-xs opacity-80">{text.note}</p>
          )}
          {status?.configured === false && pages?.reason !== 'changes_waiting' && (
            <p className="mt-1 text-xs opacity-80">
              Refresh is unavailable here. Use the production admin site, or check the server build-hook configuration.
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => void checkPublicPages()}
            className="rounded-full border border-outline-variant px-3 py-1.5 text-sm font-semibold disabled:opacity-50">
            {busy ? 'Checking…' : 'Check status'}
          </button>
          <button type="button" disabled={busy || building || status?.configured === false}
            onClick={() => void checkPublicPages('refresh')}
            className="rounded-full bg-primary px-3 py-1.5 text-sm font-semibold text-on-primary disabled:opacity-50">
            {retry ? 'Retry refresh' : 'Refresh public pages'}
          </button>
        </div>
      </div>
    </section>
  );
}
