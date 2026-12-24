/**
 * "Private" that somebody saved on the Compass Preferences page before that
 * page wrote to `location_preferences`. It is only in the copy of the page, so
 * whoever decides from `location_preferences` what others see reads it through
 * here: such a person counts as paused, also without a row of their own.
 * routes/locationPreferences.ts clears the copy when sharing is switched on.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readManyCompassChoices } from "./compassChoices.js";

/**
 * The answer of a read of `location_preferences` as it counts. `people` is one
 * id for a single row (maybeSingle), or the ids of a list that selects user_id.
 * `chosen`: the choices of these people, if the caller reads them anyway.
 * A copy that cannot be read is an error, as the preferences themselves are.
 */
export async function withPrivateCopy<R extends { data: any; error: any }>(
  db: SupabaseClient, people: string | readonly string[], read: PromiseLike<R>,
  chosen?: ReturnType<typeof readManyCompassChoices>,
): Promise<{ data: any; error: any }> {
  const ids = typeof people === "string" ? [people] : people;
  const [own, choices] = await Promise.all([read, chosen ?? readManyCompassChoices(db, ids)]);
  if (own.error) return own;
  if (!choices) return { data: null, error: { message: "the Compass copy of the location privacy could not be read" } };
  const hidden = new Set([...choices].filter(([, one]) => one.storedLocationMode === "private").map(([id]) => id));
  if (hidden.size === 0) return own;
  const paused = (id: string, row: object | null | undefined) => ({ user_id: id, ...row, sharing_paused: true });
  if (typeof people === "string") return { data: paused(people, own.data), error: null };
  // No list at all is no answer (an empty 404); each caller refuses that itself.
  if (!Array.isArray(own.data)) return own;
  const rows = own.data.map((row: any) => (hidden.delete(row.user_id) ? paused(row.user_id, row) : row));
  return { data: [...rows, ...[...hidden].map((id) => paused(id, null))], error: null };
}
