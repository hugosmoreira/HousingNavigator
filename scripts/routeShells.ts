/**
 * Client-only shells that netlify.toml rewrites to. Like spa.html they carry
 * no `data-ssr`, so the app mounts with createRoot and renders whatever the
 * address asks for; there is no prerendered markup to mismatch.
 */

export const ROOT_OUTLET = '<div id="root"><!--ssr-outlet--></div>';

interface ShellMetadata {
  index: boolean;
  canonicalUrl: string | null;
}

interface RouteShell {
  file: string;
  /** The address whose title and description the shell carries until the app starts. */
  metadataPath: string;
  heading: string;
  /** Shown until the app replaces it. */
  body?: string;
}

export const ROUTE_SHELLS: RouteShell[] = [
  // /map is client-only (WebGL), so it has no prerendered page of its own.
  {
    file: 'spa-map.html',
    metadataPath: '/map',
    heading: 'Explore the affordable housing map',
  },
  // Served for a listing published after this build, which has no prerendered
  // page yet. Any address outside the snapshot resolves to the neutral listing
  // metadata; the app then loads the record or shows its not-found view.
  {
    file: 'spa-listing.html',
    metadataPath: '/resources/published-after-this-build',
    heading: 'Housing listing',
    body: '<p class="mx-auto flex min-h-48 max-w-6xl items-center justify-center px-6 py-12 text-sm text-on-surface-variant">Loading…</p>',
  },
];

export function buildRouteShells<Metadata extends ShellMetadata>(
  template: string,
  metadataFor: (url: string) => Metadata,
  applyMetadata: (html: string, metadata: Metadata) => string,
): Array<{ file: string; html: string }> {
  if (!template.includes(ROOT_OUTLET)) {
    throw new Error('The client template is missing the root outlet.');
  }

  return ROUTE_SHELLS.map((shell) => {
    const metadata = metadataFor(shell.metadataPath);
    // Shells answer with HTTP 200 for addresses no build has checked, so they
    // must never be indexable, whatever the app shows after it loads.
    if (metadata.index || metadata.canonicalUrl) {
      throw new Error(`Shell ${shell.file} would be indexable through ${shell.metadataPath}.`);
    }
    const root = `<div id="root"><h1 class="sr-only">${shell.heading}</h1>${shell.body ?? ''}</div>`;
    return { file: shell.file, html: applyMetadata(template.replace(ROOT_OUTLET, root), metadata) };
  });
}
