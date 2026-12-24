export type NavigationKind = 'POP' | 'PUSH' | 'REPLACE';

/**
 * Addresses that show the same mounted page share a scope. The resource
 * directory stays mounted across /resources and the service pages such as
 * /housing-help/<county>/rent-assistance, and rewrites the address between
 * them while someone types or picks a filter. A county page
 * (/housing-help/<county>) and the Oregon index are pages of their own.
 */
export function routeScope(pathname: string): string {
  const path = pathname.replace(/\/+$/, '') || '/';
  return /^\/housing-help\/[^/]+\/./.test(path) ? '/resources' : path;
}

/**
 * True when a navigation opened a different page, so the view starts at the
 * top with focus on its heading. Back and forward (POP) are left to the
 * browser, which restores the scroll position. Search and hash changes keep
 * the same pathname and never reach this as a new page. Admin screens keep
 * their own place, such as a form that changes its address after saving.
 */
export function opensNewPage(
  previousPathname: string | null,
  nextPathname: string,
  navigation: NavigationKind,
): boolean {
  if (previousPathname === null || navigation === 'POP') return false;
  const next = routeScope(nextPathname);
  if (next === '/admin' || next.startsWith('/admin/')) return false;
  return routeScope(previousPathname) !== next;
}
