/**
 * UnifiedStampService — Stamp Wave (legacy unification, read-layer).
 *
 * Portava has two live stamp systems that count separately by design:
 *   v1  passport_stamps  — GPS / location stamps (the passport screen's count)
 *   v2  user_stamps      — achievements, rarity, catalog art (the Stamps tab)
 *
 * This service presents both as ONE deduplicated collection for reads, so a
 * user's passport can show a single coherent stamp count/list. It is strictly
 * READ-ONLY and additive:
 *   - No writes. No data migration. Both write paths stay exactly as they are.
 *   - Distinct achievements can share a destination and its artwork.
 *   - Cross-system key: catalog_id when present (reconcile backfills it on BOTH
 *     tables), else normalized (stamp_type | country | city). When a place
 *     exists in both systems, the richer v2 row wins (it carries rarity + art).
 *   - Defensive: either table missing / column drift → that source contributes
 *     nothing rather than throwing. Never crashes a passport read.
 *
 * Consumers gate on `stamp_unified_view_enabled`; when off, legacy per-system
 * counts remain authoritative.
 */

import {
  isVisible,
  isVisibleV2,
  type CallerContext,
  type VisibilityTier,
  type StampV2VisibilityTier,
} from "./PassportPrivacyGuard.js"; import { achievementVerification, readStampPresenceView, withPresencePlaces, type StampAudience } from "./stampPresenceView.js";

export const UNIFIED_FLAG = "stamp_unified_view_enabled";

/** Which live table a unified stamp was read from (storage origin, not provenance). */
export type UnifiedStampSource = "v1_gps" | "v2_achievement";

/**
 * TABLE 16 — canonical server-side stamp provenance. This is the PROVENANCE
 * (where a stamp legitimately came from), distinct from the storage origin
 * (`UnifiedStampSource`). It is derived on read from the live `source_type`
 * columns and never trusts a self-editable profile field (§12).
 */
export type StampSource =
  | "self_reported"
  | "system_observed"
  | "trip_derived"
  | "event_verified"
  | "contribution_earned"
  | "buddy_derived"
  | "partner_verified"
  | "admin_issued";

/**
 * TABLE 16 — the platform's trust assertion on a stamp. §12: a self-reported or
 * decorative stamp must NEVER visually impersonate a verified one, so this is
 * derived from canonical provenance (verification_level / award path), not from
 * an editable field.
 */
export type StampVerification = "decorative" | "reported" | "verified";

export interface UnifiedStamp {
  source: UnifiedStampSource;
  /** TABLE 16 provenance, derived server-side from the live source_type. */
  stampSource: StampSource;
  /** TABLE 16 verification assertion, derived from provenance (§12). */
  verification: StampVerification;
  /**
   * The owner's PER-STAMP visibility, read verbatim from the live row so every
   * consumer can gate on it. The two systems use different tier vocabularies —
   * v1 `passport_stamps.visibility` is public|circle_only|trip_crew|private and
   * v2 `user_stamps.visibility` is public|friends_only|private — so the tier is
   * carried alongside `source` and interpreted with the matching
   * PassportPrivacyGuard predicate. `null` when the row carries no tier at all;
   * consumers must treat that (and any unknown label) as NOT public.
   */
  visibility: string | null;
  /** v2 user_stamps.id when source is v2; null for v1 GPS rows. */
  userStampId: string | null;
  /** v2 user_stamps.stamp_definition_id; null for v1 GPS rows. */
  definitionId: string | null;
  catalogId: string | null;
  stampType: string | null;
  city: string | null;
  country: string | null;
  earnedAt: string | null;
  /** v2 only: definition-derived. */
  name: string | null;
  rarity: string | null;
  artworkUrl: string | null; /** H4 (v2 only): false when this is a presence stamp whose occurrence evidence does not hold (stampPresenceView.ts). */ presenceClaimHolds?: boolean;
}

/**
 * Map a live `source_type` string onto the TABLE 16 StampSource enum. The raw
 * values are the award-provenance strings the write paths actually use
 * (StampAwardEngine: trips/posts/events/admin/moderation/system/recalculate/
 * safe_return/rent_buddy; PassportStampService GPS: system/passport/checkin/
 * gps/crew). Unknown/absent → system_observed (a platform-awarded stamp with no
 * more specific provenance), EXCEPT explicit self markers → self_reported.
 */
