import { requireSupabase } from '../lib/supabaseClient';
import type { PublicationStatus } from '../lib/resourcePublication';

/**
 * Asks the server-side publication function. 'status' only reads. 'refresh' is
 * the admin's own request for a build. 'auto' is the open admin site asking
 * after a quiet period; the database decides whether a build starts.
 * Screens should go through publicPagesStore.ts so they share one result.
 */
export async function checkResourcePublication(action: 'status' | 'refresh' | 'auto' = 'status'): Promise<PublicationStatus> {
  const client = await requireSupabase();
  const { data, error } = await client.auth.getSession();
  if (error || !data.session) throw new Error('Sign in again to check publication.');
  const response = await fetch('/.netlify/functions/resource-publication', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + data.session.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }),
    signal: AbortSignal.timeout(55_000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.state) {
    throw new Error(result?.error ?? 'Website refresh could not be confirmed. Retry from Resources.');
  }
  return result;
}
