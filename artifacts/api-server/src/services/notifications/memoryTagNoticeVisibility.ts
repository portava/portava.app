import { scopedSchemaQuery } from "../../lib/capability/scopedSchemaQuery.js";
import { memoryTagNotice } from "../memory/memoryTagInvites.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { publicTagRecipientIds } from "../tagging/tagDisplayEligibility.js";

interface NoticeClient {
  from(table: string): any;
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

/** Migration 4046 dismisses removed tags and guards both new and historical
 * notices. A null Memory cannot authorize a notice, even for an eligible viewer. */
export async function canReadMemoryTagNotices(sc: NoticeClient, viewerId: string): Promise<boolean> {
  if (!(await publicTagRecipientIds(sc, [viewerId])).has(viewerId)) return false;
  const { data, error } = await scopedSchemaQuery("memoryTagInvites", () =>
    sc.rpc("memory_tag_notice_allowed", { p_recipient: viewerId, p_memory_id: null }));
  return !error && data === false;
}

export const MENTION_NOTICE_TYPES = ["pulse.user_tagged", "telegraph.mention"];
export const isMentionNotice = (type: unknown) => typeof type === "string" && MENTION_NOTICE_TYPES.includes(type);
export const isTagNotice = (type: unknown) => type === "trip.memory_tagged" || isMentionNotice(type);

export async function canDeliverMentionNotice(sc: NoticeClient, viewer: string, noticeId: string | null): Promise<boolean> {
  if (!noticeId) return false;
  const { data, error } = await scopedSchemaQuery("mentionNotifications", () =>
    sc.rpc("mention_notice_deliverable", { p_recipient: viewer, p_notice: noticeId }));
  return !error && data === true;
}

/** An older installation has no transactional withdrawal or backfill for
 * mention notices. An empty notice ID must never authorize an actual delivery. */
export async function hasMentionNoticeWithdrawal(sc: NoticeClient, viewer: string): Promise<boolean> {
  const { data, error } = await scopedSchemaQuery("mentionNotifications", () =>
    sc.rpc("mention_notice_deliverable", { p_recipient: viewer, p_notice: null }));
  return !error && data === false;
}

export async function canCreateMentionNotice(sc: NoticeClient, input: {
  userId: string; sourceType?: string; sourceId?: string; actorId?: string;
}): Promise<boolean> {
  if (!input.sourceType || !input.sourceId || !input.actorId) return false;
  const { data, error } = await scopedSchemaQuery("mentionNotifications", () =>
    sc.rpc("mention_notice_allowed", {
      p_recipient: input.userId, p_source_type: input.sourceType,
      p_source_id: input.sourceId, p_actor: input.actorId,
    }));
  return !error && data === true;
}

/** The operating system can keep a delivered alert after the recipient changes
 * their settings. Only the authenticated Activity Center reads the tag. */
export function neutralActivityPush() {
  return { title: "New activity", body: "Open Activity Center to see your updates.", data: { actionUrl: "/notifications" } };
}

export async function persistedTagPushDecision(
  db: SupabaseClient, recipient: string, notificationId: string, hintedType?: unknown,
): Promise<"ordinary" | "neutral" | "withhold"> {
  if (isMentionNotice(hintedType)) {
    return await canDeliverMentionNotice(db, recipient, notificationId) ? "neutral" : "withhold";
  }

  // Earlier routers merged caller metadata over eventType. A queue item with
  // an inbox FK must take its classification and source from that actual row.
  const { data: row, error } = await db.from("notifications")
    .select("id,user_id,event_type,metadata,action_url,dismissed_at,expires_at").eq("id", notificationId).maybeSingle();
  // The retry worker backs off on infrastructure errors. A failed read is
  // never a reason to send cached content or discard a known ordinary alert.
  if (error) throw new Error("Stored notification lookup unavailable");
  if (!row || row.id !== notificationId || row.user_id !== recipient || typeof row.event_type !== "string") return "withhold";
  if (!isTagNotice(row.event_type)) return isTagNotice(hintedType) ? "withhold" : "ordinary";
  if (row.dismissed_at != null || (row.expires_at != null && !(Date.parse(row.expires_at) > Date.now()))) return "withhold";
  if (isMentionNotice(row.event_type)) {
    return await canDeliverMentionNotice(db, recipient, notificationId) ? "neutral" : "withhold";
  }
  const memoryId = row.metadata?.memoryId ?? /^\/memory\/([^/?#]+)$/.exec(row.action_url ?? "")?.[1];
  if (typeof memoryId !== "string") return "withhold";
  const notice = await memoryTagNotice(db, recipient, memoryId);
  return !notice.error && notice.data === true ? "neutral" : "withhold";
}
