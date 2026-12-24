import { describe, expect, it, vi } from 'vitest';
import { REST_PAGE_SIZE, readAllRows } from './readAllRows.mjs';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** A fake REST endpoint that honors `limit` and `offset` like the real one. */
function fakeService(count, { failOnPage } = {}) {
  const rows = Array.from({ length: count }, (_, id) => ({ id }));
  return vi.fn(async (address) => {
    const url = new URL(address);
    const limit = Number(url.searchParams.get('limit'));
    const offset = Number(url.searchParams.get('offset'));
    if (failOnPage && offset / limit + 1 === failOnPage) return json({ message: 'boom' }, 500);
    return json(rows.slice(offset, offset + limit));
  });
}

const options = { baseUrl: 'https://example.supabase.co/', key: 'public-key', table: 'resources_public' };

describe('readAllRows', () => {
  it('returns all 2,500 rows, in order, when the list spans several pages', async () => {
    const fetchImpl = fakeService(2500);

    const rows = await readAllRows({ ...options, query: 'select=*&published=eq.true', fetchImpl });

    expect(rows).toHaveLength(2500);
    expect(rows.every((row, index) => row.id === index)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(fetchImpl.mock.calls[0][0]).toBe(
      'https://example.supabase.co/rest/v1/resources_public?select=*&published=eq.true&order=id&limit=500&offset=0',
    );
    expect(fetchImpl.mock.calls[5][0]).toContain('&offset=2500');
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({
      apikey: 'public-key',
      Authorization: 'Bearer public-key',
    });
  });

  it('reads a short list in one request and keeps the requested order', async () => {
    const fetchImpl = fakeService(13);

    expect(await readAllRows({ ...options, order: 'name,id', fetchImpl })).toHaveLength(13);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toContain('?select=*&order=name,id&limit=500&offset=0');
  });

  it('asks once more when the last page is exactly full', async () => {
    const fetchImpl = fakeService(REST_PAGE_SIZE);

    expect(await readAllRows({ ...options, fetchImpl })).toHaveLength(REST_PAGE_SIZE);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('fails the whole read when page 2 fails, instead of returning part of the list', async () => {
    const fetchImpl = fakeService(2500, { failOnPage: 2 });

    await expect(readAllRows({ ...options, fetchImpl })).rejects.toThrow(
      'Could not read resources_public: the data service answered HTTP 500 on page 2.',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('fails when a page is not a list of rows', async () => {
    const fetchImpl = vi.fn(async () => json({ message: 'not rows' }));

    await expect(readAllRows({ ...options, fetchImpl })).rejects.toThrow(
      'Could not read resources_public: page 1 was not a list of rows.',
    );
  });

  it('stops instead of looping forever when the service ignores the offset', async () => {
    const fetchImpl = vi.fn(async () => json([{ id: 1 }]));

    await expect(readAllRows({ ...options, pageSize: 1, fetchImpl })).rejects.toThrow(
      'Could not read resources_public: it has more than 400 rows.',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(400);
  });
});
