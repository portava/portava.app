/**
 * A friend request is answered once. Every accept, decline and withdrawal writes only a request that is still
 * pending (routes/requests.ts and routes/friends.ts); what follows from an answer, such as the friendship or the pause
 * after a decline, is written only when that update matched a row. Sending a declined or withdrawn request again writes only
 * the request as it was read, too: an answer that was stored meanwhile stands.
 */
import type { Response } from "express";
import { sendError } from "./http.js";

/** The answer that wrote nothing: another one was stored after this one read the request, and it stands. */
export async function refuseAnsweredFriendRequest(res: Response, sc: any, requestId: string): Promise<void> {
  const { data, error } = await sc.from("friend_requests").select("status").eq("id", requestId).maybeSingle();
  if (error) { sendError(res, "degraded_unavailable", "We could not read this friend request right now. Please try again shortly."); return; }
  if (!data) { sendError(res, "not_found", "Friend request not found"); return; }
  if (data.status === "pending") { sendError(res, "conflict", "This request changed. Please try again."); return; } // withdrawn and sent again meanwhile
  sendError(res, "invalid_payload", `Request is already ${data.status}`);
}
