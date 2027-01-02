/**
 * The chat of one Buddy booking: exactly one, with exactly the two people.
 *
 * rab_open_booking_chat (4405) locks the booking, returns the chat it already
 * has, or creates the chat, both members and the link in one transaction. There
 * is deliberately no fallback that writes the three rows one by one: a failure
 * between them would leave a chat with one person, or one nobody can find. Opening
 * an existing chat brings back a person who had left it by his own choice.
 *
 * Before 4405 is applied the call answers `failed`. The caller decides what that
 * means: accept logs it and goes on, the chat route tells the person to retry.
 */
import { isExcluded, readPairExclusion } from "./exclusionSet.js";

export type BookingChatRefusal = "not_found" | "forbidden" | "assignment_ended" | "not_available" | "counterpart_missing";

export type BookingChatResult =
  | { kind: "ok"; threadId: string; created: boolean }
  | { kind: "refused"; reason: BookingChatRefusal }
  | { kind: "failed"; error: unknown };

const REFUSALS: readonly string[] = ["not_found", "forbidden", "assignment_ended", "not_available", "counterpart_missing"];

export async function openBookingChat(serviceClient: any, bookingId: string, actorId: string): Promise<BookingChatResult> {
  try {
    const { data, error } = await serviceClient.rpc("rab_open_booking_chat", { p_booking: bookingId, p_actor: actorId });
    if (error) return { kind: "failed", error };
    const outcome: unknown = data?.outcome;
    if (outcome === "ok" && typeof data.threadId === "string") return { kind: "ok", threadId: data.threadId, created: data.created === true };
    if (typeof outcome === "string" && REFUSALS.includes(outcome)) return { kind: "refused", reason: outcome as BookingChatRefusal };
    return { kind: "failed", error: new Error("rab_open_booking_chat gave no usable answer") };
  } catch (error) {
    return { kind: "failed", error };
  }
}

/**
 * A person who left the chat does not come back into it while one of the two has
 * blocked the other, in either direction, as in a direct chat. Somebody who is in
 * the chat stays in it (they can read it, and nothing can be written), so for them
 * the answer is "no". 4405 does not ask this: it knows a removal by the booking,
 * and a block is not one. `otherId` is null once the other person has deleted the account: then nobody has blocked anybody.
 */
export async function keptOutByABlock(serviceClient: any, threadId: string, actorId: string, otherId: string | null): Promise<"yes" | "no" | "unreadable"> {
  try {
    const { data: mine, error } = await serviceClient.from("message_thread_members").select("left_at")
      .eq("thread_id", threadId).eq("user_id", actorId).maybeSingle();
    if (error) return "unreadable";
    if (!mine?.left_at || otherId === null) return "no";
    const pair = await readPairExclusion(serviceClient, actorId, otherId);
    return !pair.ok ? "unreadable" : isExcluded(pair, otherId) ? "yes" : "no";
  } catch { return "unreadable"; }
}
