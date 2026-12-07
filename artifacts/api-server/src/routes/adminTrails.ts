/**
 * Admin — Trails moderation and trend integrity review. census-discovery §86
 * (lane W10-T): DV-74 (`11` §8 "Trail merge", "Trail archive", "trend integrity
 * review"; `11` §10 "admin actions are audited"), DC-04 (`02` §15's moderation
 * moves), DV-24 (edge review).
 *
 *   POST /admin/discovery/trails/:id/lifecycle     { to, reason, idempotencyKey? }  needs_update | stale | active | archived
 *   POST /admin/discovery/trails/:id/archive       { reason, idempotencyKey? }      `11` §8 "Trail archive"
 *   POST /admin/discovery/trails/:id/merge         { intoTrailId, reason, idempotencyKey? }  `11` §8 "Trail merge"
 *   POST /admin/discovery/trails/:id/edges/review  { toTrailId, edgeType, verdict, reason, idempotencyKey? }
 *   POST /admin/discovery/trails/:id/curate        { sourceType, sourceId, relationship, signal?, reason, idempotencyKey? }  Local Picks (`02` §5 curated catalog)
 *   GET  /admin/discovery/trails/:id/audit         the audit trail of one Trail
 *   GET  /admin/discovery/trend-integrity/trails/:id          the evidence, raw (`11` §4 admin diagnostics)
 *   POST /admin/discovery/trend-integrity/reviews   { subjectKind, subjectId, verdict, reason, evidence?, idempotencyKey? }
 *
 * Guarded by the shared `requireAdmin` (role 'admin'). Every write is one 3486
 * function call that changes the data AND appends its audit row in one
 * transaction (services/trails/trailAdmin.ts), exactly as §52's ledger actions
 * are audited. A replay answers 200 with `replayed: true`; a new action 201.
 */
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAdmin } from "../lib/requireAdmin.js";
import { sendError } from "../lib/http.js";
import {
  adminIdempotencyKey, curateTrailContentAsAdmin, mergeTrailsAsAdmin, moveTrailLifecycleAsAdmin, readTrailAdminAudit, recordTrendIntegrityReview,
  reviewTrailEdgeAsAdmin, trailTrendEvidence, type TrailAdminOutcome,
} from "../services/trails/trailAdmin.js";
import { decideTrailReview, listPendingTrailReviews } from "../services/trails/trailReview.js";

const router = Router();

const IdParam = z.string().uuid();
const Reason = z.string().trim().min(1).max(2000);
const Key = z.string().trim().min(1).max(200).nullish();

/** Refusals that are decisions about the data (409), not faults. */
const CONFLICTS: ReadonlySet<string> = new Set([
  "transition_not_allowed", "no_op", "same_trail", "source_archived", "target_archived", "target_descends_from_source",
  "idempotency_key_reused", "edge_type_not_declarable", "label_refused",
]);

function send(res: any, r: TrailAdminOutcome): void {
  if (r.ok) { res.status(r.replayed ? 200 : 201).json({ ...r.value, replayed: r.replayed }); return; }
  if (r.reason === "forbidden") { res.status(403).json({ error: "forbidden" }); return; }
  if (r.reason === "unavailable") return sendError(res, "degraded_unavailable", "Trail moderation is currently unavailable on this deployment.");
  if (r.reason === "degraded") return sendError(res, "degraded_unavailable", "Trail moderation could not be completed; nothing was changed. Retry with the same idempotency key.");
  if (r.reason === "unknown_trail" || r.reason === "unknown_target" || r.reason === "unknown_content") return sendError(res, "not_found", r.reason);
  if (r.reason === "source_unreadable") return sendError(res, "degraded_unavailable", "the content could not be verified; nothing was curated");
  if (r.reason === "unverifiable_source_type") return sendError(res, "invalid_payload", r.reason);
  if (r.reason === "reason_required" || r.reason === "unknown_state" || r.reason === "unknown_verdict" || r.reason === "unknown_subject_kind") {
    return sendError(res, "invalid_payload", r.reason);
  }
  if (CONFLICTS.has(r.reason)) { res.status(409).json({ error: "conflict", reason: r.reason, detail: r.detail ?? null }); return; }
  sendError(res, "db_error", r.reason);
}

router.post("/admin/discovery/trails/:id/lifecycle", asyncHandler(async (req, res) => {
  const ctx = await requireAdmin(req, res);
  if (!ctx) return;
  const id = IdParam.safeParse(req.params.id);
  const body = z.object({ to: z.enum(["active", "needs_update", "stale", "archived"]), reason: Reason, idempotencyKey: Key }).strict().safeParse(req.body ?? {});
  if (!id.success || !body.success) return sendError(res, "invalid_payload", "body must be { to, reason }");
  const key = adminIdempotencyKey("trail_lifecycle", ctx.userId, { trail: id.data, to: body.data.to, reason: body.data.reason }, body.data.idempotencyKey);
  send(res, await moveTrailLifecycleAsAdmin(ctx.sc, id.data, body.data.to, { userId: ctx.userId, reason: body.data.reason, idempotencyKey: key }));
}));

