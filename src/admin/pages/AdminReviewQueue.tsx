import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ExternalLink, RefreshCw, XCircle } from 'lucide-react';
import { readAllPages } from '../../lib/readAllPages';
import { requireSupabase } from '../../lib/supabaseClient';
import { WAITLIST_STATUS_LABEL } from '../notifyWaitlistAlert';
import { loadAutomationHealth } from '../automationHealth';
import HandCheckList from '../components/HandCheckList';
import { checkReasonLabel } from '../../../supabase/functions/_shared/checkFailureReasons.ts';
import { publicPagesChanged } from '../publicPagesStore';
import type { WaitlistStatus } from '../../types';

/**
 * Review queue for the automated status checker (migration 0012).
 *
 * Every detected status change lands here as a PENDING suggestion.
 * Approving calls the `review_waitlist_suggestion` RPC, which applies the
 * change to the waitlist — firing the existing subscriber-alert pipeline
 * exactly as a manual edit would. Rejecting just dismisses the suggestion.
 *
 * Since migration 0037 the checker applies a suggestion itself when a second
 * read, at least half a day later, finds the same change with a quote from
 * the page. Those changes are listed under "Changed automatically".
 */

interface AutoChangeRow {
  id: string;
  waitlist_id: string;
  previous_status: WaitlistStatus;
  suggested_status: WaitlistStatus;
  evidence: string | null;
  checked_url: string | null;
  reviewed_at: string | null;
}

const AUTO_CHANGE_DAYS = 30;

interface SuggestionRow {
  id: string;
  waitlist_id: string;
  previous_status: WaitlistStatus;
  suggested_status: WaitlistStatus;
  confidence: number | null;
  evidence: string | null;
  evidence_verified: boolean;
  checked_url: string | null;
  created_at: string;
  updated_at: string;
}

interface ProblemCheck {
  id: number;
  waitlist_id: string;
  checked_at: string;
  action: string;
  error: string | null;
}

interface WaitlistName {
  housing_authority: string;
  program_name: string | null;
}

