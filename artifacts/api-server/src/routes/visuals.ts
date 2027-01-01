/**
 * Visual generation API — /api/visuals/*
 *
 * The server owns everything sensitive: it loads the canonical entity from the DB
 * and ignores any client-supplied owner/prompt/provider/model/storage fields.
 * Authorization: event → host, trip → owner, place → admin.
 */
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { sendError } from "../lib/http.js";
import { requireUser } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isAdmin } from "../lib/requireAdmin.js";
import { coerceStyle } from "../lib/visuals/styles.js";
import {
  requestGeneration,
  categoryFallbackUrl,
  type GenerationRequest, placeVisual, sourceOfVisual, takeOffVisual, withCoverMark,
} from "../lib/visuals/service.js";
import { emitVisualEvent } from "../lib/visuals/analytics.js";
import type { VisualEntityType, VisualPurpose } from "../lib/visuals/types.js";

const router = Router();

const ENTITY_TYPES = ["event", "place", "trip", "city_guide", "group", "content"] as const;
const PURPOSES = [
  "event_header",
  "place_header",
  "trip_cover",
  "city_guide_cover",
  "group_cover",
  "generic_content_header",
] as const;

const GenerateBody = z.object({
  entityType: z.enum(ENTITY_TYPES),
  entityId: z.string().min(1).max(200),
  purpose: z.enum(PURPOSES),
  style: z.string().max(60).optional(),
  preferences: z
    .object({
      people: z.enum(["auto", "people", "no_people"]).optional(),
      timeOfDay: z
        .enum(["auto", "morning", "afternoon", "sunset", "evening", "night"])
        .optional(),
      renderMode: z.enum(["realistic", "illustrated"]).optional(),
      mood: z.string().max(60).optional(),
    })
    .optional(),
});

/** Is this user allowed to generate/replace visuals for this entity? */
async function canEditEntity(
  sc: any,
  entityType: VisualEntityType,
  entityId: string,
  userId: string,
): Promise<boolean> {
  // Admins can always manage visuals. The role question goes through the shared
  // predicate (lib/requireAdmin) rather than a local read: `isAdmin` sends
  // nothing, so this function keeps returning a plain boolean and its callers
  // keep owning their own 403.
  //
  // It is asked last: the owner's own visual does not depend on it, and a role
  // that cannot be read throws, which is a 503 for everybody else. Before, it
  // read as "no administrator" and was answered with a 403.
  if (entityType === "event") {
    const { data, error } = await sc.from("events").select("host_id").eq("id", entityId).maybeSingle(); refuseUnread(error);
    if (data?.host_id === userId) return true;
  }
  if (entityType === "trip") {
    const { data, error } = await sc.from("trips").select("owner_id").eq("id", entityId).maybeSingle(); refuseUnread(error);
    if (data?.owner_id === userId) return true;
  }
  // Places and other reference entities are admin-managed only.
  return await isAdmin(sc, userId);
}

// ── POST /api/visuals/generate ────────────────────────────────────────────────
router.post(
  "/visuals/generate",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const parsed = GenerateBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      return sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "invalid body");
    }
    const sc = getServiceClient();
    if (!sc) return sendError(res, "server_not_configured");

    const { entityType, entityId, purpose, style, preferences } = parsed.data;
    if (!(await canEditEntity(sc, entityType, entityId, auth.user.id))) {
      return sendError(res, "forbidden", "You cannot generate a visual for this entity");
    }

    const request: GenerationRequest = {
      entityType,
      entityId,
      purpose: purpose as VisualPurpose,
      ownerUserId: auth.user.id,
      style: coerceStyle(style),
      preferences,
    };
    const outcome = await requestGeneration(request);
    if (!outcome.ok) {
      if (outcome.status === "rate_limited") return sendError(res, "rate_limited", outcome.error);
      if (outcome.status === "disabled") return sendError(res, "feature_disabled", outcome.error);
      if (outcome.status === "blocked") return sendError(res, "forbidden", outcome.error ?? "Visual blocked by content policy");
      if (outcome.status === "no_reference_fallback") {
        // Expected policy outcome for specific named real places without verified
        // reference images. Generation is skipped; serve a category fallback instead.
        return res.status(200).json({
          status: "no_reference_fallback",
          entityType,
          entityId,
          purpose,
          style: request.style,
          fallbackImageUrl: categoryFallbackUrl(entityType === "place" ? parsed.data.entityType : null, entityType),
          disclaimerRequired: true,
          disclaimerText: "Representative image — not a photo of the actual location.",
          message: "Generation skipped: specific real places require verified reference images.",
        });
      }
      return sendError(res, "db_error", outcome.error);
    }

    // The VisualGenerationWorker picks up the queued row asynchronously.
    return res.status(202).json({
      id: outcome.visualId,
      status: outcome.status,
      entityType,
      entityId,
      purpose,
      style: request.style,
      imageUrl: null,
    });
  }),
);

