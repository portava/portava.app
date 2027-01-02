import { Router } from "express";
import { getServiceClient } from "../lib/supabase.js";
import { notifyFollowed, notifyFriendAccepted, notifyFriendRequested } from "../services/notifications/socialActivityNotifier.js";
import { requireUser, sendError, optionalUserFromToken, resolveAccountRestriction } from "../lib/http";
import { nameVisibilitySet, nameVisibleFor, readNameVisibilitySet } from "../lib/publicIdentity";
import { decideUnfollow, isUuid } from "../lib/followDecisions"; import { inLowerCase } from "../lib/friendDecisions";
import { decideFriendRequest, refuseUndecided } from "../lib/friendRequestAnswer.js";
import { resolveInteractionPermissions } from "../services/interactionPermissions";
import { getSeenIds, markAsSeen, clearSeen, dailySeed, seededShuffle } from "../lib/suggestionSeenCache"; import { isExcluded, readBlockExclusions, readPairDirections, readPairExclusion, sendExclusionsUnavailable } from "../lib/exclusionSet"; import { onlySuggestable } from "../lib/chosenVisibility";
import { isKillSwitchEngaged } from "../lib/featureFlags"; import { discoveryRefusal, sendDiscoveryRefusal } from "../lib/discoveryRefusal"; // census-discovery §106 (tm-people): the people search's stop refuses rather than posing as a miss
import { safeOrIlikeValue } from "../lib/postgrestFilter"; import { readWhoIsShown } from "../lib/mapTravelers"; import { ownerAvailabilityWithheld } from "../services/telegraph/availabilityInvisibility"; import { comingTripsTold } from "../domain/trips/policies/comingTripsTold"; import { retainedAccessOf } from "../lib/tripRetainedRecordGuard"; // lead ruling P-T1a

const router = Router(); router.param("userId", inLowerCase);

/* Helper: does a profile exist? (service-role read) */
async function profileExists(client: any, userId: string): Promise<boolean> {
  const { data, error } = await client.from("profiles").select("id").eq("id", userId).maybeSingle();
  if (error) return false;
  return Boolean(data);
}

/* ===========================================================================
 * POST /users/:userId/follow  — follow a user
 * ===========================================================================
 * follower is the verified user (never client-supplied). No self-follow.
 * A follow grants NOTHING sensitive — it only inserts a social edge.
 */
router.post("/users/:userId/follow", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const target = req.params.userId;

  if (!isUuid(target)) { sendError(res, "invalid_payload"); return; }
  if (target === user.id) { sendError(res, "invalid_payload", "You cannot follow yourself"); return; }

  const targetExists = await profileExists(client, target);
  if (!targetExists) { sendError(res, "not_found"); return; }

  // Permission engine — replaces direct block check; fail-closed on any safety error
  try {
    const perms = await resolveInteractionPermissions(client, user.id, target);
    const isBlocked = perms.reasonCodes.includes("blocked");

    if (isBlocked) {
      sendError(res, "forbidden");
      return;
    }

    // Private profile: convert follow → friend request (idempotent create/reactivate).
    // The follow cannot proceed (canViewProfile=false), but the viewer is not blocked,
    // so we transparently route this call into the friend-request flow so that clients
    // calling followUser() on a private profile get the correct SEC-01 behaviour.
    //
    // Enforce the same capability gate as POST /users/:userId/friend-request:
    // canAddFriend  — stranger can create a new request (not suspended, no cooldown,
    //                 no existing request in either direction)
    // canAcceptFriendRequest — the target has asked the viewer already,
    //                 so we auto-accept rather than create a duplicate.
    // canCancelFriendRequest — the viewer's own request is waiting: it is confirmed below.
    if (!perms.canViewProfile && perms.reasonCodes.includes("private_profile")) {
      const mayAsk = perms.canAddFriend || perms.canAcceptFriendRequest;
      if (!mayAsk && !perms.canCancelFriendRequest) {
        sendError(res, "invalid_payload", "Friend request not allowed");
        return;
      }

      // Check for an existing request in this direction.
      // supabase-js RESOLVES on a DB error, so an unbound `error` read an
      // unreadable friend_requests table as "no request exists" and fell all
      // the way through to the INSERT at the bottom of this branch — creating a
      // second row for a pair that already has one. What was read goes along with
      // the decision below: a request that was answered or withdrawn since then
      // keeps that answer.
      const { data: existing, error: existingErr } = await client
        .from("friend_requests")
        .select("id, status, updated_at")
        .eq("requester_id", user.id)
        .eq("recipient_id", target)
        .maybeSingle();

      if (existingErr) {
        req.log.error({ err: existingErr }, "outgoing friend_requests lookup failed — refusing to create a possible duplicate");
        sendError(res, "db_error", existingErr.message);
        return;
      }

      // Asked already, and the answer to that may have been lost: it is waiting,
      // and nothing is sent twice. Anything else that may not be asked is refused.
      if (!mayAsk) {
        if (existing?.status === "pending") {
          res.status(200).json({ following: false, userId: target, friendRequest: true, status: "outgoing_pending", idempotent: true });
        } else {
          sendError(res, "invalid_payload", "Friend request not allowed");
        }
        return;
      }

      // From here it is a friend request like any other: one decision about the
      // two of them, the same as POST /users/:userId/friend-request makes
      // (lib/friendRequestAnswer.ts, migration 4469). It used to repeat that
      // route with writes that named only the number of a request, so that a
      // follow accepted a request that had just been withdrawn, or asked again
      // over an answer that had just been given.
      //
      //   - they asked us, or both ask at the same moment: friends;
      //   - our request is waiting: nothing, it is confirmed;
      //   - it was declined or withdrawn, or the friendship it led to has ended:
      //     it is asked again;
      //   - there was none: it is created, once, however often it was tapped.
      const { decision, error: decideErr } = await decideFriendRequest(
        client,
        user.id,
        target,
        "ask",
        { seen: existing },
      );
      if (decideErr) {
        refuseUndecided(req, res, decideErr,
          { action: "ask", recipientId: target });
        return;
      }

      // The words are those a follow of a private profile has always answered with:
      // it is not a follow, and what became of the request.
      const requestId = decision.request;
      const told = { following: false, userId: target, friendRequest: true };
      switch (decision.result) {
        case "friends":
          res.status(200).json({
            ...told,
            status: "friends",
            ...(decision.changed ? { autoAccepted: true } : {}),
          });
          // The person who asked first hears that they are friends now.
          if (decision.changed) {
            void notifyFriendAccepted(getServiceClient(), {
              actorId: user.id,
              requesterId: target,
              requestId: requestId!, at: decision.at,
            });
          }
          return;

        case "pending":
          if (!decision.changed) {
            res.status(200).json({
              ...told,
              status: "outgoing_pending",
              idempotent: true,
            });
            return;
          }
          if (decision.how === "created") {
            res.status(201).json({ ...told, status: "outgoing_pending", requestId });
          } else {
            res.status(200).json({ ...told, status: "outgoing_pending", reactivated: true });
          }
          // Not again after a decline, or about a request that was withdrawn and re-sent.
          if (decision.how !== "again") {
            void notifyFriendRequested(getServiceClient(), {
              actorId: user.id,
              recipientId: target,
              requestId: requestId!, at: decision.at,
            });
          }
          return;

        case "answered":
          sendError(res, "invalid_payload", `Request is already ${decision.status}`);
          return;

        case "blocked":
          sendError(res, "forbidden");
          return;

        // The pause after a decline or a block began meanwhile.
        default:
          sendError(res, "invalid_payload", "Friend request not allowed");
          return;
      }
    }

    if (!perms.canViewProfile) {
      sendError(res, "forbidden");
      return;
    }

    if (!perms.canFollow) {
      if (perms.canUnfollow) {
        // Already following — idempotent success
        res.status(200).json({ following: true, userId: target });
        return;
      }
      sendError(res, "forbidden", "Cannot follow this user");
      return;
    }
  } catch (err) {
    req.log.error({ err }, "permission engine failed for follow");
    sendError(res, "db_error", "Permission check failed", { exposeDetail: true });
    return;
  }

  // Idempotent: ignore duplicate (PK conflict) and return current state.
  const { data: stored, error } = await client
    .from("user_follows")
    .upsert({ follower_id: user.id, following_id: target }, { onConflict: "follower_id,following_id", ignoreDuplicates: true }).select("follower_id");
  if (error?.code === "23514") { sendError(res, "forbidden"); return; } // a block came in meanwhile (user_follows_not_across_block, 4479): the words of any follow across a block
  if (error) {
    req.log.error({ err: error }, "Failed to follow");
    sendError(res, "db_error", error.message);
    return;
  }
  // Without 4479 a block that was placed meanwhile is seen here: it is stored first and removes the follows then.
  // When it cannot be seen, only a follow of this very request goes. One that was there (stored is empty) has been told.
  const meanwhile = await readPairExclusion(client, user.id, target);
  if (!meanwhile.ok || isExcluded(meanwhile, target)) {
    const { error: staysErr } = !meanwhile.ok && stored?.length === 0 ? { error: null } : await client.from("user_follows").delete().eq("follower_id", user.id).eq("following_id", target);
    if (staysErr) req.log.error({ err: staysErr }, "follow: it could not be taken back after a block");
    if (!meanwhile.ok) { sendExclusionsUnavailable(req, res, meanwhile, "follow"); return; }
    sendError(res, "forbidden"); return;
  }
  res.status(201).json({ following: true, userId: target });

  // The person followed hears about it (socialActivityNotifier.ts).
  void notifyFollowed(getServiceClient(), { actorId: user.id, targetId: target });

  // Fire-and-forget: award social follow-count stamps (non-fatal).
  // community_connector → caller follows 10+ people.
  // popular_traveler → target reaches 50 followers.
  // travel_influencer → target reaches 500 followers.
  void (async () => {
    try {
      const { awardStamp } = await import("../services/passport/StampAwardEngine.js");
      const { getServiceClient } = await import("../lib/supabase.js");
      const { NotificationService } = await import("../services/notifications/NotificationService.js");
      const { NotificationRouter }  = await import("../services/notifications/NotificationRouter.js");
      const sc = getServiceClient();
      if (!sc) return;

      const [followingRes, followersRes] = await Promise.all([
        sc.from("user_follows").select("follower_id", { count: "exact", head: true }).eq("follower_id", user.id),
        sc.from("user_follows").select("following_id", { count: "exact", head: true }).eq("following_id", target),
      ]);

      const followingCount  = followingRes.count  ?? 0;
      const followersCount  = followersRes.count  ?? 0;

      const callerAwards: Array<{ slug: string }> = [];
      if (followingCount >= 10) callerAwards.push({ slug: "community_connector" });

      const targetAwards: Array<{ slug: string }> = [];
      if (followersCount >= 50)  targetAwards.push({ slug: "popular_traveler" });
      if (followersCount >= 500) targetAwards.push({ slug: "travel_influencer" });

      const all = await Promise.allSettled([
        ...callerAwards.map(({ slug }) =>
          awardStamp(sc, { userId: user.id, definitionSlug: slug, sourceType: "follows", sourceId: target })
            .then((r) => ({ userId: user.id, slug, ...r })),
        ),
        ...targetAwards.map(({ slug }) =>
          awardStamp(sc, { userId: target, definitionSlug: slug, sourceType: "follows", sourceId: user.id })
            .then((r) => ({ userId: target, slug, ...r })),
        ),
      ]);

      // Batch one notification per user for any newly awarded stamps
      const byUser = new Map<string, string[]>();
      for (const r of all) {
        if (r.status === "fulfilled" && (r as any).value.awarded) {
          const { userId: uid, slug } = (r as any).value;
          if (!byUser.has(uid)) byUser.set(uid, []);
          byUser.get(uid)!.push(slug);
        }
      }
      await Promise.allSettled(
        [...byUser.entries()].map(async ([uid, slugs]) => {
          const notifSvc    = new NotificationService(sc);
          const notifRouter = new NotificationRouter(sc);
          const row = await notifSvc.create({
            userId:     uid,
            eventType:  "passport.stamp_earned",
            sourceType: "follows",
            sourceId:   uid === user.id ? target : user.id,
            params: { stamps: slugs.join(","), count: String(slugs.length) },
          });
          if (row) await notifRouter.route(row);
        }),
      );
    } catch {}
  })();
});

