import { recoverDeletedAccount, recoveryRefusalMessage } from '../services/accountDeletion/AccountRecoveryService.js';
/**
 * Admin geo controls
 *
 * Role-gated routes (profiles.role = 'admin' required).
 *
 * Geo zones  (geo_zones table — migration 0034):
 *   GET    /admin/geo-zones          — list
 *   POST   /admin/geo-zones          — create
 *   GET    /admin/geo-zones/:id      — single
 *   PATCH  /admin/geo-zones/:id      — update fields
 *   DELETE /admin/geo-zones/:id      — delete
 *
 * Suspicious GPS review  (location_trust_events — migration 0033):
 *   GET  /admin/suspicious-gps           — unreviewed events
 *   POST /admin/suspicious-gps/:id/resolve — mark reviewed
 *
 * Venue moderation  (discovery_places — migration 0029):
 *   GET  /admin/venues/pending        — provisional community places
 *   POST /admin/venues/:id/moderate   — approve (→ verified) or reject (→ blocked)
 */
import { commitSourceReview, readSourceReview, publishVisitReview } from "../lib/masterRanking/publish.js";
import { Router, type Response } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sendError } from "../lib/http"; import { isOwnStoredFile } from "../lib/mediaPathOwnership.js";
import {
  tripKernelClient,
  readCommandEnvelope,
  executeTripCommand,
  sendKernelRejection,
  setTripVersionHeader,
} from "../domain/trips/commands/tripKernel.js";
import { logger } from "../lib/logger";
import { clearReminderDedup } from "../server/trips/projectionWorkers/tripReminderScheduler";
import { invalidateCompassHomeCache } from "./compassHome.js";
import { executeAccountDeletion, reconcileAccountDeletion } from "../services/accountDeletion/AccountDeletionService.js"; import { erasureHoldRefusal, RECOVERY_CLOSED } from "../services/accountDeletion/erasureHolds.js"; import { receiptMarks } from "../services/accountDeletion/openReceipts.js"; import { releaseInterruptedDeletion, releaseReady } from "../services/accountDeletion/interruptedRelease.js"; import { accountDeletionEnabled } from "../services/accountDeletion/deletionSwitch.js";
import { runSchemaDriftCheck, getCachedSchemaDriftResult } from "../lib/schemaDriftCheck";
import { logAdminAccess, accessReason } from "../lib/adminAudit.js";
import { resolveStoragePath } from "../lib/storagePath.js";
import { draftColumns, POST_REJECTED, tellAuthorPostTakenDown } from "../lib/postRejection.js"; import { logModerationAction, auditReportAction, checkActionReportLink, checkContentReportLink, reportLinkColumnId } from "../lib/moderationAudit.js"; import { applyAccountRestriction, revokeAccountRestrictions, parseRestrictionEnd, recordModerationNotApplied, notAppliedAuditNote } from "../lib/accountModeration.js"; import { countOpenReportsAgainst, exactListCount, LEGACY_REPORT_STATUSES, UNRESOLVED_REPORT_STATUSES } from "../lib/moderationCounts.js"; import { moveLegacyReport, moveLegacyReports, describeLegacyBulkFailure, LEGACY_REPORT_CLOSE_READ, type LegacyReportRow } from "../lib/legacyReportClose.js"; import { readReportedVenueQueue } from "../lib/reportedVenueQueue.js"; import { applyEventModeration, decideModeratedEventState, decideRestoredEventVisibility, stateKeptRecordOf, type ModeratedEventRow, type EventModerationStateIntent } from "../lib/eventModerationClaim.js"; // same line: admin.ts is cited by line
import { loadCapturedReportContent, loadModerationSubjectSnapshots, resolveContentOwnerDetailed, MODERATION_REPORT_CATEGORIES, MODERATION_REPORT_STATUSES, MODERATION_REPORT_TRANSITIONS, type ModerationReportStatus } from "../lib/moderationReportSnapshots.js"; import { reportedAccountIsGone } from "../lib/contentOwner.js";
import { pickRestriction, isRestrictionRowInForce } from "../lib/accountStateGate.js";
import { requireAdmin } from "../lib/requireAdmin.js"; import { computeAttemptsPerVerifiedUser } from "../services/identityVerification/attemptMetrics.js"; // same line on purpose: a new import line shifts every anchored citation into this file
import { listRestrictionsForAudit } from "../services/trust/TrustRestrictionService.js"; import { countBlockRows, countMuteRows, countRestrictRows } from "../lib/exclusionSet.js"; // census-telegraph T220 (+T220c: muteCount, +T220d: restrictCount): same line — admin.ts is cited by line
import {
  GEO_ZONE_DB_TYPES,
  GEO_ZONE_SAFETY_RATINGS,
  GeoZoneSeedFileSchema,
  PolygonGeojsonSchema,
  validateGeoZoneSeed,
} from "../lib/geoZoneSeed.js";
import {
  invalidateDiscoveryEngineModeCache,
  DISCOVERY_ENGINE_MODE_FLAG,
  DISCOVERY_PDE_KILL_SWITCH,
} from "../lib/discoveryEngineMode.js";
import { recordAdjudicatedTrustEvent, TRUST_EVENT_TYPES } from "../services/trust/TrustEventService.js";
import { revokeModerationTrustConsequences } from "../services/trust/TrustAdminService.js";
// Intel live-scope operator surface (section at the bottom of this file).
import { promoteLiveScope, withdrawLiveScope, liveScopeKey } from "../lib/intelLiveScopePromotion.js";
import { isPromotedScopeActive } from "../lib/liveClaimRead.js";
import { isFlagEnabled, getFlagRow } from "../lib/featureFlags.js"; import { syncPostPlace } from "../lib/places/postPlace.js";
import { ACCEPTED_ENGINE_MODE_SPELLINGS } from "../lib/discoveryEngineMode.js"; import { ALLOWANCE_MODES } from "../lib/notificationAllowance.js"; import { keptReports, keptReportsOr500, leaveOutIds, readAccountActions, readWithoutKept, reasonsFor, refusedAsOwnReport, reportsKeptFrom, refusedOwnRestore } from "../lib/adminOwnCases.js";

const router = Router();

// ── Admin guard ───────────────────────────────────────────────────────────────

// ── Geo zone schemas ──────────────────────────────────────────────────────────

// zone_type: the LIVE CHECK constraint (geo_zones_zone_type_check), not the
// list this file used to carry — `district`, `venue_area` and `safety_zone`
// were never accepted by the database (every such POST died as a db_error),
// while `venue`, `custom`, `airport` and `hotel` were refused here and
// accepted there. One source of truth, shared with the seed validator.
const GEO_ZONE_TYPES = GEO_ZONE_DB_TYPES;
const SAFETY_RATINGS = GEO_ZONE_SAFETY_RATINGS;

const createGeoZoneSchema = z.object({
  name:          z.string().min(1).max(200),
  zoneType:      z.enum(GEO_ZONE_TYPES),
  centerLat:     z.number().min(-90).max(90).optional(),
  centerLng:     z.number().min(-180).max(180).optional(),
  radiusMeters:  z.number().positive().max(100_000).optional(),
  boundsJson:    z.record(z.unknown()).optional(),
  // Crowd Flow (lib/mapProjection.parseFlowZones) reads polygon_geojson, not
  // bounds_json; without this an admin could only ever create circle zones.
  polygonGeojson: PolygonGeojsonSchema.optional(),
  city:          z.string().max(120).optional(),
  countryCode:   z.string().max(4).optional(),
  safetyRating:  z.enum(SAFETY_RATINGS).optional(),
  featured:      z.boolean().optional().default(false),
  verified:      z.boolean().optional().default(false),
});

// ── GET /admin/geo-zones ──────────────────────────────────────────────────────

router.get("/admin/geo-zones", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const page  = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Number(req.query.limit) || 50);
  const city  = ((req.query.city as string) ?? "").trim() || null;

  let query = sc
    .from("geo_zones")
    .select(
      "id, zone_type, name, city, country_code, center_lat, center_lng, radius_meters, " +
      "safety_rating, featured, verified, created_by, created_at",
      { count: "exact" },
    )
    .order("created_at", { ascending: false })
    .range((page - 1) * limit, page * limit - 1);

  if (city) query = query.ilike("city", `%${city}%`);

  const { data, error, count } = await query;
  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ zones: data ?? [], total: count ?? 0, page });
});

// ── POST /admin/geo-zones ─────────────────────────────────────────────────────

router.post("/admin/geo-zones", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const parsed = createGeoZoneSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const d = parsed.data;

  const { data, error } = await sc
    .from("geo_zones")
    .insert({
      name:          d.name,
      zone_type:     d.zoneType,
      center_lat:    d.centerLat     ?? null,
      center_lng:    d.centerLng     ?? null,
      radius_meters: d.radiusMeters  ?? null,
      bounds_json:   d.boundsJson    ?? null,
      ...(d.polygonGeojson !== undefined ? { polygon_geojson: d.polygonGeojson } : {}),
      city:          d.city          ?? null,
      country_code:  d.countryCode   ?? null,
      safety_rating: d.safetyRating  ?? null,
      featured:      d.featured      ?? false,
      verified:      d.verified      ?? false,
      created_by:    admin.userId,
    })
    .select()
    .single();

  if (error) { sendError(res, "db_error", error.message); return; }
  res.status(201).json({ zone: data });
});

// ── POST /admin/geo-zones/import ─────────────────────────────────────────────
//
// The ops door for the Crowd Flow zone model. `geo_zones` is empty in
// production and routes/mapProjection.ts refuses with `no_zone_model` until it
// is not; 2159 revoked every client write grant, so the ONLY writers are the
// service role (this route) and the owner's manual SQL
// (db/seed/geo_zones_production_seed_template.sql). Both run the same rules —
// lib/geoZoneSeed.validateGeoZoneSeed — and nothing is inserted unless every
// zone in the batch passes. `dryRun: true` returns the report without writing.
// The projection route caches the zone model for 30 s (loadFlowZones), so a
// fresh import is visible on the map within that window.

const MAX_EXISTING_ZONE_NAMES = 5_000;

const importGeoZonesSchema = GeoZoneSeedFileSchema.extend({
  dryRun: z.boolean().optional(),
});

router.post("/admin/geo-zones/import", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const parsedBody = importGeoZonesSchema.safeParse(req.body);
  if (!parsedBody.success) {
    res.status(400).json({
      error: "invalid_payload",
      message: parsedBody.error.issues[0]?.message ?? "Invalid payload",
      issues: parsedBody.error.issues.map((i) => ({
        index: i.path[0] === "zones" && typeof i.path[1] === "number" ? i.path[1] : null,
        name: null,
        code: "schema",
        message: `${i.path.join(".") || "(root)"}: ${i.message}`,
      })),
    });
    return;
  }
  const { dryRun, ...seed } = parsedBody.data;

  // Rule 4 needs the names already stored: a duplicate name makes BOTH zones
  // unresolvable for the next-stop family. A failed read is a refusal, not an
  // empty store.
  const { data: existing, error: readErr } = await sc
    .from("geo_zones")
    .select("name")
    .limit(MAX_EXISTING_ZONE_NAMES);
  if (readErr) { sendError(res, "db_error", readErr.message); return; }

  const validation = validateGeoZoneSeed(seed, {
    existingNames: ((existing ?? []) as Array<{ name: string }>).map((r) => r.name),
    createdBy: admin.userId,
  });
  if (!validation.ok) {
    res.status(400).json({
      error: "invalid_payload",
      message: `${validation.issues.length} issue(s); nothing was imported`,
      issues: validation.issues,
    });
    return;
  }

  if (dryRun) {
    res.json({ dryRun: true, wouldInsert: validation.rows.length, report: validation.report });
    return;
  }

  const { data, error } = await sc
    .from("geo_zones")
    .insert(validation.rows)
    .select("id, name, zone_type");
  if (error) { sendError(res, "db_error", error.message); return; }
  const zones = (data ?? []) as Array<{ id: string; name: string; zone_type: string }>;
  logger.info({ admin: admin.userId, inserted: zones.length, source: seed.source }, "geo_zones import");
  res.status(201).json({ inserted: zones.length, zones, report: validation.report });
});

// ── GET /admin/geo-zones/:id ──────────────────────────────────────────────────

router.get("/admin/geo-zones/:id", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const { data, error } = await sc
    .from("geo_zones")
    .select()
    .eq("id", req.params.id)
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  if (!data) { sendError(res, "not_found", "Geo zone not found"); return; }
  res.json({ zone: data });
});

// ── PATCH /admin/geo-zones/:id ────────────────────────────────────────────────

router.patch("/admin/geo-zones/:id", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const parsed = createGeoZoneSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const d = parsed.data;
  const patch: Record<string, unknown> = {};
  if (d.name         !== undefined) patch.name          = d.name;
  if (d.zoneType     !== undefined) patch.zone_type     = d.zoneType;
  if (d.centerLat    !== undefined) patch.center_lat    = d.centerLat;
  if (d.centerLng    !== undefined) patch.center_lng    = d.centerLng;
  if (d.radiusMeters !== undefined) patch.radius_meters = d.radiusMeters;
  if (d.boundsJson   !== undefined) patch.bounds_json   = d.boundsJson;
  if (d.polygonGeojson !== undefined) patch.polygon_geojson = d.polygonGeojson;
  if (d.city         !== undefined) patch.city          = d.city;
  if (d.countryCode  !== undefined) patch.country_code  = d.countryCode;
  if (d.safetyRating !== undefined) patch.safety_rating = d.safetyRating;
  if (d.featured     !== undefined) patch.featured      = d.featured;
  if (d.verified     !== undefined) patch.verified      = d.verified;

  if (Object.keys(patch).length === 0) {
    sendError(res, "invalid_payload", "No fields to update");
    return;
  }
  patch.updated_at = new Date().toISOString();

  const { data, error } = await sc
    .from("geo_zones")
    .update(patch)
    .eq("id", req.params.id)
    .select()
    .single();

  if (error) { sendError(res, "db_error", error.message); return; }
  if (!data) { sendError(res, "not_found", "Geo zone not found"); return; }
  res.json({ zone: data });
});

// ── DELETE /admin/geo-zones/:id ───────────────────────────────────────────────

router.delete("/admin/geo-zones/:id", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const { error } = await sc.from("geo_zones").delete().eq("id", req.params.id);
  if (error) { sendError(res, "db_error", error.message); return; }
  res.status(204).end();
});

// ── Suspicious GPS review ─────────────────────────────────────────────────────
// Table: location_trust_events (migration 0033)
// Columns: id, user_id, event_type, confidence (low|medium|high),
//          details (JSONB), reviewed_at, reviewed_by, created_at
// Unreviewed = reviewed_at IS NULL

/** GET /admin/suspicious-gps — unreviewed trust events, oldest first */
router.get("/admin/suspicious-gps", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const limit = Math.min(100, Number(req.query.limit) || 50);

  const { data, error } = await sc
    .from("location_trust_events")
    .select("id, user_id, event_type, confidence, details, created_at")
    .is("reviewed_at", null)
    .order("created_at", { ascending: true })
    .limit(limit);

  if (error) { sendError(res, "db_error", error.message); return; }
  const events = (data ?? []).map(({ lat: _lat, lng: _lng, ...rest }: Record<string, unknown>) => rest);
  void logAdminAccess(sc, admin.userId, "gps_event", "list", "view", accessReason(req));
  res.json({ events, total: events.length });
});

/** POST /admin/suspicious-gps/:id/resolve — mark a trust event reviewed */
router.post("/admin/suspicious-gps/:id/resolve", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const schema = z.object({
    resolution: z.enum(["cleared", "flagged", "banned"]),
    note:       z.string().max(500).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const { data, error } = await sc
    .from("location_trust_events")
    .update({
      reviewed_at:  new Date().toISOString(),
      reviewed_by:  admin.userId,
      // Append review outcome to details so the original signal is preserved
      details: { resolution: parsed.data.resolution, note: parsed.data.note ?? null },
    })
    .eq("id", req.params.id)
    .is("reviewed_at", null)       // idempotency guard
    .select("id, confidence, reviewed_at")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  if (!data)  { sendError(res, "not_found", "Trust event not found or already reviewed"); return; }
  res.json({ event: data });
});

// ── Venue moderation ──────────────────────────────────────────────────────────
// Table: discovery_places (migration 0029)
// status flow: provisional (default) → verified | blocked
// submitted_by references profiles(id)

/** GET /admin/venues/pending — community places awaiting moderation */
router.get("/admin/venues/pending", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const limit = Math.min(100, Number(req.query.limit) || 50);

  const { data, error } = await sc
    .from("discovery_places")
    .select("id, name, place_type, category, city, neighborhood, blurb, source, submitted_by, created_at")
    .eq("status", "provisional")
    .order("created_at", { ascending: true })
    .limit(limit);

  if (error) { sendError(res, "db_error", error.message); return; }
  void logAdminAccess(sc, admin.userId, "profile", "list", "view", accessReason(req));
  res.json({ venues: data ?? [], total: (data ?? []).length });
});

/** POST /admin/venues/:id/moderate — approve or reject a provisional discovery place */
router.post("/admin/venues/:id/moderate", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const { id } = req.params;
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    sendError(res, "not_found", "Venue not found"); return;
  }

  const schema = z.object({
    action: z.enum(["approve", "reject"]),
    reason: z.string().max(500).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  // approve → verified; reject → blocked (valid status enum values per migration)
  const newStatus = parsed.data.action === "approve" ? "verified" : "blocked";

  const { data, error } = await sc
    .from("discovery_places")
    .update({ status: newStatus })
    .eq("id", req.params.id)
    .eq("status", "provisional")   // only moderate provisional items
    .select("id, name, status")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  if (!data) { sendError(res, "not_found", "Venue not found or not in provisional status"); return; }
  res.json({ venue: data });
});

/**
 * GET /admin/venues/reported
 * Lists community discovery places that have received user reports,
 * ordered by report count descending. Includes report count and most
 * recent report reason so admins can prioritise review.
 */
router.get("/admin/venues/reported", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50)); // Math.max (wave 5): a negative ?limit sliced from the END of the queue

  // ── wave 5 (census-trust, the remaining seven): the queue starts from the REPORTS ──
  // This read the newest `limit` places with a `discovery_place_reports(count)`
  // embed and DROPPED every row whose count was not above 0, so:
  //   - a venue whose report-count embed answered without a count read as 0
  //     reports and VANISHED from the moderation queue;
  //   - a reported venue older than the newest `limit` places was never in the
  //     queue at all, however many reports it had (the limit ran first);
  //   - `total` was the page's length.
  // Now every report is read, paged past the row cap, and grouped by place; the
  // reported places are read by id (lib/reportedVenueQueue.ts). A read that
  // fails or answers no list or no exact count REFUSES the page, naming it —
  // this route's own convention for a returned error (db_error) — never a queue
  // a reported venue could be missing from. A reported place gone by the time
  // it is read is KEPT, flagged venueMissing, as the trips and events queues
  // keep a report whose parent is gone.
  const queue = await readReportedVenueQueue(sc);
  if (!queue.ok) { sendError(res, "db_error", queue.message, { exposeDetail: true }); return; }

  // Ordered by report count (most first), then the newest report. Each venue
  // carries reportCount (every report row, counted), latestReason and
  // latestReportAt — the "most recent report reason" this route's doc promised
  // and never sent. `total` counts EVERY reported venue, not this page.
  const venues = queue.venues.slice(0, limit);
  const total = queue.venues.length;
  // There is no `.filter(reportCount > 0)` any more: a venue is in this list
  // because a report row names it, so no missing count can drop it. The page is
  // a slice of the measured queue, so `total` and the page agree: ?limit=N lists
  // the N most-reported venues and says how many are reported in all. Ties go to
  // the venue reported most recently, then by id, so the order is stable. The
  // response keeps its shape ({ venues, total }); each venue gains three fields
  // and, for a place removed mid-read, venueMissing. No client calls this route.

  void logAdminAccess(sc, admin.userId, "profile", "list", "view", accessReason(req));
  res.json({ venues, total });
});

/**
 * PATCH /admin/venues/:id/status
 * Flip the status of any discovery place (active, removed, verified, blocked, provisional).
 * 'removed' is the primary action to hide an inappropriate place from all Discovery feeds.
 * Removed places are automatically excluded from GET /api/discovery/community
 * which filters `.eq('status', 'active')`.
 */
router.patch("/admin/venues/:id/status", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const { id } = req.params;
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    sendError(res, "not_found", "Venue not found"); return;
  }

  const schema = z.object({
    status: z.enum(["active", "removed", "verified", "blocked", "provisional"]),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const { data, error } = await sc
    .from("discovery_places")
    .update({ status: parsed.data.status })
    .eq("id", req.params.id)
    .select("id, name, status")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  if (!data) { sendError(res, "not_found", "Venue not found"); return; }
  res.json({ venue: data });
});

// ── Geofence admin controls ───────────────────────────────────────────────────
// Table: geofence_admin_settings (migration 0039)
// Single-row config for default/min/max check-in radius and global no-show flag.

/** Fallback defaults that mirror the migration 0039 column defaults. */
export const GEOFENCE_SETTINGS_DEFAULTS = {
  default_radius_m: 150,
  min_radius_m: 50,
  max_radius_m: 5000,
  no_show_affects_reliability: false,
} as const;

/** GET /admin/geofence-settings — read current admin radius config */
router.get("/admin/geofence-settings", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const { data, error } = await sc
    .from("geofence_admin_settings")
    .select("default_radius_m, min_radius_m, max_radius_m, no_show_affects_reliability, updated_at")
    .eq("id", 1)
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ settings: data ?? GEOFENCE_SETTINGS_DEFAULTS });
});

/** PATCH /admin/geofence-settings — update radius defaults */
const geofenceSettingsSchema = z.object({
  defaultRadiusM:            z.number().int().min(10).max(10_000).optional(),
  minRadiusM:                z.number().int().min(10).max(1_000).optional(),
  maxRadiusM:                z.number().int().min(100).max(50_000).optional(),
  noShowAffectsReliability:  z.boolean().optional(),
}).strict();

router.patch("/admin/geofence-settings", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const parsed = geofenceSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (parsed.data.defaultRadiusM           !== undefined) patch.default_radius_m           = parsed.data.defaultRadiusM;
  if (parsed.data.minRadiusM               !== undefined) patch.min_radius_m               = parsed.data.minRadiusM;
  if (parsed.data.maxRadiusM               !== undefined) patch.max_radius_m               = parsed.data.maxRadiusM;
  if (parsed.data.noShowAffectsReliability !== undefined) patch.no_show_affects_reliability = parsed.data.noShowAffectsReliability;

  const { data, error } = await sc
    .from("geofence_admin_settings")
    .update(patch)
    .eq("id", 1)
    .select("default_radius_m, min_radius_m, max_radius_m, no_show_affects_reliability, updated_at")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  if (!data) { sendError(res, "not_found", "Geofence settings row not found"); return; }
  res.json({ settings: data });
});

/** POST /admin/geofence/:tripId/override-reveal — admin can force-reveal exact location */
router.post("/admin/geofence/:tripId/override-reveal", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const { tripId } = req.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tripId)) {
    sendError(res, "invalid_payload", "tripId must be a valid UUID"); return;
  }

  const { data, error } = await sc
    .from("plan_geofences")
    .update({ host_revealed: true, updated_at: new Date().toISOString() })
    .eq("trip_id", tripId)
    .select("id, trip_id, host_revealed")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  if (!data)  { sendError(res, "not_found", "No geofence for this trip"); return; }
  res.json({ geofence: data });
});

