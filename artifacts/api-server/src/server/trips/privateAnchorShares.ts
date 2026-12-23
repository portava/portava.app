/**
 * The I/O half of §14.1's private-anchor access (census-trips TR256, §80, §81):
 * reading and writing `trip_private_anchor_shares` (migration 3970) and the one
 * loader every reader of a plan item's location calls, `planItemAccessFor`.
 * The rule itself is domain/trips/policies/privateAnchorAccess.ts and is pure.
 *
 * Every read binds its error. The one error that is NOT a failure is the share
 * table being absent (3970 not applied): then no grant can exist, and "zero
 * grants" is exact — see lib/absentTableError.ts for why only 42P01 / PGRST205
 * qualify. Every other failure is `unread`: the grants are treated as none
 * (every other member's private item is withheld) AND the answer says so.
 *
 * A GRANT HAS EFFECT ONLY WHILE it is still true (census-trips §81.3):
 *   - sharing is ON (`trip_private_anchor_sharing_enabled`, read three-valued —
 *     an unreadable flag is `unread`, never a silent "off");
 *   - the grant's owner is still the item's creator (checked per row by the
 *     pure rule), still an accepted member, and in no block with the viewer, either way (kept: it counts again after the block);
 *   - the grantee — the viewer — is still an accepted member of the trip;
 *   - the item is live and private (checked per row by the pure rule).
 * The rows that stop meeting this are also DELETED where the change happens
 * (`clearAnchorGrants*` below), so nothing revives later; the read-time check
 * is what holds in the window before a clearing lands or if one fails.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { isAbsentTableError } from "../../lib/absentTableError.js"; import { isExcluded, readBlockExclusions } from "../../lib/exclusionSet.js";
import {
  anchorsVisibleTo, ownerOnlyAccess, canSeePlanItemLocation, planScopeAdmitsCrew, type AnchorGrantRead, type PlanItemAccess, type PlanRowLike,
} from "../../domain/trips/policies/privateAnchorAccess.js";
import { ok, unread, type Layer, type MapPoint } from "../../domain/trips/projections/TripMapProjection.js";
import { readSelectedPlanItemIds } from "./planItemAudience.js";

export const ANCHOR_SHARING_FLAG = "trip_private_anchor_sharing_enabled";

const ACCEPTED_ROLES: ReadonlySet<string> = new Set(["owner", "co_host", "member", "viewer"]);
const MEMBER_STATUSES: ReadonlySet<string> = new Set(["invited", "accepted", "declined", "removed", "left"]);
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type SharingFlag = "on" | "off" | "unread";

/** The sharing flag, three-valued. Absent row = off; an error = unread (never off). */
export async function readAnchorSharingFlag(sc: SupabaseClient): Promise<SharingFlag> {
  try {
    const { data, error } = await sc.from("feature_flags").select("enabled").eq("flag", ANCHOR_SHARING_FLAG).maybeSingle();
    if (error) return "unread";
    return (data as { enabled?: unknown } | null)?.enabled === true ? "on" : "off";
  } catch {
    return "unread";
  }
}

/** For GRANTING: only a flag read as ON permits it. */
export async function anchorSharingOn(sc: SupabaseClient): Promise<boolean> {
  return (await readAnchorSharingFlag(sc)) === "on";
}