// ── GET /api/visuals/:id ──────────────────────────────────────────────────────
router.get(
  "/visuals/:id",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const sc = getServiceClient();
    if (!sc) return sendError(res, "server_not_configured");
    const { data, error } = await sc
      .from("generated_visuals")
      .select(
        "id, entity_type, entity_id, purpose, status, style, source_image_url, hero_path, card_path, thumbnail_path, share_path, moderation_status, failure_code, created_at, updated_at",
      )
      .eq("id", req.params.id)
      .maybeSingle();
    if (error) return sendError(res, "db_error");
    if (!data) return sendError(res, "not_found");
    // Enforce entity ownership — must be the host/owner/admin of the underlying entity.
    if (!(await canEditEntity(sc, data.entity_type, data.entity_id, auth.user.id))) {
      return sendError(res, "forbidden");
    }
    return res.json({ visual: (await withCoverMark(sc, data.entity_type, data.entity_id, [data]))[0] });
  }),
);

// ── GET /api/visuals/entity/:entityType/:entityId ─────────────────────────────
router.get(
  "/visuals/entity/:entityType/:entityId",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const et = req.params.entityType;
    if (!ENTITY_TYPES.includes(et as any)) return sendError(res, "invalid_payload", "bad entityType");
    const sc = getServiceClient();
    if (!sc) return sendError(res, "server_not_configured");
    // Enforce entity ownership before listing any visuals.
    if (!(await canEditEntity(sc, et as VisualEntityType, req.params.entityId, auth.user.id))) {
      return sendError(res, "forbidden");
    }
    const { data, error } = await sc
      .from("generated_visuals")
      .select("id, purpose, status, style, source_image_url, hero_path, created_at")
      .eq("entity_type", et)
      .eq("entity_id", req.params.entityId)
      .order("created_at", { ascending: false })
      .limit(20);
    if (error) return sendError(res, "db_error");
    return res.json({ visuals: data?.length ? await withCoverMark(sc, et as string, String(req.params.entityId), data) : [] });
  }),
);

// ── POST /api/visuals/:id/regenerate ──────────────────────────────────────────
router.post(
  "/visuals/:id/regenerate",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const sc = getServiceClient();
    if (!sc) return sendError(res, "server_not_configured");
    const { data: prior } = await sc
      .from("generated_visuals")
      .select("entity_type, entity_id, purpose, style")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!prior) return sendError(res, "not_found");
    if (!(await canEditEntity(sc, prior.entity_type, prior.entity_id, auth.user.id))) {
      return sendError(res, "forbidden");
    }
    const regenOutcome = await requestGeneration({
      entityType: prior.entity_type,
      entityId: prior.entity_id,
      purpose: prior.purpose,
      ownerUserId: auth.user.id,
      style: prior.style,
      force: true,
    });
    if (!regenOutcome.ok) {
      if (regenOutcome.status === "rate_limited") return sendError(res, "rate_limited", regenOutcome.error); if (regenOutcome.status === "disabled") return sendError(res, "feature_disabled", regenOutcome.error);
      if (regenOutcome.status === "blocked") return sendError(res, "forbidden", regenOutcome.error ?? "Visual blocked by content policy");
      if (regenOutcome.status === "no_reference_fallback") {
        return res.status(200).json({
          status: "no_reference_fallback",
          entityType: prior.entity_type,
          entityId: prior.entity_id,
          fallbackImageUrl: categoryFallbackUrl(null, prior.entity_type),
          disclaimerRequired: true,
          disclaimerText: "Representative image — not a photo of the actual location.",
          message: "Regeneration skipped: specific real places require verified reference images.",
        });
      }
      return sendError(res, "db_error", regenOutcome.error);
    }
    // The VisualGenerationWorker picks up the queued row asynchronously.
    return res.status(202).json({ id: regenOutcome.visualId, status: regenOutcome.status });
  }),
);

// ── POST /api/visuals/:id/accept ──────────────────────────────────────────────
const NOT_ACCEPTABLE = "This image is no longer available. Please regenerate it.";

