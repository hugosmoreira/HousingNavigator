// Runs right after scripts/prerender.ts (see the "prerender" script in
// package.json). Writes /.well-known/public-pages.json: one content digest for
// each kind of public listing, taken from the exact snapshot that was rendered.
// The admin status and the nightly check compare these digests with the saved
// data to know, with proof, whether the public pages are up to date.
// Public data only: no drafts, no internal notes.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROPERTY_DIGEST_IGNORED, PUBLIC_PAGES_MANIFEST_PATH, WAITLIST_DIGEST_IGNORED, listDigest,
  type PublicPagesManifest,
} from '../src/lib/publicPageFreshness';
import { PUBLICATION_MANIFEST_PATH, type PublicationManifest } from '../src/lib/resourcePublication';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(repoRoot, 'dist');

function readList(path: string): Array<{ id: string }> {
  const value = JSON.parse(readFileSync(join(repoRoot, path), 'utf8')) as unknown;
  if (!Array.isArray(value) || value.some(item => !item || typeof item.id !== 'string')) {
    throw new Error('Public pages manifest: ' + path + ' is not a list of records with an id.');
  }
  return value;
}

// prerender.ts has just written the resource manifest from the same snapshot.
const resources = JSON.parse(
  readFileSync(join(distDir, PUBLICATION_MANIFEST_PATH), 'utf8'),
) as PublicationManifest;
if (!/^[0-9a-f]{64}$/.test(resources.digest)) {
  throw new Error('Public pages manifest: the resource manifest has no digest.');
}
const manifest: PublicPagesManifest = {
  version: 1,
  generated_at: new Date().toISOString(),
  digests: {
    resources: resources.digest,
    waitlists: await listDigest(readList('src/data/waitlists.json'), WAITLIST_DIGEST_IGNORED),
    properties: await listDigest(readList('src/data/affordableProperties.json'), PROPERTY_DIGEST_IGNORED),
  },
};
writeFileSync(join(distDir, PUBLIC_PAGES_MANIFEST_PATH), JSON.stringify(manifest) + '\n', 'utf8');
console.log('Wrote ' + PUBLIC_PAGES_MANIFEST_PATH + ' for the public page status check.');