/** The accepted members of a trip, as requireTripMember counts them (owner fallback included). */
export async function readAcceptedTripMembers(sc: SupabaseClient, tripId: string): Promise<Set<string> | null> {
  try {
    const [{ data: members, error: mErr }, { data: trip, error: tErr }] = await Promise.all([
      sc.from("trip_members").select("user_id, status, role").eq("trip_id", tripId),
      sc.from("trips").select("owner_id").eq("id", tripId).maybeSingle(),
    ]);
    if (mErr || tErr || !Array.isArray(members)) return null;
    if (trip !== null && (typeof trip !== "object" || Array.isArray(trip)
      || typeof trip.owner_id !== "string" || !CANONICAL_UUID.test(trip.owner_id))) return null;
    const out = new Set<string>();
    const withRow = new Set<string>();
    for (const member of members) {
      if (member === null || typeof member !== "object" || Array.isArray(member)
        || typeof member.user_id !== "string" || !CANONICAL_UUID.test(member.user_id)
        || typeof member.role !== "string" || (!ACCEPTED_ROLES.has(member.role) && member.role !== "invited")
        || (member.status != null && (typeof member.status !== "string" || !MEMBER_STATUSES.has(member.status)))) return null;
      if (withRow.has(member.user_id)) return null;
      withRow.add(member.user_id);
      // requireTripMember's rule exactly (lib/http.ts): one of the four accepted roles, status accepted or unset.
      if (ACCEPTED_ROLES.has(member.role) && (member.status == null || member.status === "accepted")) out.add(member.user_id);
    }
    const owner = trip?.owner_id;
    if (typeof owner === "string" && !withRow.has(owner)) out.add(owner);
    return out;
  } catch {
    return null;
  }
}

/**
 * What `viewerId` may see of other members' private plan items on this trip.
 * The ONE loader every reader of a plan item's location calls (census-trips §81).
 */
export async function planItemAccessFor(sc: SupabaseClient, tripId: string, viewerId: string): Promise<PlanItemAccess> {
  // census-trips §96 (OD-1012-PRIV-5): the selected_participants plans whose author chose this viewer, read beside
  // the anchor grants and independent of the sharing flag. A selection read that FAILED admits through no
  // selection (fail closed: a selection only ever widens) and is NAMED (`selectionUnread`); it does not touch the
  // grants. An absent table (3727 unapplied) is exactly "none".
  const [anchor, selectedRaw] = await Promise.all([anchorAccessFor(sc, tripId, viewerId), readSelectedPlanItemIds(sc, tripId, viewerId)]);
  if (selectedRaw === null) return { ...anchor, selected: new Set(), selectionUnread: "plan selections could not be read" };
  if (selectedRaw.size === 0) return anchor;
  // A selection is valid only while the viewer is accepted crew (3727's trigger also deletes it when they leave).
  const accepted = await readAcceptedTripMembers(sc, tripId);
  if (!accepted) return { ...anchor, selected: new Set(), selectionUnread: "trip membership could not be read" };
  return accepted.has(viewerId) ? { ...anchor, selected: selectedRaw } : anchor;
}

async function anchorAccessFor(sc: SupabaseClient, tripId: string, viewerId: string): Promise<PlanItemAccess> {
  const flag = await readAnchorSharingFlag(sc);
  if (flag === "off") return ownerOnlyAccess(viewerId);
  if (flag === "unread") return ownerOnlyAccess(viewerId, "unread", "the private-place sharing setting could not be read");
  const { data, error } = await sc
    .from("trip_private_anchor_shares")
    .select("plan_item_id, owner_id")
    .eq("trip_id", tripId)
    .eq("member_id", viewerId);
  if (error) {
    if (isAbsentTableError(error)) return ownerOnlyAccess(viewerId);
    return ownerOnlyAccess(viewerId, "unread", "private-place shares could not be read");
  }
  const rows: unknown = data;
  if (!Array.isArray(rows) || !rows.every((row: unknown): row is { plan_item_id: string; owner_id: string } => {
    if (row === null || typeof row !== "object" || Array.isArray(row)) return false;
    const grant = row as Record<string, unknown>;
    return typeof grant.plan_item_id === "string" && CANONICAL_UUID.test(grant.plan_item_id)
      && typeof grant.owner_id === "string" && CANONICAL_UUID.test(grant.owner_id);
  })) return ownerOnlyAccess(viewerId, "unread", "private-place shares could not be read");
  if (rows.length === 0) return ownerOnlyAccess(viewerId);
  const accepted = await readAcceptedTripMembers(sc, tripId);
  if (!accepted) return ownerOnlyAccess(viewerId, "unread", "trip membership could not be read");
  if (!accepted.has(viewerId)) return ownerOnlyAccess(viewerId);
  const blocks = await readBlockExclusions(sc, viewerId, { among: [...new Set(rows.map((row) => row.owner_id).filter((id) => accepted.has(id)))] }); if (!blocks.ok) return ownerOnlyAccess(viewerId, "unread", "private-place shares could not be checked"); const grants = new Map<string, string>();
  for (const row of rows) if (accepted.has(row.owner_id) && !isExcluded(blocks, row.owner_id)) grants.set(row.plan_item_id, row.owner_id);
  return { viewerId, status: "ok", grants };
}