/** GET /admin/geofence/:tripId/suspicious-checkins — suspicious check-in events for a trip */
router.get("/admin/geofence/:tripId/suspicious-checkins", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const { tripId } = req.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tripId)) {
    sendError(res, "invalid_payload", "tripId must be a valid UUID"); return;
  }

  const { data, error } = await sc
    .from("plan_attendance_events")
    .select("id, user_id, event_type, metadata, created_at")
    .eq("trip_id", tripId)
    .eq("event_type", "suspicious_check_in")
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) { sendError(res, "db_error", error.message); return; }
  void logAdminAccess(sc, admin.userId, "check_in", tripId, "view", accessReason(req));
  res.json({ events: data ?? [], total: (data ?? []).length });
});

// ── Feature-flag admin routes ─────────────────────────────────────────────────
// All flags seeded by migrations 0037, 0041, 0042 start disabled=false.
// Use these routes to toggle them on as each feature ships.

/**
 * Resolve a set of user IDs to display names by querying profiles directly.
 * The FK on feature_flag_audit_log points to auth.users, not profiles, so we
 * cannot use a PostgREST embedded join — we query profiles separately instead.
 */
async function resolveDisplayNames(
  sc: any,
  userIds: string[],
): Promise<Record<string, string | null>> {
  if (userIds.length === 0) return {};
  const { data } = await sc
    .from("profiles")
    .select("id, display_name, username, handle")
    .in("id", userIds);
  const map: Record<string, string | null> = {};
  for (const p of (data ?? [])) {
    map[p.id] = p.display_name ?? p.username ?? p.handle ?? null;
  }
  return map;
}

// Flags that are seeded but have no code readers — hiding them prevents an
// operator from toggling a switch that does nothing during an incident and
// mistaking silence for the feature being stopped.
// See scripts/check-flag-polarity.mjs INERT_SEEDED_FLAGS for the recorded intent.
import { HIDDEN_INERT_FLAGS } from "../lib/hiddenInertFlags.js"; // verifier F9: the ONE list and guard every admin flag writer applies; entries moved there verbatim, these notes stay as the record
  // Retired 2026-09-16 by 2962_retire_unread_sensing_flags.sql. Seeded FALSE by
  // 2956 and read by nothing: their readers on the source branch both depended on
  // a credential module the port rejected, and lib/sensingAuthPosture.ts forbids
  // any runtime flag from flipping the sensing posture at all. Hidden here as well
  // as deleted, so the surface behaves identically on a database where 2962 has
  // not been applied yet -- the pairing 0209/4d5cc1f4e used for the freeze flags.
  //   intel_sensing_credentials_enabled
  //   intel_sensing_device_enrollment_enabled

  //   freeze_city
  //   freeze_event
  //   freeze_circle
  //   freeze_booking

  // Retired 2026-08-12 by 2080_retire_inert_seeded_flags.sql. Every one of the
  // ten was seeded by an `INSERT INTO public.feature_flags`, which the seed
  // scanner in scripts/check-flag-polarity.mjs did not match until 2026-08-12 —
  // so none of them was ever subject to the "seeded flags must be read or
  // declared" rule, and all ten reached an operator-visible toggle surface
  // gating nothing.
  //
  // The wire-or-drop pass required a LIVE READ to keep a flag: a branch that
  // consults it and changes behaviour. None of the ten has one. For the six
  // COMPASS_* that is despite compass/flags.ts loading every `COMPASS_%` row
  // into a Record on each request — being loaded is not being read, and no
  // caller asks isEnabled() for these six names. For the four notification
  // flags the only reference is the admin write-map below in
  // routes/notifications.ts, which sets them and never reads them.
  //
  // They stay in this set after the rows are deleted, for the same reason the
  // freeze_* entries do: a PATCH for a deleted flag would otherwise fall
  // through to generic not-found handling, reading as "wrong URL" rather than
  // "this control does not exist", and these guards keep behaviour identical on
  // a database where the migration has not been applied yet.
  //   COMPASS_FRONTLOAD_ENABLED
  //   COMPASS_ACTIVE_REWARD_ENABLED
  //   COMPASS_EXPLAIN_WHY_ENABLED
  //   COMPASS_ADMIN_CONTROLS_ENABLED
  //   COMPASS_ABUSE_DEFENSE_ENABLED
  //   COMPASS_NOTIFICATION_INTELLIGENCE_ENABLED
  //   notifications_enabled
  //   notification_digests_enabled
  //   realtime_activity_enabled
  //   safety_notifications_enabled, rent_buddy_allow_bookings_without_kyc — retired 2026-10-06 by 3932 (N-1, owner: "No tester bypass"); read by nothing, so never offered as a lever
// (end of the list moved to lib/hiddenInertFlags.ts)

/**
 * GET /admin/feature-flags
 * Returns every row in feature_flags ordered by flag name, with the most
 * recent audit-log entry (changed_by display name + timestamp) merged in.
 * Inert seeded flags (no readers) are excluded so they cannot be mistaken
 * for working controls.
 */
router.get("/admin/feature-flags", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const { data: flags, error } = await sc
    .from("feature_flags")
    .select("flag, enabled, description, updated_at")
    .order("flag");

  if (error) { sendError(res, "db_error", error.message); return; }

  // Fetch the most-recent audit log entry per flag (one query, all flags).
  const { data: recentChanges } = await sc
    .from("feature_flag_audit_log")
    .select("flag, new_enabled, old_enabled, changed_at, changed_by_user_id")
    .order("changed_at", { ascending: false });

  // Build a map of flag → most-recent audit entry.
  const lastChangeMap: Record<string, any> = {};
  for (const row of (recentChanges ?? [])) {
    if (!lastChangeMap[row.flag]) lastChangeMap[row.flag] = row;
  }

  // Resolve display names for the actors that appear in last-change entries.
  const actorIds = [...new Set(
    Object.values(lastChangeMap)
      .map((r: any) => r.changed_by_user_id)
      .filter(Boolean),
  )] as string[];
  const nameMap = await resolveDisplayNames(sc, actorIds);

  const enriched = (flags ?? []).filter((f: any) => !HIDDEN_INERT_FLAGS.has(f.flag)).map((f: any) => {
    const lc = lastChangeMap[f.flag];
    if (!lc) return f;
    return {
      ...f,
      last_change: {
        changed_at:      lc.changed_at,
        old_enabled:     lc.old_enabled,
        new_enabled:     lc.new_enabled,
        changed_by_name: lc.changed_by_user_id ? (nameMap[lc.changed_by_user_id] ?? null) : null,
      },
    };
  });

  res.json({ flags: enriched });
});

/**
 * PATCH /admin/feature-flags/:flag
 * Toggle a single feature flag on or off, atomically recording the change in
 * feature_flag_audit_log via the toggle_feature_flag_with_audit SQL function
 * (migration 0119). The update and audit insert happen in one DB transaction,
 * so every committed toggle always has a corresponding audit row.
 * Body: { enabled: boolean }
 */
const toggleFlagSchema = z.object({ enabled: z.boolean() });

router.patch("/admin/feature-flags/:flag", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { userId, displayName, sc } = admin;

  // Block toggling of inert flags that have no code readers — toggling them
  // would give an operator false confidence during an incident.
  if (HIDDEN_INERT_FLAGS.has(req.params.flag)) {
    res.status(400).json({
      error: "not_operational",
      message: `Flag '${req.params.flag}' has no implementation and is not exposed on the admin toggle surface. It cannot be toggled.`,
    });
    return;
  }

  const parsed = toggleFlagSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", "Body must have { enabled: boolean }");
    return;
  }

  // Atomic toggle + audit insert via a single DB transaction.
  const { data: rows, error: rpcErr } = await sc.rpc("toggle_feature_flag_with_audit", {
    p_flag:          req.params.flag,
    p_new_enabled:   parsed.data.enabled,
    p_changed_by_id: userId,
  }); invalidateFeatureFlagCache(); // whatever the outcome (an errored write may still have committed): lib/hotPathCache.ts

  if (rpcErr) {
    if (rpcErr.code === "42883") {
      req.log.error(
        { flag: req.params.flag, pgCode: rpcErr.code },
        "toggle_feature_flag_with_audit SQL function is missing — apply migration 0119 to the database",
      );
      res.status(503).json({
        error: "server_not_configured",
        message:
          "toggle_feature_flag_with_audit function is missing — apply migration 0119 to the database",
      });
      return;
    }
    if (rpcErr.message?.includes("Flag not found") || rpcErr.code === "P0002") {
      sendError(res, "not_found", `Flag '${req.params.flag}' not found`);
    } else {
      sendError(res, "db_error", rpcErr.message);
    }
    return;
  }

  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) { sendError(res, "not_found", `Flag '${req.params.flag}' not found`); return; }

  req.log.info({ flag: row.flag, enabled: row.enabled }, "feature-flag toggled");
  res.json({
    flag: {
      flag:        row.flag,
      enabled:     row.enabled,
      description: row.description,
      updated_at:  row.updated_at,
      last_change: {
        changed_at:      row.changed_at,
        old_enabled:     row.old_enabled,
        new_enabled:     row.enabled,
        changed_by_name: displayName,
      },
    },
  });
});

/**
 * PATCH /admin/feature-flags/:flag/metadata
 *
 * Replace a flag's `metadata` document, atomically audited via
 * set_feature_flag_metadata_with_audit (migration 2198).
 *
 * WHY THIS ENDPOINT EXISTS
 * ------------------------
 * Ruling D2=A puts a THREE-valued switch (legacy | shadow | pde) in
 * `metadata.mode`, because feature_flags.enabled is a boolean and metadata is
 * the only column that can carry a third value. Until this endpoint, nothing
 * could write it: the toggle above accepts `{ enabled }` only, so
 * DISCOVERY_ENGINE_MODE could not be moved off `legacy` through any supported
 * surface, and the whole Stage 2/3/4 ladder sat behind a switch with no handle.
 *
 * REPLACE, NOT MERGE. The body's `metadata` becomes the entire document. A
 * partial merge would make "remove a key" unexpressible and would let two
 * concurrent edits silently interleave into a document neither operator wrote.
 *
 * Body: { metadata: object }
 */
const setFlagMetadataSchema = z.object({
  metadata: z.record(z.unknown()),
});

/**
 * Flags whose metadata carries a value the server acts on, and the values it
 * will accept.
 *
 * Validated here rather than left to the resolver's fallback because those two
 * behaviours are different in the way that matters to an operator: the resolver
 * is deliberately fail-closed, so `mode: "pdee"` would be accepted, stored, and
 * then silently resolve to `legacy` — an operator would see a 200, believe the
 * rollout had advanced, and watch nothing change. Rejecting the typo at the
 * edge turns a silent no-op into an error message.
 */
const CONSTRAINED_FLAG_METADATA: Record<string, { key: string; allowed: readonly string[] }> = {
  // DERIVED, never re-typed. This list was the literal ["legacy","shadow","pde"]
  // while `lib/discoveryEngineMode.ts` grew `compare` and `partial` — so two of
  // the five states `01` §8 requires could be RESOLVED by the engine and never
  // SELECTED by an operator through this route. It failed closed, so nothing was
  // unsafe; it also meant a capability the shipping product could not reach,
  // which is not a capability. Importing the resolver's own list is what stops
  // the two drifting apart again.
  DISCOVERY_ENGINE_MODE: { key: "mode", allowed: ACCEPTED_ENGINE_MODE_SPELLINGS }, notification_shared_allowance_enabled: { key: "mode", allowed: ALLOWANCE_MODES }, // 4508: a mode it does not know holds back every discretionary push
};

router.patch("/admin/feature-flags/:flag/metadata", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { userId, displayName, sc } = admin;
  const flag = req.params.flag;

  // Same guard as the boolean toggle: a flag with no code reader must not offer
  // an operator a lever that does nothing.
  if (HIDDEN_INERT_FLAGS.has(flag)) {
    res.status(400).json({
      error: "not_operational",
      message: `Flag '${flag}' has no implementation and is not exposed on the admin toggle surface. Its metadata cannot be set.`,
    });
    return;
  }

  const parsed = setFlagMetadataSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", "Body must have { metadata: object }");
    return;
  }

  const constraint = CONSTRAINED_FLAG_METADATA[flag];
  if (constraint) {
    const value = (parsed.data.metadata as Record<string, unknown>)[constraint.key];
    if (typeof value !== "string" || !constraint.allowed.includes(value)) {
      sendError(
        res,
        "invalid_payload",
        `Flag '${flag}' requires metadata.${constraint.key} to be one of: ${constraint.allowed.join(" | ")}. ` +
          `Received ${JSON.stringify(value)}. An unrecognised value would be stored and then silently resolve to the safe default, so it is refused here instead.`,
      );
      return;
    }
  }

  const { data: rows, error: rpcErr } = await sc.rpc("set_feature_flag_metadata_with_audit", {
    p_flag:          flag,
    p_metadata:      parsed.data.metadata,
    p_changed_by_id: userId,
  }); invalidateFeatureFlagCache(); // whatever the outcome (an errored write may still have committed): lib/hotPathCache.ts

  if (rpcErr) {
    if (rpcErr.code === "42883") {
      req.log.error(
        { flag, pgCode: rpcErr.code },
        "set_feature_flag_metadata_with_audit SQL function is missing — apply migration 2198 to the database",
      );
      res.status(503).json({
        error: "server_not_configured",
        message: "set_feature_flag_metadata_with_audit function is missing — apply migration 2198 to the database",
      });
      return;
    }
    if (rpcErr.message?.includes("Flag not found") || rpcErr.code === "P0002") {
      sendError(res, "not_found", `Flag '${flag}' not found`);
    } else {
      sendError(res, "db_error", rpcErr.message);
    }
    return;
  }

  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) { sendError(res, "not_found", `Flag '${flag}' not found`); return; }

  // The resolved mode is cached for 30s per process (discoveryEngineMode.ts).
  // Dropping THIS process's copy makes the operator's own next request honest;
  // other instances still carry up to MODE_TTL_MS of staleness, which is a
  // property of a per-process cache and is not claimed to be fixed here.
  if (flag === DISCOVERY_ENGINE_MODE_FLAG || flag === DISCOVERY_PDE_KILL_SWITCH) {
    invalidateDiscoveryEngineModeCache();
  }

  req.log.info({ flag: row.flag, metadata: row.metadata }, "feature-flag metadata set");
  res.json({
    flag: {
      flag:        row.flag,
      enabled:     row.enabled,
      description: row.description,
      metadata:    row.metadata,
      updated_at:  row.updated_at,
      last_change: {
        changed_at:      row.changed_at,
        old_metadata:    row.old_metadata,
        new_metadata:    row.metadata,
        changed_by_name: displayName,
      },
    },
  });
});

/**
 * GET /admin/feature-flags/:flag/history
 * Returns the last N audit-log entries for one flag.
 * Query params: limit (default 20, max 100)
 */
router.get("/admin/feature-flags/:flag/history", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

  const { data, error } = await sc
    .from("feature_flag_audit_log")
    .select("id, flag, old_enabled, new_enabled, changed_at, changed_by_user_id")
    .eq("flag", req.params.flag)
    .order("changed_at", { ascending: false })
    .limit(limit);

  if (error) { sendError(res, "db_error", error.message); return; }

  const rows = data ?? [];
  const actorIds = [...new Set(rows.map((r: any) => r.changed_by_user_id).filter(Boolean))] as string[];
  const nameMap = await resolveDisplayNames(sc, actorIds);

  const entries = rows.map((row: any) => ({
    id:                 row.id,
    flag:               row.flag,
    old_enabled:        row.old_enabled,
    new_enabled:        row.new_enabled,
    changed_at:         row.changed_at,
    changed_by_user_id: row.changed_by_user_id,
    changed_by_name:    row.changed_by_user_id ? (nameMap[row.changed_by_user_id] ?? null) : null,
  }));

  res.json({ flag: req.params.flag, history: entries });
});

// ── Safe Return admin routes ──────────────────────────────────────────────────
// All gated by safe_return_admin_logs_enabled feature flag + requireAdmin.

async function isSafeReturnAdminEnabled(sc: any): Promise<boolean> {
  try {
    const { data } = await sc
      .from("feature_flags")
      .select("enabled")
      .eq("flag", "safe_return_admin_logs_enabled")
      .maybeSingle();
    return Boolean((data as any)?.enabled);
  } catch { return false; }
}

/**
 * GET /admin/safe-return/logs
 * Returns recent Safe Return events (all users) — admin only.
 */
router.get("/admin/safe-return/logs", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  if (!await isSafeReturnAdminEnabled(sc)) {
    sendError(res, "feature_disabled", "Safe Return admin logs are not enabled");
    return;
  }

  const limit = Math.min(100, parseInt(String((req.query as any).limit ?? "50"), 10) || 50);
  const { data, error } = await sc
    .from("safe_return_events")
    .select("id, session_id, user_id, event_type, metadata, created_at")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ events: data ?? [], total: (data ?? []).length });
});

/**
 * GET /admin/safe-return/config
 * Returns current Safe Return feature flag states.
 * Gated by safe_return_admin_logs_enabled (seeded TRUE in migration 0040
 * so fresh installs can always reach config without a bootstrap deadlock).
 */
router.get("/admin/safe-return/config", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  if (!await isSafeReturnAdminEnabled(sc)) {
    sendError(res, "feature_disabled", "Safe Return admin is not enabled");
    return;
  }

  const flags = [
    "safe_return_enabled",
    "safe_return_live_share_enabled",
    "safe_return_trusted_circle_alerts_enabled",
    "safe_return_admin_logs_enabled",
  ];

  const { data, error } = await sc
    .from("feature_flags")
    .select("flag, enabled, description, updated_at")
    .in("flag", flags);

  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ config: data ?? [] });
});

/**
 * PATCH /admin/safe-return/config
 * Update one or more Safe Return feature flags.
 * Body: { flags: { safe_return_enabled?: boolean, ... } }
 * Gated by safe_return_admin_logs_enabled (seeded true in migration 0037).
 */
router.patch("/admin/safe-return/config", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  if (!await isSafeReturnAdminEnabled(sc)) {
    sendError(res, "feature_disabled", "Safe Return admin is not enabled");
    return;
  }

  const allowedFlags = new Set([
    "safe_return_enabled",
    "safe_return_live_share_enabled",
    "safe_return_trusted_circle_alerts_enabled",
    "safe_return_admin_logs_enabled",
  ]);

  const flags = (req.body ?? {}).flags as Record<string, boolean>;
  if (!flags || typeof flags !== "object") {
    sendError(res, "invalid_payload", "Body must have { flags: { flagKey: boolean } }");
    return;
  }

  const updates = Object.entries(flags).filter(
    ([key, val]) => allowedFlags.has(key) && typeof val === "boolean",
  );

  if (updates.length === 0) {
    sendError(res, "invalid_payload", "No valid flag keys provided");
    return;
  }

  // Route each toggle through the audited RPC (FLAG-1: writes
  // feature_flag_audit_log so the dashboard's last-change is accurate) and
  // check the result (FLAG-2: the raw .update() swallowed { error } and matched
  // zero rows silently, yet the handler still returned ok:true — an operator
  // could flip a safety switch and get a 200 while nothing changed).
  const results: Record<string, boolean> = {};
  const failed: string[] = [];
  for (const [key, enabled] of updates) {
    const { data: rows, error: rpcErr } = await sc.rpc("toggle_feature_flag_with_audit", {
      p_flag:          key,
      p_new_enabled:   enabled,
      p_changed_by_id: admin.userId,
    }); invalidateFeatureFlagCache(); // whatever the outcome (an errored write may still have committed): lib/hotPathCache.ts
    if (rpcErr && rpcErr.code === "42883") {
      req.log.error({ flag: key, pgCode: rpcErr.code }, "toggle_feature_flag_with_audit missing — apply migration 0119");
      res.status(503).json({
        error: "server_not_configured",
        message: "toggle_feature_flag_with_audit function is missing — apply migration 0119 to the database",
      });
      return;
    }
    const row = rpcErr ? null : (Array.isArray(rows) ? rows[0] : rows);
    if (rpcErr || !row) { failed.push(key); continue; }
    results[key] = enabled;
  }

  if (failed.length > 0) {
    // At least one toggle did not persist — do not report success for the batch.
    sendError(res, "db_error", `Failed to update flag(s): ${failed.join(", ")}`, { exposeDetail: true });
    return;
  }

  res.json({ ok: true, updated: results });
});


// ── Admin moderation action ───────────────────────────────────────────────────
//
// PATCH /admin/users/:userId/moderation-action
//
// Applies a moderation action to a user.
// EVERY action writes an audit-log row to moderation_actions (append-only).
// Some actions additionally mutate user_account_states or reports rows.
//
// action_type values:
//   warn | message_limit | invite_limit | hosting_limit | discovery_hidden
//   rent_a_buddy_frozen | temporary_suspension | permanent_ban
//   report_resolved | content_removed | event_removed | circle_removed | booking_frozen

const MODERATION_ACTION_TYPES = [
  "warn",
  "message_limit",
  "invite_limit",
  "hosting_limit",
  "discovery_hidden",
  "rent_a_buddy_frozen",
  "temporary_suspension",
  "permanent_ban",
  "report_resolved",
  "content_removed",
  "event_removed",
  "circle_removed",
  "booking_frozen",
] as const;

const moderationActionSchema = z.object({
  action_type:  z.enum(MODERATION_ACTION_TYPES),
  reason:       z.string().max(1000).optional().nullable(),
  expires_at:   z.string().datetime().refine((v) => parseRestrictionEnd(v, new Date()).ok, "expires_at must be a real timestamp in the future").optional().nullable(), // for temporary_suspension: its END — the writer's own rule (lib/accountModeration.ts), so nothing it would refuse is audited first
  target_ref_id: z.string().uuid().optional().nullable(),   // for report_resolved / content/event/circle/booking actions
});

