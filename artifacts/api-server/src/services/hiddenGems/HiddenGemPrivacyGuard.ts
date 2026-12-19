/**
 * HiddenGemPrivacyGuard
 *
 * Single choke point for coordinate disclosure.
 * Rules by sensitivity_level:
 *   public              → full exact coords returned
 *   approximate         → approx_lat/lng centroid only (neighbourhood level)
 *   reveal_after_save   → exact coords only if caller has a hidden_gem_saves row
 *   reveal_after_acceptance → exact coords only if caller is an accepted trip member
 *   protected           → coords NEVER returned publicly (null always)
 *
 * Called by every route and service before serialising gem data.
 * Coordinates are NEVER passed to the LLM or Telegraph for protected gems.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { canSeePlanItemLocation, PLAN_ITEM_PRIVACY_COLUMNS } from "../../domain/trips/policies/privateAnchorAccess.js";
import { planItemAccessFor } from "../../server/trips/privateAnchorShares.js";
import { readCanonicalPlaceVisibility } from '../../lib/places/placeGovernance.js';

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
 */
export async function resolveGemCoords(
  gem: GemCoordContext,
  db: SupabaseClient | null,
  callerId: string | null,
  submitterId: string | null,
  callerTripId?: string | null,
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
      const { data: saveRow, error: saveErr } = await db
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
      if (!callerId || !db || !callerTripId) break;
      // Dual check: caller must be an accepted trip member AND the gem must be
      // explicitly linked to that specific trip via trip_plan_items.
      // Without the gem↔trip binding check, any accepted trip membership would
      // reveal coordinates — a caller-controlled over-disclosure vector.
      // Both reads bind their error for the same reason as reveal_after_save:
      // a failed read resolves as `null`, which reads as "not a member" /
      // "not linked to this trip". The refusal is correct — an unverifiable
      // claim must not unlock exact coordinates — but it must not be silent,
      // because it is otherwise identical to a caller who simply is not
      // entitled.
      const [
        { data: memberRow, error: memberErr },
        { data: planRows, error: planErr },
      ] = await Promise.all([
        db
          .from("trip_members")
          .select("user_id")
          .eq("trip_id", callerTripId)
          .eq("user_id", callerId)
          .eq("status", "accepted")
          .maybeSingle(),
        db
          .from("trip_plan_items")
          .select("id, removed_at, creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`)
          .eq("trip_id", callerTripId)
          .eq("source_type", "hidden_gem")
          .eq("source_id", gem.id),
      ]);
      if (memberErr || planErr) {
        logger.warn(
          {
            err: memberErr ?? planErr, memberErr, planErr,
            gemId: gem.id, callerId, callerTripId,
            code: "gem_coords_reveal_check_failed",
          },
          "resolveGemCoords: trip membership/link unreadable — withholding exact coords (fail-closed)",
        );
      }
      // census-trips §81: a link made by ANOTHER member's private plan item is
      // that member's location — the gem is the place. It unlocks nothing for
      // the caller unless they could see that item (own, public, or a grant
      // still true). An unreadable grant list leaves only own and public links.
      const links = memberRow && !planErr ? ((planRows ?? []) as Array<{ id: string; creator_id?: string | null; location_is_private?: boolean | null; removed_at?: string | null }>) : [];
      const linkAccess = links.length ? await planItemAccessFor(db, callerTripId, callerId) : null;
      const planRow = linkAccess ? links.find((r) => canSeePlanItemLocation(linkAccess, r)) : undefined;
      if (memberRow && planRow) {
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
  callerId: string | null,
  callerTripId?: string | null,
): Promise<any> {
  const rows = await visibleGemPlaces([raw], db);
  return rows.length ? projectGemPrivacy(raw, db, callerId, callerTripId) : null;
}

async function visibleGemPlaces(rows: any[], db: SupabaseClient | null): Promise<any[]> {
  const ids = [...new Set(rows.map(row => row.canonical_place_id).filter((id): id is string => typeof id === 'string' && id.length > 0))];
  if (!ids.length) return rows;
  const state = await readCanonicalPlaceVisibility(db, ids);
  if (!state.ok) throw new Error('Linked place visibility could not be checked');
  return rows.filter(row => !row.canonical_place_id || state.visibleIds.has(row.canonical_place_id));
}

async function projectGemPrivacy(raw: any, db: SupabaseClient | null, callerId: string | null, callerTripId?: string | null): Promise<any> {
  const coords = await resolveGemCoords(
    raw,
    db,
    callerId,
    raw.submitted_by ?? null,
    callerTripId,
  );

  const { latitude: _lat, longitude: _lng, approx_latitude: _alat, approx_longitude: _alng, report_count: _reports, ...rest } = raw; // that and how often a gem was reported is for the administrators only, not for its author

  return {
    ...rest,
    lat: coords.lat,
    lng: coords.lng,
    coordsPrecision: coords.coordsPrecision,
  };
}

/**
 * Apply privacy guard to an array of gem rows in parallel.
 */
export async function applyGemPrivacyBatch(
  rows: any[],
  db: SupabaseClient | null,
  callerId: string | null,
  callerTripId?: string | null,
): Promise<any[]> {
  const visible = await visibleGemPlaces(rows, db);
  return Promise.all(visible.map((r) => projectGemPrivacy(r, db, callerId, callerTripId)));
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
  sensitivity_level?: SensitivityLevel | string | null;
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
 * FAIL CLOSED: an absent / unrecognised sensitivity or status discloses nothing.
 */
export function mayDiscloseGemIdentity(
  gem: GemIdentityContext | null | undefined,
  viewerId: string | null,
): boolean {
  if (!gem) return false;
  // Owner bypass — the submitter already knows their own gem.
  if (viewerId && gem.submitted_by && gem.submitted_by === viewerId) return true;
  // Anything but an ACTIVE, PUBLIC gem is undisclosable to everyone else. An
  // undetermined (null/undefined/garbage) value on either column lands here.
  return gem.status === "active" && gem.sensitivity_level === "public";
}
