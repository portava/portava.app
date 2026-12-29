import { Router, type Request, type Response } from "express"; import type { SupabaseClient } from "@supabase/supabase-js";
import { requireUser, sendError } from "../lib/http";
import { publishToUsers, terminateUserConnections } from "../lib/telegraphEvents";
import { getServiceClient } from "../lib/supabase.js";
import { invalidateCompassProfile } from "../compass/CompassProfileService.js";
import { invalidate as invalidateCompassCache } from "../compass/CompassCacheEngine.js";
import { invalidateCompassHomeCache } from "./compassHome.js";
import { resolveInteractionPermissions } from "../services/interactionPermissions.js";
import { nameVisibilitySet, presentedName } from "../lib/publicIdentity.js";
import { _clearMediaAccessCache } from "../lib/mediaAccess.js"; import { endCircleStanding, endCircleStandingSoon } from "../lib/circleStanding.js"; import { readPairDirections } from "../lib/exclusionSet.js"; import { readAllByIdKeyset } from "../lib/keysetRead.js"; // census-media §57: on this line, so no cited line moves

const router = Router(); router.param("userId", inLowerCase);

const UUID = /^[0-9a-f-]{36}$/i; const BLOCKER_IDS_CEILING = 10_000; // GET /me/blocker-ids reads at most this many rows, then refuses — never a prefix (lib/exclusionSet BLOCK_LIST_CEILING's value on PR #754; owner question Q-BLOCKS2-1)

/* ===========================================================================
 * POST /users/:userId/block  — block a user
 * ===========================================================================
 * Inserts a block row, then removes all follow edges between the two users.
 * Idempotent: blocking someone already blocked returns 200.
 */
