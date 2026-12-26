/**
 * What becomes of a post that a moderator takes down: rejects
 * (POST /admin/media/:id/moderate, target "post") or hides from a report
 * (POST /admin/reports/:id/hide-content). And how it comes back.
 *
 * `posts.post_status` has no label for it. The post becomes `canceled`:
 *   - everybody else is served `published` posts only, so it leaves every list;
 *   - its author cannot put it back. Their routes publish a post that waits and
 *     refuse any other (`isWaiting`, routes/posts.ts);
 *   - an approval writes `published` again. `posts.status` belongs to the author
 *     and is not touched: a post they archived or deleted stays that way.
 *
 * Not `posts.status = 'hidden'`: that is how authors archive their own posts, and
 * nothing in the row would say who did it.
 * Not `pending_safety_review`: that post still waits for a decision.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import type { DelayedPostStatus } from "./postSchemas.js";
import { logModerationAction } from "./moderationAudit.js";
import { isPostPublished } from "./postVisibility.js";
import { afterRelease } from "./postReleaseEffects.js";
import { logger } from "./logger.js";

export const POST_REJECTED = "canceled" satisfies DelayedPostStatus;

/** Approved from here, a post has not been out, or not lately: what follows from being out is still to be done (afterRelease). */
export const comesOutOnApproval = (before: string | null | undefined): boolean =>
  before === POST_REJECTED || String(before ?? "").startsWith("pending_");

/** The start of the post, or its date: an author who cannot open it any more has to know which one is meant. */
async function whichPost(db: SupabaseClient, postId: string): Promise<string> {
  const { data } = await db.from("posts").select("content, created_at").eq("id", postId).maybeSingle();
  const text = Array.from(String(data?.content ?? "").replace(/\s+/g, " ").trim()), at = new Date(String(data?.created_at ?? ""));
  if (text.length) return `your post “${text.slice(0, 80).join("").trimEnd()}${text.length > 80 ? "…" : ""}”`;
  return Number.isNaN(at.getTime()) ? "your post" : `your post of ${at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}`;
}

/**
 * Tells the author, in their inbox, that a moderator took their post down, and
 * the reason as the moderator wrote it. Not which moderator, and not who
 * reported it: the inbox answers the sender's id, so none is stored.
 *
 * `removal` is the audit entry of the audited removal. The author cannot open
 * that post any more, so the notice says which one it was and leads to the
 * appeal. The entry's id is also the notice's: a removal that is confirmed
 * again after a lost answer is told once.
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
      body: `A moderator removed ${removal ? await whichPost(db, post.id) : "your post"}. ${why ? `Reason: ${why}` : "No reason was given."}`,
      actionUrl: removal ? `/appeals?targetType=post&targetId=${post.id}` : `/post/${post.id}`, metadata: { postId: post.id, reason: why },
      dedupNotBefore: new Date().toISOString(), // each decision has its own reason: an earlier notice about this post is no duplicate
    });
    if (refusal) log?.error({ refusal, postId: post.id }, "post taken down, but its author was NOT told");
    return !refusal;
  } catch (err) {
    log?.error({ err, postId: post.id }, "post taken down, but its author was NOT told");
    return false;
  }
}

/** The columns of a post that say where it stands. `status` is the author's, except that the audited removal (4004) writes `deleted`. */
const POST_STANDING = "id, author_id, status, post_status, deleted_at";
interface Standing { status: string; post_status: string | null; deleted_at: string | null }
type Post = Standing & { id: string; author_id: string };
interface Decision { action_type: string; created_at: string; metadata: { command?: unknown; previous_status?: unknown } | null }

/** What moderators decided about this post, newest first. Throws when that cannot be read. */
async function decisionsAbout(db: SupabaseClient, post: { id: string; author_id: string }): Promise<Decision[]> {
  const { data, error } = await db.from("moderation_actions").select("action_type, created_at, metadata")
    .eq("target_user_id", post.author_id).in("action_type", ["content_removed", "content_approved"])
    .eq("metadata->>target_type", "post").eq("metadata->>target_id", post.id)
    .order("created_at", { ascending: false }).limit(50);
  if (error) throw error;
  return (data ?? []) as Decision[];
}

/** The audited removal records itself with this command. Approving a post does not undo it, an appeal does. */
const isAuditedRemoval = (one: Decision) => one.metadata?.command === "REMOVE_REPORTED_CONTENT_V1";

