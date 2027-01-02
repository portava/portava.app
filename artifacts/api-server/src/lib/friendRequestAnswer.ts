/**
 * What becomes of a friend request is decided in one place: friend_request_decide (migration 4469). It holds the pair, so
 * that a second tap, the other person's own request, an answer or a block that arrives at the same moment is seen, and it
 * stores the request and the friendship together or not at all. Every accept, decline and withdrawal
 * (routes/friends.ts, routes/requests.ts) and every request, also the one that follows from following a private profile
 * (routes/friends.ts, routes/follows.ts), goes through here.
 *
 * A request is answered once: what comes later changes nothing and is told what is stored. `changed` is true for the one
 * call that made the difference, and only that one tells the other person. A reply that is lost on its way is looked up
 * (afterLostReply): what is stored is told as if it had arrived.
 */
import type { Request, Response } from "express";
import { replyLost } from "../services/rentBuddy/ChangeRequests.js";
import { sendError } from "./http.js";

export type FriendRequestAction = "ask" | "accept" | "decline" | "cancel";
export interface FriendDecision {
  result: "pending" | "friends" | "declined" | "cancelled" | "answered" | "blocked" | "paused" | "not_found";
  changed: boolean;
  /** The number of the request this is about. */
  request?: string;
  /** With `answered`: what is stored. */
  status?: string;
  /** With a changed `pending`: a first request, one after a decline or a withdrawal, or one after a friendship that ended. */
  how?: "created" | "again" | "anew";
  /** With `declined`: the person who asked waits a day before they can ask again. False when that could not be stored. */
  paused?: boolean;
  /** With a change: when it was stored, by the clock of the database. The notice about it is sent once after this moment. */
  at?: string;
}
/** `unknown`: the reply is lost and nothing could be looked up, so it may or may not be stored. Otherwise nothing is. */
export interface DecisionError { message: string; code?: string; unknown?: true }
/** The caller's own request as it was read before it was asked whether they may ask; null when there was none. */
export interface SeenRequest { status: string; updated_at?: string | null }

export async function decideFriendRequest(
  sc: any,
  actorId: string,
  otherId: string,
  action: FriendRequestAction,
  about: { requestId?: string; seen?: SeenRequest | null } = {},
): Promise<{ decision: FriendDecision; error: null } | { decision: null; error: DecisionError }> {
  const decide = () => sc.rpc("friend_request_decide", {
    p_actor: actorId,
    p_other: otherId,
    p_action: action,
    p_request: about.requestId ?? null,
    p_seen_status: about.seen?.status ?? null,
    p_seen_at: about.seen?.updated_at ?? null,
  });
  let { data, error } = await decide();
  if (replyLost(error) || (!error && !data?.result)) { // the function always says something: an empty reply is lost as well
    const lookUp = () => afterLostReply(sc, actorId, otherId, action, about);
    let found = await lookUp();
    if (found === "not stored") {
      // Or not yet. Deciding again waits for the first one, and changes nothing that it has changed.
      ({ data, error } = await decide());
      if (error || !data?.changed) found = await lookUp();
    }
    if (typeof found === "object") return { decision: found, error: null };
    if (error) return { decision: null, error: { ...error, unknown: true } };
  }
  if (error) return { decision: null, error };
  if (typeof data?.result !== "string") return { decision: null, error: { message: "friend_request_decide gave no answer", unknown: true } };
  return { decision: data as FriendDecision, error: null };
}

/**
 * What this call has stored, read from the rows. A second tap that stored the same reads the same here: both notices name
 * the moment of the change, and the second one is not written.
 */