router.patch("/admin/users/:userId/moderation-action", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;

  const { userId } = req.params;

  const parsed = moderationActionSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const { action_type, reason, expires_at, target_ref_id } = parsed.data;
  const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId); if (!link.ok) { sendError(res, link.code, link.message); return; } const said = action_type === "permanent_ban" ? withBanOffence(req.body, link.metadata) : { ok: true as const, metadata: link.metadata }; if (!said.ok) { sendError(res, "invalid_payload", said.message); return; } const linkColumn = await reportLinkColumnId(sc, link.metadata); // TV-4a: the moderation report this action answers, if any — checked before the audit row
  const now = new Date().toISOString();

  // ── AUDIT LOG: write a moderation_actions row for EVERY action ──────────
  const { data: auditRow, error: auditErr } = await sc
    .from("moderation_actions")
    .insert({
      target_user_id: userId,
      action_type,
      reason:       reason ?? null,
      performed_by: adminUserId,
      created_at:   now, ...(said.metadata ? { metadata: said.metadata } : {}), ...(linkColumn ? { report_id: linkColumn } : {}),
    })
    .select("id, target_user_id, action_type, reason, performed_by, created_at")
    .single();

  if (auditErr) {
    sendError(res, "db_error", `Audit log write failed: ${auditErr.message}`);
    return;
  }

  const sideEffects: Record<string, unknown> = {};

  // ── SIDE EFFECTS by action_type ──────────────────────────────────────────

  // Bans and suspensions are rows in user_account_states — the one authoritative moderation state,
  // read by every auth gate (lib/accountStateGate.ts) — written ONLY through lib/accountModeration.ts,
  // which also locks the auth session and closes open Telegraph streams. profiles.account_status is
  // NOT written: its CHECK cannot hold 'banned' or 'suspended', so the profiles update this block used
  // to make was rejected 23514 on every call and folded into sideEffects.accountState = "error".
  if (action_type === "temporary_suspension" || action_type === "permanent_ban") {
    const kind = action_type === "permanent_ban" ? "banned" : "suspended";
    const applied = await applyAccountRestriction(sc, {
      userId,
      kind,
      reason:    reason ?? null,
      expiresAt: kind === "suspended" ? (expires_at ?? null) : null,
      actorId:   adminUserId,
    });
    if (!applied.ok) {
      // The audit row above is recorded; the restriction is NOT in force. Refuse rather than answer 200
      // with an "error" side effect an admin client can read past.
      req.log?.error?.({ err: applied.error, userId, action_type }, "moderation-action: restriction write failed"); const voided = await recordModerationNotApplied(sc, { userId, actorId: adminUserId, actionType: action_type, auditId: (auditRow as any)?.id, error: applied.error });
      sendError(res, "db_error", `Restriction write failed: ${applied.error}. Nothing is in force — retry.${notAppliedAuditNote(voided)}`, { exposeDetail: true });
      return;
    }
    sideEffects.accountState = kind;
    sideEffects.sessionLock = applied.sessionLock;
    if (applied.sessionLock === "failed") {
      req.log?.error?.({ err: applied.sessionLockError, userId }, "moderation-action: auth session lock failed — API refusal holds");
    }
  }
  // A temporary_suspension's expires_at is validated as a FUTURE instant by moderationActionSchema (its
  // END; omitted = until lifted). A permanent_ban ignores any expires_at sent with it. Lifting either is
  // POST /admin/users/:userId/restore, which revokes the row (expires_at := now) rather than deleting it,
  // so the sanction's history stays readable in GET /admin/users/:userId/summary.
  //
  // (This block is kept at its old line count: census documents cite routes/admin.ts by line, and every
  // line below it must stay where those citations point.) The ban / suspension refusal itself is
  // requireUser's (lib/http.ts), reading the row this block writes, on the user's very next request.
  //

  if (action_type === "report_resolved" && target_ref_id) { const kept = await reportsKeptFrom(sc, adminUserId, "reports", (q) => q.eq("id", target_ref_id)).catch((err) => { req.log.error({ err, targetRefId: target_ref_id }, "moderation-action: it could not be read whether the report concerns this administrator — it was not resolved"); return null; }); if (!kept || kept.length > 0) sideEffects.reportStatus = kept ? "not_found" : "error"; else {
    // `target_ref_id` is any uuid the caller supplies — it is validated as a
    // uuid and NOTHING else. An id that names no report matches zero rows, and
    // PostgREST reports zero matched rows with no error at all, so the old
    // `error ? "error" : "resolved"` told the admin their report was resolved
    // whenever the id was simply wrong. `.select("id")` makes the statement
    // RETURNING so the rows it actually touched can be counted.
    const { data: resolvedRows, error } = await sc
      .from("reports")
      .update({
        status:           "resolved",
        reviewed_by:      adminUserId,
        reviewed_at:      now,
        moderation_notes: reason ?? null,
        updated_at:       now,
      })
      .eq("id", target_ref_id).in("status", UNRESOLVED_REPORT_STATUSES) // only an UNRESOLVED report moves (lib/moderationCounts.ts): a closed one is never re-resolved
      .select("id");
    if (error) {
      sideEffects.reportStatus = "error";
    } else if (!Array.isArray(resolvedRows)) {
      sideEffects.reportStatus = "error"; // no rows came back to count: what the write did is unmeasured, never "not found"
    } else if (resolvedRows.length === 0) {
      const { data: closedRow, error: closedErr } = await sc.from("reports").select("status").eq("id", target_ref_id).maybeSingle(); // why nothing moved: no such report, or one already closed
      req.log.error({ targetRefId: target_ref_id, targetUserId: userId, adminUserId, closedStatus: (closedRow as any)?.status ?? null }, "moderation-action report_resolved moved no report — nothing was resolved");
      sideEffects.reportStatus = closedErr ? "error" : closedRow ? "already_closed" : "not_found";
    } else {
      sideEffects.reportStatus = "resolved";
    }
  } }

  res.json({ action: auditRow, sideEffects });
});

// ── Admin profile moderation — individual action routes ───────────────────────
//
// Convenience endpoints that wrap the existing PATCH /admin/users/:userId/moderation-action
// with a structured audit log + targeted account_status mutation.
// All actions require admin role and write to the moderation_actions audit table.

const PROFILE_MEDIA_BUCKET = "profile-media";

// logModerationAction and auditReportAction now live in ../lib/moderationAudit.js
// so routes/adminMedia.ts can write the same audit rows these report paths do.
// logAdminAccess and accessReason are imported from ../lib/adminAudit.js

// ── Admin user search by email or handle ─────────────────────────────────────
//
// GET /admin/users?email=<email>   — look up a user by email address
// GET /admin/users?handle=<handle> — look up a user by @handle
//
// Returns: profile, onboarding state, account status, and open report count.
// Auth is via Supabase auth.users for email lookup (service client required).

router.get("/admin/users", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const email  = ((req.query.email  as string) ?? "").trim().toLowerCase() || null;
  const handle = ((req.query.handle as string) ?? "").trim().toLowerCase() || null;

  if (!email && !handle) {
    sendError(res, "invalid_payload", "Provide either ?email=... or ?handle=... query parameter");
    return;
  }

  let profileData: any = null;

  if (email) {
    // profiles has no email column — resolve email → user id via the Supabase
    // auth admin API, then load the profile by id.
    // perPage=1000 keeps round trips low for small beta apps.
    let authUserId: string | null = null;
    let page = 1;
    while (!authUserId) {
      const { data: authPage, error: authErr } = await sc.auth.admin.listUsers({ page, perPage: 1000 });
      if (authErr) { sendError(res, "db_error", `The account lookup by email could not run: ${authErr.message}. This is NOT "no such user" -- retry.`, { exposeDetail: true }); return; } if (!authPage?.users?.length) break;
      const match = authPage.users.find((u: any) => u.email?.toLowerCase() === email);
      if (match) { authUserId = match.id; break; }
      if (authPage.users.length < 1000) break; // last page — not found
      page++;
    }
    if (authUserId) {
      const { data: pById, error: pByIdErr } = await sc
        .from("profiles")
        .select("id, handle, username, name, display_name, bio, avatar_url, role, verified, account_status, created_at")
        .eq("id", authUserId)
        .maybeSingle();
      if (pByIdErr) { sendError(res, "db_error", pByIdErr.message); return; } profileData = pById ?? null; // a failed profile read answered "User not found" (wave 5)
    }
  } else if (handle) {
    const { data, error } = await sc
      .from("profiles")
      .select("id, handle, username, name, display_name, bio, avatar_url, role, verified, account_status, created_at")
      .ilike("handle", handle)
      .maybeSingle();
    if (error) { sendError(res, "db_error", error.message); return; }
    profileData = data ?? null;
  }

  if (!profileData) {
    sendError(res, "not_found", "User not found");
    return;
  }

  const userId: string = (profileData as any).id;

  // Fetch supplementary context in parallel
  const [accountStateRes, reportCountRes, onboardingRes] = await Promise.all([
    sc.from("user_account_states")
      .select("id, state, reason, expires_at, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(5),
    // census-trust (wave 5): the shared count form (the same HEAD count) — a count-less, failed or thrown answer is a failed read, never 0
    countOpenReportsAgainst(sc, userId).then((r) =>
      r.ok ? { count: r.count, error: null } : { count: null, error: { message: r.reason } },
    ),
    sc.from("compass_settings")
      .select("onboarding_completed, onboarding_completed_at")
      .eq("user_id", userId)
      .maybeSingle(),
  ]);

  const failedDetailReads = failedModerationReads([
    ["accountStates", accountStateRes],
    ["openReports", reportCountRes],
  ]);
  if (failedDetailReads.length > 0) {
    req.log.error({ failed: failedDetailReads, userId }, "admin user detail: moderation read failed; refusing to render a partial record");
    sendError(
      res,
      "db_error",
      `Moderation record incomplete: ${failedDetailReads.join(", ")} could not be read. This is NOT a clean account -- retry before acting.`,
      { exposeDetail: true },
    );
    return;
  }
  const kept = await keptReportsOr500(req, res, sc, admin.userId, "reports", (q) => q.eq("target_id", userId).in("status", UNRESOLVED_REPORT_STATUSES)); if (!kept) return; // after the count, so that a report filed in between is not in it
  // onboardingStatus is contextual, not a moderation fact: an unreadable
  // onboarding row cannot make a sanctioned account look clean, so it is
  // allowed to degrade to null rather than failing the whole record.
  const onboardingRow: any = onboardingRes.data ?? null;

  void logAdminAccess(sc, admin.userId, "profile", userId, "view", accessReason(req));
  res.json({
    profile:         profileData,
    accountStates:   reasonsFor(admin.userId, userId, accountStateRes.data),
    openReports:     userId === admin.userId ? null : Math.max(0, (reportCountRes.count ?? 0) - kept.ids.length), // not a word, and not a number, about reports on oneself
    onboardingStatus: onboardingRow
      ? { completed: onboardingRow.onboarding_completed === true, completedAt: onboardingRow.onboarding_completed_at ?? null }
      : null,
  });
});

/** GET /admin/users/:userId/summary — full profile + trust/safety context for admin */
router.get("/admin/users/:userId/summary", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;
  const { userId } = req.params; const [keptAbout, keptBy] = await Promise.all(["target_id", "reporter_id"].map((column) => keptReports(req, sc, admin.userId, "reports", (q) => q.eq(column, userId)))); // reports about this administrator, or from the other person on a booking of theirs

  const [
    profileRes,
    accountStateRes,
    modActionsRes,
    reportsReceivedRes,
    reportsFiledRes,
    trustRes,
    blocksRes,
    mutesRes,
    restrictsRes,
  ] = await Promise.all([
    sc.from("profiles")
      .select("id, handle, username, name, display_name, bio, avatar_url, cover_photo_url, home_city, home_country, role, verified, verification_status, account_status, created_at, spoken_languages, interests")
      .eq("id", userId)
      .maybeSingle(),
    sc.from("user_account_states")
      .select("id, state, reason, expires_at, set_by, created_at", { count: "exact" })
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(SUMMARY_STATE_BOUND + 1),
    // Not read here: an administrator who opens their own account must not see that
    // a report about them was handled, by whom, or the colleague's note, and the
    // route that closes a report writes free text as the action. The list of the
    // measures that are shown is lib/adminOwnCases.ts.
    readAccountActions(sc, admin.userId, userId),
    readWithoutKept(keptAbout!, (ids) => leaveOutIds(sc.from("reports")
      .select("id, target_type, reason_code, severity, status, created_at"), ids)
      .eq("target_id", userId)
      .in("target_type", ["user", "profile"])
      .order("created_at", { ascending: false })
      .limit(50), { from: 0, limit: 50 }),
    readWithoutKept(keptBy!, (ids) => leaveOutIds(sc.from("reports")
      .select("id, target_type, target_id, reason_code, severity, status, created_at"), ids)
      .eq("reporter_id", userId)
      .order("created_at", { ascending: false })
      .limit(20), { from: 0, limit: 20 }),
    // NOT `sc.from("trust_restrictions")`. TrustRestrictionService's docblock
    // says "always call this, never query trust_restrictions directly in route
    // code", and this route was the one place that did. It had a real reason —
    // the enforcement seam answers in booleans and a dossier needs the ROW — so
    // the service grew an audit read rather than the rule being bent.
    //
    // Mapped back into the { data, error } shape failedModerationReads expects,
    // so the refusal behaviour below is byte-for-byte what it was: an unreadable
    // exclusion table must not render as a clean record on a moderator's screen.
    listRestrictionsForAudit(sc, userId, { activeOnly: true }).then((r) =>
      r.state === "ok"
        ? { data: r.rows, error: null }
        : { data: null, error: { message: r.reason } },
    ),
    countBlockRows(sc, userId, "either").then((r) => // census-telegraph T220: the shared count form (the same HEAD count) — a count-less answer is a failed read, never 0
      r.ok ? { count: r.count, error: null } : { count: null, error: { message: r.reason } },
    ),
    countMuteRows(sc, userId).then((r) => // census-telegraph T220c: the shared count form (the same HEAD count) — a count-less answer is a failed read, never 0
      r.ok ? { count: r.count, error: null } : { count: null, error: { message: r.reason } },
    ),
    countRestrictRows(sc, userId).then((r) => // census-telegraph T220d: the shared count form (the same HEAD count) — a count-less answer is a failed read, never 0
      r.ok ? { count: r.count, error: null } : { count: null, error: { message: r.reason } },
    ),
  ]);

  if ((profileRes as { error?: { message?: string } | null }).error) { sendError(res, "db_error", `The profile could not be read: ${(profileRes as any).error.message}. This is NOT "no such user" -- retry.`, { exposeDetail: true }); return; } if (!profileRes.data) { sendError(res, "not_found", "User not found"); return; }

  const failedSummaryReads = failedModerationReads([
    ["accountStates", checkedStateRows(accountStateRes)],
    ["moderationActions", modActionsRes],
    ["reportsReceived", reportsReceivedRes],
    ["reportsFiled", reportsFiledRes],
    ["trustRestrictions", trustRes as any],
    ["blockCount", blocksRes],
    ["muteCount", mutesRes],
    ["restrictCount", restrictsRes],
  ]);
  if (failedSummaryReads.length > 0) {
    req.log.error({ failed: failedSummaryReads, userId }, "admin user summary: moderation read failed; refusing to render a partial record");
    sendError(
      res,
      "db_error",
      `Moderation record incomplete: ${failedSummaryReads.join(", ")} could not be read. This is NOT a clean account -- retry before acting.`,
      { exposeDetail: true },
    );
    return;
  }

  void logAdminAccess(sc, admin.userId, "profile", userId, "expand", accessReason(req));
  res.json({
    profile:           profileRes.data,
    ...summarizeAccountStates(reasonsFor(admin.userId, userId, accountStateRes.data)),
    moderationActions: modActionsRes.data      ?? [],
    reportsReceived:   reportsReceivedRes.data ?? [], ...(userId === admin.userId ? { ownAccount: true } : {}), // reports about oneself are left out, and the screen says so whether there are any or not
    reportsFiled:      reportsFiledRes.data    ?? [],
    trustRestrictions: reasonsFor(admin.userId, userId, (trustRes as any).data),
    blockCount:        blocksRes.count          ?? 0,
    muteCount:         mutesRes.count           ?? 0,
    restrictCount:     restrictsRes.count       ?? 0,
  });
});

/**
 * A moderation record must never degrade to "clean" because a read failed.
 *
 * supabase-js RESOLVES on a database error rather than throwing, so every one
 * of these reads returns `data: null` in two completely different situations:
 * the user genuinely has no bans, restrictions, blocks or mutes, and the table
 * could not be read. `data ?? []` collapses those into the same empty array,
 * and an operator looking at a banned user is then shown a clean account and
 * may act on it -- lifting nothing, or approving someone already sanctioned.
 *
 * Three states must stay distinguishable: no record, read failed, record
 * exists. This returns the names of the sections in the middle state so the
 * caller can refuse to render the record at all rather than render a partial
 * one that reads as exculpatory. A no-error answer with no list (a count read: no count) is that middle state too (wave 5).
 */
function failedModerationReads(
  reads: ReadonlyArray<readonly [string, { error?: unknown } | null | undefined]>,
): string[] {
  return reads
    .filter(([, r]) => !r || Boolean((r as { error?: unknown }).error) || ("data" in r || !("count" in r) ? !Array.isArray((r as { data?: unknown }).data) : !(Number.isSafeInteger((r as { count?: unknown }).count) && ((r as { count: number }).count >= 0)))) // a list read must answer a list, a count read a count: `data ?? []` / `count ?? 0` turned a no-error, list-less answer into a clean record
    .map(([name]) => name);
}

/** POST /admin/users/:userId/verify */
router.post("/admin/users/:userId/verify", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;

  // Audit first (fail-closed): if audit insert fails, do not apply the action
  const auditR = await logModerationAction(sc, userId, adminUserId, "verify", (req.body as any)?.reason ?? null);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  const now = new Date().toISOString();
  const { error } = await sc.from("profiles")
    .update({ verified: true, verification_status: "verified", verified_at: now })
    .eq("id", userId);

  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ ok: true, verified: true });

  // Fire-and-forget: award verified_traveler stamp when an admin verifies a user.
  void (async () => {
    try {
      const { awardStamp } = await import("../services/passport/StampAwardEngine.js");
      const result = await awardStamp(sc, {
        userId:        userId,
        definitionSlug: "verified_traveler",
        sourceType:    "admin",
        sourceId:      userId,
        adminId:       adminUserId,
      });
      if (result.awarded) {
        const { NotificationService } = await import("../services/notifications/NotificationService.js");
        const { NotificationRouter }  = await import("../services/notifications/NotificationRouter.js");
        const notifSvc    = new NotificationService(sc);
        const notifRouter = new NotificationRouter(sc);
        const row = await notifSvc.create({
          userId:     userId,
          eventType:  "passport.stamp_earned",
          sourceType: "admin",
          sourceId:   userId,
          params:     { location: "Verified Traveler" },
        });
        if (row) await notifRouter.route(row);
      }
    } catch {}
  })();
});

/** POST /admin/users/:userId/unverify */
router.post("/admin/users/:userId/unverify", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;

  // Audit first (fail-closed)
  const auditR = await logModerationAction(sc, userId, adminUserId, "unverify", (req.body as any)?.reason ?? null);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  // ── verification_level IS PART OF THE REVOCATION, NOT A DUPLICATE OF IT ────
  // This patch used to clear only `verified` / `verification_status` /
  // `verified_at` — the exact inverse of what /verify sets, which is why it
  // looked complete. It is not, because a FOURTH column carries the same claim
  // and is written by a different path.
  //
  // `profiles.verification_level` has exactly one writer in this server,
  // routes/verification.ts#applyVerifiedProfile (the provider ID-check success
  // path), and lib/travelerVerification.ts:85-88 reads it as a SUFFICIENT
  // id-verified signal — ORed with the other two, not ANDed:
  //
  //     verification_level !== 'none' || verification_status === 'verified'
  //                                   || Boolean(id_verified_at)
  //
  // So clearing two of three disjuncts revoked nothing. An admin unverifying a
  // user after a fraudulent or disputed document left them passing every gate
  // that calls loadTravelerIdentity, including routes/rentABuddyRollout.ts's
  // MVP-mode booking gate — and Rent-a-Buddy pairs strangers in person.
  //
  // Nothing else could clear it either: the one writer only ever sets a
  // VERIFIED level, so before this line there was no code path in the product
  // that could take an ID-verified standing away. This is the plan's V-4
  // `verification_revoked` effect ("clears profiles.verification_level"),
  // placed on the action that already means revoke rather than added as a
  // second, competing one.
  //
  // 'none' is the column's schema default and its pre-verification value, so
  // this restores rather than invents a state. What it deliberately does NOT do
  // is reverse derived trust effects: that is the unresolved reversal/retention
  // policy (census-trust.md §12.7, D-REVERSAL), and taking it here would be
  // deciding it.
  const { error } = await sc.from("profiles")
    .update({
      verified: false,
      verification_status: "unverified",
      verified_at: null,
      verification_level: "none",
    })
    .eq("id", userId);

  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ ok: true, verified: false });
});

/** POST /admin/users/:userId/warn — record a warning (does not change account status) */
router.post("/admin/users/:userId/warn", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;
  const reason: string | null = (req.body as any)?.reason ?? null;

  // `warn` is the one action whose ENTIRE effect is the audit row — every other
  // path writes a state change and audits alongside it, so a warn that answers 2xx
  // without that row leaves nothing behind (and an operator believes it landed).
  // Same helper, same fail-closed shape, same exposeDetail as every sibling path.
  //
  // TV-4a: a warn given in answer to a moderation report names it (`report_id`,
  // optional). The report is checked BEFORE the row is written — it must exist,
  // still be open or under review, and be about this user — so a refused link
  // writes nothing (lib/moderationAudit.ts checkActionReportLink). With 3705 the
  // link is also moderation_actions.report_id; without it, metadata only.
  const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId); if (!link.ok) { sendError(res, link.code, link.message); return; }
  const createdAt = new Date().toISOString();
  const auditR = await logModerationAction(sc, userId, adminUserId, "warn", reason, {
    target_type: "user",
    target_id: userId, ...link.metadata,
  });
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  // Built from what was written rather than read back: a read-back that fails
  // on a successful insert would report failure for a warn that did land, and
  // an operator retrying that turns one warning into two.
  res.status(201).json({
    action: {
      target_user_id: userId,
      action_type: "warn",
      reason,
      performed_by: adminUserId,
      created_at: createdAt,
    },
  });
});

/** POST /admin/users/:userId/restrict — restrict user interactions */
router.post("/admin/users/:userId/restrict", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;
  const reason: string | null = (req.body as any)?.reason ?? null;

  const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId); if (!link.ok) { sendError(res, link.code, link.message); return; } // audit first (fail-closed), once the report it cites is checked
  const auditR = await logModerationAction(sc, userId, adminUserId, "message_limit", reason, link.metadata);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  const { error: stateErr } = await sc.from("user_account_states")
    .upsert({ user_id: userId, state: "restricted", reason, set_by: adminUserId, created_at: new Date().toISOString() }, { onConflict: "user_id,state" });
  if (stateErr) { await recordModerationNotApplied(sc, { userId, actorId: adminUserId, actionType: "message_limit", auditId: auditR.id, error: stateErr.message }); sendError(res, "db_error", stateErr.message); return; }

  res.json({ ok: true, restricted: true });
});

/** POST /admin/users/:userId/suspend */
router.post("/admin/users/:userId/suspend", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;
  const reason: string | null = (req.body as any)?.reason ?? null;
  const rawExpiresAt: unknown | null = (req.body as any)?.expires_at ?? null;
  const now = new Date(); const end = parseRestrictionEnd(rawExpiresAt, now); const expiresAt: string | null = end.ok ? end.expiresAt : null; // normalised ISO instant; `"2099"` parsed as a date here and then failed the write, AFTER the audit row
  if (!end.ok) { sendError(res, "invalid_payload", end.message); return; }
  const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId); if (!link.ok) { sendError(res, link.code, link.message); return; } // audit first (fail-closed) — after the expires_at and report checks, so a refused suspension is never audited
  const auditR = await logModerationAction(sc, userId, adminUserId, "temporary_suspension", reason, link.metadata);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  // expires_at is the suspension's END: a real FUTURE instant, or omitted (until lifted). A past one would
  // record a suspension that is never in force, so it is refused (400) above, before anything is written.
  // The suspension IS the user_account_states row (lib/accountModeration.ts); profiles.account_status is
  // not written — its CHECK cannot hold 'suspended', so this route's old first write always failed 23514.
  const applied = await applyAccountRestriction(sc, { userId, kind: "suspended", reason, expiresAt, actorId: adminUserId, now });
  if (!applied.ok) { const voided = await recordModerationNotApplied(sc, { userId, actorId: adminUserId, actionType: "temporary_suspension", auditId: auditR.id, error: applied.error, now }); sendError(res, "db_error", `Suspension write failed: ${applied.error}. Nothing is in force — retry.${notAppliedAuditNote(voided)}`, { exposeDetail: true }); return; }

  // Charge the adjudicated finding to the trust engine — only once the suspension is in force. A
  // confirmed suspension cost the user ZERO trust before the charge existed: every moderation route
  // wrote its audit row and stopped. Keyed on the audit row id so one adjudication charges once.
  // Fire-and-forget — moderation must not fail because trust bookkeeping did.
  if (auditR.id) {
    const t = TRUST_EVENT_TYPES.BEHAVIOR_REPORT_CONFIRMED;
    void recordAdjudicatedTrustEvent(sc, adminUserId, {
      userId,
      eventType: "behavior_report_confirmed",
      category: t.category,
      delta: t.delta,
      severity: t.severity,
      sourceType: "moderation",
      sourceId: auditR.id,
      dedupWindowHours: 24 * 365,
      metadata: { actionType: "temporary_suspension", reason: reason ?? null },
    }).catch(() => {});
  }

  if (applied.sessionLock === "failed") {
    req.log?.error?.({ err: applied.sessionLockError, userId }, "suspend: auth session lock failed — API refusal holds");
  }

  res.json({ ok: true, suspended: true, expiresAt, sessionLock: applied.sessionLock });
});