export function mapStampSource(raw: string | null | undefined): StampSource {
  switch (norm(raw)) {
    case "trips":       return "trip_derived";
    case "events":      return "event_verified";
    case "posts":       return "contribution_earned";
    case "rent_buddy":
    case "buddy":       return "buddy_derived";
    case "admin":
    case "moderation":  return "admin_issued";
    case "partner":
    case "partner_verified": return "partner_verified";
    case "self":
    case "self_reported":
    case "profile":
    case "manual":
    case "manual_memory":
    case "user":        return "self_reported";
    default:            return "system_observed";
  }
}

/**
 * §12 verification assertion for a v1 passport_stamps row. The live table forces
 * a self-inserted stamp to verification_level='unverified' (migration 2149 RLS),
 * so an unverified/absent level is a reported claim — never "verified". The
 * platform-set levels (verified/gps/checkin/crew/safe_return/admin/community) are
 * canonical travel facts → verified.
 */
export function verificationFromLevel(level: string | null | undefined): StampVerification {
  switch (norm(level)) {
    case "verified":
    case "gps":
    case "checkin":
    case "crew":
    case "safe_return":
    case "admin":
    case "community":
      return "verified";
    case "decorative":
      return "decorative";
    default:
      // 'unverified' (self-inserted default) and any unknown level: a claim, not
      // a verified fact. Presented as "reported" so it can never impersonate a
      // verified stamp (§12).
      return "reported";
  }
}

function norm(s: unknown): string {
  return typeof s === "string" ? s.trim().toLowerCase() : "";
}

/**
 * Dedup key: catalog link first, else the place tuple, else (for location-less
 * v2 rows) the stamp definition.
 *
 * Location-less v2 stamps (badges / social / safety achievements: city and
 * country both null, catalog_id not yet backfilled) previously all collapsed
 * into one `loc:{type}||` key, so distinct achievements vanished from the
 * unified view. Keying them per definition keeps distinct definitions apart
 * while still collapsing repeat awards of the SAME definition — which matches
 * the catalog semantics: every award of a location-less definition resolves to
 * the single "definition:{slug}" catalog entry (StampAwardEngine →
 * resolveOrEnqueueForDefinition), so once catalog_id is backfilled the `cat:`
 * key would dedup them identically.
 */
function dedupKey(s: { catalogId: string | null; stampType: string | null; country: string | null; city: string | null; definitionId?: string | null }): string {
  if (s.catalogId) return `cat:${s.catalogId}`;
  const country = norm(s.country);
  const city = norm(s.city);
  if (!country && !city && s.definitionId) return `def:${s.definitionId}`;
  return `loc:${norm(s.stampType)}|${country}|${city}`;
}

function pickDate(row: any): string | null {
  return row.earned_at ?? row.awarded_at ?? row.unlocked_at ?? row.created_at ?? null;
}

/**
 * One half of the unified read, plus whether that half could be read AT ALL.
 *
 * `stamps: []` used to be the answer to both "this traveller has none" and
 * "the table could not be read". supabase-js RESOLVES on a database error, so
 * neither the caller's `try/catch` nor an exception could tell them apart, and
 * the passport rendered a failed read as a truthful claim that a person has
 * earned nothing. `readFailed` is the only carrier of the difference.
 */
interface HalfRead {
  stamps: UnifiedStamp[];
  readFailed: boolean; /** H4 (wave 5): v2 rows whose place was withheld — they are no evidence of a place, so they dedupe by their own id, never against a GPS stamp. */ withheld?: Set<string>;
}

/** Read v2 achievement stamps (non-revoked), with definition + composited art. */
async function readV2(sc: any, userId: string, includeArtwork: boolean, audience?: StampAudience): Promise<HalfRead> {
  try {
    const { data, error } = await sc
      .from("user_stamps")
      .select(
        "id, user_id, stamp_definition_id, source_type, source_id, city, country, earned_at, is_revoked, visibility, catalog_id, " +
        "stamp_definitions(slug, name, rarity, stamp_type)",
      )
      .eq("user_id", userId)
      .eq("is_revoked", false);
    if (error || !Array.isArray(data)) return { stamps: [], readFailed: true };

    const view = await readStampPresenceView(sc, data as any[], undefined, audience); const rows = withPresencePlaces(view, data as any[], ["city", "country"]); // H4: a v2 stamp's place only with occurrence evidence
    // Resolve composited artwork for the catalog ids in one batch.
    const catalogIds = [...new Set(rows.map((r) => r.catalog_id).filter((x): x is string => typeof x === "string"))];
    // A count or yearbook still needs the place scope for privacy and deduplication.
    const artMap = await readArtwork(sc, catalogIds, includeArtwork);
    for (const r of rows) if (!view.mayShowPlace(r) && typeof r.catalog_id === "string" && artMap.placeScoped?.has(r.catalog_id)) r.catalog_id = null; // H4: no place-scoped art for a withheld place

    return { readFailed: false, withheld: new Set(rows.filter((r) => !view.mayShowPlace(r)).map((r) => String(r.id))), stamps: rows.map((r) => ({
      source: "v2_achievement" as const,
      stampSource: mapStampSource(r.source_type),
      verification: achievementVerification(r, view),
      // v2 tier vocabulary (public|friends_only|private). Absent → null, which
      // every consumer treats as not-public.
      visibility: typeof r.visibility === "string" ? r.visibility : null,
      userStampId: r.id ?? null,
      definitionId: r.stamp_definition_id ?? null,
      catalogId: r.catalog_id ?? null,
      stampType: r.stamp_definitions?.stamp_type ?? null,
      city: r.city ?? null,
      country: r.country ?? null,
      earnedAt: pickDate(r),
      name: r.stamp_definitions?.name ?? null,
      rarity: r.stamp_definitions?.rarity ?? null,
      artworkUrl: r.catalog_id ? (artMap.get(r.catalog_id) ?? null) : null, presenceClaimHolds: view.presenceClaimHolds(r),
    })) };
  } catch {
    // A PostgREST failure RESOLVES; reaching here means a genuine throw
    // (transport abort, bad client). Either way we did not see the shelf.
    return { stamps: [], readFailed: true };
  }
}

