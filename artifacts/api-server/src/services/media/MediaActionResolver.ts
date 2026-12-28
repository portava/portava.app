/**
 * MediaActionResolver (§15/§41/§43) — the media action rail.
 *
 * Given a media item (a `posts` row) and a viewer, resolve the eligible,
 * context-appropriate set of real-world actions (§15) into RESOLVABLE actions:
 * each action maps to an EXISTING canonical endpoint (never a re-implementation
 * of it), and is offered ONLY when the viewer passes the SAME authorization /
 * eligibility gate as that target endpoint (§47). The rail is therefore never a
 * way to bypass a target action's permission — dropping any per-action gate can
 * only ever REMOVE an action, never grant access the endpoint itself would deny.
 *
 * INVARIANTS (enforced, not hoped for):
 *   • The media item is run through the SHARED media-eligibility gate first; a
 *     viewer who cannot see the item gets NO action set (the route answers
 *     not_found), so the rail cannot surface actions on hidden content.
 *   • Each action's `target` is an existing endpoint. "Add to Trip" / "Do This
 *     Experience" resolve to the trip-plan-item endpoint and are offered only
 *     when the viewer actually has a plan-editable trip (canEditPlan — the exact
 *     gate that endpoint enforces). "Meet Here" respects the new-event kill
 *     switch. "Ask Compass" / "Create Plan" are offered only when Compass is on.
 *   • NO dead actions: a place-bound action is present only when the media
 *     resolves to that entity; a trip-bound action only when the trip resolves
 *     and the viewer may see it.
 *   • COARSE only — an action carries opaque entity ids + coarse labels, never a
 *     coordinate. Current/live framing is never fabricated here (that lives in
 *     the live-claim read consumed by Compass / the place projection).
 *   • The place ref and its label run through the SAME location/gem choke point
 *     as every other media surface (lib/mediaLocationVisibility, via
 *     MediaProjectionService.disclosureForRow), so the owner's
 *     `location_privacy_mode` and a hosting gem's ceiling bind here too.
 *   • A gem ref is emitted ONLY for a gem the viewer is entitled to be told
 *     about (HiddenGemPrivacyGuard.mayDiscloseGemIdentity). Naming a gem here
 *     binds it to an ordinary post's canonical place, so a protected /
 *     reveal-gated gem gets no ref at all — not its id, not its name.
 */

import { retainedAccessOf } from "../../lib/tripRetainedRecordGuard.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { canEditPlan } from "../../lib/http.js";
import { isKillSwitchEngaged, isFlagEnabled } from "../../lib/featureFlags.js";
import { isCompassEnabled } from "../../compass/flags.js";
import {
  disclosureForRow,
  loadEligibleCandidatesOrRefuse,
  loadProjectionGemContext, MediaCandidatesUnavailableError,
  type ViewerResolved,
} from "./MediaProjectionService.js"; import { readPostAccess, type AskedPost, type PostRead } from "../../lib/postReadAccess.js";
import { readVisibleMediaTrip, resolveExperience } from "./MediaExperienceResolver.js";
import { gemIdentityFilter, mayDiscloseGemIdentity } from "../hiddenGems/HiddenGemPrivacyGuard.js"; import { isBlockedBetween } from "../../lib/blockGuard.js";
import { areSharedMomentsEnabled, openMomentRole, type MomentRole } from "../../lib/places/sharedMoments.js";
import type { MediaCandidateRow } from "../../lib/media/mediaProjection.js";
import { probeTrailReviewState } from "../../lib/media/trailReviewSchemaCapability.js"; // D-66 + 3977 through lib/capability: no door names trails.review_state before this answers "ready"
import { postsNotOut } from "../../lib/postcardRelease.js"; import { trailIsPublic } from "../trails/TrailService.js"; // lead ruling D-66: same line, so no cited line below moves

// ── Entity refs the media resolves to ─────────────────────────────────────────

/**
 * §28's object semantics reach the rail through these kinds. `shared_moment` is
 * the §28 "permitted shared real-world experience": the edge is
 * `shared_moment_contributions.post_id` (migration 2064), and it is emitted ONLY
 * to an accepted member of that Moment — a non-member is not told it exists.
 */
/** The LOCATION-graph kinds. Unchanged — see MediaGraphKind below for why. */
export type MediaEntityKind = "media" | "place" | "trip" | "gem";

/**
 * The full §7 media context graph, which §28's object semantics widen beyond the
 * location graph: `shared_moment` is the §28 "permitted shared real-world
 * experience", and the edge is `shared_moment_contributions.post_id` (migration
 * 2064). It is emitted ONLY to an accepted member of that Moment — a non-member
 * is not told it exists.
 *
 * WHY THIS IS A SECOND UNION RATHER THAN A WIDER `MediaEntityKind`.
 * `compass/CompassMediaContext.ts:305` builds `Record<MediaEntityRef["kind"],
 * string>` for its prompt formatter, so widening `MediaEntityKind` is a
 * compile-breaking change to a file this lane does not own. Splitting keeps the
 * Compass adapter's exhaustive map intact and correct (it formats the LOCATION
 * refs) while the rail carries the whole graph.
 *
 * CROSS-LANE REQUEST, stated so it is not lost: add
 * `shared_moment: "shared moment"` to `REF_KIND_LABEL` in
 * `compass/CompassMediaContext.ts`, then `MediaGraphKind` can collapse back into
 * `MediaEntityKind` and `ResolvedMediaEntities.graphRefs` into `.refs`.
 */
export type MediaGraphKind = MediaEntityKind | "shared_moment";

export interface MediaEntityRef {
  kind: MediaEntityKind;
  id: string;
  /** Coarse label only (place name / city) — NEVER a coordinate. */
  label: string | null;
}

/** A ref over the full graph. Same shape, wider kind. */
export interface MediaGraphRef {
  kind: MediaGraphKind;
  id: string;
  label: string | null;
}

export interface ResolvedMediaEntities {
  mediaId: string;
  /** Canonical place id (places.id) the media is bound to, or null. */
  placeId: string | null;
  /** Hidden-gem id when the media's canonical place is a hidden gem, else null. */
  gemId: string | null;
  /** Trip id the media is attached to AND the viewer may see, else null. */
  tripId: string | null;
  /**
   * Shared Moment (§28) this media was contributed to AND the viewer is an
   * accepted member of, else null. Null also covers: the capability being off,
   * an archived Moment, and a contribution that is not approved.
   */
  sharedMomentId: string | null;
  /** The viewer's role in that Moment — the invite gate's input. Null with the id. */
  sharedMomentRole: MomentRole | null;
  city: string | null;
  /** LOCATION refs only — the shape Compass's prompt formatter enumerates. */
  refs: MediaEntityRef[];
  /** The full §7 graph: `refs` plus the §28 Shared Moment edge when there is one. */
  graphRefs: MediaGraphRef[];
}

// ── Action shapes ─────────────────────────────────────────────────────────────