/** POST /admin/users/:userId/ban */
router.post("/admin/users/:userId/ban", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;
  const reason: string | null = (req.body as any)?.reason ?? null;
  const now = new Date();

  const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId); if (!link.ok) { sendError(res, link.code, link.message); return; } const said = withBanOffence(req.body, link.metadata); if (!said.ok) { sendError(res, "invalid_payload", said.message); return; } // audit first (fail-closed), once the report it cites is checked
  const auditR = await logModerationAction(sc, userId, adminUserId, "permanent_ban", reason, said.metadata);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  // The ban IS the user_account_states row (lib/accountModeration.ts) — the one authoritative
  // moderation state, read by every auth gate. profiles.account_status is not written: its CHECK cannot
  // hold 'banned', so the update this route used to make FIRST failed 23514 on every call (never a ban).
  const applied = await applyAccountRestriction(sc, { userId, kind: "banned", reason, expiresAt: null, actorId: adminUserId, now });
  if (!applied.ok) { const voided = await recordModerationNotApplied(sc, { userId, actorId: adminUserId, actionType: "permanent_ban", auditId: auditR.id, error: applied.error, now }); sendError(res, "db_error", `Ban write failed: ${applied.error}. Nothing is in force — retry.${notAppliedAuditNote(voided)}`, { exposeDetail: true }); return; }

  // Charge the adjudicated finding to the trust engine — only now that the ban is in force. A confirmed
  // ban cost the user ZERO trust before this: every moderation route wrote its audit row and stopped.
  // Keyed on the audit row id so one adjudication charges once. Fire-and-forget — moderation must not
  // fail because trust bookkeeping did.
  if (auditR.id) {
    const t = TRUST_EVENT_TYPES.BEHAVIOR_REPORT_CONFIRMED;
    void recordAdjudicatedTrustEvent(sc, adminUserId, {
      userId,
      eventType: "behavior_report_confirmed",
      category: t.category,
      delta: t.delta,
      severity: t.severity,
      sourceType: "moderation",
      sourceId: auditR.id,
      dedupWindowHours: 24 * 365,
      metadata: { actionType: "permanent_ban", reason: reason ?? null },
    }).catch(() => {});
  }

  // The API refusal is in force whatever the session lock did; a failed lock leaves only the client's
  // direct (RLS) access open until its access token expires, so it is reported, not hidden.
  if (applied.sessionLock === "failed") {
    req.log?.error?.({ err: applied.sessionLockError, userId }, "ban: auth session lock failed — API refusal holds");
  }
  res.json({ ok: true, banned: true, sessionLock: applied.sessionLock });
});

/** Reactivate a deactivated profile without lifting an independent sanction. */
router.post('/admin/users/:userId/reactivate-profile', async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const parsed = z.object({ deactivationId: z.string().uuid().nullable(), reason: z.string().trim().min(3).max(1000) }).safeParse(req.body);
  if (!z.string().uuid().safeParse(req.params.userId).success || !parsed.success) { sendError(res, 'invalid_payload', 'Select the current deactivation and provide a recovery reason.'); return; }
  const { data, error } = await admin.sc.rpc('reactivate_deactivated_account_admin', { p_actor: admin.userId, p_user: req.params.userId, p_state_id: parsed.data.deactivationId, p_reason: parsed.data.reason });
  if (error || !data || typeof data !== 'object') { sendError(res, 'upstream_error', 'Profile reactivation could not be confirmed.'); return; }
  if (data.ok !== true) { sendError(res, 'conflict', recoveryRefusalMessage(String(data.error))); return; }
  if (typeof data.alreadyReactivated !== 'boolean') { sendError(res, 'upstream_error', 'Profile reactivation receipt is invalid.'); return; }
  invalidateCompassHomeCache(req.params.userId);
  res.json({ reactivated: true, alreadyReactivated: data.alreadyReactivated });
});

/** POST /admin/users/:userId/restore — lift suspension or ban */
router.post("/admin/users/:userId/restore", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params; if (refusedOwnRestore(res, adminUserId, userId)) return; // before the log: nothing happened
  const reason: string | null = (req.body as any)?.reason ?? null;
  const now = new Date();

  // Audit first (fail-closed)
  const auditR = await logModerationAction(sc, userId, adminUserId, "account_restored", reason);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  // LIFT = REVOKE, NOT DELETE (lib/accountModeration.ts). Every in-force banned / suspended row gets
  // expires_at := now and STAYS — reason, set_by, created_at — so the sanction's history survives the
  // unban; the audit row above records who lifted it and why. This used to DELETE those rows and set
  // profiles.account_status = 'active', erasing the history and silently reactivating a deactivated or
  // pending-deletion account: that column is deletion/deactivation state, and is no longer written here.
  const revoked = await revokeAccountRestrictions(sc, { userId, now });
  if (!revoked.ok) { const voided = await recordModerationNotApplied(sc, { userId, actorId: adminUserId, actionType: "account_restored", auditId: auditR.id, error: revoked.error, now }); sendError(res, "db_error", `Restore write failed: ${revoked.error}. The restriction still stands — retry.${notAppliedAuditNote(voided)}`, { exposeDetail: true }); return; }
  void revokeModerationTrustConsequences(sc, adminUserId, userId, reason ?? "Account restored")
    .catch(() => {});
  // ↑ Reverse the trust consequences of the sanction being lifted — once the lift is written. This is
  // the half that had to exist BEFORE the charges above: confirming a behavior_report_confirmed event
  // writes a respect_safety ceiling of 40 with NO expiry, and nothing lifted a cap by source event — so
  // a reversed ban would have left that ceiling standing permanently. Scoped to
  // source_type='moderation', so an unrelated GPS or gaming finding still stands on its own evidence.
  // Fire-and-forget: trust bookkeeping never fails a restore, and it runs only after the lift is
  // written, so a refused restore (above) leaves the trust consequences in place with the restriction.

  // The API admits the account again from this moment. The auth-session lock must be cleared too, or the
  // account stays unable to sign in or refresh after its unban — so a failed unlock is an ERROR the admin
  // must see and retry (revocation is idempotent; the trust reversal is keyed and idempotent too),
  // never a 200.
  if (revoked.sessionLock === "failed") {
    req.log?.error?.({ err: revoked.sessionLockError, userId }, "restore: auth session unlock failed — account cannot sign in");
    sendError(res, "upstream_error", "Restriction lifted, but the auth session unlock failed. Retry.", { reason: "restriction_lifted_unlock_failed" });
    return;
  }

  res.json({ ok: true, restored: true, revoked: revoked.revoked, sessionLock: revoked.sessionLock });
});

/** POST /admin/users/:userId/restrict-bio — clear and lock the user's bio */
router.post("/admin/users/:userId/restrict-bio", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;
  const reason: string | null = (req.body as any)?.reason ?? null;

  const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId); if (!link.ok) { sendError(res, link.code, link.message); return; } // audit first (fail-closed), once the report it cites is checked
  const auditR = await logModerationAction(sc, userId, adminUserId, "bio_restricted", reason ?? "Bio removed by admin", link.metadata);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  const { error } = await sc.from("profiles").update({ bio: null }).eq("id", userId);
  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ ok: true, bioRestricted: true });
});

/** POST /admin/users/:userId/restrict-messaging — prevent user from initiating messages */
router.post("/admin/users/:userId/restrict-messaging", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;
  const reason: string | null = (req.body as any)?.reason ?? null;

  const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId); if (!link.ok) { sendError(res, link.code, link.message); return; } // audit first (fail-closed), once the report it cites is checked
  const auditR = await logModerationAction(sc, userId, adminUserId, "messaging_restricted", reason ?? "Messaging restricted by admin", link.metadata);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; } if (!(await messagingStopped(req, res, sc, userId))) return; // same line: admin.ts is cited by line

  const now = new Date().toISOString();
  const { error } = await sc.from("profile_privacy_settings")
    .upsert({ user_id: userId, allow_messages_from: "nobody", updated_at: now }, { onConflict: "user_id" });
  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ ok: true, messagingRestricted: true });
});

/** POST /admin/users/:userId/restrict-visibility — force profile to private */
router.post("/admin/users/:userId/restrict-visibility", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;
  const reason: string | null = (req.body as any)?.reason ?? null;

  const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId); if (!link.ok) { sendError(res, link.code, link.message); return; } // audit first (fail-closed), once the report it cites is checked
  const auditR = await logModerationAction(sc, userId, adminUserId, "visibility_restricted", reason ?? "Profile visibility restricted by admin", link.metadata);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  const now = new Date().toISOString();
  const { error } = await sc.from("profile_privacy_settings")
    .upsert({ user_id: userId, profile_visibility: "private", allow_profile_discovery: false, updated_at: now }, { onConflict: "user_id" });
  if (error) { sendError(res, "db_error", error.message); return; } if (!(await privateEverywhere(req, res, sc, userId, now))) return; // same line: admin.ts is cited by line
  res.json({ ok: true, visibilityRestricted: true });
});

/** POST /admin/users/:userId/hide-posts — hide all posts from public discovery */
router.post("/admin/users/:userId/hide-posts", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;
  const reason: string | null = (req.body as any)?.reason ?? null;

  const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId); if (!link.ok) { sendError(res, link.code, link.message); return; } // audit first (fail-closed), once the report it cites is checked
  const auditR = await logModerationAction(sc, userId, adminUserId, "posts_hidden", reason ?? "Posts hidden by admin", link.metadata);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  const now = new Date().toISOString();
  const { error } = await sc.from("profile_privacy_settings")
    .upsert({ user_id: userId, show_posts: false, updated_at: now }, { onConflict: "user_id" });
  if (error) { sendError(res, "db_error", error.message); return; }
  res.json({ ok: true, postsHidden: true });
});

/**
 * Remove the Storage object behind a profile-media column, then report what
 * happened so the caller can decide whether it is safe to null the column.
 *
 * FAIL LOUD, not fail open. The previous implementation searched the stored
 * value for `/object/public/<bucket>/` and, when that was absent, skipped the
 * storage delete and nulled the column anyway. Live data (2026-08-09) shows
 * that branch was the common one, not the rare one: `avatar_url` holds a
 * bucket-qualified path (`profile-media/avatars/…`) for values written by the
 * current upload endpoints, and the old marker never matched those. The column
 * is the only pointer to the object, so nulling it after a skipped delete
 * orphaned the file permanently and silently.
 *
 * `external` is a success, not a skip: 25 of 30 avatars are seed URLs on
 * picsum/unsplash/dicebear where no object of ours exists. Distinguishing that
 * from "could not parse" is the whole point of the return type.
 */
async function removeProfileMediaObject(
  sc: any,
  storedUrl: string | null,
  field: "avatar" | "cover",
  targetUserId: string,
  req: any,
): Promise<{ ok: true; outcome: string } | { ok: false; error: string }> {
  const ref = resolveStoragePath(storedUrl, PROFILE_MEDIA_BUCKET);

  switch (ref.kind) {
    case "none":
      return { ok: true, outcome: "no_media" };

    case "external":
      // Nothing of ours to delete. Clearing the column is the whole operation.
      return { ok: true, outcome: "external_reference" };

    case "unresolvable":
      req?.log?.error?.(
        { field, targetUserId, storedLength: ref.value.length },
        "admin media delete: cannot derive a storage path from the stored value",
      );
      return {
        ok: false,
        error:
          `Cannot derive a storage path for ${field} from the stored value. ` +
          `Refusing to clear the column, because doing so would ` +
          `orphan the object with nothing left pointing at it. Fix the stored ` +
          `value or delete the object manually.`,
      };

    case "path": { // Only the file of the profile in question: the path names its owner. Another file stays where it is; the column is still cleared.
      if (!isOwnStoredFile(PROFILE_MEDIA_BUCKET, ref.path, targetUserId)) { req?.log?.warn?.({ field }, "admin media delete: the stored file does not carry this profile's owner in its path, kept"); return { ok: true, outcome: "object_kept" }; } const { error } = await sc.storage.from(PROFILE_MEDIA_BUCKET).remove([ref.path]);
      if (error) {
        req?.log?.error?.(
          { field, targetUserId, path: ref.path, err: error },
          "admin media delete: storage removal failed",
        );
        return {
          ok: false,
          error:
            `Storage removal failed for ${field} (${ref.path}): ${error.message}. ` +
            `The column was left intact so the object can still be found.`,
        };
      }
      return { ok: true, outcome: "object_deleted" };
    }
  }
}

/**
 * Admin removal of profile media → CONTENT_REMOVED, via the adjudicated path
 * (the removal IS the finding; the admin confirms it in the same request and
 * is recorded as the reviewer, never the subject). Delta and severity come
 * from the vocabulary; the ceiling (content_quality 50 for 30 days) from
 * TrustCapService.applyEventCaps on confirm. Reversible per user through
 * revokeModerationTrustConsequences (source_type='moderation').
 */
function emitProfileMediaRemovedTrustEvent(
  sc: any,
  adminUserId: string,
  targetUserId: string,
  auditId: string | undefined,
  field: "avatar" | "cover",
  outcome: string,
  reason: string | null,
): void {
  if (!auditId || outcome === "no_media") return;
  const t = TRUST_EVENT_TYPES.CONTENT_REMOVED;
  void recordAdjudicatedTrustEvent(sc, adminUserId, {
    userId: targetUserId,
    eventType: "content_removed",
    category: t.category,
    delta: t.delta,
    severity: t.severity,
    sourceType: "moderation",
    sourceId: auditId,
    dedupWindowHours: 24 * 365,
    metadata: { actionType: `${field}_removed`, moderationActionId: auditId, storageOutcome: outcome, reason: reason ?? null },
  }).catch(() => {});
}

/** DELETE /admin/users/:userId/avatar — remove a user's avatar (admin action) */
router.delete("/admin/users/:userId/avatar", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;
  const reason: string | null = (req.body as any)?.reason ?? null;

  const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId); if (!link.ok) { sendError(res, link.code, link.message); return; } // audit first (fail-closed), once the report it cites is checked
  const auditR = await logModerationAction(sc, userId, adminUserId, "content_removed", reason ?? "Avatar removed by admin", link.metadata);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  // Remove the storage object BEFORE nulling the column. Ordering matters: the
  // column is the only record of where the object lives, so nulling first and
  // failing second would strand the object with nothing left pointing at it.
  const { data: profileRow, error: readErr } = await sc
    .from("profiles").select("avatar_url").eq("id", userId).maybeSingle();
  if (readErr) { sendError(res, "db_error", readErr.message); return; }

  const removal = await removeProfileMediaObject(
    sc, (profileRow as any)?.avatar_url ?? null, "avatar", userId, req,
  );
  if (!removal.ok) { sendError(res, "db_error", removal.error, { exposeDetail: true }); return; }

  const { error } = await sc.from("profiles").update({ avatar_url: null }).eq("id", userId);
  if (error) { sendError(res, "db_error", error.message); return; }

  // Trust: charged only when something was actually removed. `no_media` means
  // the column was already empty — a replayed delete, or nothing to remove —
  // and removing nothing is not a finding. Keyed on the audit row, which is
  // the record of THIS removal; a later re-upload removed again is a second
  // finding with its own row. Fire-and-forget.
  emitProfileMediaRemovedTrustEvent(sc, adminUserId, userId, auditR.id, "avatar", removal.outcome, reason);
  res.json({ ok: true, storage: removal.outcome });
});

/** DELETE /admin/users/:userId/cover — remove a user's cover photo (admin action) */
router.delete("/admin/users/:userId/cover", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const { userId } = req.params;
  const reason: string | null = (req.body as any)?.reason ?? null;

  const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId); if (!link.ok) { sendError(res, link.code, link.message); return; } // audit first (fail-closed), once the report it cites is checked
  const auditR = await logModerationAction(sc, userId, adminUserId, "content_removed", reason ?? "Cover photo removed by admin", link.metadata);
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  const { data: profileRow, error: readErr } = await sc
    .from("profiles").select("cover_photo_url").eq("id", userId).maybeSingle();
  if (readErr) { sendError(res, "db_error", readErr.message); return; }

  const removal = await removeProfileMediaObject(
    sc, (profileRow as any)?.cover_photo_url ?? null, "cover", userId, req,
  );
  if (!removal.ok) { sendError(res, "db_error", removal.error, { exposeDetail: true }); return; }

  const { error } = await sc.from("profiles").update({ cover_photo_url: null }).eq("id", userId);
  if (error) { sendError(res, "db_error", error.message); return; }

  emitProfileMediaRemovedTrustEvent(sc, adminUserId, userId, auditR.id, "cover", removal.outcome, reason);
  res.json({ ok: true, storage: removal.outcome });
});

// ── Admin moderation_reports queue ────────────────────────────────────────────
// GET /admin/moderation/reports — filter by subject_type / status / category (an
// unknown value is a 400, never an empty page); every row carries a
// `subject_snapshot` (lib/moderationReportSnapshots.ts). The route that ACTS on
// a row, POST /admin/moderation/reports/:id/review, is at the foot of this file:
// lines above the reports routes are cited by a commit-pinned record
// (docs/architecture/trust-unproduced-vocabulary.md) and must not move.
// A snapshot is ok / not_found / unavailable / unsupported — a failed read is
// never dressed as missing content — and place rows keep `place_name` /
// `place_address` for existing readers.
/** GET /admin/moderation/reports — paginated moderation_reports with filters and subject snapshots */
const reportPage = z.object({
  page: z.string().regex(/^[1-9]\d*$/).default("1").transform(Number),
  limit: z.string().regex(/^[1-9]\d*$/).default("50").transform(value => Math.min(Number(value), 100)),
}).refine(({ page, limit }) => Number.isSafeInteger(page * limit));

router.get("/admin/moderation/reports", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const parsed = reportPage.safeParse(req.query);
  if (!parsed.success) { sendError(res, "invalid_payload", "Invalid report page or limit."); return; }
  const { page, limit } = parsed.data;
  res.set("Cache-Control", "private, no-store");
  const subjectType = (req.query.subject_type as string | undefined) || "all";
  const status      = (req.query.status as string | undefined) || null;
  const category    = (req.query.category as string | undefined) || "all";

  if (status && status !== "all" && !(MODERATION_REPORT_STATUSES as readonly string[]).includes(status)) {
    sendError(res, "invalid_payload", `Unknown status '${status}'. One of: ${MODERATION_REPORT_STATUSES.join(", ")}, all`);
    return;
  }
  if (category !== "all" && !(MODERATION_REPORT_CATEGORIES as readonly string[]).includes(category)) {
    sendError(res, "invalid_payload", `Unknown category '${category}'. One of: ${MODERATION_REPORT_CATEGORIES.join(", ")}, all`);
    return;
  }

  let query = sc
    .from("moderation_reports")
    .select(
      "id, reporter_id, subject_type, subject_id, subject_user_id, category, details, image_url, status, created_at, resolved_at",
      { count: "exact" },
    )
    .order("created_at", { ascending: false }).order("id", { ascending: false })
    .range((page - 1) * limit, page * limit - 1);

  if (subjectType && subjectType !== "all") query = query.eq("subject_type", subjectType);
  if (status && status !== "all") query = query.eq("status", status);
  if (category !== "all") query = query.eq("category", category); const kept = await keptReportsOr500(req, res, sc, admin.userId, "moderation_reports", (q) => [["subject_type", subjectType], ["status", status], ["category", category]].reduce((n, [column, value]) => (value && value !== "all" ? n.eq(column, value) : n), q), { tolerant: true }); if (!kept) return;

  const { data, error, count } = await readWithoutKept(kept, (ids) => leaveOutIds(query, ids), { from: (page - 1) * limit, limit }); // not what concerns this administrator (lib/adminOwnCases.ts): neither shown nor counted
  if (error) { sendError(res, "db_error", error.message); return; } const total = exactListCount(count, data); // a queue whose total is unknown is refused, never `count ?? 0`
  if (total === null) { sendError(res, "db_error", "The moderation report list answered without an exact total. A queue page with no total is not served: it would hide every report past it. Retry.", { exposeDetail: true }); return; }
  const rows: any[] = data ?? []; // with `ownerUnknown` it may be about this administrator: the report is shown, but not who sent it or what they wrote
  const { snapshots, failedTypes } = await loadModerationSubjectSnapshots(sc, rows); const { captures, unavailable: capturesUnavailable } = await loadCapturedReportContent(sc, rows.filter((r) => !r.ownerUnknown).map((r) => String(r.id))); // Q-L23: the content as it was when reported, moderators only

  const enriched = rows.map(({ image_url, ...rest }) => { const r: any = { ...rest, photos: photosOfReport({ image_url, details: rest.details }).length }; // how many: GET …/:id/photos below opens them
    const snap = snapshots.get(r.id) ?? { state: "unsupported" as const };
    if (r.subject_type !== "place") return { ...r, subject_snapshot: snap, captured_content: captures.get(String(r.id)) ?? { state: "none" } };
    return {
      ...r,
      subject_snapshot: snap, captured_content: captures.get(String(r.id)) ?? { state: "none" },
      place_name:    snap.state === "ok" ? ((snap as any).name ?? null) : null,
      place_address: snap.state === "ok" ? ((snap as any).address ?? null) : null,
    };
  });

  void logAdminAccess(sc, admin.userId, "profile", "list", "view", accessReason(req));
  res.json({
    reports: enriched,
    total,
    page,
    // Named, so a client cannot read a page with failed snapshot reads as a
    // complete one.
    ...(failedTypes.length > 0 ? { snapshotsUnavailableFor: failedTypes } : {}), ...(capturesUnavailable ? { capturedContentUnavailable: true } : {}),
  });
});

// ── Admin report moderation routes ────────────────────────────────────────────
//
// GET  /admin/reports              — paginated list (filterable by type, status)
// POST /admin/reports/:id/resolve  — mark resolved with action + notes
// POST /admin/reports/:id/dismiss  — dismiss with notes

/** GET /admin/reports — paginated report list with optional type/status filters */
router.get("/admin/reports", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const parsed = reportPage.safeParse(req.query);
  if (!parsed.success) { sendError(res, "invalid_payload", "Invalid report page or limit."); return; }
  const { page, limit } = parsed.data;
  res.set("Cache-Control", "private, no-store");
  const type   = (req.query.type   as string | undefined) || null;
  const all = req.query.view === "all";
  if (req.query.view !== undefined && (!all || req.query.status !== undefined)) {
    sendError(res, "invalid_payload", "Use view=all without a status, or filter by a single status."); return;
  }
  const status = (req.query.status as string | undefined) || "open";
  if (!(LEGACY_REPORT_STATUSES as readonly string[]).includes(status)) { sendError(res, "invalid_payload", `Unknown status '${status}'. One of: ${LEGACY_REPORT_STATUSES.join(", ")}`); return; } // a word no report carries is refused by name, never answered with an empty page
  let query = sc
    .from("reports")
    .select("id, reporter_id, target_type, target_id, reason_code, reason_detail, severity, status, created_at, reviewed_at, reviewed_by, moderation_notes", { count: "exact" })
    .order("created_at", { ascending: false }).order("id", { ascending: false })
    .range((page - 1) * limit, page * limit - 1);

  if (type)   query = query.eq("target_type", type);
  if (!all) query = query.eq("status", status); const kept = await keptReportsOr500(req, res, sc, admin.userId, "reports", (q) => { const n = type ? q.eq("target_type", type) : q; return all ? n : n.eq("status", status); }); if (!kept) return;

  const { data, error, count } = await readWithoutKept(kept, (ids) => leaveOutIds(query, ids), { from: (page - 1) * limit, limit }); // not what concerns this administrator (lib/adminOwnCases.ts): neither shown nor counted
  if (error) { sendError(res, "db_error", error.message); return; } const total = exactListCount(count, data); // never `count ?? 0`: the client paginates on it
  if (total === null) { sendError(res, "db_error", "The report list answered without an exact total. A queue page with no total is not served: it would hide every report past it. Retry.", { exposeDetail: true }); return; } void logAdminAccess(sc, admin.userId, "profile", "list", "view", accessReason(req));
  res.json({ reports: data, total, page, ...(all ? { view: "all" } : {}) });
});