/** Read v1 GPS stamps. Tolerates schema drift (locked column, date column). */
async function readV1(sc: any, userId: string): Promise<HalfRead> {
  try {
    const { data, error } = await sc
      .from("passport_stamps")
      .select("*")
      .eq("user_id", userId);
    if (error || !Array.isArray(data)) return { stamps: [], readFailed: true };
    return { readFailed: false, stamps: (data as any[])
      .filter((r) => r.locked !== true) // live table has a `locked` flag; skip locked
      .map((r) => ({
        source: "v1_gps" as const,
        // v1 carries a real, platform-controlled verification_level and
        // source_type (both un-forgeable by the owner, migration 2149) — read
        // them verbatim so a self-inserted 'unverified' stamp can never appear
        // as verified (§12).
        stampSource: mapStampSource(r.source_type),
        verification: verificationFromLevel(r.verification_level),
        // v1 tier vocabulary (public|circle_only|trip_crew|private). Absent →
        // null, which every consumer treats as not-public.
        visibility: typeof r.visibility === "string" ? r.visibility : null,
        userStampId: null,
        definitionId: null,
        catalogId: r.catalog_id ?? null,
        stampType: r.stamp_type ?? null,
        city: r.city ?? null,
        country: r.country ?? null,
        earnedAt: pickDate(r),
        name: null,
        rarity: null,
        artworkUrl: null,
      })) };
  } catch {
    return { stamps: [], readFailed: true };
  }
}

/** Batch-resolve composited artwork (active version public_url) by catalog id. */
async function readArtwork(sc: any, catalogIds: string[], includeArtwork: boolean): Promise<Map<string, string | null> & { placeScoped?: Set<string> }> {
  const map: Map<string, string | null> & { placeScoped?: Set<string> } = Object.assign(new Map<string, string | null>(), { placeScoped: new Set<string>() });
  if (catalogIds.length === 0) return map;
  try {
    const { data, error } = await sc
      .from("universal_stamp_catalog")
      // FK CONSTRAINT NAME, not the column name. PostgREST cannot resolve the
      // `!active_version_id` column hint on this relationship — it returns null
      // for every catalog row rather than erroring, so composited artwork was
      // silently absent from every unified-stamp consumer (the §29 passport
      // projection, the yearbook and GET /api/stamps/me's unified view).
      // routes/stamps.ts:911 and routes/passport.ts:1019 already carry the same
      // fix and the same warning; this was the last site still on the dead hint.
      // Guarded by stampArtworkFkHint.test.ts.
      .select(includeArtwork
        ? "id, city, country, stamp_artwork_versions!fk_catalog_active_version(public_url)"
        : "id, city, country")
      .in("id", catalogIds)
      .eq("status", "approved");
    if (error || !Array.isArray(data)) return map;
    for (const row of data as any[]) {
      if (includeArtwork) map.set(row.id, row.stamp_artwork_versions?.public_url ?? null);
      if (row.city || row.country) map.placeScoped!.add(row.id);
    }
  } catch {
    // ignore — art is optional
  }
  return map;
}

