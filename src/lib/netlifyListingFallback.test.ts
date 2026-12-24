import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const netlifyConfig = readFileSync(resolve(process.cwd(), 'netlify.toml'), 'utf8');
const redirectBlocks = netlifyConfig.split('[[redirects]]').slice(1);

function redirectBlockFor(route: string): string | undefined {
  return redirectBlocks.find((block) => block.includes(`from = "${route}"`));
}

describe('Netlify fallback for listings published after the last build', () => {
  it.each(['/resources/:slug', '/waitlist/:slug', '/affordable-housing/:slug'])(
    'serves the listing shell with HTTP 200 for %s',
    (route) => {
      const block = redirectBlockFor(route);
      expect(block).toBeDefined();
      expect(block).toContain('to = "/spa-listing.html"');
      expect(block).toContain('status = 200');
    },
  );

  it('never forces a rewrite, so prerendered pages are still served as files', () => {
    for (const block of redirectBlocks) {
      expect(block).not.toMatch(/force\s*=\s*true/);
      expect(block).not.toMatch(/status\s*=\s*200!/);
    }
  });

  it('matches one path segment only, so deeper unknown paths still get the real 404', () => {
    expect(netlifyConfig).not.toMatch(/from = "\/(resources|waitlist|affordable-housing)\/\*"/);
    expect(netlifyConfig).not.toMatch(/from = "[^"]*\*"\s+to = "\/spa/);
  });

  it('serves /map from its own shell', () => {
    expect(redirectBlockFor('/map')).toContain('to = "/spa-map.html"');
  });
});