/** The anchors on this trip that were granted TO `viewerId` (validity applied). */
export async function readAnchorGrantsForViewer(
  sc: SupabaseClient,
  tripId: string,
  viewerId: string,
): Promise<AnchorGrantRead> {
  const access = await planItemAccessFor(sc, tripId, viewerId);
  if (access.status === "unread") return { status: "unread", reason: access.reason ?? "private-place shares could not be read" };
  return { status: "ok", grantedToViewer: new Set(access.grants.keys()) };
}

export type GranteeRead =
  | { ok: true; memberIds: string[]; tableAbsent: boolean }
  | { ok: false };

/** Who one anchor is shared with. For its owner's eyes only (the route checks). */
export async function readAnchorGrantees(sc: SupabaseClient, planItemId: string): Promise<GranteeRead> {
  const { data, error } = await sc
    .from("trip_private_anchor_shares")
    .select("member_id")
    .eq("plan_item_id", planItemId);
  if (error) {
    if (isAbsentTableError(error)) return { ok: true, memberIds: [], tableAbsent: true };
    return { ok: false };
  }
  return {
    ok: true,
    memberIds: [...new Set(((data ?? []) as Array<{ member_id: string }>).map((r) => String(r.member_id)))].sort(),
    tableAbsent: false,
  };
}

/**
 * §14.1's `privateAnchors` layer, cut to what THIS viewer may see: their own
 * anchors, plus — only while sharing is on and the grant is still valid — the
 * ones granted to them. An unreadable flag, grant list or membership is an
 * unreadable layer, not a shorter one.
 */
export async function visiblePrivateAnchorLayer(
  sc: SupabaseClient,
  tripId: string,
  viewerId: string,
  anchors: readonly MapPoint[],
): Promise<Layer<MapPoint>> {
  const access = await planItemAccessFor(sc, tripId, viewerId);
  const grants: AnchorGrantRead = access.status === "unread"
    ? { status: "unread", reason: access.reason ?? "private places could not be checked" }
    : { status: "ok", grantedToViewer: new Set(access.grants.keys()) };
  const decided = anchorsVisibleTo(
    viewerId,
    anchors.map((a) => ({ ...a, ownerId: typeof a.meta?.ownerId === "string" ? a.meta.ownerId : null })),
    true,
    grants,
  );
  if (decided.status === "unread") return unread(decided.reason);
  const byId = new Map(anchors.map((a) => [a.id, a] as const));
  return ok(decided.items
    .filter(({ anchor, relation }) => relation === "own" || access.grants.get(anchor.id) === anchor.ownerId)
    .map(({ anchor, relation }) => {
      const point = byId.get(anchor.id)!;
      return { ...point, meta: { ...(point.meta ?? {}), relation } };
    }));
}

// ── Clearing grants that stopped being true (census-trips §81.3) ─────────────
//
// Each returns whether the clearing landed. Callers do NOT fail their own
// primary write on a failed clearing (the read-time rule above already denies
// the grant); they log it, because a grant row left behind is exactly what
// would revive if the condition flipped back.

async function clearWhere(sc: SupabaseClient, apply: (q: any) => any): Promise<boolean> {
  const { error } = await apply(sc.from("trip_private_anchor_shares").delete());
  return !error || isAbsentTableError(error);
}

