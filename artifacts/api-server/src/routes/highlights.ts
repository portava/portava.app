import { Router } from "express";
import type { Response } from "express";
import { auditServedResurfacing } from "../services/highlights/resurfacingSuppressionAudit.js";
import { requireUser, sendError } from "../lib/http"; import { retainedAccessOf } from "../lib/tripRetainedRecordGuard.js";
import { getServiceClient } from "../lib/supabase"; import { isExcluded, readBlockExclusions, readPairDirections, readPairExclusion, readBlockDirections } from "../lib/exclusionSet.js";
import { invalidate as invalidateCompassCache } from "../compass/CompassCacheEngine.js";
import {
  canViewHighlight,
  canEngageHighlight,
  ownHighlightRefusal,
  type HighlightEngagement,
  type HighlightVisibility,
  type HighlightRecord,
} from "../lib/highlightPermissions";
import {
  readResurfacingSuppressionsForOwners,
  controlSetter,
  isSuppressed,
  unenforceableControls,
  FEED_ENFORCEABLE_CONTROLS,
  feedSubjectScope,
  RESURFACING_CONTROLS,
  CONTROL_EFFECTS,
  type ResurfacingSuppressions,
} from "../services/highlights/highlightResurfacing.js";
import {
  readProjectionPolicies,
  resolveLocationDisclosure,
  LOCATION_PRECISION_LADDER,
  PERSON_VISIBILITY_LADDER,
  MEMORY_CONSENT_DIMENSIONS,
  type ProjectionPolicyRead,
} from "../services/highlights/highlightProjectionPolicy.js";
import {
  listResurfacingControls,
  setResurfacingControl,
  clearResurfacingControl,
  readProjectionPolicyForOwner,
  setProjectionPolicy,
  type ControlWriteFailure,
} from "../services/highlights/highlightControlWrites.js";
import { executeRevocation } from "../services/highlights/highlightRevocation.js";
import {
  readProjectionInputs,
  filterProjectable,
  consentEnforcement,
} from "../services/highlights/highlightPublicProjection.js";
import { probeHighlightObject } from "../services/highlights/highlightSchemaAvailability.js";
import {
  HIGHLIGHT_LIFETIME_CLASSES,
  HIGHLIGHT_CLASS_DEFAULTS,
  isHighlightLifetimeClass,
  describeHighlightLifetime,
  describeHighlightLifecycle,
  type HighlightLifetimeClass,
} from "../services/highlights/highlightLifecycle.js";
import { pinnedFirst, rankHighlightRows } from "../services/highlights/highlightRanking.js";
import {
  verifyMemorySources,
  linkHighlightSources,
  readHighlightSources,
  sourceStoreReady,
  MAX_HIGHLIGHT_SOURCES,
  type SourceLinkFailure,
} from "../services/highlights/highlightSources.js";
import { findDirectThreadBetween, ensureDirectPair, chatDespiteMessageSetting } from "../services/telegraph/directConversation.js"; import { resolveInteractionPermissions } from "../services/interactionPermissions.js"; import { findEarlierHighlightReply } from "../services/highlights/highlightReplyIdentity.js"; import { isIdempotencyConflict } from "../services/telegraphReliability.js";
import { canMessage } from "../lib/messagingPermissions"; import { guardTelegraphThreadWrite, sendThreadWriteRefusal } from "../lib/telegraphThreadWrite.js"; // the shared send gates (lane T2, OD-TRUST-5 wave) — on this line so no line below moves
import { isFlagEnabled } from "../lib/featureFlags";
import {
  readMemoryCommandEnvelope,
  sendMemoryCommandRejection, isMemoryKernelEnabled, COMMAND_EVENT,
} from "../lib/memoryCommandBus.js";
import {
  dispatchMemoryCommand,
  type CommandOutcome,
} from "../services/memory/MemoryDomainService.js";
import { nameVisibilitySet, presentedName } from "../lib/publicIdentity";
import { z } from "zod"; import { withoutPlaceWhileThere } from "../lib/delayedPosting.js";
import { postMediaStorageRef } from '../lib/media/postMediaModerationHold.js'; import { namesAnotherPersonsFile, OTHER_PERSONS_FILE_REFUSAL } from "../lib/mediaPathOwnership.js";
import { presentPosters, storagePresence } from '../lib/media/storageBackedPostMedia.js';
import type { SupabaseClient } from "@supabase/supabase-js";

const router = Router();
const UUID = /^[0-9a-f-]{36}$/i;

/* ============================================================================
 * The projected column set, named once.
 *
 * `archived_at` is NEW here. It has existed on `public.highlights` since
 * migration 0026 and, until 2026-09-08, was referenced by NO TypeScript in this
 * repository — grepped, not assumed. Spec §21 gives it a job: Archive is
 * "retain … remove from normal browsing unless explicitly requested", the one
 * REVERSIBLE removal, and it is a different operation from the soft delete in
 * `deleted_at`, which is terminal. Projecting it is what lets
 * lib/highlightPermissions.isHighlightActive tell the two apart; a read that
 * does not project it passes `undefined`, which that function treats as "not
 * asked for", not as "not archived".
 *
 * NOTE for whoever reads the RLS policy next: `highlights_select_active`
 * (migration 2530) does NOT reference archived_at. Archive is enforced
 * app-side, here, and a direct PostgREST read would still see archived rows.
 * ============================================================================ */
const HIGHLIGHT_COLUMNS =
  "id, owner_id, media_url, media_type, media_thumbnail_url, video_duration_seconds, caption, location_name, location_city, location_country, visibility, expires_at, created_at, deleted_at, archived_at";

/* ----------------------------------------------------------------------------
 * §12 / §5 — the three columns migration 2723 added, projected.
 *
 * `lifetime_class`, `lifecycle_state` and `pinned_at` have existed on
 * `public.highlights` since 2723 was applied to production on 2026-09-15, and
 * census §O.3 records exactly what was missing after that: "nothing writes the
 * column and HIGHLIGHT_COLUMNS does not project it, so `describeHighlightLifetime`
 * still answers `unavailable` on every live read".
 *
 * PROJECTED THROUGH A PROBE, NOT APPENDED TO THE CONSTANT. One unknown column
 * fails the WHOLE PostgREST select (PGRST204), so appending these three to
 * HIGHLIGHT_COLUMNS would take every Highlight read on any deployment without
 * 2723 from working to 500. `probeHighlightObject` already answers exactly this
 * question in three states, is memoized for five minutes, and is the mechanism
 * this lane uses for the two control tables. A deployment without the columns
 * therefore keeps the reads it has and gets `unavailable` from
 * `describeHighlightLifetime` — which is the truth, and is the state that
 * function was written to report.
 * -------------------------------------------------------------------------- */
const HIGHLIGHT_CLASS_COLUMNS = ["lifetime_class", "lifecycle_state", "pinned_at"] as const;
const HIGHLIGHT_COLUMNS_WITH_CLASS = `${HIGHLIGHT_COLUMNS}, ${HIGHLIGHT_CLASS_COLUMNS.join(", ")}`;

async function highlightColumns(sc: SupabaseClient | any): Promise<{ columns: string; classProjected: boolean }> {
  const availability = await probeHighlightObject(sc, "highlights", HIGHLIGHT_CLASS_COLUMNS);
  // `unreadable` gets the NARROW set on purpose. The wide one would fail the
  // read outright, and a §12 badge is not worth turning a transient probe
  // failure into an empty profile.
  return availability.state === "ready"
    ? { columns: HIGHLIGHT_COLUMNS_WITH_CLASS, classProjected: true }
    : { columns: HIGHLIGHT_COLUMNS, classProjected: false };
}

/**
 * The expiry predicate, in one place.
 *
 * A NULL `expires_at` is a §4 PERMANENT Highlight — migration 2975 makes the
 * column nullable and constrains NULL to mean exactly that. `gt("expires_at",
 * now)` is NULL-blind: in SQL, `NULL > now` is NULL, which is not TRUE, so a
 * PERMANENT Highlight would silently vanish from every feed the moment the
 * migration landed. That is the failure mode of adding nullability to a column
 * three queries filter on, and it is why this is a named helper rather than
 * three copies of an `.or()`.
 */
const NOT_EXPIRED = (now = new Date()) => `expires_at.is.null,expires_at.gt.${now.toISOString()}`;

/**
 * The §4 class and §5 state of a row, for the wire.
 *
 * Both come from `highlightLifecycle.ts`, which is emphatic that a class is
 * STORED or UNKNOWN and is never inferred from `expires_at - created_at`. The
 * `provenance` travels with the value for exactly that reason: a client can
 * tell "the owner chose DAY" from "nobody has assigned a class" from "this
 * deployment cannot hold one", and those are three different things to render.
 *
 * When the columns were not projected, `describeHighlightLifetime` answers
 * `unavailable` with the reason — which is why this passes the ROW rather than
 * a pre-decided value, and why `classProjected` only decides whether to include
 * the fields at all.
 */
function describeLifetimeFields(row: any, classProjected: boolean): Record<string, unknown> {
  if (!classProjected) return {};
  const lifetime = describeHighlightLifetime(row);
  const lifecycle = describeHighlightLifecycle(row);
  return {
    lifetimeClass: lifetime.provenance === "stored" ? lifetime.cls : null,
    lifetimeProvenance: lifetime.provenance,
    lifecycleState: lifecycle.provenance === "stored" || lifecycle.provenance === "derived" ? lifecycle.state : null,
    lifecycleProvenance: lifecycle.provenance,
    pinnedAt: row.pinned_at ?? null,
  };
}

/* ============================================================================
 * §10 / §11 — the projection policy pass.
 *
 * Highlights/Memories Development Architecture Spec v1:
 *   §10 "Publishing location must never exceed the owner's selected precision";
 *       "Temporary operational location must not leak into durable public
 *        Highlights by default."
 *   §11 the six resurfacing controls, of which DO_NOT_RESURFACE,
 *       KEEP_PRIVATE_FOREVER and HIDE_PERSON_FROM_RESURFACING bear on a
 *       proactively-assembled feed.
 *
 * WHY THE §11 PASS RUNS ON THE FEEDS AND NOT ON THE PROFILE READ. §21 draws the
 * line for us: "Do not resurface — retain and search privately; suppress
 * PROACTIVE resurfacing." GET /users/:id/highlights is an explicit retrieval — a
 * person asked for that person's Highlights — so a DO_NOT_RESURFACE control does
 * not apply to it. GET /highlights/active and GET /highlights/following-feed are
 * assembled by the system and are exactly what "proactive" means.
 *
 * THAT RATIONALE IS ABOUT §11 AND WAS BEING APPLIED TO §10 AS WELL, which was
 * wrong and is corrected here. One section header sat over two independent
 * passes and the sentence above was true of only the first. §10 does not
 * distinguish proactive from explicit: a profile read PUBLISHES a Highlight's
 * `location_name` to a viewer exactly as a feed does, and the owner's selected
 * rung binds either way. So `applyResurfacingControls` still runs on the feeds
 * only, and `applyLocationPrecision` now runs on all three reads that publish a
 * location. It changed nothing on the database of the day it was written —
 * 2721 was unapplied, the policy read answered `absent`, and `absent` is a
 * documented no-op — which is why it was closed BEFORE the migration landed
 * rather than after. 2721 landed on 2026-09-15 and this call site has been
 * enforcing since, with no edit.
 *
 * NO OWNER BYPASS is introduced by that third call site, because neither
 * existing one has it: GET /highlights/active clamps the viewer's own
 * Highlights too. The Memory sibling (`protectMemoryRow`) DOES bypass for the
 * owner, so the two surfaces disagree; which reading §10 wants is an owner
 * decision, and matching the call sites that already exist is the choice that
 * cannot widen disclosure.
 *
 * THREE STATES, NOT TWO. See services/highlights/highlightSchemaAvailability.ts.
 * `absent` (the table does not exist in THIS database) is reported and NOT
 * enforced; `unreadable` fails CLOSED. The difference is decided by PostgREST's
 * own missing-object codes, never by a heuristic.
 *
 * WHICH STATE PRODUCTION IS IN CHANGED ON 2026-09-15. Both passes above were
 * built while 2720 and 2721 were applied to no database, so both ran and
 * enforced nothing on every request. `production-applied-migrations.json`
 * records both applied on 2026-09-15 and the committed production snapshot
 * holds both tables, so every §10 rung and §11 control a user stores is now
 * enforced here. Nothing in this file changed to make that true, and
 * src/test/highlightsMemoriesDeployedStorage.test.ts asserts the fact so the
 * next reader is not left deducing it from a census sentence.
 * ============================================================================ */

/**
 * Drop the Highlights whose owner has asked that they not be resurfaced.
 *
 * Returns the surviving rows. An `unreadable` control table suppresses
 * EVERYTHING — `isSuppressed` returns true for an unreadable set by
 * construction — which on a feed means an empty page rather than a page that
 * silently ignores a user's "never show me this again". An `absent` table
 * suppresses nothing and is logged.
 *
 * ── THE CONTROL LIST IS DERIVED, AND IT USED NOT TO BE ──────────────────────
 * This function held `["DO_NOT_RESURFACE", "KEEP_PRIVATE_FOREVER"]` as a local
 * constant. `CONTROL_EFFECTS` names a FOURTH control that suppresses
 * `proactive_resurfacing` — `HIDE_TRIP` — and the loop never asked about it, so
 * a stored HIDE_TRIP row loaded into a `ready` set and was dropped on the
 * floor: the owner's trip came back at them with a 200 and nothing anywhere
 * said a control had been skipped. Deriving the list from CONTROL_EFFECTS makes
 * that particular mistake unrepeatable — a seventh control cannot be added to
 * the vocabulary and left unenforced here by omission.
 *
 * ── AND ONE OF THEM CANNOT BE RESOLVED ON THIS SURFACE ──────────────────────
 * HIDE_TRIP is keyed on a TRIP id. `public.highlights` carries no trip column
 * (production holds 22 columns and none of them is a trip reference — asserted
 * in src/test/highlightsMemoriesDeployedStorage.test.ts), so no join, no
 * projection and no query here can say which trip a Highlight belongs to.
 * `unenforceableControls` names such a control instead of letting it be
 * skipped, and this function WITHHOLDS rather than resurfacing.
 *
 * That is over-suppression and it is deliberate: it is the same direction this
 * module already takes twice — an unreadable set suppresses everything, and a
 * set carrying an unrecognised control is downgraded whole "rather than
 * enforcing a partial policy that looks complete". It is not §11's HIDE_TRIP,
 * which asks for ONE trip to be hidden; census H90 stays BUILT-BUT-WRONG on
 * exactly that, and the remedy is a trip reference on `highlights`, which is a
 * migration and not this function's to write.
 *
 * Until 2026-09-15 none of this was reachable: migration 2720 was applied to no
 * database, every probe answered `absent`, and no control was enforced at all.
 */
function applyResurfacingControls<T extends { id: string; owner_id: string }>(
  rows: T[],
  set: ResurfacingSuppressions,
  viewerSet: ResurfacingSuppressions,
  log: { error: (obj: unknown, msg: string) => void } | undefined,
  where: string,
): T[] {
  // The VIEWER's own set is read with the same three postures and the same
  // fail-closed rule. It is separate from the owners' set because the two
  // answer different questions — see `controlSetter` — and merging them is
  // what let one user's control govern every user's feed (census H89).
  if (viewerSet.state === "unreadable") {
    log?.error(
      { reason: viewerSet.reason, where },
      "highlights: §11 viewer resurfacing controls unreadable — suppressing every candidate rather than " +
        "resurfacing someone this viewer asked not to see",
    );
    return [];
  }
  if (set.state === "absent") {
    log?.error(
      { reason: set.reason, where },
      "highlights: §11 resurfacing controls are NOT DEPLOYED — feed served without them",
    );
    return rows;
  }
  if (set.state === "unreadable") {
    log?.error(
      { reason: set.reason, where },
      "highlights: §11 resurfacing controls unreadable — suppressing every candidate rather than resurfacing something a user asked to forget",
    );
    return [];
  }

  const unenforceable = unenforceableControls(set);
  if (unenforceable.length > 0) {
    log?.error(
      { unenforceable: [...unenforceable], where },
      "highlights: §11 control(s) set on a subject this surface cannot resolve (public.highlights carries no trip reference) — " +
        "withholding the proactive feed rather than resurfacing something a user asked to hide",
    );
    return [];
  }

  return rows.filter((h) => {
    for (const c of FEED_ENFORCEABLE_CONTROLS) {
      // WHOSE row governs this control. `feedSubjectScope` says which id to
      // match; `controlSetter` says whose stored rows to match it against, and
      // until it existed both were taken from the owners' set.
      const from = controlSetter(c) === "viewer" ? viewerSet : set;
      const subject = feedSubjectScope(c) === "highlight" ? h.id : h.owner_id;
      if (isSuppressed(from, c, subject)) return false;
    }
    return true;
  });
}

/**
 * §10 location precision. Rewrites `location_name` / `location_city` /
 * `location_country` on each row to the owner's selected rung.
 *
 * When no precision is stored — which is EVERY Highlight today, because the
 * column does not exist — the fields are returned unchanged and the reason is
 * logged once for the page. LOCATION_PRECISION_DEFAULT is an OWNER decision and
 * is deliberately not taken here; picking a default would strip location text
 * from every Highlight now on the surface.
 */
function applyLocationPrecision<T extends { id: string; location_name?: string | null; location_city?: string | null; location_country?: string | null }>(
  rows: T[],
  policies: ProjectionPolicyRead,
  log: { error: (obj: unknown, msg: string) => void } | undefined,
  where: string,
): T[] {
  if (policies.state !== "ready") {
    // `unreadable` clamps to HIDDEN inside resolveLocationDisclosure; `absent`
    // leaves the row alone. Both are logged, neither is silent.
    if (policies.state === "unreadable") {
      log?.error(
        { reason: policies.reason, where },
        "highlights: §10 projection policy unreadable — clamping every location to HIDDEN",
      );
    } else {
      log?.error(
        { reason: policies.reason, where },
        "highlights: §10 owner-selected location precision is NOT DEPLOYED — locations served unclamped",
      );
    }
  }
  return rows.map((h) => {
    const stored = policies.state === "ready" ? policies.byHighlightId.get(h.id)?.location_precision : undefined;
    const d = resolveLocationDisclosure(h, stored ?? null, policies);
    return { ...h, location_name: d.location_name, location_city: d.location_city, location_country: d.location_country };
  });
}

/**
 * The engagement gate, once. Every engagement route calls this instead of
 * re-deriving "is this my own highlight" inline — the fork that let
 * lib/highlightPermissions.canEngageHighlight sit exported with zero callers
 * while three handlers each restated its rule. See that file's header for which
 * behaviour was kept and why.
 *
 * Returns true when the action may proceed; otherwise it has already sent the
 * response.
 */
