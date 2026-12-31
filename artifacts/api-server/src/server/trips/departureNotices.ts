import type { SupabaseClient } from "@supabase/supabase-js";
import { apiShutdown } from "../../lib/apiShutdown.js";
export type Departure = { trip: string; person: string; membership: string };
type Store = (client: SupabaseClient, trip: string, person: string, membership: string) => Promise<unknown>;

// JSON timestamps can differ by offset or trailing zeroes. Date alone drops
// the last three digits and can mistake a later membership for the old one.
export function sameMembership(a: string, b: string): boolean {
  const micros = (v: string) => (/\.(\d+)/.exec(v)?.[1] ?? "").padEnd(6, "0").slice(3);
  return Number.isFinite(Date.parse(a)) && Date.parse(a) === Date.parse(b) && micros(a) === micros(b);
}

/** Failed reads and uncertain writes leave the lease for the next process.
 * A terminal privacy decision is handled by the same store as the HTTP path. */
export async function deliverDeparture(client: SupabaseClient, store: Store, target?: Departure) {
  const { data, error } = await client.rpc("claim_trip_departure_notice", {
    p_trip: target?.trip ?? null, p_person: target?.person ?? null, p_membership: target?.membership ?? null,
  });
  if (error) throw error;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid departure claim");
  if (Object.keys(data).length === 0) return false;
  if (data.discarded === true) return true;
  const { trip, person, membership, lease } = data;
  if (![trip, person, membership, lease].every(v => typeof v === "string" && v.length > 0)
      || !Number.isFinite(Date.parse(membership))
      || (target && (trip !== target.trip || person !== target.person || !sameMembership(membership, target.membership)))) {
    throw new Error("Mismatched departure claim");
  }
  const failure = await store(client, trip, person, membership);
  if (failure != null) throw failure;
  const done = await client.rpc("finish_trip_departure_notice", {
    p_trip: trip, p_person: person, p_membership: membership, p_lease: lease,
  });
  if (done.error || done.data !== true) throw done.error ?? new Error("Departure lease changed");
  return true;
}

export function departurePass(getClient: () => SupabaseClient | null, store: Store, failed: (error: unknown) => void) {
  let busy = false;
  return async () => {
    if (busy) return;
    busy = true;
    try {
      const client = getClient();
      if (!client) return;
      for (let i = 0; i < 16 && !apiShutdown.stopping(); ++i) {
        if (!(await deliverDeparture(client, store))) break;
      }
    } catch (error) { failed(error); }
    finally { busy = false; }
  };
}