/* ===========================================================================
 * DELETE /users/:userId/follow  — unfollow
 * ===========================================================================
 */
router.delete("/users/:userId/follow", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const target = req.params.userId;

  if (!isUuid(target)) { sendError(res, "invalid_payload"); return; }
  if (target === user.id) { sendError(res, "invalid_payload", "Cannot unfollow yourself"); return; }

  // Permission engine — canUnfollow=true only when actually following; blocks don't
  // prevent unfollow (you should always be able to remove your own follow edge).
  try {
    const perms = await resolveInteractionPermissions(client, user.id, target);
    if (!perms.canUnfollow) {
      // Not currently following — idempotent success
      res.status(200).json({ following: false, userId: target });
      return;
    }
  } catch (err) {
    req.log.error({ err }, "permission engine failed for unfollow");
    sendError(res, "db_error", "Permission check failed", { exposeDetail: true });
    return;
  }

  // ZERO-ROW DECISION. No `.select()`, so `error === null` says the statement
  // ran, not that a row went away. Acceptable here because the filters are the
  // table's key AND `canUnfollow` above already established the edge existed:
  // a zero-row delete therefore means a concurrent unfollow won the race, and
  // the response asserts the END STATE ("you are not following them"), which
  // both outcomes satisfy. It would NOT be acceptable if this response claimed
  // to have changed something.
  const { error } = await client
    .from("user_follows")
    .delete()
    .eq("follower_id", user.id)     // only your own follow row
    .eq("following_id", target);
  if (error) {
    req.log.error({ err: error }, "Failed to unfollow");
    sendError(res, "db_error", error.message);
    return;
  }
  res.status(200).json({ following: false, userId: target });
});

/* ===========================================================================
 * GET /users/:userId/follow-status  — am I following this user? + counts
 * ===========================================================================
 */
router.get("/users/:userId/follow-status", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const target = req.params.userId;
  if (!isUuid(target)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  const [mine, followers, following, theyFollow, prof] = await Promise.all([
    client.from("user_follows").select("follower_id").eq("follower_id", user.id).eq("following_id", target).maybeSingle(),
    client.from("user_follows").select("*", { count: "exact", head: true }).eq("following_id", target),
    client.from("user_follows").select("*", { count: "exact", head: true }).eq("follower_id", target),
    client.from("user_follows").select("follower_id").eq("follower_id", target).eq("following_id", user.id).maybeSingle(),
    client.from("profiles").select("is_private").eq("id", target).maybeSingle(),
  ]);

  // EVERY FIELD OF THIS RESPONSE IS A CLAIM ABOUT TWO PEOPLE, so none of it may
  // be derived from a read that failed. supabase-js RESOLVES on a database
  // error, so each of the five reads above hands back `{ data: null, count:
  // null, error }` — and read without its `.error` that is indistinguishable
  // from the row genuinely not existing:
  //   mine        -> isFollowing:false  — "you do not follow them" (you may)
  //   theyFollow  -> followsYou:false   — "they do not follow you" (they may)
  //   prof        -> is_private falsy   -> canSeeCounts TRUE. This is the
  //                 FAIL-OPEN one: an unreadable `profiles` row downgrades a
  //                 PRIVATE account to public and serves its exact follower and
  //                 following counts to a stranger, the very leak the
  //                 canSeeCounts rule exists to stop.
  //   followers/following -> `count ?? 0` -> "0 followers", stated as fact.
  //
  // There is no sub-part of this payload left to answer honestly, and `null`
  // counts are already spoken for ("withheld because the account is private"),
  // so degrading into that shape would substitute one false statement for
  // another. Refuse the whole response with a RETRYABLE 503 — the code this
  // codebase uses for "the check could not be PERFORMED" (lib/exclusionSet.ts)
  // — so the caller can tell an outage from a relationship that is absent.
  const readErr =
    (mine as any).error ?? (theyFollow as any).error ?? (prof as any).error ??
    (followers as any).error ?? (following as any).error;
  if (readErr) {
    req.log.error({ err: readErr }, "follow-status reads failed — refusing to state a relationship");
    sendError(res, "degraded_unavailable", "Follow status is temporarily unavailable");
    return;
  }

  // A private account's exact follower/following counts must not leak to a
  // caller who is neither the owner nor an (accepted) follower — same contract
  // as mediaFeedItem.ts, which nulls counts for private non-followers.
  const isFollowing = Boolean(mine.data);
  const targetIsPrivate = Boolean((prof.data as any)?.is_private);
  const { getServiceClient } = await import("../lib/supabase"); const blocks = target === user.id ? null : await readPairExclusion(getServiceClient() ?? client, user.id, target); if (blocks && !blocks.ok) { sendExclusionsUnavailable(req, res, blocks, "GET /users/:userId/follow-status"); return; }
  const apart = blocks !== null && isExcluded(blocks, target), canSeeCounts = !apart && (!targetIsPrivate || target === user.id || isFollowing); // across a block: no numbers, and not whether they follow
  res.status(200).json({
    userId: target,
    isFollowing,
    followsYou: !apart && Boolean(theyFollow.data),
    followersCount: canSeeCounts ? (followers.count ?? 0) : null,
    followingCount: canSeeCounts ? (following.count ?? 0) : null,
  });
});

/* ===========================================================================
 * GET /me/following  — users I follow
 * GET /me/followers  — users who follow me
 * ===========================================================================
 * Returns ONLY the social edge + public profile basics (id, handle, name,
 * avatar). Never private content.
 */
const PUBLIC_PROFILE = "id, handle, name, avatar_url, is_official";

router.get("/me/following", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const { data, error } = await client
    .from("user_follows")
    .select(`following_id, created_at, profile:profiles!user_follows_following_id_fkey(${PUBLIC_PROFILE})`)
    .eq("follower_id", user.id)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) { req.log.error({ err: error }, "following list failed"); sendError(res, "db_error", error.message); return; }

  const rows = data ?? [];
  if (rows.length === 0) { res.status(200).json({ users: [] }); return; }

  // Determine which of these users also follow the caller back (mutual).
  const followingIds = rows.map((r: any) => r.following_id as string);
  // MUTUALITY IS A CLAIM ABOUT EACH PERSON IN THE LIST. supabase-js resolves on
  // a database error, so an unbound `error` here made an unreadable reverse edge
  // table read as "nobody in this list follows you back" — stated as fact for
  // every row at once. So did a missing service client, silently.
  //
  // The LIST itself is authoritative (its read above is error-checked), so
  // refusing the whole response over a decoration would be the wrong trade.
  // Instead the unknown is REPORTED: `followsYou` becomes null (not false) and
  // the response carries `mutualStatusUnavailable`, so a caller can tell "they
  // do not follow you back" from "we could not find out".
  const { getServiceClient } = await import("../lib/supabase");
  const sc = getServiceClient();
  let mutualSet: Set<string> | null = null;
  if (!sc) {
    req.log.error({}, "me/following: no service client — mutual follow status unknown");
  } else {
    const { data: back, error: backErr } = await sc
      .from("user_follows")
      .select("follower_id")
      .eq("following_id", user.id)
      .in("follower_id", followingIds);
    if (backErr) {
      req.log.error({ err: backErr }, "me/following: reverse follow read failed — mutual status unknown");
    } else {
      mutualSet = new Set((back ?? []).map((r: any) => r.follower_id as string));
    }
  }

  const allowedNamesFwd = await nameVisibilitySet(sc, rows.map((r: any) => r.profile?.id));
  res.status(200).json({
    users: rows.map((r: any) => ({
      ...rowToUser(r, allowedNamesFwd, user.id),
      followsYou: mutualSet ? mutualSet.has(r.following_id as string) : null,
    })),
    ...(mutualSet ? {} : { mutualStatusUnavailable: true }),
  });
});

router.get("/me/followers", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const { data, error } = await client
    .from("user_follows")
    .select(`follower_id, created_at, profile:profiles!user_follows_follower_id_fkey(${PUBLIC_PROFILE})`)
    .eq("following_id", user.id)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) { req.log.error({ err: error }, "followers list failed"); sendError(res, "db_error", error.message); return; }

  const rows = data ?? [];
  if (rows.length === 0) { res.status(200).json({ users: [] }); return; }

  // Determine which of these followers the caller also follows back (mutual).
  const followerIds = rows.map((r: any) => r.follower_id as string);
  // Same contract as /me/following above: an unreadable forward edge table (or a
  // missing service client) used to assert "you follow none of these people".
  // The follower list is authoritative; only the decoration is unknown, and the
  // unknown is now reported as null + `mutualStatusUnavailable` rather than
  // spoken as false.
  const { getServiceClient } = await import("../lib/supabase");
  const sc = getServiceClient();
  let youFollowSet: Set<string> | null = null;
  if (!sc) {
    req.log.error({}, "me/followers: no service client — you-follow status unknown");
  } else {
    const { data: fwd, error: fwdErr } = await sc
      .from("user_follows")
      .select("following_id")
      .eq("follower_id", user.id)
      .in("following_id", followerIds);
    if (fwdErr) {
      req.log.error({ err: fwdErr }, "me/followers: forward follow read failed — you-follow status unknown");
    } else {
      youFollowSet = new Set((fwd ?? []).map((r: any) => r.following_id as string));
    }
  }

  const allowedNamesBack = await nameVisibilitySet(sc, rows.map((r: any) => r.profile?.id));
  res.status(200).json({
    users: rows.map((r: any) => ({
      ...rowToUser(r, allowedNamesBack, user.id),
      youFollow: youFollowSet ? youFollowSet.has(r.follower_id as string) : null,
    })),
    ...(youFollowSet ? {} : { mutualStatusUnavailable: true }),
  });
});

/* ===========================================================================
 * GET /users/:userId/followers  — followers of ANY user (public list)
 * GET /users/:userId/following  — accounts ANY user follows (public list)
 * ===========================================================================
 * Read-only social lists for another user's profile. Callers may be
 * unauthenticated. Blocked relationships and private-account visibility are
 * enforced the same way the postcard wall is: private accounts (or accounts
 * a follower-only viewer isn't authorized for) return an empty list.
 */
router.get("/users/:userId/followers", async (req, res) => {
  const target = req.params.userId;
  if (!isUuid(target)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  const { getServiceClient } = await import("../lib/supabase");
  const { resolveProfileVisibility, extractBearerToken } = await import("../lib/profileVisibility");
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // An unreadable `profiles` row resolves as `{ data: null }` and used to fall
  // straight into `not_found` — telling the caller this ACCOUNT DOES NOT EXIST
  // when in fact the lookup failed. Worse, `profile` is then handed to
  // resolveProfileVisibility as the subject's privacy state, so a 404 was the
  // gentler of the two outcomes. Observe the error and say so instead.
  const { data: profile, error: profileErr } = await sc
    .from("profiles")
    .select("id, is_private, account_status")
    .eq("id", target)
    .maybeSingle();
  if (profileErr) {
    req.log.error({ err: profileErr }, "follow-list: profile lookup failed — refusing to report the account missing");
    sendError(res, "degraded_unavailable", "Profile lookup is temporarily unavailable");
    return;
  }
  if (!profile) { sendError(res, "not_found"); return; }

  let viewerId: string | null = null;
  const token = extractBearerToken(req);
  if (token) {
    // optionalUserFromToken, not a bare auth.getUser, which skipped the ban gate: a banned token kept its viewer
    // standing on a private profile's list. `authThrowIsAnonymous` keeps the old catch for a THROWING Auth call;
    // an unreadable account state still throws.
    viewerId = (await optionalUserFromToken(sc, token, { log: req.log, authThrowIsAnonymous: true }))?.id ?? null;
  }
  const isMe = viewerId === target;

  if (!isMe) {
    try {
      const { visibility, privacySettings, privacySettingsUnavailable } =
        await resolveProfileVisibility(sc, viewerId, target, profile);
      if (visibility === "unavailable" || visibility === "blocked" || visibility === "limited_preview") {
        res.status(200).json({ users: [] });
        return;
      }
      // Fail-closed: an UNREADABLE settings row is not "show_followers is true".
      if (privacySettingsUnavailable) {
        res.status(200).json({ users: [] });
        return;
      }
      // Honor the target's "show followers" control. It was previously fetched
      // by resolveProfileVisibility and then discarded, so a user who set
      // show_followers=false still had their entire follower list served.
      if (privacySettings?.show_followers === false) {
        res.status(200).json({ users: [] });
        return;
      }
    } catch (e: any) {
      req.log.error({ err: e }, "users/:userId/followers: visibility check failed");
      sendError(res, "db_error", e.message ?? "Visibility check failed");
      return;
    }
  }

  const { data, error } = await sc
    .from("user_follows")
    .select(`follower_id, created_at, profile:profiles!user_follows_follower_id_fkey(${PUBLIC_PROFILE})`)
    .eq("following_id", target)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) { req.log.error({ err: error }, "public followers list failed"); sendError(res, "db_error", error.message); return; }
  const blocks = viewerId ? await readBlockExclusions(sc, viewerId, { among: (data ?? []).map((r: any) => r.follower_id as string).filter((id) => id !== viewerId) }) : null; if (blocks && !blocks.ok) { sendExclusionsUnavailable(req, res, blocks, "GET /users/:userId/followers"); return; }
  const rows = (data ?? []).filter((r: any) => !blocks || r.follower_id === viewerId || !isExcluded(blocks, r.follower_id)); // nobody is named across a block
  const allowedNames = await nameVisibilitySet(sc, rows.map((r: any) => r.profile?.id));
  res.status(200).json({ users: rows.map((r: any) => rowToUser(r, allowedNames, viewerId)) });
});