function gateEngagement(
  userId: string,
  h: HighlightRecord,
  action: HighlightEngagement,
  res: Response,
): boolean {
  // `true` for viewerCanView: every caller reaches here only after
  // resolveViewAccess returned, which is the canViewHighlight verdict for this
  // exact viewer and row. Recomputing it here would be a second, divergable
  // answer — the thing this reconciliation exists to remove.
  const verdict = canEngageHighlight(userId, h, action, true);
  if (verdict.allowed) return true;
  if (verdict.reason === "own_highlight") {
    sendError(res, "invalid_payload", ownHighlightRefusal(action));
  } else {
    sendError(res, "not_found", "Highlight not found");
  }
  return false;
}

/* ============================================================================
 * Trip membership — the definition of record, not a local approximation.
 *
 * Every trip_only read on this surface used to compute "shares a trip" as
 *
 *     trip_members WHERE role IN ('owner','member')      -- and nothing else
 *
 * on BOTH sides of the join. That is not what the API means by a trip member.
 * lib/http.ts requireTripMember (the definition of record, http.ts:430-478)
 * accepts a viewer when a trip_members row exists with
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
 * migration 2530 applies it. This is the app-side half of that fix, and it is
 * the ONLY place on this surface that decides trip membership.
 *
 * FAIL CLOSED. supabase-js RESOLVES on a database error, so an unchecked
 * `.data` reads as an empty result. Every read here checks `.error` and
 * returns { ok: false }; callers then withhold every trip_only highlight rather
 * than serving one on the strength of a lookup that did not happen. That is the
 * same answer a genuine "not shared" produces, so the response shape is
 * unchanged — only the log line distinguishes them.
 * ============================================================================ */
const ACCEPTED_TRIP_ROLES = new Set(["owner", "co_host", "member", "viewer"]);

function isAcceptedMembershipRow(r: { role?: string | null; status?: string | null; permissions?: unknown }): boolean {
  if (!r.role || !ACCEPTED_TRIP_ROLES.has(r.role) || retainedAccessOf(r) === "retained_record_only") return false; // the record of an ended trip is no crew (isLiveTripMember)
  return r.status == null || r.status === "accepted";
}

type SharesTripResult =
  | { ok: true; shared: Set<string> }
  | { ok: false; error: unknown };

/**
 * Which of `ownerIds` are accepted crew of a trip that `viewerId` is ALSO
 * accepted crew of, by requireTripMember's rule applied to BOTH people.
 * Four reads, each `.error`-checked: the viewer's membership rows and owned
 * trips (to derive the viewer's accepted trips, owner fallback included), then
 * the owners' rows and ownerships on exactly those trips.
 */
async function sharesAcceptedTrip(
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
    if (isAcceptedMembershipRow(r)) viewerTrips.add(r.trip_id as string);
  }
  for (const t of (viewerOwned.data ?? []) as any[]) {
    if (!viewerRowTrips.has(t.id as string)) viewerTrips.add(t.id as string);
  }
  if (viewerTrips.size === 0) return { ok: true, shared };
  const tripIds = [...viewerTrips];

  const [ownerRows, ownerOwned] = await Promise.all([
    readByPairs(tripIds, others, (trips, people) => sc.from("trip_members").select("trip_id, user_id, role, status, permissions").in("trip_id", trips).in("user_id", people)),
    readByPairs(tripIds, others, (trips, people) => sc.from("trips").select("id, owner_id").in("id", trips).in("owner_id", people)),
  ]);
  if (ownerRows.error) return { ok: false, error: ownerRows.error };
  if (ownerOwned.error) return { ok: false, error: ownerOwned.error };

  const ownerRowKeys = new Set<string>();
  for (const r of (ownerRows.data ?? []) as any[]) {
    ownerRowKeys.add(`${r.trip_id}:${r.user_id}`);
    if (isAcceptedMembershipRow(r)) shared.add(r.user_id as string);
  }
  for (const t of (ownerOwned.data ?? []) as any[]) {
    if (!ownerRowKeys.has(`${t.id}:${t.owner_id}`)) shared.add(t.owner_id as string);
  }
  return { ok: true, shared };
}

/**
 * The accepted crew of one trip, by the same rule: accepted rows plus the
 * trips.owner_id fallback when the owner holds no row. Used for the `?tripId=`
 * filter on /highlights/active: who may ask, and whose highlights are on the
 * page. The per-highlight permission check still runs on top of it.
 */
async function acceptedMemberIdsOfTrip(
  sc: SupabaseClient,
  tripId: string,
): Promise<{ ok: true; ids: Set<string> } | { ok: false; error: unknown }> {
  const [rows, trip] = await Promise.all([
    sc.from("trip_members").select("user_id, role, status, permissions").eq("trip_id", tripId),
    sc.from("trips").select("owner_id").eq("id", tripId).maybeSingle(),
  ]);
  if (rows.error) return { ok: false, error: rows.error };
  if (trip.error) return { ok: false, error: trip.error };
  const ids = new Set<string>();
  const rowUsers = new Set<string>();
  for (const r of (rows.data ?? []) as any[]) {
    rowUsers.add(r.user_id as string);
    if (isAcceptedMembershipRow(r)) ids.add(r.user_id as string);
  }
  const ownerId = (trip.data as any)?.owner_id as string | null | undefined;
  if (ownerId && !rowUsers.has(ownerId)) ids.add(ownerId);
  return { ok: true, ids };
}

/* ============================================================================
 * Internal helper — resolve whether viewerId can access highlightId.
 * Checks blocks, loads highlight, resolves circle/trip membership, and calls
 * canViewHighlight. Returns null + sends the error response on failure.
 * ============================================================================ */
async function resolveViewAccess(
  sc: SupabaseClient,
  viewerId: string,
  highlightId: string,
  res: Response,
  log?: { error: (obj: unknown, msg: string) => void },
): Promise<{ h: HighlightRecord } | null> {
  const verdict = await decideHighlightViewAccess(sc, viewerId, highlightId, log);
  if (verdict.ok) return { h: verdict.h };
  sendError(res, verdict.code, verdict.message);
  return null;
}

/**
 * The verdict behind `resolveViewAccess`, with no response attached.
 *
 * `resolveViewAccess` is the gate in front of the routes a viewer reaches for
 * ONE Highlight they did not post: POST /highlights/:id/view, POST and DELETE
 * /highlights/:id/like, POST /highlights/:id/reply, POST /highlights/:id/report
 * and GET /highlights/:id/actions. The detail read authorizes its full row through
 * the same record gate before returning any payload.
 *
 * WHY IT IS SEPARATE. `routes/collections.ts` previews a SAVED Highlight — a
 * caption and a media URL — for whatever id sits in a collection, and it did so
 * through the service client with no gate at all: an id saved while the
 * Highlight was visible kept serving its caption after the owner made it
 * private, deleted it, let it expire, set KEEP_PRIVATE_FOREVER or blocked the
 * saver (census-highlights-memories H81/H91/H189). The Telegraph share card
 * (`services/telegraph/shareables.ts` loadHighlight) is the same read on a
 * sibling door. A preview is a read of the Highlight, so it must take THIS
 * answer rather than a second copy of it; the response-sending wrapper above
 * could not be called from a list.
 *
 * Every refusal below is the one `resolveViewAccess` always gave. Nothing in
 * the ladder changed by the split. `reason` says WHICH rung refused, for
 * callers that render a state rather than a 404 (the share card distinguishes
 * "blocked" from "could not check"); `code` and `message` are unchanged.
 */
export type HighlightViewRefusal =
  | "unreadable"          // the highlights row could not be read
  | "missing"             // no such row
  | "blocks_unreadable"   // the two-way blocks read failed — withheld
  | "blocked"             // a block in either direction
  | "invisible"           // canViewHighlight: inactive, or visibility not met
  | "membership_unreadable" | "projection_unreadable" | OwnerRefusal // the last: the owner's account
  | "withheld";           // a §10/§11 owner decision refuses public_projection

export type HighlightViewVerdict =
  | { ok: true; h: HighlightRecord; policies?: ProjectionPolicyRead }
  | { ok: false; code: "db_error" | "not_found"; message: string; reason: HighlightViewRefusal };

export async function decideHighlightViewAccess(
  sc: SupabaseClient,
  viewerId: string,
  highlightId: string,
  log?: { error: (obj: unknown, msg: string) => void },
): Promise<HighlightViewVerdict> {
  const notFound = (reason: Exclude<HighlightViewRefusal, "unreadable">): HighlightViewVerdict =>
    ({ ok: false, code: "not_found", message: "Highlight not found", reason });
  // An unreadable `highlights` table is NOT a missing highlight. supabase-js
  // RESOLVES on a DB error, so `const { data: h }` bound null and this helper —
  // the gate in front of view, like, unlike, reply and report — answered a table
  // outage with "Highlight not found". That is not a permission verdict and it
  // discloses nothing to say so: we do not know whether the row exists, so
  // db_error is both the honest answer and the safe one. §28.11.
  const { data: h, error: hErr } = await sc
    .from("highlights")
    .select("id, owner_id, visibility, expires_at, deleted_at, archived_at")
    .eq("id", highlightId)
    .maybeSingle();

  if (hErr) {
    log?.error({ err: hErr, highlightId }, "highlights: highlight read failed — cannot resolve access");
    return { ok: false, code: "db_error", message: hErr.message, reason: "unreadable" };
  }
  if (!h) return notFound("missing");

  return decideHighlightRecordAccess(sc, viewerId, h as HighlightRecord, log);
}

/** Authorize the exact row being projected; never gate one snapshot then read another payload. */
async function decideHighlightRecordAccess(
  sc: SupabaseClient, viewerId: string, record: HighlightRecord,
  log?: { error: (obj: unknown, msg: string) => void }, strictReads = false,
): Promise<HighlightViewVerdict> {
  const highlightId = record.id;
  const notFound = (reason: Exclude<HighlightViewRefusal, "unreadable">): HighlightViewVerdict =>
    ({ ok: false, code: "not_found", message: "Highlight not found", reason });
  const ownerId = record.owner_id;

  // Block check (both directions). FAIL CLOSED.
  //
  // supabase-js RESOLVES rather than throws on a DB error, so `.data` is null on
  // a failed query and the old `if (blockedByMe.data || blockingMe.data)` read a
  // blocks-table failure as "these two users are not blocked" — the highlight,
  // and every engagement action gated by this helper, was served. That is the
  // MEM·M6 defect that routes/memories.ts fixed on the memories surface
  // (isBlocked() there returns true on either error); the highlights surface
  // never got the same treatment, in this helper or in the three feed routes.
  // Spec §10: "blocking and account deletion must suppress future social
  // resurfacing"; §28.11: never swallow a failure into a plausible-looking
  // permissive answer.
  if (viewerId !== ownerId) {
    // census-telegraph T220: the shared pair read, one for each direction, which a
    // page of cards folds; a returned error, a thrown read and a non-list answer
    // are all `ok: false`, kept apart from a real block as before.
    const pair = await readPairDirections(sc, viewerId, ownerId);
    if (!pair.ok) return notFound("blocks_unreadable");
    if (isExcluded(pair, ownerId)) return notFound("blocked");
  }

  // Resolve circle/trip membership when needed
  let viewerFollowsOwner = viewerId === ownerId;
  let sharesTrip = viewerId === ownerId;

  if (viewerId !== ownerId && record.visibility === "circle_only") {
    // `Boolean(circleMember.data)` read a resolved DB error as "not in the
    // circle". The deny is right — withholding is the safe answer — but nothing
    // could tell it apart from a real one, which is the entry this site carries
    // on the unchecked-reads ledger. Same treatment as the trip_only branch
    // below: withhold, and say why.
    const circleMember = await sc
      .from("circle_memberships").select("other_id").eq("user_id", ownerId).eq("other_id", viewerId).maybeSingle();
    if (circleMember.error) {
      log?.error({ err: circleMember.error, highlightId }, "highlights: circle membership lookup failed — withholding circle_only highlight");
      if (strictReads) return notFound("membership_unreadable");
      viewerFollowsOwner = false;
    } else {
      viewerFollowsOwner = Boolean(circleMember.data);
    }
  }

  if (viewerId !== ownerId && record.visibility === "trip_only") {
    const shares = await sharesAcceptedTrip(sc, viewerId, [ownerId]);
    if (shares.ok) {
      sharesTrip = shares.shared.has(ownerId);
    } else {
      if (strictReads) return notFound("membership_unreadable");
      // Withhold: sharesTrip stays false and the highlight reads as not found.
      log?.error({ err: shares.error, highlightId }, "highlights: trip membership lookup failed — withholding trip_only highlight");
    }
  }

  if (!canViewHighlight(viewerId, record, { viewerFollowsOwner, sharesTrip })) return notFound("invisible");

  // The owner's account, and then §10/§11, the owner's stored decisions about
  // OTHER people: every route behind this gate is `public_projection`, the viewer
  // came to a specific Highlight. The account answers FIRST, so `withheld`, which
  // the share card asks again for itself, never stands for a closed account.
  // Same answer as every refusal above: not_found, indistinguishable from an
  // absence. The owner is never refused their own record.
  if (viewerId !== ownerId) {
    const [owners, inputs] = await Promise.all([
      refusedOwners(sc, viewerId, [ownerId], log, "resolveViewAccess"), readProjectionInputs(sc, [ownerId], [highlightId])]);
    const closed = owners.get(ownerId);
    if (closed) return notFound(closed);
    if (strictReads && (inputs.controls.state === "unreadable" || inputs.policies.state === "unreadable")) return notFound("projection_unreadable");
    const projectable = filterProjectable([record], viewerId, "public_projection", inputs, log, "resolveViewAccess");
    if (projectable.length === 0) return notFound("withheld");
    return { ok: true, h: record, policies: inputs.policies };
  }

  return { ok: true, h: record };
}

/**
 * `decideHighlightViewAccess` for a LIST of ids, in a fixed number of reads.
 *
 * The collection preview used to call the single verdict once per saved
 * Highlight — a highlights read, two blocks reads, maybe a circle or trip
 * read and two §10/§11 reads, each awaited in turn, for up to a hundred rows
 * (census-highlights-memories §AE, verifier F5). This is the same ladder, rung
 * for rung, over the whole page: one highlights read, one two-direction blocks
 * read over the owner set, one circle and one trip read for the owners that need
 * them, one of the owners' accounts, one §10/§11. `collectionsPreviewPrivacy.test.ts`
 * holds it to the single verdict row by row (accounts and unreadable reads included).
 *
 * A failed read refuses only the rows it decides: an unreadable highlights read
 * answers `unreadable` for every id, an unreadable blocks read `blocks_unreadable`
 * for every row the viewer does not own.
 */
export async function decideHighlightViewAccessMany(
  sc: SupabaseClient,
  viewerId: string,
  highlightIds: readonly string[],
  log?: { error: (obj: unknown, msg: string) => void },
): Promise<Map<string, HighlightViewVerdict>> {
  const out = new Map<string, HighlightViewVerdict>();
  const ids = [...new Set(highlightIds)];
  if (ids.length === 0) return out;
  const notFound = (reason: Exclude<HighlightViewRefusal, "unreadable">): HighlightViewVerdict =>
    ({ ok: false, code: "not_found", message: "Highlight not found", reason });

  const { data: rows, error: hErr } = await sc
    .from("highlights")
    .select("id, owner_id, visibility, expires_at, deleted_at, archived_at")
    .in("id", ids);
  if (hErr) {
    log?.error({ err: hErr, count: ids.length }, "highlights: highlight read failed — cannot resolve access for the list");
    for (const id of ids) out.set(id, { ok: false, code: "db_error", message: hErr.message, reason: "unreadable" });
    return out;
  }
  const byId = new Map<string, HighlightRecord>();
  for (const r of (rows ?? []) as HighlightRecord[]) byId.set(r.id, r);
  for (const id of ids) if (!byId.has(id)) out.set(id, notFound("missing"));

  const records = [...byId.values()];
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
    const ownerIds = [...new Set(visibleToViewer.map((r) => r.owner_id))];
    const [owners, inputs] = await Promise.all([
      refusedOwners(sc, viewerId, ownerIds, log, "decideHighlightViewAccessMany"),
      readProjectionInputs(sc, ownerIds, visibleToViewer.map((r) => r.id)),
    ]);
    const projectable = new Set(
      filterProjectable(visibleToViewer, viewerId, "public_projection", inputs, log, "decideHighlightViewAccessMany").map((r) => r.id),
    );
    for (const r of visibleToViewer) out.set(r.id, owners.has(r.owner_id) ? notFound(owners.get(r.owner_id)!) : projectable.has(r.id) ? { ok: true, h: r } : notFound("withheld"));
  }
  return out;
}

/**
 * §12 finiteness bounds for GET /highlights/following-feed, engaged only when
 * `highlights_feed_bounded_enabled` is on (migration 2339). 60 is a page of
 * highlights, not a policy about how many Highlights a person may have.
 */
const FOLLOWING_FEED_DEFAULT_LIMIT = 60;
const FOLLOWING_FEED_MAX_LIMIT = 200;

const EXPIRY_HOURS = [3, 6, 12, 24, 48] as const;
const MAX_VIDEO_DURATION_SECONDS = 10;

const KNOWN_FILTER_IDS = [
  'original', 'wanderlust', 'golden_hour', 'deep_ocean', 'mist', 'polaroid',
  'noir', 'safari', 'vivid', 'sunset', 'arctic', 'velvet',
] as const;

/**
 * §12 / §3.6 — one place that maps a source-link refusal onto a status.
 *
 * The five failures are five different things and each gets its own answer:
 * "2722 is not on this database" (404 feature_disabled) is not "the database
 * is unreachable" (503, retryable) is not "that Memory is not yours" (403) is
 * not "your request is malformed" (400) is not "we wrote nothing and do not
 * know why" (503). Collapsing any pair would make one of them silently
 * retryable or silently permanent — the same reason
 * services/highlights/highlightControlWrites.ts returns a discriminated
 * refusal rather than a boolean.
 */
function sendSourceLinkFailure(
  res: any,
  req: any,
  reason: SourceLinkFailure,
  detail: string,
  where: string,
): void {
  switch (reason) {
    case "invalid": case "kept_private": // §AJ: the detail says which (owner-only request, so naming it is no oracle)
      sendError(res, "invalid_payload", detail);
      return;
    case "source_not_owned":
      // "Not yours" and "not there" are the same answer here too: the
      // alternative is an oracle for whether an arbitrary UUID is a Memory.
      sendError(res, "forbidden", "One or more source memories are not available.");
      return;
    case "not_deployed":
      req.log.error({ detail, where }, "highlights: highlight_sources is not deployed — migration 2722 is not applied on this database");
      sendError(res, "feature_disabled", "Highlight sources are not available on this deployment yet.");
      return;
    case "write_unconfirmed":
      req.log.error({ detail, where }, "highlights: highlight_sources write affected fewer rows than it sent — refusing rather than reporting a partial provenance");
      sendError(res, "degraded_unavailable", "We could not record what this highlight is built from. Please try again.");
      return;
    default:
      req.log.error({ detail, where }, "highlights: highlight_sources unavailable");
      sendError(res, "degraded_unavailable", "We could not record what this highlight is built from. Please try again.");
  }
}

