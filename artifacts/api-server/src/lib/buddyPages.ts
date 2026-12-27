import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * A booking names its Buddy by the number of the Buddy's page (rent_buddy_profiles.id), never by the account, while its
 * traveler is an account. Comparing `buddy_id` with a person finds nothing and reports no error, so whoever asks
 * "is this person the Buddy" reads the pages first. The map goes from the page to its account.
 */
export async function buddyPages(
  sc: SupabaseClient,
  by: "user_id" | "id",
  ids: readonly string[],
): Promise<{ pages: Map<string, string>; error: { code?: string; message: string } | null }> {
  const pages = new Map<string, string>(), wanted = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < wanted.length; i += 100) {
    const { data, error } = await sc.from("rent_buddy_profiles").select("id, user_id").in(by, wanted.slice(i, i + 100));
    if (error) return { pages: new Map(), error };
    for (const p of (data ?? []) as { id: string; user_id: string | null }[]) if (p.user_id) pages.set(p.id, p.user_id);
  }
  return { pages, error: null };
}

/** The filter for the bookings between two people, whichever of them is the Buddy. Null when neither has a page: there is none. */
export function bookingsBetween(pages: ReadonlyMap<string, string>, a: string, b: string): string | null {
  const sides = [...pages].flatMap(([page, who]) => who === a ? [`and(buddy_id.eq.${page},traveler_id.eq.${b})`] : who === b ? [`and(buddy_id.eq.${page},traveler_id.eq.${a})`] : []);
  return sides.length ? sides.join(",") : null;
}
