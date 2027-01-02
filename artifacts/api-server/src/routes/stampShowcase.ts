/**
 * Stamp Showcase — Stamp Wave 2 (spec Part 11).
 *
 * A user curates up to MAX_SHOWCASE stamps, explicitly ordered, featured on
 * their passport and on their PUBLIC passport page.
 *
 *   GET /api/stamps/showcase                    — own showcase (ordered)
 *   PUT /api/stamps/showcase                    — replace set: { userStampIds: [...] } (order = rank)
 *   GET /api/users/:username/stamp-showcase     — public view (visibility-filtered)
 *
 * Rules:
 *   - Flag-gated by stamp_showcase_enabled (404 feature_not_found style 503 when off).
 *   - PUT validates every stamp is caller-owned and not revoked; cap 8; replaces atomically.
 *   - Public view only ever exposes visibility='public', non-revoked stamps —
 *     a stale showcase row pointing at a stamp made private later is silently
 *     hidden, never leaked. lat/lng are never selected.
 */

import { shareableShowcase } from "../services/passport/publicPrints.js";
import { Router } from "express";
import { readableFronts, visibleFront } from "../services/passport/stampStyles.js";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js"; import { openShelves } from "../services/passport/passportShelves.js";
import { isFlagEnabled } from "../lib/featureFlags.js"; import { readStampPresenceView, withPresencePlaces } from "../services/passport/stampPresenceView.js";

export const MAX_SHOWCASE = 8;
const FLAG = "stamp_showcase_enabled";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const router = Router();

const STAMP_FIELDS =
  "id, user_id, stamp_definition_id, source_type, source_id, earned_at, city, country, title_override, visibility, display_on_passport, is_revoked, " +
  "stamp_definitions ( slug, name, rarity, stamp_type, category, universal_artwork_url )";

function formatShowcaseStamp(row: any, rank: number) {
  return {
    userStampId: row.id,
    ...row.front,
    rank,
    earnedAt: row.earned_at,
    city: row.city,
    country: row.country,
    titleOverride: row.title_override,
    definition: row.stamp_definitions
      ? {
          slug: row.stamp_definitions.slug,
          name: row.stamp_definitions.name,
          rarity: row.stamp_definitions.rarity,
          stampType: row.stamp_definitions.stamp_type,
          category: row.stamp_definitions.category,
          artworkUrl: row.stamp_definitions.universal_artwork_url ?? null,
        }
      : null,
  };
}

async function loadShowcaseRows(sc: any, userId: string): Promise<any[]> {
  const { data, error } = await sc
    .from("user_stamp_showcase")
    .select("user_stamp_id, rank")
    .eq("user_id", userId)
    .order("rank", { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function loadStamps(sc: any, ownerId: string, ids: string[], publicOnly = false, shownTo: string | null = publicOnly ? null : ownerId): Promise<Map<string, any>> { // only the owner's own: a showcase row written before migration 4399 can name anybody's stamp
  if (ids.length === 0) return new Map();
  const { data, error } = await sc
    .from("user_stamps")
    .select(STAMP_FIELDS).eq("user_id", ownerId)
    .in("id", ids);
  if (error) throw new Error(error.message);
  const view = await readStampPresenceView(sc, (data ?? []) as any[], undefined, { shownTo });
  const placed = withPresencePlaces(view, (data ?? []) as any[], ["city", "country"]);
  const styles = await readableFronts(sc, placed.filter(row => !publicOnly || row.visibility === "public"), shownTo);
  return new Map(placed.map(r => [r.id, {
    ...r, presenceClaimHolds: view.presenceClaimHolds(r), front: visibleFront(styles.get(r.id), !publicOnly),
  }]));
}

// ── GET /api/stamps/showcase ─────────────────────────────────────────────────

router.get("/stamps/showcase", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!(await isFlagEnabled(sc, FLAG))) {
    sendError(res, "feature_disabled", "Stamp showcase is not enabled");
    return;
  }

  const rows = await loadShowcaseRows(sc, user.id);
  if (typeof req.query.forShare === "string") {
    res.set("Cache-Control", "private, no-store");
    const publicStamps = await loadStamps(sc, user.id, rows.map(r => r.user_stamp_id), true);
    const prints = await shareableShowcase(sc, user.id, req.query.forShare, rows, publicStamps);
    res.json({ prints });
    return;
  }
  const stamps = await loadStamps(sc, user.id, rows.map((r) => r.user_stamp_id));
  const items = rows
    .map((r, i) => {
      const s = stamps.get(r.user_stamp_id);
      return s && !s.is_revoked ? formatShowcaseStamp(s, i) : null;
    })
    .filter(Boolean);

  res.json({ items, max: MAX_SHOWCASE });
}));

// ── PUT /api/stamps/showcase ─────────────────────────────────────────────────

const PutSchema = z.object({
  userStampIds: z.array(z.string().regex(UUID_RE, "invalid user stamp id")).max(MAX_SHOWCASE),
});

