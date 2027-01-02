/**
 * HiddenGemPrivacyGuard
 *
 * Single choke point for coordinate disclosure.
 * Rules by sensitivity_level:
 *   public              → full exact coords returned
 *   approximate         → approx_lat/lng centroid only (neighbourhood level)
 *   reveal_after_save   → exact coords only if caller has a hidden_gem_saves row
 *   reveal_after_acceptance → exact coords only on a trip whose plan the submitter put the gem in themself (resolveGemCoords)
 *   protected           → coords NEVER returned publicly (null always)
 *
 * Called by every route and service before serialising gem data.
 * Coordinates are NEVER passed to the LLM or Telegraph for protected gems.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { planScopeAdmitsViewer, PLAN_ITEM_PRIVACY_COLUMNS, type PlanItemAccess, type PlanRowLike } from "../../domain/trips/policies/privateAnchorAccess.js";
import { planItemAccessFor, readAcceptedTripMembers } from "../../server/trips/privateAnchorShares.js";
import { readCanonicalPlaceVisibility } from '../../lib/places/placeGovernance.js'; import { gemWithdrawn, NOT_WITHDRAWN_FILTER } from "./gemWithdrawal.js"; import { gemReaderId, gemShownByCircle, type GemReader } from "./gemViewer.js"; import { GEM_PLAN_SOURCES } from "./gemPlanItems.js";

const logger = rootLogger.child({ service: "HiddenGemPrivacyGuard" });

export type SensitivityLevel =
  | "public"
  | "approximate"
  | "reveal_after_save"
  | "reveal_after_acceptance"
  | "protected";

export interface GemCoordContext {
  id?: string;
  sensitivity_level: SensitivityLevel;
  latitude: number | null;
  longitude: number | null;
  approx_latitude: number | null;
  approx_longitude: number | null;
}

export interface ResolvedCoords {
  lat: number | null;
  lng: number | null;
  coordsRevealed: boolean;
  /** "exact" | "approximate" | "hidden" */
  coordsPrecision: "exact" | "approximate" | "hidden";
}

/**
 * Resolve the coordinates to expose for a single gem, given caller context.
 *
 * @param gem            Raw gem row (must have sensitivity_level, latitude, longitude, approx_*)
 * @param db             Service-role client (for save/trip-member lookups)
 * @param callerId       Authenticated caller's user ID, or null for anonymous
 * @param submitterId    gem.submitted_by — owner always gets exact coords
 * @param callerTripId   Trip ID context supplied by the caller (for reveal_after_acceptance check)
 * @param saved          For a list: which of its gems the caller has saved (savedAmong). Absent: asked here, for this gem.
 */
