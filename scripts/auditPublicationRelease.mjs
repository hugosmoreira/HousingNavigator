// Read-only production preservation audit. Snapshots stay in ignored local storage.
import { readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'dotenv';
import assert from 'node:assert/strict';
import { readAllRows } from './readAllRows.mjs';
const [mode, envPath, snapshotPath] = process.argv.slice(2);
if (!['before', 'after'].includes(mode) || !envPath || !snapshotPath)
  throw new Error('Usage: before|after ENV_FILE IGNORED_SNAPSHOT_PATH');
const env = parse(readFileSync(envPath));
const data = {};
for (const table of ['resources', 'resource_service_areas', 'affordable_properties', 'waitlists']) {
  // Every page: a list cut at 1,000 rows would hide a changed or missing record.
  data[table] = await readAllRows({ baseUrl: env.VITE_SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY, table });
}
if (mode === 'before') writeFileSync(snapshotPath, JSON.stringify(data), { flag: 'wx' });
else assert.deepEqual(data, JSON.parse(readFileSync(snapshotPath, 'utf8')), 'Existing data changed during release. Inspect differences; never reset records.');
console.log(JSON.stringify({
  mode, preserved: mode === 'after',
  counts: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value.length])),
  published: data.resources.filter(row => row.published).length,
  drafts: data.resources.filter(row => !row.published).length,
}));
