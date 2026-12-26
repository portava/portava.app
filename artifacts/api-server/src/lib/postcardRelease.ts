/**
 * Who may meet the copy of a post that lies in the passport.
 *
 * `passport_postcards` is written when the post is made, also when that post
 * still waits until its author has left, and nothing keeps its caption, its
 * town or its audience in step afterwards. So the copy is never asked: every
 * reader that shows it to somebody else, or draws a conclusion from it for
 * them, asks the post, each time. `can_see_postcard` (4424) is the same rule in
 * the database. The copy's own audience can only narrow it further ("Make
 * private", or an owner who hides one card).
 *
 * The author always has their own copy; the callers do not ask for them.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isPostPublished } from "./postVisibility.js";

type PostState = { status?: string | null; deleted_at?: string | null; post_status?: string | null; visibility?: string | null };

/** Out for everybody: not waiting, under review or cancelled, not hidden, reported or deleted, and public. */
export function postcardIsOut(post: PostState): boolean {
  return (post.status ?? "active") === "active" && post.deleted_at == null && isPostPublished(post) && (post.visibility ?? "public") === "public";
}

/** As many ids as one address of a request holds. */
const CHUNK = 100;

/**
 * Those of these posts that `holds` refuses, by what they are now. One that
 * cannot be read is refused, and `unread` says so. A copy whose post is gone cannot be there: it goes
 * with the post (foreign key, ON DELETE CASCADE).
 */
async function refused(sc: SupabaseClient, postIds: readonly unknown[], holds: (post: PostState) => boolean): Promise<{ ids: Set<string>; unread: boolean }> {
  const all = [...new Set(postIds.filter((id): id is string => typeof id === "string" && id !== ""))];
  const ids = new Set<string>();
  let unread = false;
  for (let at = 0; at < all.length; at += CHUNK) {
    const chunk = all.slice(at, at + CHUNK);
    const { data, error } = await Promise.resolve(sc.from("posts").select("id, status, deleted_at, post_status, visibility").in("id", chunk))
      .catch((thrown: unknown) => ({ data: null, error: thrown }));
    if (error || !Array.isArray(data)) { unread = true; for (const id of chunk) ids.add(id); continue; }
    for (const post of data as (PostState & { id: unknown })[]) if (!holds(post)) ids.add(String(post.id));
  }
  return { ids, unread };
}

/** The posts whose copy nobody but the author may see now. */
export async function postsNotOut(sc: SupabaseClient, postIds: readonly unknown[]): Promise<{ ids: Set<string>; unread: boolean }> {
  return refused(sc, postIds, postcardIsOut);
}

/**
 * The posts that were never released: they wait, are under review or were
 * cancelled. Until then a copy is no evidence, for anybody else, that its
 * author was there. A post that was out and is hidden or deleted later is not
 * among them: a stamp that was earned stays earned.
 */
export async function postsNotReleased(sc: SupabaseClient, postIds: readonly unknown[]): Promise<{ ids: Set<string>; unread: boolean }> {
  return refused(sc, postIds, isPostPublished);
}