router.post("/admin/discovery/trails/:id/archive", asyncHandler(async (req, res) => {
  const ctx = await requireAdmin(req, res);
  if (!ctx) return;
  const id = IdParam.safeParse(req.params.id);
  const body = z.object({ reason: Reason, idempotencyKey: Key }).strict().safeParse(req.body ?? {});
  if (!id.success || !body.success) return sendError(res, "invalid_payload", "body must be { reason }");
  const key = adminIdempotencyKey("trail_lifecycle", ctx.userId, { trail: id.data, to: "archived", reason: body.data.reason }, body.data.idempotencyKey);
  send(res, await moveTrailLifecycleAsAdmin(ctx.sc, id.data, "archived", { userId: ctx.userId, reason: body.data.reason, idempotencyKey: key }));
}));

router.post("/admin/discovery/trails/:id/merge", asyncHandler(async (req, res) => {
  const ctx = await requireAdmin(req, res);
  if (!ctx) return;
  const id = IdParam.safeParse(req.params.id);
  const body = z.object({ intoTrailId: z.string().uuid(), reason: Reason, idempotencyKey: Key }).strict().safeParse(req.body ?? {});
  if (!id.success || !body.success) return sendError(res, "invalid_payload", "body must be { intoTrailId, reason }");
  const key = adminIdempotencyKey("trail_merge", ctx.userId, { from: id.data, into: body.data.intoTrailId, reason: body.data.reason }, body.data.idempotencyKey);
  send(res, await mergeTrailsAsAdmin(ctx.sc, id.data, body.data.intoTrailId, { userId: ctx.userId, reason: body.data.reason, idempotencyKey: key }));
}));

router.post("/admin/discovery/trails/:id/edges/review", asyncHandler(async (req, res) => {
  const ctx = await requireAdmin(req, res);
  if (!ctx) return;
  const id = IdParam.safeParse(req.params.id);
  const body = z.object({
    toTrailId: z.string().uuid(),
    edgeType: z.enum(["parent", "related", "seasonal_variant", "geographic_sub", "experience_branch"]),
    verdict: z.enum(["accepted", "rejected"]),
    reason: Reason, idempotencyKey: Key,
  }).strict().safeParse(req.body ?? {});
  if (!id.success || !body.success) return sendError(res, "invalid_payload", "body must be { toTrailId, edgeType, verdict, reason }");
  const key = adminIdempotencyKey("trail_edge_review", ctx.userId, { from: id.data, to: body.data.toTrailId, type: body.data.edgeType, verdict: body.data.verdict, reason: body.data.reason }, body.data.idempotencyKey);
  send(res, await reviewTrailEdgeAsAdmin(ctx.sc, id.data, body.data.toTrailId, body.data.edgeType, body.data.verdict, { userId: ctx.userId, reason: body.data.reason, idempotencyKey: key }));
}));

router.post("/admin/discovery/trails/:id/curate", asyncHandler(async (req, res) => {
  const ctx = await requireAdmin(req, res);
  if (!ctx) return;
  const id = IdParam.safeParse(req.params.id);
  const body = z.object({
    sourceType: z.enum(["post", "place", "event", "route"]),
    sourceId: z.string().uuid(),
    relationship: z.enum(["primary", "supporting", "signal"]),
    signal: z.string().max(40).nullish(),
    reason: Reason, idempotencyKey: Key,
  }).strict().safeParse(req.body ?? {});
  if (!id.success || !body.success) return sendError(res, "invalid_payload", "body must be { sourceType, sourceId, relationship, reason }");
  const b = body.data;
  const key = adminIdempotencyKey("trail_curate", ctx.userId, { trail: id.data, type: b.sourceType, source: b.sourceId, rel: b.relationship, signal: b.signal ?? null, reason: b.reason }, b.idempotencyKey);
  send(res, await curateTrailContentAsAdmin(ctx.sc, id.data, { sourceType: b.sourceType, sourceId: b.sourceId, relationship: b.relationship, signal: b.signal ?? null }, { userId: ctx.userId, reason: b.reason, idempotencyKey: key }));
}));

router.get("/admin/discovery/trails/:id/audit", asyncHandler(async (req, res) => {
  const ctx = await requireAdmin(req, res);
  if (!ctx) return;
  const id = IdParam.safeParse(req.params.id);
  if (!id.success) return sendError(res, "invalid_payload", "id must be a uuid");
  res.set("Cache-Control", "private, no-store");
  const r = await readTrailAdminAudit(ctx.sc, ctx.userId, id.data);
  if (!r.ok) return send(res, r);
  res.json(r.value);
}));

