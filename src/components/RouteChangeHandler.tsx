import { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { opensNewPage } from '../lib/routeChange';

const RETRY_DELAY_MS = 100;
// Lazy pages and listings that wait for live data render their heading late.
const MAX_ATTEMPTS = 30;

/** Focus without a tab stop or a scroll jump. False if the element cannot take focus yet. */
function focusQuietly(element: HTMLElement): boolean {
  if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
  element.focus({ preventScroll: true });
  return document.activeElement === element;
}

function hashTarget(hash: string): HTMLElement | null {
  if (hash.length < 2) return null;
  try {
    return document.getElementById(decodeURIComponent(hash.slice(1)));
  } catch {
    return null;
  }
}

function startAtTop(hash: string): () => void {
  if (!hashTarget(hash)) window.scrollTo(0, 0);

  const focusAtStart = document.activeElement;
  let attempts = 0;
  let timer: number | undefined;

  function focusHeading() {
    // Someone who has already moved on, for example into a form, keeps their place.
    const active = document.activeElement;
    if (active && active !== focusAtStart && active !== document.body) return;

    const main = document.querySelector<HTMLElement>('main');
    const heading = (main ?? document).querySelector<HTMLElement>('h1');
    if (heading && focusQuietly(heading)) {
      hashTarget(hash)?.scrollIntoView();
      return;
    }
    attempts += 1;
    if (attempts < MAX_ATTEMPTS) {
      timer = window.setTimeout(focusHeading, RETRY_DELAY_MS);
    } else if (main) {
      focusQuietly(main);
    }
  }

  // The effect runs once the new page is on screen. A timer, unlike an
  // animation frame, also fires in a background tab.
  timer = window.setTimeout(focusHeading, 0);
  return () => window.clearTimeout(timer);
}

/**
 * Mounted once inside the router. After a link or redirect opens a different
 * page, scroll to the top and move keyboard and screen-reader focus to the
 * page heading, which is also the announcement.
 */
export default function RouteChangeHandler() {
  const { pathname, hash } = useLocation();
  const navigationType = useNavigationType();
  const previousPathname = useRef<string | null>(null);

  useEffect(() => {
    const previous = previousPathname.current;
    previousPathname.current = pathname;
    if (!opensNewPage(previous, pathname, navigationType)) return;
    return startAtTop(hash);
    // Only a new pathname is a new page. Search and hash changes on the same
    // page must not cancel a pending focus move or start another.
  }, [pathname]);

  return null;
}