const createHighlightSchema = z.object({
  mediaUrl: z.string().min(1, "media_url is required"),
  mediaType: z.string().min(1),
  videoDurationSeconds: z.number().nullable().optional(),
  caption: z.string().max(500).nullable().optional(),
  locationName: z.string().max(200).nullable().optional(),
  locationCity: z.string().max(100).nullable().optional(),
  locationCountry: z.string().max(100).nullable().optional(), showPlaceNow: z.boolean().optional(), // lib/delayedPosting
  visibility: z
    .enum(["public", "travelers_nearby", "circle_only", "trip_only", "private"])
    .default("public"),
  expiresInHours: z.number().int().refine((h) => EXPIRY_HOURS.includes(h as any), {
    message: `expiresInHours must be one of: ${EXPIRY_HOURS.join(", ")}`,
  }).default(24),
  filterId: z.enum(KNOWN_FILTER_IDS).optional().default('original'),
  filterIntensity: z.number().int().min(0).max(100).optional().default(100),
  mediaThumbnailUrl: z.string().min(1).nullable().optional(),
  mediaDurationSeconds: z.number().int().min(0).max(10).nullable().optional(),
  /**
   * §4 HighlightLifetime. OPTIONAL, and absent means absent: a Highlight
   * created without one has NO class, which `describeHighlightLifetime` reports
   * as "no class has been assigned". It is deliberately NOT defaulted to DAY —
   * nothing in §12 assigns hour boundaries to the classes, so a default would
   * be invented product policy wearing the spec's vocabulary, which is exactly
   * what `highlightLifecycle.ts`'s header refuses to do.
   */
  lifetimeClass: z.enum(HIGHLIGHT_LIFETIME_CLASSES).optional(),
  /**
   * §12 / §3.6 — the Memories this Highlight projects.
   *
   * OPTIONAL, and absent means absent. §12 says a Highlight IS a projection
   * over Memories, so a required field would be the truer shape — and making
   * it required would break every Stories-style create this route already
   * serves, which is a product migration (census H93) rather than a wiring
   * gap. What absent must NOT mean is "invent a provenance": a Highlight with
   * no source is stored with no link rows and reads back `sourceMemoryIds: []`.
   *
   * Only MEMORY sources are accepted. `highlight_sources.source_type` admits
   * 'EPISODE' because 2722's CHECK does, and `memory_episodes` (census H23)
   * has no CREATE TABLE in this tree, so an EPISODE id could not be verified
   * against anything — see services/highlights/highlightSources.ts.
   */
  sourceMemoryIds: z.array(z.string().uuid()).max(MAX_HIGHLIGHT_SOURCES).optional(),
});

/* ============================================================================
 * POST /highlights — create a highlight
 * ============================================================================ */
router.post("/highlights", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const parsed = createHighlightSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const d = await withoutPlaceWhileThere(getServiceClient() ?? client, user.id, parsed.data); if (namesAnotherPersonsFile(d.mediaUrl, user.id) || namesAnotherPersonsFile(d.mediaThumbnailUrl, user.id)) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; } // before any write

  // Reject video highlights longer than 10 seconds, or with missing duration
  if (d.mediaType.startsWith("video/")) {
    if (d.videoDurationSeconds == null) {
      sendError(res, "invalid_payload", "videoDurationSeconds is required for video highlights.");
      return;
    }
    if (d.videoDurationSeconds > MAX_VIDEO_DURATION_SECONDS) {
      sendError(res, "invalid_payload", `Highlights and video Postcards can be up to ${MAX_VIDEO_DURATION_SECONDS} seconds.`);
      return;
    }
  }

  // §4 PERMANENT is the one class whose STORAGE differs: a permanent Highlight
  // is one with no expiry, so `expires_at` is NULL and migration 2975's CHECK
  // constrains NULL to mean exactly that. Every other class keeps the expiry the
  // caller chose — §12 gives the classes behaviour, not durations, and bucketing
  // `expiresInHours` into them would be invented policy.
  /* ──────────────────────────────────────────────────────────────────────────
   * §12 / §3.6 — verify the provenance BEFORE the Highlight exists.
   *
   * supabase-js has no transactions, so the Highlight insert and the
   * `highlight_sources` insert cannot be one commit. The ordering below is
   * what makes that survivable: everything that can be decided WITHOUT writing
   * is decided first — every source id is checked against `memories`, and
   * `linkHighlightSources` probes the link table — so the only remaining
   * failure is a transient write error on the link itself, which is
   * compensated below by soft-deleting the Highlight that would otherwise
   * stand claiming a provenance it does not have.
   *
   * A Highlight with a WRONG source is worse than no Highlight: it is the
   * claim §21 revocation walks, so a bad link makes a stranger's deletion
   * reach this row, or this owner's deletion miss it.
   * ────────────────────────────────────────────────────────────────────────*/
  const requestedSources = d.sourceMemoryIds ?? [];
  if (requestedSources.length > 0) {
    const ready = await sourceStoreReady(client);
    if (!ready.ok) {
      sendSourceLinkFailure(res, req, ready.reason, ready.detail, "POST /highlights source store probe");
      return;
    }
    const verified = await verifyMemorySources(client, user.id, requestedSources);
    if (!verified.ok) {
      sendSourceLinkFailure(res, req, verified.reason, verified.detail, "POST /highlights");
      return;
    }
  }

  // ONE clock read for this handler. The expiry below and the compensating
  // soft-delete further down are both derived from it: `splitClockGuard`
  // refuses a function that calls `Date.now()` and no-arg `new Date()`, and it
  // is right to — two reads are two different instants, and an expiry computed
  // from one while the row it belongs to is stamped from the other is a
  // Highlight whose lifetime does not match its own record.
  const nowMs = Date.now();
  const permanent = d.lifetimeClass === "PERMANENT";
  const expiresAt = permanent
    ? null
    : new Date(nowMs + d.expiresInHours * 60 * 60 * 1000).toISOString();

  // §17 / §19: the create crosses the command boundary (CREATE_HIGHLIGHT, EXT,
  // migration 3677) so it writes highlight.created and highlight.published in
  // the creating transaction. Kernel OFF (the flag's seed): the legacy insert
  // below, moved verbatim, and no event — exactly as before: the
  // Idempotency-Key is judged only on the kernel path and the legacy path
  // writes no audit line (verifier F2).
  const envelope = readMemoryCommandEnvelope(req);

  const sourceRef = postMediaStorageRef(d.mediaUrl);
  const trackedUpload = sourceRef.kind === 'object' && sourceRef.bucket === 'post-media'
    && sourceRef.path.startsWith(user.id + '/') && z.string().uuid().safeParse(req.get('Idempotency-Key')).success;
  const poster = trackedUpload && d.mediaType.startsWith('video/') && sourceRef.kind === 'object'
    ? (await presentPosters(storagePresence(client), [sourceRef.path])).get(sourceRef.path) : null;
  const commandPayload = {
      media_url: d.mediaUrl,
      media_type: d.mediaType,
      video_duration_seconds: d.videoDurationSeconds ?? null,
      caption: d.caption ?? null,
      location_name: d.locationName ?? null,
      location_city: d.locationCity ?? null,
      location_country: d.locationCountry ?? null,
      visibility: d.visibility,
      expires_in_hours: permanent ? null : d.expiresInHours,
      lifetime_class: d.lifetimeClass ?? null,
      filter_id: d.filterId,
      filter_intensity: d.filterIntensity,
      ...(trackedUpload ? {
        uploaded_highlight_receipt: true, source_memory_ids: requestedSources,
        verified_thumbnail_url: poster ? 'post-media/' + poster : null,
      } : {}),
  };

  const outcome = await dispatchMemoryCommand<{ id: string; row: any }>({
    sc: client,
    commandType: "CREATE_HIGHLIGHT",
    memoryId: null,
    highlightId: null,
    actorUserId: user.id,
    idempotencyKey: envelope.ok ? envelope.idempotencyKey : "",
    kernelEnvelopeError: envelope.ok ? null : envelope.message,
    legacyUnaudited: true,
    // The function re-checks every invariant and computes the expiry from its
    // own clock; `expires_in_hours` is null exactly for PERMANENT.
    payload: commandPayload,
    // The receipt holds ids only (§23); the row is re-read below under the
    // caller's own client, so a replay answers with the same Highlight.
    fromKernelResult: (r: any) => ({ id: String(r?.id ?? ""), row: null }),
    legacy: async () => {
      if (trackedUpload && envelope.ok) {
        const { data: receipt, error } = await client.rpc('submit_uploaded_highlight', {
          p_command: {actor_user_id:user.id, idempotency_key:envelope.idempotencyKey, type:'CREATE_HIGHLIGHT', payload:commandPayload},
          p_with_events:false,
        });
        if (error) return {ok:false, http:{code:'db_error',message:'Could not publish this Highlight. Retry your upload.'}};
        if (!receipt?.ok || !receipt.result?.id) {
          const conflict = receipt?.reason === 'MEMORY_IDEMPOTENCY_KEY_REUSED';
          return {ok:false, http:{code:conflict ? 'conflict' : 'invalid_payload', message:conflict
            ? 'This submission was already used with different details.' : 'This Highlight can no longer be published.'}};
        }
        return {ok:true, body:{id:receipt.result.id, row:null}};
      }
      const { data, error } = await client
        .from("highlights")
        .insert({
          owner_id: user.id,
          media_url: d.mediaUrl,
          media_type: d.mediaType,
          video_duration_seconds: d.videoDurationSeconds ?? null,
          caption: d.caption ?? null,
          location_name: d.locationName ?? null,
          location_city: d.locationCity ?? null,
          location_country: d.locationCountry ?? null,
          visibility: d.visibility,
          expires_at: expiresAt,
          // Omitted entirely when the caller named no class, so a row without one
          // is NULL rather than a value nobody chose. `undefined` is dropped from a
          // PostgREST insert body; `null` would be written.
          ...(d.lifetimeClass ? { lifetime_class: d.lifetimeClass } : {}),
          // filter_id / filter_intensity DO exist on the live highlights table.
          //
          // The comment that used to sit here said they did not, and it was wrong —
          // measured 2026-09-07 against production (ajrurzioarfkagpuxfnb): both
          // columns are present, NOT NULL, defaulting to 'original' / 100. They were
          // added deliberately by migration 0164_write_path_drift_columns_2.sql,
          // whose own header names this exact pair as "written by the save-story-to-
          // highlight insert" — and routes/stories.ts does write them. So the schema
          // was fixed, one of the two writers was updated, and this one was left
          // validating the client's chosen filter against KNOWN_FILTER_IDS and then
          // discarding it. Every highlight created through this route has been
          // stored as 'original' at intensity 100 regardless of what the user chose.
          filter_id: d.filterId,
          filter_intensity: d.filterIntensity,
          // media_thumbnail_url / media_duration_seconds genuinely do NOT exist
          // live (re-measured the same day): accepted in the payload for client
          // compatibility and deliberately not persisted. One unknown column fails
          // the WHOLE insert (PGRST204), so this distinction is load-bearing.
        })
        .select(HIGHLIGHT_COLUMNS)
        .single();

      if (error) {
        // A PERMANENT Highlight on a database that has not run 2975 fails on the
        // NOT NULL, and on one that has 2723 but not 2975 it would fail the CHECK.
        // Both are REFUSED BY NAME rather than quietly retried with a 24-hour
        // expiry: a Highlight the user asked to keep forever, stored with an
        // expiry, is a promise broken silently — and `describeHighlightLifetime`
        // would grade the row `invalid` anyway.
        const code = String((error as any)?.code ?? "");
        if (permanent && (code === "23502" || code === "23514")) {
          req.log.error(
            { err: error, ownerId: user.id },
            "highlights: PERMANENT refused — highlights.expires_at is still NOT NULL or the 2975 constraint is absent; migration 2975_highlights_permanent_lifetime.sql is not applied on this database",
          );
          return { ok: false, http: { code: "feature_disabled", message: "Permanent highlights are not available on this deployment yet." } };
        }
        // A class this database cannot hold at all (2723 not applied) is the same
        // shape of answer, and PGRST204 is how PostgREST says so.
        if (d.lifetimeClass && code === "PGRST204") {
          req.log.error({ err: error, ownerId: user.id }, "highlights: lifetime_class column is absent — migration 2723 is not applied on this database");
          return { ok: false, http: { code: "feature_disabled", message: "Highlight lifetimes are not available on this deployment yet." } };
        }
        req.log.error({ err: error }, "Failed to create highlight");
        return { ok: false, http: { code: "db_error", message: error.message } };
      }
      return { ok: true, body: { id: String((data as any)?.id ?? ""), row: data } };
    },
  });
  if (!outcome.ok) { sendHighlightCommandFailure(req, res, outcome); return; }

  let data: any = outcome.body.row;
  if (data === null) {
    const { data: readBack, error: readErr } = await client
      .from("highlights")
      .select(HIGHLIGHT_COLUMNS)
      .eq("id", outcome.body.id)
      .eq("owner_id", user.id)
      .maybeSingle();
    if (readErr || !readBack) {
      // The Highlight EXISTS — the command committed — so this is not a
      // failure to create; the caller is told the id and that the body could
      // not be read back, never that nothing happened.
      req.log.error({ err: readErr, highlightId: outcome.body.id }, "highlights: created through the kernel but the row could not be read back");
      res.status(201).json({ id: outcome.body.id, readBack: false });
      return;
    }
    data = readBack;
  }

  /* ──────────────────────────────────────────────────────────────────────────
   * The link write, and its compensation.
   *
   * `linkHighlightSources` is all-or-nothing and reports a partial write as
   * `write_unconfirmed`, so there is no branch here in which SOME of the
   * sources are stored and the caller is told all of them were. If it refuses,
   * the Highlight this request just created is soft-deleted and the request
   * fails: a Highlight standing with a provenance it does not have is the one
   * outcome this pass exists to prevent.
   *
   * The compensating delete is best-effort and is LOGGED when it fails,
   * because the alternative — reporting 201 — would leave the caller believing
   * a link exists. A Highlight that survives a failed compensation is
   * sourceless, which is the same state every Highlight on production is
   * already in; it is not a false provenance.
   * ────────────────────────────────────────────────────────────────────────*/
  const createdId = String((data as any)?.id ?? "");
  let storedSourceIds: string[] = [];
  if (requestedSources.length > 0) {
    const linked = await linkHighlightSources(client, {
      highlightId: createdId,
      sourceIds: requestedSources,
    });
    if (!linked.ok) {
      const undo = await client
        .from("highlights")
        .update({ deleted_at: new Date(nowMs).toISOString() })
        .eq("id", createdId)
        .eq("owner_id", user.id)
        .select("id");
      if (undo.error || !Array.isArray(undo.data) || undo.data.length === 0) {
        req.log.error(
          { highlightId: createdId, ownerId: user.id, linkDetail: linked.detail, undoError: undo.error?.message ?? null },
          "highlights: source link failed AND the compensating delete did not confirm — a sourceless Highlight may be live",
        );
      }
      sendSourceLinkFailure(res, req, linked.reason, linked.detail, "POST /highlights source link");
      return;
    }
    storedSourceIds = linked.value.map((s) => s.sourceId);
  }

  res.status(201).json({
    ...(data as any),
    // §12: what this Highlight projects. `[]` is a real answer — see
    // services/highlights/highlightSources.ts on why sourceless is reported
    // rather than invented.
    sourceMemoryIds: storedSourceIds,
    viewCount: 0,
    likeCount: 0,
    viewedByMe: false,
    likedByMe: false,
  });
});

/* ============================================================================
 * GET /users/:userId/highlights — active highlights for a user
 * Filtered by viewer permissions + blocks.
 * ============================================================================ */
