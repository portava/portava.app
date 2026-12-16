import { matchesZonedInstant } from "../invariants/TripRecurrence.js";
import { z } from "zod";

// An admin reviews a finite set of actual local instants. Both offsets in a
// repeated hour are meaningful. A wall time in a DST gap is never guessed.
const instant = z.string().datetime({offset:true}).regex(/T\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/);
export const reviewedVenueHours = z.object({
  zone: z.string().min(1).max(80).regex(/^(UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/),
  from: instant,
  until: instant,
  windows: z.array(z.object({opensAt:instant, closesAt:instant}).strict()).max(64),
}).strict().refine(({zone,from,until,windows}) => {
  const matches = (stamp: string) => matchesZonedInstant(stamp, zone);
  const start=Date.parse(from), end=Date.parse(until);
  return start<end && matches(from) && matches(until) && windows.every(({opensAt,closesAt})=>
    matches(opensAt) && matches(closesAt) && start<=Date.parse(opensAt) &&
    Date.parse(opensAt)<Date.parse(closesAt) && Date.parse(closesAt)<=end);
}, "Use dated venue hours with an explicit local offset inside the reviewed interval");

export type ReviewedVenueHours = z.infer<typeof reviewedVenueHours>;
