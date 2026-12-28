/**
 * What becomes of a friend request is decided in one place: friend_request_decide (migration 4469). It holds the pair, so
 * that a second tap, the other person's own request, an answer or a block that arrives at the same moment is seen, and it
 * stores the request and the friendship together or not at all. Every accept, decline and withdrawal
 * (routes/friends.ts, routes/requests.ts) and every request, also the one that follows from following a private profile
 * (routes/friends.ts, routes/follows.ts), goes through here.
 *
 * A request is answered once: what comes later changes nothing and is told what is stored. `changed` is true for the one
 * call that made the difference, and only that one tells the other person.
 */
import type { Response } from "express";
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
}
/** The caller's own request as it was read before it was asked whether they may ask; null when there was none. */
export interface SeenRequest { status: string; updated_at?: string | null }

/** Nothing is stored when there is an error. */
export async function decideFriendRequest(
  sc: any,
  actorId: string,
  otherId: string,
  action: FriendRequestAction,
  about: { requestId?: string; seen?: SeenRequest | null } = {},
): Promise<{ decision: FriendDecision; error: null } | { decision: null; error: { message: string } }> {
  const { data, error } = await sc.rpc("friend_request_decide", {
    p_actor: actorId,
    p_other: otherId,
    p_action: action,
    p_request: about.requestId ?? null,
    p_seen_status: about.seen?.status ?? null,
    p_seen_at: about.seen?.updated_at ?? null,
  });
  if (error) return { decision: null, error };
  if (typeof data?.result !== "string") return { decision: null, error: { message: "friend_request_decide gave no answer" } };
  return { decision: data as FriendDecision, error: null };
}

/** An accept, decline or withdrawal that changed nothing: the request was answered before, is gone, or a block came in. */
export function refuseFriendAnswer(res: Response, decision: FriendDecision, action: Exclude<FriendRequestAction, "ask">): void {
  if (decision.result === "answered") sendError(res, "invalid_payload", `Request is already ${decision.status}`);
  else if (decision.result === "blocked") sendError(res, "forbidden", `Cannot ${action} this friend request`);
  else sendError(res, "not_found", "Friend request not found");
}
