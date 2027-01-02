/**
 * HiddenGemVerificationService
 *
 * GPS proximity check-in + community/guide/admin verification events.
 * Anti-spoofing from LocationSafetyService is applied before granting credit.
 * Suspicious check-ins write a review event instead of upgrading the gem.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getUserTrustLevel, checkAndRecordSnapshot } from "../location/LocationSafetyService.js";
import { recordTrustEvent, TRUST_EVENT_TYPES } from "../trust/TrustEventService.js";
import { recomputeGuideAccuracy } from "./LocalGuideService.js";
import { logger as rootLogger } from "../../lib/logger.js"; import { gemPointFor, gemVisibleTo, resolveGemCoords, type GemCoordContext } from "./HiddenGemPrivacyGuard.js"; import { NOT_WITHDRAWN_FILTER } from "./gemWithdrawal.js"; import type { GemReader } from "./gemViewer.js"; import { derivedUuid } from "../memory/memoryIdentity.js";

const logger = rootLogger.child({ service: "HiddenGemVerificationService" });

const GPS_PROXIMITY_THRESHOLD_M = 200; // within 200 m → valid check-in
const COMMUNITY_CONFIRMATIONS_NEEDED = 5; // upgrades unverified → community

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface GpsCheckinResult {
  ok: boolean;
  visitId: string | null;
  distanceM: number | null;
  withinRange: boolean;
  trustLevel: string;
  isSuspicious: boolean;
  verificationUpgraded: boolean; /** An earlier request stored this visit: nothing was counted, and nothing follows from it. */ repeated?: true;
  error?: string;
}

/**
 * Record a GPS check-in attempt for a gem.
 * Applies anti-spoofing; returns suspicious = true and writes review event for fake GPS. The place is measured only for a caller who may see it exactly: the caller writes the position, so three distances (or "in range" asked step by step) give a hidden place away.
 */