router.get("/users/:userId/following", async (req, res) => {
  const target = req.params.userId;
  if (!isUuid(target)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  const { getServiceClient } = await import("../lib/supabase");
  const { resolveProfileVisibility, extractBearerToken } = await import("../lib/profileVisibility");
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // An unreadable `profiles` row resolves as `{ data: null }` and used to fall
  // straight into `not_found` — telling the caller this ACCOUNT DOES NOT EXIST
  // when in fact the lookup failed. Worse, `profile` is then handed to
  // resolveProfileVisibility as the subject's privacy state, so a 404 was the
  // gentler of the two outcomes. Observe the error and say so instead.
  const { data: profile, error: profileErr } = await sc
    .from("profiles")
    .select("id, is_private, account_status")
    .eq("id", target)
    .maybeSingle();
  if (profileErr) {
    req.log.error({ err: profileErr }, "follow-list: profile lookup failed — refusing to report the account missing");
    sendError(res, "degraded_unavailable", "Profile lookup is temporarily unavailable");
    return;
  }
  if (!profile) { sendError(res, "not_found"); return; }

  let viewerId: string | null = null;
  const token = extractBearerToken(req);
  if (token) {
    // optionalUserFromToken, not a bare auth.getUser, which skipped the ban gate: a banned token kept its viewer
    // standing on a private profile's list. `authThrowIsAnonymous` keeps the old catch for a THROWING Auth call;
    // an unreadable account state still throws.
    viewerId = (await optionalUserFromToken(sc, token, { log: req.log, authThrowIsAnonymous: true }))?.id ?? null;
  }
  const isMe = viewerId === target;

  if (!isMe) {
    try {
      const { visibility, privacySettings, privacySettingsUnavailable } =
        await resolveProfileVisibility(sc, viewerId, target, profile);
      if (visibility === "unavailable" || visibility === "blocked" || visibility === "limited_preview") {
        res.status(200).json({ users: [] });
        return;
      }
      // Fail-closed: an UNREADABLE settings row is not "show_friends is true".
      if (privacySettingsUnavailable) {
        res.status(200).json({ users: [] });
        return;
      }
      // Honor the target's "show friends/following" control (previously fetched
      // then discarded, so show_friends=false still served the full list).
      if (privacySettings?.show_friends === false) {
        res.status(200).json({ users: [] });
        return;
      }
    } catch (e: any) {
      req.log.error({ err: e }, "users/:userId/following: visibility check failed");
      sendError(res, "db_error", e.message ?? "Visibility check failed");
      return;
    }
  }

  const { data, error } = await sc
    .from("user_follows")
    .select(`following_id, created_at, profile:profiles!user_follows_following_id_fkey(${PUBLIC_PROFILE})`)
    .eq("follower_id", target)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) { req.log.error({ err: error }, "public following list failed"); sendError(res, "db_error", error.message); return; }
  const blocks = viewerId ? await readBlockExclusions(sc, viewerId, { among: (data ?? []).map((r: any) => r.following_id as string).filter((id) => id !== viewerId) }) : null; if (blocks && !blocks.ok) { sendExclusionsUnavailable(req, res, blocks, "GET /users/:userId/following"); return; }
  const rows = (data ?? []).filter((r: any) => !blocks || r.following_id === viewerId || !isExcluded(blocks, r.following_id)); // nobody is named across a block
  const allowedNames = await nameVisibilitySet(sc, rows.map((r: any) => r.profile?.id));
  res.status(200).json({ users: rows.map((r: any) => rowToUser(r, allowedNames, viewerId)) });
});

function rowToUser(r: any, allowedNames?: Set<string>, viewerId?: string | null) {
  const p = r.profile ?? {};
  // Universal display-name rule: name only when the subject opted in (or is the viewer).
  const nameOk = !!p.id && (p.id === viewerId || (allowedNames?.has(p.id) ?? false));
  return { id: p.id, handle: p.handle, name: nameOk ? p.name : null, avatarUrl: p.avatar_url ?? null, since: r.created_at, isOfficial: (p.is_official as boolean) ?? false };
}

/* ===========================================================================
 * GET /users/search  — search travelers by name or @username
 * ===========================================================================
 * ?q=<query>&limit=<n>
 * Excludes the calling user. Blocked users excluded when the user_blocks
 * table is available (graceful no-op if not). Private profiles appear in
 * results with minimal info (name, avatar, isPrivate=true); no follow action.
 */
