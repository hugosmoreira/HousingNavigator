import { describe, expect, it } from 'vitest';
import { applyLoadOutcome, initialLiveListState } from './useLiveList';

const snapshot = ['snapshot'];

describe('initialLiveListState', () => {
  it('starts from the bundled snapshot, unsettled, when nothing has loaded', () => {
    expect(initialLiveListState({ peek: () => undefined, isFresh: () => false }, snapshot)).toEqual({
      items: snapshot,
      loading: false,
      error: null,
      settled: false,
    });
  });

  it('starts settled from live data another page just loaded', () => {
    const live = ['live'];
    const state = initialLiveListState({ peek: () => live, isFresh: () => true }, snapshot);
    expect(state.items).toBe(live);
    expect(state.settled).toBe(true);
  });

  it('shows older live data but waits for the refresh before settling', () => {
    const live = ['older live'];
    const state = initialLiveListState({ peek: () => live, isFresh: () => false }, snapshot);
    expect(state.items).toBe(live);
    expect(state.settled).toBe(false);
  });
});

describe('applyLoadOutcome', () => {
  const start = initialLiveListState({ peek: () => undefined, isFresh: () => false }, snapshot);

  it('replaces the snapshot with live data', () => {
    expect(applyLoadOutcome(start, { value: ['live'] })).toEqual({
      items: ['live'],
      loading: false,
      error: null,
      settled: true,
    });
  });

  it('keeps what is on screen when live data fails, and still settles', () => {
    const error = new Error('offline');
    expect(applyLoadOutcome(start, { error })).toEqual({
      items: snapshot,
      loading: false,
      error,
      settled: true,
    });
  });

  it('clears an earlier error when a retry works', () => {
    const failed = applyLoadOutcome(start, { error: new Error('offline') });
    expect(applyLoadOutcome(failed, { value: ['live'] }).error).toBeNull();
  });
});
