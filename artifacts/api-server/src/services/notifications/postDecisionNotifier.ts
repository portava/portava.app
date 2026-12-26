/**
 * postDecisionNotifier — tell the author of a post what a moderator decided.
 *
 * A post under review is seen by nobody else, and its author can do nothing but
 * wait. A rejected one simply left their list, and nothing said that it can be
 * appealed. POST /admin/media/:id/moderate calls this for a decision that changed
 * something for the author (lib/moderatedPosts), so a second click tells nothing.
 *
 * It goes through NotificationService and the router, like gemApprovalNotifier:
 * the person's own settings and quiet hours count. It names neither the moderator
 * nor the words written for the record; those may speak of whoever reported it.
 * Best-effort: the decision stands, so a failure is logged, not thrown.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PostNews } from "../../lib/moderatedPosts.js";
import { NotificationService } from "./NotificationService.js";
import { NotificationRouter } from "./NotificationRouter.js";
import { socialPreview } from "./socialActivityNotifier.js";

type Log = { warn?: (o: object, m: string) => void } | undefined;

const EVENT: Record<PostNews["what"], string> = {
  out: "pulse.post_approved", waits_for_leaving: "pulse.post_approved", waits_for_its_time: "pulse.post_approved",
  back: "pulse.post_given_back", not_approved: "pulse.post_not_approved", taken_down: "pulse.post_taken_down",
};

/** Returns true when a notification row was written. */
export async function notifyPostDecision(sc: SupabaseClient, postId: string, news: PostNews, log?: Log): Promise<boolean> {
  try {
    const preview = socialPreview(news.content);
    const row = await new NotificationService(sc).create({
      userId: news.authorId, eventType: EVENT[news.what], sourceType: "post", sourceId: postId,
      params: { postId, what: news.what, ...(preview ? { preview } : {}) },
      dedupNotBefore: new Date().toISOString(), // each decision changed something: the one before, minutes ago, does not stand for it
    });
    if (!row) return false;
    await new NotificationRouter(sc).route(row);
    return true;
  } catch (err) {
    log?.warn?.({ err, postId }, "a moderator's decision: the author could not be told");
    return false;
  }
}