router.get("/users/search", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  // Strip a leading @ so users can type either "alice" or "@alice" and get the same results.
  const raw = (req.query.q as string | undefined)?.trim() ?? "";
  const q = raw.startsWith("@") ? raw.slice(1).trim() : raw;
  if (!q) { res.status(200).json({ users: [] }); return; }

  const limit = Math.min(Math.max(parseInt((req.query.limit as string) ?? "20", 10) || 20, 1), 50);
  // safeOrIlikeValue, not a bare wildcard escape: `pattern` is spliced into an
  // .or() FILTER EXPRESSION below, where `,` ends a predicate and starts the
  // next one. Escaping only %/_ leaves that structure hazard open — a query of
  // `zzz,name.ilike.` injected a bare `name.ilike.%` and returned arbitrary
  // profiles instead of search matches. See lib/postgrestFilter.ts: the two
  // hazards need two different functions and are not interchangeable.
  const pattern = `%${safeOrIlikeValue(q)}%`;

  const { getServiceClient } = await import("../lib/supabase");
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Emergency stop: disable_profile_search — fail-CLOSED on DB error
  if (await isKillSwitchEngaged(sc, 'disable_profile_search')) {
    sendDiscoveryRefusal(res, { users: [] }, discoveryRefusal("feature_disabled", "profile_search_stopped", "/users/search")); // tm-people: stopped (or stop state unreadable, fail-closed) — the 200 soft stop stays, and the body says nothing was searched
    return;
  }

  // Optional city/country/language/interest filters
  const filterCity     = (req.query.city     as string | undefined)?.trim() ?? null;
  const filterCountry  = (req.query.country  as string | undefined)?.trim() ?? null;
  const filterLanguage = (req.query.language as string | undefined)?.trim() ?? null;
  const filterInterest = (req.query.interest as string | undefined)?.trim() ?? null;

  // Fetch matching profiles (ILIKE on name, handle, or username), excluding the caller.
  // Exclude deactivated/suspended/banned/deleted accounts.
  let profileQuery = sc
    .from("profiles")
    .select("id, handle, username, name, avatar_url, is_private, passport_visibility, account_status, home_city, home_country, spoken_languages, interests, verified, is_official")
    .or(`name.ilike.${pattern},handle.ilike.${pattern},username.ilike.${pattern}`)
    .neq("id", user.id)
    .in("account_status", ["active"])
    .limit(limit);

  if (filterCity || filterCountry || filterLanguage || filterInterest) profileQuery = profileQuery.eq("is_private", false).eq("passport_visibility", "public"); /* a match would tell what the profile hides */ if (filterCity) profileQuery = profileQuery.ilike("home_city", `%${filterCity}%`);
  if (filterCountry)  profileQuery = profileQuery.ilike("home_country", `%${filterCountry}%`);
  if (filterInterest) profileQuery = profileQuery.contains("interests", [filterInterest]);
  if (filterLanguage) profileQuery = profileQuery.contains("spoken_languages", [filterLanguage]);

  const { data: profiles, error: profErr } = await profileQuery;

  if (profErr) {
    req.log.error({ err: profErr }, "user search failed");
    sendError(res, "db_error", profErr.message);
    return;
  }

  const rows = profiles ?? [];
  if (rows.length === 0) { res.status(200).json({ users: [] }); return; }

  const ids = rows.map((p: any) => p.id as string);

  // Resolve blocked-user IDs (both directions: users I blocked + users who blocked me).
  // Fail safe: any DB error suppresses all results rather than leaking a blocked
  // user's profile to the caller.
  let blockedSet = new Set<string>();
  let blockQueryFailed = false;
  try {
    // census-telegraph T220: the shared reader. The same whole-list read in
    // both directions; it never rejects, so a returned error, a thrown read
    // and a non-list answer all arrive here as `ok: false`.
    const blocks = await readBlockExclusions(sc, user.id);
    if (!blocks.ok) {
      // Any DB error: fail safe (return empty set, filter will remove all).
      blockQueryFailed = true;
      req.log.warn({ err: blocks.reason }, "blocks query failed; suppressing results");
    } else {
      // Every counter-party of a block row touching the caller, either way —
      // the set the loop that stood here built from `blocker_id` /
      // `blocked_id`.
      blockedSet = new Set(blocks.ids);
    }
  } catch (e) {
    // Network-level or unexpected error — fail safe.
    blockQueryFailed = true;
    req.log.warn({ err: e }, "blocks query threw; suppressing results");
  }

  if (blockQueryFailed) { sendError(res, "db_error", "block state could not be read; nothing was searched"); return; } // tm-people: still fail-closed (no row leaks), but said — not the body a genuine miss gets

  // Exclude users who have opted out of profile discovery.
  // Fail-closed: if the privacy query fails we cannot guarantee the opt-out is
  // respected, so we return an empty result set rather than exposing opted-out users.
  try {
    const { data: noDiscovery, error: privErr } = await sc
      .from("profile_privacy_settings")
      .select("user_id")
      .in("user_id", ids)
      .eq("allow_profile_discovery", false);
    if (privErr) {
      req.log.error({ err: privErr }, "search: privacy settings query failed; answering db_error (fail-closed)");
      sendError(res, "db_error", "discovery opt-outs could not be read; nothing was searched"); // tm-people: an unread opt-out is a failure, not "nobody matched"
      return;
    }
    if (noDiscovery && (noDiscovery as any[]).length > 0) {
      const noDiscoverySet = new Set((noDiscovery as any[]).map((r) => r.user_id as string));
      rows.splice(0, rows.length, ...rows.filter((p: any) => !noDiscoverySet.has(p.id as string)));
    } if ((filterCity || filterCountry || filterLanguage || filterInterest) && !(await dropHiddenMatches(sc, rows, Boolean(filterCity || filterCountry)))) { sendError(res, "db_error", "privacy choices could not be read; nothing was searched"); return; }
  } catch (e) {
    req.log.error({ err: e }, "search: privacy settings threw; answering db_error (fail-closed)");
    sendError(res, "db_error", "discovery opt-outs could not be read; nothing was searched");
    return;
  }

  if (filterCity || filterCountry) { const shown = await readWhoIsShown(sc, ids); if (!shown) { sendError(res, "degraded_unavailable", "We could not check who can be found by place. Please try again."); return; } rows.splice(0, rows.length, ...rows.filter((p: any) => shown.has(p.id as string))); } // a search by place finds only whom the traveler map may show
  const [followerEdgesRes, myFollowsRes, pendingRequestsRes] = await Promise.all([ // follower counts, isFollowing and pending friend-request state, in parallel
    sc.from("user_follows").select("following_id").in("following_id", ids),
    sc.from("user_follows").select("following_id").eq("follower_id", user.id).in("following_id", ids),
    sc.from("friend_requests").select("recipient_id").eq("requester_id", user.id).eq("status", "pending").in("recipient_id", ids),
  ]); if (followerEdgesRes.error || myFollowsRes.error || pendingRequestsRes.error) { req.log.error({ err: followerEdgesRes.error ?? myFollowsRes.error ?? pendingRequestsRes.error }, "search: follow-state read failed"); sendError(res, "db_error", "follow state could not be read"); return; } // tm-people: a row is never served as "not following" / "no request sent" on an unread edge

  const followerCounts: Record<string, number> = {};
  for (const e of (followerEdgesRes.data ?? [])) {
    const fid = (e as any).following_id as string;
    followerCounts[fid] = (followerCounts[fid] ?? 0) + 1;
  }

  const followingSet = new Set<string>(
    (myFollowsRes.data ?? []).map((e: any) => e.following_id as string),
  );

  const pendingRequestSet = new Set<string>(
    (pendingRequestsRes.data ?? []).map((e: any) => e.recipient_id as string),
  );

  // Shared trip destinations: "Both going to <city>" — same logic as /users/suggestions.
  const sharedDestinations: Record<string, string> = {};
  try {
    const today = new Date().toISOString().slice(0, 10);

    // Fetch caller's upcoming trips with destination details in 2 queries.
    // The inner join on trip_members filters out past memberships without an
    // extra round-trip, so callerCityKeys.size === 0 is a reliable short-circuit.
    const [callerMemberRes, callerOwnedRes] = await Promise.all([
      sc.from("trip_members")
        .select("trip_id, permissions, trips!inner(destination_city, destination_country)")
        .eq("user_id", user.id)
        .in("role", ["owner", "co_host", "member", "viewer"]).eq("status", "accepted")
        .gte("trips.end_date", today),
      sc.from("trips")
        .select("id, destination_city, destination_country")
        .eq("owner_id", user.id)
        .gte("end_date", today),
    ]);

    const callerCityKeys = new Set<string>();
    const callerCountryKeys = new Set<string>();
    const cityDisplayMap = new Map<string, string>();

    for (const r of (callerMemberRes.data ?? []).filter(isOnTrip)) {
      const t = (r as any).trips as { destination_city: string | null; destination_country: string | null } | null;
      const city = t?.destination_city?.trim();
      const country = t?.destination_country?.trim();
      if (city) { const k = city.toLowerCase(); callerCityKeys.add(k); cityDisplayMap.set(k, city); }
      if (country) callerCountryKeys.add(country.toLowerCase());
    }
    for (const t of (callerOwnedRes.data ?? [])) {
      const city = ((t as any).destination_city as string | null)?.trim();
      const country = ((t as any).destination_country as string | null)?.trim();
      if (city) { const k = city.toLowerCase(); callerCityKeys.add(k); cityDisplayMap.set(k, city); }
      if (country) callerCountryKeys.add(country.toLowerCase());
    }

    if (callerCityKeys.size > 0 || callerCountryKeys.size > 0) {
      const [candMemberRes, candOwnedRes] = await Promise.all([
        sc.from("trip_members").select("trip_id, user_id, permissions").in("user_id", ids).in("role", ["owner", "co_host", "member", "viewer"]).eq("status", "accepted"),
        sc.from("trips").select("id, owner_id").in("owner_id", ids).gte("end_date", today),
      ]);

      const tripToUsers = new Map<string, string[]>();
      for (const r of (candMemberRes.data ?? []).filter(isOnTrip)) {
        const tid = (r as any).trip_id as string;
        const uid = (r as any).user_id as string;
        if (!tripToUsers.has(tid)) tripToUsers.set(tid, []);
        tripToUsers.get(tid)!.push(uid);
      }
      for (const r of (candOwnedRes.data ?? [])) {
        const tid = (r as any).id as string;
        const uid = (r as any).owner_id as string;
        if (!tripToUsers.has(tid)) tripToUsers.set(tid, []);
        if (!tripToUsers.get(tid)!.includes(uid)) tripToUsers.get(tid)!.push(uid);
      }

      if (tripToUsers.size > 0) {
        // Those the caller may know of, each with the people it may be said of:
        // the trip's own page decides, then what its organizer and the person
        // show on their profile. The city is null when that page keeps it back;
        // the country may still be the same then.
        const candTrips = await comingTripsTold(sc, user.id, tripToUsers, today);

        for (const trip of candTrips) {
          const city = trip.city?.trim();
          const country = trip.country?.trim();
          const people = trip.people;

          let label: string | null = null;
          if (city && callerCityKeys.has(city.toLowerCase())) {
            label = `Both going to ${cityDisplayMap.get(city.toLowerCase()) ?? city}`;
          } else if (country && callerCountryKeys.has(country.toLowerCase())) {
            label = `Both going to ${country}`;
          }

          if (label) {
            for (const uid of people) {
              if (!sharedDestinations[uid]) sharedDestinations[uid] = label;
            }
          }
        }
      }
    }
  } catch { /* fail-safe: skip shared destinations */ }

  // Universal display-name rule: batch-resolve which subjects opted in.
  const allowedNames = await readNameVisibilitySet(sc, rows.map((p: any) => p.id)); if (!allowedNames) { sendError(res, "db_error", "name visibility could not be read"); return; } // tm-people: an unread name rule used to drop every name-matched row and answer "nobody"
  const qLower = q.toLowerCase();
  const users = rows
    .filter((p: any) => !blockedSet.has(p.id as string))
    // Hidden names must not be searchable: if the query only matched the
    // (hidden) real name — not the handle/username — drop the row entirely,
    // otherwise searching someone's name would reveal it belongs to them.
    .filter((p: any) => {
      if (allowedNames.has(p.id as string)) return true;
      const h = ((p.handle as string | null) ?? "").toLowerCase();
      const un = ((p.username as string | null) ?? "").toLowerCase();
      return h.includes(qLower) || un.includes(qLower);
    })
    .map((p: any) => {
      // Private accounts leak nothing beyond the follow handle: no avatar,
      // no follower count, no shared-destination reason — same locked-preview
      // contract as discoverySearch.ts. The row itself is kept so the caller
      // can still send a follow/friend request.
      const isPrivate = (p.is_private as boolean) ?? false;
      return {
        id: p.id,
        displayName: allowedNames.has(p.id as string) ? ((p.name as string | null) ?? null) : null,
        username: (p.handle as string | null) ?? null,
        avatarUrl: isPrivate ? null : ((p.avatar_url as string | null) ?? null),
        followerCount: isPrivate ? null : (followerCounts[p.id as string] ?? 0),
        isFollowing: followingSet.has(p.id as string),
        isPrivate,
        friendRequestPending: pendingRequestSet.has(p.id as string),
        reason: isPrivate || p.passport_visibility === "private" ? null : (sharedDestinations[p.id as string] ?? null),
        verified: (p.verified as boolean) ?? false,
        isOfficial: (p.is_official as boolean) ?? false,
      };
    });
  const badges = await readVerifiedBadges(sc, users.map((traveler) => traveler.id));
  res.status(200).json({ users: users.map((traveler) => ({ ...traveler, ...identityBadgeField(badges, traveler.id) })) });
});

/* ===========================================================================
 * DELETE /users/suggestions/seen  — reset the seen-suggestions cache
 * ===========================================================================
 * Clears both the in-memory L1 cache and the DB L2 row for the calling user
 * so the next GET /users/suggestions returns a fully fresh pool.
 */
router.delete("/users/suggestions/seen", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  clearSeen(user.id);
  res.status(200).json({ cleared: true });
});

/* ===========================================================================
 * GET /users/suggestions  — "people you may know" when search is empty
 * ===========================================================================
 * Primary: followers the caller hasn't followed back yet, excluding blocked.
 * Fallback: when the caller has no followers (new user), returns a sample of
 * recently-joined or popular profiles so the list is never empty.
 */