router.get("/users/:userId/highlights", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const targetId = req.params.userId;
  if (!UUID.test(targetId)) {
    sendError(res, "invalid_payload", "Invalid user id");
    return;
  }

  // Check blocks in both directions. FAIL CLOSED — see resolveViewAccess above:
  // an errored lookup used to read as "not blocked" and serve the profile's
  // highlights. Serving an EMPTY list on an unresolvable block state is the safe
  // answer here (it is what a genuine block returns) and keeps the route's
  // contract; it does not pretend the user has no highlights, it declines to
  // decide who may see them.
  // census-telegraph T220: the shared pair read, through the same (user)
  // client — both directions in one `.limit(1)` read; every failure is
  // `ok: false`, logged and served empty exactly as the error was.
  const pair = await readPairExclusion(client, user.id, targetId);
  if (!pair.ok) {
    req.log.error({ err: pair.reason }, "highlights: block lookup failed — failing closed");
    res.status(200).json({ highlights: [] });
    return;
  }
  if (isExcluded(pair, targetId)) {
    res.status(200).json({ highlights: [] });
    return;
  }

  const isOwnProfile = user.id === targetId;

  // Load active (non-expired, non-deleted) highlights for target user
  const profileProjection = await highlightColumns(client);
  const { data: rows, error } = await client
    .from("highlights")
    .select(profileProjection.columns)
    .eq("owner_id", targetId)
    .is("deleted_at", null)
    // §21 Archive: "remove from normal browsing unless explicitly requested".
    // A profile view is browsing. The owner reaches archived Highlights through
    // GET /highlights/archived, which is the explicit request.
    .is("archived_at", null)
    .or(NOT_EXPIRED())
    .order("created_at", { ascending: true });

  if (error) {
    req.log.error({ err: error }, "Failed to load user highlights");
    sendError(res, "db_error", error.message);
    return;
  }

  // §12: "Pinned/manual order always outranks automatic ordering." Applied
  // BEFORE any permission filtering below reorders nothing and after the query
  // has chosen its own order, so an unpinned page keeps `ORDER BY created_at`
  // exactly as it was. See pinnedFirst for what this deliberately does NOT do.
  const highlights = pinnedFirst((rows ?? []) as any[]);

  // For non-owners, check circle (follows) + trip membership to filter restricted visibility
  let viewerFollowsOwner = false;
  let sharesTrip = false;

  if (!isOwnProfile && highlights.some((h) => ["circle_only", "trip_only"].includes(h.visibility))) {
    const sc = getServiceClient();
    if (sc) {
      const circleMember = await sc
        .from("circle_memberships").select("other_id").eq("user_id", targetId).eq("other_id", user.id).maybeSingle();
      if (circleMember.error) {
        req.log.error({ err: circleMember.error, targetId }, "highlights: circle membership lookup failed — withholding circle_only highlights");
        viewerFollowsOwner = false;
      } else {
        viewerFollowsOwner = Boolean(circleMember.data);
      }

      if (highlights.some((h) => h.visibility === "trip_only")) {
        const shares = await sharesAcceptedTrip(sc, user.id, [targetId]);
        if (shares.ok) {
          sharesTrip = shares.shared.has(targetId);
        } else {
          // Withhold the trip_only ones; everything else on the profile is
          // still decided on its own merits.
          req.log.error({ err: shares.error, targetId }, "highlights: trip membership lookup failed — withholding trip_only highlights");
        }
      }
    }
  }

  if (isOwnProfile) {
    viewerFollowsOwner = true;
    sharesTrip = true;
  }

  // Filter by permission, then by the owner's account
  const permitted = await withoutRefusedOwners(getServiceClient(), user.id, highlights.filter((h) =>
    canViewHighlight(user.id, h as any, { viewerFollowsOwner, sharesTrip }),
  ), req.log, "GET /users/:userId/highlights");

  // §10/§11 — the owner's stored decisions about OTHER people. A profile
  // visit is `public_projection`: nothing was resurfaced, the viewer came
  // here — so KEEP_PRIVATE_FOREVER and a refused SHARE consent withhold, and
  // DO_NOT_RESURFACE / a refused RESURFACE consent deliberately do not (§21:
  // "retain and search privately; suppress proactive resurfacing"). The owner's
  // own profile skips the read: the owner is never refused their own record.
  // The policy read is kept and reused for the §10 location clamp below.
  const gateClient = getServiceClient();
  const inputs = isOwnProfile
    ? null
    : await readProjectionInputs(gateClient, [targetId], permitted.map((h: any) => h.id as string));
  const visible = inputs
    ? filterProjectable(permitted as any[], user.id, "public_projection", inputs, req.log, "GET /users/:userId/highlights")
    : permitted;

  if (visible.length === 0) {
    res.status(200).json({ highlights: [] });
    return;
  }

  const highlightIds = visible.map((h: any) => h.id as string);

  // Batch-fetch view + like counts + viewer status
  const [viewRows, likeRows, viewedRows, likedRows] = await Promise.all([
    client.from("highlight_views").select("highlight_id").in("highlight_id", highlightIds),
    client.from("highlight_likes").select("highlight_id").in("highlight_id", highlightIds),
    client.from("highlight_views").select("highlight_id").eq("viewer_id", user.id).in("highlight_id", highlightIds),
    client.from("highlight_likes").select("highlight_id").eq("user_id", user.id).in("highlight_id", highlightIds),
  ]);

  const viewCountMap: Record<string, number> = {};
  const likeCountMap: Record<string, number> = {};
  for (const r of viewRows.data ?? []) viewCountMap[(r as any).highlight_id] = (viewCountMap[(r as any).highlight_id] ?? 0) + 1;
  for (const r of likeRows.data ?? []) likeCountMap[(r as any).highlight_id] = (likeCountMap[(r as any).highlight_id] ?? 0) + 1;
  const viewedSet = new Set<string>((viewedRows.data ?? []).map((r: any) => r.highlight_id as string));
  const likedSet = new Set<string>((likedRows.data ?? []).map((r: any) => r.highlight_id as string));

  // Fetch author profile once
  const sc = getServiceClient();
  let author: any = null;
  if (sc) {
    const { data: p } = await sc.from("profiles").select("id, handle, name, avatar_url").eq("id", targetId).maybeSingle();
    if (p) {
      const allowedNames = await nameVisibilitySet(sc, [targetId]);
      author = { id: (p as any).id, handle: (p as any).handle, name: presentedName(p as any, (p as any).id === user.id || allowedNames.has((p as any).id)), avatarUrl: (p as any).avatar_url ?? null };
    }
  }

  // §10 — clamp each location to the owner's selected precision, exactly as
  // GET /highlights/active and GET /highlights/following-feed do. `sc` is the
  // service client the author lookup above already required; when it is null
  // the policy cannot be read at all, and the honest answer is the same
  // fail-closed one `readProjectionPolicies` gives an unreadable table.
  // `sc` may be null here — the author lookup above already tolerates that — and
  // `readProjectionPolicies` answers `unreadable` for a null client rather than
  // this handler inventing a state of its own. See that function's comment.
  const policies: ProjectionPolicyRead = inputs ? inputs.policies : await readProjectionPolicies(sc, highlightIds);
  const disclosed = applyLocationPrecision(visible as any[], policies, req.log, "GET /users/:userId/highlights");

  const result = disclosed.map((h: any) => ({
    ...h,
    author,
    viewCount: viewCountMap[h.id] ?? 0,
    likeCount: likeCountMap[h.id] ?? 0,
    viewedByMe: viewedSet.has(h.id),
    likedByMe: likedSet.has(h.id),
    ...describeLifetimeFields(h, profileProjection.classProjected),
  }));

  res.status(200).json({ highlights: result });
});

/* ============================================================================
 * GET /highlights/active — all active highlights visible to current user
 * Supports ?userId=, ?city=, ?tripId=, ?limit=
 * ============================================================================ */
router.get("/highlights/active", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const limit = Math.min(Number(req.query.limit ?? 50), 100);
  // ONE clock read for this request. It cuts expired rows out of the query
  // below AND measures §12 recency, so the page cannot contain a row the query
  // judged live and the ranker judges expired. See splitClockGuard.
  const rankedAt = new Date(Date.now());
  const filterUserId = typeof req.query.userId === "string" && UUID.test(req.query.userId) ? req.query.userId : null;
  const filterCity = typeof req.query.city === "string" ? req.query.city : null;
  const filterTripId = typeof req.query.tripId === "string" && UUID.test(req.query.tripId) ? req.query.tripId : null;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Resolve the trip's ACCEPTED crew when a tripId filter is provided. This
  // scopes the query to that crew's highlights; the per-highlight permission
  // check below still decides each one. FAIL CLOSED: an unreadable membership
  // is an error. The page is for that crew only: whose public highlights are on
  // it says who is on the trip. Anybody else is refused, and a trip that does
  // not exist gets the same answer, so the refusal does not say which ids are real.
  let tripMemberIds: Set<string> | null = null;

  if (filterTripId) {
    const members = await acceptedMemberIdsOfTrip(sc, filterTripId);
    if (!members.ok) {
      req.log.error({ err: members.error, tripId: filterTripId }, "highlights: trip crew lookup failed — failing closed");
      sendError(res, "db_error", "Could not resolve trip membership");
      return;
    }
    if (!members.ids.has(user.id)) {
      sendError(res, "not_member", "Not a trip member");
      return;
    }
    tripMemberIds = members.ids;
  }

  // Get blocks list for this user (both directions). FAIL CLOSED.
  //
  // `data ?? []` on an errored query yields an EMPTY block set — nothing
  // filtered — which is indistinguishable at the call site from "this viewer
  // has blocked nobody". A transient blocks-table failure therefore served
  // blocked owners' highlights into the feed. Same defect, same fix, as
  // routes/memories.ts's discovery feed.
  // census-telegraph T220: both directions through the shared reader, readBlockDirections —
  // each read WHOLE by key (a range-less read was cut at db-max-rows) — and every failure (a
  // returned error, a thrown read, an answer that is not a row list, a row naming nobody) `!ok`.
  const blocks = await readBlockDirections(sc, user.id);
  if (!blocks.ok) {
    req.log.error(
      { err: blocks.reason },
      "highlights: block lookup failed — failing closed",
    );
    sendError(res, "db_error", "Could not resolve block state");
    return;
  }
  const blockedIds = new Set<string>([
    ...blocks.ids, // both directions: everyone the viewer blocked, and everyone who blocked them
    // (one read now: the two `.map()`s over blockedByMe / blockingMe are blocks.outgoing / .incoming)
  ]);

  // Build query — include trip_only so trip members can see them
  const activeProjection = await highlightColumns(sc);
  let q = sc
    .from("highlights")
    .select(activeProjection.columns)
    .is("deleted_at", null)
    .is("archived_at", null) // §21 Archive — see GET /users/:id/highlights
    .or(NOT_EXPIRED(rankedAt))
    .in("visibility", ["public", "travelers_nearby", "circle_only", "trip_only"]);
  // §12 "pinned/manual order always outranks automatic ordering" — IN THE
  // QUERY'S OWN ORDER (census H100). The ranker below puts pins first, but
  // only among the rows this read returned, and the read is a `limit * 5`
  // window of the newest: an older pinned Highlight fell outside it and was
  // never ranked at all. Pins first (earliest pin first, the order
  // `pinnedFirst` uses), then newest — so a pin is always inside the window.
  // Only when `pinned_at` is projected on this database (2723).
  if (activeProjection.classProjected) q = q.order("pinned_at", { ascending: true, nullsFirst: false });
  q = q
    .order("created_at", { ascending: false })
    .limit(limit * 5); // over-fetch to account for permission filtering

  if (filterUserId) {
    (q as any) = (q as any).eq("owner_id", filterUserId);
  }
  if (filterCity) {
    (q as any) = (q as any).ilike("location_city", `%${filterCity}%`);
  }
  if (tripMemberIds && tripMemberIds.size > 0) {
    (q as any) = (q as any).in("owner_id", [...tripMemberIds]);
  }

  const { data: rows, error } = await q;
  if (error) {
    req.log.error({ err: error }, "Failed to load active highlights");
    sendError(res, "db_error", error.message);
    return;
  }

  // Filter out blocked users
  const unblocked = (rows ?? []).filter((h: any) => !blockedIds.has(h.owner_id as string));

  // For circle_only highlights, check circle_memberships (not general follows)
  const circleOwnerIds = [...new Set(
    unblocked.filter((h: any) => h.visibility === "circle_only").map((h: any) => h.owner_id as string)
  )];
  const followingSet = new Set<string>();
  if (circleOwnerIds.length > 0) {
    const { data: circleRows, error: circleErr } = await sc
      .from("circle_memberships")
      .select("user_id")
      .eq("other_id", user.id)
      .in("user_id", circleOwnerIds);
    if (circleErr) {
      // `circleRows ?? []` on an error left followingSet empty, which withholds
      // — right answer, silent. Withhold and say so.
      req.log.error({ err: circleErr }, "highlights: circle membership lookup failed — withholding circle_only highlights");
    }
    for (const r of circleRows ?? []) followingSet.add((r as any).user_id as string);
  }

  // For trip_only highlights, determine which owners share a trip with the viewer
  const tripOnlyOwnerIds = [...new Set(
    unblocked.filter((h: any) => h.visibility === "trip_only").map((h: any) => h.owner_id as string)
  )];
  let sharesTripSet = new Set<string>();
  if (tripOnlyOwnerIds.length > 0) {
    const shares = await sharesAcceptedTrip(sc, user.id, tripOnlyOwnerIds);
    if (shares.ok) {
      sharesTripSet = shares.shared;
    } else {
      req.log.error({ err: shares.error }, "highlights: trip membership lookup failed — withholding trip_only highlights");
    }
  }

  // Permission filter — THE shared rule, not a fourth copy of it.
  //
  // This was an inline switch over `visibility` that restated
  // lib/highlightPermissions.canViewHighlight. It reached the same verdict for
  // every case the query can return, because the query already filters
  // deleted_at / expires_at / private — which is exactly why the fork was
  // survivable and exactly why it was dangerous: change the query and the two
  // silently disagree. canViewHighlight re-checks expiry, deletion and (new)
  // archive itself, so the guarantee no longer depends on the SELECT.
  const permitted = await withoutRefusedOwners(sc, user.id, (unblocked as any[]).filter((h) =>
    canViewHighlight(user.id, h as HighlightRecord, {
      viewerFollowsOwner: followingSet.has(h.owner_id as string),
      sharesTrip: sharesTripSet.has(h.owner_id as string),
    }),
  ), req.log, "GET /highlights/active");

  /* ------------------------------------------------------------------------
   * §12 RANKING — and this is the caller census H99 and H101 say the model
   * does not have.
   *
   * H99: "`rankHighlights` — §12's seven factors — has NO caller in
   * `src/routes/` or `src/services/` outside its own module. Only `pinnedFirst`
   * is wired." H101: "`DIVERSITY_DIMENSIONS` … Unreachable." H100 adds the
   * third half: "there is also no automatic ranking on that surface to
   * outrank — it is `ORDER BY created_at`."
   *
   * RANK THEN CUT, and the order of those two words is the design. Ranking
   * AFTER `.slice(0, limit)` would reorder a page that `created_at DESC` had
   * already chosen, so §12's top-ranked Highlight could have been discarded
   * before the ranker ever saw it — a page that LOOKS considered and is not,
   * which is precisely what highlightRanking.ts's own header warns against.
   *
   * WHAT THIS SURFACE CAN AND CANNOT DO is published on the wire below rather
   * than assumed by the client: one of §12's six factors is measurable here
   * (recency, from `created_at`) and two of its four diversity dimensions are
   * keyable (person, venue). `trip` needs a column `public.highlights` does not
   * have — the same one HIDE_TRIP needs, census H90 — and `activity` has no
   * taxonomy at all.
   *
   * `rankedAt` is derived from ONE clock read, shared with the expiry cut in
   * the query above. Two independent reads would let this page contain a row
   * the query judged live and the ranker judges expired — the split
   * `splitClockGuard` refuses, for this reason rather than for tidiness.
   * ---------------------------------------------------------------------- */
  const ranking = rankHighlightRows(permitted as any[], rankedAt);
  const visible = ranking.ordered.slice(0, limit);

  // §11 — this feed is PROACTIVE resurfacing, so the owner's resurfacing
  // controls apply to it. Read for the owners on the page, one query.
  // TWO reads, because there are two setters. The owners' set carries the
  // controls they set about their own records; the viewer's set carries the
  // person-scoped controls THEY set about other people. See `controlSetter`.
  const [suppressed, viewerSuppressed] = await Promise.all([
    readResurfacingSuppressionsForOwners(sc, visible.map((h: any) => h.owner_id as string)),
    readResurfacingSuppressionsForOwners(sc, [user.id]),
  ]);
  const surviving = applyResurfacingControls(
    visible as any[], suppressed, viewerSuppressed, req.log, "GET /highlights/active",
  );

  if (surviving.length === 0) {
    res.status(200).json({ highlights: [] });
    return;
  }

  // §10 — a refused RESURFACE or SHARE consent withholds from a proactive feed.
  // The policy read doubles as the location-precision read below.
  const policies = await readProjectionPolicies(sc, surviving.map((h: any) => h.id as string));
  // ONE inputs object for the filter and the serving-step audit below, so the
  // audit cannot be handed a narrower set of controls than the filter used
  // (lane R wave-1 verification, F9: a viewer-scoped control dropped from the
  // audit alone went unnoticed).
  const projectionInputs = { controls: suppressed, viewerControls: viewerSuppressed, policies };
  const consented = filterProjectable(
    surviving as any[], user.id, "proactive_resurfacing", projectionInputs, req.log, "GET /highlights/active",
  );

  if (consented.length === 0) {
    res.status(200).json({ highlights: [] });
    return;
  }

  const highlightIds = consented.map((h: any) => h.id as string);
  const ownerIds = [...new Set(consented.map((h: any) => h.owner_id as string))];

  // §10 — clamp each location to the owner's selected precision.
  const disclosed = applyLocationPrecision(consented as any[], policies, req.log, "GET /highlights/active");
  // §24 `resurfacing_suppression_violations` — the serving step re-asks the
  // §11 question of every row it is about to hand over, counts any that should
  // not be here (must be zero) and drops them (census H221).
  const served = auditServedResurfacing(disclosed, user.id, projectionInputs, req.log, "GET /highlights/active").filter((h: any) => !filterCity || String(h.location_city ?? "").toLowerCase().includes(filterCity.toLowerCase())); // asking for a town does not find one whose town its owner hides

  // Batch metrics + author profiles
  const [viewRows, likeRows, viewedRows, likedRows, profileRows] = await Promise.all([
    sc.from("highlight_views").select("highlight_id").in("highlight_id", highlightIds),
    sc.from("highlight_likes").select("highlight_id").in("highlight_id", highlightIds),
    sc.from("highlight_views").select("highlight_id").eq("viewer_id", user.id).in("highlight_id", highlightIds),
    sc.from("highlight_likes").select("highlight_id").eq("user_id", user.id).in("highlight_id", highlightIds),
    sc.from("profiles").select("id, handle, name, avatar_url").in("id", ownerIds),
  ]);

  const viewCountMap: Record<string, number> = {};
  const likeCountMap: Record<string, number> = {};
  for (const r of viewRows.data ?? []) viewCountMap[(r as any).highlight_id] = (viewCountMap[(r as any).highlight_id] ?? 0) + 1;
  for (const r of likeRows.data ?? []) likeCountMap[(r as any).highlight_id] = (likeCountMap[(r as any).highlight_id] ?? 0) + 1;
  const viewedSet = new Set<string>((viewedRows.data ?? []).map((r: any) => r.highlight_id as string));
  const likedSet = new Set<string>((likedRows.data ?? []).map((r: any) => r.highlight_id as string));

  const allowedNames = await nameVisibilitySet(sc, ownerIds);
  const profileMap: Record<string, any> = {};
  for (const p of profileRows.data ?? []) {
    profileMap[(p as any).id] = { id: (p as any).id, handle: (p as any).handle, name: presentedName(p as any, (p as any).id === user.id || allowedNames.has((p as any).id)), avatarUrl: (p as any).avatar_url ?? null };
  }

  const result = served.map((h) => ({
    ...h,
    author: profileMap[h.owner_id] ?? null,
    viewCount: viewCountMap[h.id] ?? 0,
    likeCount: likeCountMap[h.id] ?? 0,
    viewedByMe: viewedSet.has(h.id),
    likedByMe: likedSet.has(h.id),
    ...describeLifetimeFields(h, activeProjection.classProjected),
  }));

  // §12's CEILING, on the wire — the same posture `consentEnforcement` takes
  // for §10 and `unenforceableControls` for §11: the limit is a fact the server
  // knows, so the server says it rather than letting a client infer that a page
  // headed "ranked" was ranked on all six factors and all four dimensions.
  res.status(200).json({
    highlights: result,
    ranking: {
      factorsMeasured: ranking.factorsMeasured,
      factorsUnmeasured: ranking.factorsUnmeasured,
      diversityApplied: ranking.diversityApplied,
      diversityUnresolvable: ranking.diversityUnresolvable,
      pinnedCount: ranking.pinnedCount,
      note:
        "§12 ordering: pinned first, then recency, then a diversity pass. An unmeasured factor is " +
        "excluded from the score rather than scored zero, and an unresolvable dimension is not " +
        "constrained at all — `trip` needs a column public.highlights does not carry.",
    },
  });
});

