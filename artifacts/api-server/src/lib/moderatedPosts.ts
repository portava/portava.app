/**
 * What a moderator's decision does to a post, and who can take it back.
 *
 *   flag     it goes under review: nobody but its author sees it.
 *   approve  its review is over. It goes on where the review interrupted it: one
 *            that waits for its author to leave a place, or for a time, waits on.
 *            A post that was not under review stays as it is; above all, one that
 *            its author cancelled is not published by it.
 *   reject   it is taken down, as "hide content" does it for a report. Approving
 *            it again, or an appeal that is approved, gives it back.
 *
 * `posts.status = 'hidden'` is also what the author's own "Archive" writes. Who
 * hid a post is therefore read from the record of the decision.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ApiErrorCode } from "./http.js";
import type { ModerationMetadata } from "./contentOwner.js";
import { logger as rootLogger } from "./logger.js";

type Row = {
  id: string; author_id: string | null; content: string | null; status: string; post_status: string; deleted_at: string | null;
  published_at: string | null; publish_after_exit: boolean | null; exited_geofence_at: string | null; publish_eligible_at: string | null;
};
const COLUMNS = "id, author_id, content, status, post_status, deleted_at, published_at, publish_after_exit, exited_geofence_at, publish_eligible_at";

/** On the record of a decision: that it hid the post, or gave it back. */
const HID = "hid", GAVE_BACK = "gave_back";

/** Where a post goes on when its review ends well. What it was waiting for is still written on it. */
export function afterReview(post: Pick<Row, "published_at" | "publish_after_exit" | "exited_geofence_at" | "publish_eligible_at">, nowMs: number): Record<string, unknown> {
  if (!post.published_at) {
    if (post.publish_after_exit && !post.exited_geofence_at) return { post_status: "pending_location_exit" };
    if (post.publish_eligible_at && Date.parse(post.publish_eligible_at) > nowMs) return { post_status: "pending_delay" };
  }
  return { post_status: "published", published_at: post.published_at ?? new Date(nowMs).toISOString() };
}

/**
 * Is it a moderator who keeps this post from others? The newest record that took
 * it down counts, unless an approval or an appeal gave it back later. `before`:
 * the status that it took away. Null: unreadable.
 */
async function takedown(sc: SupabaseClient, post: { id: string; author_id: string | null }): Promise<{ before: string } | false | null> {
  if (!post.author_id) return false;
  const [records, appeals] = await Promise.all([
    sc.from("moderation_actions").select("action_type, metadata, created_at").eq("target_user_id", post.author_id)
      .in("action_type", ["content_removed", "content_approved"]).eq("metadata->>target_id", post.id).order("created_at", { ascending: false }).limit(200),
    sc.from("appeals").select("updated_at").eq("appellant_id", post.author_id).eq("target_type", "post").eq("target_id", post.id).eq("state", "approved").limit(1),
  ]);
  if (records.error || appeals.error) return null;
  const last = ((records.data ?? []) as { action_type: string; metadata: ModerationMetadata | null; created_at: string }[]).find(({ action_type, metadata }) =>
    metadata?.target_type === "post" && (action_type === "content_approved" ? metadata[GAVE_BACK] === true : metadata["target"] !== "post" || metadata[HID] === true));
  if (last?.action_type !== "content_removed") return false;
  const givenBack = appeals.data?.[0]?.updated_at;
  if (givenBack && Date.parse(givenBack) >= Date.parse(last.created_at)) return false;
  return { before: last.metadata!["previous_status"] === "hidden" ? "hidden" : "active" };
}

export async function heldByModerator(sc: SupabaseClient, post: { id: string; author_id: string | null }): Promise<boolean | null> {
  const held = await takedown(sc, post);
  return held && true;
}

/** What its author is told about a decision (services/notifications/postDecisionNotifier). */
export interface PostNews {
  authorId: string;
  content: string | null;
  /** out: it goes out now. waits: it goes on waiting. back: a moderator gives back what was taken down. */
  what: "out" | "waits_for_leaving" | "waits_for_its_time" | "back" | "not_approved" | "taken_down";
}

