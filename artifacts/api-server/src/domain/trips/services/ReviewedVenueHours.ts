import { matchesZonedInstant } from "../invariants/TripRecurrence.js"; import { crewCopyOf } from "../../../services/hiddenGems/gemPlanItems.js";
import { z } from "zod"; import { readTripPlaceCatalogIds } from "./TripPlaceCatalogIds.js";
import { mayVisitWithoutHours, openMinutesAfterArrival, primitiveFor } from "./TripExperienceCompiler.js";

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

export interface VenueAccessEvidence { place_id: string; verified: string[]; party: number; starts_s: number; ends_s: number }

/** Keyed by lower-case place id. `unread` is a failed or unusable read, which is
 * not the same answer as "this place has no current review". */
export interface VenueReviews {
  access: Map<string, VenueAccessEvidence>;
  schedules: Map<string, ReviewedVenueHours>;
  unread: Set<string>;
  /** The registry marks the place closed, withheld or merged, or it was reviewed once and that review is no longer
   * current. The open-air exception is only for a place nobody ever reviewed (owner decision of 2026-12-22, D5-1). */
  lapsed: Set<string>;
}

const BATCH = 128;
// `unverified` is not in this list: such a place was only never confirmed.
const GONE = ["closed", "temporarily_closed", "moved", "duplicate"];
const VIEW_ABSENT = ["SCHEMA_MISSING", "PGRST205", "42P01"];

/** For places without a current review. Before 4335 nobody can tell whether a review is current, so `reviews` is false. */
async function readLapsed(sc: any, ids: string[], out: VenueReviews, reviews: boolean): Promise<void> {
  if (!ids.length) return;
  const [places, visits] = await Promise.all([
    sc.from("places").select("id, status, moderation_status, merged_into_place_id").in("id", ids).limit(BATCH),
    reviews ? sc.from("discovery_menu_visits").select("place_id").in("place_id", ids).eq("kind", "place").limit(BATCH) : { data: [], error: null },
  ]);
  const neverReviewed = visits.error && VIEW_ABSENT.includes(visits.error.code);
  if (places.error || !Array.isArray(places.data) || (!neverReviewed && (visits.error || !Array.isArray(visits.data)))) {
    for (const id of ids) out.unread.add(id);
    return;
  }
  for (const p of places.data as { id: string; status: string; moderation_status: string; merged_into_place_id: string | null }[]) {
    if (GONE.includes(p.status) || (p.moderation_status ?? "visible") !== "visible" || p.merged_into_place_id) out.lapsed.add(p.id);
  }
  if (!neverReviewed) for (const v of visits.data as { place_id: string }[]) out.lapsed.add(v.place_id);
}

/** Access and hours from one reviewed version of each place, every place read. */
export async function readVenueReviews(sc: any, placeIds: readonly string[], nowMs: number, withAccess: boolean): Promise<VenueReviews> {
  const out: VenueReviews = { access: new Map(), schedules: new Map(), unread: new Set(), lapsed: new Set() };
  const all = [...new Set(placeIds.map(id => id.toLowerCase()))];
  const batches = Array.from({ length: Math.ceil(all.length / BATCH) }, (_, i) => all.slice(i * BATCH, (i + 1) * BATCH));
  await Promise.all(batches.map(async ids => {
    const result = await sc.from("trip_opportunity_place_reviews")
      .select("place_id, verified, party, starts_s, ends_s, observed_s, until_s, opening_hours")
      .in("place_id", ids).limit(BATCH);
    if (result.error && VIEW_ABSENT.includes(result.error.code)) {
      // Before 4335 no reviewed hours exist. The 4319 view still proves access.
      await readLapsed(sc, ids, out, false);
      if (!withAccess) return;
      const old = await sc.from("trip_opportunity_place_access").select("place_id, verified, party, starts_s, ends_s")
        .in("place_id", ids).limit(BATCH);
      if (!old.error) for (const row of (old.data ?? []) as VenueAccessEvidence[]) {
        if (Array.isArray(row.verified)) out.access.set(row.place_id, row);
      }
      return;
    }
    if (result.error || !Array.isArray(result.data)) { for (const id of ids) out.unread.add(id); return; }
    const current = new Set<string>();
    for (const row of result.data as (VenueAccessEvidence & { opening_hours: unknown; observed_s: number; until_s: number })[]) {
      if (!Number.isSafeInteger(row.observed_s) || !Number.isSafeInteger(row.until_s) ||
          row.observed_s * 1000 > nowMs || row.until_s * 1000 <= nowMs) continue;
      current.add(row.place_id);
      if (withAccess && Array.isArray(row.verified)) out.access.set(row.place_id, row);
      if (row.opening_hours === null || row.opening_hours === undefined) continue;
      const hours = reviewedVenueHours.safeParse(row.opening_hours);
      if (hours.success) out.schedules.set(row.place_id, hours.data); else out.unread.add(row.place_id);
    }
    await readLapsed(sc, ids.filter(id => !current.has(id)), out, true);
  }));
  return out;
}

