/**
 * The time a notice's lifetime counts from (owner decision E, 2026-12-18: the ORIGINAL event).
 *
 * A notice is normally written when its event happens, so its own `created_at` is that time.
 * A producer that writes the notice late (the re-drive of a conversation's help request or
 * ALL CLEAR, up to fifteen minutes after the message) stores the event's own time in the
 * notice's metadata under ORIGINAL_EVENT_AT. Review of 2026-12-19: without it a late help
 * request was still pushed 43.5 minutes after the message, and a late ALL CLEAR up to 30.
 *
 * The stored time is used only when it can be read and is EARLIER than `created_at`: a time
 * in the future (a wrong clock, a producer's mistake) must never lengthen a push's life.
 */
export const ORIGINAL_EVENT_AT = "originalEventAt";

export function noticeEventTime(createdAt: string, metadata: unknown): string {
  const stored = metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>)[ORIGINAL_EVENT_AT] : undefined;
  if (typeof stored !== "string") return createdAt;
  const at = Date.parse(stored);
  const created = Date.parse(createdAt);
  if (!Number.isFinite(at)) return createdAt;
  return !Number.isFinite(created) || at < created ? stored : createdAt;
}
