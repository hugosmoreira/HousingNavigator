import { beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeRow {
  id: string;
  published: boolean;
  [column: string]: unknown;
}

interface RecordedRequest {
  view: string;
  filter: [string, unknown] | null;
  order: string | null;
  from: number;
  to: number;
}

const fake = vi.hoisted(() => ({
  tables: {} as Record<string, FakeRow[]>,
  requests: [] as RecordedRequest[],
  failOnRequest: 0,
}));

// A stand-in for the data client. Like the real API, it only returns the
// rows that the request's filter, order and range ask for.
vi.mock('../../lib/supabaseClient', () => ({
  requireSupabase: async () => ({
    from(view: string) {
      const request = { view, filter: null as [string, unknown] | null, order: null as string | null };
      const builder = {
        select: () => builder,
        eq(column: string, value: unknown) {
          request.filter = [column, value];
          return builder;
        },
        order(column: string) {
          request.order = column;
          return builder;
        },
        async range(from: number, to: number) {
          fake.requests.push({ ...request, from, to });
          if (fake.requests.length === fake.failOnRequest) {
            return { data: null, error: { message: 'the data service is down' } };
          }
          const rows = fake.tables[view]
            .filter((row) => !request.filter || row[request.filter[0]] === request.filter[1])
            .sort((a, b) => (request.order ? a.id.localeCompare(b.id) : 0));
          return { data: rows.slice(from, to + 1), error: null };
        },
      };
      return builder;
    },
  }),
}));

import { supabaseDataService } from './supabaseDataService';

const id = (index: number) => `row-${String(index).padStart(5, '0')}`;

function resourceRows(count: number): FakeRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: id(index),
    name: `Resource ${index}`,
    category: 'rent_assistance',
    county: 'Multnomah',
    who_it_helps: [],
    application_method: 'online',
    referral_required: false,
    priority_score: 0,
    published: true,
  }));
}

beforeEach(() => {
  fake.tables = {};
  fake.requests = [];
  fake.failOnRequest = 0;
});

describe('supabaseDataService', () => {
  it('returns every published resource when the list is longer than one page', async () => {
    // Stored out of order, with one draft, to prove the order and the filter are requested.
    fake.tables.resources_public = [
      ...resourceRows(1200).reverse(),
      { ...resourceRows(1)[0], id: 'row-draft', published: false },
    ];

    const programs = await supabaseDataService.getPrograms();

    expect(programs).toHaveLength(1200);
    expect(programs.every((program, index) => program.id === id(index))).toBe(true);
    expect(fake.requests).toEqual([
      { view: 'resources_public', filter: ['published', true], order: 'id', from: 0, to: 499 },
      { view: 'resources_public', filter: ['published', true], order: 'id', from: 500, to: 999 },
      { view: 'resources_public', filter: ['published', true], order: 'id', from: 1000, to: 1499 },
    ]);
  });

  it('fails instead of returning part of a list when a later page fails', async () => {
    fake.tables.resources_public = resourceRows(1200);
    fake.failOnRequest = 2;

    await expect(supabaseDataService.getPrograms()).rejects.toEqual({
      message: 'the data service is down',
    });
  });

  it('reads waitlists and affordable properties from their public views, in pages', async () => {
    fake.tables.waitlists_public = Array.from({ length: 501 }, (_, index) => ({
      id: id(index),
      housing_authority: 'Housing Authority',
      program_name: null,
      county: 'Lane',
      status: 'open',
      published: true,
    }));
    fake.tables.affordable_properties_public = Array.from({ length: 3 }, (_, index) => ({
      id: id(index),
      name: `Property ${index}`,
      property_type: 'affordable_apartments',
      city: 'Eugene',
      county: 'Lane',
      state: 'OR',
      priority_score: 0,
      published: true,
    }));

    expect(await supabaseDataService.getWaitlists()).toHaveLength(501);
    expect(await supabaseDataService.getAffordableProperties()).toHaveLength(3);
    expect(fake.requests.map(({ view, from }) => [view, from])).toEqual([
      ['waitlists_public', 0],
      ['waitlists_public', 500],
      ['affordable_properties_public', 0],
    ]);
    expect(fake.requests.every((request) => request.order === 'id' && request.filter?.[0] === 'published')).toBe(true);
  });
});
