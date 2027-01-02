/**
 * postDecisionNotifier — tell the author of a post that a moderator approved it.
 *
 * A post under review is seen by nobody else, and its author can do nothing but
 * wait. POST /admin/media/:id/moderate calls this for an approval that gave the post
 * another state, so a second click tells nothing. What was taken down is told by
 * tellAuthorPostTakenDown (lib/postRejection), with the reason.
 *
 * It goes through NotificationService and the router, like gemApprovalNotifier:
 * the person's own settings and quiet hours count. It names neither the moderator
 * nor the words written for the record; those may speak of whoever reported it.
 * Best-effort: the decision stands, so a failure is logged, not thrown.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PostState } from "../../lib/postRejection.js";
import { NotificationService } from "./NotificationService.js";
import { NotificationRouter } from "./NotificationRouter.js";
import { socialPreview } from "./socialActivityNotifier.js";

type Log = { warn?: (o: object, m: string) => void } | undefined;

/**
 * Returns true when a notification row was written. `is`: the state that the approval gave
 * the post back. Whether it is "out" depends on its author too: one that they archived, or
 * keep to themselves, "was approved", and no more is said. So is one that cannot be read.
 */
export async function notifyPostApproved(sc: SupabaseClient, post: { id: string; authorId: string }, is: PostState, log?: Log): Promise<boolean> {
  try {
    const { data } = await sc.from("posts").select("content, visibility, status").eq("id", post.id).maybeSingle();
    const row0 = data as { content?: string | null; visibility?: string; status?: string } | null, preview = socialPreview(row0?.content);
    const state = (row0 && row0.status !== "active") || (is === "published" && (!row0 || row0.visibility === "private")) ? "approved" : is;
    const row = await new NotificationService(sc).create({
      userId: post.authorId, eventType: "pulse.post_approved", sourceType: "post", sourceId: post.id,
      params: { postId: post.id, state, ...(preview ? { preview } : {}) },
      dedupNotBefore: new Date().toISOString(), // each approval changed something: the one before, minutes ago, does not stand for it
    });
    if (!row) return false;
    await new NotificationRouter(sc).route(row);
    return true;
  } catch (err) {
    log?.warn?.({ err, postId: post.id }, "a post was approved, but its author could not be told");
    return false;
  }
}
