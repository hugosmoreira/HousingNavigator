import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  collectInitialAssets,
  isListingsDataChunk,
  isMapEngineChunk,
  type ViteManifest,
} from './bundleBudget';

const distDir = resolve('dist');
const manifestPath = join(distDir, '.vite', 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ViteManifest;
const initial = collectInitialAssets(manifest);

const budgets = {
  // Roughly half the former 706 KiB / 185 KiB entry, with enough headroom
  // for minor minifier/hash variance while keeping regressions visible.
  initialJavascriptRaw: 280 * 1024,
  initialJavascriptGzip: 90 * 1024,
  initialCssGzip: 12 * 1024,
  largestDeferredJavascriptRaw: 225 * 1024,
  // MapLibre 6 engine (~1.1 MiB) plus its worker (~0.5 MiB), fetched only by /map.
  mapEngineJavascriptRaw: 1700 * 1024,
  mapEngineJavascriptGzip: 470 * 1024,
  // The bundled listings snapshot: about 1.5 KiB raw per published record
  // (400 KiB raw / 86 KiB gzip at 271 records in December 2026). It grows when
  // listings are published, not when code changes, so the 225 KiB code limit
  // above does not apply to it. Reaching this ceiling means the catalog is too
  // large to ship whole and should be loaded per page or on request instead.
  listingsDataJavascriptRaw: 1024 * 1024,
  listingsDataJavascriptGzip: 220 * 1024,
} as const;

// Say so in the build log before a data budget is reached, because a failed
// production build leaves newly published listings without their pages.
const WARN_AT = 0.75;

function bytesFor(file: string): number {
  return statSync(join(distDir, file)).size;
}

function gzipBytesFor(file: string): number {
  return gzipSync(readFileSync(join(distDir, file))).byteLength;
}

function sum(files: string[], measure: (file: string) => number): number {
  return files.reduce((total, file) => total + measure(file), 0);
}

function kib(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

const initialJavascriptRaw = sum(initial.javascript, bytesFor);
const initialJavascriptGzip = sum(initial.javascript, gzipBytesFor);
const initialCssGzip = sum(initial.css, gzipBytesFor);
const initialSet = new Set(initial.javascript);
// The worker is emitted as a plain asset, which the manifest may omit, so it
// is also found by name.
const mapEngineJavascript = [
  ...new Set([
    ...Object.values(manifest)
      .filter((chunk) => isMapEngineChunk(chunk) && chunk.file.endsWith('.js'))
      .map((chunk) => chunk.file),
    ...readdirSync(join(distDir, 'assets'))
      .filter((file) => /^maplibre-gl-worker-[\w-]+\.js$/.test(file))
      .map((file) => `assets/${file}`),
  ]),
];
const mapEngineSet = new Set(mapEngineJavascript);
for (const file of mapEngineJavascript) {
  if (initialSet.has(file)) {
    throw new Error(`The map engine must never load with the first page: ${file}`);
  }
}
const listingsDataJavascript = [
  ...new Set(
    Object.values(manifest)
      .filter((chunk) => isListingsDataChunk(chunk) && chunk.file.endsWith('.js'))
      .map((chunk) => chunk.file),
  ),
];
if (listingsDataJavascript.length === 0) {
  // Without the named chunk the snapshot would be counted as code again, or
  // not counted at all. Fail here so the check cannot go blind.
  throw new Error(
    'No "listings-data" chunk in the build. Check manualChunks in vite.config.ts.',
  );
}
const listingsDataSet = new Set(listingsDataJavascript);
for (const file of listingsDataJavascript) {
  if (initialSet.has(file)) {
    throw new Error(`The listings snapshot must never load with the first page: ${file}`);
  }
}
const deferredJavascript = [
  ...new Set(
    Object.values(manifest)
      .map((chunk) => chunk.file)
      .filter(
        (file) =>
          file.endsWith('.js') &&
          !initialSet.has(file) &&
          !mapEngineSet.has(file) &&
          !listingsDataSet.has(file),
      ),
  ),
];
const largestDeferredJavascriptRaw = deferredJavascript.reduce(
  (largest, file) => Math.max(largest, bytesFor(file)),
  0,
);

const checks = [
  {
    label: 'Initial JavaScript (raw)',
    actual: initialJavascriptRaw,
    budget: budgets.initialJavascriptRaw,
  },
  {
    label: 'Initial JavaScript (gzip)',
    actual: initialJavascriptGzip,
    budget: budgets.initialJavascriptGzip,
  },
  {
    label: 'Initial CSS (gzip)',
    actual: initialCssGzip,
    budget: budgets.initialCssGzip,
  },
  {
    label: 'Largest deferred JavaScript chunk (raw)',
    actual: largestDeferredJavascriptRaw,
    budget: budgets.largestDeferredJavascriptRaw,
  },
  {
    label: 'Map engine JavaScript, /map only (raw)',
    actual: sum(mapEngineJavascript, bytesFor),
    budget: budgets.mapEngineJavascriptRaw,
  },
  {
    label: 'Map engine JavaScript, /map only (gzip)',
    actual: sum(mapEngineJavascript, gzipBytesFor),
    budget: budgets.mapEngineJavascriptGzip,
  },
  {
    label: 'Listings snapshot JavaScript (raw)',
    actual: sum(listingsDataJavascript, bytesFor),
    budget: budgets.listingsDataJavascriptRaw,
    warnEarly: true,
  },
  {
    label: 'Listings snapshot JavaScript (gzip)',
    actual: sum(listingsDataJavascript, gzipBytesFor),
    budget: budgets.listingsDataJavascriptGzip,
    warnEarly: true,
  },
];

for (const check of checks) {
  const nearLimit =
    'warnEarly' in check && check.actual <= check.budget && check.actual > check.budget * WARN_AT;
  const status = check.actual > check.budget ? 'FAIL' : nearLimit ? 'WARN' : 'PASS';
  console.log(
    `${status} ${check.label}: ${kib(check.actual)} / ${kib(check.budget)}` +
      (nearLimit ? ' (over 75% of the limit; plan to stop bundling the whole catalog)' : ''),
  );
}

const failures = checks.filter((check) => check.actual > check.budget);
if (failures.length > 0) {
  throw new Error(
    `Bundle budget exceeded: ${failures.map((failure) => failure.label).join(', ')}`,
  );
}