export type MediaActionId =
  | "show_on_map"
  | "see_nearby"
  | "find_similar"
  | "ask_compass"
  | "create_plan"
  | "save"
  | "add_to_trip"
  | "do_this_experience"
  | "view_experience"
  | "meet_here"
  | "i_want_this"
  | "share_telegraph"
  | "invite_people"
  | "follow_this_night"
  | "save_route"
  | "report" | "directions" | "view_event" | "view_passport" | "find_quieter" | "find_cheaper" | "contribute_gem" | "link_event" | "find_busier" | "remix"; // find_busier: §15, census-media §36 (MD101) — offered only while media_find_busier_enabled; remix: §23.1, census-media MD175 (D-26h)

export interface MediaActionTarget {
  method: "GET" | "POST" | "DELETE";
  /** Canonical endpoint path (an EXISTING route). `:params` are placeholders the
   *  client fills from `params`. */
  endpoint: string;
  /** Body / path params the client submits to that endpoint. */
  params?: Record<string, unknown>;
}

export interface MediaAction {
  id: MediaActionId;
  label: string;
  /** Outcome-oriented category (§26) — what real-world value the action drives. */
  outcome:
    | "navigate"
    | "compass"
    | "plan"
    | "save"
    | "meet"
    | "want"
    | "share"
    | "moderate"
    | "discover" | "contribute";
  target: MediaActionTarget;
}

