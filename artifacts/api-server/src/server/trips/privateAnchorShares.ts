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
  anchorsVisibleTo, ownerOnlyAccess, canSeePlanItemLocation, gemItemClosedTo, gemsUndecided, withholdDecidedPlanItems, type AnchorGrantRead, type PlanItemAccess, type PlanRowLike,
} from "../../domain/trips/policies/privateAnchorAccess.js";
import { ok, unread, type Layer, type MapPoint } from "../../domain/trips/projections/TripMapProjection.js";
import { readSelectedPlanItemIds, selectionsAcrossNoBlock } from "./planItemAudience.js"; import { closedGemCopies, closedGemPlanItems, mayCopyGem, storedCopyIds } from "../../services/hiddenGems/gemPlanItems.js";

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
      sc.from("trip_members").select("user_id, status, role, permissions").eq("trip_id", tripId),
      sc.from("trips").select("owner_id, status, end_date, timezone").eq("id", tripId).maybeSingle(),
    ]);
    if (mErr || tErr || !Array.isArray(members)) return null;
    if (trip !== null && (typeof trip !== "object" || Array.isArray(trip) // an owner_id of null is an organizer who deleted the account: the others are still on the trip
      || (trip.owner_id !== null && (typeof trip.owner_id !== "string" || !CANONICAL_UUID.test(trip.owner_id))))) return null;
    const out = new Set<string>();
    const withRow = new Set<string>();
    for (const member of members) {
      if (member === null || typeof member !== "object" || Array.isArray(member)
        || typeof member.user_id !== "string" || !CANONICAL_UUID.test(member.user_id)
        || typeof member.role !== "string" || (!ACCEPTED_ROLES.has(member.role) && member.role !== "invited")
        || (member.status != null && (typeof member.status !== "string" || !MEMBER_STATUSES.has(member.status)))) return null;
      if (withRow.has(member.user_id)) return null;
      withRow.add(member.user_id);
      // requireTripMember's rule exactly (lib/http.ts): one of the four accepted roles, status accepted or unset, and the record of an ended trip only while it is over.
      if (ACCEPTED_ROLES.has(member.role) && (member.status == null || member.status === "accepted") && (member.permissions?.access !== "retained_record_only" || tripHasEnded(trip ?? {}))) out.add(member.user_id);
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
  const [anchor, selectedRaw] = await Promise.all([anchorAndGemAccessFor(sc, tripId, viewerId), readSelectedPlanItemIds(sc, tripId, viewerId)]);
  if (selectedRaw === null) return { ...anchor, selected: new Set(), selectionUnread: "plan selections could not be read" };
  if (selectedRaw.size === 0) return anchor;
  // A selection is valid only while the viewer is accepted crew (3727's trigger also deletes it when they leave).
  const accepted = await readAcceptedTripMembers(sc, tripId);
  if (!accepted) return { ...anchor, selected: new Set(), selectionUnread: "trip membership could not be read" };
  if (!accepted.has(viewerId)) return anchor; const selected = await selectionsAcrossNoBlock(sc, viewerId, selectedRaw); return selected ? { ...anchor, selected } : { ...anchor, selected: new Set(), selectionUnread: "blocks could not be read" };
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
    .filter(({ anchor, relation }) => !gemItemClosedTo(access, { id: anchor.id }) && (relation === "own" || access.grants.get(anchor.id) === anchor.ownerId))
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
 * What locates or names a plan item, or says who may see it. When its creator has left the trip, the trip's owner can
 * clear a private plan away or finish it, but these stay the creator's: the owner's edit would read the place back, or
 * flip it public (OD-TRIP-3: "trip membership or organizer status alone does not grant access").
 */
export const PRIVATE_ITEM_CREATOR_ONLY_FIELDS: ReadonlySet<string> = new Set([
  "location_is_private", "lat", "lng", "location_name", "title", "notes", "description", "place_id", "source_id",
  "privacy_scope", "visibility", "selected_member_ids",
]);

/**
 * May this person make this change to a plan? Every door asks that changes a plan or takes it out; `changed` names the
 * columns, "removed_at" for a removal. A private plan is its creator's alone (isSomebodyElsesPrivatePlan), with one
 * answer whatever is asked, so that nothing about it can be guessed. Its place in the list is the trip's to change.
 *
 * The one exception: when its creator has left the trip, the trip's owner can clear it away or finish it.
 *
 * Returns the refusal to send, or null to proceed (with `withheld` telling the caller to redact its answer). What
 * cannot be read refuses (503) rather than letting the change through blind. That there is no such plan on this trip
 * is not said here: the caller's own not-found handling answers.
 */
export async function privateItemEditRefusal(
  sc: SupabaseClient, tripId: string, itemId: string, userId: string, changed: readonly string[],
): Promise<{ refusal: null | { code: "forbidden" | "degraded_unavailable"; message: string }; withheld: boolean }> {
  try {
    const { data: row, error } = await sc.from("trip_plan_items").select("creator_id, location_is_private, privacy_scope, source_type")
      .eq("id", itemId).eq("trip_id", tripId).is("removed_at", null).maybeSingle();
    if (error && error.code !== NOT_A_UUID) throw error;
    if (!row || !isSomebodyElsesPrivatePlan(row, userId)) return { refusal: null, withheld: false };
    if (changesOnlyItsPlace(changed)) return { refusal: null, withheld: true };
    const locatesOrNames = changed.some((column) => PRIVATE_ITEM_CREATOR_ONLY_FIELDS.has(column));
    if (!locatesOrNames && (await leftToItsOwner(sc, tripId, row.creator_id, userId))) return { refusal: null, withheld: true };
    return { refusal: PRIVATE_PLAN_REFUSED, withheld: true };
  } catch (err) {
    log.warn({ err, tripId, itemId }, "whether a plan is somebody else's private one could not be read: refusing the change");
    return { refusal: PRIVATE_PLAN_UNREAD, withheld: true };
  }
}

/**
 * census-trips §86 (lane C, wave 5): which route stops were made from a plan
 * item this viewer may not see. A route stop made from a private plan item
 * (`source_type = 'plan_item'`) carries the item's title and coordinates; the
 * owner of the ROUTE sees every stop of it, anyone else gets the stop only when
 * canSeePlanItemLocation admits the item. Fail closed: an item that cannot be
 * read, or an access read that failed, withholds every plan-item stop.
 * One rule for every reader of route stops (GET /route-plans/:id, the trip map). `gemsUnread`: some of them are withheld only because
 * the gems could not be judged, so a reader does not present the route as read. */
export async function withheldPlanItemStopIds(
  client: any,
  stops: ReadonlyArray<Record<string, unknown>>,
  tripId: string | null,
  viewerId: string,
  routeOwnerOf: (stop: Record<string, unknown>) => string | null,
): Promise<Set<string> & { gemsUnread?: true }> {
  const gems = await closedGemStops(client, stops, viewerId, routeOwnerOf); const out: Set<string> & { gemsUnread?: true } = new Set(gems.closed); if (gems.unread && gems.closed.size) out.gemsUnread = true; // their own route too: only the gem closes it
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
    .eq("trip_id", tripId).eq("source_type", sourceType).in("source_id", storedCopyIds(sourceId))
    .is("removed_at", null).limit(50);
  if (error) return { error, item: null };
  const rows = (data ?? []) as Array<PlanRowLike & { id: string }>;
  if (rows.length === 0) return { error: null, item: null };
  const access = await planItemAccessFor(sc, tripId, viewerId);
  const seen = rows.find((r) => canSeePlanItemLocation(access, r)); if (!seen && gemsUndecided(access, rows)) return { error: { message: "hidden_gems could not be read" }, item: null }; // it may be theirs: not "no duplicate"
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

/**
 * The anchor half with the plan items closed because of their gem ("My circle", services/hiddenGems/gemPlanItems.ts).
 * What could not be read makes the access `unread`, as a failed read of the grants does, so a reader that reports an
 * incomplete plan reports this one too.
 */
async function anchorAndGemAccessFor(sc: SupabaseClient, tripId: string, viewerId: string): Promise<PlanItemAccess> {
  const [anchor, gems] = await Promise.all([anchorAccessFor(sc, tripId, viewerId), closedGemPlanItems(sc, tripId, viewerId)]);
  if (gems.unread) return { ...ownerOnlyAccess(viewerId, "unread", anchor.reason ?? "who may see this plan's hidden gems could not be read"), closedGemItems: gems.closed, gemsUnread: true };
  return gems.closed?.size ? { ...anchor, closedGemItems: gems.closed } : anchor;
}

/**
 * Route stops made from a gem this viewer may not see: straight from the gem, or from a plan item that
 * was. The route's owner included: they may have left the circle. `unread`: it could not be read, and every stop that
 * may be such a copy is in `closed`. Without a viewer: every such stop, for a page that names none of them.
 */
export async function closedGemStops(
  client: any, stops: ReadonlyArray<Record<string, unknown>>, viewerId: string | null, routeOwnerOf: (stop: Record<string, unknown>) => string | null,
): Promise<{ closed: Set<string>; unread: boolean }> {
  const fromItem = stops.filter((s) => s.source_type === "plan_item" && s.source_id !== undefined && mayCopyGem(s)); // one without its source_id is closed with the others below
  const straight = stops.filter((s) => s.source_type !== "plan_item" || s.source_id === undefined);
  const gems = await closedGemCopies(client, viewerId, straight.map((s) => ({ id: s.id, source_id: s.source_id, source_type: s.source_type, creator_id: routeOwnerOf(s) })));
  const closed = new Set(gems.closed);
  const itemIds = [...new Set(fromItem.map((s) => String(s.source_id).toLowerCase()))];
  const items: Array<{ id: unknown; source_id: unknown }> = [];
  try {
    for (let i = 0; i < itemIds.length; i += 100) {
      const { data, error } = await client.from("trip_plan_items").select("id, source_id, source_type, creator_id").in("id", itemIds.slice(i, i + 100));
      if (error || !Array.isArray(data)) throw error ?? new Error("trip_plan_items answered without rows");
      items.push(...(data as typeof items).map((item) => ({ ...item, source_id: item.source_id ?? null }))); // selected above
    }
  } catch {
    for (const s of fromItem) closed.add(String(s.id));
    return { closed, unread: true };
  }
  const closedItems = items.length ? await closedGemCopies(client, viewerId, items) : { closed: new Set<string>(), unread: false };
  for (const s of fromItem) if (closedItems.closed.has(String(s.source_id).toLowerCase())) closed.add(String(s.id));
  return { closed, unread: gems.unread || closedItems.unread };
}

// ── Whose a private plan is to change (privateItemEditRefusal) ────────────────

const PRIVATE_PLAN_REFUSED = { code: "forbidden", message: "Only the person who added this private plan can change it." } as const;
const PRIVATE_PLAN_UNREAD = { code: "degraded_unavailable", message: "We could not check this plan item right now. Please try again shortly." } as const;
/** The database's word for an id that is none: then there is no such plan, and whoever takes the id says so. */
export const NOT_A_UUID = "22P02";

/** Does this change where the plan stands in the list, and nothing of the plan? A change of nothing is still a write of the row. */
function changesOnlyItsPlace(changed: readonly string[]): boolean {
  return changed.length === 0 || (changed.includes("sort_order") && changed.every((column) => column === "sort_order" || column === "updated_at"));
}

/** Somebody who only keeps the record of the trip has left it, and so has a creator whose account is gone. Throws when that cannot be read. */
const hasLeft = async (sc: SupabaseClient, tripId: string, creatorId: string | null): Promise<boolean> => creatorId === null || !(await isLiveTripMember(sc, tripId, creatorId));
const isTheTripsOwner = async (sc: SupabaseClient, tripId: string, userId: string): Promise<boolean> => (await requireTripMember(sc, tripId, userId, { liveAudience: true }))?.role === "owner";

/** Has the creator of this plan left the trip, and is this person the trip's owner? Throws when that cannot be read. */
async function leftToItsOwner(sc: SupabaseClient, tripId: string, creatorId: string | null, userId: string): Promise<boolean> {
  return (await isTheTripsOwner(sc, tripId, userId)) && (await hasLeft(sc, tripId, creatorId));
}

/**
 * What an app is told of the same rule, for it cannot know who has left: beside each of these plans that is private and
 * somebody else's, whether this person may finish it or clear it away. Nothing beside any other plan. That it cannot be
 * read is a no, for then the change would be refused too. Give it the rows as stored, before anything is withheld.
 */
export async function mayChangeOthersPlans(
  sc: SupabaseClient, tripId: string, userId: string, rows: ReadonlyArray<PlanRowLike>,
): Promise<(itemId: unknown) => { mayChange?: boolean }> {
  const theirs = rows.filter((row) => isSomebodyElsesPrivatePlan(row, userId));
  const creatorOf = (row: PlanRowLike): string | null => (typeof row.creator_id === "string" ? row.creator_id : null);
  const left = new Set<string | null>();
  if (theirs.length > 0 && (await isTheTripsOwner(sc, tripId, userId).catch(() => false))) {
    await Promise.all([...new Set(theirs.map(creatorOf))].map(async (creator) => { if (await hasLeft(sc, tripId, creator).catch(() => false)) left.add(creator); }));
  }
  const may = new Map(theirs.map((row) => [String(row.id), left.has(creatorOf(row))]));
  return (itemId) => { const mayChange = may.get(String(itemId)); return mayChange === undefined ? {} : { mayChange }; };
}

/** The same at a door that answers with a code and a sentence. True when the change was refused, and answered. */
export async function refusePrivateItemChange(
  res: Response, sc: SupabaseClient, a: { tripId: string; itemId: string; userId: string }, changed: readonly string[],
): Promise<boolean> {
  const { refusal } = await privateItemEditRefusal(sc, a.tripId, a.itemId, a.userId, changed);
  if (refusal) sendError(res, refusal.code, refusal.message);
  return refusal !== null;
}

/**
 * The columns by which a PATCH is judged first, before anything else is looked at. The same for whatever it asks: only of
 * a plan whose creator has left does it matter which field it is, and that is judged on what is left to write.
 */
export function columnsAskedBy(patch: Record<string, unknown>): string[] {
  const asked = Object.keys(patch).filter((name) => patch[name] !== undefined && name !== "expectedUpdatedAt");
  if (asked.length === 1 && asked[0] === "sortOrder") return ["sort_order"];
  return asked.includes("privacyScope") || asked.includes("selectedMemberIds") ? ["privacy_scope"] : ["status"];
}
import type { Response } from "express";
import { isSomebodyElsesPrivatePlan } from "../../domain/trips/policies/privateAnchorAccess.js"; import { isLiveTripMember, requireTripMember, sendError } from "../../lib/http.js"; import { tripHasEnded } from "../../domain/trips/invariants/tripStatus.js"; import { logger } from "../../lib/logger.js";
const log = logger.child({ mod: "privateAnchorShares" });

/**
 * An add that the database refused because the plan has this already (23505: one live item per source): the same tap twice,
 * or somebody else at the same moment, after both had looked. The item this viewer may see, or null, and then the refusal
 * stands as it is. Another member's private item is never the answer (D-65).
 */
export async function addedMeanwhile(sc: SupabaseClient, code: string | undefined, tripId: string, viewerId: string, sourceType: string, sourceId: string): Promise<{ id: string } | null> {
  return code === "23505" ? (await findVisibleSourcedPlanItem(sc, tripId, viewerId, sourceType, sourceId)).item : null;
}