const resolveReportSchema = z.object({
  action: z.string().max(100),
  notes:  z.string().max(1000).optional().nullable(),
  /**
   * Explicit adjudication: the admin confirms the report was FOUNDED. `action`
   * is free text (the admin client passes whatever was typed into the resolve
   * prompt), so "resolved" alone cannot be read as "upheld" — an admin can
   * resolve with "no action needed". Only `upheld: true` charges the content
   * owner (message_report_confirmed for a message report). Absent or false is
   * inert: the report resolves exactly as before and no trust event is
   * written. The admin client does not send this yet — enabling it is a
   * one-line client change, and whether every resolve should default to
   * upheld is an owner decision (see the Trust report).
   */
  upheld: z.boolean().optional(),
});

/** POST /admin/reports/:id/resolve */
router.post("/admin/reports/:id/resolve", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;

  const parsed = resolveReportSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }
  if (await refusedAsOwnReport(req, res, sc, adminUserId, "reports", req.params.id, "Report not found or already closed (resolved or dismissed)")) return;
  // target_type is needed as well as target_id: the audit row names the content
  // OWNER, and which table to look in depends on the type.
  const { data: reportRow, error: fetchErr } = await sc
    .from("reports")
    .select(LEGACY_REPORT_CLOSE_READ) // + the reviewer fields: a claim undone after a failed audit restores them
    .eq("id", req.params.id)
    .in("status", UNRESOLVED_REPORT_STATUSES) // open or in_review — `neq resolved` also let a DISMISSED report be re-resolved
    .maybeSingle();

  if (fetchErr) { sendError(res, "db_error", fetchErr.message); return; }
  if (!reportRow) { sendError(res, "not_found", "Report not found or already closed (resolved or dismissed)"); return; }

  // CLAIM first, then AUDIT, then undo the claim if the audit row cannot be
  // written (lib/legacyReportClose.ts) — the order POST /admin/moderation/
  // reports/:id/review uses. This route AUDITED FIRST until wave 5 (2026-10-18),
  // so a report someone else closed between the read and the write answered 409
  // having already written an audit row for a resolve that never happened.
  //   - claimed by someone else first: 409, and NOTHING is written;
  //   - the audit row fails: the report is restored to the status and reviewer
  //     it held when read, and the 500 says so; a failed restore is a 500 that
  //     says the report reads resolved with no audit row, to be fixed by hand.
  // The audit row still names the content OWNER (auditReportAction): target_id
  // went straight into target_user_id once, a FK to profiles(id), so every
  // non-user report 500'd here before it could ever be resolved.
  const moveR = await moveLegacyReport(sc, req, reportRow as LegacyReportRow, {
    to: "resolved",
    adminUserId,
    actionType: parsed.data.action,
    notes: parsed.data.notes ?? null,
  });
  if (moveR.outcome === "conflict") { sendError(res, "conflict", moveR.message); return; }
  if (moveR.outcome === "failed") { sendError(res, "db_error", moveR.message, { exposeDetail: true }); return; }
  const auditR = { audit: moveR.audit, ownerUserId: moveR.ownerUserId, id: moveR.auditId ?? undefined };
  const data = moveR.report;


  // Trust: an UPHELD report against a message charges the message's SENDER
  // (the accountable user auditReportAction resolved — never the reporter,
  // never the admin, who is recorded by recordAdjudicatedTrustEvent as the
  // confirming reviewer). Keyed on the MESSAGE id, so two reports against one
  // message confirm once; the report and audit row ride in metadata. The
  // status guard above (unresolved only) already makes a replayed
  // resolve a 404, so this cannot fire twice for one report. Only
  // `upheld: true` reaches here — see resolveReportSchema. Fire-and-forget.
  const targetType = (reportRow as any).target_type as string;
  if (parsed.data.upheld === true && targetType === "message" && auditR.audit === "recorded" && auditR.ownerUserId) {
    const t = TRUST_EVENT_TYPES.MESSAGE_REPORT_CONFIRMED;
    void recordAdjudicatedTrustEvent(sc, adminUserId, {
      userId: auditR.ownerUserId,
      eventType: "message_report_confirmed",
      category: t.category,
      delta: t.delta,
      severity: t.severity,
      sourceType: "moderation",
      sourceId: (reportRow as any).target_id as string,
      dedupWindowHours: 24 * 365,
      metadata: {
        actionType: "report_upheld",
        reportId: req.params.id,
        moderationActionId: auditR.id ?? null,
        targetType,
        targetId: (reportRow as any).target_id,
        action: parsed.data.action,
      },
    }).catch(() => {});
  }

  res.json({
    report: { id: (data as any).id, status: (data as any).status, reviewedAt: (data as any).reviewed_at },
    audit: auditR.audit,
  });
});

/** POST /admin/reports/:id/dismiss */
router.post("/admin/reports/:id/dismiss", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  const notes: string | null = (req.body as any)?.notes ?? null;
  if (await refusedAsOwnReport(req, res, sc, adminUserId, "reports", req.params.id, "Report not found or already closed (resolved or dismissed)")) return;
  // target_type as well as target_id — same reason as resolve above.
  const { data: reportRow, error: fetchErr } = await sc
    .from("reports")
    .select(LEGACY_REPORT_CLOSE_READ) // + the reviewer fields, for an undo
    .eq("id", req.params.id)
    .in("status", UNRESOLVED_REPORT_STATUSES) // open or in_review — `eq open` refused every in_review report the admin client offers to dismiss
    .maybeSingle();

  if (fetchErr) { sendError(res, "db_error", fetchErr.message); return; }
  if (!reportRow) { sendError(res, "not_found", "Report not found or already closed (resolved or dismissed)"); return; }

  // CLAIM first, then AUDIT (report_dismissed, against the content OWNER — the
  // same FK rule as resolve), then undo the claim if the audit row cannot be
  // written: the order resolve above uses (lib/legacyReportClose.ts).
  //
  // What each answer means:
  //   200  the report is dismissed, reviewed_by / reviewed_at name this admin,
  //        and `audit` says whether the audit row was recorded or skipped (no
  //        accountable owner, or an owner lookup that could not run);
  //   409  someone else moved the report first: NOTHING was written (this used
  //        to answer 409 after its audit row had already been written);
  //   500  the update or the audit failed: the message says whether the report
  //        was left as it was, restored, or left dismissed with no audit row.
  const moveR = await moveLegacyReport(sc, req, reportRow as LegacyReportRow, {
    to: "dismissed",
    adminUserId,
    actionType: "report_dismissed",
    notes,
  });
  if (moveR.outcome === "conflict") { sendError(res, "conflict", moveR.message); return; }
  if (moveR.outcome === "failed") { sendError(res, "db_error", moveR.message, { exposeDetail: true }); return; }

  res.json({ report: moveR.report, audit: moveR.audit });
});

/**
 * POST /admin/reports/:id/hide-content
 *
 * Hides the content item (post, message, etc.) referenced by this report from
 * all public feeds, without necessarily resolving the report.  Works by setting
 * the target item's visibility/status to a hidden state based on target_type.
 * Also moves an UNRESOLVED report to "in_review"; a resolved or dismissed one stays closed.
 *
 * Supported target_types:
 *   post  — sets posts.post_status = 'private', as a rejection does: its author cannot undo it (lib/postRejection.ts)
 *   trip  — sets trips.visibility = 'private'
 *   event — sets events.visibility = 'invite_only'
 *   (other types: report is moved to in_review but no content mutation is applied)
 */
router.post("/admin/reports/:id/hide-content", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;
  if (await refusedAsOwnReport(req, res, sc, adminUserId, "reports", req.params.id)) return;
  const { data: reportRow, error: fetchErr } = await sc
    .from("reports")
    .select("id, target_type, target_id, status")
    .eq("id", req.params.id)
    .maybeSingle();

  if (fetchErr) { sendError(res, "db_error", fetchErr.message); return; }
  if (!reportRow) { sendError(res, "not_found", "Report not found"); return; }

  const { target_type, target_id } = reportRow as { target_type: string; target_id: string };
  const reason: string = typeof (req.body as any)?.reason === "string"
    ? (req.body as any).reason.slice(0, 500)
    : "Content hidden by admin";

  const now = new Date().toISOString(); const { data: post, error: unread } = target_type === "post" ? await sc.from("posts").select("status, deleted_at, post_status, visibility, postcard_draft_state, postcard_requested_visibility").eq("id", target_id).maybeSingle() : { data: null, error: null }; if (unread) { sendError(res, "db_error", unread.message); return; } if (post?.postcard_draft_state === "cancelled") { sendError(res, "conflict", "The author has discarded this postcard, so there is nothing to hide."); return; } if (post?.deleted_at || post?.status === "deleted") { sendError(res, "conflict", "This post has been deleted, so there is nothing to hide."); return; }

  // Audit against the content OWNER (fail-closed). This used to carry its own
  // owner-resolution block covering only post/trip/event, and fell back to
  // adminUserId when the owner could not be found — which satisfies the FK but
  // records the admin as the target of their own action. Now one shared rule,
  // and an unresolvable owner is reported rather than fabricated.
  const auditR = await auditReportAction(sc, req, {
    reportId: req.params.id,
    targetType: target_type,
    targetId: target_id,
    adminUserId,
    actionType: "content_removed",
    reason, ...(post ? { replaces: { previous_post_status: post.post_status } } : {}), // an approval finds the way back there (lib/postRejection.ts)
  });
  if (!auditR.ok) { sendError(res, "db_error", `Audit write failed: ${auditR.error}`, { exposeDetail: true }); return; }

  // Apply content mutation based on target type
  let contentHidden = false; const wasDown = post?.post_status === POST_REJECTED; // a post that a moderator had already taken down; its author knows
  if (target_type === "post") {
    // `.select("id")` is load-bearing: a report can name content that has since
    // been hard-deleted, and an UPDATE matching zero rows resolves with no
    // error. `contentHidden = true` therefore told the admin the post had been
    // removed AND — via the `if (contentHidden)` gate below — charged the
    // resolved owner a content_removed Trust penalty for a removal that never
    // happened. The kernel's trip path already answers TRIP_NOT_FOUND here; the
    // other target types now agree with it instead of contradicting it.
    const { data: hiddenRows, error } = await sc.from("posts")
      .update({ post_status: POST_REJECTED, ...draftColumns(post ?? {}, POST_REJECTED), updated_at: now })
      .eq("id", target_id).eq("post_status", post?.post_status ?? POST_REJECTED) // as it was read, and recorded
      .select("id");
    if (error) { sendError(res, "db_error", error.message); return; } if (post && !hiddenRows?.length) { sendError(res, "conflict", "This post changed while you decided, so it was not hidden. Please try again."); return; }
    contentHidden = Array.isArray(hiddenRows) && hiddenRows.length > 0; if (contentHidden) await syncPostPlace(sc, target_id); // the place only this post had added leaves the shared list with it
  } else if (target_type === "trip") {
    // Trip Kernel path (ADMIN_HIDE_TRIP, admin family: actor_role 'admin' AND
    // profiles.role = 'admin' — exactly requireAdmin's DEFAULT_ROLES, so the
    // kernel admits every caller the route admits). The kernel writes the same
    // two columns and records visibility_from + reason on the event. One
    // difference on THIS path only: a report whose target trip no longer
    // exists is TRIP_NOT_FOUND (404) where the direct update matched nothing
    // and reported contentHidden = true. Off => the direct update below.
    const kernelHide = await tripKernelClient(sc);
    let kernelHidden = false;
    if (kernelHide) {
      const env = readCommandEnvelope(req);
      if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
      const r = await executeTripCommand(kernelHide, {
        commandId: randomUUID(),
        tripId: target_id,
        actorUserId: adminUserId,
        actorRole: "admin",
        expectedTripVersion: env.expectedTripVersion,
        idempotencyKey: env.idempotencyKey,
        type: "ADMIN_HIDE_TRIP",
        payload: { reason, updated_at: now },
      });
      if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
      setTripVersionHeader(res, r.version);
      kernelHidden = true;
    }
    // trip-kernel:legacy-path — the flag-off twin of ADMIN_HIDE_TRIP above.
    // The type annotation uses a COMMA, not a semicolon: checkTripKernelWriters
    // binds the marker above to the statement that starts after the previous
    // `;`, so a `;` inside this annotation would cut the marker off from the
    // write it documents and the write would resurface as UNGATED.
    const hideRes: { data?: unknown, error: { message: string } | null } = kernelHidden
      ? { data: [{ id: target_id }], error: null }
      : await sc.from("trips")
        .update({ visibility: "private", updated_at: now })
        .eq("id", target_id)
        .select("id");
    if (hideRes.error) { sendError(res, "db_error", hideRes.error.message); return; }
    // Flag ON the kernel has already refused a missing trip with TRIP_NOT_FOUND,
    // so reaching here means it hid one. Flag OFF the same refusal has to come
    // from the affected-row count, or the legacy twin keeps reporting a removal
    // the gated path would have rejected.
    contentHidden = Array.isArray(hideRes.data) && hideRes.data.length > 0;
  } else if (target_type === "event") {
    // census-trust (wave 5): this hide was a raw UNRECORDED update (no event_activity_log row), so nothing could tell it held — the host's PATCH un-hid it, and no restore could reverse it. It is now the moderate route's hide: claimed, recorded (admin_hide, from / to visibility, via: report), undone if that record cannot be written.
    const { data: hEv, error: hReadErr } = await sc.from("events").select("id, host_id, title, state, visibility, featured").eq("id", target_id).maybeSingle(); if (hReadErr) { sendError(res, "degraded_unavailable", "The event could not be read right now, so it was not hidden. Please try again."); return; }
    const hid = !hEv ? null : await applyEventModeration(sc, req, hEv as ModeratedEventRow, { changes: { visibility: "invite_only" }, now, activityAction: "admin_hide",
      writeActivity: (st) => sc.from("event_activity_log").insert({ event_id: target_id, actor_id: adminUserId, action: "admin_hide", metadata: { reason, via: "report", report_id: req.params.id, ...st } }).select("id"), writeAudit: () => Promise.resolve({ error: null }) }); // the moderation_actions row (content_removed) is auditReportAction's, written above
    if (hid && hid.outcome === "conflict") { sendError(res, "conflict", hid.message); return; } if (hid && hid.outcome !== "applied") { sendError(res, "db_error", hid.message, { exposeDetail: true }); return; }
    contentHidden = hid !== null; // no row (the event is gone) hid nothing, as the affected-row count said
  }

  if (!contentHidden && ["post", "trip", "event"].includes(target_type)) {
    req.log.error(
      { reportId: req.params.id, targetType: target_type, targetId: target_id, adminUserId },
      "content_removed matched no row — the content was NOT hidden and no Trust charge is recorded",
    );
  }

  // Trust: content was actually removed from public view (post/trip/event —
  // the branches above; a target type with no mutation removes nothing and
  // charges nothing). Subject = the content OWNER auditReportAction resolved;
  // the admin is provenance. Keyed on the CONTENT id rather than the audit row:
  // this route has no status guard, so a second click writes a second audit
  // row, and keying on that would charge twice for one removal. One content
  // item, one content_removed. Fire-and-forget.
  if (contentHidden && auditR.audit === "recorded" && auditR.ownerUserId) {
    const t = TRUST_EVENT_TYPES.CONTENT_REMOVED;
    void recordAdjudicatedTrustEvent(sc, adminUserId, {
      userId: auditR.ownerUserId,
      eventType: "content_removed",
      category: t.category,
      delta: t.delta,
      severity: t.severity,
      sourceType: "moderation",
      sourceId: target_id,
      dedupWindowHours: 24 * 365,
      metadata: {
        actionType: "content_removed",
        reportId: req.params.id,
        moderationActionId: auditR.id ?? null,
        targetType: target_type,
        targetId: target_id,
        reason,
      },
    }).catch(() => {});
  }

  // Move the report to in_review — only an UNRESOLVED one moves (lib/moderationCounts.ts): a closed report is never reopened. `status` answers what the row holds.
  const { data: movedRows, error: moveErr } = await sc.from("reports")
    .update({ status: "in_review", updated_at: now })
    .eq("id", req.params.id).in("status", UNRESOLVED_REPORT_STATUSES).select("id");
  const prevStatus = String((reportRow as any).status); const closed = !(UNRESOLVED_REPORT_STATUSES as readonly string[]).includes(prevStatus); const moved = !moveErr && Array.isArray(movedRows) && movedRows.length === 1;
  if (!moved && !closed) req.log.error({ err: moveErr ?? null, reportId: req.params.id, prevStatus }, "hide-content: the report was NOT moved to in_review — its status is unknown, not claimed");
  const notified = target_type === "post" && contentHidden && !wasDown && auditR.ownerUserId ? await tellAuthorPostTakenDown(sc, { id: target_id, authorId: auditR.ownerUserId }, typeof req.body?.reason === "string" ? req.body.reason.slice(0, 500) : undefined, req.log) : undefined; res.json({ reportId: req.params.id, targetType: target_type, targetId: target_id, contentHidden, status: moved ? "in_review" : closed ? prevStatus : null, ...(notified === undefined ? {} : { notified }) });
});

// ── Admin deletion request queue ──────────────────────────────────────────────
//
// GET  /admin/deletion-requests           — pending deletion requests
// POST /admin/deletion-requests/:id/execute — anonymize + delete

/** GET /admin/deletion-requests — pending account deletion requests */
router.get("/admin/deletion-requests", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const limit = Math.min(100, Number(req.query.limit) || 50);

  const { data, error } = await sc
    .from("user_deletion_requests")
    .select("deletion_request_id, user_id, requested_at, scheduled_at, status, recovery_generation, recovery_verified, execution_started_at, execution_subject_id")
    .in("status", ["pending", "executing", "failed"])
    .order("requested_at", { ascending: true })
    .limit(limit);

  if (error) { sendError(res, "db_error", error.message); return; }
  const neverReported = (r: any) => r.status === "executing" && !!r.user_id && !r.execution_subject_id, canRelease = (data ?? []).some(neverReported) && await releaseReady(sc); // The stable receipt survives the profile FK becoming NULL after Auth erase.
  const rows = (data ?? []).map(({ execution_subject_id, ...r }: any) => ({
    ...r, id: r.deletion_request_id, can_reconcile: r.status === "executing" && !!execution_subject_id, can_release: canRelease && neverReported({ ...r, execution_subject_id }),
  }));
  void logAdminAccess(sc, admin.userId, "profile", "list", "view", accessReason(req));
  res.json({ requests: rows, total: rows.length, deletion_enabled: accountDeletionEnabled() });
});

const accountRecoveryCommand = z.object({ generation: z.string().uuid(), reason: z.string().trim().min(3).max(1000) });
router.post('/admin/deletion-requests/:id/recover', async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true }); if (!admin) return;
  const body = accountRecoveryCommand.safeParse(req.body);
  if (!body.success || !z.string().uuid().safeParse(req.params.id).success) { sendError(res, 'invalid_payload', 'Select the current deletion and enter a recovery reason.'); return; }
  const result = await recoverDeletedAccount(admin.sc, { actorId: admin.userId, userId: String(req.params.id), generation: body.data.generation, reason: body.data.reason });
  if (result.kind === 'unavailable') { sendError(res, 'upstream_error', 'Recovery could not be confirmed. Refresh before retrying.'); return; }
  if (result.kind === 'refused') { sendError(res, 'conflict', recoveryRefusalMessage(result.reason)); return; }
  invalidateCompassHomeCache(String(req.params.id));
  res.json({ ok: true, recovered: true, alreadyRecovered: result.alreadyRecovered, accountStatus: result.accountStatus,
    userId: String(req.params.id), generation: body.data.generation });
});

/** Result reconciliation performs no provider or domain erase. An attempt that never reported back is released here (4455). */
router.post('/admin/deletion-requests/:id/reconcile', async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true }); if (!admin) return;
  const body = accountRecoveryCommand.safeParse(req.body);
  if (!body.success || !z.string().uuid().safeParse(req.params.id).success) { sendError(res, 'invalid_payload', 'Select the current receipt and enter a reconciliation reason.'); return; }
  const result = await reconcileAccountDeletion(admin.sc, String(req.params.id), {
    actorId: admin.userId, generation: body.data.generation, reason: body.data.reason,
  }); if (!result.ok && result.error === 'terminal_dispatch_unverified' && await answeredByRelease(res, admin, String(req.params.id), body.data)) return;
  if (!result.ok) { sendError(res, 'conflict', 'Deletion remains on hold. Check the original receipt before taking further action.', { exposeDetail: true }); return; }
  res.json({ ok: true, completed: true, alreadyCompleted: result.alreadyCompleted, marks: await receiptMarks(admin.sc, String(req.params.id)),
    deletionRequestId: String(req.params.id), generation: body.data.generation });
});

/** POST /admin/deletion-requests/:id/execute — anonymize user data and mark completed */
router.post("/admin/deletion-requests/:id/execute", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;

  const body = accountRecoveryCommand.safeParse(req.body);
  if (!body.success || !z.string().uuid().safeParse(req.params.id).success) { sendError(res, 'invalid_payload', 'Select the current deletion and enter a permanent deletion reason.'); return; }
  const userId = String(req.params.id);
  // The shared owner commits the authorization audit and claim before erasure.
  const outcome = await executeAccountDeletion(sc, userId, {
    actorId: adminUserId, generation: body.data.generation, reason: body.data.reason,
  });

  // Profile city/visibility changed — drop any cached Compass Home payload
  // so the deleted account never serves stale personalised content.
  invalidateCompassHomeCache(userId); const held = erasureHoldRefusal(outcome); if (held) { res.status(409).json({ error: 'conflict', message: held, warnings: outcome.warnings }); return; }

  if (!outcome.ok || !outcome.deletionRequestId || outcome.userId !== userId) {
    res.status(500).json({ error: "db_error", message: `Account deletion could not be confirmed. ${outcome.deletionRequestId ? `${RECOVERY_CLOSED} ` : ""}Refresh the original request before taking further action.`, warnings: outcome.warnings });
    return;
  }

  // Provider diagnostics may contain personal data. Preserve the actual step
  // outcomes, including a lost Auth acknowledgement followed by settlement.
  res.json({
    ok: true,
    userId: outcome.userId,
    deletionRequestId: outcome.deletionRequestId,
    generation: body.data.generation,
    executedAt: outcome.executedAt,
    stepCount: outcome.steps.length,
    steps: outcome.steps.map(({ step, ok, count }) => ({ step, ok, count })),
    warnings: outcome.warnings, marks: await receiptMarks(sc, outcome.deletionRequestId),
  });
});

// ── Dev interaction tester ────────────────────────────────────────────────────
//
// GET /admin/dev/interaction-test
//   ?viewerUserId=<uuid>&targetUserId=<uuid>&sourceType=<string>&sourceId=<uuid>
//
// Returns the full permission context for a viewer → target pair.
// Admin-gated. Intended for QA and integration debugging only.

