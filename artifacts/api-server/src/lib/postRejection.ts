/**
 * A post that a moderator has taken down or put under review, and what it was before.
 *
 * Rejected in the media review (POST /admin/media/:id/moderate), or hidden from a
 * report (POST /admin/reports/:id/hide-content), it becomes `private`:
 *   - everybody else is served `published` posts only, so it leaves every list;
 *   - its author cannot put it back: no route of theirs sends a post out from there;
 *   - `posts.status` belongs to the author and is not touched. A post that they
 *     archived or deleted stays that way.
 *
 * Not `posts.status = 'hidden'`: that is how authors archive their own posts, and
 * nothing in the row would say who did it. Not `canceled`: that is how an author
 * calls a post off, and an approval must not send that one out.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types.js";
import { NotificationService } from "../services/notifications/NotificationService.js";

/** What the database can store. Typed, because most clients here are not: a word it does not know is refused there, and nothing changes. */
export type PostState = Database["public"]["Enums"]["delayed_post_status"];

/** Taken down by a moderator. Nothing else writes it. */
export const POST_REJECTED = "private" satisfies PostState;
/** In both, nobody but its author sees the post, and no route of its author sends it out. */
export const UNDER_REVIEW = { reject: POST_REJECTED, flag: "pending_safety_review" } as const satisfies Record<string, PostState>;
export const isUnderReview = (state: PostState): boolean => state === UNDER_REVIEW.reject || state === UNDER_REVIEW.flag;

/** The columns of a post that `stateBeforeReview` reads. */
export const BEFORE_REVIEW_COLUMNS = "author_id, published_at, publish_eligible_at, publish_after_exit, visibility, postcard_draft_state, postcard_requested_visibility";

/**
 * What else changes with the state `is`, when the post is a postcard that has never been
 * out. It still names whom its author wants to show it to: publishing is what uses that
 * up (`publish_postcard_draft`, migration 4028). It publishes a draft and nothing else,
 * and the database keeps a draft in the state `draft`. So one under review is no draft,
 * which nobody can publish, and the end of the review makes it the draft again that it was.
 *
 * Meanwhile it carries that audience, as every other post under review does: its author
 * reads whom it is for and can change it, and the draft that it becomes again keeps the
 * choice. Except for one that waits for its author to leave and whose publication broke
 * off: that goes out as private first, whatever it is for (`prepareHeldPostcard`).
 */
export function draftColumns(
  post: { visibility?: string | null; publish_after_exit?: boolean | null; postcard_draft_state?: string | null; postcard_requested_visibility?: string | null }, is: PostState,
): { postcard_draft_state?: string; visibility?: string; postcard_requested_visibility?: string } {
  if (!post.postcard_requested_visibility) return {};
  const wasHeld = post.postcard_draft_state !== "draft";
  if (is !== "draft") return { postcard_draft_state: "published", ...(wasHeld ? {} : { visibility: post.postcard_requested_visibility }) };
  return { postcard_draft_state: "draft", visibility: "private", ...(wasHeld && post.visibility && !post.publish_after_exit ? { postcard_requested_visibility: post.visibility } : {}) };
}

/**
 * What a post under review was before. The audit rows say it, the newest first; the
 * last approval ended the review before this one, so nothing older counts.
 *
 * Not every review is on record: the limit for geotag credits begins one when the
 * post is created, and until 2026-12-26 a decision did not say what it replaced. Then
 * the post says it itself. A cancelled one has that among its events, and its author has
 * no way out of it. One that was never out still carries the wait that its author chose,
 * and a postcard that was a draft whom it is for.
 */
export async function stateBeforeReview(
  sc: any, id: string, post: { author_id: string; published_at: string | null; publish_eligible_at: string | null; publish_after_exit: boolean; postcard_requested_visibility?: string | null },
): Promise<{ ok: true; state: PostState } | { ok: false; message: string }> {
  const { data: decisions, error } = await sc.from("moderation_actions").select("action_type, metadata")
    .eq("target_user_id", post.author_id).eq("metadata->>target_id", id).in("action_type", ["content_approved", "content_flagged", "content_removed"])
    .order("created_at", { ascending: false }).limit(50);
  if (error) return { ok: false, message: error.message };
  for (const { action_type, metadata } of (decisions ?? []) as { action_type: string; metadata: { previous_post_status?: PostState } | null }[]) {
    if (action_type === "content_approved") break;
    const state = metadata?.previous_post_status;
    if (state && !isUnderReview(state)) return { ok: true, state };
  }
  const { data: cancelled, error: unread } = await sc.from("delayed_post_location_events").select("id").eq("post_id", id).eq("event_type", "canceled").limit(1);
  if (unread) return { ok: false, message: unread.message };
  if (cancelled?.length) return { ok: true, state: "canceled" };
  if (post.postcard_requested_visibility) return { ok: true, state: "draft" };
  if (post.published_at) return { ok: true, state: "published" };
  if (post.publish_eligible_at) return { ok: true, state: "pending_delay" };
  return { ok: true, state: post.publish_after_exit ? "pending_location_exit" : "published" };
}

export interface PostDecision { action_type: string; created_at: string; metadata: { command?: string; target?: string; previous_status?: string; previous_post_status?: PostState } | null }