type Decision =
  | {
      ok: true; /** It went out by this. */ released: boolean; postStatus: string; /** For the record of the decision. */ record: ModerationMetadata;
      /** Null: nothing changed for its author. */ news: PostNews | null;
      /** For a decision that could not be recorded: the post as it was. Not once it is out, because others have heard of it. */ undo?: () => Promise<void>;
    }
  | { ok: false; code: ApiErrorCode; message: string };

/** Writes what the decision does to the post. The caller records it. */
export async function decideOnPost(sc: SupabaseClient, id: string, action: "approve" | "reject" | "flag", nowMs = Date.now()): Promise<Decision> {
  const read = await sc.from("posts").select(COLUMNS).eq("id", id).maybeSingle();
  if (read.error) return { ok: false, code: "db_error", message: read.error.message };
  const post = read.data as Row | null;
  if (!post) return { ok: false, code: "not_found", message: "Post not found" };
  if (post.status === "deleted" || post.deleted_at) return { ok: false, code: "conflict", message: "This post has been deleted, so there is nothing to decide." };

  const held = action === "flag" || post.status !== "hidden" ? false : await takedown(sc, post);
  if (held === null) return { ok: false, code: "degraded_unavailable", message: "Who hid this post could not be read, so nothing was changed. Please try again." };

  let patch: Record<string, unknown> = {}, record: ModerationMetadata = {}, what: PostNews["what"] | null = null;
  if (action === "reject") {
    patch = { status: "hidden" };
    record = { [HID]: true, previous_status: held ? held.before : post.status };
    if (!held) what = post.post_status === "pending_safety_review" ? "not_approved" : "taken_down";
  } else if (action === "approve") {
    if (post.post_status === "pending_safety_review") {
      patch = afterReview(post, nowMs);
      what = patch["post_status"] === "published" ? "out" : patch["post_status"] === "pending_delay" ? "waits_for_its_time" : "waits_for_leaving";
    }
    if (held) {
      record = { [GAVE_BACK]: true };
      if (held.before === "active") patch["status"] = "active"; // what its author had archived stays in the archive, and is theirs to bring back
      if (what === null || held.before !== "active") what = "back";
    }
  } else if (post.post_status !== "canceled") {
    patch = { post_status: "pending_safety_review" }; // a cancelled post is out nowhere; posted again, it finds this record and goes under review (lib/authorRelease)
  }
  if (Object.keys(patch).length > 0) {
    const { data, error } = await sc.from("posts").update(patch as never).eq("id", id).eq("status", post.status as never).eq("post_status", post.post_status as never).select("id");
    if (error) return { ok: false, code: "db_error", message: error.message };
    if (!data?.length) return { ok: false, code: "conflict", message: "This post has changed in the meantime. Look at it again before you decide." };
  }
  const released = patch["post_status"] === "published";
  return {
    ok: true, released, postStatus: String(patch["post_status"] ?? post.post_status), record,
    news: what && post.author_id ? { authorId: post.author_id, content: post.content, what } : null,
    ...(released || Object.keys(patch).length === 0 ? {} : {
      undo: async () => {
        const back = await sc.from("posts").update({ status: post.status, post_status: post.post_status, published_at: post.published_at } as never).eq("id", id).eq("status", (patch["status"] ?? post.status) as never).eq("post_status", (patch["post_status"] ?? post.post_status) as never);
        if (back.error) rootLogger.error({ err: back.error, postId: id }, "a decision about a post could be neither recorded nor taken back");
      },
    }),
  };
}

/** Whether a record is one of the media review that took the post down (the others that carry `target` never did). */
export const tookPostDown = (metadata: ModerationMetadata | null | undefined): boolean => metadata?.["target"] !== "post" || metadata[HID] === true;