export async function recordGpsCheckin(
  db: SupabaseClient,
  gemId: string,
  userId: string,
  userLat: number,
  userLng: number, tripId?: string | null, viewer: GemReader = userId, // with the circles the route has read (gemPageDoor)
): Promise<GpsCheckinResult> {
  // Load gem coords
  const { data: gem, error: gemErr } = await db
    .from("hidden_gems")
    .select("id, latitude, longitude, approx_latitude, approx_longitude, sensitivity_level, visibility, moderation_status, submitted_by, verification_level, status")
    .eq("id", gemId)
    .maybeSingle();

  if (gemErr || !gem || !gemVisibleTo(gem as any, viewer)) {
    return { ok: false, visitId: null, distanceM: null, withinRange: false, trustLevel: "unknown", isSuspicious: false, verificationUpgraded: false, error: "gem_not_found" };
  }
  if ((gem as any).status !== "active") {
    return { ok: false, visitId: null, distanceM: null, withinRange: false, trustLevel: "unknown", isSuspicious: false, verificationUpgraded: false, error: "gem_not_active" };
  }

  const shown = await resolveGemCoords(gem as unknown as GemCoordContext, db, userId, (gem as any).submitted_by ?? null, tripId); const mayMeasure = shown.coordsPrecision === "exact"; // approximate or hidden: refused below before anything is measured, checked or written, the same answer at every position. Not "too_far": that would be a statement about where the caller stands.
  const at = !mayMeasure ? null : shown.lat != null && shown.lng != null ? { lat: shown.lat, lng: shown.lng } : gemPointFor(gem as any, userId); if (!at) return { ok: false, visitId: null, distanceM: null, withinRange: false, trustLevel: "unknown", isSuspicious: false, verificationUpgraded: false, error: mayMeasure ? "place_unknown" : "place_not_exact" }; const gemLat = at.lat, gemLng = at.lng;

  let distanceM: number | null = null;
  let withinRange = false;
  if (gemLat != null && gemLng != null) {
    distanceM = Math.round(haversineM(userLat, userLng, gemLat, gemLng));
    withinRange = distanceM <= GPS_PROXIMITY_THRESHOLD_M;
  }

  // Anti-spoofing: (1) snapshot-based coordinate-jump / impossible-speed check at check-in time,
  // (2) historical trust-event review. Either flagging makes the check-in suspicious.
  const [snapshotCheck, userTrust] = await Promise.all([
    // The catch is fail-CLOSED for the same reason checkAndRecordSnapshot's own
    // read is: a plausibility check that could not run has not produced a clean
    // verdict, and `{ trusted: true }` here would have re-opened the hole the
    // service just closed one layer down.
    checkAndRecordSnapshot(db, userId, userLat, userLng).catch(
      () => ({ trusted: false, suspicionReason: "plausibility_check_unavailable" }),
    ),
    getUserTrustLevel(db, userId),
  ]);
  const isSuspicious = !snapshotCheck.trusted || userTrust !== "trusted";
  const trustLevel = isSuspicious ? "pending_review" : "gps_verified";

  // Record the visit (always — even suspicious, for audit trail). One that counts is stored once a day: visitToday, below.
  const today = withinRange && !isSuspicious ? await visitToday(db, gemId, userId) : {}; const { data: visitRow, error: visitErr } = today.visitId ? { data: { id: today.visitId }, error: null } : await db
    .from("hidden_gem_visits")
    .insert({
      ...(today.nextId ? { id: today.nextId } : {}), gem_id: gemId,
      user_id: userId,
      distance_m: distanceM,
      trust_level: trustLevel,
      is_suspicious: isSuspicious,
      latitude: userLat,
      longitude: userLng,
    })
    .select("id")
    .single();

  const sentTwice = Boolean(today.nextId) && visitErr?.code === "23505", repeated = Boolean(today.visitId) || sentTwice, visitId = sentTwice ? today.nextId! : visitErr ? null : (visitRow as any)?.id ?? null;

  if (!withinRange) {
    return { ok: false, visitId, distanceM, withinRange, trustLevel, isSuspicious, verificationUpgraded: false, error: "too_far" };
  }

  let verificationUpgraded = false;

  if (!isSuspicious) {
    // Feed GPS checkin into Trust Engine (fire-and-forget; flag-gated internally)
    void recordTrustEvent(db, {
      userId,
      eventType: "checkin_verified",
      category: "location_honesty",
      delta: 2,
      severity: "minor",
      sourceType: "hidden_gem",
      sourceId: gemId,
      dedupWindowHours: 24,
    });
    // Record GPS verification event (ignore duplicate constraint)
    {
      const { error: insError } = await db
        .from("hidden_gem_verifications")
        .insert({
          gem_id: gemId,
          user_id: userId,
          method: "gps_proximity",
          result: "approved",
          distance_m: distanceM,
        })
        .select("id")
        .single();
      if (insError && insError.code !== "23505") {
        logger.warn({ err: insError, gemId, userId }, "gps verification insert failed");
      }
    }

    // Check if gem should be upgraded to community level
    const currentLevel = (gem as any).verification_level;
    if (currentLevel === "unverified") {
      const { count } = await db
        .from("hidden_gem_verifications")
        .select("id", { count: "exact", head: true })
        .eq("gem_id", gemId)
        .eq("result", "approved");

      if ((count ?? 0) >= COMMUNITY_CONFIRMATIONS_NEEDED) {
        const { data: raised, error: refused } = await db
          .from("hidden_gems") // only from the level that was read: a guide or an administrator may have decided since
          .update({ verification_level: "community", updated_at: new Date().toISOString() })
          .eq("id", gemId).eq("verification_level", "unverified").select("id");
        if (refused) logger.warn({ err: refused, gemId }, "gem level could not be raised"); else verificationUpgraded = Array.isArray(raised) && raised.length > 0;
      }
    }

    // Increment visit_count — direct UPDATE, no RPC dependency (non-fatal counter drift)
    if (!repeated) {
      const { data: cur, error: readError } = await db.from("hidden_gems").select("visit_count").eq("id", gemId).maybeSingle();
      if (readError) {
        logger.warn({ err: readError, gemId }, "visit_count read failed (non-fatal)");
      } else {
        const next = ((cur as any)?.visit_count ?? 0) + 1;
        const { error: updError } = await db.from("hidden_gems").update({ visit_count: next }).eq("id", gemId);
        if (updError) logger.warn({ err: updError, gemId }, "visit_count update failed (non-fatal)");
      }
    }
  } else {
    // Write manual_review trust event
    {
      const { error: insError } = await db
        .from("hidden_gem_verifications")
        .insert({
          gem_id: gemId,
          user_id: userId,
          method: "gps_proximity",
          result: "suspicious",
          distance_m: distanceM,
          notes: "Flagged by anti-spoofing check",
        })
        .select("id")
        .single();
      if (insError && insError.code !== "23505") {
        logger.warn({ err: insError, gemId, userId }, "suspicious verification insert failed");
      }
    }
  }

  return { ok: true, visitId, distanceM, withinRange, trustLevel, isSuspicious, verificationUpgraded, ...(repeated ? { repeated: true as const } : {}) };
}