router.get("/admin/dev/interaction-test", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const viewerUserId  = (req.query.viewerUserId  as string | undefined) ?? "";
  const targetUserId  = (req.query.targetUserId  as string | undefined) ?? "";
  const sourceType    = (req.query.sourceType    as string | undefined) ?? null;
  const sourceId      = (req.query.sourceId      as string | undefined) ?? null;

  const { isUuid } = await import("../lib/followDecisions.js");
  if (!isUuid(viewerUserId)) { sendError(res, "invalid_payload", "viewerUserId must be a valid UUID"); return; }
  if (!isUuid(targetUserId)) { sendError(res, "invalid_payload", "targetUserId must be a valid UUID"); return; }

  const { resolveInteractionPermissions } = await import("../services/interactionPermissions.js");

  try {
    const permissions = await resolveInteractionPermissions(sc, viewerUserId, targetUserId, {
      sourceType,
      sourceId,
    });
    res.json(permissions);
  } catch (err) {
    req.log.error({ err }, "admin/dev/interaction-test: resolver failed");
    sendError(res, "db_error", "Failed to resolve interaction permissions", { exposeDetail: true });
  }
});


// ===========================================================================
// Admin trip routes
// ===========================================================================

/**
 * GET /admin/trips
 *
 * Returns the UNRESOLVED trip reports grouped by trip, newest first, a page at a
 * time (?page, ?limit — as /admin/reports), with `total` = every unresolved trip
 * report. `pendingReports` counts the reports on THIS page. A trip that no longer exists keeps its reports in the queue (tripMissing).
 */
router.get("/admin/trips", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const sc = admin.sc;
  const page = Math.max(1, Number(req.query.page) || 1); const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50)); const offset = (page - 1) * limit; const kept = await keptReportsOr500(req, res, sc, admin.userId, "reports", (q) => q.eq("target_type", "trip").in("status", UNRESOLVED_REPORT_STATUSES), { list: "The reported trips" }); if (!kept) return; // paged like /admin/reports: this read had NO limit, so PostgREST's row cap cut the queue with no sign
  const { data: reports, error, count } = await readWithoutKept(kept, (ids) => leaveOutIds(sc
    .from("reports")
    .select("id, target_id, reason_code, severity, status, created_at", { count: "exact" }), ids)
    .eq("target_type", "trip")
    .in("status", UNRESOLVED_REPORT_STATUSES) // open or in_review (lib/moderationCounts.ts) — 'pending' is a word no trip report carries
    .order("created_at", { ascending: false }).range(offset, offset + limit - 1), { from: offset, limit });
  const total = error ? null : exactListCount(count, reports, offset); // the queue's size, measured: never `count ?? 0`
  if (error) { sendError(res, "db_error", error.message); return; }
  if (total === null) { sendError(res, "db_error", "The reported-trips queue answered without an exact total. A queue page with no total is not served: it would hide every report past it. Retry.", { exposeDetail: true }); return; }
  if ((reports as any[]).length === 0) {
    res.json({ trips: [], total, page });
    return;
  }

  // Collect unique trip IDs from the report rows.
  const tripIds = [...new Set((reports as any[]).map((r: any) => r.target_id as string))];

  const { data: trips, error: tripsErr } = await sc
    .from("trips")
    .select("id, title, owner_id, visibility, status, created_at")
    .in("id", tripIds);
  if (tripsErr) { sendError(res, "db_error", tripsErr.message); return; } if (!Array.isArray(trips)) { sendError(res, "db_error", "The reported trips could not be read.", { exposeDetail: true }); return; } // a failed trips read is not "no reported trips"
  const tripMap: Record<string, any> = {};
  (trips as any[]).forEach((t: any) => { tripMap[t.id] = t; });
  // A report whose trip no longer exists is still a safety report: it was DROPPED here (`.filter(!!tripMap[id])`). It is shown, its trip marked missing; report-resolve closes it by the trip id.
  const result = tripIds
    .map((id) => {
      const tripReports = (reports as any[]).filter((r: any) => r.target_id === id);
      return {
        trip: tripMap[id] ?? null,
        tripId: id, tripMissing: !tripMap[id],
        pendingReports: tripReports.length, // the reports on this page; `total` is the whole queue
        highestSeverity: tripReports.reduce((max: string, r: any) => {
          const order: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };
          return (order[r.severity] ?? 0) > (order[max] ?? 0) ? r.severity : max;
        }, "low"),
        reports: tripReports,
      };
    });

  void logAdminAccess(sc, admin.userId, "trip", "list", "view", accessReason(req));
  res.json({ trips: result, total, page });
});

/**
 * POST /admin/trips/:tripId/hide
 *
 * Forces a trip's visibility to 'private' so it no longer appears in public
 * discovery, Passport, or search results.  A moderation_action row is written
 * for the audit trail.
 */
router.post("/admin/trips/:tripId/hide", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const sc = admin.sc;

  const { tripId } = req.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tripId)) {
    sendError(res, "invalid_payload", "tripId must be a valid UUID"); return;
  }

  const { data: trip, error: tripReadErr } = await sc.from("trips").select("id, owner_id, visibility").eq("id", tripId).maybeSingle();
  if (tripReadErr) { sendError(res, "degraded_unavailable", "The trip could not be read right now, so nothing was changed. Please try again."); return; } if (!trip) { sendError(res, "not_found", "Trip not found"); return; } // a failed read answered 404

  const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 500) : "Admin hide";

  // Trip Kernel path (ADMIN_HIDE_TRIP, admin family) — see /admin/reports/:id/
  // hide-content. The existence check above is unchanged; the kernel re-checks
  // profiles.role = 'admin' for the actor. Off => the direct update below,
  // whose result was discarded until wave 5; it is checked now, as is the audit row.
  const kernelHide = await tripKernelClient(sc);
  let kernelHidden = false;
  if (kernelHide) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernelHide, {
      commandId: randomUUID(),
      tripId,
      actorUserId: admin.userId,
      actorRole: "admin",
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "ADMIN_HIDE_TRIP",
      payload: { reason, updated_at: new Date().toISOString() },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version);
    kernelHidden = true;
  }
  // trip-kernel:legacy-path — the flag-off twin of ADMIN_HIDE_TRIP above.
  const legacyHide = kernelHidden ? null : await sc.from("trips").update({ visibility: "private", updated_at: new Date().toISOString() }).eq("id", tripId).select("id"); // CHECKED (wave 5): a failed or zero-row hide is never answered `hidden: true`
  if (legacyHide && (legacyHide.error || !Array.isArray(legacyHide.data) || legacyHide.data.length !== 1)) { const unknown = !legacyHide.error && !Array.isArray(legacyHide.data); sendError(res, legacyHide.error || unknown ? "db_error" : "not_found", legacyHide.error ? `The trip could not be hidden: ${legacyHide.error.message}. Nothing was changed.` : unknown ? "The hide answered no row to count; whether the trip is hidden is unknown. Re-read it before retrying." : "The trip was removed while this request ran; nothing was hidden.", { exposeDetail: true }); return; }
  const nobody = (trip as any).owner_id === null; const { error: hideAuditErr } = nobody ? await logWithoutPerson(sc, admin.userId, "trip", tripId, `trip_hidden: ${reason}`) : await sc.from("moderation_actions").insert({ // its organizer deleted the account
    target_user_id: (trip as any).owner_id,
    action_type:    "trip_hidden",
    reason,
    performed_by:  admin.userId, metadata: { trip_id: tripId, prior_visibility: (trip as any).visibility ?? null }, // the audit row names the trip it hid
  });
  if (hideAuditErr) { req.log.error({ err: hideAuditErr, tripId }, "trip hide: applied, but its moderation_actions row was NOT written"); sendError(res, "db_error", `The trip IS hidden (visibility private), but its audit row could not be written: ${hideAuditErr.message}. Hiding is idempotent: retry to record it.`, { exposeDetail: true }); return; }
  res.json({ tripId, visibility: "private", hidden: true, ...(nobody ? { audit: "skipped_no_owner" } : {}) });
});

/**
 * POST /admin/trips/:tripId/report-resolve
 *
 * Closes every UNRESOLVED report (open / in_review) against a trip (accepted → resolved, rejected → dismissed), each CLAIMED then AUDITED (lib/legacyReportClose.ts).
 * Body: { resolution: 'accepted' | 'rejected', reason?: string } — `reason` is the reports' moderation_notes and the audit rows' reason.
 */
router.post("/admin/trips/:tripId/report-resolve", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const sc = admin.sc;

  const { tripId } = req.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tripId)) {
    sendError(res, "invalid_payload", "tripId must be a valid UUID"); return;
  }

  const resolution = req.body?.resolution;
  if (resolution !== "accepted" && resolution !== "rejected") {
    sendError(res, "invalid_payload", "resolution must be 'accepted' or 'rejected'");
    return;
  }

  const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 1000) : null; // documented, and never written until wave 5
  const kept = await keptReportsOr500(req, res, sc, admin.userId, "reports", (q) => q.eq("target_type", "trip").eq("target_id", tripId)); if (!kept) return; const { data: openRows, error } = await readWithoutKept(kept, (ids) => leaveOutIds(sc // read FIRST: each report is claimed out of the status it holds, then audited — the update used to close them all with no audit row and no reviewed_by
    .from("reports")
    .select(LEGACY_REPORT_CLOSE_READ), ids)
    .eq("target_type", "trip")
    .eq("target_id", tripId)
    .in("status", UNRESOLVED_REPORT_STATUSES) // was eq 'pending', which no filed report carries: resolvedCount was 0 for every trip
    .order("created_at", { ascending: true }), { from: 0, limit: Infinity });
  if (error || !Array.isArray(openRows)) { sendError(res, "db_error", error?.message ?? "The trip's reports could not be read; nothing was closed."); return; }
  const moved = await moveLegacyReports(sc, req, openRows as LegacyReportRow[], { to: resolution === "accepted" ? "resolved" : "dismissed", adminUserId: admin.userId, notes: reason, actionType: resolution === "accepted" ? "report_resolved" : "report_dismissed" }); const updated = moved.moved;
  if (moved.failure) { sendError(res, "db_error", describeLegacyBulkFailure(moved, "the trip"), { exposeDetail: true }); return; }
  res.json({ tripId, resolution, resolvedCount: updated.length, reports: updated.map((m) => ({ id: m.report.id, audit: m.audit })), closedConcurrently: moved.conflicts });
});

/**
 * POST /admin/trips/:tripId/reset-reminder
 *
 * Resets the trip-reminder outbox so the recovery sweep treats the trip as a
 * fresh crash-recovery candidate on the next poll.  Use this when
 * MAX_RECOVERY_RETRIES were exhausted due to a transient Supabase outage
 * rather than a genuine push failure — ops can re-enable delivery without a
 * code deploy.
 *
 * Clears:
 *   - reminder_retry_count  → 0
 *   - reminder_sent_at      → NULL
 *   - reminder_delivered_at → NULL
 */
router.post("/admin/trips/:tripId/reset-reminder", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const sc = admin.sc;

  const { tripId } = req.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tripId)) {
    sendError(res, "invalid_payload", "tripId must be a valid UUID"); return;
  }

  const { data: trip } = await sc
    .from("trips")
    .select("id, owner_id")
    .eq("id", tripId)
    .maybeSingle();
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }

  // trip-kernel:non-aggregate(trips.reminder_retry_count, trips.reminder_sent_at, trips.reminder_delivered_at)
  //
  // The inverse of server/trips/projectionWorkers/tripReminderScheduler's two-phase claim: it RELEASES the
  // at-most-once claim so the hourly sweep will consider this trip again. It
  // touches exactly the three claim columns and nothing a client can see — the
  // trip's title, dates, status, visibility, crew and plan are all untouched,
  // and the response below returns no trip state at all.
  //
  // Not a Trip Command, for the same reason the scheduler's writes are not: a
  // command bumps trips.version, and trips.version is the client's If-Match
  // concurrency token (Trips spec §18.3/§18.4). An operator clearing a stuck
  // reminder would then hand a TRIP_VERSION_CONFLICT to every crew member
  // holding a version, for a change none of them can observe. There is also no
  // command that could carry it: the kernel's UPDATE_TRIP allow-list
  // (migration 2450, c_trip_patch) does not contain these three columns, and
  // widening it would put scheduler bookkeeping inside the aggregate rather
  // than take it out.
  //
  // The audit trail for this action is the moderation_actions row written
  // below, not a trip_events row — which is the right place for it: it is an
  // operator action on the notification pipeline, not a change to the trip.
  const { error } = await sc
    .from("trips")
    .update({
      reminder_retry_count:  0,
      reminder_sent_at:      null,
      reminder_delivered_at: null,
    })
    .eq("id", tripId);

  if (error) { sendError(res, "db_error", error.message); return; }

  // Clear the in-memory dedup set so the scheduler re-considers this trip on
  // the very next poll — not only after a process restart.
  clearReminderDedup(tripId);

  // Audit: record which admin performed the reset so ops can review later.
  const { error: modErr } = (trip as any).owner_id === null ? await logWithoutPerson(sc, admin.userId, "trip", tripId, "trip_reminder_reset") : await sc // null: its organizer deleted the account
    .from("moderation_actions")
    .insert({
      action_type:    "trip_reminder_reset",
      performed_by:   admin.userId,
      target_user_id: (trip as any).owner_id,
      reason:         `trip_id:${tripId}`,
    });
  if (modErr) {
    req.log.error({ err: modErr, tripId, adminId: admin.userId },
      "trip reset-reminder: moderation_actions insert failed");
  }

  logger.info({ tripId, adminId: admin.userId },
    "TripReminderScheduler: reminder outbox reset by admin — will re-enter normal sweep on next poll");
  res.json({ tripId, reset: true });
});

// ── GET /admin/events ─────────────────────────────────────────────────────────
// Returns events that have pending reports, or all events with optional filters.
// Query params: status, featured, reported, limit

router.get("/admin/events", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const sc = admin.sc;

  const limit     = Math.min(100, Math.max(1, Number(req.query.limit) || 50)); // parseInt("abc") was NaN, and NaN survived Math.max
  const onlyReported = req.query.reported === "true";
  const statusFilter = req.query.status as string | undefined;
  const featuredFilter = req.query.featured === "true" ? true : req.query.featured === "false" ? false : undefined;
  const page = Math.max(1, Number(req.query.page) || 1); const offset = (page - 1) * limit; // ?reported=true pages like /admin/trips and /admin/reports
  if (onlyReported) {
    // Return events that have UNRESOLVED reports (open / in_review), grouped by event; `total` = every unresolved event report
    const kept = await keptReportsOr500(req, res, sc, admin.userId, "reports", (q) => q.eq("target_type", "event").in("status", UNRESOLVED_REPORT_STATUSES), { list: "The reported events" }); if (!kept) return; const { data: reports, error: rErr, count } = await readWithoutKept(kept, (ids) => leaveOutIds(sc
      .from("reports")
      .select("id, target_id, reason_code, severity, status, created_at", { count: "exact" }), ids)
      .eq("target_type", "event")
      .in("status", UNRESOLVED_REPORT_STATUSES) // was eq 'pending', which no filed report carries: this queue was always empty
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1), { from: offset, limit });
    if (rErr) { sendError(res, "db_error", rErr.message); return; }
    const total = exactListCount(count, reports, offset); if (total === null) { sendError(res, "db_error", "The reported-events queue answered without an exact total. A queue page with no total is not served: it would hide every report past it. Retry.", { exposeDetail: true }); return; } // never a page that reads as the whole queue
    const eventIds = [...new Set((reports as any[]).map((r: any) => r.target_id as string))];
    if (eventIds.length === 0) { res.json({ events: [], total, page }); return; }

    const { data: events, error: evErr } = await sc
      .from("events")
      .select("id, title, host_id, state, visibility, city, starts_at, created_at, featured")
      .in("id", eventIds);
    if (evErr || !Array.isArray(events)) { sendError(res, "db_error", evErr?.message ?? "the reported events could not be read"); return; } // was ignored: a failed read crashed the filter below into a bare 500
    const reportMap: Record<string, any[]> = {};
    for (const r of reports as any[]) {
      if (!reportMap[r.target_id]) reportMap[r.target_id] = [];
      reportMap[r.target_id].push(r);
    }
    // A report whose event no longer exists is still a safety report: it was DROPPED here (`.filter(find)`). It is shown, its event marked missing.
    void logAdminAccess(sc, admin.userId, "event", "list", "view", accessReason(req));
    res.json({
      events: eventIds
        .map((id) => {
          const ev = (events as any[]).find((e: any) => e.id === id);
          return { event: ev ?? null, eventId: id, eventMissing: !ev, pendingReports: reportMap[id]?.length ?? 0, reports: reportMap[id] ?? [] }; // pendingReports: the reports on this page
        }),
      total, page,
    });
    return;
  }

  // General listing
  let q = sc.from("events")
    .select("id, title, host_id, state, visibility, city, starts_at, created_at, going_count, featured")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (statusFilter) q = q.eq("state", statusFilter);
  if (featuredFilter !== undefined) q = q.eq("featured", featuredFilter);

  const { data: events, error } = await q;
  if (error) { sendError(res, "db_error", error.message); return; }

  void logAdminAccess(sc, admin.userId, "event", "list", "view", accessReason(req));
  res.json({ events: events ?? [] });
});

// ── PATCH /admin/events/:eventId/moderate ─────────────────────────────────────
// Moderate an event: hide, cancel, restore, feature, unfeature, or warn_host.
// Body: { action: 'hide'|'cancel'|'restore'|'feature'|'unfeature'|'warn_host', reason?: string }

const ADMIN_EVENT_ACTIONS = ["hide", "cancel", "remove", "restore", "feature", "unfeature", "warn_host"] as const;

router.post("/admin/discovery/:kind/:id/visit-review", publishVisitReview);
router.get("/admin/events/:eventId/source-review", readSourceReview);

router.patch("/admin/events/:eventId/moderate", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const sc = admin.sc;

  const { eventId } = req.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eventId)) {
    sendError(res, "invalid_payload", "eventId must be a valid UUID"); return;
  }

  // Recording an editorial decision does not mutate the event being reviewed.
  if (req.body?.action === "review_source") {
    await commitSourceReview(res, admin.userId, eventId, req.body.review);
    return;
  }

  const parsed = z.object({
    action: z.enum(ADMIN_EVENT_ACTIONS),
    reason: z.string().max(500).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", `action must be one of: review_source, ${ADMIN_EVENT_ACTIONS.join(", ")}`); return;
  }
  const { action, reason } = parsed.data;

  const { data: ev, error: evReadErr } = await sc.from("events").select("id, host_id, title, state, visibility, featured")
    .eq("id", eventId).maybeSingle();
  if (evReadErr) { sendError(res, "degraded_unavailable", "The event could not be read right now, so nothing was changed. Please try again."); return; } if (!ev) { sendError(res, "not_found", "Event not found"); return; } // a failed read answered 404 (wave 5)

  const patch: Record<string, any> = { updated_at: new Date().toISOString() }; let stateIntent: EventModerationStateIntent | null = null; // events.state is never patched here: the intent goes to the transition authority (wave 5, honesty 3)

  switch (action) {
    case "hide":
      patch.visibility = "invite_only";
      break;
    case "cancel":
      stateIntent = { to: "cancelled" }; // decideEventTransition: completed / archived are refused, as for the host; already cancelled is no state change
      break;
    case "remove":
      // Soft-remove: archive the event so it disappears from all feeds
      stateIntent = { to: "archived" };
      patch.visibility = "invite_only";
      break;
    case "restore":
      // visibility: back ONLY to what the recorded hide / remove found (decideRestoredEventVisibility, below) — it wrote "public" over every event, so a friends-only or circle event came back PUBLIC (wave 5)
      if ((ev as any).state === "cancelled" || (ev as any).state === "archived") stateIntent = { reverse: true }; // back to what the RECORDED moderation found (decideEventModerationReversal) — it wrote "open" over the host's own cancellations too, and published a moderated draft
      break;
    case "feature":
      patch.featured = true;
      break;
    case "unfeature":
      patch.featured = false;
      break;
    case "warn_host": if ((ev as any).host_id === null) { sendError(res, "conflict", "The organizer of this event deleted the account, so there is nobody to warn. Nothing was changed."); return; }
      // No event patch needed; just record audit + event_activity_log entries
      break;
  }

  const link = await checkContentReportLink(sc, (req.body as any)?.report_id, "event", eventId, admin.userId); if (!link.ok) { sendError(res, link.code, link.message); return; } const linkColumn = await reportLinkColumnId(sc, link.metadata); // TV-4a: the event report this answers, checked against the HOST before anything is written
  // CLAIM -> AUDIT -> UNDO (wave 5, census-trust, the remaining seven; lib/eventModerationClaim.ts, as lib/legacyReportClose.ts
  // moves a report). This route wrote event_activity_log, then an UNGUARDED patch whose row count it never read, then the
  // event_<action> moderation_actions row FAIL-OPEN — a warn and `200 { ok: true }` — so an event could be hidden, cancelled
  // or removed with no row in the global audit trail while the admin was told it worked; a patch that lost a race overwrote
  // another admin's decision; a patch that matched nothing (the event deleted) was a 200; and a patch that FAILED left an
  // activity row for an action that never happened. Every action here is a plain column patch on `events` (state /
  // visibility / featured; no trigger exists on the table), so each is reversible by writing back what was read:
  //   CLAIM — the patch, guarded on each column it writes still holding the value read; zero rows = 409, NOTHING written;
  //   AUDIT — the event_activity_log row, then the moderation_actions row; both required, neither fails open;
  //   UNDO  — when an audit row fails: the event back to what was read (guarded on what this request wrote and its own
  //           updated_at), and this request's activity row removed; a step that fails is NAMED ("fix by hand").
  // warn_host writes no column: there is nothing to claim, and a failed audit row means nothing was recorded.
  const changes: Record<string, unknown> = {}; // the columns this action writes — never updated_at, which is the claim's stamp
  if (Object.keys(patch).length > 1) {
    for (const [k, v] of Object.entries(patch)) if (k !== "updated_at") changes[k] = v;
  }
  const decidedE = await decideModeratedEventState(sc, ev as ModeratedEventRow, stateIntent); if (!decidedE.ok) { sendError(res, decidedE.code, decidedE.message, { exposeDetail: true }); return; } // the authority decides events.state; a refusal writes NOTHING
  const decidedV = action === "restore" ? await decideRestoredEventVisibility(sc, ev as ModeratedEventRow) : null; if (decidedV && !decidedV.ok) { sendError(res, decidedV.code, decidedV.message, { exposeDetail: true }); return; } if (decidedE.kept && !decidedV?.decision) { sendError(res, "invalid_state_transition", `${decidedE.kept} Nothing was changed or recorded.`, { exposeDetail: true }); return; } if (decidedV?.decision) changes.visibility = decidedV.decision.to; const moveE = await applyEventModeration(sc, req, ev as ModeratedEventRow, { // visibility: a restore puts back only what a recorded hide found; a hide that never recorded it is refused, never widened on a guess (wave 5)
    changes, stateDecision: decidedE.decision,
    now: patch.updated_at, activityAction: `admin_${action}`,
    writeActivity: (st) => sc.from("event_activity_log").insert({ event_id: eventId, actor_id: admin.userId, action: `admin_${action}`, metadata: { reason: reason ?? null, ...st, ...stateKeptRecordOf(decidedE.kept) } }).select("id"), // st: { from_state, to_state } when the state changed — the record a restore reverses; + state_kept when a restore KEPT the state (never a state change)
    writeAudit: () => (ev as any).host_id === null ? logWithoutPerson(sc, admin.userId, "event", eventId, `event_${action}: ${reason ?? `Admin ${action}`}`) : sc.from("moderation_actions").insert({ // null: its organizer deleted the account
      target_user_id: (ev as any).host_id,
      action_type:    `event_${action}`,
      reason:         reason ?? `Admin ${action}`,
      performed_by:   admin.userId, ...(linkColumn ? { report_id: linkColumn } : {}), // the 3705 column when present; metadata below
      metadata:       { event_id: eventId, event_title: (ev as any).title, ...link.metadata, ...stateKeptRecordOf(decidedE.kept) }, // + state_kept: the audit trail says the state was KEPT, as the answer does
    }),
  });
  if (moveE.outcome === "conflict") { sendError(res, "conflict", moveE.message); return; } if (moveE.outcome === "refused") { sendError(res, "invalid_state_transition", moveE.message); return; } // 409 either way: nothing was written
  if (moveE.outcome === "failed") { req.log.error({ eventId, action, state: moveE.state }, "event moderation did not apply"); sendError(res, "db_error", moveE.message, { exposeDetail: true }); return; }

  // hide/cancel/remove close the event's UNRESOLVED reports (open / in_review), each CLAIMED then AUDITED with reviewed_by (lib/legacyReportClose.ts), as the report resolve routes do — it closed them with neither. The event action above is already applied, so a close that does not complete is NAMED (reportsResolved: null, reportsCloseError), never swallowed.
  let reportsResolved: number | null | undefined; let reportsCloseError: string | undefined; if (["hide", "cancel", "remove"].includes(action)) {
    const keptOfEvent = await keptReports(req, sc, admin.userId, "reports", (q) => q.eq("target_type", "event").eq("target_id", eventId)); const { data: openRows, error: openErr } = await readWithoutKept(keptOfEvent, (ids) => leaveOutIds(sc.from("reports")
      .select(LEGACY_REPORT_CLOSE_READ), ids)
      .eq("target_type", "event")
      .eq("target_id", eventId)
      .in("status", UNRESOLVED_REPORT_STATUSES) // was eq 'pending', which no filed report carries: hiding an event closed none of its reports
      .order("created_at", { ascending: true }), { from: 0, limit: Infinity }); const closed = openErr || !Array.isArray(openRows) ? null : await moveLegacyReports(sc, req, openRows as LegacyReportRow[], { to: "resolved", adminUserId: admin.userId, notes: reason ?? null, actionType: "report_resolved" }); reportsResolved = closed && !closed.failure ? closed.moved.length : null;
    if (reportsResolved === null) { reportsCloseError = closed ? describeLegacyBulkFailure(closed, "the event") : `The event's reports could not be read (${openErr?.message ?? "no rows answered"}); none was closed.`; req.log.error({ err: openErr ?? null, eventId, action, reportsCloseError }, "event moderated, but its reports were NOT all resolved"); }
  }
  res.json({ eventId, action, ok: true, ...(decidedE.decision ? { state: { from: decidedE.decision.from, to: decidedE.decision.to } } : {}), ...(decidedV?.decision ? { visibility: { from: decidedV.decision.from, to: decidedV.decision.to } } : {}), ...(decidedE.kept ? { stateKept: decidedE.kept } : {}), ...(reportsResolved !== undefined ? { reportsResolved } : {}), ...(reportsCloseError ? { reportsCloseError } : {}), ...((ev as any).host_id === null ? { audit: "skipped_no_owner" } : {}) });
});