async function afterLostReply(sc: any, actorId: string, otherId: string, action: FriendRequestAction, about: { requestId?: string; seen?: SeenRequest | null }): Promise<FriendDecision | "not stored" | "unreadable"> {
  const [a, b] = actorId < otherId ? [actorId, otherId] : [otherId, actorId];
  // The requests first: what is stored together with an answer that is seen here is seen by the reads after it.
  const asked = await sc.from("friend_requests").select("id, requester_id, status, created_at, responded_at, updated_at").in("requester_id", [a, b]).in("recipient_id", [a, b]);
  if (asked.error || !Array.isArray(asked.data)) return "unreadable";
  const [friendship, pause] = await Promise.all([
    sc.from("user_friendships").select("created_at, accepted_request_id").eq("user_a", a).eq("user_b", b).maybeSingle(),
    sc.from("user_interaction_cooldowns").select("expires_at").eq("user_id", otherId).eq("target_user_id", actorId).eq("cooldown_type", "friend_request").maybeSingle(),
  ]);
  if (friendship.error || pause.error) return "unreadable";
  const mine = asked.data.find((r: any) => r.requester_id === actorId), theirs = asked.data.find((r: any) => r.requester_id === otherId);
  if (action === "ask" && !friendship.data) {
    if (!mine || (mine.status === about.seen?.status && (mine.updated_at ?? null) === (about.seen?.updated_at ?? null))) return "not stored";
    if (mine.status !== "pending") return { result: "answered", changed: false, request: mine.id, status: mine.status };
    const how = !about.seen ? "created" : mine.created_at === mine.updated_at ? "anew" : "again";
    return { result: "pending", changed: true, request: mine.id, how, at: mine.updated_at ?? mine.created_at };
  }
  // The request that is answered: with `ask` the one of the other person, if it is what made them friends.
  const r = action === "cancel" ? mine : theirs;
  if (action === "ask") {
    if (r?.id !== friendship.data.accepted_request_id) return { result: "friends", changed: false, request: mine?.id ?? r?.id };
  } else if (r?.id !== about.requestId) return "not stored";
  if (!r || r.status === "pending") return "not stored";
  if (r.status === "accepted" && friendship.data && (action === "ask" || action === "accept")) {
    // A friendship that was there before keeps its own date. That is no news.
    const changed = friendship.data.accepted_request_id === r.id && friendship.data.created_at === r.responded_at;
    return { result: "friends", changed, request: r.id, at: r.responded_at };
  }
  if (action === "decline" && r.status === "declined") {
    return { result: "declined", changed: true, request: r.id, paused: !!pause.data && (pause.data.expires_at === null || Date.parse(pause.data.expires_at) > Date.now()) };
  }
  if (action === "cancel" && r.status === "cancelled") return { result: "cancelled", changed: true, request: r.id };
  return { result: "answered", changed: false, request: r.id, status: r.status };
}

/** No decision: the log and the answer say that nothing is stored only when that is known. */
export function refuseUndecided(req: Request, res: Response, error: DecisionError, about: { action: FriendRequestAction; requestId?: string; recipientId?: string }): void {
  if (!error.unknown) {
    req.log.error({ err: error, ...about }, "friend request could not be decided — nothing stored");
    sendError(res, "db_error", error.message);
    return;
  }
  req.log.error({ err: error, ...about }, "friend request: the reply of the database is lost — it may or may not be stored");
  sendError(res, "degraded_unavailable", "We did not get an answer, so this may or may not have been saved. Please check, and try again if it was not.");
}

/** An accept, decline or withdrawal that changed nothing: the request was answered before, is gone, or a block came in. */
export function refuseFriendAnswer(res: Response, decision: FriendDecision, action: Exclude<FriendRequestAction, "ask">): void {
  if (decision.result === "answered") sendError(res, "invalid_payload", `Request is already ${decision.status}`);
  else if (decision.result === "blocked") sendError(res, "forbidden", `Cannot ${action} this friend request`);
  else sendError(res, "not_found", "Friend request not found");
}

/** The status that an answer leaves behind. */
const LEAVES = { accept: "accepted", decline: "declined", cancel: "cancelled" } as const;

/**
 * The same tap twice at once: the request was open when this one read it, and is answered now. Read again, unless it is
 * known what is stored (`status`).
 */
export async function answeredMeanwhile(sc: any, r: { id: string; requester_id: string; recipient_id: string }, actorId: string, action: Exclude<FriendRequestAction, "ask">, status?: string | null): Promise<{ paused: boolean } | null> {
  const now = status ?? (await sc.from("friend_requests").select("status").eq("id", r.id).maybeSingle()).data?.status;
  return now ? sameAnswerAgain(sc, { ...r, status: now }, actorId, action) : null;
}

/**
 * The same answer again, a second tap or a retry after a lost reply: what it asks for is stored, so it is told as the
 * first time, and nobody else hears of it. Only for the person whose answer it is; for anybody else, for another answer,
 * and for an accept whose friendship has ended since, null: the caller refuses as before.
 */
export async function sameAnswerAgain(sc: any, r: { requester_id: string; recipient_id: string; status: string }, actorId: string, action: Exclude<FriendRequestAction, "ask">): Promise<{ paused: boolean } | null> {
  if (!sc || r.status !== LEAVES[action] || (action === "cancel" ? r.requester_id : r.recipient_id) !== actorId) return null;
  if (action === "accept") {
    const [a, b] = r.requester_id < r.recipient_id ? [r.requester_id, r.recipient_id] : [r.recipient_id, r.requester_id];
    const { data } = await sc.from("user_friendships").select("user_a").eq("user_a", a).eq("user_b", b).maybeSingle();
    return data ? { paused: false } : null;
  }
  if (action === "cancel") return { paused: false };
  const { data: pause } = await sc.from("user_interaction_cooldowns").select("expires_at").eq("user_id", r.requester_id).eq("target_user_id", actorId).eq("cooldown_type", "friend_request").maybeSingle();
  return { paused: !!pause && (pause.expires_at === null || Date.parse(pause.expires_at) > Date.now()) };
}
