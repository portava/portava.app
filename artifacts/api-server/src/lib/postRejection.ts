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
import type { Database } from "./database.types.js";

/** What the database can store. Typed, because most clients here are not: a word it does not know is refused there, and nothing changes. */
export type PostState = Database["public"]["Enums"]["delayed_post_status"];

/** Taken down by a moderator. Nothing else writes it. */
export const POST_REJECTED = "private" satisfies PostState;
/** In both, nobody but its author sees the post, and no route of its author sends it out. */
export const UNDER_REVIEW = { reject: POST_REJECTED, flag: "pending_safety_review" } as const satisfies Record<string, PostState>;
export const isUnderReview = (state: PostState): boolean => state === UNDER_REVIEW.reject || state === UNDER_REVIEW.flag;

/** The columns of a post that `stateBeforeReview` reads. */
export const BEFORE_REVIEW_COLUMNS = "author_id, published_at, publish_eligible_at, publish_after_exit";

/**
 * What a post under review was before. The audit rows say it, the newest first; the
 * last approval ended the review before this one, so nothing older counts.
 *
 * Not every review is on record: the limit for geotag credits begins one when the
 * post is created, and until 2026-12-26 a decision did not say what it replaced. Then
 * the post says it itself. A cancelled one has that among its events, and its author has
 * no way out of it. One that was never out still carries the wait that its author chose.
 */
export async function stateBeforeReview(
  sc: any, id: string, post: { author_id: string; published_at: string | null; publish_eligible_at: string | null; publish_after_exit: boolean },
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
  if (post.published_at) return { ok: true, state: "published" };
  if (post.publish_eligible_at) return { ok: true, state: "pending_delay" };
  return { ok: true, state: post.publish_after_exit ? "pending_location_exit" : "published" };
}
