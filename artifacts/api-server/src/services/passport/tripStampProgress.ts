import type { SupabaseClient } from "@supabase/supabase-js";
import { countEvidencedCompletedTrips } from "./tripCompletionPresence.js";

export const TRIP_STAMP_TARGETS = { road_warrior: 5, frequent_flyer: 10 } as const;

export function tripGoalDescription(target: number) {
  return `Complete ${target} trips you organize and check in on each one.`;
}

export async function tripStampProgress(sc: SupabaseClient, userId: string) {
  try {
    const { data: defs, error } = await sc.from("stamp_definitions")
      .select("id, slug, name, starts_at, ends_at").eq("is_active", true).in("slug", Object.keys(TRIP_STAMP_TARGETS));
    if (error || !defs?.length) return [];
    const { data: awards, error: readError } = await sc.from("user_stamps")
      .select("stamp_definition_id").eq("user_id", userId).in("stamp_definition_id", defs.map(d => d.id));
    // A revoked one-shot award must not be advertised as earnable again.
    if (readError || !Array.isArray(awards)) return [];
    const now = Date.now();
    const remaining = defs.filter(d => !awards.some(a => a.stamp_definition_id === d.id)
      && (!d.starts_at || Date.parse(d.starts_at) <= now)
      && (!d.ends_at || Date.parse(d.ends_at) > now));
    if (!remaining.length) return [];
    const { count } = await countEvidencedCompletedTrips(sc, userId);
    if (count == null) return [];
    return remaining.flatMap(d => {
      const target = TRIP_STAMP_TARGETS[d.slug as keyof typeof TRIP_STAMP_TARGETS];
      return count < target ? [{
        stamp_definition_id: d.id, stamp_definitions: { ...d, description: tripGoalDescription(target) },
        progress_count: count, progress_target: target,
      }] : [];
    });
  } catch {
    // A failed milestone read cannot erase valid progress on unrelated stamps.
    return [];
  }
}