router.post(
  "/visuals/:id/accept",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const sc = getServiceClient();
    if (!sc) return sendError(res, "server_not_configured");
    const { data: v, error: readErr } = await sc
      .from("generated_visuals")
      .select("id, entity_type, entity_id, purpose, style, status, provider, input_snapshot, source_image_url")
      .eq("id", req.params.id)
      .maybeSingle();
    if (readErr) return sendError(res, "db_error", readErr.message);
    if (!v) return sendError(res, "not_found");
    if (!(await canEditEntity(sc, v.entity_type, v.entity_id, auth.user.id))) {
      return sendError(res, "forbidden");
    }
    if (v.status !== "ready") return sendError(res, "invalid_state_transition", NOT_ACCEPTABLE);
    // The editor can change after canEditEntity. Recheck under the same
    // transaction that binds acceptance to this entity and ready visual.
    const now = new Date().toISOString();
    const { data: accepted, error: writeErr } = await sc.rpc("accept_generated_visual", {
      p_actor: auth.user.id,
      p_visual: req.params.id,
      p_entity_type: v.entity_type,
      p_entity_id: v.entity_id,
      p_at: now,
    });
    if (writeErr) return sendError(res, "db_error", writeErr.message);
    if (accepted?.denied === true) return sendError(res, "forbidden");
    // PostgreSQL can serialize the same timestamptz using +00:00 instead of Z.
    if (!accepted || accepted.id !== req.params.id.toLowerCase() ||
        typeof accepted.accepted_at !== "string" ||
        Date.parse(accepted.accepted_at) !== Date.parse(now)) {
      return sendError(res, "invalid_state_transition", NOT_ACCEPTABLE);
    }
    // The receipt only records the acceptance; this puts the picture on the
    // item. While a retry can still put it there the answer is not "ok", and
    // accepting again is safe. A visual without a picture, or of a place that
    // has no row here, changes no cover on any retry: "ok" is the recorded
    // acceptance, and the event says that nothing was applied.
    const placed = await placeVisual(sc, v, { url: v.source_image_url, source: sourceOfVisual(v), actorId: auth.user.id, chosenAt: now });
    if (placed === "refused") return sendError(res, "forbidden");
    if (placed === "unavailable") return sendError(res, "degraded_unavailable", "The image could not be applied right now. Please try again.");
    emitVisualEvent("visual_generation_accepted", {
      entity_type: v.entity_type,
      entity_id:   v.entity_id,
      purpose:     v.purpose,
      style:       v.style,
      status:      "ready",
      visual_id:   req.params.id, applied: placed === "placed",
    });
    return res.json({ ok: true });
  }),
);

// ── DELETE /api/visuals/:id ───────────────────────────────────────────────────
router.delete(
  "/visuals/:id",
  asyncHandler(async (req, res) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const sc = getServiceClient();
    if (!sc) return sendError(res, "server_not_configured");
    const { data: v, error: readErr } = await sc
      .from("generated_visuals")
      .select("id, entity_type, entity_id, purpose, style, source_image_url")
      .eq("id", req.params.id)
      .maybeSingle();
    if (readErr && readErr.code !== "22P02") return sendError(res, "db_error", readErr.message); if (!v) return sendError(res, "not_found"); // 22P02: the id is not a uuid, so it names nothing
    if (!(await canEditEntity(sc, v.entity_type, v.entity_id, auth.user.id))) {
      return sendError(res, "forbidden");
    }
    // Soft-remove: mark replaced rather than hard delete, preserving audit history.
    const { data: removed, error: writeErr } = await sc
      .from("generated_visuals")
      .update({ status: "replaced", replaced_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", req.params.id).select("id").maybeSingle(); if (writeErr) return sendError(res, "db_error", writeErr.message); if (!removed) return sendError(res, "not_found");
    // Withdrawn first, so that nothing can put it back; removing it again is safe.
    if (!(await takeOffVisual(sc, v))) return sendError(res, "degraded_unavailable", "The image could not be removed right now. Please try again.");
    emitVisualEvent("visual_generation_removed", {
      entity_type: v.entity_type,
      entity_id:   v.entity_id,
      purpose:     v.purpose,
      style:       v.style,
      status:      "replaced",
      visual_id:   req.params.id,
    });
    return res.json({ ok: true });
  }),
);

export default router;

/** An item that could not be read says nothing about who may edit it: 503, retryable (lib/errorEnvelope.ts). 22P02: the id is not a uuid, so it names nothing. */
function refuseUnread(error: { code?: string } | null): void {
  if (error && error.code !== "22P02") throw Object.assign(new Error("Could not check who may edit this item. Please try again."), { status: 503, code: "degraded_unavailable" });
}