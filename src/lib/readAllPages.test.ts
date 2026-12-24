import { describe, expect, it, vi } from 'vitest';
import { READ_PAGE_SIZE, readAllPages } from './readAllPages';

interface Row {
  id: number;
}

function fakeTable(count: number) {
  const rows: Row[] = Array.from({ length: count }, (_, id) => ({ id }));
  return vi.fn(async (from: number, to: number) => ({
    data: rows.slice(from, to + 1),
    error: null,
  }));
}

describe('readAllPages', () => {
  it('returns all 2,500 rows, in order, when the list spans several pages', async () => {
    const readPage = fakeTable(2500);

    const rows = await readAllPages<Row>(readPage);

    expect(rows).toHaveLength(2500);
    expect(rows.every((row, index) => row.id === index)).toBe(true);
    expect(readPage.mock.calls).toEqual([
      [0, 499],
      [500, 999],
      [1000, 1499],
      [1500, 1999],
      [2000, 2499],
      [2500, 2999],
    ]);
  });

  it('reads a short list in one request', async () => {
    const readPage = fakeTable(271);

    expect(await readAllPages<Row>(readPage)).toHaveLength(271);
    expect(readPage).toHaveBeenCalledTimes(1);
  });

  it('asks once more when the last page is exactly full', async () => {
    const readPage = fakeTable(READ_PAGE_SIZE);

    expect(await readAllPages<Row>(readPage)).toHaveLength(READ_PAGE_SIZE);
    expect(readPage).toHaveBeenCalledTimes(2);
  });

  it('fails the whole read when page 2 fails, instead of returning part of the list', async () => {
    const failure = new Error('page 2 failed');
    const table = fakeTable(2500);
    const readPage = vi.fn(async (from: number, to: number) =>
      from === READ_PAGE_SIZE ? { data: null, error: failure } : table(from, to),
    );

    await expect(readAllPages<Row>(readPage)).rejects.toBe(failure);
    expect(readPage).toHaveBeenCalledTimes(2);
  });

  it('treats a missing page as empty and honors a custom page size', async () => {
    expect(await readAllPages<Row>(async () => ({ data: null, error: null }))).toEqual([]);

    const readPage = fakeTable(5);
    expect(await readAllPages<Row>(readPage, 2)).toHaveLength(5);
    expect(readPage).toHaveBeenCalledTimes(3);
  });
});
