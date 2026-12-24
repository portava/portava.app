/**
 * highlightViewAccess: who may see a highlight, with the reads that takes.
 *
 * lib/highlightPermissions.ts holds the rule and reads nothing. Here the facts
 * are read that the rule needs (blocks, the owner's circle, shared trips, the
 * owner's own §10/§11 decisions), and every highlight gets one verdict.
 *
 * A saved highlight's preview and the picture or video itself ask the same
 * function, decideHighlightRecords. So the file opens for the people who see
 * the highlight, and for nobody else.
 *
 * It is not in routes/highlights.ts because lib/mediaAccess.ts needs it too, and
 * a lib importing a route file is the wrong direction.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isCurrentCrew } from "../../lib/tripRetainedRecordGuard.js";
import { readBlockExclusions } from "../../lib/exclusionSet.js";
import { canViewHighlight, type HighlightRecord } from "../../lib/highlightPermissions.js";
import { filterProjectable, readProjectionInputs } from "./highlightPublicProjection.js";
import type { ProjectionPolicyRead } from "./highlightProjectionPolicy.js";

/* ============================================================================
 * Trip membership — the definition of record, not a local approximation.
 *
 * Every trip_only read on this surface used to compute "shares a trip" as
 *
 *     trip_members WHERE role IN ('owner','member')      -- and nothing else
 *
 * on BOTH sides of the join. That is not what the API means by a trip member.
 * lib/http.ts requireTripMember, the definition of record, accepts a viewer when
 * a trip_members row exists with
 *     role IN ('owner','co_host','member','viewer')
 *     AND (status IS NULL OR status = 'accepted')
 * and, when NO row exists, when trips.owner_id is the viewer. trip_members
 * encodes "pending" in TWO columns — the legacy role='invited' and the current
 * status='invited' — so a predicate reading only one of them is defective.
 *
 * The old predicate therefore ran wrong in both directions at once:
 *   FAIL-OPEN   role='member', status='invited' (a PENDING invitee) and
 *               role='member', status='removed' (REMOVED from the trip) both
 *               passed, so they read the trip_only highlights of everyone on a
 *               trip they had not joined or had been removed from.
 *   FAIL-CLOSED co_host and viewer are accepted crew everywhere else and were
 *               omitted; a trip owner holding no trip_members row was omitted.
 *
 * Migration 2337 measured the same defect in the RLS policy behind this table
 * (highlights_select_active) and built authz.shares_accepted_trip(uuid) for it;
 * migration 2530 applies it. This is the app-side half of that fix. Only this and
 * acceptedMemberIdsOfTrip (routes/highlights.ts) decide trip membership here.
 *
 * FAIL CLOSED. supabase-js RESOLVES on a database error, so an unchecked
 * `.data` reads as an empty result. Every read here checks `.error` and
 * returns { ok: false }; callers then withhold every trip_only highlight rather
 * than serving one on the strength of a lookup that did not happen. That is the
 * same answer a genuine "not shared" produces, so the response shape is
 * unchanged — only the log line distinguishes them.
 * ============================================================================ */
type SharesTripResult =
  | { ok: true; shared: Set<string> }
  | { ok: false; error: unknown };

/**
 * Which of `ownerIds` are accepted crew of a trip that `viewerId` is ALSO
 * accepted crew of, by requireTripMember's rule applied to BOTH people. A seat
 * that was only restored as a record, after the trip had ended, does not count
 * on either side. Four reads, each `.error`-checked: the viewer's rows and owned
 * trips, then the owners' rows and ownerships on exactly those trips.
 */
export async function sharesAcceptedTrip(
  sc: SupabaseClient,
  viewerId: string,
  ownerIds: string[],
): Promise<SharesTripResult> {
  const shared = new Set<string>();
  const others = [...new Set(ownerIds.filter((id) => id && id !== viewerId))];
  if (others.length === 0) return { ok: true, shared };

  const [viewerRows, viewerOwned] = await Promise.all([
    sc.from("trip_members").select("trip_id, role, status, permissions").eq("user_id", viewerId),
    sc.from("trips").select("id").eq("owner_id", viewerId),
  ]);
  if (viewerRows.error) return { ok: false, error: viewerRows.error };
  if (viewerOwned.error) return { ok: false, error: viewerOwned.error };

  // requireTripMember consults the row when one exists and falls back to
  // trips.owner_id ONLY when none does — an owner whose own row says
  // status='removed' is denied. Same shape here.
  const viewerRowTrips = new Set<string>();
  const viewerTrips = new Set<string>();
  for (const r of (viewerRows.data ?? []) as any[]) {
    viewerRowTrips.add(r.trip_id as string);
    if (isCurrentCrew(r)) viewerTrips.add(r.trip_id as string);
  }
  for (const t of (viewerOwned.data ?? []) as any[]) {
    if (!viewerRowTrips.has(t.id as string)) viewerTrips.add(t.id as string);
  }
  if (viewerTrips.size === 0) return { ok: true, shared };
  const tripIds = [...viewerTrips];

  const [ownerRows, ownerOwned] = await Promise.all([
    sc.from("trip_members").select("trip_id, user_id, role, status, permissions").in("trip_id", tripIds).in("user_id", others),
    sc.from("trips").select("id, owner_id").in("id", tripIds).in("owner_id", others),
  ]);
  if (ownerRows.error) return { ok: false, error: ownerRows.error };
  if (ownerOwned.error) return { ok: false, error: ownerOwned.error };

  const ownerRowKeys = new Set<string>();
  for (const r of (ownerRows.data ?? []) as any[]) {
    ownerRowKeys.add(`${r.trip_id}:${r.user_id}`);
    if (isCurrentCrew(r)) shared.add(r.user_id as string);
  }
  for (const t of (ownerOwned.data ?? []) as any[]) {
    if (!ownerRowKeys.has(`${t.id}:${t.owner_id}`)) shared.add(t.owner_id as string);
  }
  return { ok: true, shared };
}