/* ============================================================================
 * §5 / §12 — PIN and UNPIN.
 *
 * Highlights/Memories Development Architecture Spec v1 §12: "Pinned/manual
 * order always outranks automatic ordering", and §5's lifecycle, which puts
 * PINNED on the diagram.
 *
 * Census H142 (PIN_HIGHLIGHT) and H143 (UNPIN_HIGHLIGHT) are NOT-BUILT with the
 * evidence "no pin column in production, no pin route, no pin in the client.
 * migrations/2723_highlight_class_lifecycle_and_pin.sql:7 pinned_at would add
 * one and is unapplied." The first clause is STALE: 2723 was applied to
 * production on 2026-09-15 and `pinned_at` is in the 20260915 snapshot. The
 * other two clauses were true until this handler and the client action next to
 * it.
 *
 * WHAT THIS WRITES, AND WHAT IT DELIBERATELY DOES NOT.
 * It writes `pinned_at` and NOTHING ELSE. It does not set
 * `lifecycle_state = 'PINNED'`, and the reason is §5's own diagram: the
 * transitions are DRAFT→ACTIVE, ACTIVE→EXPIRED, ACTIVE→PINNED, PINNED→HIDDEN,
 * HIDDEN→EXPIRED. There is no PINNED→ACTIVE edge, so a stored PINNED state
 * could never be undone without making an illegal transition — while §17's
 * command list names UNPIN_HIGHLIGHT, which says it must be undoable. Those two
 * halves of the spec disagree, and resolving a spec disagreement is not this
 * lane's to do. Writing only the column means unpin is a reversal of a fact
 * rather than an illegal move in a state machine, and
 * `describeHighlightLifecycle` DERIVES PINNED from the column, which is the
 * same answer without the claim.
 * ============================================================================ */
/* ============================================================================
 * §17 COMMAND BOUNDARY — the plumbing the three Highlight commands share.
 *
 * §17: "All canonical writes should cross an explicit command boundary for
 * authorization, invariants, idempotency, audit, and downstream event
 * generation", and "canonical mutation and event-outbox insert occur in one
 * database transaction".
 *
 * WHAT WAS MEASURED, AND WHY THIS IS NOT JUST FOUR STRINGS IN A UNION.
 * census-highlights-memories.md H142: "§17's requirement is the COMMAND
 * BOUNDARY, and PIN_HIGHLIGHT is still absent from MEMORY_COMMAND_TYPES — no
 * idempotency key, no receipt, no audit row, no outbox insert." Adding the
 * names to the union would have closed the census row and changed nothing a
 * user or an operator could observe. The four artifacts are what the row asks
 * for, and they are written by public.highlight_kernel_execute (migration
 * 2993) inside ONE transaction with the column change — never from here.
 * supabase-js has no transactions, and a fire-and-forget
 * `void client.from("memory_event_outbox").insert(...)` issues ZERO HTTP
 * requests while reading as an emit; src/test/memoryOutbox.test.ts asserts
 * statically that no such line exists.
 *
 * FLAG-OFF BEHAVIOUR IS BYTE-IDENTICAL. `memory_kernel_enabled` is FALSE on
 * production and `isFlagEnabled` is fail-closed, so every `legacy` closure
 * below is the direct write that shipped before this lane, moved verbatim —
 * including its PGRST204 `feature_disabled` answer and its one-answer 404.
 * What the flag-off path gains is the §24 audit LINE (durable:false); what it
 * does not gain is a row, and the log says which.
 * ============================================================================ */

/** §19's Idempotency-Key, or a 400. Absent header => a fresh, non-idempotent key. */
function highlightIdempotencyKey(req: any, res: any): string | null {
  const env = readMemoryCommandEnvelope(req);
  if (!env.ok) { sendError(res, "invalid_payload", env.message); return null; }
  return env.idempotencyKey;
}

/**
 * Render a non-success outcome.
 *
 * A `rejection` is command-shaped and carries a §24 reason code;
 * `sendMemoryCommandRejection` owns that mapping, and it answers 404
 * "Highlight not found" for BOTH HIGHLIGHT_NOT_FOUND and
 * HIGHLIGHT_AUTH_NOT_OWNER — the one answer these handlers have always given
 * to "not yours, not there, or already deleted". An `http` error keeps the
 * exact code and message the handler used before this lane.
 */
function sendHighlightCommandFailure(
  req: any,
  res: any,
  outcome: Extract<CommandOutcome<unknown>, { ok: false }>,
): void {
  if ("rejection" in outcome) {
    sendMemoryCommandRejection(res, outcome.rejection, req.log);
    return;
  }
  const e = outcome.http;
  sendError(res, e.code as any, e.message, e.exposeDetail ? { exposeDetail: true } : undefined);
}

router.post("/highlights/:id/pin", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const idempotencyKey = highlightIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  const outcome = await dispatchMemoryCommand<{ id: string; pinnedAt: string | null }>({
    sc: client,
    commandType: "PIN_HIGHLIGHT",
    memoryId: null,
    highlightId: id,
    actorUserId: user.id,
    idempotencyKey,
    payload: {},
    fromKernelResult: (r: any) => ({ id, pinnedAt: r?.pinned_at ?? null }),
    legacy: async () => {
      // ONE clock read, bound and derived from. Mixing Date.now() with a
      // no-arg `new Date()` in one function is a split clock.
      const nowMs = Date.now();
      const { data: updated, error } = await client
        .from("highlights")
        .update({ pinned_at: new Date(nowMs).toISOString() })
        .eq("id", id)
        .eq("owner_id", user.id)
        .is("deleted_at", null)
        .select("id, pinned_at");

      if (error) {
        if (String((error as any)?.code ?? "") === "PGRST204") {
          req.log.error({ err: error, highlightId: id }, "highlights: pinned_at column is absent — migration 2723 is not applied on this database");
          return { ok: false, http: { code: "feature_disabled", message: "Pinning is not available on this deployment yet." } };
        }
        req.log.error({ err: error, highlightId: id }, "highlights: pin failed");
        return { ok: false, http: { code: "db_error", message: error.message } };
      }
      // Zero rows: not yours, not there, or already deleted — one answer to
      // this caller, for the same reason the archive handlers give one.
      if (!updated || (updated as any[]).length === 0) {
        return { ok: false, http: { code: "not_found", message: "Highlight not found" } };
      }
      return { ok: true, body: { id, pinnedAt: (updated as any[])[0].pinned_at } };
    },
  });

  if (!outcome.ok) { sendHighlightCommandFailure(req, res, outcome); return; }
  res.status(200).json(outcome.body);
});

/** §17 UNPIN_HIGHLIGHT. A pin a user cannot undo is a trap, not curation. */
router.delete("/highlights/:id/pin", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const idempotencyKey = highlightIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  const outcome = await dispatchMemoryCommand<{ id: string; pinnedAt: null }>({
    sc: client,
    commandType: "UNPIN_HIGHLIGHT",
    memoryId: null,
    highlightId: id,
    actorUserId: user.id,
    idempotencyKey,
    payload: {},
    // §17 lists no `highlight.unpinned`, so this emits highlight.pinned and
    // the event payload carries `command_type` and the resulting `pinned`
    // state — see COMMAND_EVENT in lib/memoryCommandBus.ts and the
    // ADD_MEDIA/REMOVE_MEDIA precedent it follows.
    fromKernelResult: () => ({ id, pinnedAt: null }),
    legacy: async () => {
      const { data: updated, error } = await client
        .from("highlights")
        .update({ pinned_at: null })
        .eq("id", id)
        .eq("owner_id", user.id)
        .is("deleted_at", null)
        .select("id");

      if (error) {
        if (String((error as any)?.code ?? "") === "PGRST204") {
          return { ok: false, http: { code: "feature_disabled", message: "Pinning is not available on this deployment yet." } };
        }
        req.log.error({ err: error, highlightId: id }, "highlights: unpin failed");
        return { ok: false, http: { code: "db_error", message: error.message } };
      }
      if (!updated || (updated as any[]).length === 0) {
        return { ok: false, http: { code: "not_found", message: "Highlight not found" } };
      }
      return { ok: true, body: { id, pinnedAt: null } };
    },
  });

  if (!outcome.ok) { sendHighlightCommandFailure(req, res, outcome); return; }
  res.status(200).json(outcome.body);
});

/* ============================================================================
 * §4 / §12 — which lifetime classes this DEPLOYMENT can actually hold.
 *
 * A client that offered PERMANENT on a database whose `expires_at` is still
 * NOT NULL would offer a choice that fails on save. `representableLifetimeClasses`
 * is the function that answers this and it has never had a caller;
 * `highlightLifecycle.ts`'s header is entirely about why the answer must be
 * measured rather than assumed.
 *
 * WHAT IT CAN AND CANNOT MEASURE. Column EXISTENCE is probeable through
 * PostgREST; column NULLABILITY is not. So this endpoint answers the half it
 * can — whether 2723 landed, which decides whether any class is storable — and
 * marks PERMANENT `mayNotBeStorable`, because that one additionally needs
 * 2975's nullable `expires_at` and no read on this connection can see it. The
 * create path then refuses PERMANENT BY NAME when the database says no. A
 * client that shows the option and reports the refusal is honest in both
 * directions; one that claimed an availability nothing here verified would not
 * be.
 * ============================================================================ */
router.get("/highlights/lifetime-classes", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client } = auth;

  const availability = await probeHighlightObject(client, "highlights", HIGHLIGHT_CLASS_COLUMNS);
  const deployed = availability.state === "ready";

  res.status(200).json({
    deployed,
    classes: HIGHLIGHT_LIFETIME_CLASSES.map((cls) => ({
      cls,
      example: HIGHLIGHT_CLASS_DEFAULTS[cls].example,
      defaultBehavior: HIGHLIGHT_CLASS_DEFAULTS[cls].defaultBehavior,
      // PERMANENT needs a nullable `expires_at`, which migration 2975 provides
      // and which no probe on this connection can see. Named rather than
      // silently offered or silently withheld.
      mayNotBeStorable: cls === "PERMANENT",
    })),
    reason: deployed ? null : (availability as any).reason,
  });
});

/* ============================================================================
 * §10 / §11 — THE CONTROL SURFACE. The half that was missing.
 *
 * Highlights/Memories Development Architecture Spec v1 §10 (an owner's
 * SELECTED location precision, person visibility and consent) and §11 (the six
 * resurfacing controls).
 *
 * Both tables were applied to production on 2026-09-15 and the enforcement
 * that reads them is live, correct and route-tested — `applyResurfacingControls`
 * above and `resolveLocationDisclosure` on all three read paths. Census §O.2
 * then recorded what remained: "There is no route, no service and no script by
 * which a user can set a §11 resurfacing control or a §10 precision rung. Both
 * tables are deployed and EMPTY, and they will stay empty." These five handlers
 * are the writer, and with them every control this repository enforces is a
 * control somebody can actually set.
 *
 * THE PATH ORDER IS LOAD-BEARING. `/highlights/resurfacing-controls` is
 * registered BEFORE `DELETE /highlights/:id`, because Express matches in
 * declaration order and `:id` would otherwise capture the literal segment and
 * refuse it as a malformed UUID — a 400 on a route that exists.
 *
 * AUTHORIZATION IS APP-SIDE, NOT RLS. `requireUser` returns the SERVICE client,
 * which bypasses every policy migrations 2720 and 2721 install. Every check
 * that matters is in `services/highlights/highlightControlWrites.ts` and is
 * exercised by src/test/highlightControlWrites.test.ts.
 * ============================================================================ */

/** One refusal mapping for all five handlers, so no two disagree. */
function sendControlFailure(
  res: Response,
  reason: ControlWriteFailure,
  detail: string,
  log: (obj: any, msg: string) => void,
): void {
  switch (reason) {
    case "key_reused":
      sendError(res, "conflict", "Idempotency-Key already used for a different operation");
      return;
    case "invalid":
      sendError(res, "invalid_payload", detail);
      return;
    case "not_owned":
      // 404, not 403: see ownsHighlight. Telling a caller "that exists but is
      // not yours" makes this endpoint an existence oracle for other people's
      // Highlight ids.
      sendError(res, "not_found", "Highlight not found");
      return;
    case "not_deployed":
      // The control does not exist on this database. It is NOT an error the
      // user caused and it is NOT a stored preference — reporting 200 here
      // would tell somebody their Memory is protected when nothing was written.
      log({ detail }, "highlights: §10/§11 control table is not deployed — refusing rather than reporting a stored preference");
      sendError(res, "feature_disabled", "This privacy control is not available on this deployment.");
      return;
    case "unavailable":
    case "write_unconfirmed":
      log({ detail, reason }, "highlights: §10/§11 control write could not be confirmed — refusing rather than reporting success");
      sendError(res, "degraded_unavailable", "We could not save that privacy setting. Please try again.");
      return;
  }
}

/** Every §11 control this user has set, with what each one suppresses. */
router.get("/highlights/resurfacing-controls", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const listed = await listResurfacingControls(client, user.id);
  if (!listed.ok) {
    sendControlFailure(res, listed.reason, listed.detail, (o, m) => req.log.error(o, m));
    return;
  }

  res.status(200).json({
    controls: listed.value.map((c) => ({
      control: c.control,
      subjectType: c.subjectType,
      subjectId: c.subjectId,
      createdAt: c.createdAt,
      // The surfaces the control acts on travel WITH it, derived from
      // CONTROL_EFFECTS rather than retyped in the client. §21 insists these
      // stay separate operations in the UX as well as the data model, and a
      // client that has to hard-code "do-not-resurface means the feed" is one
      // release away from disagreeing with the server about what it means.
      suppresses: CONTROL_EFFECTS[c.control].suppresses,
      retainsRecord: CONTROL_EFFECTS[c.control].retainsRecord,
    })),
    // Named so a client can render the controls it cannot yet enforce
    // differently, rather than promising an effect the feed does not deliver.
    // This is census H90's ceiling, stated on the wire.
    unenforceableOnFeed: RESURFACING_CONTROLS.filter(
      (c) =>
        (CONTROL_EFFECTS[c].suppresses as readonly string[]).includes("proactive_resurfacing") &&
        !(FEED_ENFORCEABLE_CONTROLS as readonly string[]).includes(c),
    ),
    catalogue: RESURFACING_CONTROLS.map((c) => ({
      control: c,
      scope: CONTROL_EFFECTS[c].scope,
      suppresses: CONTROL_EFFECTS[c].suppresses,
      note: CONTROL_EFFECTS[c].note,
    })),
  });
});

/** Set one §11 control. Idempotent on (owner, control, subject). */
router.put("/highlights/resurfacing-controls", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const parsed = z
    .object({ control: z.string(), subjectId: z.string() })
    .safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", "control and subjectId are required"); return; }

  const set = await setResurfacingControl(client, user.id, parsed.data.control, parsed.data.subjectId, req.get("Idempotency-Key"));
  if (!set.ok) {
    sendControlFailure(res, set.reason, set.detail, (o, m) => req.log.error(o, m));
    return;
  }

  // Fire-and-forget by contract: CompassCacheEngine.invalidate "logs but never
  // throws". A privacy control that was STORED must not be reported as failed
  // because a cache eviction did not land, so this does not gate the 200.
  // CEILING, recorded rather than hidden: this evicts the SETTER's cache. A
  // control that suppresses `public_projection` on somebody else's cached view
  // is not reached by it — see docs/BUILD-BACKLOG.md.
  await invalidateCompassCache(getServiceClient(), user.id, "highlight_privacy_control_changed");
  res.status(200).json({
    control: set.value.control,
    subjectType: set.value.subjectType,
    subjectId: set.value.subjectId,
    createdAt: set.value.createdAt,
    suppresses: CONTROL_EFFECTS[set.value.control].suppresses,
  });
});

/** Clear one §11 control. Idempotent: clearing what is not set is a 200. */
router.delete("/highlights/resurfacing-controls", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  // A DELETE carries its selector in the query string as well as the body,
  // because a fetch() DELETE with a body is awkward on React Native and a
  // control nobody can clear is the trap the service header names.
  const control = (req.body?.control ?? req.query.control) as unknown;
  const subjectId = (req.body?.subjectId ?? req.query.subjectId) as unknown;
  const confirmed = req.body?.confirm === true || req.query.confirm === "true";

  const cleared = await clearResurfacingControl(client, user.id, control, subjectId, { confirmed, idempotencyKey: req.get("Idempotency-Key") });
  if (!cleared.ok) {
    sendControlFailure(res, cleared.reason, cleared.detail, (o, m) => req.log.error(o, m));
    return;
  }

  // Fire-and-forget by contract: CompassCacheEngine.invalidate "logs but never
  // throws". A privacy control that was STORED must not be reported as failed
  // because a cache eviction did not land, so this does not gate the 200.
  // CEILING, recorded rather than hidden: this evicts the SETTER's cache. A
  // control that suppresses `public_projection` on somebody else's cached view
  // is not reached by it — see docs/BUILD-BACKLOG.md.
  await invalidateCompassCache(getServiceClient(), user.id, "highlight_privacy_control_changed");
  res.status(200).json({ cleared: cleared.value.cleared });
});

/** Read one Highlight's §10 projection policy. Owner-only. */
router.get("/highlights/:id/projection-policy", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const read = await readProjectionPolicyForOwner(client, user.id, id);
  if (!read.ok) {
    sendControlFailure(res, read.reason, read.detail, (o, m) => req.log.error(o, m));
    return;
  }

  res.status(200).json({
    highlightId: read.value.highlightId,
    locationPrecision: read.value.locationPrecision,
    personVisibility: read.value.personVisibility,
    consent: read.value.consent,
    // The ladders travel with the policy for the same reason the control
    // catalogue does: §10's rungs COARSEN left to right and a client that
    // reorders them renders a tightening as a loosening.
    locationPrecisionLadder: LOCATION_PRECISION_LADDER,
    personVisibilityLadder: PERSON_VISIBILITY_LADDER,
    consentDimensions: MEMORY_CONSENT_DIMENSIONS,
    // WHICH of those five actually bite, derived from the gate that reads them
    // (services/highlights/highlightPublicProjection.ts) rather than listed
    // here. Same purpose as `unenforceableOnFeed` on the §11 controls route:
    // publishing five dimensions without saying that three are read by nothing
    // leaves a client choosing between three dead switches and a hard-coded
    // copy of a server vocabulary. Census H75's ceiling, on the wire.
    consentEnforcement: consentEnforcement(),
  });
});

/**
 * Set one Highlight's §10 projection policy. PARTIAL — only named fields move.
 *
 * `location_precision` here is the OWNER'S SELECTED RUNG, which is exactly the
 * value `resolveLocationDisclosure` combines with the visibility-implied rung
 * through `strictestPrecision`. Because that combination can only TIGHTEN, an
 * owner selecting a looser rung than their visibility implies does not loosen
 * anything — which is the §10 invariant, and it is enforced on the read path
 * rather than by refusing the write here.
 */
router.put("/highlights/:id/projection-policy", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const parsed = z
    .object({
      // `.optional()` and a null value are DIFFERENT and both are legal: absent
      // means "leave it alone", null means "unset it". Collapsing them would
      // make it impossible to clear a rung once chosen.
      locationPrecision: z.string().nullable().optional(),
      personVisibility: z.string().nullable().optional(),
      consent: z.record(z.string(), z.union([z.boolean(), z.null()])).optional(),
    })
    .safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", "Invalid projection policy payload"); return; }

  const saved = await setProjectionPolicy(client, user.id, id, {
    locationPrecision: parsed.data.locationPrecision as any,
    personVisibility: parsed.data.personVisibility as any,
    consent: parsed.data.consent as any,
  });
  if (!saved.ok) {
    sendControlFailure(res, saved.reason, saved.detail, (o, m) => req.log.error(o, m));
    return;
  }

  // Fire-and-forget by contract: CompassCacheEngine.invalidate "logs but never
  // throws". A privacy control that was STORED must not be reported as failed
  // because a cache eviction did not land, so this does not gate the 200.
  // CEILING, recorded rather than hidden: this evicts the SETTER's cache. A
  // control that suppresses `public_projection` on somebody else's cached view
  // is not reached by it — see docs/BUILD-BACKLOG.md.
  await invalidateCompassCache(getServiceClient(), user.id, "highlight_privacy_control_changed");
  res.status(200).json({
    highlightId: saved.value.highlightId,
    locationPrecision: saved.value.locationPrecision,
    personVisibility: saved.value.personVisibility,
    consent: saved.value.consent,
  });
});