router.get("/users/suggestions", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { getServiceClient } = await import("../lib/supabase");
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // 1. Resolve blocks up-front — both directions. FAIL CLOSED: every suggestion
  // below is filtered on this set, so an unreadable blocks table and a viewer
  // who has blocked nobody produced the same empty set — and the response
  // recommended people the viewer had blocked. Serving NOTHING is the correct
  // answer when the block set is unknown; the route already answers `{users:[]}`
  // when the followers query fails, so this reuses that shape.
  const blockedSet = new Set<string>();
  let blockStateUnknown = false;
  try {
    // census-telegraph T220: the shared reader — the same whole-list read in
    // both directions. It never rejects: a returned error, a thrown read and a
    // non-list answer all arrive here as `ok: false`.
    const blocks = await readBlockExclusions(sc, user.id);
    if (!blocks.ok) {
      blockStateUnknown = true;
      req.log.warn(
        { reason: blocks.reason, userId: user.id },
        "follow suggestions: block-state read failed — returning no suggestions (fail-closed)",
      );
    } else {
      // Every counter-party of a block row touching the caller, either way —
      // the set the loop that stood here built from `blocker_id` /
      // `blocked_id`.
      for (const id of blocks.ids) blockedSet.add(id);
    }
  } catch (err) {
    blockStateUnknown = true;
    req.log.warn(
      { err, userId: user.id },
      "follow suggestions: block-state read rejected — returning no suggestions (fail-closed)",
    );
  }
  if (blockStateUnknown) {
    res.status(200).json({ users: [] });
    return;
  }

  // 2. Who follows me? + caller's travel-interest profile (in parallel).
  // Followers are ordered by follower_id for deterministic seededShuffle input —
  // without an explicit ORDER BY Postgres row order is undefined and can vary per
  // request, breaking same-day stability even with a seeded shuffle.
  const [followerResult, callerProfileResult] = await Promise.all([
    sc.from("user_follows")
      .select("follower_id")
      .eq("following_id", user.id)
      .order("follower_id", { ascending: true })
      .limit(50),
    sc.from("profiles")
      .select("travel_styles, travel_pace, budget_style, travel_group_style, looking_for, comfort_level, planning_style")
      .eq("id", user.id)
      .maybeSingle(),
  ]);

  const { data: followerRows, error: follErr } = followerResult;

  if (follErr) {
    req.log.error({ err: follErr }, "suggestions followers query failed");
    res.status(200).json({ users: [] });
    return;
  }

  // Extract caller interest fields — gracefully absent when profile is sparse.
  const choices = await choicesForRecommendations(sc, user.id), callerTravelStyles = travelStylesInUse((callerProfileResult.data as any)?.travel_styles, choices);
  const callerTravelPace: string | null = (callerProfileResult.data as any)?.travel_pace ?? null;
  const callerBudgetStyle: string | null = (callerProfileResult.data as any)?.budget_style ?? null;
  const callerTravelGroupStyle: string[] = (callerProfileResult.data as any)?.travel_group_style ?? [];
  const callerLookingFor: string[] = (callerProfileResult.data as any)?.looking_for ?? [];
  const callerComfortLevel: string | null = (callerProfileResult.data as any)?.comfort_level ?? null;
  const callerPlanningStyle: string | null = (callerProfileResult.data as any)?.planning_style ?? null;

  const followerIds = (followerRows ?? []).map((r: any) => r.follower_id as string);

  // 3. Who do I already follow? (fetch all, not just intersection with followers)
  const { data: myFollowRows } = await sc
    .from("user_follows")
    .select("following_id")
    .eq("follower_id", user.id)
    .limit(500);

  const alreadyFollowingSet = new Set<string>(
    (myFollowRows ?? []).map((r: any) => r.following_id as string),
  );

  // 4. Follow-back candidates: my followers I haven't followed back, not blocked.
  // Seeded daily shuffle: same user + same UTC calendar day → same base order,
  // different ordering the next day so the strip feels fresh without a scheduler.
  const unshuffled = followerIds.filter(
    (id) => !alreadyFollowingSet.has(id) && !blockedSet.has(id),
  );

  // Deprioritise candidates already shown within the seen window (default 7 days).
  // Fresh candidates come first; if all have been seen, the cache is cleared and
  // the full set is used so the list never goes empty.
  const primarySeenIds = await getSeenIds(user.id);
  let freshCandidates = unshuffled.filter((id) => !primarySeenIds.has(id));
  if (freshCandidates.length === 0 && unshuffled.length > 0) {
    clearSeen(user.id);
    freshCandidates = unshuffled;
  }

  // Keep the full shuffled list; interest scoring will select the final 10 below.
  const candidateIds = seededShuffle(freshCandidates, dailySeed(user.id));

  // 5. If no follow-back candidates, fall back to a sample of popular/recent profiles
  let safeIds: string[];
  if (candidateIds.length > 0) {
    safeIds = candidateIds;
  } else {
    const { data: fallbackRows, error: fbErr } = await sc
      .from("profiles")
      .select("id")
      .neq("id", user.id)
      .in("account_status", ["active"])
      .order("created_at", { ascending: false })
      .limit(100);

    if (fbErr) {
      req.log.error({ err: fbErr }, "suggestions fallback query failed");
      res.status(200).json({ users: [] });
      return;
    }

    const seenIds = await getSeenIds(user.id);

    const pool = (fallbackRows ?? [])
      .map((r: any) => r.id as string)
      .filter((id) => !blockedSet.has(id) && !alreadyFollowingSet.has(id));

    // Exclude recently-seen IDs so each refresh surfaces genuinely fresh faces.
    // If excluding seen IDs would empty the pool, clear the cache and use the
    // full pool instead — the user has exhausted all available suggestions.
    let freshPool = pool.filter((id) => !seenIds.has(id));
    if (freshPool.length === 0 && pool.length > 0) {
      clearSeen(user.id);
      freshPool = pool;
    }

    // Seeded daily shuffle: same user + same UTC calendar day → same base order,
    // so the strip feels stable within a session but rotates to a completely
    // different set of faces the next day.  The seen-IDs exclusion above still
    // advances the window within the same day when the user pulls to refresh.
    const seed = dailySeed(user.id);
    freshPool = seededShuffle(freshPool, seed);

    // Keep the full shuffled list; interest scoring will select the final 10 below.
    safeIds = freshPool;
  }

  if (safeIds.length === 0) { res.status(200).json({ users: [] }); return; }

  // 6. Fetch pool profiles (display fields + interest fields) for scoring and rendering.
  //    We fetch the full pool here and slice to 10 after scoring, so that higher-overlap
  //    candidates from deeper in the shuffle can still surface in the final list.
  //    Only active accounts (deactivated/suspended/banned users may appear in the follower
  //    list after status changes — filter them out here).
  const { data: poolProfiles, error: profErr } = await sc
    .from("profiles")
    .select("id, handle, name, avatar_url, is_private, account_status, travel_styles, travel_pace, budget_style, travel_group_style, looking_for, comfort_level, planning_style, verified, is_official, passport_visibility")
    .in("id", safeIds)
    .in("account_status", ["active"]);

  if (profErr) {
    req.log.error({ err: profErr }, "suggestions profiles query failed");
    res.status(200).json({ users: [] });
    return;
  }

  // Filter out users who opted out of discovery.
  // Fail-closed: if the privacy query fails we cannot guarantee the opt-out is
  // respected, so we return an empty result set rather than exposing opted-out users.
  const fetchedIds = (poolProfiles ?? []).map((p: any) => p.id as string);
  let discoveryOptedOutSet = new Set<string>();
  if (fetchedIds.length > 0) {
    const { data: privRows, error: privErr } = await sc
      .from("profile_privacy_settings")
      .select("user_id")
      .in("user_id", fetchedIds)
      .eq("allow_profile_discovery", false);
    if (privErr) {
      req.log.error({ err: privErr }, "suggestions: privacy settings query failed; returning empty results (fail-closed)");
      res.status(200).json({ users: [] });
      return;
    }
    for (const row of (privRows ?? [])) {
      discoveryOptedOutSet.add((row as any).user_id as string);
    }
  }
  const visiblePoolProfiles = await onlySuggestable(sc, user.id, (await keepRecommendations(sc, user.id, (poolProfiles ?? []) as any[], (p) => ({ kind: "user", authorId: p.id }), { choices })).filter(
    (p: any) => !discoveryOptedOutSet.has(p.id as string)
  ), (p: any) => ({ type: "traveler", personId: p.id })); // "Recommend me for Trip Crew" off: not suggested here either
  // Rebuild safeIds to match the filtered pool (preserves original shuffle order).
  const visibleIdSet = new Set(visiblePoolProfiles.map((p: any) => p.id as string));
  const filteredSafeIds = safeIds.filter((id) => visibleIdSet.has(id));

  // Score each candidate by travel-interest overlap with the caller.
  // Returns 0 for all when the caller's profile is sparse — no change in ordering.
  const callerStylesSet = new Set<string>(callerTravelStyles);
  const callerGroupStyleSet = new Set<string>(callerTravelGroupStyle);
  const callerLookingForSet = new Set<string>(callerLookingFor);
  const hasCallerInterests =
    callerStylesSet.size > 0 ||
    !!callerTravelPace ||
    !!callerBudgetStyle ||
    callerGroupStyleSet.size > 0 ||
    callerLookingForSet.size > 0 ||
    !!callerComfortLevel ||
    !!callerPlanningStyle;
  const poolProfileMap = new Map(visiblePoolProfiles.map((p: any) => [p.id as string, p]));

  function interestScore(p: any): number {
    if (!hasCallerInterests) return 0;
    let s = 0;
    // Array fields: +1 per matching entry
    for (const style of ((p.travel_styles as string[] | null) ?? [])) {
      if (callerStylesSet.has(style)) s++;
    }
    for (const gs of ((p.travel_group_style as string[] | null) ?? [])) {
      if (callerGroupStyleSet.has(gs)) s++;
    }
    for (const lf of ((p.looking_for as string[] | null) ?? [])) {
      if (callerLookingForSet.has(lf)) s++;
    }
    // Scalar fields: +1 on exact match
    if (callerTravelPace && p.travel_pace === callerTravelPace) s++;
    if (callerBudgetStyle && p.budget_style === callerBudgetStyle) s++;
    if (callerComfortLevel && p.comfort_level === callerComfortLevel) s++;
    if (callerPlanningStyle && p.planning_style === callerPlanningStyle) s++;
    return s;
  }

  // Map id → interest score before sorting (reused later for reason label).
  const interestScores = new Map<string, number>(
    filteredSafeIds.map((id) => [id, interestScore(poolProfileMap.get(id) ?? {})])
  );

  // 7. Mutual connections: people the caller follows who also follow each candidate.
  //    Computed over the full pool (before the 10-item slice) so that high-mutual
  //    candidates deeper in the shuffle can still surface in the final list.
  //    We track the specific mutual IDs per candidate so we can apply interaction decay.
  const mutualCounts: Record<string, number> = {};
  const mutualsByCandidate = new Map<string, string[]>();
  const myFollowingList = Array.from(alreadyFollowingSet);
  const validSafeIds = filteredSafeIds.filter((id) => poolProfileMap.has(id));
  if (myFollowingList.length > 0) {
    try {
      const { data: mutualRows } = await sc
        .from("user_follows")
        .select("following_id, follower_id")
        .in("following_id", validSafeIds)
        .in("follower_id", myFollowingList);
      for (const r of (mutualRows ?? [])) {
        const cid = (r as any).following_id as string;
        const mid = (r as any).follower_id as string;
        mutualCounts[cid] = (mutualCounts[cid] ?? 0) + 1;
        const arr = mutualsByCandidate.get(cid) ?? [];
        arr.push(mid);
        mutualsByCandidate.set(cid, arr);
      }
    } catch { /* fail-safe: proceed with zero mutual counts */ }
  }

  // Interaction decay with recency weighting: a mutual you shared a trip with
  // recently is a much stronger endorsement than one you crossed paths with
  // two years ago.  Weight = max(DECAY_BASE, exp(-daysSince / HALF_LIFE_DAYS)).
  // At day 0 the weight is 1.0; at the half-life (90 days) it is ~0.37, which
  // rounds to DECAY_BASE; beyond that it stays at DECAY_BASE — same as not
  // interacted.  Non-interacted mutuals always use DECAY_BASE (0.5).
  const DECAY_BASE = 0.5;
  const HALF_LIFE_DAYS = 90;
  const nowMs = Date.now();

  // Per-mutual best (highest) recency-weighted interaction score.
  // Absent entry → not interacted → falls back to DECAY_BASE.
  const mutualInteractionWeights = new Map<string, number>();
  // Mutuals who shared a *recent* trip with the caller (trip weight > DECAY_BASE).
  // Populated only by the trip-based block; message threads are intentionally excluded
  // so the "Traveled together recently" label is specific to actual travel.
  const recentlyTraveledMutuals = new Set<string>();
  const allMutualIds = Array.from(
    new Set(Array.from(mutualsByCandidate.values()).flat()),
  );
  if (allMutualIds.length > 0) {
    try {
      const { data: callerTripRows } = await sc
        .from("trip_members")
        .select("trip_id")
        .eq("user_id", user.id).eq("status", "accepted").neq("role", "invited");
      const callerTripIds = (callerTripRows ?? []).map((r: any) => r.trip_id as string);
      if (callerTripIds.length > 0) {
        // Fetch shared trip members including trip_id for recency lookup.
        const { data: sharedRows } = await sc
          .from("trip_members")
          .select("user_id, trip_id")
          .in("trip_id", callerTripIds).eq("status", "accepted").neq("role", "invited")
          .in("user_id", allMutualIds);

        // Fetch trip dates to anchor the recency computation.
        // Prefer end_date (when travel actually ended) for accuracy — created_at
        // is only when the row was inserted and may be wrong for backfilled trips.
        // Priority: end_date → start_date → created_at (last resort).
        const sharedTripIds = [
          ...new Set((sharedRows ?? []).map((r: any) => r.trip_id as string)),
        ];
        const tripDateMap = new Map<string, number>(); /* trip_id → ms */ const notBegun = new Set<string>(); // nobody has travelled on these yet
        if (sharedTripIds.length > 0) {
          const { data: tripDateRows } = await sc
            .from("trips")
            .select("id, end_date, start_date, created_at")
            .in("id", sharedTripIds);
          for (const t of (tripDateRows ?? [])) {
            const raw =
              (t.end_date as string | null) ??
              (t.start_date as string | null) ??
              (t.created_at as string | null);
            const ts = raw ? new Date(raw).getTime() : NaN;
            if (!isNaN(ts)) tripDateMap.set(t.id as string, ts); if (new Date((t.start_date ?? t.end_date ?? 0) as string).getTime() > nowMs) notBegun.add(t.id as string);
          }
        }

        // For each (mutual, shared-trip) pair compute the recency weight and
        // keep the best score for that mutual across all shared trips.
        for (const r of (sharedRows ?? [])) {
          const mid = (r as any).user_id as string;
          const tripTs = tripDateMap.get((r as any).trip_id as string);
          const daysSince = tripTs !== undefined
            ? (nowMs - tripTs) / (1000 * 60 * 60 * 24)
            : null;
          const weight = daysSince !== null
            ? Math.max(DECAY_BASE, Math.exp(-daysSince / HALF_LIFE_DAYS))
            : DECAY_BASE; // no date available → treat same as non-interacted
          const prev = mutualInteractionWeights.get(mid) ?? 0;
          if (weight > prev) mutualInteractionWeights.set(mid, weight);
          // Recency label threshold: any trip within HALF_LIFE_DAYS (90 days) is
          // considered "recent" regardless of the decay weight at that point.
          // (weight > DECAY_BASE would only fire at ~62 days, not 90.)
          if (daysSince !== null && daysSince <= HALF_LIFE_DAYS && !notBegun.has((r as any).trip_id as string)) {
            recentlyTraveledMutuals.add(mid);
          }
        }
      }
    } catch { /* fail-safe: all mutuals get base decay weight */ }

    // Message threads: a mutual who shares a message thread with the caller
    // is an active connection — give full weight (1.0) regardless of thread age.
    // This runs as a separate try/catch so a thread-lookup failure never
    // degrades the trip-based weights already computed above.
    try {
      const { data: callerThreadRows } = await sc
        .from("message_thread_members")
        .select("thread_id")
        .eq("user_id", user.id);
      const callerThreadIds = (callerThreadRows ?? []).map((r: any) => r.thread_id as string);
      if (callerThreadIds.length > 0) {
        const { data: sharedThreadRows } = await sc
          .from("message_thread_members")
          .select("user_id")
          .in("thread_id", callerThreadIds)
          .in("user_id", allMutualIds);
        for (const r of (sharedThreadRows ?? [])) {
          const mid = (r as any).user_id as string;
          mutualInteractionWeights.set(mid, 1.0);
        }
      }
    } catch { /* fail-safe: proceed without message-thread signal */ }
  }

  // Sum the per-mutual recency-weighted scores for each candidate.
  const decayedMutualScores: Record<string, number> = {};
  for (const [cid, mids] of mutualsByCandidate.entries()) {
    decayedMutualScores[cid] = mids.reduce(
      (sum, mid) => sum + (mutualInteractionWeights.get(mid) ?? DECAY_BASE),
      0,
    );
  }

  // Combined score: interaction-decayed mutual connections are a stronger trust
  // signal than style overlap, so they carry 3× weight.  Equal combined scores
  // preserve the seeded-shuffle order (Array.prototype.sort is stable in V8).
  const MUTUAL_WEIGHT = 3;
  safeIds = validSafeIds
    .sort((a, b) => {
      const scoreB = (decayedMutualScores[b] ?? 0) * MUTUAL_WEIGHT + (interestScores.get(b) ?? 0);
      const scoreA = (decayedMutualScores[a] ?? 0) * MUTUAL_WEIGHT + (interestScores.get(a) ?? 0);
      return scoreB - scoreA;
    })
    .slice(0, 10);

  const profiles = safeIds.map((id) => poolProfileMap.get(id)!);

  // 8. Follower counts for the candidate profiles
  const { data: countRows } = await sc
    .from("user_follows")
    .select("following_id")
    .in("following_id", safeIds);

  const followerCounts: Record<string, number> = {};
  for (const r of (countRows ?? [])) {
    const fid = (r as any).following_id as string;
    followerCounts[fid] = (followerCounts[fid] ?? 0) + 1;
  }

  // 9. Shared trip destinations: "Both going to <city>" when caller and candidate
  //    share an upcoming or active trip destination (same city, or same country
  //    as fallback). This takes priority over all other reason labels.
  const sharedDestinations: Record<string, string> = {};
  try {
    const today = new Date(nowMs).toISOString().slice(0, 10);

    // Fetch caller's upcoming trips with destination details in 2 queries.
    // The inner join on trip_members filters out past memberships without an
    // extra round-trip, so callerCityKeys.size === 0 is a reliable short-circuit.
    const [callerMemberRes, callerOwnedRes] = await Promise.all([
      sc.from("trip_members")
        .select("trip_id, permissions, trips!inner(destination_city, destination_country)")
        .eq("user_id", user.id)
        .in("role", ["owner", "co_host", "member", "viewer"]).eq("status", "accepted")
        .gte("trips.end_date", today),
      sc.from("trips")
        .select("id, destination_city, destination_country")
        .eq("owner_id", user.id)
        .gte("end_date", today),
    ]);

    // Build lookup sets from caller's destinations.
    const callerCityKeys = new Set<string>();
    const callerCountryKeys = new Set<string>();
    const cityDisplayMap = new Map<string, string>(); // lowercase key → display label

    for (const r of (callerMemberRes.data ?? []).filter(isOnTrip)) {
      const t = (r as any).trips as { destination_city: string | null; destination_country: string | null } | null;
      const city = t?.destination_city?.trim();
      const country = t?.destination_country?.trim();
      if (city) { const k = city.toLowerCase(); callerCityKeys.add(k); cityDisplayMap.set(k, city); }
      if (country) callerCountryKeys.add(country.toLowerCase());
    }
    for (const t of (callerOwnedRes.data ?? [])) {
      const city = ((t as any).destination_city as string | null)?.trim();
      const country = ((t as any).destination_country as string | null)?.trim();
      if (city) { const k = city.toLowerCase(); callerCityKeys.add(k); cityDisplayMap.set(k, city); }
      if (country) callerCountryKeys.add(country.toLowerCase());
    }

    if (callerCityKeys.size > 0 || callerCountryKeys.size > 0) {
      // Fetch candidate trips — both owned and joined as member.
      const [candMemberRes, candOwnedRes] = await Promise.all([
        sc.from("trip_members").select("trip_id, user_id, permissions").in("user_id", safeIds).in("role", ["owner", "co_host", "member", "viewer"]).eq("status", "accepted"),
        sc.from("trips").select("id, owner_id").in("owner_id", safeIds).gte("end_date", today),
      ]);

      // Build tripId → [userId] map so one trip can credit multiple candidates.
      const tripToUsers = new Map<string, string[]>();
      for (const r of (candMemberRes.data ?? []).filter(isOnTrip)) {
        const tid = (r as any).trip_id as string;
        const uid = (r as any).user_id as string;
        if (!tripToUsers.has(tid)) tripToUsers.set(tid, []);
        tripToUsers.get(tid)!.push(uid);
      }
      for (const r of (candOwnedRes.data ?? [])) {
        const tid = (r as any).id as string;
        const uid = (r as any).owner_id as string;
        if (!tripToUsers.has(tid)) tripToUsers.set(tid, []);
        if (!tripToUsers.get(tid)!.includes(uid)) tripToUsers.get(tid)!.push(uid);
      }

      if (tripToUsers.size > 0) {
        // Those the caller may know of, each with the people it may be said of:
        // the trip's own page decides, then what its organizer and the person
        // show on their profile. The city is null when that page keeps it back;
        // the country may still be the same then.
        const candTrips = await comingTripsTold(sc, user.id, tripToUsers, today);

        for (const trip of candTrips) {
          const city = trip.city?.trim();
          const country = trip.country?.trim();
          const people = trip.people;

          let label: string | null = null;
          if (city && callerCityKeys.has(city.toLowerCase())) {
            label = `Both going to ${cityDisplayMap.get(city.toLowerCase()) ?? city}`;
          } else if (country && callerCountryKeys.has(country.toLowerCase())) {
            label = `Both going to ${country}`;
          }

          if (label) {
            for (const uid of people) {
              // First match wins — keeps one label per candidate.
              if (!sharedDestinations[uid]) sharedDestinations[uid] = label;
            }
          }
        }
      }
    }
  } catch { /* fail-safe: skip shared destinations, fall through to other reasons */ }

  // Which candidates follow the caller back (primary path)
  const followerSet = new Set(followerIds);

  // Re-order profiles to match the (possibly shuffled) safeIds order
  const profileById = new Map((profiles ?? []).map((p: any) => [p.id as string, p]));
  // Universal display-name rule: suggestions show @handle unless opted in.
  const allowedSuggestionNames = await nameVisibilitySet(sc, safeIds);

  // Pending follow-requests: fetch once for the whole batch so we can surface
  // "Requested" state on private-account suggestion cards without an extra
  // round-trip per row.
  let pendingSuggestionRequestSet = new Set<string>();
  if (safeIds.length > 0) {
    try {
      const { data: pendingRows } = await sc
        .from("friend_requests")
        .select("recipient_id")
        .eq("requester_id", user.id)
        .eq("status", "pending")
        .in("recipient_id", safeIds);
      for (const r of (pendingRows ?? [])) {
        pendingSuggestionRequestSet.add((r as any).recipient_id as string);
      }
    } catch { /* fail-safe: no pending state shown */ }
  }

  const users = safeIds
    .map((id) => profileById.get(id))
    .filter(Boolean)
    .map((p: any) => {
      const mc = mutualCounts[p.id as string] ?? 0;
      const sharedDest = sharedDestinations[p.id as string] ?? null;
      let reason: string | null = null;
      const follows = followerSet.has(p.id as string);
      if (sharedDest && follows) {
        reason = `Follows you · ${sharedDest}`; // both signals: combined label
      } else if (sharedDest) {
        reason = sharedDest;
      } else if (follows) {
        reason = "Follows you";
      } else if (mc > 0) {
        const mutualLabel = mc === 1 ? "1 mutual connection" : `${mc} mutual connections`;
        const hasRecentTrip = (mutualsByCandidate.get(p.id as string) ?? []).some(
          (mid) => recentlyTraveledMutuals.has(mid),
        );
        reason = hasRecentTrip ? `${mutualLabel} · Traveled together recently` : mutualLabel;
      } else if ((interestScores.get(p.id as string) ?? 0) > 0) {
        reason = "Shares your travel style";
      }
      // Private accounts the viewer hasn't followed yet get a locked preview:
      // no avatar, no display name. This matches the locked-preview pattern used
      // in /api/discovery/search and /api/users/search so a private profile is
      // consistently discoverable everywhere or nowhere.
      const isPrivate = (p.is_private as boolean) ?? false;
      return {
        id: p.id,
        displayName: (!isPrivate && allowedSuggestionNames.has(p.id as string))
          ? ((p.name as string | null) ?? null)
          : null,
        username: (p.handle as string | null) ?? null,
        avatarUrl: isPrivate ? null : ((p.avatar_url as string | null) ?? null),
        followerCount: isPrivate ? null : (followerCounts[p.id as string] ?? 0),
        isFollowing: false,
        isPrivate,
        friendRequestPending: pendingSuggestionRequestSet.has(p.id as string),
        mutualCount: mc,
        reason: isPrivate || p.passport_visibility === "private" ? null : reason,
        verified: (p.verified as boolean) ?? false,
        isOfficial: (p.is_official as boolean) ?? false,
      };
    });

  // Record served IDs so the next fallback request excludes them.
  const servedIds = users.map((u: any) => u.id as string);
  if (servedIds.length > 0) markAsSeen(user.id, servedIds);
  const badges = await readVerifiedBadges(sc, servedIds);
  res.status(200).json({ users: users.map((traveler) => ({ ...traveler, ...identityBadgeField(badges, traveler.id) })) });
});

