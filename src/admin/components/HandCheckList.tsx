import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  handCheckResultMessage,
  loadHandChecks,
  markCheckedByHand,
  type HandCheckItem,
  type HandCheckKind,
} from '../handChecks';
import { checkReasonLabel } from '../../../supabase/functions/_shared/checkFailureReasons.ts';

interface Props {
  kind: HandCheckKind;
  /** Called after a date was stamped, so the page around the list can reload. */
  onChanged?: () => Promise<unknown> | void;
}

const safeLink = (value: string | null) => (value && /^https?:\/\//i.test(value) ? value : undefined);
const when = (value: string | null) => (value ? new Date(value).toLocaleString() : 'not recorded');

/**
 * "Check by hand" (migration 0032). Some websites block robots, so the checker
 * can never read them. This list shows those listings and lets the admin say
 * "I checked this page by hand today". Hidden when the list is not available.
 */
export default function HandCheckList({ kind, onChanged }: Props) {
  const [items, setItems] = useState<HandCheckItem[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    const next = await loadHandChecks(kind);
    if (mounted.current) setItems(next);
  }, [kind]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  async function mark(item: HandCheckItem) {
    setBusy(item.listing_id);
    setError(null);
    setNotice('');
    try {
      const result = await markCheckedByHand(item.kind, item.listing_id);
      if (!mounted.current) return;
      setNotice(
        handCheckResultMessage(result, item.listing_name) +
          (result === 'checked' && kind === 'resource'
            ? ' Use Refresh public pages to show the new date on the public site.'
            : ''),
      );
      await Promise.all([load(), onChanged?.()]);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : 'Could not save the date.');
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  if (items === null) return null;
  const editPath = (item: HandCheckItem) =>
    `/admin/${kind === 'resource' ? 'resources' : 'waitlists'}/${item.listing_id}/edit`;

  return (
    <div className="mt-4">
      <h3 className="text-sm font-semibold">
        {items.length ? `Check by hand (${items.length})` : 'No listings to check by hand'}
      </h3>
      {notice && <p role="status" className="mt-2 text-sm">{notice}</p>}
      {error && <p role="alert" className="mt-2 rounded-lg bg-error/5 p-3 text-sm text-error">{error}</p>}
      {items.length > 0 && (
        <>
          <p className="mt-1 text-sm text-on-surface-variant">
            We could not read these pages 3 or more times in a row. Many websites block robots.
            Open the page and compare it with the listing. Fix the listing if needed. Then press
            the button. It sets the date of the listing to today. Nothing else changes.
          </p>
          <ul className="mt-2 divide-y divide-surface-container-highest rounded-xl border border-surface-container-highest">
            {items.map((item) => {
              const source = safeLink(item.source_url);
              return (
                <li key={item.listing_id} className="p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Link to={editPath(item)} className="font-medium text-primary">
                      {item.listing_name}
                    </Link>
                    {source && (
                      <a href={source} target="_blank" rel="noreferrer noopener" className="font-semibold text-primary">
                        Open page ↗
                      </a>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-on-surface-variant">
                    {checkReasonLabel(item.reason)} Failed {item.failed_reads} times in a row. Last try:{' '}
                    {when(item.last_attempt_at)}.{' '}
                    {item.last_checked_on ? `Last checked on ${item.last_checked_on}.` : 'No check date yet.'}
                  </p>
                  {item.has_pending_review ? (
                    <p className="mt-2 text-xs text-amber-800">
                      A change is waiting for review. Review it first.
                    </p>
                  ) : (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void mark(item)}
                      className="mt-2 rounded-full border border-surface-container-highest px-3 py-1.5 text-xs font-semibold text-on-surface hover:bg-surface-container-low disabled:opacity-50"
                    >
                      {busy === item.listing_id ? 'Saving…' : 'I checked this page by hand today'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
