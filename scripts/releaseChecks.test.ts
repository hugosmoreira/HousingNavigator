import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const workflow = read('.github/workflows/quality-checks.yml');
const netlify = read('netlify.toml');

describe('release-check configuration', () => {
  it('runs every verification stage before the build and stops on failure', () => {
    expect(pkg.scripts.check.split(' && ')).toEqual([
      'npm run lint', 'npm test', 'npm run test:database', 'npm run build',
    ]);
    expect(pkg.scripts['test:database'].split(' && ')).toEqual([
      'node scripts/testResourceSourceDatabase.mjs',
      'node scripts/testScheduledSourceChecksDatabase.mjs',
      'node scripts/testCheckerHealthDatabase.mjs',
      'node scripts/testUsageCountsDatabase.mjs',
      'node scripts/testResourcePublicationDatabase.mjs',
      'node scripts/testWaitlistSecurityDatabase.mjs',
      'node scripts/testWaitlistServedCountiesDatabase.mjs',
      'node scripts/testAffordablePropertyLocationsDatabase.mjs',
      'node scripts/testAccountDeletionDatabase.mjs',
    ]);
  });

  it('runs the same gate in PR checks and Netlify builds', () => {
    expect(workflow).toContain('run: npm run check');
    expect(netlify).toMatch(/command\s*=\s*"npm run check"/);
    expect(workflow).toContain('run: npm ci --no-audit --no-fund');
  });

  it('keeps supported Node versions aligned', () => {
    const major = read('.nvmrc').trim();
    expect(major).toBe('22');
    expect(pkg.engines.node).toBe(major + '.x');
    expect(netlify).toContain('NODE_VERSION = "' + major + '"');
    expect(workflow).toContain('node-version-file: .nvmrc');
    expect(read('.github/workflows/indexnow.yml')).toContain('node-version-file: .nvmrc');
  });

  it('uses a pinned root development dependency for every database suite', () => {
    const version = pkg.devDependencies['@electric-sql/pglite'];
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.dependencies).not.toHaveProperty('@electric-sql/pglite');
    expect(lock.packages['node_modules/@electric-sql/pglite'].version).toBe(version);
    expect(lock.packages['node_modules/@electric-sql/pglite'].dev).toBe(true);
    for (const file of [
      'testResourceSourceDatabase.mjs',
      'testCheckerHealthDatabase.mjs',
      'testResourcePublicationDatabase.mjs',
      'testWaitlistSecurityDatabase.mjs',
      'testWaitlistServedCountiesDatabase.mjs',
      'testAffordablePropertyLocationsDatabase.mjs',
      'testAccountDeletionDatabase.mjs',
    ]) {
      const source = read('scripts/' + file);
      expect(source).toContain("from '@electric-sql/pglite'");
      expect(source).not.toContain('tmp/source-check-tests/node_modules');
    }
  });

  it('keeps PR checks read-only and separate from live credentials and refreshes', () => {
    expect(workflow).toMatch(/^  pull_request:$/m);
    expect(workflow).toMatch(/^  merge_group:$/m);
    expect(workflow).toMatch(/^  contents: read$/m);
    expect(workflow).toContain('persist-credentials: false');
    expect(workflow).not.toMatch(/pull_request_target|secrets\.|SUPABASE_SERVICE_ROLE_KEY|BUILD_HOOK/);
    expect(workflow).toContain("VITE_USE_SUPABASE: 'false'");
    expect(workflow).toContain("VITE_SUPABASE_URL: ''");
    expect(workflow).toContain("VITE_SUPABASE_ANON_KEY: ''");
    expect(workflow).toContain('timeout-minutes: 15');
    const actions = [...workflow.matchAll(/uses: ([^\s]+)@([^\s]+)/g)];
    expect(actions).toHaveLength(2);
    for (const [, , revision] of actions) expect(revision).toMatch(/^[a-f0-9]{40}$/);
  });

  it('keeps the build hook out of every workflow and behind a database claim', () => {
    const workflowDir = new URL('../.github/workflows/', import.meta.url);
    for (const file of readdirSync(workflowDir)) {
      expect(readFileSync(new URL(file, workflowDir), 'utf8'), file).not.toMatch(/BUILD_HOOK|build_hooks/i);
    }
    // Only the shared helper talks to the hook, and each function claims first.
    const functionDir = new URL('../netlify/functions/', import.meta.url);
    for (const file of readdirSync(functionDir)) {
      const source = readFileSync(new URL(file, functionDir), 'utf8');
      expect(source, file).not.toMatch(/build_hooks|trigger_branch/);
      const claims = [...source.matchAll(/rpc\/(claim_\w+|run_public_page_schedule)/g)];
      const builds = [...source.matchAll(/await startBuild\(/g)];
      expect(builds.length, file).toBeGreaterThan(0);
      expect(claims.length, file).toBeGreaterThanOrEqual(builds.length);
      for (const build of builds) expect(source.lastIndexOf('claim', build.index), file).toBeGreaterThan(-1);
      expect(source.indexOf(claims[0][0]), file).toBeLessThan(builds[0].index!);
    }
    expect(read('netlify/lib/publicPages.ts').match(/build_hooks/g)).toHaveLength(1); // validBuildHook only
  });

  it('writes the public page manifest in every build and never serves it stale', () => {
    expect(pkg.scripts.prerender).toBe('tsx scripts/prerender.ts && tsx scripts/writePublicPagesManifest.ts');
    expect(pkg.scripts.build).toContain('npm run prerender');
    expect(netlify).toMatch(/for = "\/\.well-known\/public-pages\.json"\s+\[headers\.values\]\s+Cache-Control = "no-store, max-age=0"/);
  });

  it('runs the refresh check on a nightly Netlify schedule, at most once a day', () => {
    const source = read('netlify/functions/public-pages-schedule.ts');
    const schedule = source.match(/export const config = \{ schedule: '([^']+)' \};/)?.[1];
    expect(schedule).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
  });
});