export type ProposedVenueCheck = { ok: true } | { ok: false; unread: boolean; detail: string };

/** A replan's fallback venue is checked when it is PROPOSED; the crew may accept
 * hours later, and the kernel then writes the proposed times as they stand. Read
 * the venue's current review again before that write. Anything other than a
 * pending replan add of a compiled experience has no venue to recheck here. */
export async function checkProposedVenue(sc: any, tripId: string, proposalId: string, nowMs: number): Promise<ProposedVenueCheck> {
  const unread = { ok: false as const, unread: true, detail: "The venue's current hours could not be checked. Nothing was added; try again." };
  const { data: proposal, error } = await sc.from("trip_proposals").select("id, status, payload_json")
    .eq("id", proposalId).eq("trip_id", tripId).maybeSingle();
  if (error) return unread;
  const p = proposal?.payload_json;
  if (!p || proposal.status !== "pending" || p.source !== "replan" || p.op !== "add" || typeof p.experienceId !== "string") return { ok: true };
  const candidateId = p.experienceId.slice(p.experienceId.lastIndexOf(":") + 1);
  const starts = Date.parse(String(p.plan?.starts_at)), ends = Date.parse(String(p.plan?.ends_at));
  const { data: idea, error: ideaError } = await sc.from("trip_saved_places").select("id, place_id, place_name, place_type")
    .eq("id", candidateId).eq("trip_id", tripId).maybeSingle();
  if (ideaError) return unread;
  const copy = await crewCopyOf(sc, idea?.place_id); // the kernel gives this plan item no source, so it could not close with its gem: computeReplan proposes none, and none is added here
  if (copy === "unread") return unread;
  if (copy === "closed" || copy.copyOf) return { ok: false, unread: false, detail: "The proposed place can no longer be added. Replan to choose again." };
  const title = String(idea?.place_name ?? p.title ?? "This venue");
  const catalog = await readTripPlaceCatalogIds(sc, [idea?.place_id]);
  if (catalog.unread.size) return unread;
  const placeId = catalog.ids.get(idea?.place_id) ?? "";
  const reviews = placeId ? await readVenueReviews(sc, [placeId], nowMs, false) : null;
  if (reviews?.unread.has(placeId)) return unread;
  const hours = reviews?.schedules.get(placeId);
  const unknown = { ok: false as const, unread: false, detail: `${title} no longer has verified hours for the proposed time. Replan to choose again.` };
  if (!hours) return !reviews?.lapsed.has(placeId) && mayVisitWithoutHours(primitiveFor(idea?.place_type, title), idea?.place_type) ? { ok: true } : unknown;
  if (!(starts < ends) || starts < Date.parse(hours.from) || ends > Date.parse(hours.until)) return unknown;
  return openMinutesAfterArrival(hours.windows, starts) * 60_000 >= ends - starts ? { ok: true }
    : { ok: false, unread: false, detail: `${title} is no longer open for the whole proposed visit. Replan to choose again.` };
}