router.post("/users/:userId/block", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const target = req.params.userId;
  if (!UUID.test(target)) { sendError(res, "invalid_payload", "Invalid user id"); return; }
  if (target === user.id) { sendError(res, "invalid_payload", "You cannot block yourself"); return; }

  // Permission engine — enforces suspension gate (suspended users cannot block)
  let again = false; // the block is there already (a second tap, a lost reply): the same answer, and what the first one left is finished
  try {
    const perms = await resolveInteractionPermissions(client, user.id, target, { protective: true }); // a block must work when the restriction state cannot be read
    again = !perms.canBlock && perms.canUnblock;
    if (!perms.canBlock && !again) {
      sendError(res, "forbidden", "Cannot block this user");
      return;
    }
  } catch (err) {
    req.log.error({ err }, "permission engine failed for block");
    sendError(res, "db_error", "Permission check failed", { exposeDetail: true });
    return;
  }

  // Idempotent: upsert the block row
  const { error: blockErr } = await client
    .from("blocks")
    .upsert({ blocker_id: user.id, blocked_id: target }, { onConflict: "blocker_id,blocked_id", ignoreDuplicates: true });

  if (blockErr) {
    req.log.error({ err: blockErr }, "Failed to insert block");
    sendError(res, "db_error", blockErr.message);
    return;
  }

  // ── Residual-edge cleanup ──────────────────────────────────────────────────
  //
  // THE `.catch()` BELOW COULD NEVER FIRE. Every entry in that array is a
  // PostgrestBuilder; awaiting one RESOLVES with `{ error }` on failure rather
  // than rejecting, so `Promise.all([...]).catch(...)` caught nothing and every
  // failure was dropped in silence. What those statements remove is the
  // blocked person's remaining reach: their follow edge onto the blocker's posts,
  // an open friend request, a pending message request, the trusted circle. A failure there
  // leaves that reach INTACT while the response says `{ blocked: true }`.
  //
  // The block row itself is written first and separately, and it is what
  // `blockGuard` and every read path consult, so the primary protection holds
  // regardless. That is why this is reported rather than made fatal — refusing
  // the whole block because one follow-edge delete failed would undo the one
  // part that worked. But it is REPORTED: an operator-visible error naming the
  // exact statements that did not run, and a truthful `cleanup` object on the
  // response instead of a bare `blocked: true`.
  //
  // Zero rows here is ZERO_OK and deliberately not treated as a failure: there
  // is usually no follow edge, no pending request and no friendship to remove,
  // and "delete what is there" is satisfied by there being nothing there.
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const cleanupSteps: Array<[string, PromiseLike<{ error: unknown }>]> = [
    ["circle_own",     endCircleStanding(client, user.id, target)], // CB111: invitation, membership and open chat row, in each other's trusted circle
    ["follow_out", client.from("user_follows").delete().eq("follower_id", user.id).eq("following_id", target)],
    ["follow_in",  client.from("user_follows").delete().eq("follower_id", target).eq("following_id", user.id)],
    // Pending friend requests (both directions) — uses correct column names
    ["friend_requests", client.from("friend_requests").delete()
      .or(`and(requester_id.eq.${user.id},recipient_id.eq.${target}),and(requester_id.eq.${target},recipient_id.eq.${user.id})`)],
    ["circle_theirs",  endCircleStanding(client, target, user.id)],
    ["friendship", client.from("user_friendships").delete()
      .or(`and(user_a.eq.${user.id},user_b.eq.${target}),and(user_a.eq.${target},user_b.eq.${user.id})`)],
    // Cancel pending message requests (both directions) — prevents post-block inbox spam
    ["message_requests_in", client.from("message_requests").update({ status: "cancelled", updated_at: now })
      .eq("sender_id", target).eq("recipient_id", user.id).eq("status", "pending")],
    ["message_requests_out", client.from("message_requests").update({ status: "cancelled", updated_at: now })
      .eq("sender_id", user.id).eq("recipient_id", target).eq("status", "pending")],
  ] as any;

  const residual: string[] = [];
  const settled = await Promise.allSettled(cleanupSteps.map(([, q]) => q));
  settled.forEach((r, i) => {
    const name = cleanupSteps[i]![0];
    if (r.status === "rejected") { residual.push(name); return; }
    if ((r.value as any)?.error) residual.push(name);
  });
  if (residual.length > 0) {
    req.log.error(
      { blockerId: user.id, blockedId: target, residual },
      "block recorded, but social-edge cleanup FAILED — the blocked user may retain follow/request edges",
    );
  }

  // Anti-retaliation cooldowns: prevent blocked user from re-requesting for 90 days
  // (uses client which is already the service-role client, available before sc is declared below)
  //
  // `.then(undefined, () => {})` swallowed the rejection AND ignored the
  // resolved `{ error }` entirely, so a failure to write the cooldown — the row
  // that stops the blocked person from immediately re-requesting — left no
  // trace at all.
  const expiresAt = new Date(nowMs + 90 * 24 * 60 * 60 * 1000).toISOString();
  let cooldownsSet = true;
  try {
    const { error: cooldownErr } = await client.from("user_interaction_cooldowns").upsert([
      { user_id: target, target_user_id: user.id, cooldown_type: "message_request", expires_at: expiresAt },
      { user_id: target, target_user_id: user.id, cooldown_type: "friend_request",  expires_at: expiresAt },
      { user_id: target, target_user_id: user.id, cooldown_type: "follow",          expires_at: expiresAt },
    ], { onConflict: "user_id,target_user_id,cooldown_type", ignoreDuplicates: again }); // a second tap adds a pause that is missing, and does not make one longer
    if (cooldownErr) {
      cooldownsSet = false;
      req.log.error({ err: cooldownErr, blockerId: user.id, blockedId: target }, "anti-retaliation cooldowns NOT set after block");
    }
  } catch (err) {
    cooldownsSet = false;
    req.log.error({ err, blockerId: user.id, blockedId: target }, "anti-retaliation cooldown upsert threw");
  }
  if (!cooldownsSet) residual.push("cooldowns");

  // Evict Compass profile + feed cache for both parties — must complete before response
  // so clients immediately see consistent state on next request.
  invalidateCompassProfile(user.id);
  invalidateCompassProfile(target);
  invalidateCompassHomeCache(user.id);
  invalidateCompassHomeCache(target);
  const sc = getServiceClient ? getServiceClient() : null;
  await Promise.allSettled([
    invalidateCompassCache(sc, user.id, "block"),
    invalidateCompassCache(sc, target, "blocked_by"),
  ]);

  // Evict the per-(viewer,object) media-access allow-cache for both parties so
  // neither side retains a stale "allowed" entry for the other's media.
  _clearMediaAccessCache();

  // `blocked: true` is TRUE and load-bearing — the block row is written and
  // every guard reads it. `cleanup` is the part that used to be assumed.
  res.status(200).json({
    blocked: true,
    userId: target,
    cleanup: residual.length === 0 ? { complete: true } : { complete: false, residual },
  });

  if (residual.includes("circle_own")) void endCircleStandingSoon(client, user.id, target, req.log); if (residual.includes("circle_theirs")) void endCircleStandingSoon(client, target, user.id, req.log); // Realtime: let the blocker's other sessions refresh (threads/follow state
  // may have changed). Not sent to the blocked user.
  void publishToUsers([user.id], {
    type: "user.blocked",
    payload: { blockedId: target },
  });

  // Force-close any live SSE connections for the blocked user so they cannot
  // continue to receive events from the blocker's session.  Runs after the
  // response is sent — best-effort, non-blocking.
  terminateUserConnections(target);

  // Blocking mid-call force-ends any open direct call between the two users
  // (server-side room termination + call.ended to both). Fire-and-forget.
  if (sc) {
    void (async () => {
      try {
        const { livekitEnvStatus, makeRoomAdmin, readLivekitEnv } = await import("../lib/calls/livekitService.js");
        if (!livekitEnvStatus().ok) return;
        const { forceEndDirectCallsBetween } = await import("../lib/calls/callSignaling.js");
        await forceEndDirectCallsBetween(sc, makeRoomAdmin(readLivekitEnv()), user.id, target);
      } catch (err) {
        req.log.warn({ err }, "force-end calls after block failed (non-critical)");
      }
    })();
  }
});

