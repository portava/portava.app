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
