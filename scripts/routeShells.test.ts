import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolvePageMetadata } from '../src/lib/pageMetadata';
import { buildRouteShells, ROOT_OUTLET, ROUTE_SHELLS } from './routeShells';

const template = `<html><head><title>Home</title></head><body>${ROOT_OUTLET}</body></html>`;

interface TestMetadata {
  title: string;
  index: boolean;
  canonicalUrl: string | null;
}

function applyMetadata(html: string, metadata: TestMetadata): string {
  return html
    .replace(/<title>.*<\/title>/, `<title>${metadata.title}</title>`)
    .replace('</head>', `<meta name="robots" content="${metadata.index ? 'index' : 'noindex,nofollow'}" /></head>`);
}

const shells = Object.fromEntries(
  buildRouteShells<TestMetadata>(template, resolvePageMetadata, applyMetadata).map((shell) => [shell.file, shell.html]),
);

describe('route shells', () => {
  it('gives /map its own title and keeps it out of search results', () => {
    const html = shells['spa-map.html'];
    expect(html).toContain('<title>Explore the affordable housing map | Housing Navigator</title>');
    expect(html).toContain('content="noindex,nofollow"');
  });

  it('gives listing fallbacks a neutral, noindex shell', () => {
    const html = shells['spa-listing.html'];
    expect(html).toContain('<title>Housing listing | Housing Navigator</title>');
    expect(html).toContain('content="noindex,nofollow"');
    expect(html).not.toContain('account');
  });

  it('never marks a shell as server-rendered, so the app mounts fresh instead of hydrating', () => {
    for (const html of Object.values(shells)) {
      expect(html).not.toContain('data-ssr');
      expect(html).not.toContain('<!--ssr-outlet-->');
      expect(html).toMatch(/<div id="root"><h1 class="sr-only">[^<]+<\/h1>/);
    }
  });

  it('refuses to build a shell from an indexable address', () => {
    expect(() =>
      buildRouteShells<TestMetadata>(template, () => ({ title: 'x', index: true, canonicalUrl: 'https://example.test/' }), applyMetadata),
    ).toThrow(/indexable/);
  });

  it('refuses a template without the root outlet', () => {
    expect(() => buildRouteShells<TestMetadata>('<html></html>', resolvePageMetadata, applyMetadata)).toThrow(/root outlet/);
  });

  it('builds every shell netlify.toml rewrites to', () => {
    const netlifyConfig = readFileSync(resolve(process.cwd(), 'netlify.toml'), 'utf8');
    const targets = new Set(
      [...netlifyConfig.matchAll(/to = "\/(spa-[a-z-]+\.html)"/g)].map((match) => match[1]),
    );
    expect([...targets].sort()).toEqual(ROUTE_SHELLS.map((shell) => shell.file).sort());
  });
});