/** A member left or was removed: every grant TO them and every grant BY them on this trip. */
export async function clearAnchorGrantsForMember(sc: SupabaseClient, tripId: string, userId: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    clearWhere(sc, (q) => q.eq("trip_id", tripId).eq("member_id", userId)),
    clearWhere(sc, (q) => q.eq("trip_id", tripId).eq("owner_id", userId)),
  ]);
  return a && b;
}

/** An item stopped being private, or was removed: every grant on it. */
export async function clearAnchorGrantsForItem(sc: SupabaseClient, planItemId: string): Promise<boolean> {
  return clearWhere(sc, (q) => q.eq("plan_item_id", planItemId));
}

/**
 * Fields that locate, name or un-privatise a plan item. On another member's
 * private item, only its creator may change them: the organizer's edit would
 * read the place back, or flip it public (OD-TRIP-3: "trip membership or
 * organizer status alone does not grant access"). The rest — status, time,
 * order — stays editable by whoever the trip's plan rules allow, and the answer
 * they receive is the withheld slot.
 */
export const PRIVATE_ITEM_CREATOR_ONLY_FIELDS: ReadonlySet<string> = new Set([
  "location_is_private", "lat", "lng", "location_name", "title", "notes", "description", "place_id", "source_id",
  // census-trips §90 (TR116): on a plan whose §6.3 scope is its creator's
  // (`private`, `selected_participants`, unread), widening the scope would
  // serve the plan to the crew — so only its creator may move it.
  "privacy_scope", "visibility",
]);

/**
 * Returns the refusal to send, or null to proceed (with `withheld` telling the
 * caller to redact its answer). An unreadable item refuses (503) rather than
 * letting the edit through blind.
 */
export async function privateItemEditRefusal(
  sc: SupabaseClient, tripId: string, itemId: string, userId: string, patchKeys: readonly string[],
): Promise<{ refusal: null | { code: "forbidden" | "degraded_unavailable"; message: string }; withheld: boolean }> {
  const { data, error } = await sc.from("trip_plan_items").select("trip_id, creator_id, location_is_private, privacy_scope").eq("id", itemId).maybeSingle();
  if (error) return { refusal: { code: "degraded_unavailable", message: "We could not check this plan item right now. Please try again shortly." }, withheld: true };
  const row = data as { trip_id?: string; creator_id?: string | null; location_is_private?: boolean | null; privacy_scope?: string | null } | null;
  if (!row || row.trip_id !== tripId) return { refusal: null, withheld: false }; // the caller's own not-found handling answers
  if (row.creator_id === userId) return { refusal: null, withheld: false };
  // §90: a public place on a plan whose scope admits the crew is the crew's to edit; a plan
  // whose scope is its creator's (or unread) is handled exactly like a private place.
  if (row.location_is_private === false && planScopeAdmitsCrew(row)) return { refusal: null, withheld: false };
  const touched = patchKeys.filter((k) => PRIVATE_ITEM_CREATOR_ONLY_FIELDS.has(k));
  if (touched.length > 0) {
    return { refusal: { code: "forbidden", message: `Only the person who added a private place can change its ${touched.join(", ")}` }, withheld: true };
  }
  return { refusal: null, withheld: true };
}

/**
 * census-trips §86 (lane C, wave 5): which route stops were made from a plan
 * item this viewer may not see. A route stop made from a private plan item
 * (`source_type = 'plan_item'`) carries the item's title and coordinates; the
 * owner of the ROUTE sees every stop of it, anyone else gets the stop only when
 * canSeePlanItemLocation admits the item. Fail closed: an item that cannot be
 * read, or an access read that failed, withholds every plan-item stop.
 * One rule for every reader of route stops (GET /route-plans/:id, the trip map).
 */
