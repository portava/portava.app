/**
 * Trip-owned projections Discovery reads instead of the Trip tables:
 * the PLAN-ITEM search projection and the viewer's NEXT-TRIP projection.
 *
 * census-discovery A10 (§57.6, §57.10 Q3, §81; register D-W10S2-4). Trips spec
 * `:25`, `:488` — *"Map, Compass, Discovery … consume explicit Trip
 * projections/contracts rather than duplicating Trip semantics."* §57 found four
 * direct Trip reads left in Discovery. Two sit behind the `TripDiscoveryProjection`
 * capability already (tripDiscoveryProjection.ts). The other two had nothing to
 * move to, because Trips published no plan-item projection and no viewer-trip
 * projection. These are those two, published HERE by Trips so the Trip
 * semantics they carry are Trips'.
 *
 * Both follow tripDiscoveryProjection.ts's §19.1 envelope: `generatedAt`, a
 * `projectionSchemaVersion`, `freshness: "live"` (a projection of canonical
 * state at read time — there is no projection worker yet), and a refusal that
 * is never mistaken for an empty answer (supabase-js RESOLVES on a database
 * error, so `error` is read explicitly).
 *
 * ── 1. PLAN ITEMS ───────────────────────────────────────────────────────────
 * Which plan items match a search, with the Trip rule that a REMOVED item is
 * not a plan item (`removed_at IS NULL`). Visibility is the PARENT trip's,
 * decided by `TripDiscoveryProjection` / `tripDiscoveryAdmits`, exactly as the
 * consumer already does; this projection carries the parent's id and nothing
 * about the trip. Fields are copied into a fresh narrow object: title, trip,
 * creator, created instant — no description, cost, booking, location or note
 * column of `trip_plan_items` can reach a consumer through it.
 *
 * ── 2. THE VIEWER'S NEXT TRIP (§57.10 Q3, decided: D-W10S2-4) ───────────────
 * "Which trip is this traveller's next one" is a Trip semantic. Discovery's own
 * reader decided it with two rules Trips does not hold:
 *   • it counted `planning` and `active` but not `upcoming`, which is the
 *     storage label (`domain/trips/invariants/tripStatus.ts`) for a trip whose
 *     start is ahead of it — the most "next" a trip can be;
 *   • it counted trips the viewer OWNS, not trips they joined. An accepted
 *     member's trip is their trip for every other Trip surface
 *     (`requireTripMember`'s accepted status is what admits them to its plan,
 *     its crew and its Telegraph thread).
 * The projection answers with Trips' reading: owned OR accepted-member trips,
 * status `planning`, `upcoming` or `active`, earliest start first (a trip with
 * no start date sorts last, as PostgreSQL's ASC does for the legacy reader),
 * ties broken by trip id so two reads of one world agree. It carries the
 * destination city (what `?context=going_soon` resolves), the start date, the
 * status and the viewer's role — nothing about other members.
 */

import { readTripSearchWindow } from "./tripDiscoveryProjection.js";
import { afterKey, readWhole } from "../../../lib/feedReads.js";
import { tripHasEnded } from '../invariants/tripStatus.js';
import { planScopeAdmitsCrew } from "../policies/privateAnchorAccess.js";
/** Bumped when a field is renamed, removed, or changes meaning. */
export const TRIP_PLAN_ITEM_PROJECTION_SCHEMA_VERSION = 1;
export const TRIP_VIEWER_NEXT_TRIP_PROJECTION_SCHEMA_VERSION = 1;

/** Storage statuses (`trip_status`) that make a trip one the traveller is still going on. */
export const NEXT_TRIP_STATUSES = ["planning", "upcoming", "active"] as const;

export interface TripPlanItemProjection {
  projectionSchemaVersion: number;
  planItemId: string;
  tripId: string;
  title: string | null;
  creatorId: string | null;
  createdAt: string | null;
  /**
   * census-trips §81 / lead ruling D-65: whether the item is a private (owner-only)
   * place, as stored; null when the row did not say, which every consumer must
   * read as private. Carried so a consumer that searches without naming its
   * viewer can apply the owner-only rule itself (lib/inputAssistance/searchCandidates.ts).
   */
  locationIsPrivate: boolean | null;
  /**
   * census-trips §90 (TR116): §6.3's scope as stored; null when the row did not
   * say, which every consumer must read as "its creator's only" (the Trips rule,
   * `canSeePlanItemLocation`, does).
   */
  privacyScope: string | null;
}

