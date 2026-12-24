export type LoadOutcome<T> = { value: T } | { error: Error };

export interface CachedLoader<T> {
  /** The most recent successful result, however old. */
  peek(): T | undefined;
  /** True while the most recent result is younger than the max age. */
  isFresh(): boolean;
  /**
   * Resolves from a fresh result, joins the request already in flight, or
   * starts one. Failures are not kept, so the next call tries again.
   */
  load(): Promise<T>;
  /** Runs after every finished request. Returns the unsubscribe function. */
  subscribe(listener: (outcome: LoadOutcome<T>) => void): () => void;
}

export interface CachedLoaderOptions {
  maxAgeMs?: number;
  now?: () => number;
}

/**
 * One shared request and one short-lived result per kind of data, so moving
 * list → detail → back does not download the same table on every page.
 */
export function createCachedLoader<T>(
  fetcher: () => Promise<T>,
  { maxAgeMs = 60_000, now = Date.now }: CachedLoaderOptions = {},
): CachedLoader<T> {
  let result: { value: T; loadedAt: number } | null = null;
  let inFlight: Promise<T> | null = null;
  const listeners = new Set<(outcome: LoadOutcome<T>) => void>();

  function isFresh(): boolean {
    return result !== null && now() - result.loadedAt < maxAgeMs;
  }

  function publish(outcome: LoadOutcome<T>) {
    for (const listener of [...listeners]) listener(outcome);
  }

  return {
    peek: () => result?.value,
    isFresh,
    load() {
      if (result !== null && isFresh()) return Promise.resolve(result.value);
      if (inFlight) return inFlight;

      const request: Promise<T> = Promise.resolve()
        .then(fetcher)
        .then(
          (value) => {
            result = { value, loadedAt: now() };
            inFlight = null;
            publish({ value });
            return value;
          },
          (reason: unknown) => {
            const error = reason instanceof Error ? reason : new Error(String(reason));
            inFlight = null;
            publish({ error });
            throw error;
          },
        );
      inFlight = request;
      return request;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
