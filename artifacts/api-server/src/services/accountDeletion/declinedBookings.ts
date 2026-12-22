/** Declined bookings that go with an account.
 *
 * The owner ruled on 2026-12-22: a declined booking does not block a deletion
 * unless a legal, financial or dispute hold applies on its own. Its ledger entries
 * go with it when they cancel out and no money was collected. Every other ledger row
 * stays under 3510. The database decides which bookings that covers (4409), so the
 * answer before the claim and the removal after it follow one rule.
 *
 * Without 4409 nothing changes: a declined booking holds the account as before. */
const NOT_INSTALLED: readonly unknown[] = ['PGRST202', '42883', 'SCHEMA_MISSING'];

/** `ledger`: an entry of another booking names them. `buddy`: another booking of
 * somebody else needs their Buddy profile. */
export interface DeclinedBookings { bookings: ReadonlySet<string>; ledger: boolean; buddy: boolean }
export type DeclinedRead = { state: 'ok'; found: DeclinedBookings } | { state: 'not_installed' } | { state: 'unreadable'; error: unknown };

export async function readDeclinedBookings(sc: any, userId: string): Promise<DeclinedRead> {
  const { data, error } = await sc.rpc('declined_bookings_to_erase', { p_user: userId });
  if (error) return NOT_INSTALLED.includes(error.code) ? { state: 'not_installed' } : { state: 'unreadable', error };
  if (!Array.isArray(data?.bookings) || typeof data.ledger !== 'boolean' || typeof data.buddy !== 'boolean') return { state: 'unreadable', error: null };
  return { state: 'ok', found: { bookings: new Set(data.bookings), ledger: data.ledger, buddy: data.buddy } };
}

export interface ErasureClaim { p_actor: string; p_admin: string; p_request: string; p_token: string; p_generation: string; p_policy: string; p_worker: string }
/** Removes them in one transaction, only for the deletion that holds the claim. The
 * holds are read once more after this, so one that could not go still stops the end. */
export async function eraseDeclinedBookings(sc: any, claim: ErasureClaim): Promise<number | void> {
  const { data, error } = await sc.rpc('erase_declined_bookings', { p_actor: claim.p_actor, p_admin: claim.p_admin, p_request: claim.p_request,
    p_token: claim.p_token, p_generation: claim.p_generation, p_policy: claim.p_policy, p_worker: claim.p_worker });
  if (NOT_INSTALLED.includes(error?.code)) return;
  if (error || !Number.isInteger(data)) throw new Error(`Declined bookings could not be erased${error?.message ? `: ${error.message}` : ''}`);
  return data;
}
