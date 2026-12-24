// Reads a whole table or view from the data service's REST address, one page
// at a time. For build scripts, operator tools and the production check.
//
// The service returns at most 1,000 rows per request and gives no error when
// it cuts a list short. This file has no dependencies, so the production
// check can run it without `npm ci`.

/** Rows asked for per request: half the service limit. */
export const REST_PAGE_SIZE = 500;

// Stops a runaway loop if the service ever ignores `offset`. 200,000 rows is
// far more than the catalog will hold.
const MAX_PAGES = 400;

/**
 * @typedef {object} ReadAllRowsOptions
 * @property {string} baseUrl Project address, for example https://abc.supabase.co
 * @property {string} key API key sent with every request.
 * @property {string} table Table or view name.
 * @property {string} [query] Filters and columns, for example `select=*&published=eq.true`. No `order`, `limit` or `offset`.
 * @property {string} [order] Sort order. It must end on a unique column.
 * @property {number} [pageSize]
 * @property {number} [timeoutMs] Time allowed for each page.
 * @property {typeof fetch} [fetchImpl]
 */

/**
 * Returns every matching row, in order. Any failed page fails the whole read,
 * so a caller never gets part of a list.
 *
 * @template [T=Record<string, unknown>]
 * @param {ReadAllRowsOptions} options
 * @returns {Promise<T[]>}
 */
export async function readAllRows({
  baseUrl,
  key,
  table,
  query = 'select=*',
  order = 'id',
  pageSize = REST_PAGE_SIZE,
  timeoutMs = 20_000,
  fetchImpl = fetch,
}) {
  const address = `${baseUrl.replace(/\/+$/, '')}/rest/v1/${table}?${query}&order=${order}&limit=${pageSize}`;
  /** @type {T[]} */
  const rows = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const response = await fetchImpl(`${address}&offset=${page * pageSize}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new Error(
        `Could not read ${table}: the data service answered HTTP ${response.status} on page ${page + 1}.`,
      );
    }
    const body = await response.json();
    if (!Array.isArray(body)) {
      throw new Error(`Could not read ${table}: page ${page + 1} was not a list of rows.`);
    }
    rows.push(...body);
    if (body.length < pageSize) return rows;
  }
  throw new Error(`Could not read ${table}: it has more than ${MAX_PAGES * pageSize} rows.`);
}
