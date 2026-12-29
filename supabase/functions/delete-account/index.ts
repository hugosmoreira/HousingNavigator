// Supabase Edge Function — `delete-account`
//
// A signed-in person deletes their own account, from the mobile app or from
// the website. Apple and Google both require that an app which lets people
// create an account also lets them delete it.
//
// Request:  POST, `Authorization: Bearer <the person's access token>`,
//           JSON body {"confirm":"DELETE"}
// Answers:  200 {"deleted":true}, or {"error":"<code>"} with 400, 401, 403,
//           405 or 500. The rules and the calls are in
//           ../_shared/accountDeletion.ts and are covered by
//           src/security/accountDeletion.test.ts. This file only connects
//           them to the Supabase runtime.
//
// What is deleted: the Supabase Auth user (email, password, sessions) and,
// through `on delete cascade` on auth.users, the person's rows in profiles,
// saved_resources, waitlist_alerts and notification_events. The function
// then reads the three tables it is allowed to read and answers 200 only
// when no row is left. scripts/testAccountDeletionDatabase.mjs proves the
// cascade on the real migration.
//
// Who is refused: administrators (they are removed by hand, see
// supabase/README.md) and accounts an administrator has blocked (deleting
// one would also delete the block).
//
// Nothing personal is logged: no id, no email, no token.
//
// Needs no secret beyond the Supabase defaults (SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY) and no migration.
//
// Deployed with JWT verification disabled because the function itself calls
// auth.getUser(token) before it does anything, like `admin-users`:
//   supabase functions deploy delete-account --no-verify-jwt

// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference lib="deno.ns" />

// @ts-expect-error — npm imports are resolved by the Supabase Deno runtime.
import { createClient } from 'npm:@supabase/supabase-js@2';
// @ts-expect-error — Deno standard library import.
import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import {
  type DeletionAdminClient,
  handleAccountDeletion,
  supabaseAccountDeletionDeps,
} from '../_shared/accountDeletion.ts';

let admin: DeletionAdminClient | null = null;

function getClient(): DeletionAdminClient {
  if (admin) return admin;
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) throw new Error('missing Supabase environment');
  admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  }) as DeletionAdminClient;
  return admin;
}

const deps = supabaseAccountDeletionDeps(getClient, (message) => console.log(message));

serve((req: Request) => handleAccountDeletion(req, deps));