/* ===========================================================================
 * DELETE /users/:userId/block  — unblock a user
 * ===========================================================================
 */
router.delete("/users/:userId/block", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const target = req.params.userId;
  if (!UUID.test(target)) { sendError(res, "invalid_payload", "Invalid user id"); return; }
  if (target === user.id) { sendError(res, "invalid_payload", "Invalid request"); return; }

  // Permission engine — canUnblock is true when viewer is the blocker (iBlocked=true);
  // false when viewer never blocked (no-op anyway) or when viewer account is in a terminal state.
  // Uses client (JWT) client since blocks table RLS is viewer-scoped.
  try {
    const perms = await resolveInteractionPermissions(client, user.id, target);
    if (!perms.canUnblock) {
      sendError(res, "forbidden", "Cannot remove this block");
      return;
    }
  } catch (err) {
    req.log.error({ err }, "permission engine failed for block delete");
    sendError(res, "db_error", "Permission check failed", { exposeDetail: true });
    return;
  }
  const block = await blockToRemove(req, res, client, user.id, target); if (block === "refused") return; // clears the circles before the block goes, not after it
  const { error } = block === "none" ? { error: null } : await client // a block that is placed after that look stays
    .from("blocks")
    .delete()
    .eq("blocker_id", user.id)
    .eq("blocked_id", target);

  if (error) {
    req.log.error({ err: error }, "Failed to delete block");
    sendError(res, "db_error", error.message);
    return;
  }

  res.status(200).json({ blocked: false, userId: target });

  // Evict Compass profile cache for both parties — unblock changes block signals immediately.
  invalidateCompassProfile(user.id);
  invalidateCompassProfile(target);
  invalidateCompassHomeCache(user.id);
  invalidateCompassHomeCache(target);
});

/* ===========================================================================
 * GET /me/blocks  — list users I have blocked
 * ===========================================================================
 * Returns id, handle, name, avatarUrl for each blocked user.
 */
router.get("/me/blocks", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { data: rows, error } = await client
    .from("blocks")
    .select("blocked_id, created_at")
    .eq("blocker_id", user.id)
    .order("created_at", { ascending: false })
    .limit(500);

  if (error) {
    req.log.error({ err: error }, "Failed to fetch block list");
    sendError(res, "db_error", error.message);
    return;
  }

  const ids = (rows ?? []).map((r: any) => r.blocked_id as string);
  if (ids.length === 0) { res.status(200).json({ blocked: [] }); return; }

  const { data: profiles, error: profErr } = await readByIds(ids, (part) => client
    .from("profiles")
    .select("id, handle, name, avatar_url")
    .in("id", part));

  if (profErr) {
    req.log.error({ err: profErr }, "Failed to fetch blocked profiles");
    sendError(res, "db_error", profErr.message);
    return;
  }

  const profileMap: Record<string, any> = {};
  for (const p of profiles ?? []) profileMap[(p as any).id] = p;

  const allowedNames = await nameVisibilitySet(client, ids);

  res.status(200).json({
    blocked: (rows ?? []).map((r: any) => {
      const p = profileMap[r.blocked_id] ?? {};
      return {
        id: r.blocked_id as string,
        handle: (p.handle as string) ?? null,
        name: presentedName(p, r.blocked_id === user.id || allowedNames.has(r.blocked_id as string)),
        avatarUrl: (p.avatar_url as string | null) ?? null,
        blockedAt: r.created_at as string,
      };
    }),
  });
});

/* ===========================================================================
 * GET /me/blocker-ids  — IDs of users who have blocked me (privacy-safe, IDs only)
 * ===========================================================================
 * Used by the client BlockedIdsContext to suppress navigation to profiles that
 * have blocked the viewer — guards the "they blocked me" direction in addition
 * to the "I blocked them" direction already tracked by /me/blocks.
 */