export interface UnifiedStampResult {
  stamps: UnifiedStamp[];
  count: number;
  /** Breakdown for observability / debugging. */
  breakdown: { v2: number; v1: number; deduped: number };
  /**
   * TRUE when EITHER half of the unified read failed, so `stamps` / `count` are
   * a floor rather than a total.
   *
   * A passport is a CLAIM ABOUT A PERSON. "You have no stamps" and "we could
   * not read the stamp tables" are different statements and only one of them is
   * about the traveller; rendering the second as the first is false, not
   * degraded. Callers that present a count to a human must consult this.
   */
  readFailed: boolean;
}

/**
 * Merge v1 + v2 into one deduplicated collection. v2 (richer) wins ties.
 * Sorted newest-first by earnedAt. `audience`: for whom, when not for the owner.
 */
export async function buildUnifiedStamps(
  sc: any, userId: string, { includeArtwork = true, shownTo }: Partial<StampAudience> & { includeArtwork?: boolean } = {},
): Promise<UnifiedStampResult> {
  const audience = shownTo === undefined ? undefined : { shownTo };
  const [v2r, v1r] = await Promise.all([readV2(sc, userId, includeArtwork, audience), readV1(sc, userId)]);
  const v2 = v2r.stamps;
  const v1 = v1r.stamps;

  const byKey = new Map<string, UnifiedStamp>();
  // One trip can award several achievements that use the same artwork.
  // Use the place key to suppress a duplicate legacy GPS stamp, but keep
  // distinct definitions on that trip. A withheld place matches no GPS row.
  const covered = new Set<string>();
  for (const s of v2) {
    const key = v2r.withheld?.has(String(s.userStampId)) && !s.catalogId
      ? `v2:${s.userStampId}` : dedupKey(s);
    covered.add(key);
    const achievement = JSON.stringify([key, s.definitionId ?? s.userStampId]);
    const previous = byKey.get(achievement);
    if (!previous || (s.earnedAt ?? "") > (previous.earnedAt ?? "")) byKey.set(achievement, s);
  }
  let dedupedFromV1 = 0;
  for (const s of v1) {
    const k = dedupKey(s);
    if (covered.has(k) || byKey.has(k)) { dedupedFromV1++; continue; }
    byKey.set(k, s);
  }

  const stamps = [...byKey.values()].sort((a, b) => {
    const ta = a.earnedAt ? Date.parse(a.earnedAt) : 0;
    const tb = b.earnedAt ? Date.parse(b.earnedAt) : 0;
    return tb - ta;
  });

  return {
    stamps,
    count: stamps.length,
    breakdown: { v2: v2.length, v1: v1.length, deduped: dedupedFromV1 },
    // EITHER half failing makes the total a floor, not a count.
    readFailed: v2r.readFailed || v1r.readFailed,
  };
}

/**
 * Per-stamp visibility gate for a unified stamp (§22).
 *
 * The owner's per-row tier is authoritative and is applied with the predicate
 * that matches the row's own vocabulary — `isVisible` for a v1 `passport_stamps`
 * row (public|circle_only|trip_crew|private), `isVisibleV2` for a v2
 * `user_stamps` row (public|friends_only|private). Both predicates already fail
 * CLOSED on a label they do not recognise; an absent tier is likewise refused
 * here rather than defaulted to public.
 */
export function isUnifiedStampVisible(stamp: UnifiedStamp, callerCtx: CallerContext): boolean {
  if (callerCtx === "owner") return true; if (stamp.presenceClaimHolds === false) return false; // H4: an unevidenced presence claim is not shown to someone else (stampPresenceView.ts)
  const tier = norm(stamp.visibility);
  if (!tier) return false; // absent tier → fail closed
  return stamp.source === "v2_achievement"
    ? isVisibleV2(tier as StampV2VisibilityTier, callerCtx)
    : isVisible(tier as VisibilityTier, callerCtx);
}

/** Filter a unified stamp collection by the owner's per-stamp visibility. */
export function filterUnifiedStamps(stamps: UnifiedStamp[], callerCtx: CallerContext): UnifiedStamp[] {
  return stamps.filter((s) => isUnifiedStampVisible(s, callerCtx));
}

/** Convenience: just the unified count (for passport stat). */
export async function getUnifiedStampCount(sc: any, userId: string): Promise<number> {
  const { count } = await buildUnifiedStamps(sc, userId, { includeArtwork: false });
  return count;
}

/** Read the unification flag. Fail-closed to false (legacy counts stay authoritative). */
export async function unifiedViewEnabled(sc: any): Promise<boolean> {
  try {
    const { data, error } = await sc
      .from("feature_flags")
      .select("enabled")
      .eq("flag", UNIFIED_FLAG)
      .maybeSingle();
    if (error) return false;
    return (data as any)?.enabled === true;
  } catch {
    return false;
  }
}