/* ============================================================================
 * GET /highlights/:id/sources — §12 / §3.6, what this Highlight projects.
 *
 * OWNER-ONLY, and that is migration 2722's own decision rather than this
 * route's, quoted from its RLS block: "knowing WHICH Memory a Highlight
 * projects is provenance about the owner's private history, and §23 makes
 * owner-only the default for that. A viewer who may see the Highlight still
 * sees the Highlight; they do not learn what it was built from."
 *
 * Routes hold the SERVICE client, which bypasses RLS, so that policy is not
 * what enforces this here — the ownership pre-read below is. A non-owner and a
 * Highlight that does not exist get the SAME answer, because the alternative
 * turns this into an oracle for whether a given UUID is somebody's Highlight.
 *
 * An empty list is a real answer. Every Highlight on production predates the
 * writer in services/highlights/highlightSources.ts and is genuinely
 * sourceless; reporting that is §22's "unknowns remain null/unresolved". An
 * UNREADABLE table is not an empty list and refuses (§28.11).
 * ============================================================================ */
router.get("/highlights/:id/sources", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const { data: existing, error: existingErr } = await client
    .from("highlights")
    .select("id, owner_id")
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (existingErr) {
    req.log.error({ err: existingErr, highlightId: id }, "highlights: sources pre-read failed");
    sendError(res, "degraded_unavailable", "We could not load this highlight right now. Please try again.");
    return;
  }
  if (!existing || (existing as any).owner_id !== user.id) {
    sendError(res, "not_found", "Highlight not found");
    return;
  }

  const read = await readHighlightSources(client, id);
  if (!read.ok) {
    sendSourceLinkFailure(res, req, read.reason, read.detail, "GET /highlights/:id/sources");
    return;
  }
  res.status(200).json({ highlightId: id, sources: read.value });
});

/* ============================================================================
 * DELETE /highlights/:id — owner soft-delete
 * ============================================================================ */
router.delete("/highlights/:id", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const { data: existing, error: existingErr } = await client
    .from("highlights")
    .select("id, owner_id, deleted_at")
    .eq("id", id)
    // A deleted one is read too: its owner is told that it is deleted.
    .maybeSingle();

  if (existingErr) {
    req.log.error({ err: existingErr, highlightId: id }, "highlights: delete pre-read failed");
    sendError(res, "db_error", existingErr.message);
    return;
  }
  if (!existing || (existing as any).deleted_at) { if ((existing as any)?.owner_id === user.id) await answerDeleted(req, res, existing as any); else sendError(res, "not_found", "Highlight not found"); return; } // the same tap again
  if ((existing as any).owner_id !== user.id) { sendError(res, "forbidden", "Only the owner can delete this highlight"); return; }

  // `.select("id")` is what turns this into an answer.
  //
  // An UPDATE with no .select() returns `data: null` and says NOTHING about how
  // many rows it touched, so `error === null` is not "it worked" — it is "the
  // statement ran". This runs under the caller's own RLS context, so a policy
  // that no longer admits the row matches zero rows, errors nothing, and this
  // handler answered 204 for a highlight still live on the owner's profile.
  // Taking your own content down is exactly the operation that must not lie.
  // ONE clock read for the stamp. `deleteCommittedAt` below is a SECOND,
  // DELIBERATE read taken AFTER the write returns — it starts the §24
  // revocation stopwatch, so folding it into this one would charge the write's
  // own duration to the revocation. Two Date.now() reads with different jobs
  // are fine; mixing one with a no-arg `new Date()` is what split-clock
  // forbids, because those two silently disagree about the same instant.
  const deletedAtMs = Date.now();
  const { data: deleted, error } = await client
    .from("highlights")
    .update({ deleted_at: new Date(deletedAtMs).toISOString() })
    .eq("id", id)
    .eq("owner_id", user.id).is("deleted_at", null)
    .select("id");

  if (error) {
    req.log.error({ err: error }, "Failed to delete highlight");
    sendError(res, "db_error", error.message);
    return;
  }
  if (!deleted || (deleted as any[]).length === 0) { const now = await deletedMeanwhile(client, id, user.id); if (now) { await answerDeleted(req, res, now); return; }
    req.log.error({ highlightId: id, ownerId: user.id }, "highlights: delete matched zero rows — highlight NOT deleted");
    sendError(res, "db_error", "The highlight could not be deleted. Please try again.", { exposeDetail: true });
    return;
  }
  const deleteCommittedAt = Date.now(); await freeItsStory(client, req.log, id, user.id);

  /* §21 — revocation propagation.
   *
   * "Revocation propagation must cover public projection, search index,
   *  semantic embedding, profile Highlight, Trip story derivative, Passport
   *  reference, cached narrative, and any share link. Deletion should be
   *  observable, retryable, and dead-lettered if a downstream cleanup
   *  repeatedly fails."
   *
   * Before this, DELETE set `deleted_at` and stopped. POST /highlights/:id/report
   * already invalidated the Compass cache for exactly the reason that applies
   * here — "their feed should not continue to surface content they reported" —
   * so a DELETED Highlight could outlive its own deletion in a cached Compass
   * feed while a REPORTED one could not. The cache is the one §21 destination
   * this repository can actually reach; the other seven are reported with their
   * measured status (not_applicable where no such destination exists,
   * not_implemented where one does and nothing reaches it). See
   * services/highlights/highlightRevocation.ts — nothing in that report claims a
   * destination was revoked that was not.
   *
   * The revocation does NOT gate the 204. The row is already soft-deleted and
   * every read on this surface filters it; failing the request would tell the
   * owner their deletion did not happen, which is false. The unreached
   * destinations are logged with the highlight id so a repeated failure is
   * dead-letterable. */
  const sc = getServiceClient();
  const report = await executeRevocation("DELETE_HIGHLIGHT", id, {
    invalidateCache: sc
      ? async () => {
          await invalidateCompassCache(sc, user.id, "highlight_deleted");
        }
      : undefined,
    // §24 `privacy_revocation_latency` — census H219. The soft delete above has
    // already committed, so this is the moment the owner's decision took
    // effect and the metric's clock starts there rather than inside the call.
    log: req.log,
    requestedAt: deleteCommittedAt,
  });
  if (!report.complete) {
    req.log.error(
      {
        highlightId: id,
        ownerId: user.id,
        retryable: report.retryable,
        unreached: report.outcomes.filter((o) => o.status !== "revoked" && o.status !== "not_applicable"),
      },
      "highlights: §21 revocation incomplete — destinations remain unrevoked after delete",
    );
  }

  res.status(204).send();
});

/* ============================================================================
 * §21 ARCHIVE — the reversible removal, which is NOT the soft delete.
 *
 * Highlights/Memories Development Architecture Spec v1 §21:
 *   "Delete, archive, do-not-resurface, and 'keep but do not personalize' are
 *    different operations and must remain separate in both data model and UX."
 *   Archive: "Retain canonical Memory; remove from normal browsing unless
 *    explicitly requested."
 *
 * `highlights.archived_at` has existed since migration 0026 and was referenced
 * by no TypeScript in this repository until now — so no migration is needed and
 * no existing row is affected: every archived_at is NULL today, which is why
 * adding `.is("archived_at", null)` to the three list reads changes nothing
 * that is currently on anyone's screen.
 *
 * What makes this Archive and not a second delete:
 *   - it is REVERSIBLE (DELETE /highlights/:id/archive clears it);
 *   - the row is RETAINED and still explicitly retrievable by its owner
 *     (GET /highlights/archived);
 *   - it does NOT set deleted_at, and DELETE /highlights/:id still works on an
 *     archived Highlight, so archiving does not consume the delete.
 *
 * Both writes carry `.select("id")`. An UPDATE with no .select() returns
 * `data: null` and cannot tell one affected row from none, so `error === null`
 * would mean only "the statement ran" — and under the caller's own RLS an
 * update matching zero rows errors nothing at all. Same reasoning, same shape,
 * as the soft delete above.
 * ============================================================================ */
router.post("/highlights/:id/archive", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const idempotencyKey = highlightIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  // §17 HIDE_HIGHLIGHT. `archived_at` is the REVERSIBLE hide and `deleted_at`
  // is terminal; §21 requires them to stay different operations, so this
  // command writes only the first and DELETE /highlights/:id is untouched.
  const outcome = await dispatchMemoryCommand<{ id: string; archivedAt: string | null }>({
    sc: client,
    commandType: "HIDE_HIGHLIGHT",
    memoryId: null,
    highlightId: id,
    actorUserId: user.id,
    idempotencyKey,
    payload: {},
    fromKernelResult: (r: any) => ({ id, archivedAt: r?.archived_at ?? null }),
    legacy: async () => {
      const nowMs = Date.now();
      const { data: updated, error } = await client
        .from("highlights")
        .update({ archived_at: new Date(nowMs).toISOString() })
        .eq("id", id)
        .eq("owner_id", user.id)
        .is("deleted_at", null)
        .select("id, archived_at");

      if (error) {
        req.log.error({ err: error, highlightId: id }, "highlights: archive failed");
        return { ok: false, http: { code: "db_error", message: error.message } };
      }
      if (!updated || (updated as any[]).length === 0) {
        // Zero rows: not yours, not there, or already deleted. Not
        // distinguishable without a second read, and each of the three is a
        // 404 to this caller.
        return { ok: false, http: { code: "not_found", message: "Highlight not found" } };
      }
      return { ok: true, body: { id, archivedAt: (updated as any[])[0].archived_at } };
    },
  });

  if (!outcome.ok) { sendHighlightCommandFailure(req, res, outcome); return; }
  res.status(200).json(outcome.body);
});

/**
 * §21 Archive is reversible. This is the half that makes it so.
 *
 * STILL NOT A COMMAND — and the reason CHANGED on 2026-09-22. It is no longer
 * "§17 names no inverse": `UNHIDE_HIGHLIGHT` IS declared now, as an EXT on the
 * `UPDATE_MEMORY` precedent, mapped to `highlight.hidden` and given a §25 replay
 * effect. The blocker is one step down: migration 2993's applier admits exactly
 * PIN/UNPIN/HIDE and rejects anything else BY NAME, so dispatching the command
 * today would leave un-hide working while the kernel is off — as it is on
 * production — and FAILING the moment it is turned on. 2993 must admit the type
 * first. census-highlights-memories.md §W.3 records the order; the invariant is
 * executable in src/test/highlightsApiUnhideBoundary.test.ts.
 */
router.delete("/highlights/:id/archive", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  // §19 envelope parity with the three sibling writes — and now honoured, not merely validated: this issues a command, so there is a receipt to honour.
  const idempotencyKey = highlightIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  // §17 UNHIDE_HIGHLIGHT — WIRED 2026-09-23, and the wait is the point. The
  // command has been declared in the vocabulary since 2026-09-22, but 2993's
  // applier refused it BY NAME, so dispatching it would have broken un-archive
  // for every owner the moment `memory_kernel_enabled` went true. 3001 admits
  // it (rehearsed on a throwaway database: archived_at cleared, one
  // `highlight.hidden` event carrying `command_type: UNHIDE_HIGHLIGHT`, an
  // outbox row, and a replay of the same key answering duplicate). The
  // sequencing rule census-highlights-memories §W.3 set — "2993 must admit
  // UNHIDE_HIGHLIGHT before any route dispatches it" — is satisfied, so this is
  // the dispatch it was waiting for. The shape is HIDE's exactly, including the
  // `legacy` arm, which is what keeps this correct while the flag is FALSE.
  const outcome = await dispatchMemoryCommand<{ id: string; archivedAt: string | null }>({
    sc: client,
    commandType: "UNHIDE_HIGHLIGHT",
    memoryId: null,
    highlightId: id,
    actorUserId: user.id,
    idempotencyKey,
    payload: {},
    fromKernelResult: () => ({ id, archivedAt: null }),
    legacy: async () => {
      const { data: updated, error } = await client
        .from("highlights")
        .update({ archived_at: null })
        .eq("id", id)
        .eq("owner_id", user.id)
        .is("deleted_at", null)
        .select("id");

      if (error) {
        req.log.error({ err: error, highlightId: id }, "highlights: unarchive failed");
        return { ok: false, http: { code: "db_error", message: error.message } };
      }
      if (!updated || (updated as any[]).length === 0) {
        // Same three-into-one 404 the hide half gives, for the same reason.
        return { ok: false, http: { code: "not_found", message: "Highlight not found" } };
      }
      return { ok: true, body: { id, archivedAt: null } };
    },
  });

  if (!outcome.ok) { sendHighlightCommandFailure(req, res, outcome); return; }
  res.status(200).json(outcome.body);
});

/* ============================================================================
 * GET /highlights/archived — §21's "unless explicitly requested".
 *
 * Owner-only, and it is the ONLY read on this surface that returns archived
 * rows. Expiry is deliberately NOT filtered here: an archived Highlight is
 * being retained, and hiding the retained thing behind the very expiry the
 * owner archived it to escape would make Archive indistinguishable from
 * waiting. Deleted rows are still excluded — Delete is terminal.
 * ============================================================================ */
router.get("/highlights/archived", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const archivedProjection = await highlightColumns(client);
  let archivedQuery = client
    .from("highlights")
    .select(archivedProjection.columns)
    .eq("owner_id", user.id)
    .is("deleted_at", null)
    .not("archived_at", "is", null);
  // §12 pins lead IN THE QUERY (census H100): `pinnedFirst` below reorders
  // only what `.limit(200)` returned, so a pinned Highlight older than the
  // 200 most recently archived was not on the page at all. Pins first, then
  // archived_at order — only when `pinned_at` is projected (2723).
  if (archivedProjection.classProjected) archivedQuery = archivedQuery.order("pinned_at", { ascending: true, nullsFirst: false });
  const { data: rows, error } = await archivedQuery
    .order("archived_at", { ascending: false })
    .limit(200);

  if (error) {
    // An unreadable table is NOT "you have archived nothing". supabase-js
    // RESOLVES on a database error, so an unbound `.error` here would answer
    // `{ highlights: [] }` for an outage and the owner would conclude their
    // archive was lost.
    req.log.error({ err: error, ownerId: user.id }, "highlights: archived read failed — refusing rather than reporting an empty archive");
    sendError(res, "degraded_unavailable", "We could not load your archived highlights. Please try again.");
    return;
  }

  res.status(200).json({ highlights: pinnedFirst((rows ?? []) as unknown as ReadonlyArray<Record<string, unknown> & { pinned_at?: string | null; id?: string }>).map((h: any) => ({ ...h, ...describeLifetimeFields(h, archivedProjection.classProjected) })) }); // pinned first (§12, census H100), archived_at order kept within each partition
});

/* ============================================================================
 * POST /highlights/:id/view — idempotent view upsert
 * ============================================================================ */
router.post("/highlights/:id/view", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Verify viewer has permission to see this highlight
  const access = await resolveViewAccess(sc, user.id, id, res, req.log);
  if (!access) return;

  // Idempotent upsert
  const { error } = await sc
    .from("highlight_views")
    .upsert({ highlight_id: id, viewer_id: user.id, viewed_at: new Date().toISOString() }, { onConflict: "highlight_id,viewer_id" });

  if (error) {
    req.log.error({ err: error }, "Failed to record highlight view");
    sendError(res, "db_error", error.message);
    return;
  }
  res.status(200).json({ viewed: true });
});

/* ============================================================================
 * POST /highlights/:id/like — like a highlight
 * ============================================================================ */
router.post("/highlights/:id/like", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Enforce access before allowing engagement
  const access = await resolveViewAccess(sc, user.id, id, res, req.log);
  if (!access) return;

  if (!gateEngagement(user.id, access.h, "like", res)) return;

  // The upsert result was discarded. It IS issued (the await sends it), but a
  // failed write resolved rather than threw, and this handler then answered
  // 200 { likedByMe: true } with nothing stored — the client renders a filled
  // heart for a like the database never took, and it survives until the next
  // refresh contradicts it.
  const { error: likeErr } = await sc
    .from("highlight_likes")
    .upsert({ highlight_id: id, user_id: user.id }, { onConflict: "highlight_id,user_id", ignoreDuplicates: true });
  if (likeErr) {
    req.log.error({ err: likeErr, highlightId: id }, "highlights: like write failed");
    sendError(res, "db_error", "Could not record the like. Please try again.", { exposeDetail: true });
    return;
  }

  // `count ?? 0` on an errored count is a fabricated zero. The like DID land,
  // so the request succeeded; the count is reported as null rather than as a
  // number nobody measured.
  const { count, error: countErr } = await sc
    .from("highlight_likes")
    .select("*", { count: "exact", head: true })
    .eq("highlight_id", id);
  if (countErr) req.log.warn({ err: countErr, highlightId: id }, "highlights: like count unreadable after a successful like");

  res.status(200).json({ likedByMe: true, likeCount: countErr ? null : (count ?? 0) });
});

/* ============================================================================
 * DELETE /highlights/:id/like — unlike a highlight
 * ============================================================================ */
router.delete("/highlights/:id/like", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Enforce access before allowing engagement
  const access = await resolveViewAccess(sc, user.id, id, res, req.log);
  if (!access) return;

  const { error: unlikeErr } = await sc
    .from("highlight_likes").delete().eq("highlight_id", id).eq("user_id", user.id);
  if (unlikeErr) {
    req.log.error({ err: unlikeErr, highlightId: id }, "highlights: unlike write failed");
    sendError(res, "db_error", "Could not remove the like. Please try again.", { exposeDetail: true });
    return;
  }

  const { count, error: countErr } = await sc
    .from("highlight_likes")
    .select("*", { count: "exact", head: true })
    .eq("highlight_id", id);
  if (countErr) req.log.warn({ err: countErr, highlightId: id }, "highlights: like count unreadable after a successful unlike");

  res.status(200).json({ likedByMe: false, likeCount: countErr ? null : (count ?? 0) });
});

/* ============================================================================
 * GET /highlights/:id/viewers — owner-only list of viewers
 * ============================================================================ */
