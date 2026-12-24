// The small `build-info.json` file that every build writes into the site.
// It says when the site was built, from which commit, and how many listings
// it had. The production check (checkProduction.mjs) reads it to notice when
// builds have stopped. No dependencies, so the check runs without `npm ci`.

/** Where the file is served on the built site. */
export const BUILD_INFO_PATH = '/build-info.json';

const COUNT_KEYS = ['resources', 'waitlists', 'properties'];

function isCount(value) {
  return Number.isInteger(value) && value >= 0;
}

/**
 * @typedef {{ resources: number, waitlists: number, properties: number }} ListingCounts
 * @typedef {{ builtAt: string, commit: string | null, counts: ListingCounts }} BuildInfo
 */

/**
 * @param {{ counts: ListingCounts, commit?: string | null, now?: Date }} input
 * `commit` is kept only when it is a full 40-character commit id. Netlify
 * provides one in COMMIT_REF. A local build gets `null`.
 * @returns {BuildInfo}
 */
export function createBuildInfo({ counts, commit = null, now = new Date() }) {
  for (const key of COUNT_KEYS) {
    if (!isCount(counts?.[key])) {
      throw new Error(`Build info needs a whole number of ${key}.`);
    }
  }
  const sha = typeof commit === 'string' ? commit.trim() : '';
  return {
    builtAt: now.toISOString(),
    commit: /^[0-9a-f]{40}$/i.test(sha) ? sha : null,
    counts: {
      resources: counts.resources,
      waitlists: counts.waitlists,
      properties: counts.properties,
    },
  };
}

/**
 * Checks a value read from the live site and returns it in the known shape.
 * Throws a plain-English error when the file is not what a build writes.
 *
 * @param {unknown} value
 * @returns {BuildInfo}
 */
export function parseBuildInfo(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('build-info.json is not in the expected format.');
  }
  const { builtAt, commit, counts } = /** @type {Record<string, any>} */ (value);
  if (typeof builtAt !== 'string' || Number.isNaN(Date.parse(builtAt))) {
    throw new Error('build-info.json has no valid build time.');
  }
  if (commit !== null && !(typeof commit === 'string' && /^[0-9a-f]{40}$/i.test(commit))) {
    throw new Error('build-info.json has an invalid commit.');
  }
  if (!counts || typeof counts !== 'object' || !COUNT_KEYS.every((key) => isCount(counts[key]))) {
    throw new Error('build-info.json has no valid listing counts.');
  }
  return {
    builtAt,
    commit,
    counts: {
      resources: counts.resources,
      waitlists: counts.waitlists,
      properties: counts.properties,
    },
  };
}