router.get("/me/blocker-ids", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  // census-media §57 (B58 lane POSTS-LIKERS; BLOCKS-2's "not fixed" item 2). The WHOLE list, or a refusal. This read
  // was `.limit(500)` and answered the first 500 ids as all of them, and PostgREST cuts any read at db-max-rows with
  // no error. lib/keysetRead walks by `id` until an EMPTY page; a page that fails fails the whole read (no prefix).
  const read = await readAllByIdKeyset(() => client.from("blocks").select("id, blocker_id").eq("blocked_id", user.id), BLOCKER_IDS_CEILING);
  if (!read.ok) {
    req.log.error({ err: read.error }, "Failed to fetch blocker-ids");
    sendError(res, "db_error", (read.error as { message?: string } | null)?.message ?? "Failed to fetch blocker-ids");
    return;
  }
  // Past the ceiling the list is not served at all: a 200 is always the complete set, and the client's !ok path
  // (BlockedIdsContext) already marks the list "not known" rather than "nobody blocked you".
  if (read.truncated) { req.log.error({ ceiling: BLOCKER_IDS_CEILING }, "blocker-ids: more rows than the ceiling — refusing rather than serving a prefix"); sendError(res, "degraded_unavailable", "The list of accounts that blocked you could not be read completely"); return; }

  res.status(200).json({ ids: read.rows.map((r: any) => r.blocker_id as string) });
});

/* ===========================================================================
 * GET /users/:userId/block-status  — am I blocking or blocked by this user?
 * ===========================================================================
 */
router.get("/users/:userId/block-status", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const target = req.params.userId;
  if (!UUID.test(target)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  // census-telegraph T220c: EXISTENCE reads — `.limit(1)` and "is there a row", never `.maybeSingle()`.
  // maybeSingle RAISES on a second row, so this answer leaned on UNIQUE(blocker_id, blocked_id)
  // (blocks_pair_unique) holding one row per direction: a duplicate made a REAL block read as
  // "temporarily unavailable". And a row list is the only answer: a thrown read used to escape as
  // a bare 500, and a non-null `data` that was not a row (a string) read as `true`.
  let iBlockedThem: boolean; let theyBlockedMe: boolean;
  try {
    const [iBlocked, theyBlocked] = await Promise.all([
      client.from("blocks").select("blocked_id").eq("blocker_id", user.id).eq("blocked_id", target).limit(1),
      client.from("blocks").select("blocked_id").eq("blocker_id", target).eq("blocked_id", user.id).limit(1),
    ]);
    // FAIL CLOSED. supabase-js RESOLVES on a database error rather than throwing, so a failed
    // read used to look like "no block row" -- and on this endpoint `false` means "you are not
    // blocked", the permissive answer. There is no honest way to answer from a failed read: "not
    // blocked" may be untrue and leaks contact, and "blocked" would be a fabrication. So every
    // failure -- a returned error, a thrown read, an answer that is not a row list -- reports
    // that the endpoint does not know.
    if (iBlocked.error || theyBlocked.error || !Array.isArray(iBlocked.data) || !Array.isArray(theyBlocked.data)) throw new Error("blocks unreadable");
    iBlockedThem = iBlocked.data.length > 0;
    theyBlockedMe = theyBlocked.data.length > 0;
  } catch {
    sendError(res, "db_error", "Block status is temporarily unavailable");
    return;
  }

  res.status(200).json({
    userId: target, iBlocked: iBlockedThem, theyBlockedMe,
  });
});

export default router;

/**
 * Before a block is removed: a circle membership that was left when it began would put the two back into each other's
 * circle, and an accept that never led to a conversation would be offered again. If these cannot be cleared the answer is
 * "try again" and the block stays; every write may be repeated.
 * Without a block of this person there is nothing to remove, and a membership of the two is a rightful one: "none".
 */
async function blockToRemove(req: Request, res: Response, client: SupabaseClient, userId: string, otherId: string): Promise<"ready" | "none" | "refused"> {
  const pair = await readPairDirections(client, userId, otherId);
  if (pair.ok && !pair.aBlockedB) return "none";
  const cleared = !pair.ok ? [{ error: pair.reason }] : [await endCircleStanding(client, userId, otherId), await endCircleStanding(client, otherId, userId), await endUnfinishedAccepts(client, req.log, userId, otherId), await endFollows(client, userId, otherId)];
  const left = cleared.find((c) => c.error);
  if (!left) return "ready";
  req.log.error({ err: left.error, blockerId: userId, blockedId: otherId }, "unblock refused: the block could not be read, or a circle membership, a follow or an unfinished accept of the two not ended");
  sendError(res, "degraded_unavailable", "We could not unblock this person right now. Please try again shortly.");
  return "refused";
}

import { readByIds } from "../lib/idParts.js"; import { inLowerCase } from "../lib/friendDecisions.js"; import { endUnfinishedAccepts } from "./messaging.js";

/** A follow across the block, stored while the block was placed or left by a cleanup that failed, does not come back with it. */
async function endFollows(client: SupabaseClient, a: string, b: string): Promise<{ error?: unknown }> {
  for (const [from, to] of [[a, b], [b, a]] as const) {
    const { error } = await client.from("user_follows").delete().eq("follower_id", from).eq("following_id", to);
    if (error) return { error };
  }
  return {};
}
