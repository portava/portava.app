/**
 * A post that a moderator takes down, and how an approved appeal gives it back.
 *
 * Hidden through its report (POST /admin/reports/:id/hide-content), a post
 * becomes post_status `canceled`, as one that is rejected in the panel does:
 *   - everybody else is served `published` posts only, so it leaves every list;
 *   - only moderators give it back. Their approval writes `published`.
 * `posts.status` belongs to the author, who archives and deletes with it. It is
 * not touched, so neither decision is mistaken for the other.
 *
 * What a moderator did is read from its audit entry (moderation_actions), never
 * guessed from the row: the author's own decisions store the same values. An
 * appeal gives back what is recorded there and nothing else.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logModerationAction } from "./moderationAudit.js";
import type { DelayedPostStatus } from "./postSchemas.js";

export const POST_TAKEN_DOWN = "canceled" satisfies DelayedPostStatus;

interface AuditEntry { action_type: string; created_at: string; metadata: Record<string, unknown> | null }

/** Removed for good with its report (migration 4004): `status` and `deleted_at`, in the instant of its entry. */
const isRemoval = (entry: AuditEntry) => entry.metadata?.command === "REMOVE_REPORTED_CONTENT_V1";
/** Hidden through its report until 2026-12: `status` was written, and what was found was not recorded. */
const wroteStatus = (entry: AuditEntry) => entry.metadata?.report_table === "reports" && !("previous_post_status" in entry.metadata);

/**
 * What moderators took from others since an appeal last gave it back, newest
 * first. Null: it could not be read, which is not "nothing".
 */
async function takedownsOf(db: SupabaseClient, post: { id: string; author_id: string }): Promise<{ taken: AuditEntry[]; sinceApproval: AuditEntry[] } | null> {
  const { data, error } = await db.from("moderation_actions").select("action_type, created_at, metadata")
    .eq("target_user_id", post.author_id).eq("metadata->>target_type", "post").eq("metadata->>target_id", post.id)
    .in("action_type", ["content_removed", "content_approved"]).order("created_at", { ascending: false }).limit(200);
  if (error || !Array.isArray(data)) return null;
  const until = (ends: (entry: AuditEntry) => boolean) => {
    const entries = data as unknown as AuditEntry[], end = entries.findIndex((entry) => entry.action_type === "content_approved" && ends(entry));
    return (end < 0 ? entries : entries.slice(0, end)).filter((entry) => entry.action_type === "content_removed");
  };
  // An approval in the panel writes post_status only. An appeal gives back all of it.
  return { taken: until((entry) => entry.metadata?.via === "appeal"), sinceApproval: until(() => true) };
}

/** Whether the `hidden` of this post is a moderator's and not its author's. Null: not known. */
export async function hiddenByModerator(db: SupabaseClient, post: { id: string; author_id: string }): Promise<boolean | null> {
  const found = await takedownsOf(db, post);
  return found && found.taken.some(wroteStatus);
}

interface TakenPost {
  id: string; author_id: string; status: string; post_status: string; deleted_at: string | null; published_at: string | null;
  publish_after_exit: boolean | null; publish_eligible_at: string | null; location_privacy_mode: string | null;
}

/** Out, or waiting as before: its author may still be at the place, and an appeal is no reason to show it. */
function stoodAt(post: TakenPost, entries: AuditEntry[]): DelayedPostStatus {
  const recorded = entries.map((entry) => entry.metadata?.previous_post_status).find((found) => typeof found === "string" && found !== POST_TAKEN_DOWN);
  if (recorded) return recorded === "pending_location_exit" || recorded === "pending_delay" ? recorded : "published";
  // A rejection does not record what it found. The row still says how the post waited, and whether it went out since.
  const waited = post.publish_after_exit || post.publish_eligible_at || post.location_privacy_mode?.startsWith("delayed_");
  if (post.published_at || !waited) return "published";
  return post.publish_after_exit && !post.publish_eligible_at ? "pending_location_exit" : "pending_delay";
}

export type PostGivenBack =
  /** `out`: others see it because of this. What follows from that is still to be done (afterRelease, routes/appeals.ts). */
  | { outcome: "restored"; out: boolean }
  /** The post is not the appellant's, or does not exist. */
  | { outcome: "not_found" }
  /** Others do not see it, and no moderator is on record for that. Nothing was written. */
  | { outcome: "nothing_recorded"; message: string }
  /** A read or write failed, or the post changed meanwhile: to be tried again. */
  | { outcome: "failed"; message: string };

/** For an approved appeal of its author (services/appeals/resolveAppeal.ts). */
export async function giveBackPost(
  db: SupabaseClient, postId: string, authorId: string, by: { appealId: string; moderatorId: string | null; note: string | null },
): Promise<PostGivenBack> {
  const read = await db.from("posts")
    .select("id, author_id, status, post_status, deleted_at, published_at, publish_after_exit, publish_eligible_at, location_privacy_mode")
    .eq("id", postId).eq("author_id", authorId).maybeSingle();
  if (read.error) return { outcome: "failed", message: read.error.message };
  if (!read.data) return { outcome: "not_found" };
  const post = read.data as unknown as TakenPost, found = await takedownsOf(db, post);
  if (!found) return { outcome: "failed", message: "what moderators did with this post could not be read" };

  const back: Partial<Pick<TakenPost, "status" | "post_status" | "deleted_at">> = {};
  let status = post.status;
  // The same instant, or its author deleted it again since.
  const removal = post.deleted_at && found.taken.find((entry) => isRemoval(entry) && Date.parse(entry.created_at) === Date.parse(post.deleted_at!));
  if (removal) {
    back.deleted_at = null;
    if (status === "deleted") status = String(removal.metadata?.previous_status ?? "active");
  }
  if (status === "hidden" && found.taken.some(wroteStatus)) status = "active";
  if (status !== post.status) back.status = status;
  const down = found.sinceApproval.filter((entry) => !isRemoval(entry));
  if (post.post_status === POST_TAKEN_DOWN && down.length > 0) back.post_status = stoodAt(post, down);

  if (Object.keys(back).length === 0) {
    if (post.status === "active" && post.post_status === "published" && !post.deleted_at) return { outcome: "restored", out: false }; // given back already
    return { outcome: "nothing_recorded", message: `the post is '${post.status}' / '${post.post_status}'${post.deleted_at ? ", deleted" : ""}, and no moderator is on record for it: nothing was changed` };
  }
  const { data: written, error } = await db.from("posts").update({ ...back, updated_at: new Date().toISOString() } as never)
    .eq("id", postId).eq("author_id", authorId).eq("status", post.status as never).eq("post_status", post.post_status as never).select("id");
  if (error) return { outcome: "failed", message: error.message };
  if (!written?.length) return { outcome: "failed", message: "the post changed meanwhile, nothing was written" };
  const audit = await logModerationAction(db, authorId, by.moderatorId, "content_approved", by.note, { target_type: "post", target_id: postId, via: "appeal", appeal_id: by.appealId, restored: back });
  if (!audit.ok) return { outcome: "failed", message: `the post was given back, but that could not be recorded: ${audit.error}` };
  return { outcome: "restored", out: back.post_status === "published" };
}