/** Guide or admin verification event. */
export async function recordGuideVerification(
  db: SupabaseClient,
  gemId: string,
  guideId: string,
  result: "approved" | "rejected",
  notes?: string,
): Promise<void> {
  // THE AUDIT ROW for a moderation decision. supabase-js resolves on a database
  // error, so this `catch` never fired for the failure that matters, and
  // `.single()` additionally resolves PGRST116 when the insert returns no row.
  // Both were invisible — and the gem's status flips below either way, so a
  // failed insert leaves a gem published or hidden with no record of WHO decided
  // it or WHY.
  //
  // The decision is NOT blocked on the audit row: refusing to moderate while
  // hidden_gem_verifications is unwritable would leave reported content live.
  // That ordering (record-then-act vs act-then-record) is a product call and is
  // in the lane report, not decided here. What changes here is that the hole is
  // now counted instead of silent, at ERROR — an unrecorded moderation decision
  // is not a warning.
  try {
    const { error: auditErr } = await db
      .from("hidden_gem_verifications")
      .insert({
        gem_id: gemId,
        user_id: guideId,
        method: "guide",
        result,
        notes: notes ?? null,
      })
      .select("id")
      .single();
    if (auditErr) {
      logger.error(
        { err: auditErr, gemId, guideId, result, code: "verification_audit_row_lost" },
        "recordGuideVerification: audit row NOT written — the gem's status still changes below",
      );
    }
  } catch (err) {
    logger.error(
      { err, gemId, guideId, result, code: "verification_audit_row_lost" },
      "recordGuideVerification: audit row insert threw",
    );
  }

  if (result === "approved") {
    await db
      .from("hidden_gems")
      .update({
        verification_level: "guide",
        guide_verified_by: guideId,
        status: "active",
        updated_at: new Date().toISOString(),
      })
      .eq("id", gemId);

    // Feed guide verification into Trust Engine (fire-and-forget; flag-gated internally)
    // This credits the guide who DID the verification work.
    void recordTrustEvent(db, {
      userId: guideId,
      eventType: "gem_verified_by_guide",
      // Read from the vocabulary rather than restated. These three fields said
      // delta 5 while TRUST_EVENT_TYPES declared 4 — the one place the
      // declaration was actively FALSE, found by check:trust-event-vocabulary.
      // The declaration was corrected to 5 (what the system does), and reading
      // it here is what stops the two drifting apart again.
      category: TRUST_EVENT_TYPES.GEM_VERIFIED_BY_GUIDE.category,
      delta: TRUST_EVENT_TYPES.GEM_VERIFIED_BY_GUIDE.delta,
      severity: TRUST_EVENT_TYPES.GEM_VERIFIED_BY_GUIDE.severity,
      sourceType: "hidden_gem",
      sourceId: gemId,
      dedupWindowHours: 24,
    });

    // …and this credits the AUTHOR for producing intelligence that survived
    // verification. Previously only the verifier earned anything, so the trust
    // system rewarded checking other people's contributions but not making
    // good ones — the earn side of "gain or lose by trusted intelligence" was
    // missing for the person who actually supplied the intelligence.
    //
    // Keyed on the gem id with a one-year dedup window so a gem can only ever
    // pay its author once, no matter how many times it is re-verified.
    try {
      const { data: gem } = await db
        .from("hidden_gems")
        .select("submitted_by")
        .eq("id", gemId)
        .maybeSingle();
      const authorId = (gem as any)?.submitted_by ?? null;
      if (authorId && authorId !== guideId) {
        const t = TRUST_EVENT_TYPES.GEM_VERIFIED_BY_GUIDE;
        void recordTrustEvent(db, {
          userId: authorId,
          eventType: "gem_verified_by_guide_author",
          category: t.category,
          delta: t.delta,
          severity: t.severity,
          sourceType: "hidden_gem",
          sourceId: gemId,
          dedupWindowHours: 24 * 365,
          metadata: { gemId, verifiedBy: guideId },
        }).catch(() => {/* non-fatal */});
        // Derived accuracy now counts this gem as verified.
        void recomputeGuideAccuracy(db, authorId).catch(() => {/* non-fatal */});
      }
    } catch { /* non-fatal — verification itself has already succeeded */ }
  }
}