export async function withheldPlanItemStopIds(
  client: any,
  stops: ReadonlyArray<Record<string, unknown>>,
  tripId: string | null,
  viewerId: string,
  routeOwnerOf: (stop: Record<string, unknown>) => string | null,
): Promise<Set<string>> {
  const out = new Set<string>();
  const fromItems = stops.filter((s) => s.source_type === "plan_item" && routeOwnerOf(s) !== viewerId);
  if (fromItems.length === 0) return out;
  const isUuid = (x: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
  const ids = [...new Set(fromItems.map((s) => String(s.source_id ?? "")).filter(isUuid))];
  const access: PlanItemAccess = tripId ? await planItemAccessFor(client, tripId, viewerId) : ownerOnlyAccess(viewerId, "unread");
  let items: PlanRowLike[] | null = [];
  if (ids.length > 0) {
    const { data, error } = await client.from("trip_plan_items").select("id, removed_at, creator_id, location_is_private, privacy_scope").in("id", ids);
    items = error ? null : ((data ?? []) as PlanRowLike[]);
  }
  const byId = new Map((items ?? []).map((r) => [String(r.id), r]));
  for (const s of fromItems) {
    const item = items === null ? undefined : byId.get(String(s.source_id ?? ""));
    if (!item || !canSeePlanItemLocation(access, item)) out.add(String(s.id));
  }
  return out;
}

/**
 * Lead ruling D-65 at an add-to-plan door's DUPLICATE GUARD (census-trips §87.3).
 * Of the live plan items on `tripId` carrying one source, the first the viewer may
 * see — public, their own, or shared with them while sharing is on — else null.
 * Another member's PRIVATE item is owner-only, its source id included, so it is not
 * "already in your plan" for this viewer: a refusal naming it would say where that
 * member privately plans to be. The same rule as lane L's Compass proposal confirm.
 * `error` is the read's own error, for the caller to refuse on (never "no duplicate").
 */
export async function findVisibleSourcedPlanItem(
  sc: SupabaseClient, tripId: string, viewerId: string, sourceType: string, sourceId: string,
): Promise<{ error: { message: string } | null; item: { id: string } | null }> {
  const { data, error } = await sc.from("trip_plan_items")
    .select("id, creator_id, location_is_private, privacy_scope")
    .eq("trip_id", tripId).eq("source_type", sourceType).eq("source_id", sourceId)
    .is("removed_at", null).limit(50);
  if (error) return { error, item: null };
  const rows = (data ?? []) as Array<PlanRowLike & { id: string }>;
  if (rows.length === 0) return { error: null, item: null };
  const access = await planItemAccessFor(sc, tripId, viewerId);
  const seen = rows.find((r) => canSeePlanItemLocation(access, r));
  return { error: null, item: seen ? { id: String(seen.id) } : null };
}

/**
 * The privacy columns of a trip's plan items, by id — for a reader whose rows came
 * from a projection that does not carry them (census-trips §90; census-compass
 * CT-02). Compass read `trip_plan_items` itself for this (compass/planItemAccess.ts);
 * the read is Trips' and Compass re-exports it. `null` = could not be read (an
 * error, or a body that is not rows), and the caller must then withhold every item
 * it cannot prove public — never treat the map as "no private items".
 */
export type TripPlanItemPrivacy = { creator_id: unknown; location_is_private: unknown; privacy_scope: unknown };
export async function readTripPlanItemPrivacy(
  sc: SupabaseClient,
  tripId: string,
): Promise<Map<string, TripPlanItemPrivacy> | null> {
  try {
    const { data, error } = await sc.from("trip_plan_items").select("id, creator_id, location_is_private, privacy_scope").eq("trip_id", tripId);
    if (error || !Array.isArray(data)) return null;
    const out = new Map<string, TripPlanItemPrivacy>();
    for (const r of data as Array<{ id: unknown } & TripPlanItemPrivacy>) {
      if (r === null || typeof r !== "object") return null;
      out.set(String(r.id), { creator_id: r.creator_id, location_is_private: r.location_is_private, privacy_scope: r.privacy_scope });
    }
    return out;
  } catch {
    return null;
  }
}
