import { useEffect, useState } from 'react';
import { scheduleIdleWork } from '../lib/scheduleIdleWork';
import type { CachedLoader, LoadOutcome } from '../services/data/cachedLoader';

export interface LiveListState<T> {
  items: T[];
  /** Always false: pages show the bundled snapshot while live data loads. */
  loading: boolean;
  error: Error | null;
  /** True once live data has loaded or failed, so `items` is as current as it will get. */
  settled: boolean;
}

/**
 * Start from live data another page already loaded. A result older than the
 * cache allows is still newer than the snapshot, so it is shown while the
 * refresh runs, but it does not count as settled.
 */
export function initialLiveListState<T>(
  source: Pick<CachedLoader<T[]>, 'peek' | 'isFresh'>,
  snapshot: T[],
): LiveListState<T> {
  return {
    items: source.peek() ?? snapshot,
    loading: false,
    error: null,
    settled: source.isFresh(),
  };
}

export function applyLoadOutcome<T>(
  state: LiveListState<T>,
  outcome: LoadOutcome<T[]>,
): LiveListState<T> {
  return 'value' in outcome
    ? { items: outcome.value, loading: false, error: null, settled: true }
    : { ...state, loading: false, error: outcome.error, settled: true };
}

export function useLiveList<T>(source: CachedLoader<T[]>, snapshot: T[]): LiveListState<T> {
  const [state, setState] = useState(() => initialLiveListState(source, snapshot));

  useEffect(() => {
    const unsubscribe = source.subscribe((outcome) => {
      setState((current) => applyLoadOutcome(current, outcome));
    });

    const fresh = source.isFresh() ? source.peek() : undefined;
    if (fresh !== undefined) {
      // Covers a request that finished between the first render and this effect.
      setState((current) => (current.settled ? current : applyLoadOutcome(current, { value: fresh })));
      return unsubscribe;
    }

    const cancelIdleWork = scheduleIdleWork(() => {
      // Every subscriber hears the outcome, including a failure.
      source.load().catch(() => {});
    });
    return () => {
      unsubscribe();
      cancelIdleWork();
    };
  }, [source]);

  return state;
}