export type HighlightViewRefusal =
  | "unreadable"          // the highlights row could not be read
  | "missing"             // no such row
  | "blocks_unreadable"   // the two-way blocks read failed — withheld
  | "blocked"             // a block in either direction
  | "invisible"           // canViewHighlight: inactive, or visibility not met
  | "membership_unreadable" | "projection_unreadable"
  | "withheld";           // a §10/§11 owner decision refuses public_projection

export type HighlightViewVerdict =
  | { ok: true; h: HighlightRecord; policies?: ProjectionPolicyRead }
  | { ok: false; code: "db_error" | "not_found"; message: string; reason: HighlightViewRefusal };

/**
 * The verdict for highlights whose rows were just read, in a fixed number of
 * reads: blocks both ways over the owners, one circle read and one trip read for
 * the owners that need them, and one read of the owners' §10/§11 decisions.
 *
 * It is the ladder of `decideHighlightRecordAccess` (routes/highlights.ts), rung
 * for rung; collectionsPreviewPrivacy.test.ts holds the two to one another. A
 * failed read refuses only the rows it decides.
 */
export async function decideHighlightRecords(
  sc: SupabaseClient,
  viewerId: string,
  records: readonly HighlightRecord[],
  log?: { error: (obj: unknown, msg: string) => void },
): Promise<Map<string, HighlightViewVerdict>> {
  const out = new Map<string, HighlightViewVerdict>();
  const notFound = (reason: Exclude<HighlightViewRefusal, "unreadable">): HighlightViewVerdict =>
    ({ ok: false, code: "not_found", message: "Highlight not found", reason });
  const others = [...new Set(records.map((r) => r.owner_id).filter((o) => o !== viewerId))];

  // Blocks, both directions, ONE request each way over the owner set.
  let blocksUnreadable = false;
  const blocked = new Set<string>();
  if (others.length > 0) {
    // census-telegraph T220: the shared reader — the same two `.in()` reads
    // over the owner set (chunked at BLOCK_AMONG_CHUNK); every failure is
    // `ok: false`, where a thrown read used to escape the batch.
    const read = await readBlockExclusions(sc, viewerId, { among: others });
    if (!read.ok) {
      blocksUnreadable = true;
    } else {
      // every counter-party of a block row between the viewer and these owners
      for (const id of read.ids) blocked.add(id);
    }
  }

  const circleOwners = [...new Set(records.filter((r) => r.owner_id !== viewerId && r.visibility === "circle_only").map((r) => r.owner_id))];
  const tripOwners = [...new Set(records.filter((r) => r.owner_id !== viewerId && r.visibility === "trip_only").map((r) => r.owner_id))];
  const circleMembers = new Set<string>();
  let shared = new Set<string>();
  const [circleRows, shares] = await Promise.all([
    circleOwners.length > 0 && !blocksUnreadable
      ? sc.from("circle_memberships").select("user_id").eq("other_id", viewerId).in("user_id", circleOwners)
      : Promise.resolve(null),
    tripOwners.length > 0 && !blocksUnreadable ? sharesAcceptedTrip(sc, viewerId, tripOwners) : Promise.resolve(null),
  ]);
  if (circleRows && circleRows.error) {
    log?.error({ err: circleRows.error }, "highlights: circle membership lookup failed — withholding circle_only highlights");
  } else if (circleRows) {
    for (const r of (circleRows.data ?? []) as Array<{ user_id: string }>) circleMembers.add(r.user_id);
  }
  if (shares) {
    if (shares.ok) shared = shares.shared;
    else log?.error({ err: shares.error }, "highlights: trip membership lookup failed — withholding trip_only highlights");
  }

  const visibleToViewer: HighlightRecord[] = [];
  for (const r of records) {
    const mine = r.owner_id === viewerId;
    if (!mine && blocksUnreadable) { out.set(r.id, notFound("blocks_unreadable")); continue; }
    if (!mine && blocked.has(r.owner_id)) { out.set(r.id, notFound("blocked")); continue; }
    const ok = canViewHighlight(viewerId, r, {
      viewerFollowsOwner: mine || circleMembers.has(r.owner_id),
      sharesTrip: mine || shared.has(r.owner_id),
    });
    if (!ok) { out.set(r.id, notFound("invisible")); continue; }
    if (mine) { out.set(r.id, { ok: true, h: r }); continue; }
    visibleToViewer.push(r);
  }

  if (visibleToViewer.length > 0) {
    const inputs = await readProjectionInputs(
      sc,
      [...new Set(visibleToViewer.map((r) => r.owner_id))],
      visibleToViewer.map((r) => r.id),
    );
    const projectable = new Set(
      filterProjectable(visibleToViewer, viewerId, "public_projection", inputs, log, "decideHighlightViewAccessMany").map((r) => r.id),
    );
    for (const r of visibleToViewer) out.set(r.id, projectable.has(r.id) ? { ok: true, h: r } : notFound("withheld"));
  }
  return out;
}
