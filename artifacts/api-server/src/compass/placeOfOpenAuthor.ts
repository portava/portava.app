import type { SupabaseClient } from "@supabase/supabase-js";
import { placesOfOpenAuthors } from "../lib/discoveryCacheEligibility.js";

/**
 * One catalog place by its id, with the questions that the lists ask: is it
 * active, and may this person be shown what its author added? A muted author's
 * place stays, because the person asks for this very one. `error` also when who
 * added it could not be checked; who that is never comes back.
 */
export async function placeOfOpenAuthor(sc: SupabaseClient, userId: string, placeId: string, columns: string): Promise<{ data: any; error: unknown }> {
  const { data, error } = await sc.from("discovery_places").select(columns + ", submitted_by").eq("id", placeId).eq("status", "active").maybeSingle();
  if (error || !data) return { data: null, error };
  const open = await placesOfOpenAuthors(sc, userId, [data as any], "Compass place by its id", { suggested: false });
  if (!open.readable) return { data: null, error: new Error("Who added the place could not be checked") };
  if (open.rows.length === 0) return { data: null, error: null };
  const { submitted_by: _author, ...place } = data as any;
  return { data: place, error: null };
}