/* ===========================================================================
 * getSharedDestinationReason  — shared helper
 * ===========================================================================
 * Returns "Both going to <city/country>" if the caller has a trip to where one of
 * the target's goes that they may know of (comingTripsTold), null otherwise.
 */
async function getSharedDestinationReason(
  sc: any,
  callerId: string,
  targetId: string,
): Promise<string | null> {
  try {
    const today = new Date().toISOString().slice(0, 10);

    const [callerMemberRes, callerOwnedRes] = await Promise.all([
      sc.from("trip_members")
        .select("trip_id, permissions, trips!inner(destination_city, destination_country)")
        .eq("user_id", callerId)
        .in("role", ["owner", "co_host", "member", "viewer"]).eq("status", "accepted")
        .gte("trips.end_date", today),
      sc.from("trips")
        .select("id, destination_city, destination_country")
        .eq("owner_id", callerId)
        .gte("end_date", today),
    ]);

    const callerCityKeys = new Set<string>();
    const callerCountryKeys = new Set<string>();
    const cityDisplayMap = new Map<string, string>();

    for (const r of (callerMemberRes.data ?? []).filter(isOnTrip)) {
      const t = (r as any).trips as { destination_city: string | null; destination_country: string | null } | null;
      const city = t?.destination_city?.trim();
      const country = t?.destination_country?.trim();
      if (city) { const k = city.toLowerCase(); callerCityKeys.add(k); cityDisplayMap.set(k, city); }
      if (country) callerCountryKeys.add(country.toLowerCase());
    }
    for (const t of (callerOwnedRes.data ?? [])) {
      const city = ((t as any).destination_city as string | null)?.trim();
      const country = ((t as any).destination_country as string | null)?.trim();
      if (city) { const k = city.toLowerCase(); callerCityKeys.add(k); cityDisplayMap.set(k, city); }
      if (country) callerCountryKeys.add(country.toLowerCase());
    }

    if (callerCityKeys.size === 0 && callerCountryKeys.size === 0) return null;

    const [targetMemberRes, targetOwnedRes] = await Promise.all([
      sc.from("trip_members")
        .select("trip_id, permissions")
        .eq("user_id", targetId)
        .in("role", ["owner", "co_host", "member", "viewer"]).eq("status", "accepted"),
      sc.from("trips")
        .select("id")
        .eq("owner_id", targetId)
        .gte("end_date", today),
    ]);

    const theirs = new Map<string, string[]>(); // the trips they are on, and those they organize
    for (const r of (targetMemberRes.data ?? []).filter(isOnTrip)) {
      theirs.set((r as any).trip_id as string, [targetId]);
    }
    for (const t of (targetOwnedRes.data ?? [])) {
      theirs.set((t as any).id as string, [targetId]);
    }
    for (const trip of await comingTripsTold(sc, callerId, theirs, today)) {
      if (!trip.people.includes(targetId)) continue;
      const city = trip.city?.trim();
      const country = trip.country?.trim();
      if (city && callerCityKeys.has(city.toLowerCase())) return `Both going to ${cityDisplayMap.get(city.toLowerCase()) ?? city}`;
      if (country && callerCountryKeys.has(country.toLowerCase())) return `Both going to ${country}`;
    }
    return null;
  } catch { return null; }
}