// ── Invite-link slot reconciliation ──────────────────────────────────────────

/**
 * POST /admin/trips/reconcile-invite-slots
 *
 * Runs two complementary invite-link attempt cleanups in a single request:
 *
 * 1. Stranded slots (reconcile_invite_link_slots — migration 0111):
 *    use_count was incremented but the trip_members INSERT never completed.
 *    Detected when a trip_invite_link_attempts row exists for (link_id, user_id)
 *    with no trip_members row for the link's trip + that user, and the attempt
 *    is older than minAgeMinutes.  Fix: decrement use_count + delete attempt row.
 *
 * 2. Stale attempts (cleanup_stale_invite_link_attempts — migration 0113):
 *    The join succeeded but clearAttempt() failed (best-effort) so the attempt
 *    row was not deleted.  Detected when a trip_invite_link_attempts row exists
 *    AND a trip_members row ALSO exists for the same trip+user.  Fix: delete
 *    the stale attempt row (no use_count adjustment needed — slot was used).
 *
 * Body (optional):
 *   { minAgeMinutes?: number }  — minimum attempt age (integer >= 1, default 5)
 *                                 applied only to stranded-slot detection
 *
 * Response:
 *   {
 *     fixed:         number,   // stranded slots corrected
 *     staleAttempts: number,   // stale attempt rows removed
 *     minAgeMinutes: number,
 *     slots:         Array<{ linkId, userId, tripId, claimedAt }>,
 *     stale:         Array<{ linkId, userId, tripId, claimedAt }>,
 *   }
 */
router.post("/admin/trips/reconcile-invite-slots", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const rawAge = req.body?.minAgeMinutes;
  const minAgeMinutes =
    typeof rawAge === "number" && Number.isFinite(rawAge)
      ? Math.max(1, Math.floor(rawAge))
      : 5;

  const [reconcileResult, staleResult] = await Promise.all([
    sc.rpc("reconcile_invite_link_slots", { min_age_minutes: minAgeMinutes }),
    sc.rpc("cleanup_stale_invite_link_attempts"),
  ]);

  if (reconcileResult.error) {
    req.log?.error(
      { err: reconcileResult.error.message },
      "reconcile_invite_link_slots rpc failed"
    );
    sendError(res, "db_error", "Reconciliation query failed", { exposeDetail: true });
    return;
  }

  if (staleResult.error) {
    req.log?.error(
      { err: staleResult.error.message },
      "cleanup_stale_invite_link_attempts rpc failed"
    );
    sendError(res, "db_error", "Stale-attempt cleanup query failed", { exposeDetail: true });
    return;
  }

  const fixed = (reconcileResult.data as any[]) ?? [];
  const stale = (staleResult.data as any[]) ?? [];

  const shapeRow = (r: any) => ({
    linkId:    r.link_id,
    userId:    r.user_id,
    tripId:    r.trip_id,
    claimedAt: r.claimed_at,
  });

  res.json({
    fixed:         fixed.length,
    staleAttempts: stale.length,
    minAgeMinutes,
    slots: fixed.map(shapeRow),
    stale: stale.map(shapeRow),
  });
});

/** GET /admin/users/:userId/moderation-summary — focused moderation view for admin */
router.get("/admin/users/:userId/moderation-summary", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;
  const { userId } = req.params; const [keptAbout, keptBy] = await Promise.all(["target_id", "reporter_id"].map((column) => keptReports(req, sc, admin.userId, "reports", (q) => q.eq(column, userId))));

  const [profileRes, accountStateRes, modActionsRes, reportsReceivedRes, reportsFiledRes] = await Promise.all([
    sc.from("profiles")
      .select("id, handle, name, avatar_url, role, verification_status, account_status, created_at")
      .eq("id", userId)
      .maybeSingle(),
    sc.from("user_account_states")
      .select("id, state, reason, expires_at, set_by, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(10),
    // Not read here: an administrator who opens their own account must not see that
    // a report about them was handled, by whom, or the colleague's note, and the
    // route that closes a report writes free text as the action. The list of the
    // measures that are shown is lib/adminOwnCases.ts.
    readAccountActions(sc, admin.userId, userId),
    readWithoutKept(keptAbout!, (ids) => leaveOutIds(sc.from("reports")
      .select("id, target_type, reason_code, severity, status, created_at"), ids)
      .eq("target_id", userId)
      .in("target_type", ["user", "profile"])
      .order("created_at", { ascending: false })
      .limit(50), { from: 0, limit: 50 }),
    readWithoutKept(keptBy!, (ids) => leaveOutIds(sc.from("reports")
      .select("id, target_type, target_id, reason_code, severity, status, created_at"), ids)
      .eq("reporter_id", userId)
      .order("created_at", { ascending: false })
      .limit(20), { from: 0, limit: 20 }),
  ]);

  if ((profileRes as { error?: { message?: string } | null }).error) { sendError(res, "db_error", `The profile could not be read: ${(profileRes as any).error.message}. This is NOT "no such user" -- retry.`, { exposeDetail: true }); return; } if (!profileRes.data) { sendError(res, "not_found", "User not found"); return; }

  const failedModSummaryReads = failedModerationReads([
    ["accountStates", accountStateRes],
    ["moderationActions", modActionsRes],
    ["reportsReceived", reportsReceivedRes],
    ["reportsFiled", reportsFiledRes],
  ]);
  if (failedModSummaryReads.length > 0) {
    req.log.error({ failed: failedModSummaryReads, userId }, "admin moderation-summary: read failed; refusing to render a partial record");
    sendError(
      res,
      "db_error",
      `Moderation record incomplete: ${failedModSummaryReads.join(", ")} could not be read. This is NOT a clean account -- retry before acting.`,
      { exposeDetail: true },
    );
    return;
  }

  void logAdminAccess(sc, admin.userId, "profile", userId, "expand", accessReason(req));
  res.json({
    profile:           profileRes.data,
    accountStates:     reasonsFor(admin.userId, userId, accountStateRes.data),
    moderationActions: modActionsRes.data      ?? [],
    reportsReceived:   reportsReceivedRes.data ?? [], ...(userId === admin.userId ? { ownAccount: true } : {}), // reports about oneself are left out, and the screen says so whether there are any or not
    reportsFiled:      reportsFiledRes.data    ?? [],
  });
});

// ── Schema drift health ───────────────────────────────────────────────────────

/**
 * GET /admin/health/schema-drift
 *
 * Returns the result of the schema-drift check (missing critical columns /
 * SQL functions plus the migration to apply). By default serves the cached
 * result from the last run (startup or on-demand) so the endpoint is cheap;
 * pass ?refresh=true to re-probe the live schema on demand — e.g. to
 * confirm a migration landed.
 */
router.get("/admin/health/schema-drift", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;

  const refresh = req.query["refresh"] === "true" || req.query["refresh"] === "1";
  let cached = getCachedSchemaDriftResult();
  let fromCache = true;

  if (refresh || !cached) {
    await runSchemaDriftCheck(admin.sc, logger);
    cached = getCachedSchemaDriftResult();
    fromCache = false;
  }

  if (!cached) {
    sendError(res, "db_error", "Schema drift check did not produce a result", { exposeDetail: true });
    return;
  }

  res.json({
    status:
      cached.missingColumns.length + cached.missingFunctions.length > 0
        ? "drift"
        : "ok",
    missingColumns: cached.missingColumns,
    missingFunctions: cached.missingFunctions,
    checkedAt: cached.checkedAt,
    cached: fromCache,
  });
});

// ── Intel live-scope promotion — the operator surface ─────────────────────────
//
// intel_live_promoted_scopes (2179) is the per-scope allowlist that
// lib/liveClaimRead.ts consults before ANY live claim is served. 2430 built
// the ONE write path — three SECURITY DEFINER, service_role-only SQL functions
// wrapped by lib/intelLiveScopePromotion.ts — and, until this section, nothing
// called promoteLiveScope / withdrawLiveScope: no route, no CLI, no scheduler
// (only the expiry sweep was wired). These four routes are that caller.
//
//   GET  /admin/intel/live-scopes                 list (active by default; ?all=1 for the audit trail)
//   GET  /admin/intel/live-scopes/:scopeKey       inspect one row: provenance, evidence, state
//   POST /admin/intel/live-scopes/promote         { zoneId, claimType, expiresAt, evidence, note? }
//   POST /admin/intel/live-scopes/withdraw        { zoneId, claimType, reason }
//
// WHAT THIS DOES NOT DO. It does not decide which scope goes live. Promotion is
// a human decision (2179's header, lib/intelLiveScope.ts,
// lib/intelCalibrationScheduler.ts, docs/architecture/intel-spine-liveness.md),
// and assessDensityGate's `certifiable` is false BY CONSTRUCTION while two §26
// inputs are uninstrumented — so every promoter is overriding a non-certifiable
// assessment. This surface RECORDS that override (who, on what evidence, with
// what reasoning, until when); it never makes it, and nothing here runs
// without a request from an authenticated admin.
//
// FAIL-CLOSED, IN ORDER, ON EVERY ROUTE
//   1. requireAdmin (403), exactly as every other route in this file.
//   2. intel_live_scope_admin_surface_enabled (2570, seeded FALSE) must read
//      TRUE through isFlagEnabled (the house reader: absent, false and
//      unreadable are all OFF). Closed → 404 feature_disabled; the message
//      says whether the row is missing (apply 2570) or off.
//   3. Writes only: intel_live_scope_promotion_enabled (2430's writer flag),
//      the same way. When it is not ON, getFlagRow says whether the row is
//      MISSING — which on a pre-2430 database it is — so the answer is 503
//      naming migration 2430 rather than an indistinguishable "disabled";
//      a row that is FALSE → 404 naming the flag. (Both readers are the
//      shared ones scripts/check-flag-polarity.mjs recognises; a direct
//      feature_flags read here would need a DIRECT_READS entry in a file this
//      lane does not own. The cost is that "unreadable" and "absent" share a
//      message; both are closed.)
//   4. The library call. A RESOLVED database error is checked, never ignored;
//      42883 / PGRST202 (function missing) and 42703 / PGRST* (column missing)
//      are the pre-2430 shape and answer 503 "requires 2430". Any other error
//      is 500. There is no path that reports an empty success on a failure.
// Reads (list / inspect) select the 2430 columns explicitly and answer 503 on
// a pre-2430 schema rather than falling back to the six-column shape: an
// operator surface that silently showed rows without expiry/withdrawal would
// be lying about what is live.
//
// AUDIT. The row IS the audit trail (2430: "the allowlist is also the audit
// trail of what was ever live"): promoted_by / withdrawn_by are the admin's
// user id, withdrawn_reason and evidence are what they typed, and a withdrawal
// keeps the row. This file has no admin-action audit table that fits a scope
// (admin_access_log's record_type CHECK is profile|event|trip|gps_event|
// check_in; moderation_actions needs a target user; feature_flag_audit_log is
// per flag), so nothing new is invented: the row carries the who/why, and the
// request log line carries the display name, the same way the feature-flag
// toggle above logs its actor.

/** CAPABILITY flag (2570). Literal so scripts/check-flag-polarity.mjs resolves it. */
export const LIVE_SCOPE_ADMIN_SURFACE_FLAG = "intel_live_scope_admin_surface_enabled";
/**
 * 2430's writer flag, restated as a local literal because the polarity check
 * resolves flag names within one file only. MUST equal
 * lib/intelLiveScopePromotion.LIVE_SCOPE_PROMOTION_FLAG — pinned by
 * src/test/intelLiveScopeOps.test.ts.
 */
export const LIVE_SCOPE_WRITER_FLAG = "intel_live_scope_promotion_enabled";

/** Every column 2179 + 2430 put on the row; the operator sees all of it. */
export const LIVE_SCOPE_ROW_COLUMNS =
  "scope_key, zone_id, claim_type, promoted_at, promoted_by, note, expires_at, " +
  "withdrawn_at, withdrawn_by, withdrawn_reason, promoted_via, evidence, updated_at";

/** Codes meaning "the 2430 column/table/function is not on this database" (same sets as lib/schemaDriftCheck). */
const LIVE_SCOPE_SCHEMA_MISSING_CODES: ReadonlySet<string> = new Set(["42703", "42P01", "PGRST100", "PGRST204", "PGRST205"]);
const LIVE_SCOPE_FUNCTION_MISSING_CODES: ReadonlySet<string> = new Set(["42883", "PGRST202"]);

const REQUIRES_2430 =
  "migration 2430 (intel_live_scope_promotion_writer) is not applied to this database — " +
  "the promotion functions and the expires_at/withdrawn_at/evidence columns do not exist";

/**
 * Gate 2: the surface flag, through isFlagEnabled (fail-closed). Sends the
 * response and returns false when the surface is closed; getFlagRow is
 * consulted only then, to say WHY (null = no row or unreadable; else off).
 */
async function requireLiveScopeSurface(res: any, sc: any): Promise<boolean> {
  if (await isFlagEnabled(sc, LIVE_SCOPE_ADMIN_SURFACE_FLAG)) return true;
  const row = await getFlagRow(sc, LIVE_SCOPE_ADMIN_SURFACE_FLAG);
  sendError(
    res,
    "feature_disabled",
    row === null
      ? `${LIVE_SCOPE_ADMIN_SURFACE_FLAG} has no row (or could not be read) — migration 2570 seeds it; the intel live-scope admin surface is closed`
      : `${LIVE_SCOPE_ADMIN_SURFACE_FLAG} is off; the intel live-scope admin surface is closed`,
  );
  return false;
}

/**
 * Gate 3 (writes): 2430's writer flag, through isFlagEnabled (fail-closed).
 * When it is not ON, a MISSING row (getFlagRow null — production today, and
 * also an unreadable read) is 503 naming 2430; a FALSE row is 404 naming the
 * flag. Neither path reaches the library.
 */
async function requireLiveScopeWriter(res: any, sc: any): Promise<boolean> {
  if (await isFlagEnabled(sc, LIVE_SCOPE_WRITER_FLAG)) return true;
  const row = await getFlagRow(sc, LIVE_SCOPE_WRITER_FLAG);
  if (row === null) {
    sendError(res, "server_not_configured", `${LIVE_SCOPE_WRITER_FLAG} has no row (or could not be read): ${REQUIRES_2430}. Apply 2430, then enable the flag. No promotion is made on a missing or unreadable flag.`);
    return false;
  }
  sendError(res, "feature_disabled", `${LIVE_SCOPE_WRITER_FLAG} is off; the writer refuses every promotion and withdrawal until it is enabled`);
  return false;
}

/**
 * Map a library refusal onto the wire. `skipped:false` never reaches here.
 * Returns the receipt's disposition so the caller can log it.
 */
function sendLiveScopeWriterFailure(
  req: any,
  res: any,
  verb: "promotion" | "withdrawal",
  r: { reason: string | null; errorCode?: string | null; errorMessage?: string | null; scopeKey: string },
): void {
  switch (r.reason) {
    case "invalid_input":
      sendError(res, "invalid_payload", `${verb} refused by the writer as invalid input (claim type empty, horizon not in the future, or reason empty)`);
      return;
    case "disabled":
      // The flag row was ON a moment ago (gate 3) and OFF when the library read it.
      sendError(res, "feature_disabled", `${LIVE_SCOPE_WRITER_FLAG} is off; ${verb} not made`);
      return;
    case "no_client":
      sendError(res, "server_not_configured", "service client unavailable; no promotion write is possible");
      return;
    default: {
      const code = r.errorCode ?? null;
      if (code && (LIVE_SCOPE_FUNCTION_MISSING_CODES.has(code) || LIVE_SCOPE_SCHEMA_MISSING_CODES.has(code))) {
        req.log.error({ scopeKey: r.scopeKey, pgCode: code, verb }, `intel live-scope ${verb}: 2430 function/column missing — apply migration 2430`);
        sendError(res, "server_not_configured", `${verb} failed (${code}): ${REQUIRES_2430}`);
        return;
      }
      req.log.error({ scopeKey: r.scopeKey, pgCode: code, err: r.errorMessage, verb }, `intel live-scope ${verb} failed`);
      sendError(res, "db_error", `${verb} failed${code ? ` (${code})` : ""}: ${r.errorMessage ?? "database error"}`, { exposeDetail: true });
    }
  }
}

/** Serve-path truth (lib/liveClaimRead.isPromotedScopeActive) labelled for a human. */
function liveScopeState(row: { scope_key: string; expires_at?: string | null; withdrawn_at?: string | null }, nowMs: number): "active" | "withdrawn" | "expired" {
  if (row.withdrawn_at != null) return "withdrawn";
  return isPromotedScopeActive(row, nowMs) ? "active" : "expired";
}

/**
 * Sends the response for a RESOLVED read error on intel_live_promoted_scopes.
 * A pre-2430 schema answers 503 naming the migration; anything else is 500.
 * Never lets an error read as "no rows".
 */
function sendLiveScopeReadFailure(req: any, res: any, error: { code?: unknown; message?: unknown }): void {
  const code = typeof error?.code === "string" ? error.code : null;
  if (code && LIVE_SCOPE_SCHEMA_MISSING_CODES.has(code)) {
    req.log.error({ pgCode: code }, "intel live-scope list: 2430 columns missing — apply migration 2430");
    sendError(res, "server_not_configured", `intel_live_promoted_scopes read failed (${code}): ${REQUIRES_2430}`);
    return;
  }
  sendError(res, "db_error", `intel_live_promoted_scopes read failed${code ? ` (${code})` : ""}: ${String(error?.message ?? "database error")}`, { exposeDetail: true });
}

const liveScopeTargetSchema = z.object({
  // The scope is (zone_id, claim_type). null is the zone-less scope 2179's CHECK
  // composes as '' — it must be SAID, not defaulted, so the key is required.
  zoneId:    z.string().min(1).max(200).nullable(),
  claimType: z.string().min(1).max(120),
});

/**
 * Provenance is mandatory. `evidence` is what the promoter looked at (the §26
 * density-gate assessment, `npm run report:intel-funnel`) AND why they are
 * signing for it anyway (certifiable is false by construction — see the section
 * header). `expiresAt` is the review horizon: the read path treats an expired
 * row as not promoted, so it is a safety property, and NULL — allowed on the
 * column only so legacy hand inserts stay valid — is not offered here.
 */
const promoteLiveScopeSchema = liveScopeTargetSchema.extend({
  expiresAt: z.string().datetime({ offset: true }),
  evidence:  z.object({
    assessment: z.record(z.unknown()),
    reasoning:  z.string().min(1).max(4000),
  }).passthrough(),
  note: z.string().max(1000).optional(),
});

const withdrawLiveScopeSchema = liveScopeTargetSchema.extend({
  reason: z.string().min(1).max(1000),
});

/**
 * GET /admin/intel/live-scopes
 * Active scopes by default (the allowlist as the serve path sees it right
 * now); ?all=1 adds withdrawn and expired rows (the audit trail).
 */
router.get("/admin/intel/live-scopes", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;
  if (!(await requireLiveScopeSurface(res, sc))) return;

  const all = req.query["all"] === "1" || req.query["all"] === "true";
  const now = new Date();
  const { data, error } = await sc
    .from("intel_live_promoted_scopes")
    .select(LIVE_SCOPE_ROW_COLUMNS)
    .order("promoted_at", { ascending: false });
  if (error) { sendLiveScopeReadFailure(req, res, error); return; }

  const rows = (Array.isArray(data) ? data : []).map((r: any) => ({ ...r, state: liveScopeState(r, now.getTime()) }));
  const scopes = all ? rows : rows.filter((r: any) => r.state === "active");
  res.json({ scopes, total: scopes.length, includesInactive: all, now: now.toISOString() });
});

/**
 * GET /admin/intel/live-scopes/:scopeKey
 * One row, everything on it. scopeKey is the canonical `zone|claim_type`
 * (URL-encode the bar as %7C).
 */
router.get("/admin/intel/live-scopes/:scopeKey", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;
  if (!(await requireLiveScopeSurface(res, sc))) return;

  const scopeKey = String(req.params.scopeKey ?? "");
  if (!scopeKey.includes("|")) {
    sendError(res, "invalid_payload", "scopeKey must be the canonical `<zone_id>|<claim_type>` (bar URL-encoded as %7C)");
    return;
  }
  const now = new Date();
  const { data, error } = await sc
    .from("intel_live_promoted_scopes")
    .select(LIVE_SCOPE_ROW_COLUMNS)
    .eq("scope_key", scopeKey)
    .maybeSingle();
  if (error) { sendLiveScopeReadFailure(req, res, error); return; }
  if (!data) { sendError(res, "not_found", `scope ${scopeKey} has never been promoted`); return; }

  res.json({ scope: { ...(data as any), state: liveScopeState(data as any, now.getTime()) }, now: now.toISOString() });
});