const PROBLEM_LABEL: Record<string, string> = {
  uncertain: 'Status could not be confirmed — check manually',
  fetch_failed: 'URL unreachable',
  insufficient_content: 'Page needs JavaScript — check manually',
  classify_failed: 'Classifier error',
};

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function AdminReviewQueue() {
  const [suggestions, setSuggestions] = useState<SuggestionRow[]>([]);
  const [autoChanges, setAutoChanges] = useState<AutoChangeRow[]>([]);
  const [problems, setProblems] = useState<ProblemCheck[]>([]);
  const [names, setNames] = useState<Record<string, WaitlistName>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [runningCheck, setRunningCheck] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const client = await requireSupabase();
      const [sugs, health] = await Promise.all([
        // Every pending suggestion, in pages so a long queue is never cut.
        readAllPages<SuggestionRow>((from, to) =>
          client
            .from('waitlist_status_suggestions')
            .select('*')
            .eq('status', 'pending')
            .order('updated_at', { ascending: false })
            .order('id')
            .range(from, to),
        ),
        loadAutomationHealth(),
      ]);
      const probs = health.attentionItems
        .filter((item) => item.reason === 'manual_review' && item.latestCheck)
        .map((item) => ({
          id: item.latestCheck!.id,
          waitlist_id: item.waitlist.id,
          checked_at: item.latestCheck!.checked_at,
          action: item.latestCheck!.action,
          error: item.latestCheck!.error,
        })) as ProblemCheck[];
      const nameMap: Record<string, WaitlistName> = Object.fromEntries(
        health.waitlists.map((row) => [
          row.id,
          { housing_authority: row.housing_authority, program_name: row.program_name },
        ]),
      );

      setSuggestions(sugs);
      setProblems(probs);
      setNames(nameMap);

      // What the checker changed by itself. Before migration 0037 the column
      // does not exist; then the list is empty and the page works as before.
      const since = new Date(Date.now() - AUTO_CHANGE_DAYS * 86_400_000).toISOString();
      const { data: auto, error: autoError } = await client
        .from('waitlist_status_suggestions')
        .select('id, waitlist_id, previous_status, suggested_status, evidence, checked_url, reviewed_at')
        .eq('status', 'approved')
        .eq('auto_applied', true)
        .gte('reviewed_at', since)
        .order('reviewed_at', { ascending: false })
        .limit(50);
      setAutoChanges(autoError ? [] : ((auto ?? []) as AutoChangeRow[]));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load review queue');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleReview(suggestion: SuggestionRow, approve: boolean) {
    setBusyId(suggestion.id);
    setError(null);
    setNotice(null);
    try {
      const client = await requireSupabase();
      const { error: rpcErr } = await client.rpc('review_waitlist_suggestion', {
        p_suggestion_id: suggestion.id,
        p_approve: approve,
        p_expected_updated_at: suggestion.updated_at,
        p_expected_previous_status: suggestion.previous_status,
        p_expected_suggested_status: suggestion.suggested_status,
      });
      if (rpcErr) throw rpcErr;
      // An approved status change is public. Update the Public website bar now.
      if (approve) publicPagesChanged();
      setSuggestions((prev) => prev.filter((s) => s.id !== suggestion.id));
      setNotice(
        approve
          ? 'Status updated. Subscribers with matching alert preferences are emailed automatically.'
          : 'Suggestion dismissed. The checker will only re-suggest if it sees the change again.',
      );
    } catch (err) {
      const message = errorMessage(err);
      if (message.toLowerCase().includes('stale review')) {
        await load();
        setError(
          'This suggestion changed after you loaded it. The queue was refreshed; review the current version before deciding.',
        );
      } else {
        setError(message);
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleRunNow() {
    setRunningCheck(true);
    setError(null);
    setNotice(null);
    try {
      const client = await requireSupabase();
      const { data, error: fnErr } = await client.functions.invoke('check-waitlist-status', {
        body: {},
      });
      if (fnErr) throw fnErr;
      const d = (data ?? {}) as {
        checked?: number;
        suggested?: number;
        message?: string;
        service_problem?: number;
        service_reason?: string | null;
      };
      if (d.service_problem) {
        // Our AI service failed (migration 0032). The run stopped. No waitlist was marked as failed.
        await load();
        // After load(), because load() clears the error line.
        setError(
          `The checker stopped. ${checkReasonLabel(d.service_reason)} This is a problem with our AI service, not with the pages.`,
        );
        return;
      }
      setNotice(
        d.checked
          ? `Checked ${d.checked} waitlist${d.checked === 1 ? '' : 's'} — ${d.suggested ?? 0} new suggestion${(d.suggested ?? 0) === 1 ? '' : 's'}.`
          : 'Nothing was due for a check. Each waitlist is re-checked about once a day.',
      );
      await load();
    } catch (err) {
      // supabase-js wraps a non-2xx response in FunctionsHttpError with the
      // generic message "Edge Function returned a non-2xx status code" and
      // the actual Response on `.context` — unwrap it so the admin sees the
      // real status and the function's own error text.
      let detail = err instanceof Error ? err.message : 'unknown error';
      const ctx = (err as { context?: unknown }).context;
      if (ctx instanceof Response) {
        detail = `HTTP ${ctx.status}`;
        try {
          const body = (await ctx.clone().json()) as { error?: string };
          if (body?.error) detail += ` — ${body.error}`;
        } catch {
          // non-JSON body; the status alone is still more useful
        }
      }
      setError(`Could not run the checker: ${detail}`);
    } finally {
      setRunningCheck(false);
    }
  }

  function waitlistLabel(id: string): string {
    const n = names[id];
    if (!n) return id;
    return [n.housing_authority, n.program_name].filter(Boolean).join(' — ');
  }

  return (
    <div className="max-w-4xl mx-auto px-6 lg:px-10 py-10">
      <div className="flex items-center justify-between mb-2 gap-4 flex-wrap">
        <h1 className="text-2xl font-headline font-bold tracking-tight">Review queue</h1>
        <button
          type="button"
          onClick={handleRunNow}
          disabled={runningCheck}
          className="inline-flex items-center gap-1.5 rounded-full border border-surface-container-highest px-4 py-1.5 text-sm font-semibold text-on-surface hover:bg-surface-container-low disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${runningCheck ? 'animate-spin' : ''}`} />
          {runningCheck ? 'Checking…' : 'Run checker now'}
        </button>
      </div>
      <p className="text-sm text-on-surface-variant mb-6 max-w-2xl">
        The automated checker reads each waitlist&apos;s source page about once a day.
        When two reads, at least half a day apart, find the same change with a quote
        from the page, the checker updates the status itself. You do not need to
        approve anything. Changes it is less sure about wait here and close by
        themselves after two weeks.
      </p>

      {error && (
        <div className="mb-4 rounded-xl border border-error/30 bg-error/5 px-4 py-3 text-sm text-error">
          {error}
        </div>
      )}
      {notice && (
        <div className="mb-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
          {notice}
        </div>
      )}

      {loading ? (
        <p className="text-sm text-on-surface-variant">Loading…</p>
      ) : suggestions.length === 0 ? (
        <div className="rounded-2xl border border-surface-container-highest bg-surface-container-lowest px-5 py-8 text-center text-sm text-on-surface-variant">
          No pending suggestions. The checker runs every 15 minutes and will queue
          anything that looks different from the recorded status.
        </div>
      ) : (
        <ul className="space-y-4">
          {suggestions.map((s) => {
            const confidencePct =
              s.confidence != null ? `${Math.round(s.confidence * 100)}%` : '—';
            return (
              <li
                key={s.id}
                className="rounded-2xl border border-surface-container-highest bg-surface-container-lowest p-5"
              >
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div className="min-w-0">
                    <div className="font-semibold text-on-surface">
                      {waitlistLabel(s.waitlist_id)}
                    </div>
                    <div className="mt-1 text-sm text-on-surface-variant">
                      {WAITLIST_STATUS_LABEL[s.previous_status]}{' '}
                      <span aria-hidden="true">→</span>{' '}
                      <span className="font-semibold text-on-surface">
                        {WAITLIST_STATUS_LABEL[s.suggested_status]}
                      </span>{' '}
                      · confidence {confidencePct} · seen {formatWhen(s.updated_at)}
                    </div>
                  </div>
                  {s.checked_url && (
                    <a
                      href={s.checked_url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:text-primary-dim shrink-0"
                    >
                      View page <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>

                {/* Handoff EDGE-003: only text the checker found on the page is
                    shown as a quote. Older rows can carry model text that was
                    never matched against the page; label it so it is not
                    mistaken for evidence. */}
                {s.evidence && s.evidence_verified && (
                  <blockquote className="mt-3 border-l-2 border-primary/40 pl-3 text-sm italic text-on-surface-variant">
                    <span className="block not-italic text-xs font-semibold text-primary mb-1">
                      Verified page quote
                    </span>
                    “{s.evidence}”
                  </blockquote>
                )}
                {s.evidence && !s.evidence_verified && (
                  <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    <span className="font-semibold">Not found on the page:</span> the
                    checker&apos;s explanation, not a quote. Check the source before approving.
                    <span className="mt-1 block italic">{s.evidence}</span>
                  </div>
                )}

                <div className="mt-4 flex items-center gap-3 flex-wrap">
                  <button
                    type="button"
                    onClick={() => handleReview(s, true)}
                    disabled={busyId !== null}
                    className="inline-flex items-center gap-1.5 rounded-full bg-primary text-on-primary font-semibold text-sm px-4 py-2 hover:bg-primary-dim disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {busyId === s.id ? 'Working…' : 'Approve & notify'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleReview(s, false)}
                    disabled={busyId !== null}
                    className="inline-flex items-center gap-1.5 rounded-full border border-surface-container-highest text-on-surface font-semibold text-sm px-4 py-2 hover:bg-surface-container-low disabled:opacity-60"
                  >
                    <XCircle className="w-4 h-4" /> Reject
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {autoChanges.length > 0 && (
        <section className="mt-10">
          <h2 className="text-lg font-headline font-bold tracking-tight mb-1 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-green-700" /> Changed automatically
          </h2>
          <p className="text-sm text-on-surface-variant mb-4">
            The last {AUTO_CHANGE_DAYS} days. If a change is wrong, open the waitlist and set the
            status back. The checker will not make the same change again for 30 days.
          </p>
          <ul className="divide-y divide-surface-container-highest rounded-2xl border border-surface-container-highest bg-surface-container-lowest">
            {autoChanges.map((change) => (
              <li key={change.id} className="px-4 py-3 text-sm">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <span className="font-medium text-on-surface">{waitlistLabel(change.waitlist_id)}</span>
                  <span className="text-xs text-on-surface-variant whitespace-nowrap">
                    {change.reviewed_at ? formatWhen(change.reviewed_at) : ''}
                  </span>
                </div>
                <div className="mt-0.5 text-on-surface">
                  {WAITLIST_STATUS_LABEL[change.previous_status] ?? change.previous_status} to{' '}
                  <strong>{WAITLIST_STATUS_LABEL[change.suggested_status] ?? change.suggested_status}</strong>
                </div>
                {change.evidence && (
                  <div className="mt-0.5 text-on-surface-variant">The page said: &ldquo;{change.evidence}&rdquo;</div>
                )}
                <div className="mt-1 flex items-center gap-4 flex-wrap">
                  <Link to={`/admin/waitlists/${change.waitlist_id}/edit`} className="font-semibold text-primary hover:underline">
                    Open the waitlist
                  </Link>
                  {change.checked_url && (
                    <a href={change.checked_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">
                      View page <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-10">
        <h2 className="text-lg font-headline font-bold tracking-tight mb-1 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600" /> Check health
        </h2>
        <p className="text-sm text-on-surface-variant mb-4">
          Recent checks that could not verify a page. These waitlists still need the
          occasional manual look.
        </p>
        {problems.length === 0 ? (
          <p className="text-sm text-on-surface-variant">
            No failed checks recently. All monitored pages are readable.
          </p>
        ) : (
          <ul className="divide-y divide-surface-container-highest rounded-2xl border border-surface-container-highest bg-surface-container-lowest">
            {problems.map((p) => (
              <li key={p.id} className="px-4 py-3 text-sm">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <span className="font-medium text-on-surface">
                    {waitlistLabel(p.waitlist_id)}
                  </span>
                  <span className="text-xs text-on-surface-variant whitespace-nowrap">
                    {formatWhen(p.checked_at)}
                  </span>
                </div>
                <div className="mt-0.5 text-on-surface-variant">
                  {PROBLEM_LABEL[p.action] ?? p.action}
                  {p.error ? ` · ${p.error}` : ''}
                </div>
              </li>
            ))}
          </ul>
        )}
        <HandCheckList kind="waitlist" onChanged={load} />
      </section>
    </div>
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message;
  }
  return 'Review failed';
}
