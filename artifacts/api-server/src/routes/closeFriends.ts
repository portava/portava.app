/**
 * Close Friends / Trusted Crew routes
 *
 * GET    /users/me/close-friends          — list my close friends (private)
 * POST   /users/me/close-friends          — add a user to my close friends list
 * DELETE /users/me/close-friends/:userId  — remove a user from my close friends list
 *
 * The close friends list is PRIVATE — other users cannot read it.
 * No indicator is shown to the people on the list.
 */

import { Router } from "express";
import { z } from "zod";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { nameVisibilitySet, presentedName } from "../lib/publicIdentity.js";
import { asyncHandler } from "../lib/asyncHandler.js";

const router = Router();
const UUID_RE = /^[0-9a-f-]{36}$/i;
function isUuid(s: string) { return UUID_RE.test(s); }

// ── GET /users/me/close-friends ───────────────────────────────────────────────

router.get("/users/me/close-friends", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: rows, error } = await client
    .from("close_friends")
    .select("friend_user_id, created_at")
    .eq("owner_id", user.id)
    .order("created_at", { ascending: false });

  if (error) {
    req.log.error({ err: error }, "Failed to load close friends");
    sendError(res, "db_error", error.message);
    return;
  }

  if (!rows || rows.length === 0) {
    res.status(200).json({ closeFriends: [] });
    return;
  }

  const friendIds = rows.map((r: any) => r.friend_user_id as string);

  const { data: profiles, error: profilesErr } = await readByIds(friendIds, (part) => sc
    .from("profiles")
    .select("id, handle, name, avatar_url")
    .in("id", part)); if (profilesErr) { req.log.error({ err: profilesErr }, "close-friends: profiles unreadable"); sendError(res, "degraded_unavailable", "Your close friends could not be loaded. Please try again."); return; }

  const namesShown = await readNameVisibilitySet(sc, friendIds), allowedNames = namesShown ?? new Set<string>(); // not known: the handles stay, and the answer says so
  const profileMap: Record<string, any> = {};
  for (const p of profiles ?? []) {
    profileMap[(p as any).id] = { id: (p as any).id, handle: (p as any).handle, name: presentedName(p as any, (p as any).id === user.id || allowedNames.has((p as any).id)), avatarUrl: (p as any).avatar_url ?? null };
  }

  const closeFriends = rows.map((r: any) => ({
    userId: r.friend_user_id,
    ...profileMap[r.friend_user_id],
    addedAt: r.created_at,
  }));

  res.status(200).json({ closeFriends, ...(namesShown ? {} : { failedSources: ["profile_privacy_settings"] }) });
}));

// ── POST /users/me/close-friends ──────────────────────────────────────────────

const addCloseFriendSchema = z.object({
  userId: z.string().uuid("userId must be a valid UUID"),
});

router.post("/users/me/close-friends", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const parsed = addCloseFriendSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const friendId = parsed.data.userId;
  if (friendId === user.id) {
    sendError(res, "invalid_payload", "You cannot add yourself to your close friends list");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // ── TWO READS THAT COULD NOT FAIL VISIBLY ─────────────────────────────────
  // Both of these bound only `data`. supabase-js RESOLVES on a database error,
  // so `data` is null when the row is absent AND when the read did not happen,
  // and each check below spent those two outcomes on the same refusal. The
  // DIRECTION was safe -- nobody is added to a Close Friends audience by a read
  // that failed -- but the STATEMENT made to the caller was false and specific:
  // "User not found" about a user who exists, and "You must follow this user"
  // to someone who already does. Close Friends is the audience for a user's
  // most restricted stories (lib/mediaAccess.ts isCloseFriend, routes/stories.ts),
  // so being told your own follow relationship does not exist is exactly the
  // kind of claim that must come from a read that answered.
  //
  // Both now refuse with the retryable 503 reserved for "the check could not be
  // performed", leaving the genuine 404 and the genuine 403 to mean what they say.
  const { data: profile, error: profileErr } = await sc
    .from("profiles")
    .select("id")
    .eq("id", friendId)
    .maybeSingle();

  if (profileErr) {
    req.log.error({ err: profileErr, friendId }, "close friends add: profile existence read failed — refusing to report 'not found'");
    sendError(res, "degraded_unavailable", "We could not verify that user right now. Please try again shortly.");
    return;
  }
  if (!profile) {
    sendError(res, "not_found", "User not found");
    return;
  }

  // Require that the caller follows the target user (or is mutually followed).
  // This prevents adding arbitrary strangers to the close friends list.
  const { data: followRow, error: followErr } = await sc
    .from("user_follows")
    .select("following_id")
    .eq("follower_id", user.id)
    .eq("following_id", friendId)
    .maybeSingle();

  if (followErr) {
    req.log.error({ err: followErr, friendId }, "close friends add: follow-edge read failed — refusing to report 'you do not follow them'");
    sendError(res, "degraded_unavailable", "We could not verify your follow relationship right now. Please try again shortly.");
    return;
  }
  if (!followRow) {
    sendError(res, "forbidden", "You must follow this user before adding them to Close Friends");
    return;
  }

  // Upsert (idempotent)
  const { error } = await client
    .from("close_friends")
    .upsert({ owner_id: user.id, friend_user_id: friendId }, { onConflict: "owner_id,friend_user_id" });

  if (error) {
    req.log.error({ err: error }, "Failed to add close friend");
    sendError(res, "db_error", error.message);
    return;
  }

  res.status(200).json({ ok: true, userId: friendId });
}));

// ── DELETE /users/me/close-friends/:userId ────────────────────────────────────

router.delete("/users/me/close-friends/:userId", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { userId: friendId } = req.params;
  if (!isUuid(friendId)) {
    sendError(res, "invalid_payload", "Invalid user id");
    return;
  }

  const { error } = await client
    .from("close_friends")
    .delete()
    .eq("owner_id", user.id)
    .eq("friend_user_id", friendId);

  if (error) {
    req.log.error({ err: error }, "Failed to remove close friend");
    sendError(res, "db_error", error.message);
    return;
  }

  res.status(204).send();
}));

export default router;

import { readByIds } from "../lib/idParts.js";
import { readNameVisibilitySet } from "../lib/publicIdentity.js";