export type TripPlanItemProjectionResult =
  | { ok: true; generatedAt: string; freshness: "live"; items: TripPlanItemProjection[] }
  | { ok: false; reason: "TRIP_PROJECTION_UNAVAILABLE"; detail: string };

export interface TripPlanItemSearchQuery {
  /**
   * An ILIKE pattern the CONSUMER has already escaped for PostgREST (Discovery's
   * `sqlPattern`, identical to `tripDiscoveryIlikePattern`). Passed through so
   * the switch changes which rows match by nothing.
   */
  pattern: string;
  offset: number;
  limit: number;
  /**
   * census-trips §81: the searcher. Named, another member's private item never
   * matches on its (withheld) title. Absent, every match is returned WITH
   * `locationIsPrivate`, and the consumer applies the owner-only rule.
   */
  viewerId?: string | null;
}

/** The Trips-owned raw search pages, narrowed to the projection's fields.
 * Each consumer applies its audience rules before counting its visible window. */
export function tripPlanItemProjectionPages(sc: any, pattern: string) {
  const query = sc.from("trip_plan_items")
    .select("id, title, trip_id, creator_id, created_at, location_is_private, privacy_scope", { count: "exact" })
    .ilike("title", pattern).is("removed_at", null)
    .order("created_at", { ascending: false }).order("id");
  return {
    async range(from: number, to: number) {
      const { data, error, count } = await query.range(from, to);
      const items: TripPlanItemProjection[] | null = Array.isArray(data) ? data.map((r: any) => ({
        projectionSchemaVersion: TRIP_PLAN_ITEM_PROJECTION_SCHEMA_VERSION,
        planItemId: r.id,
        tripId: String(r.trip_id),
        title: typeof r.title === "string" ? r.title : null,
        creatorId: typeof r.creator_id === "string" ? r.creator_id : null,
        createdAt: typeof r.created_at === "string" ? r.created_at : null,
        locationIsPrivate: typeof r.location_is_private === "boolean" ? r.location_is_private : null,
        privacyScope: typeof r.privacy_scope === "string" ? r.privacy_scope : null,
      })) : null;
      return { data: items, error, count };
    },
  };
}

/** Search the viewer's eligible plan items, newest first. Parent-trip access is decided by the consumer. */
export async function searchTripPlanItemProjections(sc: any, q: TripPlanItemSearchQuery): Promise<TripPlanItemProjectionResult> {
  const generatedAt = new Date().toISOString();
  try {
    const visiblePage = typeof q.viewerId === "string" ? (items: TripPlanItemProjection[]) => items.filter(item =>
      item.creatorId === q.viewerId || (item.locationIsPrivate === false && planScopeAdmitsCrew({ privacy_scope: item.privacyScope }))) : undefined;
    const page = await readTripSearchWindow(tripPlanItemProjectionPages(sc, q.pattern), q.offset, q.limit, visiblePage, item => item.planItemId);
    if (page.error || !page.data) return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", detail: String(page.error?.message ?? "Unreadable plan items") };
    return { ok: true, generatedAt, freshness: "live", items: page.data };
  } catch (e) {
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", detail: (e as Error)?.message ?? String(e) };
  }
}

export interface TripViewerNextTripProjection {
  projectionSchemaVersion: number;
  tripId: string;
  destinationCity: string | null;
  startDate: string | null;
  status: (typeof NEXT_TRIP_STATUSES)[number];
  /** "owner" for the trip's owner; the member's `trip_members.role` otherwise. */
  viewerRole: string;
}

export type TripViewerNextTripResult =
  | { ok: true; generatedAt: string; freshness: "live"; trip: TripViewerNextTripProjection | null }
  | { ok: false; reason: "TRIP_PROJECTION_UNAVAILABLE"; detail: string };

