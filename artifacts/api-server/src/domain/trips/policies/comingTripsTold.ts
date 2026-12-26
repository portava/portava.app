/**
 * Of these trips, the coming ones a reader may know of, with the people it may be said of: "Both going to …" beside a
 * person, "Heading to the same destination" in Compass.
 *
 * The trip's own page decides (openTrips). Whoever is not on the trip hears of it only while its organizer keeps it on the
 * profile, without the city when that page keeps it back, and not of a person who does not show their coming trips. What
 * cannot be read tells of nothing, and this never throws.
 */
import { openTrips } from "./tripView.js";

export interface ComingTripTold {
  /** Null when the trip's page keeps it from this reader. */
  city: string | null;
  country: string | null;
  people: string[];
}

export async function comingTripsTold(
  sc: any, readerId: string, peopleOfTrip: ReadonlyMap<string, string[]>, today: string,
): Promise<ComingTripTold[]> {
  if (peopleOfTrip.size === 0) return [];
  try {
    const [trips, silent] = await Promise.all([
      sc.from("trips")
        .select("id, owner_id, visibility, status, end_date, timezone, show_on_profile, show_destination_city, destination_city, destination_country")
        .in("id", [...peopleOfTrip.keys()]).in("status", ["planning", "upcoming", "active"]).gte("end_date", today),
      sc.from("profile_privacy_settings").select("user_id")
        .in("user_id", [...new Set([...peopleOfTrip.values()].flat())]).eq("show_upcoming_trips", false),
    ]);
    if (trips.error || silent.error) return [];
    const open = await openTrips(sc, readerId, trips.data ?? []), silentPeople = new Set((silent.data ?? []).map((r: any) => r.user_id));
    return (trips.data ?? []).flatMap((t: any) => {
      const opening = open.get(t.id), visitor = opening === "visitor", people = peopleOfTrip.get(t.id) ?? [];
      if (!opening || (visitor && t.show_on_profile === false)) return [];
      return [{
        city: visitor && t.show_destination_city === false ? null : t.destination_city ?? null,
        country: t.destination_country ?? null,
        people: visitor ? people.filter((id) => !silentPeople.has(id)) : people,
      }];
    });
  } catch {
    return [];
  }
}
