import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useClientReady } from './useClientReady';

/** Cards in the first view and in each "Show more" step. */
export const PAGE_SIZE = 20;

function savedShown(state: unknown): { key: string; count: number } | null {
  const shown = state && typeof state === 'object' && 'shown' in state ? state.shown : null;
  return shown && typeof shown === 'object' && 'key' in shown && typeof shown.key === 'string'
    && 'count' in shown && typeof shown.count === 'number' && Number.isInteger(shown.count) && shown.count > PAGE_SIZE
    ? { key: shown.key, count: shown.count } : null;
}

/**
 * How many cards to show. A saved count only applies to the list it was
 * saved for, so a new search, filter or sort starts again at PAGE_SIZE.
 */
export function shownCount(state: unknown, listKey: string, total: number): number {
  const saved = savedShown(state);
  return Math.min(saved?.key === listKey ? saved.count : PAGE_SIZE, total);
}

/**
 * "Show 20, then show more" for a long list of cards.
 *
 * The count is kept in this history entry's state, not in the URL, so the
 * browser's Back button returns to the same cards and nothing is added to
 * shared links. `listKey` names the current search, filters and sort.
 * `listRef` goes on the element whose children are the cards. After "Show
 * more", focus moves to the first new card's heading link without scrolling.
 */
export function useShowMore<T extends HTMLElement>(total: number, listKey: string) {
  const location = useLocation();
  const navigate = useNavigate();
  const clientReady = useClientReady();
  // Prerendered HTML has no history state: match it while hydrating.
  const state = clientReady ? location.state : null;
  const count = shownCount(state, listKey, total);
  const listRef = useRef<T>(null);
  const focusCard = useRef<number | null>(null);

  function save(shown?: { key: string; count: number }) {
    navigate(location.pathname + location.search + location.hash, {
      replace: true, preventScrollReset: true,
      state: { ...(state && typeof state === 'object' ? state : {}), shown },
    });
  }

  // Changing a filter and changing it back also starts over.
  const stale = (savedShown(state)?.key ?? listKey) !== listKey;
  useEffect(() => {
    if (stale) save();
  }, [stale]);

  useEffect(() => {
    if (focusCard.current === null) return;
    const link = listRef.current?.children[focusCard.current]?.querySelector<HTMLElement>('h2 a, h3 a');
    focusCard.current = null;
    link?.focus({ preventScroll: true });
  }, [count]);

  function showMore() {
    focusCard.current = count;
    save({ key: listKey, count: count + PAGE_SIZE });
  }

  return { count, listRef, showMore };
}