/** Rejected or hidden, and not approved since. */
function standsTakenDown(decisions: Decision[]): boolean {
  return decisions.find((one) => !isAuditedRemoval(one))?.action_type === "content_removed";
}

/**
 * Did a moderator hide this post, rather than its author archive it? Hiding a
 * post from a report wrote `status = 'hidden'` until 2026-12-26, which is also
 * what archiving writes; the audit tells them apart.
 */
export async function hiddenByModerator(db: SupabaseClient, post: Pick<Post, "id" | "author_id" | "status" | "post_status">): Promise<boolean | "unreadable"> {
  if (post.status !== "hidden" || post.post_status === POST_REJECTED) return false;
  try { return standsTakenDown(await decisionsAbout(db, post)); } catch { return "unreadable"; }
}

/** The post without what moderators did to it. What its author did stays. Null: there is nothing to undo. */
function withoutRemovals(post: Post, decisions: Decision[]): Standing | null {
  let { status, post_status, deleted_at } = post;
  // The removal and its audit entry carry one time. An author who deletes the post later writes another.
  const removal = status === "deleted" && deleted_at !== null
    ? decisions.find((one) => isAuditedRemoval(one) && Date.parse(one.created_at) === Date.parse(deleted_at!)) : undefined;
  if (removal) { status = removal.metadata?.previous_status === "hidden" ? "hidden" : "active"; deleted_at = null; }
  if (standsTakenDown(decisions)) {
    if (post_status === POST_REJECTED) post_status = "published";
    else if (status === "hidden") status = "active"; // hidden before 2026-12-26, see hiddenByModerator
  }
  return status === post.status && post_status === post.post_status && deleted_at === post.deleted_at ? null : { status, post_status, deleted_at };
}

/** Why others still do not see it. Undefined: they do. */
function keptAway(post: Standing): string | undefined {
  if (post.status === "deleted" || post.deleted_at) return "the author deleted the post";
  if (post.status !== "active") return "the author archived the post";
  return isPostPublished(post) ? undefined : "the post still waits, or its author cancelled it";
}

export type RemovalUndone = { ok: true; replayed?: true; stateKept?: string } | { ok: false; reason: string };

/**
 * An appeal about a post was approved: undo whatever moderators did to it, and
 * record that. Null: the appellant has no such post. Repeating it is harmless.
 */
export async function undoPostRemoval(
  db: SupabaseClient, appeal: { id: string; postId: string; authorId: string; moderatorId: string | null; note: string | null },
): Promise<RemovalUndone | null> {
  const { data, error } = await db.from("posts").select(POST_STANDING).eq("id", appeal.postId).eq("author_id", appeal.authorId).maybeSingle();
  if (error) return { ok: false, reason: `post restore failed: ${error.message}` };
  if (!data) return null;
  const post = data as unknown as Post;
  let decisions: Decision[];
  try { decisions = await decisionsAbout(db, post); } catch { return { ok: false, reason: "post restore failed: the moderators' decisions about this post could not be read" }; }
  if (!decisions.some((one) => one.action_type === "content_removed") && keptAway(post)) {
    return { ok: false, reason: `no moderator took this post down: ${keptAway(post)}` };
  }

  const before = withoutRemovals(post, decisions);
  if (before) {
    const { data: undone, error: refused } = await db.from("posts")
      .update({ status: before.status, post_status: before.post_status, deleted_at: before.deleted_at, updated_at: new Date().toISOString() } as never)
      .eq("id", post.id).eq("author_id", post.author_id).eq("status", post.status as never).eq("post_status", post.post_status as never).select("id");
    if (refused) return { ok: false, reason: `post restore failed: ${refused.message}` };
    if (!undone?.length) return { ok: false, reason: "post restore failed: the post changed meanwhile" };
  }
  // Without this entry the removal would still count: the author could not take the post out of their archive again.
  if (before || standsTakenDown(decisions)) {
    const audit = await logModerationAction(db, post.author_id, appeal.moderatorId, "content_approved", appeal.note,
      { target: "post", target_type: "post", target_id: post.id, appeal_id: appeal.id });
    if (!audit.ok) return { ok: false, reason: `post restored, but not recorded: ${audit.error}` };
  }
  const stateKept = keptAway(before ?? post);
  if (before && !stateKept) await afterRelease(db, post.id, logger);
  return { ok: true, ...(before ? {} : { replayed: true as const }), ...(stateKept ? { stateKept } : {}) };
}
