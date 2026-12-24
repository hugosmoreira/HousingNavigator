// Shared by the site, the admin screens and the import scripts (through
// src/lib/readAllPages.ts) and by the Edge Functions. Keep it free of imports
// so it runs in the browser, in Node and in Deno. Tests: src/lib/readAllPages.test.ts.

/**
 * Rows asked for per request. The data service returns at most 1,000 rows per
 * request and gives no error when it cuts a list short. Asking for half of
 * that keeps every page well inside the limit.
 */
export const READ_PAGE_SIZE = 500;

interface PageAnswer {
  data: unknown;
  error: unknown;
}

/**
 * Reads a whole list, one page at a time, until a short page arrives.
 *
 * `readPage` must return the rows from `from` to `to` in a fixed order that
 * ends on a unique column, usually `.order('id').range(from, to)`. An error on
 * any page fails the whole read, so a caller never gets part of a list.
 */
export async function readAllPages<T>(
  readPage: (from: number, to: number) => PromiseLike<PageAnswer>,
  pageSize = READ_PAGE_SIZE,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await readPage(from, from + pageSize - 1);
    if (error) throw error;
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}
