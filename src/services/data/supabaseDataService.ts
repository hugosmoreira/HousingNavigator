/**
 * Supabase-backed implementation of `DataService`.
 *
 * Reads only `published = true` rows — RLS enforces this even if a bug
 * here forgets the filter. `getDecisionRules` still returns the static
 * JSON: rules are not edited from the admin CMS in this phase.
 *
 * Reads go through the `resources_public` / `waitlists_public` views
 * (migration 0007), which expose only public columns — never the
 * admin-only `internal_notes`. The anon role is additionally column-grant
 * restricted at the DB so it cannot select `internal_notes` even via a
 * hand-crafted PostgREST request against the base tables.
 *
 * Each list is read in pages, in `id` order (see `lib/readAllPages`), because
 * the API returns at most 1,000 rows per request and gives no error when it
 * cuts a list. The `service_areas` of a resource arrive inside its own row,
 * so they are never cut.
 *
 * Activated by setting `VITE_USE_SUPABASE=true` along with
 * `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`. See
 * `services/data/index.ts` for the env-gated switch.
 */

import rulesData from '../../data/decisionRules.json';
import { createEntitySlug } from '../../lib/entityRoutes';
import { requireSupabase } from '../../lib/supabaseClient';
import {
  programFromResourceRow,
  affordablePropertyFromRow,
  waitlistFromRow,
} from './mappers';
import type { AffordablePropertyRow, ResourceRow, WaitlistRow } from './dbTypes';
import type { DataService } from './types';
import type { DecisionRule } from '../../types';
import { STATIC_PROGRAMS } from './staticDataService';

const RULES = rulesData as unknown as DecisionRule[];
const STATIC_RESOURCE_ROUTE_IDS = new Map(
  STATIC_PROGRAMS.map((program) => [
    createEntitySlug(program.program_name, program.county),
    program.route_id ?? program.id,
  ]),
);

/**
 * Every published row of one public view.
 *
 * The paging helper is loaded on demand, together with the data client, on
 * purpose. The admin screens share the helper, so a normal import would make
 * it one more file in the list that the first-load script keeps for every
 * public page, and that script is at its size limit
 * (scripts/checkBundleBudget.ts). Loaded this way, it costs the first page
 * nothing and adds no waiting: the much larger data client loads alongside.
 */
async function readPublished<T>(view: string): Promise<T[]> {
  const [client, { readAllPages }] = await Promise.all([
    requireSupabase(),
    import('../../lib/readAllPages'),
  ]);
  return readAllPages<T>((from, to) =>
    client.from(view).select('*').eq('published', true).order('id').range(from, to),
  );
}

function attachStableResourceRoute(row: ResourceRow) {
  const program = programFromResourceRow(row);
  const routeId = STATIC_RESOURCE_ROUTE_IDS.get(
    createEntitySlug(program.program_name, program.county),
  );
  return routeId ? { ...program, route_id: routeId } : program;
}

export const supabaseDataService: DataService = {
  async getPrograms() {
    return (await readPublished<ResourceRow>('resources_public')).map(attachStableResourceRoute);
  },

  async getDecisionRules() {
    return RULES;
  },

  async getWaitlists() {
    return (await readPublished<WaitlistRow>('waitlists_public')).map(waitlistFromRow);
  },

  async getAffordableProperties() {
    return (await readPublished<AffordablePropertyRow>('affordable_properties_public')).map(
      affordablePropertyFromRow,
    );
  },
};
