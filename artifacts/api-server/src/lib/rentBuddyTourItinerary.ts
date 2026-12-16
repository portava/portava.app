import { z } from "zod";
import { ACCEPTED_STATUSES, isOneOf } from "./rentBuddyBookingStatus.js";

const stop = z.object({
  landmark: z.string().trim().min(1).max(100),
  kind: z.enum(["landmark", "museum", "market", "park", "viewpoint", "food"]),
  teaser: z.string().trim().max(180),
  details: z.string().trim().max(1200),
  minutes: z.number().int().min(1).max(1440).optional(),
  preview: z.boolean(),
  photoId: z.string().uuid().optional(),
}).strict();

const maxStoredRevision = 2_147_483_647;
const revision = z.number().int().nonnegative();

export const itinerarySnapshot = z.object({
  revision: revision.max(maxStoredRevision),
  stops: z.array(stop).max(20).refine(stops => stops.filter(s => s.preview).length <= 3, "Choose up to three preview landmarks."),
}).strict();

export const itineraryUpdate = itinerarySnapshot.extend({ revision: revision.max(maxStoredRevision - 1) });

export function tourPreview(stops: z.infer<typeof stop>[]) {
  return {
    totalStops: stops.length,
    stops: stops.filter(s => s.preview === true).slice(0, 3).map(({ landmark, kind, teaser, photoId }) => ({ landmark, kind, teaser, ...(photoId ? { hasPhoto: true } : {}) })),
  };
}

export function bookingHasTourAccess(status: unknown) {
  return isOneOf(ACCEPTED_STATUSES, status) || status === "in_progress" ||
    status === "completed_pending_traveler_confirmation" || status === "completed";
}
