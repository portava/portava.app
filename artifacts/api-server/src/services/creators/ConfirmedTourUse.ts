import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

const selection = z.object({
  used: z.literal(true),
  revision: z.number().int().positive().max(2_147_483_647),
  revisionKey: z.string().uuid(),
}).strict();

export async function offeredTourRevision(db: SupabaseClient, bookingId: string, travelerId: string, revision: number) {
  try {
    const { data, error } = await db.rpc("offer_booked_tour_use", {
      p_booking: bookingId, p_traveler: travelerId, p_revision: revision,
    });
    return !error && z.string().uuid().safeParse(data).success ? { revision, revisionKey: String(data) } : undefined;
  } catch {
    // The booked itinerary stays readable when the optional feature is unavailable.
    return undefined;
  }
}

export async function confirmTravelerService(
  db: SupabaseClient, bookingId: string, travelerId: string,
  fromStatus: "in_progress" | "completed_pending_traveler_confirmation", choice: unknown,
) {
  const args = { p_booking: bookingId, p_traveler: travelerId, p_from_status: fromStatus };
  const parsed = selection.safeParse(choice);
  if (parsed.success) {
    const result = await db.rpc("confirm_booking_with_tour_use", {
      ...args, p_revision: parsed.data.revision, p_revision_key: parsed.data.revisionKey,
    });
    // Only a named missing routine is known to have rejected the call before execution.
    if (result.error?.code !== "PGRST202" || !result.error.message.includes("confirm_booking_with_tour_use")) return result;
  }
  return db.rpc("confirm_traveler_booking_service", args);
}

export function tourUseReceipt(choice: unknown, rows: unknown) {
  return choice === undefined ? {} : { itineraryCounted: Array.isArray(rows) && rows[0]?.itinerary_counted === true };
}