/** What moderators decided about this post, the newest first. Null: it could not be read. */
export async function decisionsAboutPost(sc: any, id: string, authorId: string): Promise<PostDecision[] | null> {
  const { data, error } = await sc.from("moderation_actions").select("action_type, created_at, metadata")
    .eq("target_user_id", authorId).eq("metadata->>target_type", "post").eq("metadata->>target_id", id).in("action_type", ["content_removed", "content_approved"])
    .order("created_at", { ascending: false }).limit(50);
  return error || !Array.isArray(data) ? null : data;
}

/**
 * Whether the decision before the newest one took the post down too: then its author
 * knows. A post has a line for each of its files in some lists, and is rejected from
 * each. False when that cannot be read: told twice is better than never.
 */
export async function wasTakenDownBefore(sc: any, id: string, authorId: string): Promise<boolean> {
  return (await decisionsAboutPost(sc, id, authorId))?.[1]?.action_type === "content_removed";
}

/** The audited removal (4004) records itself with this command. Approving a post does not undo it, an appeal does. */
export const isAuditedRemoval = (one: PostDecision): boolean => one.metadata?.command === "REMOVE_REPORTED_CONTENT_V1";

/**
 * Hiding a post from a report wrote `status = 'hidden'` until 2026-12-26, which is
 * also what archiving writes; only the record tells them apart. One that names the
 * state it replaced is newer, and has left the status alone.
 */
export function hiddenByDecision(decisions: readonly PostDecision[]): boolean {
  const last = decisions.find((one) => one.action_type === "content_approved"
    || (!isAuditedRemoval(one) && one.metadata?.target !== "post" && one.metadata?.previous_post_status === undefined));
  return last?.action_type === "content_removed";
}

/** Did a moderator hide this post, rather than its author archive it? */
export async function hiddenByModerator(sc: any, post: { id: string; author_id: string; status: string }): Promise<boolean | "unreadable"> {
  if (post.status !== "hidden") return false;
  const decisions = await decisionsAboutPost(sc, post.id, post.author_id);
  return decisions === null ? "unreadable" : hiddenByDecision(decisions);
}

/** The start of the post, or its date: its author has to know which one is meant. */
async function whichPost(db: SupabaseClient, postId: string): Promise<string> {
  const { data } = await db.from("posts").select("content, created_at").eq("id", postId).maybeSingle();
  const text = Array.from(String(data?.content ?? "").replace(/\s+/g, " ").trim()), at = new Date(String(data?.created_at ?? ""));
  if (text.length) return `your post “${text.slice(0, 80).join("").trimEnd()}${text.length > 80 ? "…" : ""}”`;
  return Number.isNaN(at.getTime()) ? "your post" : `your post of ${at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}`;
}

/**
 * Tells the author, in their inbox, that a moderator took their post down, which
 * one it was, and the reason as the moderator wrote it. It leads to the appeal.
 * Not which moderator, and not who reported it: the inbox answers the sender's
 * id, so none is stored.
 *
 * `removal` is the audit entry of the audited removal. Its id is also the
 * notice's: a removal that is confirmed again after a lost answer is told once.
 *
 * False: it was not stored. What the moderator did stands either way. Never throws.
 */
export async function tellAuthorPostTakenDown(
  db: SupabaseClient, post: { id: string; authorId: string }, reason: string | undefined,
  log: { error(o: object, m: string): void } | undefined, removal?: string,
): Promise<boolean> {
  const why = reason?.trim() || null;
  try {
    if (removal && (await db.from("notifications").select("id").eq("id", removal).maybeSingle()).data) return true;
    const { refusal } = await new NotificationService(db).createDetailed({
      ...(removal ? { idempotentId: removal } : {}),
      userId: post.authorId, eventType: "admin.moderation_action", sourceType: "post", sourceId: post.id,
      title: "Your post was removed",
      body: `A moderator removed ${await whichPost(db, post.id)}. ${why ? `Reason: ${why}` : "No reason was given."}`,
      actionUrl: `/appeals?targetType=post&targetId=${post.id}`, metadata: { postId: post.id, reason: why },
      dedupNotBefore: new Date().toISOString(), // each decision has its own reason: an earlier notice about this post is no duplicate
    });
    if (refusal) log?.error({ refusal, postId: post.id }, "post taken down, but its author was NOT told");
    return !refusal;
  } catch (err) {
    log?.error({ err, postId: post.id }, "post taken down, but its author was NOT told");
    return false;
  }
}

const DECISIONS_READ = 1000;

/** `hiddenByModerator` for a list of hidden posts of one author. Null: that could not be read, or not all of it. */
export async function hiddenByModeratorAmong(sc: any, authorId: string, ids: readonly string[]): Promise<Set<string> | null> {
  const hidden = new Set<string>();
  for (let at = 0; at < ids.length; at += 100) {
    const some = ids.slice(at, at + 100);
    const { data, error } = await sc.from("moderation_actions").select("action_type, created_at, metadata")
      .eq("target_user_id", authorId).eq("metadata->>target_type", "post").in("metadata->>target_id", some).in("action_type", ["content_removed", "content_approved"])
      .order("created_at", { ascending: false }).limit(DECISIONS_READ);
    if (error || !Array.isArray(data) || data.length >= DECISIONS_READ) return null;
    for (const id of some) if (hiddenByDecision((data as (PostDecision & { metadata: { target_id?: string } | null })[]).filter((one) => one.metadata?.target_id === id))) hidden.add(id);
  }
  return hidden;
}