// Keep each request and each PostgREST IN filter bounded while reading every eligible trip.
const TRIP_LOOKUP_BATCH = 50;
const NEXT_TRIP_FIELDS = "id, destination_city, start_date, end_date, timezone, status";

type NextTripRow = { id: string; destination_city: string | null; start_date: string | null; end_date: string | null; timezone: string | null; status: string };
type MemberRow = { trip_id: string; role: string | null };

/**
 * The viewer's next trip by Trips' definition, or `trip: null` when they have
 * none. A failed read of either source is a REFUSAL, never "no trip".
 */
export async function readViewerNextTrip(sc: any, viewerId: string): Promise<TripViewerNextTripResult> {
  const generatedAt = new Date().toISOString();
  try {
    const eligibleTrips = () => sc.from("trips").select(NEXT_TRIP_FIELDS, { count: "exact" }).in("status", [...NEXT_TRIP_STATUSES]);
    const owned = await readWhole<NextTripRow>(
      (after, size) => afterKey(eligibleTrips().eq("owner_id", viewerId).order("id").limit(size), "id", after),
      row => row.id, { pageSize: TRIP_LOOKUP_BATCH },
    );
    if (!owned.ok) return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", detail: owned.error.message };

    const memberships = await readWhole<MemberRow>(
      (after, size) => afterKey(sc.from("trip_members").select("trip_id, role", { count: "exact" })
        .eq("user_id", viewerId).eq("status", "accepted").order("trip_id").limit(size), "trip_id", after),
      row => row.trip_id, { pageSize: TRIP_LOOKUP_BATCH },
    );
    if (!memberships.ok) return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", detail: memberships.error.message };

    const roleOf = new Map(memberships.value.map(m => [m.trip_id, m.role ?? "member"]));
    const ownedRows = owned.value;
    const ownedIds = new Set(ownedRows.map(trip => trip.id));
    const joinedIds = [...roleOf.keys()].filter(id => !ownedIds.has(id));
    const joinedRows: NextTripRow[] = [];
    for (let start = 0; start < joinedIds.length; start += TRIP_LOOKUP_BATCH) {
      const ids = joinedIds.slice(start, start + TRIP_LOOKUP_BATCH);
      const joined = await readWhole<NextTripRow>(
        (after, size) => afterKey(eligibleTrips().in("id", ids).order("id").limit(size), "id", after),
        row => row.id, { pageSize: TRIP_LOOKUP_BATCH },
      );
      if (!joined.ok) return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", detail: joined.error.message };
      joinedRows.push(...joined.value);
    }

    const candidates = [
      ...ownedRows.map((r) => ({ r, role: "owner" })),
      ...joinedRows.map((r) => ({ r, role: roleOf.get(String(r.id)) ?? "member" })),
    ].filter(({ r }) => (NEXT_TRIP_STATUSES as readonly string[]).includes(String(r.status)) && !tripHasEnded(r, new Date(generatedAt)));

    candidates.sort((a, b) => {
      const sa = typeof a.r.start_date === "string" ? a.r.start_date : null;
      const sb = typeof b.r.start_date === "string" ? b.r.start_date : null;
      if (sa !== sb) {
        if (sa === null) return 1;          // no start date sorts LAST, as ORDER BY … ASC does
        if (sb === null) return -1;
        return sa < sb ? -1 : 1;
      }
      return String(a.r.id) < String(b.r.id) ? -1 : String(a.r.id) > String(b.r.id) ? 1 : 0;
    });

    const first = candidates[0];
    return {
      ok: true, generatedAt, freshness: "live",
      trip: first
        ? {
            projectionSchemaVersion: TRIP_VIEWER_NEXT_TRIP_PROJECTION_SCHEMA_VERSION,
            tripId: String(first.r.id),
            destinationCity: typeof first.r.destination_city === "string" ? first.r.destination_city : null,
            startDate: typeof first.r.start_date === "string" ? first.r.start_date : null,
            status: first.r.status as TripViewerNextTripProjection["status"],
            viewerRole: first.role,
          }
        : null,
    };
  } catch (e) {
    return { ok: false, reason: "TRIP_PROJECTION_UNAVAILABLE", detail: (e as Error)?.message ?? String(e) };
  }
}
