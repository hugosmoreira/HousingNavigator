import { describe, expect, it, vi } from 'vitest';
import { createCachedLoader, type LoadOutcome } from './cachedLoader';

function clock(start = 1_000) {
  let time = start;
  return { now: () => time, advance: (ms: number) => { time += ms; } };
}

describe('createCachedLoader', () => {
  it('shares one request between callers that ask at the same time', async () => {
    const fetcher = vi.fn(async () => ['a']);
    const loader = createCachedLoader(fetcher);

    const [first, second] = await Promise.all([loader.load(), loader.load()]);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
  });

  it('answers from the result until it is older than the max age', async () => {
    const time = clock();
    const fetcher = vi.fn(async () => ['a']);
    const loader = createCachedLoader(fetcher, { maxAgeMs: 60_000, now: time.now });

    expect(loader.peek()).toBeUndefined();
    expect(loader.isFresh()).toBe(false);

    await loader.load();
    time.advance(59_999);
    await loader.load();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(loader.isFresh()).toBe(true);

    time.advance(1);
    expect(loader.isFresh()).toBe(false);
    // The old result stays readable while the refresh runs.
    expect(loader.peek()).toEqual(['a']);
    await loader.load();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failure, so the next call tries again', async () => {
    const fetcher = vi
      .fn<() => Promise<string[]>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(['a']);
    const loader = createCachedLoader(fetcher);

    await expect(loader.load()).rejects.toThrow('offline');
    expect(loader.peek()).toBeUndefined();
    await expect(loader.load()).resolves.toEqual(['a']);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps the last good result when a refresh fails', async () => {
    const time = clock();
    const fetcher = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValueOnce(['a'])
      .mockRejectedValueOnce(new Error('offline'));
    const loader = createCachedLoader(fetcher, { maxAgeMs: 10, now: time.now });

    await loader.load();
    time.advance(10);
    await expect(loader.load()).rejects.toThrow('offline');
    expect(loader.peek()).toEqual(['a']);
    expect(loader.isFresh()).toBe(false);
  });

  it('tells every subscriber how each request ended, once', async () => {
    const fetcher = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValueOnce(['a'])
      .mockRejectedValueOnce('no network');
    const time = clock();
    const loader = createCachedLoader(fetcher, { maxAgeMs: 10, now: time.now });
    const heard: Array<LoadOutcome<string[]>> = [];
    const alsoHeard: Array<LoadOutcome<string[]>> = [];
    const unsubscribe = loader.subscribe((outcome) => heard.push(outcome));
    loader.subscribe((outcome) => alsoHeard.push(outcome));

    await Promise.all([loader.load(), loader.load()]);
    await loader.load(); // fresh: no request, nothing new to announce
    expect(heard).toEqual([{ value: ['a'] }]);

    unsubscribe();
    time.advance(10);
    await expect(loader.load()).rejects.toThrow('no network');
    expect(heard).toHaveLength(1);
    expect(alsoHeard).toHaveLength(2);
    expect(alsoHeard[1]).toEqual({ error: new Error('no network') });
  });

  it('turns a fetcher that throws before returning a promise into a failed request', async () => {
    const loader = createCachedLoader<string[]>(() => {
      throw new Error('not configured');
    });
    await expect(loader.load()).rejects.toThrow('not configured');
  });
});