/**
 * Admin final verification.
 *
 * Returns false when no gem has this id, or when it was merged into another; throws when the status write is
 * refused. The status UPDATE used to be unchecked, so a failed approval
 * answered the admin `{ ok: true }` and the gem stayed pending (testing-mode
 * WP-21 — the admin gem-review screen reports what this returns).
 */
export async function recordAdminVerification(
  db: SupabaseClient,
  gemId: string,
  adminId: string,
  result: "approved" | "rejected" | "hidden",
  notes?: string,
): Promise<boolean> {
  // It lives on in another gem, and the list was from before that. Asked again in the write below: this only keeps a
  // decision that is not carried out off the record.
  const { data: listed, error: listedErr } = await db.from("hidden_gems").select("status").eq("id", gemId).maybeSingle();
  if (listedErr) throw listedErr;
  if ((listed as { status?: string } | null)?.status === "merged") return false;

  // Same audit row, same reasoning as recordGuideVerification above.
  try {
    const { error: auditErr } = await db
      .from("hidden_gem_verifications")
      .insert({
        gem_id: gemId,
        user_id: adminId,
        method: "admin",
        result: result === "hidden" ? "rejected" : result,
        notes: notes ?? null,
      })
      .select("id")
      .single();
    if (auditErr) {
      logger.error(
        { err: auditErr, gemId, adminId, result, code: "verification_audit_row_lost" },
        "recordAdminVerification: audit row NOT written — the gem's status still changes below",
      );
    }
  } catch (err) {
    logger.error(
      { err, gemId, adminId, result, code: "verification_audit_row_lost" },
      "recordAdminVerification: audit row insert threw",
    );
  }

  const newStatus = result === "approved" ? "active" : result === "hidden" ? "hidden" : "hidden";
  const newVerificationLevel = result === "approved" ? "admin" : undefined;

  const patch: Record<string, unknown> = {
    status: newStatus,
    updated_at: new Date().toISOString(),
  };
  if (newVerificationLevel) patch.verification_level = newVerificationLevel;

  const { data: updated, error: updErr } = await db
    .from("hidden_gems")
    .update(patch)
    .eq("id", gemId).neq("status", "merged").or(NOT_WITHDRAWN_FILTER) // one its submitter removed is not there to decide about
    .select("id")
    .maybeSingle();
  if (updErr) throw updErr;
  return Boolean(updated);
}

// ── One visit a day ──────────────────────────────────────────────────────────

/** As long as the trust credit of a check-in is given once ("checkin_verified" above). */
const ONE_VISIT_HOURS = 24;

/**
 * The visit of this person at this gem that still counts for today, or the id under which a new one is stored. A second
 * tap, or the same request again after a lost answer, is answered with the first visit. The id follows from the visit
 * before it, so of two requests at the same moment the primary key lets one store it. Neither: it could not be read, and
 * the check-in goes on as a new one.
 */
async function visitToday(db: SupabaseClient, gemId: string, userId: string): Promise<{ visitId?: string; nextId?: string }> {
  const { data, error } = await db.from("hidden_gem_visits").select("id, visited_at")
    .eq("gem_id", gemId).eq("user_id", userId).eq("is_suspicious", false).lte("distance_m", GPS_PROXIMITY_THRESHOLD_M)
    .order("visited_at", { ascending: false }).limit(1);
  if (error || !Array.isArray(data)) { logger.warn({ err: error, gemId }, "earlier visits could not be read"); return {}; }
  const before = data[0] as { id: string; visited_at: string } | undefined;
  if (before && Date.now() - new Date(before.visited_at).getTime() < ONE_VISIT_HOURS * 3_600_000) return { visitId: before.id };
  return { nextId: derivedUuid("hidden-gem-visit-v1", JSON.stringify([gemId.toLowerCase(), userId.toLowerCase(), before?.id ?? null])) };
}