router.get("/admin/discovery/trend-integrity/trails/:id", asyncHandler(async (req, res) => {
  const ctx = await requireAdmin(req, res);
  if (!ctx) return;
  const id = IdParam.safeParse(req.params.id);
  if (!id.success) return sendError(res, "invalid_payload", "id must be a uuid");
  res.set("Cache-Control", "private, no-store");
  const r = await trailTrendEvidence(ctx.sc, ctx.userId, id.data);
  if (!r.ok) return send(res, r);
  res.json(r.value);
}));

router.post("/admin/discovery/trend-integrity/reviews", asyncHandler(async (req, res) => {
  const ctx = await requireAdmin(req, res);
  if (!ctx) return;
  const body = z.object({
    subjectKind: z.enum(["trail", "place"]),
    subjectId: z.string().trim().min(1).max(200),
    verdict: z.enum(["confirmed", "suspect", "suppressed", "cleared"]),
    reason: Reason,
    evidence: z.record(z.string(), z.unknown()).optional(),
    idempotencyKey: Key,
  }).strict().safeParse(req.body ?? {});
  if (!body.success) return sendError(res, "invalid_payload", "body must be { subjectKind, subjectId, verdict, reason }");
  const b = body.data;
  const key = adminIdempotencyKey("trend_integrity_review", ctx.userId, { kind: b.subjectKind, subject: b.subjectId, verdict: b.verdict, reason: b.reason }, b.idempotencyKey);
  send(res, await recordTrendIntegrityReview(ctx.sc, b.subjectKind, b.subjectId, b.verdict, b.evidence ?? {}, { userId: ctx.userId, reason: b.reason, idempotencyKey: key }));
}));

// ── Lead ruling D-66: review before a Trail is visible (3977) ────────────────

/** The queue: pending Trails, oldest first. An unreadable queue is a 503, never "nothing pending". */
router.get("/admin/discovery/trail-reviews/pending", asyncHandler(async (req, res) => {
  const ctx = await requireAdmin(req, res);
  if (!ctx) return;
  const query = z.object({ afterCreatedAt: z.string().datetime({ offset: true }).optional(), afterId: IdParam.optional() }).strict().safeParse(req.query);
  if (!query.success || Boolean(query.data.afterCreatedAt) !== Boolean(query.data.afterId)) return sendError(res, "invalid_payload", "A complete review cursor is required.");
  const after = query.data.afterCreatedAt && query.data.afterId ? { createdAt: query.data.afterCreatedAt, id: query.data.afterId } : undefined;
  const r = await listPendingTrailReviews(ctx.sc, 50, after);
  if (r.refusal) return sendError(res, "degraded_unavailable", r.refusal === "unavailable" ? "Trail review is not available on this deployment (3977 not applied)." : "The review queue could not be read.");
  const last = r.trails.at(-1);
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ trails: r.trails.map((t) => ({ id: t.id, slug: t.slug, title: t.title, description: t.description, destination: t.destination, createdBy: t.created_by, createdAt: t.created_at, lifecycle: t.lifecycle_status })),
    next: r.trails.length === 50 && last ? { createdAt: last.created_at, id: last.id } : null });
}));

/** Approve or reject a pending Trail. A rejection needs a reason, which its creator is shown. */
router.post("/admin/discovery/trails/:id/review", asyncHandler(async (req, res) => {
  const ctx = await requireAdmin(req, res);
  if (!ctx) return;
  const id = IdParam.safeParse(req.params.id);
  const body = z.object({ decision: z.enum(["approve", "reject"]), reason: z.string().trim().min(1).max(500).nullish() }).strict().safeParse(req.body ?? {});
  if (!id.success || !body.success) return sendError(res, "invalid_payload", "body must be { decision: approve|reject, reason? }");
  if (body.data.decision === "reject" && !body.data.reason) return sendError(res, "invalid_payload", "a rejection needs a reason");
  const r = await decideTrailReview(ctx.sc, id.data, ctx.userId, body.data.decision, body.data.reason ?? null);
  if (r.ok) { res.json({ trail: r.trail }); return; }
  if (r.reason === "unknown_trail") return sendError(res, "not_found", "trail not found");
  if (r.reason === "not_pending") { res.status(409).json({ error: "conflict", reason: "not_pending", reviewState: r.detail ?? null }); return; }
  if (r.reason === "invalid") return sendError(res, "invalid_payload", r.detail ?? "invalid decision");
  if (r.reason === "unavailable") return sendError(res, "degraded_unavailable", "Trail review is not available on this deployment (3977 not applied).");
  sendError(res, "degraded_unavailable", "The decision could not be recorded; nothing was changed.");
}));

export default router;