router.put("/stamps/showcase", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!(await isFlagEnabled(sc, FLAG))) {
    sendError(res, "feature_disabled", "Stamp showcase is not enabled");
    return;
  }

  const parsed = PutSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const ids = parsed.data.userStampIds, askedAt = new Date().toISOString(), seen = await newestSave(sc, user.id);
  if (new Set(ids).size !== ids.length) {
    sendError(res, "invalid_payload", "Duplicate stamps in showcase");
    return;
  }

  // Ownership + revocation validation — every stamp must be the caller's.
  if (ids.length > 0) {
    const { data, error } = await sc
      .from("user_stamps")
      .select("id, user_id, is_revoked")
      .in("id", ids);
    if (error) { sendError(res, "db_error", error.message); return; }
    const byId = new Map(((data ?? []) as any[]).map((r) => [r.id, r]));
    for (const id of ids) {
      const row = byId.get(id);
      if (!row || row.user_id !== user.id) {
        sendError(res, "invalid_payload", "Showcase can only contain your own stamps");
        return;
      }
      if (row.is_revoked) {
        sendError(res, "invalid_payload", "Revoked stamps cannot be showcased");
        return;
      }
    }
  }

  // The set is replaced as a whole in one step of the database (4484).
  if (seen === undefined) { sendError(res, "db_error", "Your showcase could not be read. Nothing was changed."); return; } const held = await callDecision(sc, "replace_stamp_showcase", { p_user_id: user.id, p_stamp_ids: ids, p_asked_at: askedAt, p_seen: seen });
  if (held) { answerSaved(res, held, ids.length); return; }
  // Without that step: wipe then insert.
  const { error: delErr } = await sc
    .from("user_stamp_showcase")
    .delete()
    .eq("user_id", user.id);
  if (delErr) { sendError(res, "db_error", delErr.message); return; }

  if (ids.length > 0) {
    const { error: insErr } = await sc.from("user_stamp_showcase").insert(
      ids.map((userStampId, rank) => ({ user_id: user.id, user_stamp_id: userStampId, rank })),
    );
    // The same save at the same moment was faster: what counts is what is stored.
    if (insErr?.code === "23505") { answerSaved(res, await whatIsStored(sc, user.id, ids), ids.length); return; }
    if (insErr) { sendError(res, "db_error", insErr.message); return; }
  }

  res.json({ saved: true, count: ids.length, max: MAX_SHOWCASE });
}));

// ── GET /api/users/:username/stamp-showcase ──────────────────────────────────
// Public, but still authenticated (consistent with other profile surfaces).

router.get("/users/:username/stamp-showcase", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client unavailable"); return; }
  if (!(await isFlagEnabled(sc, FLAG))) {
    res.json({ items: [], enabled: false });
    return;
  }

  const username = String(req.params.username ?? "").trim();
  if (!username) { sendError(res, "invalid_payload", "Username required"); return; }

  const { data: profile, error: pErr } = await sc
    .from("profiles")
    .select("id, username")
    .eq("username", username)
    .maybeSingle();
  if (pErr) { sendError(res, "db_error", pErr.message); return; }
  if (!profile) { sendError(res, "not_found", "User not found"); return; }

  const rows = (await openShelves(sc, (profile as any).id, auth.user.id)).stamps ? await loadShowcaseRows(sc, (profile as any).id) : []; // where the passport is closed, so is its showcase
  const stamps = await loadStamps(sc, (profile as any).id, rows.map((r) => r.user_stamp_id), true, auth.user.id);

  // Public filter: visibility must be public AND not revoked. Order preserved.
  const items = rows
    .map((r) => stamps.get(r.user_stamp_id))
    .filter((s): s is any => Boolean(s) && s.display_on_passport !== false && s.visibility === "public" && !s.is_revoked && s.presenceClaimHolds !== false) // H4: an unevidenced presence claim is not shown to someone else
    .map((s, i) => formatShowcaseStamp(s, i));

  res.json({ items, enabled: true });
}));

// Anonymous web cards use the same reduced projection as the mobile export.
export async function publicPassportSheet(sc: any, ownerId: string, username: string) {
  try {
    if (!(await isFlagEnabled(sc, FLAG))) return [];
    const rows = await loadShowcaseRows(sc, ownerId);
    if (!rows.length) return [];
    const stamps = await loadStamps(sc, ownerId, rows.map(r => r.user_stamp_id), true);
    return await shareableShowcase(sc, ownerId, username, rows, stamps);
  } catch { return []; }
}

export default router;

/** When the showcase was saved last; null when it is empty, undefined when that cannot be read. */
async function newestSave(sc: any, userId: string): Promise<string | null | undefined> {
  const { data, error } = await sc.from("user_stamp_showcase").select("created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return error ? undefined : data?.created_at ?? null;
}
/** "saved" when exactly this selection is stored, in this order; "changed" when another one is. */
async function whatIsStored(sc: any, userId: string, ids: string[]): Promise<{ data: "saved" | "changed" | null; error: any }> {
  const { data, error } = await sc.from("user_stamp_showcase").select("user_stamp_id, rank").eq("user_id", userId).order("rank");
  if (error) return { data: null, error };
  return { data: data.length === ids.length && data.every((row: any, i: number) => row.user_stamp_id === ids[i]) ? "saved" : "changed", error: null };
}
function answerSaved(res: any, held: { data: any; error: any }, count: number): void {
  if (held.error) sendError(res, "db_error", held.error.message);
  else if (held.data === "saved") res.json({ saved: true, count, max: MAX_SHOWCASE });
  else if (held.data === "not_yours") sendError(res, "invalid_payload", "Showcase can only contain your own stamps");
  else if (held.data === "revoked") sendError(res, "invalid_payload", "Revoked stamps cannot be showcased");
  else sendError(res, "conflict", "Your showcase was changed on another device. Open it again to see what is there now.");
}
import { callDecision } from "../lib/decisionFunction.js";
