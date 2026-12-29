import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Trash2 } from 'lucide-react';
import { usePublicAuth } from '../../auth/PublicAuthContext';
import { CONTACT_PATH } from '../../lib/contact';
import {
  AccountDeletionError,
  DELETE_ACCOUNT_PATH,
  DELETE_CONFIRMATION_WORD,
  accountDeletionMessage,
  confirmationTyped,
  deleteOwnAccount,
  leaveDeletedAccount,
} from '../../services/accountDeletion';

const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

/**
 * Last panel of the dashboard. Nothing is deleted until the person opens
 * the form, types the word and presses the second button. The server
 * (`delete-account` Edge Function) does the delete; this panel only asks.
 */
export default function DeleteAccountPanel() {
  const { session } = usePublicAuth();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const errorId = useId();

  function cancel() {
    setOpen(false);
    setTyped('');
    setError(null);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!session || pending || !confirmationTyped(typed)) return;
    setError(null);
    setPending(true);
    try {
      await deleteOwnAccount();
    } catch (err) {
      setError(
        err instanceof AccountDeletionError ? err.message : accountDeletionMessage('failed'),
      );
      setPending(false);
      return;
    }
    // The account is gone. Leave with a full page load; keep the button
    // disabled until the new page replaces this one.
    leaveDeletedAccount();
  }

  return (
    <section className="bg-surface-container-low rounded-3xl p-8 lg:p-10">
      <div className="flex items-start gap-4 mb-6">
        <span className="w-10 h-10 shrink-0 rounded-xl bg-error/10 text-error flex items-center justify-center">
          <Trash2 className="w-5 h-5" aria-hidden="true" />
        </span>
        <div>
          <h2 className="text-lg font-headline font-bold text-on-surface tracking-tight">
            Delete my account
          </h2>
          <p className="text-sm text-on-surface-variant leading-relaxed mt-1">
            This deletes your account, your saved resources, the waitlists you
            follow and your notification history. You will get no more alert
            emails. It cannot be undone.{' '}
            <Link
              to={DELETE_ACCOUNT_PATH}
              className={`font-semibold text-primary underline underline-offset-2 hover:text-primary-dim ${FOCUS_RING}`}
            >
              What is deleted and what is kept
            </Link>
            .
          </p>
        </div>
      </div>

      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          disabled={!session}
          className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-error/40 px-5 py-2.5 text-sm font-semibold text-error hover:bg-error/5 disabled:opacity-60 ${FOCUS_RING}`}
        >
          <Trash2 className="w-4 h-4" aria-hidden="true" /> Delete my account
        </button>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="bg-surface-container-lowest border border-surface-container-highest rounded-2xl p-6 space-y-4"
        >
          <label htmlFor={inputId} className="block text-sm font-medium text-on-surface">
            To confirm, type {DELETE_CONFIRMATION_WORD} in capital letters
          </label>
          <input
            id={inputId}
            type="text"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            disabled={pending}
            aria-describedby={error ? errorId : undefined}
            className="w-full max-w-xs rounded-xl border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 text-sm focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none"
          />

          {error && (
            <div
              id={errorId}
              role="alert"
              className="rounded-lg border border-error/30 bg-error/5 px-3 py-2 text-sm text-error"
            >
              {error}{' '}
              <Link to={CONTACT_PATH} className="font-semibold underline underline-offset-2">
                Contact us
              </Link>
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              disabled={pending || !session || !confirmationTyped(typed)}
              className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-error px-5 py-2.5 text-sm font-semibold text-on-error hover:opacity-90 disabled:opacity-60 disabled:cursor-not-allowed ${FOCUS_RING}`}
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
              {pending ? 'Deleting…' : 'Delete my account for good'}
            </button>
            <button
              type="button"
              onClick={cancel}
              disabled={pending}
              className={`inline-flex min-h-11 items-center justify-center rounded-full border border-surface-container-highest px-5 py-2.5 text-sm font-semibold text-on-surface hover:bg-surface-container-low disabled:opacity-60 ${FOCUS_RING}`}
            >
              Keep my account
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