/* ===========================================================================
 * GET /users/:userId  — public profile for Passport page
 * ===========================================================================
 * Returns safe public fields + follower/following counts + isFollowing state.
 * Auth optional: unauthenticated callers get counts but isFollowing=false.
 * Never returns private posts, trips, circle memberships, or location data.
 */
const PUBLIC_PASSPORT_FIELDS =
  "id, handle, name, avatar_url, bio, home_city, home_country, current_city, travel_style, interests, verified, verification_status, verified_at, open_to_meet, is_private, passport_visibility, created_at, spoken_languages, default_language, travel_styles, travel_pace, budget_style, travel_group_style, looking_for, comfort_level, availability_tags, planning_style, account_status, is_official";

/** Build the public passport JSON payload from a profile row + context. */
/**
 * Load the two location opt-outs for a target. The opt-out model is show-by-
 * default, so an absent settings row shows; but a READ ERROR fails CLOSED (hide),
 * since these guard the known location-after-opt-out privacy class.
 */
async function loadLocationVisibility(
  sc: any,
  targetId: string,
): Promise<{ showCurrentCity: boolean; showHomeCountry: boolean }> {
  const { data, error } = await sc
    .from("profile_privacy_settings")
    .select("show_current_city, show_home_country")
    .eq("user_id", targetId)
    .maybeSingle();
  if (error) return { showCurrentCity: false, showHomeCountry: false };
  return {
    showCurrentCity: (data as any)?.show_current_city !== false,
    showHomeCountry: (data as any)?.show_home_country !== false,
  };
}

/**
 * Does an ACCEPTED friendship exist between the two users? user_friendships is
 * keyed by the sorted (user_a, user_b) pair. A private profile is
 * approval-required: only a friendship unlocks it — a raw user_follows edge does
 * NOT (audit PRIV-2 / SEC-01). Fail-closed: a lookup error returns false.
 */
async function areFriends(sc: any, a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  const ua = a < b ? a : b;
  const ub = a < b ? b : a;
  const { data, error } = await sc
    .from("user_friendships")
    .select("user_a")
    .eq("user_a", ua)
    .eq("user_b", ub)
    .maybeSingle();
  if (error) return false;
  return Boolean(data);
}

function buildPassportResponse(
  p: any,
  followersCount: number,
  followingCount: number,
  isFollowing: boolean,
  isOwnProfile: boolean,
  reason: string | null,
  allowRealName = false,
  locVis: { showCurrentCity: boolean; showHomeCountry: boolean } = { showCurrentCity: true, showHomeCountry: true },
  // Whether the viewer has APPROVED access to a private profile. A private
  // profile is approval-required, so this is an accepted friendship — NOT a raw
  // follow edge. Defaults false (fail-closed) so a caller that omits it redacts.
  hasApprovedAccess = false,
): object {
  // Universal display-name rule: name only for the owner or opted-in subjects.
  const nameOk = isOwnProfile || allowRealName;
  // passport_visibility='private' makes the account private independent of the
  // is_private flag — mirror resolveProfileVisibility (lib/profileVisibility.ts).
  const isPrivate = (p.is_private ?? false) || p.passport_visibility === "private";
  // Private profile viewed by a non-approved non-owner: redact rich fields.
  // Gate on an accepted friendship, NOT isFollowing — a raw user_follows edge is
  // unapproved (POST /follow inserts it with no owner consent), so a follower of
  // a since-gone-private account must not read its rich passport (audit PRIV-2 /
  // SEC-01). Locked-preview contract: no avatar, no counts, no shared reason.
  if (isPrivate && !isOwnProfile && !hasApprovedAccess) {
    return {
      id: p.id,
      handle: p.handle,
      name: nameOk ? p.name : null,
      avatarUrl: null,
      isPrivate: true,
      isOwnProfile,
      followersCount: null,
      followingCount: null,
      isFollowing,
      reason: null,
      memberSince: p.created_at,
      isOfficial: (p.is_official as boolean) ?? false,
    };
  }
  return {
    id: p.id,
    handle: p.handle,
    name: nameOk ? p.name : null,
    avatarUrl: p.avatar_url ?? null,
    bio: p.bio ?? null,
    homeCity: p.home_city ?? null,
    // Location opt-outs (show_home_country / show_current_city). Owner always
    // sees their own; a non-owner (incl. an anonymous caller — these routes have
    // optional auth) gets null when the subject opted out. Was returned
    // unconditionally — the known location-after-opt-out leak (audit LOC-1).
    homeCountry: (isOwnProfile || locVis.showHomeCountry) ? (p.home_country ?? null) : null,
    currentCity: (isOwnProfile || locVis.showCurrentCity) ? (p.current_city ?? null) : null,
    travelStyle: p.travel_style ?? null,
    interests: p.interests ?? [],
    verified: p.verified ?? false,
    verificationStatus: p.verification_status ?? "unverified",
    verifiedAt: p.verified_at ?? null,
    openToMeet: p.open_to_meet ?? false,
    isPrivate,
    memberSince: p.created_at,
    followersCount,
    followingCount,
    isFollowing,
    isOwnProfile,
    reason,
    spokenLanguages: p.spoken_languages ?? [],
    defaultLanguage: p.default_language ?? null,
    travelStyles: p.travel_styles ?? [],
    travelPace: p.travel_pace ?? null,
    budgetStyle: p.budget_style ?? null,
    travelGroupStyle: p.travel_group_style ?? [],
    lookingFor: p.looking_for ?? [],
    comfortLevel: p.comfort_level ?? null,
    availabilityTags: p.availability_tags ?? [],
    planningStyle: p.planning_style ?? null,
    isOfficial: (p.is_official as boolean) ?? false,
  };
}

