/**
 * Stamp Admire — Stamp Wave 2 (spec Part 13).
 *
 *   POST   /api/stamps/:userStampId/admire     — admire a visible stamp
 *   DELETE /api/stamps/:userStampId/admire     — remove own admire
 *   GET    /api/stamps/:userStampId/admirers   — admirer list + count + admiredByMe
 *
 * Rules:
 *   - Flag-gated by stamp_admire_enabled.
 *   - You cannot admire your own stamp.
 *   - The stamp must be admirable by the caller: not revoked AND
 *     (visibility='public' OR caller is the owner). friends_only/private
 *     stamps are not admirable by others in this wave.
 *   - Duplicate admires collapse silently (idempotent 200).
 *   - First-time admire notifies the owner (passport.stamp_admired) —
 *     fire-and-forget, never blocks the response.
 *   - Admirer list is visible to the stamp owner and to anyone the stamp is
 *     public to.
 */

import { openShelves } from "../services/passport/passportShelves.js";
import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js"; import { nameVisibilitySet } from "../lib/publicIdentity.js";
import { isFlagEnabled } from "../lib/featureFlags.js"; import { readStampPresenceView } from "../services/passport/stampPresenceView.js";

const FLAG = "stamp_admire_enabled";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const router = Router();

interface StampRow {
  id: string;
  user_id: string;
  visibility: string;
  is_revoked: boolean;
  city: string | null;
  country: string | null;
  title_override: string | null;
}

async function loadStamp(sc: any, id: string): Promise<StampRow | null> {
  const { data, error } = await sc
    .from("user_stamps")
    .select("id, user_id, visibility, is_revoked, city, country, title_override, source_type, source_id, stamp_definitions(slug, name)")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  return data as StampRow;
}

function canSee(stamp: StampRow, viewerId: string): boolean {
  if (stamp.is_revoked) return false;
  if (stamp.user_id === viewerId) return true;
  return stamp.visibility === "public";
}

// ── POST /api/stamps/:userStampId/admire ─────────────────────────────────────

router.post("/stamps/:userStampId/admire", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!(await isFlagEnabled(sc, FLAG))) {
    sendError(res, "feature_disabled", "Stamp admire is not enabled");
    return;
  }

  const id = String(req.params.userStampId ?? "");
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid stamp id"); return; }

  const stamp = await loadStamp(sc, id);
  if (!stamp || !canSee(stamp, user.id) || (stamp.user_id !== user.id && !(await openShelves(sc, stamp.user_id, user.id)).stamps)) {
    sendError(res, "not_found", "Stamp not found");
    return;
  }
  if (stamp.user_id === user.id) {
    sendError(res, "invalid_payload", "You cannot admire your own stamp");
    return;
  }

  // Idempotent: duplicate admires are a silent 200.
  // supabase-js RESOLVES on a DB error, so an unbound `error` read an
  // unreadable stamp_admires as "not admired yet" and fell through to the
  // INSERT — re-firing the passport.stamp_admired push at the stamp owner for
  // an admire they were already told about, once per tap, on top of turning the
  // intended silent 200 into a unique-violation db_error.
  const { data: existing, error: existingErr } = await sc
    .from("stamp_admires")
    .select("id")
    .eq("user_stamp_id", id)
    .eq("admirer_id", user.id)
    .maybeSingle();
  if (existingErr) {
    req.log?.error({ err: existingErr, stampId: id }, "stamp_admires duplicate check failed — refusing to re-admire");
    sendError(res, "db_error", existingErr.message);
    return;
  }
  if (existing) {
    res.json({ admired: true, duplicate: true });
    return;
  }

  const { error: insErr } = await sc
    .from("stamp_admires")
    .insert({ user_stamp_id: id, admirer_id: user.id });
  if (insErr?.code === "23505") { res.json({ admired: true, duplicate: true }); return; } // the same tap was faster, and it told the owner
  if (insErr) { sendError(res, "db_error", insErr.message); return; }

  // Notify the owner — fire-and-forget.
  void (async () => {
    try {
      const { NotificationService } = await import("../services/notifications/NotificationService.js");
      const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
      const place = (await readStampPresenceView(sc, [stamp as any])).place(stamp as any); const label = stamp.title_override ?? place.city ?? place.country ?? (((stamp as any).stamp_definitions?.name as string | undefined) || "travel"); // H4: "admired your <city> stamp" only for an evidenced presence stamp
      const notifSvc = new NotificationService(sc);
      const notifRouter = new NotificationRouter(sc);
      const row = await notifSvc.create({
        userId: stamp.user_id,
        eventType: "passport.stamp_admired",
        actorId: user.id,
        sourceType: "stamp_admire",
        sourceId: id,
        params: { stamp: String(label), stampId: id },
      });
      if (row) await notifRouter.route(row);
    } catch {}
  })();

  res.status(201).json({ admired: true });
}));

// ── DELETE /api/stamps/:userStampId/admire ───────────────────────────────────

router.delete("/stamps/:userStampId/admire", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!(await isFlagEnabled(sc, FLAG))) {
    sendError(res, "feature_disabled", "Stamp admire is not enabled");
    return;
  }

  const id = String(req.params.userStampId ?? "");
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid stamp id"); return; }

  const { error } = await sc
    .from("stamp_admires")
    .delete()
    .eq("user_stamp_id", id)
    .eq("admirer_id", user.id);
  if (error) { sendError(res, "db_error", error.message); return; }

  res.json({ admired: false });
}));

// ── GET /api/stamps/:userStampId/admirers ────────────────────────────────────

router.get("/stamps/:userStampId/admirers", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!(await isFlagEnabled(sc, FLAG))) {
    res.json({ count: 0, admiredByMe: false, admirers: [], enabled: false });
    return;
  }

  const id = String(req.params.userStampId ?? "");
  if (!UUID_RE.test(id)) { sendError(res, "invalid_payload", "Invalid stamp id"); return; }

  const stamp = await loadStamp(sc, id);
  if (!stamp || !canSee(stamp, user.id) || (stamp.user_id !== user.id && !(await openShelves(sc, stamp.user_id, user.id)).stamps)) {
    sendError(res, "not_found", "Stamp not found");
    return;
  }

  const { data, error } = await sc
    .from("stamp_admires")
    .select("admirer_id, created_at, profiles:admirer_id ( id, username, display_name, avatar_url, verified )")
    .eq("user_stamp_id", id)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) { sendError(res, "db_error", error.message); return; }

  const rows = (data ?? []) as any[]; const named = await nameVisibilitySet(sc, rows.map((r) => r.admirer_id));
  res.json({
    count: rows.length,
    admiredByMe: rows.some((r) => r.admirer_id === user.id),
    admirers: rows.map((r) => ({
      userId: r.admirer_id,
      admiredAt: r.created_at,
      username: r.profiles?.username ?? null,
      displayName: r.admirer_id === user.id || named.has(r.admirer_id) ? r.profiles?.display_name ?? null : null,
      avatarUrl: r.profiles?.avatar_url ?? null,
      verified: (r.profiles?.verified as boolean) ?? false,
    })),
    enabled: true,
  });
}));

export default router;
