import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

// Both reads use the same JSONB projection, including the proposal's services,
// add-ons and payment mode. SQL compares the actual snapshot under a row lock.
export async function readMarketOffer(db: SupabaseClient, traveler: string, offer: string) {
  const result = await db.rpc("rab_market_offer_terms", { p_actor: traveler, p_offer: offer });
  if (result.error) throw result.error;
  if (!result.data) return null;
  return {
    terms: result.data,
    version: createHash("sha256").update(JSON.stringify(result.data)).digest("hex"),
  };
}