/**
 * POST /admin/intel/live-scopes/promote
 * Promote / re-promote / renew one scope through promoteLiveScope →
 * system_promote_intel_live_scope. Idempotent per scope_key (2430's action
 * table: promoted / repromoted / renewed / already_active); the response says
 * which happened. promoted_by is the admin.
 */
router.post("/admin/intel/live-scopes/promote", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId, displayName } = admin;
  if (!(await requireLiveScopeSurface(res, sc))) return;

  const parsed = promoteLiveScopeSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", `Body must be { zoneId: string|null, claimType, expiresAt: ISO-8601, evidence: { assessment: object, reasoning: string }, note? } — ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    return;
  }
  const { zoneId, claimType, expiresAt, evidence, note } = parsed.data;
  const now = new Date();
  if (Date.parse(expiresAt) <= now.getTime()) {
    sendError(res, "invalid_payload", "expiresAt (the review horizon) must be in the future");
    return;
  }

  if (!(await requireLiveScopeWriter(res, sc))) return;

  const r = await promoteLiveScope(
    { zoneId, claimType, expiresAt, evidence, note: note ?? null, promotedBy: userId, now },
    { client: sc },
  );
  if (r.skipped) { sendLiveScopeWriterFailure(req, res, "promotion", r); return; }

  req.log.info(
    { scopeKey: r.scopeKey, action: r.action, expiresAt: r.expiresAt, adminId: userId, adminName: displayName },
    "intel live scope promoted via admin surface",
  );
  res.json({
    scopeKey: r.scopeKey,
    action: r.action,
    expiresAt: r.expiresAt,
    promotedBy: { userId, displayName },
  });
});

/**
 * POST /admin/intel/live-scopes/withdraw
 * Withdraw one scope through withdrawLiveScope → system_withdraw_intel_live_scope.
 * The row is KEPT (audit); the read path stops serving it at once. Idempotent:
 * a second withdrawal is already_withdrawn (200, no write). A scope that was
 * never promoted is 404 — there is nothing to withdraw and the key is probably wrong.
 */
router.post("/admin/intel/live-scopes/withdraw", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId, displayName } = admin;
  if (!(await requireLiveScopeSurface(res, sc))) return;

  const parsed = withdrawLiveScopeSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", `Body must be { zoneId: string|null, claimType, reason } — ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    return;
  }
  const { zoneId, claimType, reason } = parsed.data;

  if (!(await requireLiveScopeWriter(res, sc))) return;

  const r = await withdrawLiveScope({ zoneId, claimType, reason, withdrawnBy: userId, now: new Date() }, { client: sc });
  if (r.skipped) { sendLiveScopeWriterFailure(req, res, "withdrawal", r); return; }
  if (r.action === "not_found") {
    sendError(res, "not_found", `scope ${liveScopeKey(zoneId, claimType)} has never been promoted; nothing to withdraw`);
    return;
  }

  req.log.info(
    { scopeKey: r.scopeKey, action: r.action, reason, adminId: userId, adminName: displayName },
    "intel live scope withdrawn via admin surface",
  );
  res.json({ scopeKey: r.scopeKey, action: r.action, withdrawnBy: { userId, displayName } });
});

/**
 * GET /admin/verification/attempt-metrics — TV-6c.
 *
 * verified-foundation-plan.md V-6 asks for two things and only the first was
 * built: rate limiting is the cost CONTROL (routes/verification.ts, 3 sessions
 * per 24 h) and "monitor attempts per verified user (>2.0 average means UX
 * friction worth fixing)" is the MEASUREMENT. This is the measurement's
 * reachable caller — without one the module would be the defect TV-7a was, a
 * capability declared, mapped, and called from nowhere.
 *
 * Admin-only: it is a platform-wide figure over every user's verification
 * history, not a per-user fact.
 *
 * Answers 503 rather than a zero when the table cannot be read. A monitoring
 * endpoint that reports "0 attempts" out of a failed read is worse than one
 * that reports nothing, because it is believed. "No verified users yet" —
 * production's actual state today, 0 rows in identity_verifications — is
 * likewise returned as its own state with a null average, not as 0.0.
 *
 * Placed at the end of the file deliberately: every anchored citation into
 * routes/admin.ts names a line below 2400, and inserting a route mid-file
 * would move all of them.
 *
 * Optional `?days=N` bounds the scan to rows created in the last N days.
 */
router.get("/admin/verification/attempt-metrics", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc } = admin;

  const daysRaw = Number(req.query.days);
  const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(3650, Math.floor(daysRaw)) : null;
  const since = days ? new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString() : null;

  let metrics;
  try {
    metrics = await computeAttemptsPerVerifiedUser(sc, { since });
  } catch (err: any) {
    req.log.error({ err }, "admin: verification attempt metrics unreadable");
    sendError(
      res,
      "degraded_unavailable",
      "Verification attempt metrics are unavailable — identity_verifications could not be read",
      { exposeDetail: true },
    );
    return;
  }

  void logAdminAccess(sc, admin.userId, "profile", "list", "view", accessReason(req));
  res.json(metrics);
});

// ── POST /admin/moderation/reports/:id/review ─────────────────────────────────
//
// The route that ACTS on a moderation_reports row (census-trust TV-4a: "nothing
// updates moderation_reports.status, so the queue can only grow"). Moves
// open → reviewing → actioned | dismissed, per MODERATION_REPORT_TRANSITIONS;
// terminal states are 409. The enforcement itself (warn / remove / suspend /
// ban) stays on the user-moderation routes, which take an optional `report_id`
// and link the action to it (lib/moderationAudit.ts checkActionReportLink).
// Placed at the foot of the file so no line a commit-pinned record cites moves.
//
// THE AUDIT ROW AND THE STATUS CHANGE AGREE ON EVERY EXIT (corrected
// 2026-10-06 after independent verification). The first version wrote the
// audit row first, so a concurrent close left an `actioned` AND a `dismissed`
// row for one report, and an unreadable owner table closed the report with no
// audit row at all. Now, for the two closing decisions:
//   1. the accountable user is resolved BEFORE anything is written — the owner
//      the report recorded at intake (`subject_user_id`), else a live lookup;
//      a lookup that cannot run is a retryable 503, and a place, which belongs
//      to nobody, is refused (409): this route's audit trail cannot hold an
//      action with no subject. A report whose person is gone CAN be closed:
//      without such a row, and the answer says so (logWithoutPerson, below);
//   2. the report is CLAIMED with a status-guarded update that must affect
//      exactly one row — zero rows (someone else closed it first) is a 409 and
//      nothing has been written;
//   3. only then is the moderation_actions row written; if that fails, the
//      claim is reversed (guarded on the status this request set) and the
//      answer is 500 saying so; if the reversal also fails, the 500 says THAT.
//
// THE MODERATOR'S IDENTITY AND NOTE NEVER GO ON THE REPORT ROW. The reporter can
// select their own moderation_reports rows directly (RLS
// moderation_reports_select_own / modrep_reporter_read). So resolver_id and
// resolver_note are not written here; the note is the moderation_actions row's
// `reason` and the moderator is its `performed_by` — a service-role-only table
// (2033). Migration 3700 makes it a database guarantee as well: once applied,
// neither client role can SELECT resolver_id or resolver_note at all. Until it
// is applied, this route writing neither is what keeps them from the reporter;
// the audit row carries both facts, or the access log when there is no such row.
const moderationReportReviewSchema = z.object({
  decision: z.enum(["reviewing", "actioned", "dismissed"]),
  note: z.string().trim().max(2000).optional(),
});

/** POST /admin/moderation/reports/:id/review — move a moderation_reports row along its lifecycle, audited */
router.post("/admin/moderation/reports/:id/review", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { sc, userId: adminUserId } = admin;

  const reportId = req.params.id;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reportId)) {
    sendError(res, "invalid_payload", "Report id must be a UUID");
    return;
  }
  const parsed = moderationReportReviewSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }
  const { decision } = parsed.data; if (await refusedAsOwnReport(req, res, sc, adminUserId, "moderation_reports", reportId)) return;
  const note = parsed.data.note && parsed.data.note.length > 0 ? parsed.data.note : null;

  const { data: report, error: readErr } = await sc
    .from("moderation_reports")
    .select("id, subject_type, subject_id, subject_user_id, status")
    .eq("id", reportId)
    .maybeSingle();
  if (readErr) {
    sendError(res, "degraded_unavailable", "This report could not be read right now, so nothing was changed. Please try again.");
    return;
  }
  if (!report) { sendError(res, "not_found", "Report not found"); return; }

  const from = String((report as any).status) as ModerationReportStatus;
  const allowed = MODERATION_REPORT_TRANSITIONS[from] ?? [];
  if (!allowed.includes(decision)) {
    sendError(res, "conflict", `This report is '${from}' and cannot move to '${decision}'`);
    return;
  }
  const closing = decision !== "reviewing";
  const subjectType = String((report as any).subject_type);
  const subjectId = String((report as any).subject_id ?? "");

  // 1. Who is accountable — resolved before any write.
  let ownerUserId: string | null = null; let gone = false;
  if (closing) {
    const recorded = (report as any).subject_user_id;
    if (typeof recorded === "string" && recorded.length > 0) {
      ownerUserId = recorded;
    } else {
      const resolution = await resolveContentOwnerDetailed(sc, subjectType, subjectId);
      if (resolution.outcome === "lookup_failed") {
        sendError(res, "degraded_unavailable", "The reported content's owner could not be looked up right now, so nothing was changed. Please try again.");
        return;
      }
      ownerUserId = resolution.ownerUserId; gone = resolution.outcome === "not_found"; // the thing is gone, or stayed without its person
    }
    if (!ownerUserId && !gone) {
      sendError(res, "conflict", "This report names no accountable user, so this queue cannot record an action on it. Nothing was changed.");
      return;
    }
  }

  // 2. Claim: must move exactly this row out of the state this request read.
  const patch: Record<string, unknown> = { status: decision };
  if (closing) patch.resolved_at = new Date().toISOString();
  const { data: claimed, error: claimErr } = await sc
    .from("moderation_reports")
    .update(patch)
    .eq("id", reportId)
    .eq("status", from)
    .select("id, status, resolved_at");
  if (claimErr) { sendError(res, "db_error", claimErr.message); return; }
  const rows = Array.isArray(claimed) ? claimed : claimed ? [claimed] : [];
  if (rows.length !== 1) {
    sendError(res, "conflict", "This report changed while you were reviewing it. Nothing was recorded. Reload and try again.");
    return;
  }
  if (!closing) { res.json({ report: rows[0], audit: null }); return; }

  // 3. Audit, or undo the claim.
  const written = ownerUserId ? await logModerationAction(
    sc, ownerUserId, adminUserId,
    decision === "dismissed" ? "report_dismissed" : "report_actioned",
    note,
    { report_id: reportId, target_type: subjectType, target_id: subjectId },
  ) : null;
  const nobody = !written || (!written.ok && await reportedAccountIsGone(sc, subjectType, subjectId));
  const auditR = nobody
    ? await logWithoutPerson(sc, adminUserId, "profile", `moderation_report:${reportId}`, `closed as ${decision}${note ? `: ${note}` : ""}`).then(({ error }) => ({ ok: !error, error: error?.message, id: undefined }))
    : written;
  if (!auditR.ok) {
    const { data: undone, error: undoErr } = await sc
      .from("moderation_reports")
      .update({ status: from, resolved_at: null })
      .eq("id", reportId)
      .eq("status", decision)
      .select("id");
    const undoneRows = Array.isArray(undone) ? undone : undone ? [undone] : [];
    if (undoErr || undoneRows.length !== 1) {
      req.log?.error?.({ reportId, auditError: auditR.error, undoError: undoErr?.message ?? "no row" }, "moderation review: audit write failed AND the claim could not be reversed");
      sendError(res, "db_error", `Audit write failed and the report could not be restored: it now reads '${decision}' with no audit row. Fix by hand. (${auditR.error})`, { exposeDetail: true });
      return;
    }
    sendError(res, "db_error", `Audit write failed, so the report was restored to '${from}'. Nothing was recorded. (${auditR.error})`, { exposeDetail: true });
    return;
  }

  if (nobody) {
    res.json({ report: rows[0], audit: "skipped_no_owner", auditId: null, message: "The report is closed. It names no account, so no measure was taken against anybody." });
    return;
  }
  res.json({ report: rows[0], audit: "recorded", auditId: auditR.id ?? null });
});

/**
 * Who took a step, and why, when the person it is about deleted the account. `moderation_actions` refuses a row that
 * names nobody (moderation_actions_terminal_target, 4043), and the reporter can read their own report. So it goes to
 * the log that only the server reads. Unlike logAdminAccess it answers when that failed.
 */
async function logWithoutPerson(sc: any, adminId: string, recordType: "profile" | "trip" | "event", recordId: string, what: string): Promise<{ error: { message: string } | null }> {
  const { error } = await sc.from("admin_access_log").insert({
    admin_id: adminId, record_type: recordType, record_id: recordId, action_taken: "expand", reason: what, timestamp: new Date().toISOString(),
  });
  return { error };
}

// A profile can stay active while API access is suspended. Keep the history
// window stable, but compute enforcement from every state in this same read.
// The table is unique by (user_id, state). An unexpectedly long or truncated
// state list is an incomplete record, never evidence of unrestricted access.
const SUMMARY_STATE_BOUND = 50;
type SummaryState = { state: string; expires_at: string | null };
function checkedStateRows(result: { data: SummaryState[] | null; error?: unknown; count?: number | null } | null) {
  const rows = result?.data;
  if (!Array.isArray(rows) || rows.length > SUMMARY_STATE_BOUND ||
      (result?.count != null && result.count !== rows.length) ||
      rows.some(row => !row || typeof row.state !== "string")) return null;
  return result;
}

function summarizeAccountStates(rows: SummaryState[]) {
  const now = Date.now();
  return {
    accountStates: rows.slice(0, 10),
    accessSnapshot: {
      checkedAt: new Date(now).toISOString(),
      restriction: pickRestriction(rows, now),
      interactionsRestricted: rows.some(row => row.state === "restricted" && isRestrictionRowInForce(row.expires_at, now)),
    },
  };
}

export default router;

// lib/hotPathCache.ts: every flag write above ends this instance's remembered flag rows (other instances: within 15s). At the foot so no cited line moves.
import { invalidateFeatureFlagCache } from "../lib/hotPathCache.js";
import { withBanOffence } from "../lib/banOffence.js"; // at the foot: this file is cited by line

/**
 * The report whose photos an administrator asks for, or null after it answered. Not one that concerns this administrator,
 * nor one nobody can place: the list hides there who sent it and what they wrote. At the foot so no cited line moves.
 */
async function reportToOpen(req: any, res: any, admin: { sc: any; userId: string }) {
  const { sc, userId } = admin, id = req.params.id.toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) { sendError(res, "invalid_payload", "Report id must be a UUID"); return null; }
  res.set("Cache-Control", "private, no-store");
  const own = await keptReports(req, sc, userId, "moderation_reports", (q) => q.eq("id", id), true);
  if (!own || own.unknown.has(id)) { sendError(res, "degraded_unavailable", "It could not be read whether this report concerns you, so its photos stay closed. Please try again."); return null; }
  if (own.ids.includes(id)) { sendError(res, "not_found", "Report not found"); return null; }
  const { data: report, error } = await sc.from("moderation_reports").select("id, reporter_id, subject_type, subject_id, details, image_url").eq("id", id).maybeSingle();
  if (error) { sendError(res, "degraded_unavailable", "This report could not be read right now. Please try again."); return null; }
  if (!report) { sendError(res, "not_found", "Report not found"); return null; }
  return report;
}

/**
 * GET /admin/moderation/reports/:id/photos — the photos that the reporter sent with one report, each with an address that
 * lives for a minute (lib/reportPhotos.ts). Every look is noted.
 */
router.get("/admin/moderation/reports/:id/photos", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const report = await reportToOpen(req, res, admin);
  if (!report) return;
  const photos = await openReportPhotos(admin.sc, report);
  if (photos.length > 0) await logAdminAccess(admin.sc, admin.userId, "profile", report.reporter_id ?? report.id, "expand", [accessReason(req), `photos of moderation report ${report.id}`].filter(Boolean).join(" | "));
  res.json({ photos });
});

/**
 * GET /admin/moderation/reports/:id/review-photos — the same for the photos of the review that was reported, in whatever
 * state it is now (lib/reviewPhotos.ts). The note names the report and not the author, who may have written without a name.
 */
router.get("/admin/moderation/reports/:id/review-photos", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const report = await reportToOpen(req, res, admin);
  if (!report) return;
  if (report.subject_type !== "review") { sendError(res, "not_found", "This report is not about a review"); return; }
  const { data: review, error } = await admin.sc.from("reviews").select("id, reviewer_id, photos").eq("id", report.subject_id).maybeSingle();
  if (error) { sendError(res, "degraded_unavailable", "The reported review could not be read right now. Please try again."); return; }
  if (!review) { sendError(res, "not_found", "The reported review no longer exists"); return; }
  const photos = await openReportedReviewPhotos(admin.sc, review);
  if (photos.length > 0) await logAdminAccess(admin.sc, admin.userId, "profile", report.id, "expand", [accessReason(req), `photos of the review in moderation report ${report.id}`].filter(Boolean).join(" | "));
  res.json({ photos });
});
import { openReportPhotos, photosOfReport } from "../lib/reportPhotos.js"; import { openReportedReviewPhotos } from "../lib/reviewPhotos.js";

/**
 * GET /admin/moderation/reports/:id/content-photos — the photos and videos of the story, highlight, memory or shared
 * moment that was reported, as its page shows them (lib/reportedContentMedia.ts). A photo opens for a minute, a video
 * for ten. Every look is noted.
 */
router.get("/admin/moderation/reports/:id/content-photos", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const report = await reportToOpen(req, res, admin);
  if (!report) return;
  const found = await openReportedContentMedia(admin.sc, report.subject_type, report.subject_id);
  if (!found.ok) {
    if (found.reason === "unreadable") {
      req.log.error({ err: found.error, table: found.table, reportId: report.id }, "the reported content could not be read for a moderator");
      sendError(res, "degraded_unavailable", "What was reported could not be read right now. Please try again.");
    } else sendError(res, "not_found", found.reason === "gone" ? "What was reported is no longer there" : "The photos of this kind of report are not opened here");
    return;
  }
  if (found.photos.length + found.videos.length > 0) await logAdminAccess(admin.sc, admin.userId, "profile", report.id, "expand", [accessReason(req), `photos of the ${report.subject_type} in moderation report ${report.id}`].filter(Boolean).join(" | "));
  res.json({ photos: found.photos, videos: found.videos, more: found.more });
});
import { openReportedContentMedia } from "../lib/reportedContentMedia.js";

/** The attempt never got as far as the sign-in identity, so there is no result to confirm. An administrator can
 * give its claim back, which erases nothing. False: it was not, and the request stays on hold as before. */
async function answeredByRelease(res: Response, admin: { sc: any; userId: string }, requestId: string, command: { generation: string; reason: string }): Promise<boolean> {
  const release = await releaseInterruptedDeletion(admin.sc, requestId, { actorId: admin.userId, ...command });
  if (release.kind === 'released') res.json({ ok: true, completed: false, released: true, alreadyReleased: release.alreadyReleased, deletionRequestId: requestId, generation: command.generation });
  if (release.kind === 'refused') sendError(res, 'conflict', release.message);
  if (release.kind === 'unconfirmed') sendError(res, 'upstream_error', release.message);
  return release.kind !== 'held';
}

/**
 * Search, the map and the follow rules read copies of the setting, so a profile is private only once these say it too. The
 * copies are written from what is stored by then. A choice that the person saved in between puts the restriction back itself
 * (lib/profileRestrictions.ts); until it has, the administrator is told that the profile is not private. False: it is not,
 * and that has been answered.
 */
async function privateEverywhere(req: any, res: Response, sc: any, userId: string, now: string): Promise<boolean> {
  const { error, visibility } = await copyProfileVisibility(sc, userId, "private", now, req.log);
  if (!error && visibility === "private") return true;
  req.log.error({ err: error, userId, visibility }, "restrict-visibility: the profile is not private everywhere");
  if (error) sendError(res, "db_error", "The restriction is stored, but search can still show this profile. Please try again.", { exposeDetail: true });
  else sendError(res, "conflict", "This person changed who can see their profile at the same moment, so it is not private. Please try again.");
  return false;
}
import { copyProfileVisibility } from "./profile.js"; import { RESTRICTIONS_LIFTED } from "../lib/profileRestrictions.js";

/**
 * POST /admin/users/:userId/lift-profile-restrictions — the person decides again who sees their profile and their posts, and
 * who may write to them, and can write a bio and start conversations again. The row is what lifts it, except the messaging restriction,
 * which is a row of its own. No setting changes here: they stay as the administrator left them until the person chooses. A
 * ban or a suspension is lifted by /restore, and a restriction that was set on the trust pages is lifted there.
 */
router.post("/admin/users/:userId/lift-profile-restrictions", async (req, res) => {
  const admin = await requireAdmin(req, res, { withDisplayName: true });
  if (!admin) return;
  const { userId } = req.params; if (refusedOwnRestore(res, admin.userId, userId)) return;
  const reason: string | null = (req.body as any)?.reason ?? null;
  const lifted = await logModerationAction(admin.sc, userId, admin.userId, RESTRICTIONS_LIFTED, reason ?? "Profile restrictions lifted by admin");
  if (!lifted.ok) { sendError(res, "db_error", `The restrictions still stand: ${lifted.error}`, { exposeDetail: true }); return; }
  try { await liftModerationMessaging(admin.sc, userId, admin.userId); } catch (err) {
    req.log.error({ err, userId }, "lift-profile-restrictions: the messaging restriction still stands");
    sendError(res, "db_error", "Profile and posts are lifted, but this person still cannot start conversations. Please try again.", { exposeDetail: true });
    return;
  }
  await invalidateCompassCache(admin.sc, userId, "trust_restriction_lifted");
  res.json({ ok: true, profileRestrictionsLifted: true });
});

/**
 * For "Restrict messaging": sets the restriction that every way to write to somebody asks about, so the person starts no
 * conversation. They still answer whoever has written to them, and can appeal. It also keeps them from proposing changes to a
 * group trip, from submitting public content and from boosts (lead ruling D-24, services/trust/TrustPrivacyGuard.ts). Sent
 * twice, it is stored once. False: it was not set, and that has been answered.
 */
async function messagingStopped(req: any, res: any, sc: any, userId: string): Promise<boolean> {
  try { await applyRestriction(sc, { userId, restrictionType: "messaging", reason: BY_USER_MODERATION }); } catch (err) {
    req.log.error({ err, userId }, "restrict-messaging: the restriction could not be stored");
    sendError(res, "db_error", "Messaging could not be restricted: this person can still start conversations. Please try again.", { exposeDetail: true });
    return false;
  }
  await invalidateCompassCache(sc, userId, "admin_restrict"); // boosts end with it, as in routes/trust-admin.ts
  return true;
}
import { applyRestriction, BY_USER_MODERATION, liftModerationMessaging } from "../services/trust/TrustRestrictionService.js"; import { invalidate as invalidateCompassCache } from "../compass/CompassCacheEngine.js";
