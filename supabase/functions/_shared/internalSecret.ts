/** Constant-time comparison for the shared cron secret. Hashing both sides hides length and prefix matches. */
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const viewA = new Uint8Array(hashA);
  const viewB = new Uint8Array(hashB);
  let difference = 0;
  for (let i = 0; i < viewA.length; i++) difference |= viewA[i] ^ viewB[i];
  return difference === 0;
}