export async function resolveGemCoords(
  gem: GemCoordContext,
  db: SupabaseClient | null,
  callerId: string | null,
  submitterId: string | null,
  callerTripId?: string | null,
  saved?: ReadonlySet<string>,
): Promise<ResolvedCoords> {
  const { sensitivity_level, latitude, longitude, approx_latitude, approx_longitude } = gem;

  // Owner always gets exact coords
  if (callerId && callerId === submitterId) {
    return { lat: latitude, lng: longitude, coordsRevealed: true, coordsPrecision: "exact" };
  }

  switch (sensitivity_level) {
    case "public":
      return { lat: latitude, lng: longitude, coordsRevealed: true, coordsPrecision: "exact" };

    case "approximate":
      return {
        lat: approx_latitude,
        lng: approx_longitude,
        coordsRevealed: approx_latitude != null,
        coordsPrecision: "approximate",
      };

    case "reveal_after_save": {
      if (!callerId || !db) break;
      // supabase-js RESOLVES on a database error, so an unreadable
      // hidden_gem_saves arrives as `saveRow === null` — indistinguishable from
      // "this caller has not saved the gem". The direction that falls out is the
      // SAFE one (break -> approximate/hidden: nothing is revealed that was not
      // already permitted), and that is deliberate, not incidental: this guard
      // exists to withhold. What was accidental is the SILENCE — a caller who
      // HAS earned the exact coordinates is quietly handed the neighbourhood
      // centroid and no one, including operations, can tell that from a caller
      // who never saved the gem. So the error is bound and reported, and the
      // refusal stands.
      const { data: saveRow, error: saveErr } = saved ? { data: saved.has(String(gem.id)), error: null } : await db
        .from("hidden_gem_saves")
        .select("gem_id")
        .eq("gem_id", (gem as any).id)
        .eq("user_id", callerId)
        .maybeSingle();
      if (saveErr) {
        logger.warn(
          { err: saveErr, gemId: (gem as any).id, callerId, code: "gem_coords_reveal_check_failed" },
          "resolveGemCoords: hidden_gem_saves unreadable — withholding exact coords (fail-closed)",
        );
      }
      if (saveRow) {
        return { lat: latitude, lng: longitude, coordsRevealed: true, coordsPrecision: "exact" };
      }
      break;
    }

    case "reveal_after_acceptance": {
      // A gem without a submitter is revealed to nobody: nobody is there who
      // could have put it in a trip.
      if (!callerId || !db || !callerTripId || !submitterId) break;
      // Anybody may make a trip, put a gem they have only read about in its plan,
      // and add its submitter as a member without asking them; trip_members does
      // not say how a seat was taken. So the submitter being on the trip proves
      // nothing, and neither does anybody else's plan item that names the gem.
      // A trip opens the exact point only when ALL hold:
      //   1. the caller is on that trip (an accepted member, or its owner);
      //   2. a live plan item of that trip names the gem, and the gem's SUBMITTER
      //      created that item themself (gemSharedByItsSubmitter). No server path
      //      writes another person as the creator of an item with a source;
      //   3. the scope the submitter gave that item includes the caller.
      // What the submitter attached stays attached when they leave the trip,
      // until the item is taken out. A caller who leaves sees none of it.
      //
      // The item itself stays as private as it is stored: this opens the gem.
      //
      // Every read binds its error: supabase-js resolves on a failure, and what
      // could not be read must not unlock the exact point. The refusal is
      // reported, because it otherwise looks like a caller who is not entitled.
      const [members, { data: planRows, error: planErr }] = await Promise.all([
        readAcceptedTripMembers(db, callerTripId),
        db
          .from("trip_plan_items")
          .select("id, removed_at, creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`)
          .eq("trip_id", callerTripId)
          .in("source_type", [...GEM_PLAN_SOURCES])
          .eq("source_id", gem.id),
      ]);
      if (!members || planErr) {
        logger.warn(
          {
            err: planErr ?? undefined, membersUnreadable: !members,
            gemId: gem.id, callerId, callerTripId,
            code: "gem_coords_reveal_check_failed",
          },
          "resolveGemCoords: trip membership/link unreadable — withholding exact coords (fail-closed)",
        );
        break;
      }
      if (!members.has(callerId)) break;
      const links = ((planRows ?? []) as PlanRowLike[]).filter((r) => r.creator_id === submitterId);
      const linkAccess = links.length ? await planItemAccessFor(db, callerTripId, callerId) : null;
      // The scope of their item still decides; that its place is stored as private does not.
      const planRow = linkAccess ? links.find((r) => gemSharedByItsSubmitter(linkAccess, r, { sensitivity_level, submitted_by: submitterId })) : undefined;
      if (planRow) {
        return { lat: latitude, lng: longitude, coordsRevealed: true, coordsPrecision: "exact" };
      }
      break;
    }

    case "protected":
    default:
      return { lat: null, lng: null, coordsRevealed: false, coordsPrecision: "hidden" };
  }

  // Fallback: approximate if available, else hidden
  if (approx_latitude != null) {
    return { lat: approx_latitude, lng: approx_longitude, coordsRevealed: false, coordsPrecision: "approximate" };
  }
  return { lat: null, lng: null, coordsRevealed: false, coordsPrecision: "hidden" };
}

/**
 * Apply privacy guard to a raw gem row for API serialisation.
 * Returns a safe public object — exact coords stripped according to sensitivity rules.
 * Coordinates NEVER appear when sensitivity = protected.
 */
export async function applyGemPrivacy(
  raw: any,
  db: SupabaseClient | null,
  caller: GemReader, // a GemViewer (gemViewer.ts) also sees the gems of the circles read for it; a plain id does not
  callerTripId?: string | null, opts: { adminView?: boolean } = {}, // adminView: the caller has already been checked as an administrator
): Promise<any> {
  const rows = await visibleGemPlaces(opts.adminView || gemVisibleTo(raw, caller) ? [raw] : [], db); // not for this caller: as if it did not exist
  return rows.length ? projectGemPrivacy(raw, db, gemReaderId(caller), callerTripId, opts.adminView) : null;
}

async function visibleGemPlaces(rows: any[], db: SupabaseClient | null): Promise<any[]> {
  const ids = [...new Set(rows.map(row => row.canonical_place_id).filter((id): id is string => typeof id === 'string' && id.length > 0))];
  if (!ids.length) return rows;
  const state = await readCanonicalPlaceVisibility(db, ids);
  if (!state.ok) throw new Error('Linked place visibility could not be checked');
  return rows.filter(row => !row.canonical_place_id || state.visibleIds.has(row.canonical_place_id));
}

async function projectGemPrivacy(raw: any, db: SupabaseClient | null, callerId: string | null, callerTripId?: string | null, adminView = false, saved?: ReadonlySet<string>): Promise<any> {
  const coords = await resolveGemCoords(
    raw,
    db,
    callerId,
    raw.submitted_by ?? null,
    callerTripId,
    saved,
  );

  const { latitude: _lat, longitude: _lng, approx_latitude: _alat, approx_longitude: _alng, geog: _geog, approx_geog: _ageog, visibility: _visibility, report_count: _reports, canonical_place_id: placeId, roam_gem_place_key: _placeKey, neighborhood, ...rest } = raw; // that and how often a gem was reported is for the administrators only, not for its author; `geog` is the exact point again, and a `select("*")` carries it

  return {
    ...rest,
    // The linked place is the exact point under another name: anybody may look a
    // place up by its id. So it goes where the exact point goes and nowhere else.
    // Whoever needs it inside the server reads the raw row.
    canonical_place_id: coords.coordsPrecision === "exact" ? placeId ?? null : null,
    // "Protected: name and city only" is what the submit form promises; whoever reviews the gem reads what was written.
    neighborhood: adminView || coords.coordsPrecision === "exact" || gemNeighborhoodShown(raw.sensitivity_level) ? neighborhood ?? null : null,
    lat: coords.lat,
    lng: coords.lng,
    coordsPrecision: coords.coordsPrecision,
    canShare: raw.status === "active" && gemVisibleTo(raw, null), // may an app offer to share it: only what everybody may see, so not a "My circle" gem
  };
}

/**
 * Which gems of a list the caller has saved, for the ones whose exact point waits for that: one read for the whole
 * list (ids in groups of 100, for the length of a request). What cannot be read counts as not saved, and is reported.
 */
async function savedAmong(rows: any[], db: SupabaseClient | null, callerId: string | null): Promise<ReadonlySet<string>> {
  const saved = new Set<string>();
  const ids = callerId && db ? [...new Set(rows.filter((r) => r.sensitivity_level === "reveal_after_save" && r.submitted_by !== callerId).map((r) => String(r.id)))] : [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db!.from("hidden_gem_saves").select("gem_id").eq("user_id", callerId!).in("gem_id", ids.slice(i, i + 100));
    if (error || !Array.isArray(data)) logger.warn({ err: error ?? undefined, gems: ids.length, callerId, code: "gem_coords_reveal_check_failed" }, "applyGemPrivacyBatch: hidden_gem_saves unreadable — withholding exact coords (fail-closed)");
    else for (const row of data) saved.add(String(row.gem_id));
  }
  return saved;
}

/**
 * Apply privacy guard to an array of gem rows in parallel.
 */
export async function applyGemPrivacyBatch(
  rows: any[],
  db: SupabaseClient | null,
  caller: GemReader,
  callerTripId?: string | null,
): Promise<any[]> {
  const visible = await visibleGemPlaces(rows.filter((row) => gemVisibleTo(row, caller)), db);
  const saved = await savedAmong(visible, db, gemReaderId(caller));
  return Promise.all(visible.map((r) => projectGemPrivacy(r, db, gemReaderId(caller), callerTripId, false, saved)));
}

/** The levels at which everybody may read the neighbourhood. Not protected, and not a level this code does not know. */
export const NEIGHBORHOOD_SHOWN_LEVELS: readonly string[] = ["public", "approximate", "reveal_after_save", "reveal_after_acceptance"];
const gemNeighborhoodShown = (level: unknown): boolean => NEIGHBORHOOD_SHOWN_LEVELS.includes(String(level));

/**
 * Narrow a hidden_gems query to one neighbourhood. A gem whose neighbourhood the
 * viewer may not read is left out: being in the answer would tell it.
 */
export function inNeighborhood<Q>(query: Q, neighborhood: string, viewerId: string | null | undefined): Q {
  return (query as any).ilike("neighborhood", neighborhood)
    .or(`sensitivity_level.in.(${NEIGHBORHOOD_SHOWN_LEVELS.join(",")})${ownGemArm(viewerId)}`);
}

/** May this viewer open the gem's page by its id: visible to them, and live unless it is their own. Blocks are asked separately. */
export function mayOpenGem(
  gem: { visibility?: string | null; submitted_by?: string | null; status?: string | null; moderation_status?: string | null } | null | undefined,
  viewer: GemReader,
): boolean {
  const viewerId = gemReaderId(viewer);
  return !!gem && gemVisibleTo(gem, viewer) && (gem.status === "active" || (!!viewerId && gem.submitted_by === viewerId));
}

/**
 * Check whether a gem should be included in Compass / LLM context.
 * Protected gems are NEVER passed to the LLM — not even their name or city.
 * Returns false for protected gems regardless of any other flag.
 */
export function isGemLlmSafe(sensitivityLevel: SensitivityLevel): boolean {
  return sensitivityLevel !== "protected";
}

// ── Gem IDENTITY disclosure (name + id), as distinct from coordinates ─────────

/** The minimum row shape needed to decide whether a gem may be NAMED to a viewer. */
export interface GemIdentityContext {
  id?: string | null;
  status?: string | null;
  sensitivity_level?: SensitivityLevel | string | null; visibility?: string | null; moderation_status?: string | null;
  submitted_by?: string | null;
}

/**
 * May this viewer be told that this gem EXISTS — its id and its name?
 *
 * This is the identity counterpart to `resolveGemCoords`, which only ever
 * decided COORDINATES. Naming a gem is its own disclosure: a surface that binds
 * a gem's name/id to an ordinary media item's canonical place de-anonymizes the
 * gem's location just as surely as handing out its latitude, because the place
 * is separately resolvable.
 *
 * The rule is not a new policy — it is the database's own, the `hidden_gems`
 * SELECT policy laid down in migration 0043:
 *
 *     hidden_gems_public_read: status = 'active' AND sensitivity_level = 'public'
 *
 * plus the owner bypass every gem surface already grants the submitter. Media
 * surfaces read through the SERVICE client, which bypasses RLS — so this
 * predicate is what puts the policy back. It matches CompassHiddenGemService's
 * `.eq("sensitivity_level", "public")` inclusion rule, so Compass and the media
 * surfaces agree on exactly one answer.
 *
 * FAIL CLOSED: an absent / unrecognised sensitivity, status or visibility discloses nothing. "Only me" discloses
 * nothing either, and "My circle" only to a GemViewer in that circle: for a plain id it is as closed as "Only me".
 */
export function mayDiscloseGemIdentity(
  gem: GemIdentityContext | null | undefined,
  viewer: GemReader,
): boolean {
  if (!gem) return false; const viewerId = gemReaderId(viewer);
  // Owner bypass — the submitter already knows their own gem. Not one they removed.
  if (viewerId && gem.submitted_by && gem.submitted_by === viewerId) return gemVisibleTo(gem, viewerId);
  // Anything but an ACTIVE gem of PUBLIC sensitivity that the viewer may see is undisclosable to everyone else. An
  // undetermined (null/undefined/garbage) value on either column lands here.
  return gem.status === "active" && gem.sensitivity_level === "public" && gemVisibleTo(gem, viewer);
}

// ── WHO may see a gem at all, and WHERE it is for that viewer ─────────────────
//
// `hidden_gems.visibility` is the submitter's own choice in the Add a Gem form:
// public, circle_only ("My circle") or private ("Only me"). Everybody sees a public
// gem and nobody but its submitter a private one. A circle_only gem is shown to its
// submitter and to the people in the submitter's circle (gemViewer.ts says who that is).
//
// CLOSED BY DEFAULT. A reader that passes a plain user id gets "public, or the
// viewer's own", which is also what roam_gem_ids (migration 4252) applies. To open
// circle_only gems it has to pass a GemViewer, which carries the circles read for
// that request. It does so only where the gem is shown to that one person: the gem
// lists and their page, their own saves, the map, search, their view of a trip's
// plan. A reader whose answer is seen by others (a chat card, a share page, the
// Wall, stamps, reviews), is given to a model, or tells about duplicates, stays with
// the plain id or with null.
//
// Membership opens the gem, not its place: `sensitivity_level` alone decides about
// the point, the neighbourhood and the linked place (resolveGemCoords, which knows
// no circles).
//
// Every reader takes the rule from here, twice: in the database query, so rows
// the viewer may not see never use up a row limit, and on the rows themselves.

/**
 * Is this gem public, the viewer's own, or (for a GemViewer) in a circle they belong
 * to? A gem its submitter removed is none of these (gemWithdrawal.ts): every reader selects `moderation_status` with `visibility`,
 * and src/test/hiddenGemPrivacyDoors.test.ts holds them to it.
 */
export function gemVisibleTo(
  gem: { visibility?: string | null; submitted_by?: string | null; moderation_status?: string | null } | null | undefined,
  viewer: GemReader,
): boolean {
  if (!gem || gemWithdrawn(gem)) return false;
  const viewerId = gemReaderId(viewer);
  return gem.visibility === "public" || (!!viewerId && gem.submitted_by === viewerId) || gemShownByCircle(gem, viewer);
}

/** Ids go into a PostgREST `.or()` text, whose grammar reads `, ( ) .` as structure. */
const OR_SAFE_ID = /^[A-Za-z0-9_-]+$/;
const ownGemArm = (viewerId: string | null | undefined): string =>
  viewerId && OR_SAFE_ID.test(viewerId) ? `,and(submitted_by.eq.${viewerId},or(${NOT_WITHDRAWN_FILTER}))` : "";

/** `gemVisibleTo` for a plain id as a PostgREST `.or()` filter. For a GemViewer: readVisibleGems. */
export function gemVisibleFilter(viewerId: string | null | undefined): string {
  return `visibility.eq.public${ownGemArm(viewerId)}`;
}

/** Narrow a hidden_gems query to `gemVisibleTo` for a plain id. A signed-out reader owns nothing, so for them it is one equality. */
export function onlyVisibleGems<Q>(query: Q, viewerId: string | null | undefined): Q {
  const q = query as any; // the PostgREST builder's own type is not worth restating here
  return ownGemArm(viewerId) ? q.or(gemVisibleFilter(viewerId)) : q.eq("visibility", "public");
}

/** `mayDiscloseGemIdentity` as a PostgREST `.or()` filter. */
export function gemIdentityFilter(viewerId: string | null | undefined): string {
  return `and(status.eq.active,visibility.eq.public,sensitivity_level.eq.public)${ownGemArm(viewerId)}`;
}

/** `mayOpenGem` for a plain id as a PostgREST `.or()` filter. */
export function openGemFilter(viewerId: string | null | undefined): string {
  return `and(status.eq.active,visibility.eq.public)${ownGemArm(viewerId)}`;
}

/** Owners named in one filter text. A uuid takes 37 characters, and the filter travels in the URL. */
const CIRCLES_PER_READ = 50;
/** What PostgREST gives at most for one read. */
const MAX_ROWS_PER_READ = 1000;
/** Reads of one answer that run at the same time. */
const PARALLEL_READS = 4;

/**
 * Read gems for a reader that may be in somebody's circle: `gemVisibleTo` in the
 * query, with a filter text that does not grow with the number of circles.
 *
 * A viewer in no circle makes one read with the filter of a plain id. The first 50
 * circles go into that same read, and every further 50 into one of their own, with
 * the same narrowing, order and limit. No gem matches two of them. `read` builds the
 * query and puts `visible` around it. `openOnly`: the rule of `mayOpenGem`, for a
 * query that does not ask for active gems itself.
 *
 * The rows of several reads are put into `order` and cut to `offset` and `limit`, so the
 * answer is the one a single read would have given. One failed read fails the answer.
 *
 * With a `limit`, `read` is told which rows to ask for (`page`). One read alone asks for
 * the page itself. Several each have to begin at the first row, because nobody knows how
 * many rows of the page are theirs. PostgREST gives at most 1000 rows and does not say
 * so, so a part that needs more is read on until it has them or ends.
 */
export async function readVisibleGems<T = any>(
  viewer: GemReader,
  read: (visible: <Q>(query: Q) => Q, reads: number, page: { from: number; to: number }) => PromiseLike<{ data: unknown; error: any }>,
  opts: { openOnly?: boolean; referencedTable?: string; order?: (a: T, b: T) => number; offset?: number; limit?: number } = {},
): Promise<{ data: T[]; error: null } | { data: null; error: any }> {
  const id = gemReaderId(viewer);
  const owners = typeof viewer === "object" && viewer?.id ? [...viewer.circles].filter((owner) => OR_SAFE_ID.test(owner)).sort() : [];
  const own = opts.openOnly ? openGemFilter(id) : gemVisibleFilter(id);
  const filters: string[] = [];
  for (let i = 0; i < owners.length; i += CIRCLES_PER_READ) {
    const submitters = `submitted_by.in.(${owners.slice(i, i + CIRCLES_PER_READ).join(",")})`;
    const circle = `and(visibility.eq.circle_only,${opts.openOnly ? "status.eq.active," : ""}or(${NOT_WITHDRAWN_FILTER}),${submitters})`;
    filters.push(i === 0 ? `${own},${circle}` : circle);
  }
  if (!filters.length) filters.push(own);
  const narrowed = (filter: string) => <Q>(query: Q): Q =>
    opts.referencedTable ? (query as any).or(filter, { referencedTable: opts.referencedTable })
      : filter === own && !opts.openOnly ? onlyVisibleGems(query, id) : (query as any).or(filter);
  const offset = opts.offset ?? 0, limit = opts.limit ?? MAX_ROWS_PER_READ;
  const part = async (filter: string): Promise<{ data: T[]; error: any }> => {
    const held: T[] = [];
    for (let need = offset + limit; ;) {
      const size = Math.min(MAX_ROWS_PER_READ, need - held.length);
      const answer = await read(narrowed(filter), filters.length, { from: held.length, to: held.length + size - 1 });
      if (answer.error) return { data: [], error: answer.error };
      const rows = (answer.data ?? []) as T[];
      held.push(...rows);
      if (opts.limit === undefined || rows.length < size || held.length >= need) return { data: held, error: null };
    }
  };
  if (filters.length === 1) {
    const { data, error } = await read(narrowed(filters[0]!), 1, { from: offset, to: offset + limit - 1 });
    return error ? { data: null, error } : { data: (data ?? []) as T[], error: null };
  }
  const rows: T[] = [];
  for (let i = 0; i < filters.length; i += PARALLEL_READS) {
    for (const answer of await Promise.all(filters.slice(i, i + PARALLEL_READS).map(part))) {
      if (answer.error) return { data: null, error: answer.error };
      rows.push(...answer.data);
    }
  }
  if (opts.order) rows.sort(opts.order);
  return { data: opts.limit === undefined ? rows.slice(offset) : rows.slice(offset, offset + limit), error: null };
}

/** `order` for readVisibleGems: the newest first, by one column. */
export const newestFirst = (column: string) => (a: any, b: any): number => {
  const [left, right] = [String(a?.[column] ?? ""), String(b?.[column] ?? "")];
  return left < right ? 1 : left > right ? -1 : 0;
};

/** Above this many ids the block list is applied to the rows only: the filter travels in the URL. */
const MAX_BLOCKED_IDS_IN_QUERY = 100;

/** Rows by a blocked submitter left out as a PostgREST `.or()` filter, or null when it cannot be one. */
export function notBlockedGemFilter(blockedIds: ReadonlySet<string> | null | undefined): string | null {
  const ids = [...(blockedIds ?? [])].filter((id) => OR_SAFE_ID.test(id));
  if (!ids.length || ids.length > MAX_BLOCKED_IDS_IN_QUERY) return null;
  return `submitted_by.is.null,submitted_by.not.in.(${ids.join(",")})`;
}

/**
 * The point of this gem that THIS viewer may see, for ranking and measuring.
 *
 * The same answer as `resolveGemCoords` without a trip, but without a read per
 * row, so a box, a radius, a distance and a score can all be decided from it. A
 * distance to any other point is that point in another form: three of them, or a
 * radius made smaller step by step, give it away.
 *
 * `savedGemIds`: the gems this viewer has saved, for reveal_after_save. Absent
 * means not known, and then the approximate point is used.
 *
 * A public or own gem without an exact point is measured from its approximate
 * one, which its viewer may see as well.
 */
export function gemPointFor(
  gem: {
    id?: string | null; sensitivity_level?: string | null; submitted_by?: string | null;
    latitude?: number | null; longitude?: number | null;
    approx_latitude?: number | null; approx_longitude?: number | null;
  },
  viewerId: string | null | undefined,
  savedGemIds?: ReadonlySet<string>,
): { lat: number; lng: number } | null {
  const point = (lat: number | null | undefined, lng: number | null | undefined) =>
    lat != null && lng != null ? { lat, lng } : null;
  const exact = point(gem.latitude, gem.longitude);
  const approximate = point(gem.approx_latitude, gem.approx_longitude);
  if (viewerId && gem.submitted_by === viewerId) return exact ?? approximate;
  switch (gem.sensitivity_level) {
    case "public":
      return exact ?? approximate;
    case "reveal_after_save":
      return gem.id && savedGemIds?.has(gem.id) ? exact : approximate;
    case "approximate":
    case "reveal_after_acceptance":
      return approximate;
    default: // protected, and any level this code does not know
      return null;
  }
}

// ── A "Trip Members Only" gem in a trip's plan ────────────────────────────────

export { GEM_PLAN_SOURCE, GEM_PLAN_SOURCE_BESIDE, GEM_PLAN_SOURCES } from "./gemPlanItems.js";

/**
 * Does this plan item show its gem to the people of the trip? Only for the level
 * that promises it ("Exact location only in trips where you add it to the plan
 * yourself"), only the gem submitter's own live item, and only for whoever the
 * scope of that item includes: a scope the submitter chose stays in force.
 *
 * `location_is_private` is not asked. Both gem writers store it as true, so that
 * the item names the place to nobody else, and for the submitter's own gem adding
 * it is the consent. It goes on deciding about the item, its address and its
 * coordinates (canSeePlanItemLocation), and about everybody else's item.
 */
export function gemSharedByItsSubmitter(
  access: PlanItemAccess, item: PlanRowLike, gem: { sensitivity_level?: string | null; submitted_by?: string | null },
): boolean {
  return gem.sensitivity_level === "reveal_after_acceptance" && !!gem.submitted_by && item.creator_id === gem.submitted_by
    && item.removed_at == null && planScopeAdmitsViewer(access, item);
}