router.get("/highlights/:id/viewers", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const { data: h, error: hErr } = await client
    .from("highlights")
    .select("id, owner_id")
    .eq("id", id)
    .maybeSingle();

  if (hErr) {
    req.log.error({ err: hErr, highlightId: id }, "highlights: viewers pre-read failed");
    sendError(res, "db_error", hErr.message);
    return;
  }
  if (!h) { sendError(res, "not_found", "Highlight not found"); return; }
  if ((h as any).owner_id !== user.id) { sendError(res, "forbidden", "Only the owner can see viewers"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: viewRows, error } = await sc
    .from("highlight_views")
    .select("viewer_id, viewed_at")
    .eq("highlight_id", id)
    .order("viewed_at", { ascending: false });

  if (error) {
    req.log.error({ err: error }, "Failed to load highlight viewers");
    sendError(res, "db_error", error.message);
    return;
  }

  const viewerIds = (viewRows ?? []).map((r: any) => r.viewer_id as string);
  if (viewerIds.length === 0) {
    res.status(200).json({ viewers: [] });
    return;
  }

  const [profileRows, likeRows] = await Promise.all([
    sc.from("profiles").select("id, handle, name, avatar_url").in("id", viewerIds),
    sc.from("highlight_likes").select("user_id").eq("highlight_id", id).in("user_id", viewerIds),
  ]);

  const profileMap: Record<string, any> = {};
  for (const p of profileRows.data ?? []) profileMap[(p as any).id] = p;
  const likedSet = new Set<string>((likeRows.data ?? []).map((r: any) => r.user_id as string));
  const allowedNames = await nameVisibilitySet(sc, viewerIds);

  const viewers = (viewRows ?? []).map((r: any) => {
    const p = profileMap[r.viewer_id] ?? {};
    return {
      user_id: r.viewer_id,
      handle: (p as any).handle ?? null,
      name: presentedName(p as any, r.viewer_id === user.id || allowedNames.has(r.viewer_id as string)),
      avatar_url: (p as any).avatar_url ?? null,
      viewed_at: r.viewed_at,
      liked: likedSet.has(r.viewer_id as string),
    };
  });

  res.status(200).json({ viewers });
});

/* ============================================================================
 * POST /highlights/:id/reply — create a Telegraph DM thread for a highlight reply
 * ============================================================================ */
router.post("/highlights/:id/reply", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (!message) { sendError(res, "invalid_payload", "message is required"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Enforce access before allowing reply
  const access = await resolveViewAccess(sc, user.id, id, res, req.log);
  if (!access) return;

  const ownerId = access.h.owner_id;
  if (!gateEngagement(user.id, access.h, "reply", res)) return;

  // Enforce messaging permissions — honour the recipient's privacy settings and block rules.
  // As in POST /api/users/:userId/open-thread, the setting is about new chats: an old one can still be answered in.
  const msgVerdict = await canMessage(sc, user.id, ownerId);
  if (!msgVerdict.allowed && !(await repliesInExistingChat(sc, user.id, ownerId, req.log))) {
    if (msgVerdict.verdict === "requires_request") {
      sendError(res, "forbidden", "You must send a message request before replying to this highlight");
    } else {
      sendError(res, "forbidden", "You cannot send messages to this user");
    }
    return;
  }

  // Find or create a DM thread between replier and highlight owner.
  // Use the same bounded lookup as open-thread and accept. A chat for an
  // event can look like a direct thread until a third attendee joins it.
  const decidedAt = new Date().toISOString();
  const lookup = await findDirectThreadBetween(sc, user.id, ownerId, req.log);
  if ("undecided" in lookup) {
    sendError(res, "degraded_unavailable", "We could not verify this conversation. Please try again.");
    return;
  }
  let threadId = lookup.threadId;
  let createdHere = false;

  // Create a new DM thread if none exists (same schema as messaging route)
  if (!threadId) {
    const now = new Date().toISOString();
    const { data: newThread, error: threadErr } = await sc
      .from("message_threads")
      .insert({ created_at: now, updated_at: now })
      .select("id")
      .single();
    if (threadErr || !newThread) {
      req.log.error({ err: threadErr }, "Failed to create DM thread for highlight reply");
      sendError(res, "db_error", "Could not create message thread", { exposeDetail: true });
      return;
    }
    const ownId = (newThread as any).id as string;
    const pair = await ensureDirectPair(sc, req.log, ownId, user.id, ownerId, decidedAt);
    if (pair === "ready") {
      threadId = ownId;
      createdHere = true;
    } else if (pair === "taken") {
      // A reply never reopens a departed member. The ordinary write guard
      // checks both people in the conversation the concurrent writer formed.
      const winner = await findDirectThreadBetween(sc, user.id, ownerId, req.log);
      if (!("undecided" in winner)) threadId = winner.threadId;
    } else if (pair === "blocked" || pair === "departed") {
      sendError(res, "forbidden", "Cannot reply to this highlight");
      return;
    } else if (pair === "rejected") {
      sendError(res, "db_error", "Could not create message thread", { exposeDetail: true });
      return;
    }
    if (!threadId) {
      sendError(res, "degraded_unavailable", "We could not verify this conversation. Please try again.");
      return;
    }
  }

  const undoThread = async () => { if (createdHere) { const { error: rollbackErr } = await sc.from("message_threads").delete().eq("id", threadId!); if (rollbackErr) req.log.error({ err: rollbackErr, threadId }, "highlight reply: refused send — the empty thread it created could not be removed"); } }; const guard = await guardTelegraphThreadWrite(sc, threadId, user.id, { directRecipient: ownerId, groupSend: { text: message } }); if (!guard.ok) { await undoThread(); sendThreadWriteRefusal(res, guard); return; } const lookUpReply = () => findEarlierHighlightReply(sc, { threadId: threadId!, senderId: user.id, clientId: req.body?.clientId, text: message }); const earlier = await lookUpReply(); if (earlier.kind === "refused") { req.log.warn({ err: earlier.err, threadId, code: earlier.code }, "highlight reply: repetition not answered"); await undoThread(); sendError(res, earlier.code, earlier.message); return; } if (earlier.kind === "found") { res.status(200).json(repeatedReply(threadId, earlier.removed)); return; } // the six send gates: stop, membership, block, E2EE, Trust restriction, burst limit. Then a system context message linking to the highlight (cosmetic — a
  // failure is logged but does not block the actual reply below).
  const { error: ctxErr } = await sc.from("messages").insert({
    thread_id: threadId,
    sender_id: user.id,
    body: JSON.stringify({ type: "highlight_reply", highlightId: id }), // census-telegraph T409 (wave 5): the reference rides in the body, as every joined card's does; every reader serves the fixed sentence (services/telegraph/sharedCardTruth.ts highlightReplyCard)
    msg_type: "highlight_reply",
    subtype: null, ...(earlier.contextKey.idempotency_key !== undefined ? { idempotency_key: earlier.contextKey.idempotency_key } : {}), // T409 (wave 5): the Highlight's id no longer sits in the discriminator column (the §29 finding); rows written before are still read from it
  });
  if (ctxErr && !(earlier.contextKey.idempotency_key && isIdempotencyConflict(ctxErr))) { // a conflict: the first request wrote this line already
    req.log.warn({ err: ctxErr, threadId }, "highlight reply: context message insert failed");
  }

  // Send the actual reply message. Unchecked, this returned 200 {threadId} with
  // NOTHING sent — the sender believed the reply was delivered.
  const { error: msgErr } = await sc.from("messages").insert({
    thread_id: threadId,
    sender_id: user.id,
    body: message,
    msg_type: "text", ...(earlier.textKey.idempotency_key !== undefined ? { idempotency_key: earlier.textKey.idempotency_key } : {}),
  });
  if (msgErr) { if (earlier.textKey.idempotency_key && isIdempotencyConflict(msgErr)) { const won = await lookUpReply(); if (won.kind === "found") { res.status(200).json(repeatedReply(threadId, won.removed)); return; } } // two at once: the index lets one win, and the other is answered with it
    req.log.error({ err: msgErr, threadId }, "highlight reply: message insert failed");
    sendError(res, "db_error", "Could not send the reply", { exposeDetail: true });
    return;
  }

  // Record the reply in highlight_replies (best-effort, but observable)
  const { error: recErr } = await sc
    .from("highlight_replies")
    .insert({ highlight_id: id, replier_id: user.id, thread_id: threadId });
  if (recErr) {
    req.log.warn({ err: recErr, highlightId: id }, "highlight_replies insert failed — reply not recorded on the highlight");
  }

  res.status(200).json({ threadId });
});

/* ============================================================================
 * POST /highlights/:id/report, for the apps that ask only "Inappropriate or spam?"
 * ============================================================================ */
router.post("/highlights/:id/report", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }

  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "inappropriate";

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Enforce access — can only report highlights you can actually see
  const access = await resolveViewAccess(sc, user.id, id, res, req.log);
  if (!access) return;

  if (!gateEngagement(user.id, access.h, "report", res)) return;

  // The same report as POST /moderation/report: in the queue the moderators read
  // and under the same daily limit. A 204 says that it is there. Whatever was not
  // filed is answered as an error, never with thanks.
  const limit = moderationReportRateLimit(user.id);
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(Math.ceil(limit.retryAfterMs / 1000)));
    sendError(res, "rate_limited", "Too many reports. Please try again later."); return;
  }
  const filed = await fileModerationReport(sc, req.log, user.id, { subjectType: "highlight", subjectId: id, ...oldReasonAsReport(reason) });
  if (!filed.ok) { sendError(res, filed.code, filed.code === "db_error" ? "Could not submit the report. Please try again." : filed.message, { exposeDetail: true }); return; }
  res.status(204).send();
});

/** What follows a report of a highlight, by either route: best effort, after the report was filed. */
export async function followHighlightReport(sc: SupabaseClient, reporterId: string, authorId: string): Promise<void> {
  // Compass: record negative signal + immediately end fair exposure for the reported author.
  // Import lazily to keep highlights.ts independent of the compass subsystem.
  import("../compass/CompassActiveUserRewardEngine.js").then(({ recordActivityEvent }) => {
    recordActivityEvent(sc, authorId, "report_received");
  }, () => {});
  import("../compass/CompassFairExposureEngine.js").then(({ endFairExposure }) => {
    endFairExposure(sc, authorId, "report");
  }, () => {});

  // Invalidate compass cache for the reporter (their feed should not continue to
  // surface content they reported) and the reported author (exposure adjusted).
  // allSettled: a cache that could not be cleared runs out by itself, and the
  // report stands either way.
  await Promise.allSettled([
    invalidateCompassCache(sc, reporterId, "highlight_report_submitted"),
    invalidateCompassCache(sc, authorId,  "highlight_report_received"),
  ]);
}

/* ============================================================================
 * GET /highlights/following-feed
 * Returns users the current user follows who have active highlights,
 * grouped per user with their full highlight objects.
 * ============================================================================ */
/**
 * The following-feed's page cursor (census H100). When pins lead the bounded
 * query, a row's place in it is (pinned_at, created_at, id), so a cursor
 * taken from a PINNED row carries all three: `pinned:<pinned_at>|<created_at>|<id>`.
 * A cursor from an unpinned row is its bare created_at, exactly as before —
 * the form every existing client already holds.
 */
function followingFeedCursor(row: { pinned_at?: unknown; created_at?: unknown; id?: unknown } | undefined, pinsLead: boolean): string | null {
  if (!row) return null;
  if (pinsLead && typeof row.pinned_at === "string" && typeof row.created_at === "string" && typeof row.id === "string") {
    return `pinned:${row.pinned_at}|${row.created_at}|${row.id}`;
  }
  return typeof row.created_at === "string" ? row.created_at : null;
}

const FEED_CURSOR_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)?$/;
const FEED_CURSOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Read a cursor back. The pinned form's values are interpolated into an
 * `or=` filter, so each must be exactly a timestamp or a UUID — anything else
 * is `invalid`, never passed through. The bare form is handed to `.gt()` as a
 * value, as it always was. A pinned cursor where pins do not lead (the column
 * is not projected) is `invalid` too: there is no order it could continue.
 */
function readFollowingFeedCursor(
  raw: string,
  pinsLead: boolean,
): { kind: "pinned"; pinnedAt: string; createdAt: string; id: string } | { kind: "created"; createdAt: string } | { kind: "invalid" } {
  if (!raw.startsWith("pinned:")) return { kind: "created", createdAt: raw };
  if (!pinsLead) return { kind: "invalid" };
  const parts = raw.slice("pinned:".length).split("|");
  if (parts.length !== 3) return { kind: "invalid" };
  const [pinnedAt, createdAt, id] = parts as [string, string, string];
  if (!FEED_CURSOR_TIMESTAMP.test(pinnedAt) || !FEED_CURSOR_TIMESTAMP.test(createdAt) || !FEED_CURSOR_ID.test(id)) {
    return { kind: "invalid" };
  }
  return { kind: "pinned", pinnedAt, createdAt, id };
}