router.get("/users/:userId", async (req, res) => {
  const target = req.params.userId;
  if (!isUuid(target)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  // Auth is optional — extract token manually, fall back gracefully.
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

  // We always need a service client for DB reads. Use the global one directly.
  const { getServiceClient } = await import("../lib/supabase");
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Resolve caller identity (best-effort; null if unauthenticated or token invalid).
  let callerId: string | null = null;
  if (token) {
    // optionalUserFromToken, not a bare auth.getUser, which skipped the ban gate: a banned token kept its caller standing.
    callerId = (await optionalUserFromToken(sc as any, token, { log: req.log }))?.id ?? null;
  }

  const isOwnProfile = callerId === target;
  const needBlockCheck = !!callerId && !isOwnProfile;

  // Fetch profile + counts + blocks in one parallel sweep.
  const [profileRes, followersRes, followingRes, callerBlockedTargetRes, targetBlockedCallerRes] =
    await Promise.all([
      sc.from("profiles").select(PUBLIC_PASSPORT_FIELDS).eq("id", target).maybeSingle(),
      sc.from("user_follows").select("*", { count: "exact", head: true }).eq("following_id", target),
      sc.from("user_follows").select("*", { count: "exact", head: true }).eq("follower_id", target),
      // census-telegraph T220: both block slots come from ONE shared pair read —
      // readPairDirections, one `.eq().eq().limit(1)` read per direction (these
      // were two head counts) — mapped onto the `{ count, error }` pair the gate
      // below reads, so nothing below moved. The reader answers EVERY failure (a
      // returned error, a thrown read, an answer that is not a row list) as
      // unreadable, and each now takes the gate's 503; a head count that came back
      // with no count and no error used to read as "not blocked" (`?? 0`).
      ...passportBlockSlots(sc, callerId, target, needBlockCheck),
    ]);

  if (profileRes.error || !profileRes.data) {
    sendError(res, "not_found", "User not found");
    return;
  }

  const p = profileRes.data as any;

  // Guard: deleted / banned / suspended accounts return an unavailable sentinel.
  const acctStatus = (p.account_status ?? "active") as string;
  if (acctStatus === "deleted" || acctStatus === "banned" || acctStatus === "suspended") {
    res.status(404).json({ unavailable: true, reason: "deleted" });
    return;
  }
  // Deactivated is also unavailable unless it is the owner checking their own profile.
  if (acctStatus === "deactivated" && !isOwnProfile) {
    res.status(404).json({ unavailable: true, reason: "deleted" });
    return;
  }

  // A ban or suspension is a `user_account_states` row (the one moderation state,
  // lib/accountStateGate.ts). The guard above compares `profiles.account_status`
  // to 'banned' / 'suspended' — values its CHECK constraint cannot hold — so it
  // never fired, and a banned user's passport was served to everyone. The target
  // is read through the gate's own read path: in force → the same unavailable
  // sentinel; unreadable → 503, never "this profile exists and is fine".
  const targetState = await resolveAccountRestriction(sc as any, target);
  if (targetState.state === "unavailable") {
    req.log?.error?.({ target, reason: targetState.reason }, "users passport: target account state unreadable — refusing");
    sendError(res, "degraded_unavailable", "Could not verify this account's status. Please try again.");
    return;
  }
  if (targetState.restriction.kind !== "none") {
    res.status(404).json({ unavailable: true, reason: "deleted" });
    return;
  }

  // ── THE BLOCK GATE MUST NOT BE ANSWERED BY A READ THAT FAILED ──────────────
  // `blocks` is an EXCLUSION table: a row means DENY, so "no row" means ALLOW.
  // These two reads are `{ count: "exact", head: true }` and supabase-js
  // RESOLVES on a database error rather than throwing -- a failed count comes
  // back as `{ count: null, error }`. `.error` was never bound, so
  // `(res.count ?? 0) > 0` turned an unreadable `blocks` table into `false` on
  // BOTH directions and the handler fell straight through to serving the full
  // passport. A person who had blocked this caller had their profile, home
  // city, travel styles, follower counts and shared-destination reason handed
  // over because the database blinked. That is fail-open by construction, and
  // it is the exact shape lib/blockGuard.ts was written to stamp out (this call
  // site cannot use `isBlockedBetween` because it needs the DIRECTION to decide
  // between `isBlocker: true` and `isBlocker: false`).
  //
  // There is no honest answer available from a failed read. "Not blocked" may be
  // untrue and leaks a profile; "blocked" would be a fabrication that hides a
  // profile nobody hid. So the endpoint reports that it could not tell, with the
  // same posture GET /users/:userId/block-status already takes (routes/blocks.ts)
  // and the retryable 503 code reserved for "the check could not be performed".
  if ((callerBlockedTargetRes as any).error || (targetBlockedCallerRes as any).error) {
    req.log?.error?.(
      {
        err: (callerBlockedTargetRes as any).error ?? (targetBlockedCallerRes as any).error,
        callerId,
        target,
      },
      "profile fetch: block-state read FAILED -- refusing to serve a profile rather than " +
        "reporting 'not blocked' from a read that did not answer",
    );
    sendError(res, "degraded_unavailable", "This profile is temporarily unavailable. Please try again.");
    return;
  }

  // Guard: blocks. Caller blocked target → they can still see the stub (to unblock).
  //         Target blocked caller → profile is fully hidden (reason only).
  const callerBlockedTarget = ((callerBlockedTargetRes as any).count ?? 0) > 0;
  const targetBlockedCaller = ((targetBlockedCallerRes as any).count ?? 0) > 0;
  if (targetBlockedCaller) {
    res.status(200).json({ unavailable: true, reason: "blocked", isBlocker: false });
    return;
  }
  if (callerBlockedTarget) {
    res.status(200).json({ unavailable: true, reason: "blocked", isBlocker: true });
    return;
  }

  // Is the authenticated caller already following this user? Also fetch match reason.
  let isFollowing = false;
  let reason: string | null = null;
  if (callerId && !isOwnProfile) {
    // A private target must not leak a shared-destination reason (locked
    // preview). passport_visibility='private' counts as private too.
    const targetIsPrivate = (p.is_private ?? false) || p.passport_visibility === "private";
    const [edgeRes, reasonResult] = await Promise.all([
      sc.from("user_follows").select("follower_id")
        .eq("follower_id", callerId).eq("following_id", target).maybeSingle(),
      targetIsPrivate ? Promise.resolve(null) : getSharedDestinationReason(sc, callerId, target),
    ]);
    isFollowing = Boolean(edgeRes.data);
    reason = reasonResult;
  }

  // A private profile is approval-required: only an accepted friendship unlocks
  // the rich passport (a raw follow does not — audit PRIV-2).
  const targetPrivate = (p.is_private ?? false) || p.passport_visibility === "private";
  const [allowRealName, locVis, hasApprovedAccess] = await Promise.all([
    nameVisibleFor(sc, target),
    loadLocationVisibility(sc, target),
    (callerId && !isOwnProfile && targetPrivate) ? areFriends(sc, callerId, target) : Promise.resolve(false),
  ]);
  res.status(200).json(
    buildPassportResponse(!isOwnProfile && (await ownerAvailabilityWithheld(target, sc as any)) ? { ...p, open_to_meet: false } : p, followersRes.count ?? 0, followingRes.count ?? 0, isFollowing, isOwnProfile, reason, allowRealName, locVis, hasApprovedAccess), // lead ruling P-T1a: an invisible owner's open_to_meet reaches no other viewer, anonymous included; unreadable withholds
  );
});

/* ===========================================================================
 * GET /users/by-handle/:handle  — look up a public profile by handle
 * ===========================================================================
 * Same response shape as GET /users/:userId. Handle lookup is case-insensitive.
 * Used by the profile page which routes by handle, not UUID.
 */
router.get("/users/by-handle/:handle", async (req, res) => {
  const handle = req.params.handle?.toLowerCase().trim();
  if (!handle) { sendError(res, "invalid_payload", "handle is required"); return; }

  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

  const { getServiceClient } = await import("../lib/supabase");
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  let callerId: string | null = null;
  if (token) {
    // optionalUserFromToken, not a bare auth.getUser, which skipped the ban gate: a banned token kept its caller standing.
    callerId = (await optionalUserFromToken(sc as any, token, { log: req.log }))?.id ?? null;
  }

  const profileRes = await sc
    .from("profiles")
    .select(PUBLIC_PASSPORT_FIELDS)
    .ilike("handle", handle)
    .maybeSingle();

  if (profileRes.error || !profileRes.data) {
    sendError(res, "not_found", "User not found");
    return;
  }

  const p = profileRes.data as any;
  const target = p.id as string;
  const isOwnProfile = callerId === target;
  const needBlockCheck = !!callerId && !isOwnProfile;

  // Guard: deleted / banned / suspended accounts return an unavailable sentinel.
  const acctStatus = (p.account_status ?? "active") as string;
  if (acctStatus === "deleted" || acctStatus === "banned" || acctStatus === "suspended") {
    res.status(404).json({ unavailable: true, reason: "deleted" });
    return;
  }
  if (acctStatus === "deactivated" && !isOwnProfile) {
    res.status(404).json({ unavailable: true, reason: "deleted" });
    return;
  }

  // A ban or suspension is a `user_account_states` row (the one moderation state,
  // lib/accountStateGate.ts). The guard above compares `profiles.account_status`
  // to 'banned' / 'suspended' — values its CHECK constraint cannot hold — so it
  // never fired, and a banned user's passport was served to everyone. The target
  // is read through the gate's own read path: in force → the same unavailable
  // sentinel; unreadable → 503, never "this profile exists and is fine".
  const targetState = await resolveAccountRestriction(sc as any, target);
  if (targetState.state === "unavailable") {
    req.log?.error?.({ target, reason: targetState.reason }, "users passport: target account state unreadable — refusing");
    sendError(res, "degraded_unavailable", "Could not verify this account's status. Please try again.");
    return;
  }
  if (targetState.restriction.kind !== "none") {
    res.status(404).json({ unavailable: true, reason: "deleted" });
    return;
  }

  const [followersRes, followingRes, callerBlockedTargetRes, targetBlockedCallerRes] =
    await Promise.all([
      sc.from("user_follows").select("*", { count: "exact", head: true }).eq("following_id", target),
      sc.from("user_follows").select("*", { count: "exact", head: true }).eq("follower_id", target),
      // census-telegraph T220: the same shared pair read and the same mapping as
      // GET /users/:userId above (passportBlockSlots, at the foot of this file):
      // caller→target then target→caller, `{ count, error }` each, and an
      // unreadable read — a returned error, a thrown read, an answer that is
      // not a row list — is the error the gate below refuses on with a 503,
      // never `count ?? 0`. Without a caller, or on one's own profile, both
      // slots are `{ count: 0, error: null }` and nothing is read.
      ...passportBlockSlots(sc, callerId, target, needBlockCheck),
    ]);

  // ── THE BLOCK GATE MUST NOT BE ANSWERED BY A READ THAT FAILED ──────────────
  // `blocks` is an EXCLUSION table: a row means DENY, so "no row" means ALLOW.
  // These two reads are `{ count: "exact", head: true }` and supabase-js
  // RESOLVES on a database error rather than throwing -- a failed count comes
  // back as `{ count: null, error }`. `.error` was never bound, so
  // `(res.count ?? 0) > 0` turned an unreadable `blocks` table into `false` on
  // BOTH directions and the handler fell straight through to serving the full
  // passport. A person who had blocked this caller had their profile, home
  // city, travel styles, follower counts and shared-destination reason handed
  // over because the database blinked. That is fail-open by construction, and
  // it is the exact shape lib/blockGuard.ts was written to stamp out (this call
  // site cannot use `isBlockedBetween` because it needs the DIRECTION to decide
  // between `isBlocker: true` and `isBlocker: false`).
  //
  // There is no honest answer available from a failed read. "Not blocked" may be
  // untrue and leaks a profile; "blocked" would be a fabrication that hides a
  // profile nobody hid. So the endpoint reports that it could not tell, with the
  // same posture GET /users/:userId/block-status already takes (routes/blocks.ts)
  // and the retryable 503 code reserved for "the check could not be performed".
  if ((callerBlockedTargetRes as any).error || (targetBlockedCallerRes as any).error) {
    req.log?.error?.(
      {
        err: (callerBlockedTargetRes as any).error ?? (targetBlockedCallerRes as any).error,
        callerId,
        target,
      },
      "profile fetch: block-state read FAILED -- refusing to serve a profile rather than " +
        "reporting 'not blocked' from a read that did not answer",
    );
    sendError(res, "degraded_unavailable", "This profile is temporarily unavailable. Please try again.");
    return;
  }

  // Guard: blocks. Same read, same refusal, same reason as GET /users/:userId --
  // this handler is the by-handle twin and carried an identical copy of the bug.
  const callerBlockedTarget = ((callerBlockedTargetRes as any).count ?? 0) > 0;
  const targetBlockedCaller = ((targetBlockedCallerRes as any).count ?? 0) > 0;
  if (targetBlockedCaller) {
    res.status(200).json({ unavailable: true, reason: "blocked", isBlocker: false });
    return;
  }
  if (callerBlockedTarget) {
    res.status(200).json({ unavailable: true, reason: "blocked", isBlocker: true });
    return;
  }

  let isFollowing = false;
  let reason: string | null = null;
  if (callerId && !isOwnProfile) {
    // A private target must not leak a shared-destination reason (locked
    // preview). passport_visibility='private' counts as private too.
    const targetIsPrivate = (p.is_private ?? false) || p.passport_visibility === "private";
    const [edgeRes, reasonResult] = await Promise.all([
      sc.from("user_follows").select("follower_id")
        .eq("follower_id", callerId).eq("following_id", target).maybeSingle(),
      targetIsPrivate ? Promise.resolve(null) : getSharedDestinationReason(sc, callerId, target),
    ]);
    isFollowing = Boolean(edgeRes.data);
    reason = reasonResult;
  }

  // A private profile is approval-required: only an accepted friendship unlocks
  // the rich passport (a raw follow does not — audit PRIV-2).
  const targetPrivate = (p.is_private ?? false) || p.passport_visibility === "private";
  const [allowRealName, locVis, hasApprovedAccess] = await Promise.all([
    nameVisibleFor(sc, target),
    loadLocationVisibility(sc, target),
    (callerId && !isOwnProfile && targetPrivate) ? areFriends(sc, callerId, target) : Promise.resolve(false),
  ]);
  res.status(200).json(
    buildPassportResponse(!isOwnProfile && (await ownerAvailabilityWithheld(target, sc as any)) ? { ...p, open_to_meet: false } : p, followersRes.count ?? 0, followingRes.count ?? 0, isFollowing, isOwnProfile, reason, allowRealName, locVis, hasApprovedAccess), // lead ruling P-T1a: an invisible owner's open_to_meet reaches no other viewer, anonymous included; unreadable withholds
  );
});

export default router;
import { readVerifiedBadges, identityBadgeField } from "../services/identityVerification/verifiedBadges.js"; import { travelStylesInUse } from "../lib/compassChoices.js"; import { choicesForRecommendations, keepRecommendations } from "../lib/recommendationChoices.js";

/**
 * census-telegraph T220: the passport's two block slots — caller blocked
 * target, target blocked caller — from ONE shared pair read. `readPairDirections`
 * answers both directions; each slot is mapped onto the `{ count, error }` shape
 * the block gate reads (a row is a count of 1). Unreadable → both slots carry
 * the error, so the gate's 503 fires exactly as it does for a returned error.
 * No check needed (anonymous, or one's own profile) → the same
 * `{ count: 0, error: null }` the handlers resolved before, and no read.
 */
type PassportBlockSlot = { count: number | null; error: { message: string } | null };
function passportBlockSlots(sc: any, callerId: string | null, target: string, need: boolean): [Promise<PassportBlockSlot>, Promise<PassportBlockSlot>] {
  if (!need || !callerId) return [Promise.resolve({ count: 0, error: null }), Promise.resolve({ count: 0, error: null })];
  const pair = readPairDirections(sc, callerId, target);
  const slot = (dir: "aBlockedB" | "bBlockedA") => pair.then((p): PassportBlockSlot => (p.ok ? { count: p[dir] ? 1 : 0, error: null } : { count: null, error: { message: p.reason } }));
  return [slot("aBlockedB"), slot("bBlockedA")];
}

/** A place on a trip as it counts now: not the mere record of one that is over. */
const isOnTrip = (row: { permissions?: unknown }): boolean => retainedAccessOf(row) !== "retained_record_only";

/**
 * Takes out of the matches of a search filter who hides what was asked for: a match would tell it. The home town goes
 * with the home country, as in the Passport (PassportProjectionService). False: the choices could not be read.
 */
async function dropHiddenMatches(sc: any, rows: any[], byHome: boolean): Promise<boolean> {
  if (rows.length === 0) return true;
  const { data, error } = await sc.from("profile_privacy_settings").select("user_id, profile_visibility, show_home_country").in("user_id", rows.map((p) => p.id));
  if (error || !Array.isArray(data)) return false;
  const hidden = new Set(data.filter((r) => (r.profile_visibility ?? "public") !== "public" || (byHome && r.show_home_country === false)).map((r) => r.user_id));
  rows.splice(0, rows.length, ...rows.filter((p) => !hidden.has(p.id)));
  return true;
}