export interface MediaActionSet extends PlanGateDetermination {
  mediaId: string;
  /** The full §7 graph (see MediaGraphKind), not just the location refs. */
  entityRefs: MediaGraphRef[];
  actions: MediaAction[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Shared media resolution (eligibility-gated) ───────────────────────────────

/**
 * Load a single media row for the viewer, THROUGH the shared media-eligibility
 * gate (the same fail-closed distribution gate the feed/projection use). Returns
 * null when the viewer may not see it (blocked / private / restricted / missing).
 * Throws MediaCandidatesUnavailableError (a 503) when what decides it could not be read.
 *
 * Feed-type selection mirrors GET /media/:id: an item by an author the viewer
 * follows (or their own), and one for a trip's crew, who need not follow the author, is
 * asked under the "following" gate; otherwise only a public item passes the "for_you" gate.
 */
export async function loadEligibleMediaRow(
  sc: SupabaseClient,
  viewer: ViewerResolved,
  mediaId: string,
  /** The instant eligibility is judged at; see `CandidateFilter.nowMs`. */
  nowMs: number = Date.now(),
): Promise<MediaCandidateRow | null> {
  if (!UUID_RE.test(mediaId)) return null;

  let post: AskedPost | null = null, opens: PostRead = "closed"; // the question of the post's own page, as GET /media/:id asks it: nobody opens the post of a suspended or banned account
  try {
    const { data, error } = await (sc as any)
      .from("posts")
      .select("author_id, visibility, trip_id, post_status")
      .eq("id", mediaId)
      .maybeSingle();
    post = (data as AskedPost | null) ?? null; if (error) opens = "unreadable"; else if (post) opens = await readPostAccess(sc, viewer.viewerId, post);
  } catch {
    return null;
  }
  if (opens === "unreadable") throw new MediaCandidatesUnavailableError("eligibility", "whether the viewer may open the post could not be read"); if (opens === "closed" || !post) return null;
  const authorId = post.author_id, forCrew = post.visibility === "trip_only", byAuthor =
    forCrew || authorId === viewer.viewerId || viewer.followedCreatorIds.has(authorId);
  const asking = forCrew ? { ...viewer, followedCreatorIds: new Set([authorId]) } : viewer; // the gate still asks for the membership (viewerTripIds)
  const rows = await loadEligibleCandidatesOrRefuse(sc, asking, {
    feedType: byAuthor ? "following" : "for_you",
    authorId: byAuthor ? authorId : null,
    postIds: [mediaId],
    limit: 1,
    nowMs,
  });
  return rows[0] ?? null;
}

/**
 * Resolve the entity refs a media row points at, applying VIEWER eligibility to
 * every ref that carries one. Coarse only — labels never coordinates.
 */
export async function resolveMediaEntities(
  sc: SupabaseClient,
  viewer: ViewerResolved,
  row: MediaCandidateRow,
  _nowMs: number,
): Promise<ResolvedMediaEntities> {
  const mediaId = String((row as any).id);
  const rawPlaceId =
    typeof (row as any).canonical_place_id === "string" ? (row as any).canonical_place_id : null;
  const rawTripId: string | null = typeof (row as any).trip_id === "string" ? (row as any).trip_id : null;

  // The SAME location/gem choke point every other media surface runs through
  // (lib/mediaLocationVisibility). The rail's labels are the venue name and the
  // canonical place id, so it honours the owner's `location_privacy_mode` and a
  // hosting gem's ceiling exactly like the World shell does — a place a viewer
  // may not be told about is not a place they may be handed an action for.
  const gemCtx = await loadProjectionGemContext(sc, [row]);
  const disclosure = disclosureForRow(row, viewer.viewerId, gemCtx);
  const city = disclosure.city;
  const placeLabel = disclosure.name ?? disclosure.city;
  const placeId = disclosure.mayDisclosePlaceId ? rawPlaceId : null;

  const refs: MediaEntityRef[] = [{ kind: "media", id: mediaId, label: null }];

  // Place ref (canonical places.id) — coarse label only, and only at a tier that
  // permits disclosing the place itself.
  if (placeId) refs.push({ kind: "place", id: placeId, label: placeLabel });

  // Hidden-gem ref: only when the canonical place is a hidden gem the viewer is
  // ENTITLED to be told about. Naming (or id-exposing) a gem here binds it to an
  // ordinary post's canonical place, which de-anonymizes the gem's location just
  // as surely as handing out its coordinates — so identity disclosure runs
  // through the gem surfaces' own predicate (mayDiscloseGemIdentity, which is
  // the `hidden_gems_public_read` RLS policy plus the owner bypass). A protected
  // / reveal-gated / non-active gem yields NO ref at all: not its id, not its
  // name. FAIL CLOSED — a failed lookup also yields no ref. Asked with `placeId`:
  // a gem at a place the author withholds would tell that very place.
  let gemId: string | null = null; if (placeId) {
    try {
      const { data } = await (sc as any)
        .from("hidden_gems")
        .select("id, name, status, sensitivity_level, visibility, moderation_status, submitted_by")
        .eq("canonical_place_id", placeId).or(gemIdentityFilter(viewer.viewerId))
        .maybeSingle();
      const g = data as any;
      if (g && g.id && mayDiscloseGemIdentity(g, viewer.viewerId) && !(g.submitted_by && g.submitted_by !== viewer.viewerId && await isBlockedBetween(sc, viewer.viewerId, g.submitted_by))) {
        gemId = String(g.id);
        refs.push({ kind: "gem", id: gemId, label: typeof g.name === "string" ? g.name : placeLabel });
      }
    } catch {
      /* non-fatal — no gem ref */
    }
  }

  // Trip ref: only when the viewer may SEE the trip (public, owner, or accepted
  // member). A trip the viewer cannot see is NOT exposed as a ref.
  let tripId: string | null = null;
  if (rawTripId) {
    const trip = await readVisibleMediaTrip(sc, viewer, rawTripId);
    if (trip) {
      tripId = rawTripId;
      refs.push({ kind: "trip", id: tripId, label: typeof trip.title === "string" ? trip.title : null });
    }
  }

  // ── Shared Moment ref (§28) ───────────────────────────────────────────────
  // `shared_moment_contributions.post_id` references `posts(id)` (2064), so a
  // media item contributed to a Moment already carries the edge; nothing in the
  // media tree was reading it. Three gates, all of them the Shared Moments
  // surface's OWN, so this can never widen what that surface would disclose:
  //
  //   1. The capability chain (`areSharedMomentsEnabled`) — the same check
  //      routes/sharedMoments.ts::guard makes before any Moment read.
  //   2. An APPROVED contribution. A pending/removed contribution is not a
  //      membership of the media.
  //   3. `openMomentRole(...) !== null` — accepted membership and no block with
  //      its owner, as GET /shared-moments/:id asks. Anybody else learns
  //      nothing: not the id, not the title.
  //
  // FAIL CLOSED — any failed read yields no ref. An ARCHIVED Moment yields no
  // ref either: it is not an experience anyone can still be invited into.
  let sharedMomentId: string | null = null;
  let sharedMomentRole: MomentRole | null = null;
  const graphRefs: MediaGraphRef[] = [];
  try {
    if (await areSharedMomentsEnabled(sc)) {
      const { data: contribution } = await (sc as any)
        .from("shared_moment_contributions")
        .select("moment_id, status")
        .eq("post_id", mediaId)
        .eq("status", "approved")
        .maybeSingle();
      const momentId = (contribution as any)?.moment_id;
      if (typeof momentId === "string" && momentId.length > 0) {
        const role = await openMomentRole(sc, momentId, viewer.viewerId);
        if (role) {
          const { data: moment } = await (sc as any)
            .from("shared_moments")
            .select("id, title, status")
            .eq("id", momentId)
            .maybeSingle();
          if (moment && (moment as any).status === "active") {
            sharedMomentId = momentId;
            sharedMomentRole = role;
            graphRefs.push({
              kind: "shared_moment",
              id: momentId,
              label: typeof (moment as any).title === "string" ? (moment as any).title : null,
            });
          }
        }
      }
    }
  } catch {
    /* non-fatal — no shared-moment ref */
  }

  return {
    mediaId,
    placeId,
    gemId,
    tripId,
    city,
    refs,
    graphRefs: [...refs, ...graphRefs],
    sharedMomentId,
    sharedMomentRole,
  };
}

// ── Plan-editable trips (the SAME gate the trip-plan endpoints enforce) ────────

/**
 * The set of trip ids the viewer may add plan items to, decided by the EXACT
 * gate the target endpoint enforces (`canEditPlan`). This is what makes "Add to
 * Trip" / "Do This Experience" honor §47: the rail asks the same question the
 * endpoint would, so it can never offer an add the endpoint would refuse.
 *
 * Bounded — checks at most `max`. Returns `null`, never `[]`, when the gate could not be DECIDED (unreadable trip_members, or a canEditPlan probe that did not run); `[]` stays the real answer "this viewer has no plan-editable trip".
 */
export async function loadPlanEditableTripIds(
  sc: SupabaseClient,
  userId: string,
  max = 30,
): Promise<string[] | null> {
  let candidateTripIds: string[] = [];
  try {
    const { data, error } = await (sc as any)
      .from("trip_members")
      .select("trip_id, role, status, permissions")
      .eq("user_id", userId)
      .neq("role", "invited");
    if (error || !Array.isArray(data)) return null; // the read did not run — not "no trips"
    candidateTripIds = (data as any[])
      .filter(r => (r.status == null || r.status === "accepted") && retainedAccessOf(r) !== "retained_record_only")
      .map(r => String(r.trip_id)).slice(0, max);
  } catch {
    return null;
  }
  if (candidateTripIds.length === 0) return [];

  const editable: string[] = [];
  for (const tripId of candidateTripIds) {
    // canEditPlan is the authoritative per-trip gate the POST plan-item routes
    // call. Using it here (not a looser re-implementation) is the point.
    const ok = await canEditPlan(sc, tripId, userId).catch(() => "unavailable" as const);
    if (ok === "unavailable") return null; else if (ok === true) editable.push(tripId); // canEditPlan's OWN null means "trip gone" — a real exclusion
  }
  return editable;
}

// ── The resolver ──────────────────────────────────────────────────────────────

/**
 * Resolve the eligible action set for a media item + viewer. Returns null when
 * the viewer may not see the item (the route answers not_found). Never throws.
 */
export async function resolveMediaActions(
  sc: SupabaseClient,
  viewer: ViewerResolved,
  mediaId: string,
  nowMs: number,
): Promise<MediaActionSet | null> {
  const row = await loadEligibleMediaRow(sc, viewer, mediaId, nowMs);
  if (!row) return null;

  const entities = await resolveMediaEntities(sc, viewer, row, nowMs);
  const actions: MediaAction[] = [];

  // ── Always available to a viewer who can see the item ──────────────────────
  // These resolve to endpoints whose only gate is "can see the item", which the
  // eligibility check above already proved.

  // Report / Not Relevant → POST /api/media/:id/report
  actions.push({
    id: "report",
    label: "Report / Not relevant",
    outcome: "moderate",
    target: { method: "POST", endpoint: "/api/media/:id/report", params: { id: mediaId } },
  });

  // Share via Telegraph → Telegraph §5's own share contract (a revocable reference), gated as its POST loader gates: public, or yours.
  if ((row as any).visibility === "public" || (row as any).author_id === viewer.viewerId) actions.push({
    id: "share_telegraph",
    label: "Share via Telegraph",
    outcome: "share",
    target: { method: "POST", endpoint: "/api/threads/:threadId/share", params: { objectType: "POST", objectId: mediaId } },
  });

  // Save (this perspective) → POST /api/media/:id/save
  actions.push({
    id: "save",
    label: "Save",
    outcome: "save",
    target: { method: "POST", endpoint: "/api/media/:id/save", params: { id: mediaId } },
  });

  // I Want This (§15.1) → POST /api/media/:id/intent. An intent SIGNAL, not a
  // like/save/stamp: it records what the viewer wants to do, keyed to the media's
  // resolved entity, and is consumed by discovery/Compass as a want-signal.
  actions.push({
    id: "i_want_this",
    label: "I want this",
    outcome: "want",
    target: {
      method: "POST",
      endpoint: "/api/media/:id/intent",
      params: {
        id: mediaId,
        entityType: entities.tripId ? "trip" : entities.gemId ? "gem" : entities.placeId ? "place" : "media",
        entityId: entities.tripId ?? entities.gemId ?? entities.placeId ?? mediaId,
      },
    },
  });

  // ── Place-bound navigation / discovery (only when a place resolves) ────────
  if (entities.placeId) {
    // Show on Map / Go There → the coarse media place projection (canonical
    // places.id). No coordinates leave the server; the client positions it via
    // the Map gateway it already holds.
    actions.push({
      id: "show_on_map",
      label: "Show on map",
      outcome: "navigate",
      target: { method: "GET", endpoint: "/api/media/places/:placeId", params: { placeId: entities.placeId } },
    });
    // See Nearby → the city media map (perspective counts per place).
    actions.push({
      id: "see_nearby",
      label: "See nearby",
      outcome: "discover",
      target: {
        method: "GET",
        endpoint: "/api/media/map",
        params: entities.city ? { city: entities.city } : {},
      },
    });
    // Find Similar / Cheaper / Quieter / Busier → the city world lens buckets.
    actions.push({
      id: "find_similar",
      label: "Find similar",
      outcome: "discover",
      target: {
        method: "GET",
        endpoint: "/api/media/world",
        params: entities.city ? { city: entities.city } : {},
      },
    });
  }

  // ── Compass (only when Compass is enabled — the same gate /compass/ask uses) ─
  const compassOn = await isCompassEnabled(sc).catch(() => false);
  if (compassOn) {
    // Ask Compass → POST /api/compass/ask carrying the structured media context
    // (built by CompassMediaContext), never a raw string.
    actions.push({
      id: "ask_compass",
      label: "Ask Compass",
      outcome: "compass",
      target: { method: "POST", endpoint: "/api/compass/ask", params: { mediaId } },
    });
    // Create Plan → the same ask path, itinerary intent seeded by the media
    // context ("Build a plan around this", §32). Compass stays propose-only.
    actions.push({
      id: "create_plan",
      label: "Create a plan",
      outcome: "plan",
      target: {
        method: "POST",
        endpoint: "/api/compass/ask",
        params: { mediaId, prompt: "Build a plan around this." },
      },
    });
  }

  // ── Meet Here → POST /api/meetups (respects the new-event kill switch) ─────
  const meetBlocked = await isKillSwitchEngaged(sc, "disable_new_event_creation").catch(() => true);
  if (!meetBlocked) {
    actions.push({
      id: "meet_here",
      label: "Meet here",
      outcome: "meet",
      target: {
        method: "POST",
        endpoint: "/api/meetups",
        params: entities.placeId
          ? { locationName: entities.refs.find((r) => r.kind === "place")?.label ?? entities.city ?? null }
          : { locationName: entities.city ?? null },
      },
    });
  }

  // ── Invite People (§15) → POST /api/shared-moments/:id/invites ────────────
  // Offered ONLY to an owner/manager of the Moment this media belongs to, which
  // is the EXACT `ownerOrManager` gate that endpoint enforces (§47). A plain
  // member sees the Moment (a read they are entitled to) and is not handed an
  // invite the endpoint would refuse; a non-member has no ref at all.
  if (entities.sharedMomentId && (entities.sharedMomentRole === "owner" || entities.sharedMomentRole === "manager")) {
    actions.push({
      id: "invite_people",
      label: "Invite people",
      outcome: "meet",
      target: {
        method: "POST",
        endpoint: "/api/shared-moments/:id/invites",
        params: { id: entities.sharedMomentId },
      },
    });
  }

  // ── Trip-plan actions — gated by the SAME check the endpoint enforces ──────
  // Add to Trip (§15) / Do This Experience (§15.2) both resolve to the generic
  // trip-plan-item endpoint, whose gate is canEditPlan. Offer them ONLY when the
  // viewer actually has a plan-editable trip. Dropping this gate can only add a
  // dead action — never a privileged one — because the endpoint re-checks.
  const planEditable = await loadPlanEditableTripIds(sc, viewer.viewerId); // null ⇒ gate undecided
  const editableTripIds = planEditable ?? []; if (editableTripIds.length > 0) {
    // Add to Trip → POST /api/trips/:tripId/plan/items (a media/place plan item).
    actions.push({
      id: "add_to_trip",
      label: "Add to trip",
      outcome: "plan",
      target: {
        method: "POST",
        endpoint: "/api/trips/:tripId/plan/items",
        params: {
          editableTripIds,
          sourceType: entities.placeId ? "place" : "media",
          sourceId: entities.placeId ?? mediaId,
          title: entities.refs.find((r) => r.kind === "place")?.label ?? entities.city ?? "Saved place",
          category: "activity",
        },
      },
    });

    // Do This Experience (§15.2): only when the media links to an eligible
    // experience (a trip the viewer may see). Compiles it into an EXECUTABLE
    // plan (compileExperiencePlan — timed stops) the client proposes into a trip.
    if (entities.tripId) {
      actions.push({
        id: "do_this_experience",
        label: "Do this experience",
        outcome: "plan",
        target: {
          method: "GET",
          endpoint: "/api/media/experiences/:experienceId/plan",
          params: { editableTripIds, sourceExperienceId: entities.tripId, experienceId: entities.tripId, compile: true, source: "experience" },
        },
      });
    }
  }

  // View Experience → the coarse experience projection (read; eligibility already
  // proven when the trip ref was resolved).
  if (entities.tripId) {
    actions.push({
      id: "view_experience",
      label: "View experience",
      outcome: "navigate",
      target: { method: "GET", endpoint: "/api/media/experiences/:experienceId", params: { experienceId: entities.tripId } },
    });

    // ── §23.1 chain actions ─────────────────────────────────────────────────
    // Offered ONLY when the experience actually HAS a chain — two or more
    // distinct DISCLOSABLE places with observed perspectives. That is the
    // target endpoint's own bar, not a nicety: POST /route-plans validates
    // `stops: z.array(...).min(2).max(20)`, so a one-place experience would
    // yield a route the endpoint rejects. resolveExperience re-applies the
    // viewer gate, so a trip the viewer may not see yields no chain and no
    // actions.
    const chainExp = await resolveExperience(sc, viewer, entities.tripId, nowMs).catch(() => null);
    const chain = chainExp?.chain ?? null;
    if (chain?.isChain) {
      // Follow This Night → the experience projection, which carries the chain.
      actions.push({
        id: "follow_this_night",
        label: "Follow this night",
        outcome: "navigate",
        target: {
          method: "GET",
          endpoint: "/api/media/experiences/:experienceId",
          params: {
            experienceId: entities.tripId,
            chainStops: chain.stops.map((st) => ({ placeId: st.placeId, title: st.label })),
          },
        },
      });

      // Save Route → the EXISTING route-plan endpoint. Coordinate-free, like
      // every other action on this rail: the stop carries the canonical place id
      // and a coarse title, and the client resolves geometry through the Map
      // gateway it already holds. `CandidateStopSchema` requires lat/lng, so the
      // client must complete the stop before submitting — that is the division
      // of labour, and it is stated rather than hidden.
      actions.push({
        id: "save_route",
        label: "Save route",
        outcome: "plan",
        target: {
          method: "POST",
          endpoint: "/api/route-plans",
          params: {
            title: chainExp?.title ?? "Saved route",
            routeStyle: "custom",
            stops: chain.stops.slice(0, 20).map((st) => ({
              sourceType: "place",
              sourceId: st.placeId,
              title: st.label ?? "Stop",
            })),
          },
        },
      }); if (compassOn) actions.push(remixAction(mediaId)); // §23.1 Remix (census-media MD175, D-26h): Compass-gated, and only for a real chain
    }
  }

  return { mediaId, entityRefs: entities.graphRefs, actions: await withFindBusierAction(sc, entities, await withTrailDoThisAction(sc, mediaId, await withSection21Actions(sc, viewer, entities, actions, { compassOn, editableTripIds, authorId: typeof (row as any).author_id === "string" ? (row as any).author_id : null, postCreatedAt: typeof (row as any).created_at === "string" ? (row as any).created_at : null }), editableTripIds), compassOn), planGateDetermined: planEditable !== null }; // withFindBusierAction: §15 Busier, census-media §36; withTrailDoThisAction: §15.2 Trail (D-66, 3977 via lib/capability)
}

// ── Do This Experience (§15.2) ────────────────────────────────────────────────

/** One resolvable stop in the executable plan, keyed to a canonical entity. */
export interface ExperiencePlanStop {
  /** source_type for the trip_plan_items row the endpoint writes. */
  sourceType: "place" | "media" | "trip";
  /** Canonical id (places.id / media id) — never a coordinate. */
  sourceId: string;
  title: string;
  category: string;
}

export interface ExperiencePlanProposal extends PlanGateDetermination {
  experienceId: string;
  kind: "event" | "trip";
  /** The EXISTING plan-creation endpoint each stop is submitted to (per trip). */
  targetEndpoint: string;
  method: "POST";
  /** Ordered, resolvable stops — the executable plan the user confirms. */
  stops: ExperiencePlanStop[];
  /** Trips the viewer may write the plan into (the target's own gate). */
  eligibleTripIds: string[];
}

/**
 * Convert an eligible experience (a Trail / Trip recap / itinerary the viewer may
 * see) into an executable plan PROPOSAL, additively (§15.2). It does NOT write —
 * Compass stays propose-only — it produces the ordered stops the user's client
 * submits to the EXISTING trip-plan-item endpoint (POST /api/trips/:tripId/plan/
 * items). Two independent gates decide whether a plan can be produced at all:
 *
 *   1. The experience must be VIEWER-ELIGIBLE — resolveExperience returns null
 *      for a private / blocked / non-existent experience, so no plan is produced
 *      for something the viewer cannot see.
 *   2. The viewer must have a plan-editable trip (canEditPlan) to receive it —
 *      `eligibleTripIds` is [] otherwise, so the proposal has nowhere to land.
 *
 * Returns null when the experience is not eligible.
 */
export async function buildDoThisExperiencePlan(
  sc: SupabaseClient,
  viewer: ViewerResolved,
  experienceId: string,
  nowMs: number,
): Promise<ExperiencePlanProposal | null> {
  const exp = await resolveExperience(sc, viewer, experienceId, nowMs);
  if (!exp) return null; // not visible to this viewer → no plan (§47).

  // Build ordered stops from the experience's canonical places. Coarse only: a
  // stop carries the opaque place id + label, never a coordinate — the plan-item
  // endpoint resolves the rest. Fall back to the experience's hero media when it
  // has no distinct place ids so the plan is never empty for a real experience.
  const seen = new Set<string>();
  const stops: ExperiencePlanStop[] = [];
  for (const pid of exp.placeIds) {
    if (!pid || seen.has(pid)) continue;
    seen.add(pid);
    const label = exp.heroMedia.find((m) => m.placeId === pid)?.placeLabel ?? exp.title ?? "Stop";
    stops.push({ sourceType: "place", sourceId: pid, title: label, category: "activity" });
  }
  if (stops.length === 0) {
    for (const m of exp.heroMedia) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      stops.push({ sourceType: "media", sourceId: m.id, title: m.placeLabel ?? exp.title ?? "Stop", category: "activity" });
    }
  }

  const planEditable = await loadPlanEditableTripIds(sc, viewer.viewerId); // null ⇒ gate undecided

  return {
    experienceId,
    kind: exp.kind,
    targetEndpoint: "/api/trips/:tripId/plan/items",
    method: "POST",
    stops,
    eligibleTripIds: planEditable ?? [], planGateDetermined: planEditable !== null,
  };
}

// ── census-compass CM-02 — an EXECUTABLE plan: sources + times ───────────────

/** A stop with a place in time: what "executable" adds to `ExperiencePlanStop`. */
export interface TimedPlanStop extends ExperiencePlanStop {
  /** Position in the plan, 1-based. */
  order: number;
  /** ISO. Derived, never a coordinate. */
  startsAt: string;
  endsAt: string;
  dwellMinutes: number;
  /** Minutes of transit assumed before this stop; the first stop has none. */
  transitMinutesBefore: number;
  /**
   * HOW the transit was assumed. `default` — no coordinates were available and
   * the documented default was used; the plan says so rather than pretending
   * to have routed. (Routed transit is a provider the owner has not bought.)
   */
  transitBasis: "none" | "default";
}

export type ExperiencePlanSourceKind = "experience" | "trail";

export interface CompiledExperiencePlan {
  source: { kind: ExperiencePlanSourceKind; id: string; title: string | null };
  /** The day the plan is compiled onto (YYYY-MM-DD) and the first stop's start. */
  day: string;
  startsAt: string;
  stops: TimedPlanStop[];
  /** The EXISTING plan-item endpoint each stop is submitted to (per trip); nothing here writes. */
  targetEndpoint: "/api/trips/:tripId/plan/items";
  method: "POST";
  eligibleTripIds: string[];
  planGateDetermined: boolean;
  /**
   * Feasibility against the trip's freedom windows is the Trips lane's
   * projection behind `trip_operational_projections_enabled` (FALSE on every
   * deployment); a compiled plan says it was NOT verified rather than implying
   * it was. `create_proposal` is the governed handoff, behind `trip_kernel_enabled`.
   */
  feasibility: "not_verified";
  feasibilityUnavailableReason: "trip_operational_projections_disabled";
}

export type CompileExperiencePlanResult =
  | { ok: true; plan: CompiledExperiencePlan }
  | { ok: false; reason: "not_eligible" | "unknown_source" | "no_stops" | "source_unreadable" | "source_unavailable" };

/** Default dwell per stop and default transit between stops when nothing is measured. Documented tunables. */
export const PLAN_DEFAULT_DWELL_MINUTES = 60;
export const PLAN_DEFAULT_TRANSIT_MINUTES = 20;
/** The local hour a compiled day starts at when the caller states none. */
export const PLAN_DEFAULT_START_HOUR = 10;

/**
 * Compile a Trail or an experience (event / trip recap) into an EXECUTABLE
 * plan: ordered, resolvable stops WITH TIMES, for the day the caller names.
 *
 * Sources: an `experience` goes through `resolveExperience` (viewer-eligible
 * or nothing, §47); a `trail` reads `trails` + its `content_trails` members
 * (`source_type = 'place'`, in membership order) and refuses a trail that is
 * not public (D-66: approved, and not archived). Times: sequential from the day's start, each stop given the
 * default dwell and spaced by the default transit — stated as `default`
 * because no route was measured. Writes nothing: the stops are what the
 * client submits to the existing plan-item endpoint, or what
 * `create_proposal` hands the Trip Kernel.
 */
export async function compileExperiencePlan(
  sc: SupabaseClient,
  viewer: ViewerResolved,
  source: { kind: ExperiencePlanSourceKind; id: string },
  opts: { day: string; startHour?: number; nowMs: number },
): Promise<CompileExperiencePlanResult> {
  let title: string | null = null;
  let baseStops: ExperiencePlanStop[] = [];

  if (source.kind === "experience") {
    const proposal = await buildDoThisExperiencePlan(sc, viewer, source.id, opts.nowMs);
    if (!proposal) return { ok: false, reason: "not_eligible" };
    baseStops = proposal.stops;
    const exp = await resolveExperience(sc, viewer, source.id, opts.nowMs);
    title = exp?.title ?? null;
    if (baseStops.length === 0) return { ok: false, reason: "no_stops" };
    const planEditable = await loadPlanEditableTripIds(sc, viewer.viewerId);
    return { ok: true, plan: schedule(source, title, baseStops, opts, planEditable) };
  }

  // A Trail: the row, then its place members in membership order.
  //
  // PROBE FIRST (checkFlagSchemaPrerequisites KNOWN.COMPASS_ENABLED): this
  // compiler is reached from a Compass tool under COMPASS_ENABLED, ON in
  // production, and the Trail select below names 3977's `review_state` (D-66),
  // which production does not have. So before naming it the compiler asks
  // lib/capability (TRAIL_REVIEW_STATE: one memoised sentinel probe of the
  // trails table AND that column): absent refuses `source_unavailable`, a probe
  // that fails any other way refuses `source_unreadable`. A Trail whose review
  // state cannot be read is never compiled (D-66). Nothing retries or invents.
  const review = await probeTrailReviewState(sc);
  if (review !== "ready") return { ok: false, reason: review === "absent" ? "source_unavailable" : "source_unreadable" };
  const { data: trail, error: trailErr } = await sc
    .from("trails")
    .select("id, title, lifecycle_status, review_state")
    .eq("id", source.id)
    .maybeSingle();
  if (trailErr) return { ok: false, reason: "source_unreadable" };
  if (!trail) return { ok: false, reason: "unknown_source" };
  if ((trail as any).lifecycle_status === "archived" || !trailIsPublic(trail as any)) return { ok: false, reason: "not_eligible" }; // D-66: approved Trails only, never pending, rejected or unstated
  const { data: members, error: memErr } = await sc
    .from("content_trails")
    .select("source_type, source_id, content_state, created_at")
    .eq("trail_id", source.id)
    .order("created_at", { ascending: true })
    .limit(500);
  if (memErr) return { ok: false, reason: "source_unreadable" };
  const seen = new Set<string>();
  for (const m of (members ?? []) as Array<Record<string, unknown>>) {
    if (m.source_type !== "place" || typeof m.source_id !== "string" || seen.has(m.source_id)) continue;
    if (m.content_state && m.content_state !== "published" && m.content_state !== "active") continue;
    seen.add(m.source_id);
    baseStops.push({ sourceType: "place", sourceId: m.source_id, title: "Stop", category: "activity" });
  }
  title = String((trail as any).title ?? "") || null;
  if (baseStops.length === 0) return { ok: false, reason: "no_stops" };
  const planEditable = await loadPlanEditableTripIds(sc, viewer.viewerId);
  return { ok: true, plan: schedule(source, title, baseStops, opts, planEditable) };
}

function schedule(
  source: { kind: ExperiencePlanSourceKind; id: string },
  title: string | null,
  baseStops: ExperiencePlanStop[],
  opts: { day: string; startHour?: number },
  planEditable: string[] | null,
): CompiledExperiencePlan {
  const hour = Math.min(23, Math.max(0, Math.floor(opts.startHour ?? PLAN_DEFAULT_START_HOUR)));
  let cursor = Date.parse(`${opts.day}T${String(hour).padStart(2, "0")}:00:00.000Z`);
  const stops: TimedPlanStop[] = baseStops.map((s, i) => {
    const transit = i === 0 ? 0 : PLAN_DEFAULT_TRANSIT_MINUTES;
    cursor += transit * 60_000;
    const startsAt = new Date(cursor).toISOString();
    cursor += PLAN_DEFAULT_DWELL_MINUTES * 60_000;
    const endsAt = new Date(cursor).toISOString();
    return {
      ...s,
      order: i + 1,
      startsAt,
      endsAt,
      dwellMinutes: PLAN_DEFAULT_DWELL_MINUTES,
      transitMinutesBefore: transit,
      transitBasis: i === 0 ? "none" : "default",
    };
  });
  return {
    source: { kind: source.kind, id: source.id, title },
    day: opts.day,
    startsAt: stops[0]!.startsAt,
    stops,
    targetEndpoint: "/api/trips/:tripId/plan/items",
    method: "POST",
    eligibleTripIds: planEditable ?? [],
    planGateDetermined: planEditable !== null,
    feasibility: "not_verified",
    feasibilityUnavailableReason: "trip_operational_projections_disabled",
  };
}

// ── I Want This (§15.1) — intent signal store ─────────────────────────────────

export const MEDIA_INTENT_KINDS = ["want_to_go", "want_to_do", "want_similar"] as const;
export type MediaIntentKind = (typeof MEDIA_INTENT_KINDS)[number];

export interface RecordMediaIntentResult {
  recorded: boolean;
  reason?: "invalid" | "db_error";
}

/**
 * Record an "I Want This" intent SIGNAL (§15.1) — deliberately NOT a like / save
 * / stamp. It is written to its own table (`media_intent_signals`), keyed to the
 * media and its resolved entity, so discovery/Compass can read it as a
 * want-signal without conflating it with social engagement counts. Idempotent
 * per (user, media). Fail-soft but OBSERVABLE — the DB error is returned, never
 * swallowed.
 */
export async function recordMediaIntent(
  sc: SupabaseClient,
  userId: string,
  mediaId: string,
  entity: { entityType: string; entityId: string },
  intent: MediaIntentKind,
): Promise<RecordMediaIntentResult> {
  if (!UUID_RE.test(mediaId)) return { recorded: false, reason: "invalid" };
  const { error } = await (sc as any)
    .from("media_intent_signals")
    .upsert(
      {
        user_id: userId,
        media_id: mediaId,
        entity_type: entity.entityType,
        entity_id: entity.entityId,
        intent,
      },
      { onConflict: "user_id,media_id" },
    );
  if (error) return { recorded: false, reason: "db_error" };
  return { recorded: true };
}

/**
 * Whether the trip-plan gate was DECIDED, carried on every surface that spends
 * its answer (MediaActionSet, ExperiencePlanProposal).
 *
 * ── WHY IT EXISTS ───────────────────────────────────────────────────────────
 * `loadPlanEditableTripIds` reads `trip_members` and then runs canEditPlan per
 * candidate trip. supabase-js RESOLVES on a read failure, so `[]` was the answer
 * for BOTH "you have no trip you may add to" and "we could not find out". The
 * resolver spends that by withholding `add_to_trip` / `do_this_experience`, and
 * the Do-This-Experience proposal ships it as `eligibleTripIds: []` — a positive
 * enumeration of the trips the viewer may plan into. A viewer who owns three
 * editable trips was shown, byte for byte, the surface of a viewer who owns
 * none, with nothing anywhere to say which had happened.
 *
 * The fail-closed direction is unchanged and must stay: an action the endpoint
 * would refuse is never offered, and an undecided gate offers nothing. What
 * changes is that the emptiness is now LABELLED. `false` means the absence is
 * not a decision, so a caller may retry, degrade, or say "we couldn't check"
 * instead of silently asserting "you have nowhere to put this".
 *
 * Declared at the end of the file, not inline in the two interfaces, because
 * both sit above this file's last anchored doc citation (line 795) and may only
 * be edited one line for one line — `extends` is that one line.
 */
export interface PlanGateDetermination {
  /** false ⇒ the plan-editable-trip gate could not be read; an empty result is not a "no". */
  planGateDetermined: boolean;
}

// ── census-media §21 — the §15 / §49-phase-6 actions the rail was missing ────
//
// Appended here, and reached from resolveMediaActions' return line, because
// every line above carries an anchored citation somewhere in the censuses.
// Each action keeps the rail's two rules: it targets an EXISTING endpoint, and
// it is offered only when the viewer passes the same question that endpoint
// asks — so dropping any gate below can only REMOVE an action.

/** The lifecycle state in which even an approved Trail is not offered (D-66: approved via trailIsPublic, and not archived). */
const ARCHIVED_TRAIL = "archived";

export async function withSection21Actions(
  sc: SupabaseClient,
  viewer: ViewerResolved,
  entities: ResolvedMediaEntities,
  actions: MediaAction[],
  opts: { compassOn: boolean; editableTripIds: string[]; authorId?: string | null; postCreatedAt?: string | null },
): Promise<MediaAction[]> {
  const out = [...actions];
  const mediaId = entities.mediaId;

  // §15 "Go There / Directions" (MD94) → the canonical Places page, which
  // carries `directionsUrl` for the place. Only for a place the location/gem
  // choke point let this viewer be told about — the same condition as
  // show_on_map — so a withheld venue gets no route to it.
  if (entities.placeId) {
    out.push({
      id: "directions",
      label: "Go there",
      outcome: "navigate",
      target: { method: "GET", endpoint: "/api/places/:placeId/living", params: { placeId: entities.placeId, field: "directionsUrl" } },
    });
  }

  // §15 "Find … Cheaper / Quieter" (MD101) → Compass, carrying the comparator
  // axis Compass already grounds (COMPARATOR_AXIS_CLAIM: quieter ⇒ crowd.level,
  // cheaper ⇒ price.cover). Compass-gated like ask_compass, and place-bound:
  // with no disclosable anchor Compass has nothing to compare against.
  if (opts.compassOn && entities.placeId) {
    out.push({
      id: "find_quieter",
      label: "Find somewhere quieter",
      outcome: "compass",
      target: { method: "POST", endpoint: "/api/compass/ask", params: { mediaId, prompt: "Find a quieter version of this.", comparator: "quieter" } },
    });
    out.push({
      id: "find_cheaper",
      label: "Find somewhere cheaper",
      outcome: "compass",
      target: { method: "POST", endpoint: "/api/compass/ask", params: { mediaId, prompt: "Find a cheaper version of this.", comparator: "cheaper" } },
    });
  }

  // §16.3 gem contribution FROM this media (MD383 / MD400) → the gem's own
  // contribution endpoint, carrying the media id so the server can record
  // "Media → Contribution". Only for a gem the viewer may be TOLD about
  // (entities.gemId is set only through mayDiscloseGemIdentity) and only while
  // hidden_gems_enabled — the flag that endpoint checks first.
  if (entities.gemId && (await isFlagEnabled(sc, "hidden_gems_enabled").catch(() => false))) {
    out.push({
      id: "contribute_gem",
      label: "Update this gem",
      outcome: "contribute",
      target: { method: "POST", endpoint: "/api/hidden-gems/:id/contribute", params: { id: entities.gemId, originMediaId: mediaId } },
    });
  }

  // §15 "View Event" (MD103) → the event experience projection. The gate is
  // resolveExperience itself — the exact read GET /media/experiences/:id
  // serves — and it must come back as an EVENT, so a private or ineligible
  // event (or an id that is really a trip) yields no action and no id.
  try {
    const { data: links, error } = await (sc as any)
      .from("post_event_links")
      .select("event_id")
      .eq("post_id", mediaId)
      .limit(5);
    if (!error) {
      for (const l of (links as any[]) ?? []) {
        const eventId = typeof l?.event_id === "string" ? l.event_id : null;
        if (!eventId) continue;
        const exp = await resolveExperience(sc, viewer, eventId, Date.now()).catch(() => null);
        if (exp && exp.kind === "event") {
          out.push({
            id: "view_event",
            label: "View event",
            outcome: "navigate",
            target: { method: "GET", endpoint: "/api/media/experiences/:experienceId", params: { experienceId: eventId } },
          });
          break;
        }
      }
    }
  } catch {
    /* fail closed — no event action */
  }

  // §15 "Link to event" (MD103's writer) — the AUTHOR attaches their own post to
  // an event they took part in, which is what makes View Event (above), the
  // §24 availability term and the event's hero media reachable at all:
  // post_event_links had readers and no writer. Offered by the SAME predicate
  // POST /media/:id/event-link enforces (listLinkableEvents), only while the
  // rail's own flag is on, and only when the post links to nothing yet.
  if (
    opts.authorId && opts.authorId === viewer.viewerId && opts.postCreatedAt &&
    !out.some((a) => a.id === "view_event") &&
    (await isFlagEnabled(sc, "MEDIA_WORLD_SHELL_ENABLED").catch(() => false))
  ) {
    try {
      const { listLinkableEvents } = await import("../../lib/mediaEventLinks.js");
      const candidates = await listLinkableEvents(sc, viewer.viewerId, opts.postCreatedAt);
      if (candidates && candidates.length > 0) {
        out.push({
          id: "link_event",
          label: "Link to an event",
          outcome: "contribute",
          target: { method: "POST", endpoint: "/api/media/:id/event-link", params: { id: mediaId, candidates } },
        });
      }
    } catch {
      /* fail closed — no link action */
    }
  }

  // §15 "View Passport" (MD103) — §29 keeps Passport on Postcards, so the
  // Passport view of a media item IS its Postcard. Offered only when this post
  // is an ACTIVE Postcard that the Passport postcard wall would show this
  // viewer: its own postcard, or a PUBLIC postcard of an author whose passport
  // is not private. Target: the canonical Postcard viewer's read
  // (app/postcard/[id] reads GET /api/posts/:id — a postcard IS a posts row).
  try {
    const { data: pc, error } = await (sc as any)
      .from("passport_postcards")
      .select("id, post_id, user_id, status, visibility, deleted_at")
      .eq("post_id", mediaId)
      .maybeSingle();
    if (!error && pc && (pc as any).status === "active" && !(pc as any).deleted_at) {
      const own = (pc as any).user_id === viewer.viewerId;
      let shown = own;
      if (!own && (pc as any).visibility === "public" && !(await postsNotOut(sc, [mediaId])).ids.has(mediaId)) { // the wall asks the post, not only the copy (lib/postcardRelease)
        const { data: author, error: aErr } = await (sc as any)
          .from("profiles")
          .select("id, passport_visibility, is_private")
          .eq("id", (pc as any).user_id)
          .maybeSingle();
        shown = !aErr && Boolean(author) && (author as any).passport_visibility !== "private" && (author as any).is_private !== true;
      }
      if (shown) {
        out.push({
          id: "view_passport",
          label: "View in Passport",
          outcome: "navigate",
          target: { method: "GET", endpoint: "/api/posts/:id", params: { id: mediaId, postcardId: String((pc as any).id) } },
        });
      }
    }
  } catch {
    /* fail closed — no passport action */
  }
  return out;
}
/** §15.2 "Do This Experience" from a TRAIL (MD107) — a creator's approved itinerary this post belongs to. Offered only when no trip experience already produced the action (one "Do this" per item), only into a plan-editable trip (the landing endpoint's own gate), and only for a PUBLIC trail (D-66: approved, not archived) — compileExperiencePlan refuses anything else.
 * Its own function, reached from resolveMediaActions' return line: it names 3977's `trails.review_state`, so it asks lib/capability first (probeTrailReviewState; absent or unreadable ⇒ no Trail is offered and the column is never named).
 * It used to sit inside withSection21Actions, where check:flag-schema-prerequisites' function-granular closure charged it to the gem action's hidden_gems_enabled read — a flag this action was never behind. */
export async function withTrailDoThisAction(sc: SupabaseClient, mediaId: string, actions: MediaAction[], editableTripIds: string[]): Promise<MediaAction[]> {
  const out = [...actions]; const hasDoThis = out.some((a) => a.id === "do_this_experience");
  if (!hasDoThis && editableTripIds.length > 0) {
    try {
      const { data: memberships, error } = await (sc as any)
        .from("content_trails")
        .select("trail_id, source_type, source_id")
        .eq("source_type", "post")
        .eq("source_id", mediaId)
        .limit(5);
      if (!error) {
        for (const m of (memberships as any[]) ?? []) {
          const trailId = typeof m?.trail_id === "string" ? m.trail_id : null;
          if (!trailId) continue; if ((await probeTrailReviewState(sc)) !== "ready") break; // D-66 + 3977: a review state that cannot be read is not "approved" — no Trail action, and the column is never named
          const { data: trail, error: tErr } = await (sc as any)
            .from("trails")
            .select("id, lifecycle_status, review_state")
            .eq("id", trailId)
            .maybeSingle();
          if (!tErr && trail && (trail as any).lifecycle_status !== ARCHIVED_TRAIL && trailIsPublic(trail as any)) {
            out.push({
              id: "do_this_experience",
              label: "Do this trail",
              outcome: "plan",
              target: {
                method: "GET",
                endpoint: "/api/media/experiences/:experienceId/plan",
                params: { editableTripIds, experienceId: trailId, compile: true, source: "trail" },
              },
            });
            break;
          }
        }
      }
    } catch {
      /* fail closed — a read that throws is not an approval; no action */
    }
  }

  return out;
}

// ── §15 "Find … Busier" (census-media §36, MD101) ───────────────────────────
// Appended at the tail so no cited line above moves; ESM hoists the functions.

/** Seeded FALSE by migration 3351. Read fail-closed. */
export const FIND_BUSIER_FLAG = "media_find_busier_enabled";

/** Is §15 "Find … Busier" offered? A failed read is "no". */
export async function isFindBusierEnabled(sc: SupabaseClient): Promise<boolean> {
  return isFlagEnabled(sc, FIND_BUSIER_FLAG).catch(() => false);
}

/**
 * Add §15's "Find somewhere busier" to a rail, directly after Find Cheaper.
 *
 * The SAME conditions as Find Quieter and Find Cheaper (withSection21Actions):
 * Compass on, and a canonical place the location/gem choke point let this
 * viewer be told about — with no disclosable anchor there is nothing to be
 * busier THAN. Plus the flag. It targets the same Compass ask with the
 * server-written prompt and `comparator: "busier"`; the §32 context grounds
 * that axis on `crowd.level`, the reading Quieter already compares on
 * (CompassMediaContext.COMPARATOR_AXIS_CLAIM), and prints "cannot compare"
 * when there is no permitted, unexpired reading.
 *
 * Returns the input array untouched when any condition fails.
 */
export async function withFindBusierAction(
  sc: SupabaseClient,
  entities: ResolvedMediaEntities,
  actions: MediaAction[],
  compassOn: boolean,
): Promise<MediaAction[]> {
  if (!compassOn || !entities.placeId) return actions;
  if (!(await isFindBusierEnabled(sc))) return actions;
  const busier: MediaAction = {
    id: "find_busier",
    label: "Find somewhere busier",
    outcome: "compass",
    target: {
      method: "POST",
      endpoint: "/api/compass/ask",
      params: { mediaId: entities.mediaId, prompt: "Find a busier version of this.", comparator: "busier" },
    },
  };
  const out = [...actions];
  const after = out.findIndex((a) => a.id === "find_cheaper");
  if (after >= 0) out.splice(after + 1, 0, busier);
  else out.push(busier);
  return out;
}

// ── §23.1 "Remix" (census-media MD175, lead ruling D-26h) ────────────────────
// Appended at the tail so no cited line above moves.
//
// D-26h: Remix is a Compass VARIATION — "a night like this, elsewhere" — not an
// editable copy. It is a Compass ask carrying the chain's public place ids, and
// Compass stays propose-only. Nothing reaches the original author.
//
// Offered exactly where Follow This Night and Save Route are (a real chain: two
// or more DISCLOSABLE places, resolveExperience having re-applied the viewer's
// gate), and only with Compass on, like every other Compass action on the rail.
//
// The chain's place ids are NOT in the action's params. The client sends only
// the media id and the server-written prompt (travel-buddy-standalone
// features/media/services/mediaActions.ts, the find_quieter case), and the §32
// context attaches the chain SERVER-SIDE at ask time, through the same viewer
// gate (CompassMediaContext.remixChainFor). So a client can never hand Compass
// a place list of its own, and a chain that has since become invisible to the
// viewer is not described.

/** The prompt the rail sends, verbatim. Server-written, like Find Quieter's. */
export const REMIX_PROMPT = "Remix this night: suggest a night like this one, somewhere else.";

/** The Remix rail action for a media item that is part of a chain. */
export function remixAction(mediaId: string): MediaAction {
  return {
    id: "remix",
    label: "Remix this night",
    outcome: "compass",
    target: { method: "POST", endpoint: "/api/compass/ask", params: { mediaId, prompt: REMIX_PROMPT } },
  };
}

