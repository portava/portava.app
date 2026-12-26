/**
 * What becomes of a post that a moderator rejects
 * (POST /admin/media/:id/moderate, target "post").
 *
 * `posts.post_status` has no label for it. The post becomes `canceled`:
 *   - everybody else is served `published` posts only, so it leaves every list;
 *   - its author cannot put it back. Their routes publish a post that waits and
 *     refuse any other (`isWaiting`, routes/posts.ts);
 *   - an approval writes `published` again. `posts.status` belongs to the author
 *     and is not touched: a post they archived or deleted stays that way.
 *
 * Not `posts.status = 'hidden'`: that is how authors archive their own posts, so
 * an approval could not tell the two apart, and lib/delayedPostPublisher goes by
 * `post_status` alone.
 * Not `pending_safety_review`: that post still waits for a decision.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import type { DelayedPostStatus } from "./postSchemas.js";

export const POST_REJECTED = "canceled" satisfies DelayedPostStatus;

/** Approved from here, a post has not been out, or not lately: what follows from being out is still to be done (afterRelease). */
export const comesOutOnApproval = (before: string | null | undefined): boolean =>
  before === POST_REJECTED || String(before ?? "").startsWith("pending_");

/**
 * Tells the author, in their inbox, that their post was removed, and the moderator's reason.
 * Not which moderator: the inbox answers the sender's id, so none is stored.
 * False: it was not stored. The rejection stands either way.
 */
export async function tellAuthorPostRejected(
  db: SupabaseClient, post: { id: string; authorId: string }, reason: string | undefined,
  log: { error(o: object, m: string): void },
): Promise<boolean> {
  const why = reason?.trim() || null;
  try {
    const { refusal } = await new NotificationService(db).createDetailed({
      userId: post.authorId, eventType: "admin.moderation_action", sourceType: "post", sourceId: post.id,
      title: "Your post was removed",
      body: why ? `A moderator removed your post. Reason: ${why}` : "A moderator removed your post. No reason was given.",
      actionUrl: `/post/${post.id}`, metadata: { postId: post.id, reason: why },
      dedupNotBefore: new Date().toISOString(), // each decision has its own reason: an earlier notice about this post is no duplicate
    });
    if (refusal) log.error({ refusal, postId: post.id }, "post rejected, but its author was NOT told");
    return !refusal;
  } catch (err) {
    log.error({ err, postId: post.id }, "post rejected, but its author was NOT told");
    return false;
  }
}