router.get("/highlights/following-feed", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // 1. Get followed user IDs.
  //
  // "NOBODY YOU FOLLOW HAS AN ACTIVE HIGHLIGHT" IS A CLAIM ABOUT OTHER PEOPLE,
  // AND IT MUST BE TRUE. supabase-js RESOLVES on a database error, so
  // `(followRows ?? [])` on an unreadable user_follows is an EMPTY LIST and the
  // very next line answers `{ users: [] }` — the whole feed reported as empty
  // from a lookup that never happened. It is the shape a sibling lane found in
  // the Wall ("you're all caught up" with an unreadable follow graph) and in the
  // passport ("zero stamps" for an unreadable table). §28.11.
  //
  // FAIL-CLOSED, shape 3 (lib/exclusionSet.ts): the follow graph scopes the
  // ENTIRE response, so there is no narrower part left to serve honestly.
  // `degraded_unavailable` (503, retryable) is the code for "the read could not
  // be performed", and it is what the block read further down this same handler
  // already does — that one refuses, this one did not.
  //
  // A genuinely empty follow list is still `{ users: [] }`, unchanged. The two
  // cases are indistinguishable in the data and were indistinguishable in the
  // response; only one of them is now.
  const { data: followRows, error: followErr } = await sc
    .from("user_follows")
    .select("following_id")
    .eq("follower_id", user.id);

  if (followErr) {
    req.log.error({ err: followErr, viewerId: user.id },
      "highlights: following-feed follow graph unreadable — refusing rather than reporting an empty feed");
    sendError(res, "degraded_unavailable", "We could not load your highlights feed. Please try again.");
    return;
  }

  const followingIds = (followRows ?? []).map((r: any) => r.following_id as string);
  if (followingIds.length === 0) {
    res.status(200).json({ users: [] });
    return;
  }

  // 2. Resolve blocked users (both directions) and filter them out. FAIL CLOSED
  //    — see /highlights/active above for why `data ?? []` on an error is a leak.
  // census-telegraph T220: the shared reader, SCOPED to the people this feed
  // can show — the set is used only to filter `followingIds`, so the scoped
  // read answers exactly what the two whole-list reads did, chunked, and can
  // never be cut at db-max-rows. Every failure is `ok: false`.
  const blocks = await readBlockExclusions(sc, user.id, { among: followingIds });
  if (!blocks.ok) {
    req.log.error(
      { err: blocks.reason },
      "highlights: following-feed block lookup failed — failing closed",
    );
    sendError(res, "db_error", "Could not resolve block state");
    return;
  }
  // every counter-party of a block row between the viewer and someone they
  // follow, either way — the only ids the filter below ever asks about
  const blockedIds = blocks.ids;
  const eligibleIds = followingIds.filter((id: string) => !blockedIds.has(id));
  if (eligibleIds.length === 0) {
    res.status(200).json({ users: [] });
    return;
  }

  // 3. Fetch active (non-expired, non-deleted, non-private) highlights from
  //    followed users.
  //
  //    §12: "Highlights should remain finite and contextual. Do not turn the
  //    surface into an endless feed." This query has no `.limit()` and no
  //    cursor: it returns every active highlight of every followed user in one
  //    response, bounded only by the 24-hour expiry. Every sibling read is
  //    bounded — /highlights/active caps at 100, the memories discovery feed
  //    caps at 100 — so the omission is an oversight, not a design.
  //
  //    Capping a feed that is uncapped today can only REMOVE highlights from
  //    somebody's screen, and how many is finite-enough is a product decision
  //    §12 does not make. So the cap ships behind
  //    `highlights_feed_bounded_enabled` (migration 2339), seeded FALSE: off,
  //    this is the unbounded query it has always been; on, it is capped and
  //    paginated. isFlagEnabled is false-on-error, so an unreadable flag leaves
  //    the feed unbounded rather than silently truncating it.
  const bounded = await isFlagEnabled(sc, "highlights_feed_bounded_enabled");
  const feedLimit = bounded
    ? Math.min(Math.max(Number(req.query.limit ?? FOLLOWING_FEED_DEFAULT_LIMIT) || FOLLOWING_FEED_DEFAULT_LIMIT, 1), FOLLOWING_FEED_MAX_LIMIT)
    : null;
  const feedCursor = bounded && typeof req.query.cursor === "string" ? req.query.cursor : null;

  const feedProjection = await highlightColumns(sc);
  const feedQuery = (owners: string[]): any => sc // eligibleIds, or a part of them: they all stand in the address
    .from("highlights")
    .select(feedProjection.columns)
    .in("owner_id", owners)
    .is("deleted_at", null)
    .is("archived_at", null) // §21 Archive — see GET /users/:id/highlights
    .or(NOT_EXPIRED())
    .neq("visibility", "private");
  // §12 pins lead the BOUNDED feed in the query's own order (census H100).
  // Bounded, a page is a window of the oldest-first rows, and the person's
  // ring is regrouped pinned-first only inside it — so a pinned Highlight on
  // page two never led its ring on page one. With `pinned_at` projected
  // (2723), the bounded query orders pins first (earliest pin first, the
  // order `pinnedFirst` uses), then created_at, then id, and the cursor
  // carries that whole key (`followingFeedCursor` below). Unbounded, the query
  // returns everything and the regroup alone is exact, so it is unchanged.
  const pinsLead = feedLimit != null && feedProjection.classProjected;
  const feedOrder: OrderBy[] = pinsLead ? [{ column: "pinned_at", ascending: true, nullsFirst: false }] : [];
  feedOrder.push({ column: "created_at", ascending: true });
  if (pinsLead) feedOrder.push({ column: "id", ascending: true });

  // Over-fetch: the raw WINDOW this request examines. The visibility filter in
  // step 5 runs after this query and would otherwise shrink the page — the same
  // defect the memories discovery feed had. `slice(0, feedLimit)` below trims the
  // FILTERED set, and the window decides whether a short page ends the feed.
  const feedWindow = feedLimit != null ? feedLimit * 5 : null;
  let afterCursor = (query: any) => query;
  if (feedCursor) {
    const after = readFollowingFeedCursor(feedCursor, pinsLead);
    if (after.kind === "invalid") {
      sendError(res, "invalid_payload", "Invalid cursor");
      return;
    }
    if (after.kind === "pinned") {
      // Every row after (pinned_at P, created_at C, id I) in the query's order:
      // the unpinned rows, later pins, and the ties on P and C after I. The
      // three values were validated as timestamps and a UUID, so nothing in
      // them can reach the filter grammar.
      const { pinnedAt: P, createdAt: C, id: I } = after;
      afterCursor = (query) => query.or(
        `pinned_at.is.null,pinned_at.gt.${P},and(pinned_at.eq.${P},created_at.gt.${C}),and(pinned_at.eq.${P},created_at.eq.${C},id.gt.${I})`,
      );
    } else {
      const { createdAt: C } = after;
      afterCursor = (query) => (pinsLead ? query.is("pinned_at", null) : query).gt("created_at", C);
    }
  }

  const { data: rows, error } = await readFirstByIds(eligibleIds, (part) => afterCursor(feedQuery(part)), { order: feedOrder, limit: feedWindow ?? undefined });

  if (error) {
    req.log.error({ err: error }, "Failed to load following highlights feed");
    sendError(res, "db_error", error.message);
    return;
  }

  const allHighlights = (rows ?? []) as any[];
  if (allHighlights.length === 0) {
    res.status(200).json({ users: [] });
    return;
  }

  // 4. Resolve restricted visibility (circle_only / trip_only) in batch
  const circleOwnerIds = [...new Set(
    allHighlights.filter((h) => h.visibility === "circle_only").map((h) => h.owner_id as string),
  )];
  const tripOnlyOwnerIds = [...new Set(
    allHighlights.filter((h) => h.visibility === "trip_only").map((h) => h.owner_id as string),
  )];

  const circleApprovedSet = new Set<string>();
  let sharesTripSet = new Set<string>();

  const [circleRows, shares] = await Promise.all([
    circleOwnerIds.length > 0
      ? readByIds(circleOwnerIds, (part) => sc.from("circle_memberships").select("user_id").eq("other_id", user.id).in("user_id", part))
      : Promise.resolve(null),
    tripOnlyOwnerIds.length > 0
      ? sharesAcceptedTrip(sc, user.id, tripOnlyOwnerIds)
      : Promise.resolve(null),
  ]);
  if ((circleRows as any)?.error) {
    // `?? []` left circleApprovedSet empty, which withholds — the right answer,
    // silently. Withhold and say so.
    req.log.error({ err: (circleRows as any).error }, "highlights: following-feed circle membership lookup failed — withholding circle_only highlights");
  }
  for (const r of (circleRows as any)?.data ?? []) circleApprovedSet.add((r as any).user_id as string);
  if (shares) {
    if (shares.ok) {
      sharesTripSet = shares.shared;
    } else {
      req.log.error({ err: shares.error }, "highlights: following-feed trip membership lookup failed — withholding trip_only highlights");
    }
  }

  // 5. Permission filter, then (when bounded) the finite page.
  // THE shared rule. This inline copy had ONE substantive divergence from
  // canViewHighlight: no owner short-circuit. An owner who follows their own
  // account therefore did not see their own circle_only / trip_only Highlight
  // in their own feed, while GET /users/:id/highlights and the single-highlight
  // gate both showed it. Reconciled onto canViewHighlight — the majority
  // behaviour, and one that can leak nothing, since the subject is the viewer's
  // own row. Private highlights stay out via the `.neq` on the query above.
  const permitted = await withoutRefusedOwners(sc, user.id, allHighlights.filter((h) =>
    canViewHighlight(user.id, h as HighlightRecord, {
      viewerFollowsOwner: circleApprovedSet.has(h.owner_id as string),
      sharesTrip: sharesTripSet.has(h.owner_id as string),
    }),
  ), req.log, "GET /highlights/following-feed");
  // 5b. §11 resurfacing controls, BEFORE the page is cut.
  //
  // Order matters: suppressing after slicing would leave the page short by
  // however many rows the controls removed, and `nextCursor` would then be
  // computed from a page whose length no longer means "full". Suppress, then
  // cut, then derive the cursor — the same reason the visibility filter runs
  // before the slice above.
  const [suppressed, viewerSuppressed] = await Promise.all([
    readResurfacingSuppressionsForOwners(sc, permitted.map((h: any) => h.owner_id as string)),
    readResurfacingSuppressionsForOwners(sc, [user.id]),
  ]);
  const surviving = applyResurfacingControls(
    permitted as any[], suppressed, viewerSuppressed, req.log, "GET /highlights/following-feed",
  );

  // 5c. §10 consent, ALSO before the page is cut, for the same reason. The
  // policy read is over the pre-slice set and is reused for the location clamp.
  const policies = await readProjectionPolicies(sc, surviving.map((h: any) => h.id as string));
  // ONE inputs object for the filter and the serving-step audit below, so the
  // audit cannot be handed a narrower set of controls than the filter used
  // (lane R wave-1 verification, F9: a viewer-scoped control dropped from the
  // audit alone went unnoticed).
  const projectionInputs = { controls: suppressed, viewerControls: viewerSuppressed, policies };
  const consented = filterProjectable(
    surviving as any[], user.id, "proactive_resurfacing", projectionInputs, req.log, "GET /highlights/following-feed",
  );

  const visible = feedLimit != null ? consented.slice(0, feedLimit) : consented;
  // Where the NEXT page starts. A full cut page continues after its own last
  // row (rows the cut left behind are re-read next time). A page that came out
  // SHORT is the end of the feed only if the raw window was short too: when the
  // window was full, filtering — not the data — made the page short, and rows
  // after the window are still unread. The feed then continues after the last
  // row this request EXAMINED; every row before it was either served or is one
  // this viewer may not see, so nothing is skipped. It used to end with `null`
  // here (and with no cursor at all when filtering emptied the window), which
  // told a cursor-following client the feed was complete while visible
  // highlights lay beyond the window.
  const windowFull = feedWindow != null && allHighlights.length >= feedWindow;
  const nextCursor = feedLimit == null
    ? null
    : visible.length === feedLimit
      ? followingFeedCursor(visible[visible.length - 1], pinsLead)
      : windowFull
        ? followingFeedCursor(allHighlights[allHighlights.length - 1], pinsLead)
        : null;

  if (visible.length === 0) {
    // Nothing on this page for this viewer — but a full window still has a
    // next page, and an empty page must say where it is.
    res.status(200).json(nextCursor ? { users: [], nextCursor } : { users: [] });
    return;
  }

  // 6. Batch metrics + author profiles
  const highlightIds = visible.map((h: any) => h.id as string);
  const ownerIds = [...new Set(visible.map((h: any) => h.owner_id as string))];

  // §10 — clamp each location to the owner's selected precision.
  const disclosed = applyLocationPrecision(visible as any[], policies, req.log, "GET /highlights/following-feed");
  // §24 `resurfacing_suppression_violations` — see GET /highlights/active.
  const served = auditServedResurfacing(disclosed, user.id, projectionInputs, req.log, "GET /highlights/following-feed");

  const [viewRows2, likeRows2, viewedRows2, likedRows2, profileRows] = await Promise.all([
    readByIds(highlightIds, (part) => sc.from("highlight_views").select("highlight_id").in("highlight_id", part)),
    readByIds(highlightIds, (part) => sc.from("highlight_likes").select("highlight_id").in("highlight_id", part)),
    readByIds(highlightIds, (part) => sc.from("highlight_views").select("highlight_id").eq("viewer_id", user.id).in("highlight_id", part)),
    readByIds(highlightIds, (part) => sc.from("highlight_likes").select("highlight_id").eq("user_id", user.id).in("highlight_id", part)),
    readByIds(ownerIds, (part) => sc.from("profiles").select("id, handle, name, avatar_url").in("id", part)),
  ]); if (profileRows.error) { req.log.error({ err: profileRows.error }, "highlights: following-feed authors unreadable — refusing rather than leaving everybody out"); sendError(res, "degraded_unavailable", "We could not load your highlights feed. Please try again."); return; } const failed = new FailedSources(req.log, "highlights/following-feed"); for (const [table, read] of [["highlight_views", viewRows2], ["highlight_likes", likeRows2], ["highlight_views", viewedRows2], ["highlight_likes", likedRows2]] as const) if (read.error) failed.note(table, read.error); // a number that is not known is null, and the answer names what is missing

  const viewCountMap: Record<string, number> = {};
  const likeCountMap: Record<string, number> = {};
  for (const r of viewRows2.data ?? []) viewCountMap[(r as any).highlight_id] = (viewCountMap[(r as any).highlight_id] ?? 0) + 1;
  for (const r of likeRows2.data ?? []) likeCountMap[(r as any).highlight_id] = (likeCountMap[(r as any).highlight_id] ?? 0) + 1;
  const viewedSet = new Set<string>((viewedRows2.data ?? []).map((r: any) => r.highlight_id as string));
  const likedSet = new Set<string>((likedRows2.data ?? []).map((r: any) => r.highlight_id as string));

  const allowedNames = await nameVisibilitySet(sc, ownerIds);
  const profileMap: Record<string, any> = {};
  for (const p of profileRows.data ?? []) {
    profileMap[(p as any).id] = {
      userId: (p as any).id,
      handle: (p as any).handle ?? null,
      name: presentedName(p as any, (p as any).id === user.id || allowedNames.has((p as any).id)),
      avatarUrl: (p as any).avatar_url ?? null,
    };
  }

  // 7. Group by owner, preserving the order highlights came back
  const grouped = new Map<string, { profile: any; highlights: any[] }>();
  for (const h of served) {
    const ownerId = h.owner_id as string;
    if (!grouped.has(ownerId)) {
      grouped.set(ownerId, { profile: profileMap[ownerId] ?? null, highlights: [] });
    }
    const author = profileMap[ownerId]
      ? { id: profileMap[ownerId].userId, handle: profileMap[ownerId].handle, name: profileMap[ownerId].name, avatarUrl: profileMap[ownerId].avatarUrl }
      : null;
    grouped.get(ownerId)!.highlights.push({
      ...h,
      author,
      viewCount: viewRows2.error ? null : viewCountMap[h.id] ?? 0,
      likeCount: likeRows2.error ? null : likeCountMap[h.id] ?? 0,
      viewedByMe: viewedRows2.error ? null : viewedSet.has(h.id),
      likedByMe: likedRows2.error ? null : likedSet.has(h.id), ...describeLifetimeFields(h, feedProjection.classProjected),
    });
  }

  const users = [...grouped.values()]
    .filter((g) => g.profile !== null)
    .map((g) => ({
      userId: g.profile.userId,
      handle: g.profile.handle,
      name: g.profile.name,
      avatarUrl: g.profile.avatarUrl,
      highlights: pinnedFirst(g.highlights), // §12 "pinned/manual order always outranks automatic ordering", within each person's group; nextCursor was derived above from the unreordered page, so the cursor cannot skip rows (census H100)
    }));

  // nextCursor is present only while the cap is engaged; unbounded responses
  // keep the exact shape they had before 2339.
  res.status(200).json({ users, ...(feedLimit != null ? { nextCursor } : {}), ...failed.body() });
});

// ── GET /highlights/:id/actions — §12 DO THIS / SAVE / ADD TO TRIP / VIEW PLACE / ASK / MEET (census H102)
//
// Appended at the tail, imports included (ESM hoists them), so no cited line in
// this file moves. The view gate is the same `resolveViewAccess` every
// engagement route uses — blocks, visibility, circle/trip membership and the
// owner's §10/§11 public_projection controls — so a Highlight this viewer may
// not see is the same 404 here. The venue actions are the Memory's, on the
// Memory this Highlight projects, under the MEMORY's read gate for this viewer:
// see services/highlights/highlightActions.ts. Read-only.
router.get("/highlights/:id/actions", asyncHandler(async (req: Request, res: Response) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const id = String(req.params.id ?? "");
  if (!UUID.test(id)) { sendError(res, "invalid_payload", "Invalid highlight id"); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  const access = await resolveViewAccess(sc, user.id, id, res, req.log);
  if (!access) return;
  res.json({ menu: await buildHighlightActionMenu(sc, access.h, user.id) });
}));
import { asyncHandler } from "../lib/asyncHandler.js";
import type { Request } from "express";
import { buildHighlightActionMenu } from "../services/highlights/highlightActions.js";
import { refusedOwners, withoutRefusedOwners, type OwnerRefusal } from "../lib/contentOwnerAccounts.js";

// Keep after all /highlights/<static> routes: a saved ID grants no read access.
router.get("/highlights/:id", asyncHandler(async (req: Request, res: Response) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  res.setHeader("Cache-Control", "private, no-store");
  const id = String(req.params.id);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    sendError(res, "invalid_payload", "Invalid highlight ID"); return;
  }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "degraded_unavailable", "Could not check this highlight. Try again."); return; }
  const unavailable = () => sendError(res, "degraded_unavailable", "Could not load this highlight. Try again.");
  const projection = await highlightColumns(sc);
  const read = await sc.from("highlights").select(projection.columns).eq("id", id).maybeSingle();
  if (read.error) { unavailable(); return; }
  if (!read.data) { sendError(res, "not_found", "Highlight unavailable"); return; }
  const row = read.data as any;
  // The file behind this highlight asks the same question (lib/mediaAccess.ts, 3e): the
  // record's own gate, then the account of its owner. A question that could not be
  // answered is not "there is no such highlight", so the two answers stay apart.
  const access = await decideHighlightOpens(sc, auth.user.id, row, req.log, true);
  if (!access.ok) {
    if (["unreadable", "blocks_unreadable", "membership_unreadable", "projection_unreadable", "owner_unreadable"].includes(access.reason)) unavailable();
    else sendError(res, "not_found", "Highlight unavailable");
    return;
  }
  const [profile, views, likes, viewed, liked, policies] = await Promise.all([
    sc.from("profiles").select("id,handle,name,avatar_url").eq("id", row.owner_id).maybeSingle(),
    sc.from("highlight_views").select("highlight_id", { count: "exact", head: true }).eq("highlight_id", id),
    sc.from("highlight_likes").select("highlight_id", { count: "exact", head: true }).eq("highlight_id", id),
    sc.from("highlight_views").select("highlight_id").eq("highlight_id", id).eq("viewer_id", auth.user.id).limit(1),
    sc.from("highlight_likes").select("highlight_id").eq("highlight_id", id).eq("user_id", auth.user.id).limit(1),
    access.policies ?? readProjectionPolicies(sc, [id]),
  ]);
  if (profile.error || views.error || likes.error || viewed.error || liked.error || views.count == null || likes.count == null || !Array.isArray(viewed.data) || !Array.isArray(liked.data) || policies.state === "unreadable") {
    unavailable(); return;
  }
  const allowedNames = await nameVisibilitySet(sc, [row.owner_id]);
  const p = profile.data;
  const author = p ? { id: p.id, handle: p.handle, name: presentedName(p, p.id === auth.user.id || allowedNames.has(p.id)), avatarUrl: p.avatar_url ?? null } : null;
  const [disclosed] = applyLocationPrecision([row], policies, req.log, "GET /highlights/:id");
  res.json({ ...disclosed, author, viewCount: views.count, likeCount: likes.count,
    viewedByMe: viewed.data.length > 0,
    likedByMe: liked.data.length > 0,
    ...describeLifetimeFields(row, projection.classProjected) });
}));

export default router;

/** The answer to a reply that was sent before under the same id. `deleted` is new: an older app does not know it. */
function repeatedReply(threadId: string, removed: boolean): { threadId: string; idempotentReplay: true; deleted?: true } {
  return { threadId, idempotentReplay: true, ...(removed ? { deleted: true as const } : {}) };
}

/** True when only the owner's message setting refuses and the two already have a chat: the rule of open-thread. */
async function repliesInExistingChat(sc: SupabaseClient, viewerId: string, ownerId: string, log: Parameters<typeof chatDespiteMessageSetting>[1]): Promise<boolean> {
  try {
    const perms = await resolveInteractionPermissions(sc, viewerId, ownerId);
    return (await chatDespiteMessageSetting(sc, log, perms, viewerId, ownerId)) !== null;
  } catch (err) {
    log.error({ err }, "highlight reply: the permissions could not be read; the refusal stands");
    return false;
  }
}

/**
 * May this person open the highlight itself: its page, and the photo or video
 * behind it (lib/mediaAccess.ts, 3e)?
 *
 * One rule for both, the record's own gate. It also asks for the account of the
 * owner: what somebody published who is now banned, suspended, deactivated or on
 * the way out is not opened, and neither is it when that cannot be read.
 */
export async function decideHighlightOpens(
  sc: SupabaseClient, viewerId: string, record: HighlightRecord,
  log?: { error: (obj: unknown, msg: string) => void }, strictReads = false,
): Promise<HighlightViewVerdict> {
  return decideHighlightRecordAccess(sc, viewerId, record, log, strictReads);
}

/** The older request carries one word. "inappropriate" and "spam" are what the app offered; whatever else was sent stays readable. */
function oldReasonAsReport(reason: string): { category: "inappropriate_content" | "spam" | "other"; details: string | null } {
  if (reason === "" || reason === "inappropriate") return { category: "inappropriate_content", details: null };
  if (reason === "spam") return { category: "spam", details: null };
  return { category: "other", details: reason.slice(0, 500) };
}

import { fileModerationReport } from "./moderation.js"; import { moderationReportRateLimit } from "../lib/rateLimit.js";

import { FailedSources } from "../lib/feedReads.js";
import { readByIds, readByPairs, readFirstByIds, type OrderBy } from "../lib/idParts.js";

type Deleted = { id: string; owner_id: string; deleted_at: string };
/** It was not deleted by this request but a moment before. */
async function deletedMeanwhile(client: any, id: string, ownerId: string): Promise<Deleted | null> {
  const { data } = await client.from("highlights").select("id, owner_id, deleted_at").eq("id", id).eq("owner_id", ownerId).maybeSingle();
  return data?.deleted_at ? data : null;
}

/**
 * Its owner deleted it before and is told so. One that was taken down is only not found: an appeal can give it back, so nobody
 * may call it deleted. As in takenDownContent.ts, the record of a removal has the time of the deletion it made.
 */
async function answerDeleted(req: any, res: any, highlight: Deleted): Promise<void> {
  const sc = getServiceClient();
  const { data, error } = sc
    ? await sc.from("moderation_actions").select("metadata, created_at").eq("target_user_id", highlight.owner_id).eq("action_type", "content_removed").order("created_at", { ascending: false }).limit(1000)
    : { data: null, error: "no service client" };
  if (error || !Array.isArray(data)) {
    req.log.error({ err: error, highlightId: highlight.id }, "highlights: who deleted this highlight is unreadable — its owner is not told that it is deleted");
    sendError(res, "degraded_unavailable", "The highlight could not be deleted. Please try again.");
  } else if (data.some((a: any) => a.metadata?.target_type === "highlight" && a.metadata.target_id === highlight.id && Date.parse(a.created_at) === Date.parse(highlight.deleted_at))) sendError(res, "not_found", "Highlight not found");
  else res.status(204).send();
}

/** The story that a deleted highlight was made of can be saved again: it leads nowhere now, and stays in the archive. */
async function freeItsStory(client: any, log: { warn: (...a: any[]) => void }, id: string, ownerId: string): Promise<void> {
  const { error } = await client.from("stories").update({ saved_to_highlight_id: null }).eq("owner_id", ownerId).eq("saved_to_highlight_id", id);
  if (error) log.warn({ err: error, highlightId: id }, "highlights: the story still leads to the deleted highlight — saving it again looks past that");
}
