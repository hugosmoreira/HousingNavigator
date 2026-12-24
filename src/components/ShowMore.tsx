import { PAGE_SIZE } from '../hooks/useShowMore';

/** "Showing 20 of 191" and the button that reveals the next cards. */
export default function ShowMore({ shown, total, onShowMore }: { shown: number; total: number; onShowMore: () => void }) {
  if (total <= PAGE_SIZE) return null;
  return <div className="mt-6 flex flex-col items-center gap-3">
    <p className="text-sm text-on-surface-variant">Showing {shown} of {total}</p>
    {shown < total && <button type="button" onClick={onShowMore}
      className="w-full sm:w-auto min-h-12 rounded-xl border border-primary bg-surface-container-lowest px-6 text-base font-semibold text-primary hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
      Show {Math.min(PAGE_SIZE, total - shown)} more
    </button>}
  </div>;
}
