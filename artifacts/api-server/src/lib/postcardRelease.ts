/**
 * Who may meet the copy of a post that lies in the passport, and with which words.
 *
 * `passport_postcards` is written when the post is made, also when that post
 * still waits until its author has left, and nothing keeps its caption, its
 * town or its audience in step afterwards. So the copy is never asked: every
 * reader that shows it to somebody else, or draws a conclusion from it for
 * them, asks the post, each time. Its words are read from the post for everybody,
 * the author too (`withPostText`): the copy still has what an edit took away. The
 * author's `note` on a card is not a copy; it is served as it is. `can_see_postcard` (4424) is the same rule in
 * the database. The copy's own audience can only narrow it further ("Make
 * private", or an owner who hides one card).
 *
 * The author always has their own copy; the callers do not ask for them.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isPostPublished } from "./postVisibility.js";

type PostState = { status?: string | null; deleted_at?: string | null; post_status?: string | null; visibility?: string | null; content?: string | null };

/** Out for everybody: not waiting, under review or cancelled, not hidden, reported or deleted, and public. */
export function postcardIsOut(post: PostState): boolean {
  return (post.status ?? "active") === "active" && post.deleted_at == null && isPostPublished(post) && (post.visibility ?? "public") === "public";
}

/** As many ids as one address of a request holds. */
const CHUNK = 100;

/** What the posts say now: `ids` are those that are refused, `texts` the words of the others. */
export interface PostAnswer { ids: Set<string>; texts: Map<string, string | null>; unread: boolean }

/**
 * Those of these posts that `holds` refuses, by what they are now, and the words
 * of those that it lets through, out of the same row: words that are written
 * while a post is being closed never go with its earlier, open state. A post that
 * cannot be read is refused, and `unread` says so. A copy whose post is gone cannot be there: it goes
 * with the post (foreign key, ON DELETE CASCADE).
 */
async function ask(postIds: readonly unknown[], read: (ids: string[]) => PromiseLike<{ data: unknown; error: unknown }>, holds: (post: PostState) => boolean): Promise<PostAnswer> {
  const all = [...new Set(postIds.filter((id): id is string => typeof id === "string" && id !== ""))];
  const answer: PostAnswer = { ids: new Set(), texts: new Map(), unread: false };
  for (let at = 0; at < all.length; at += CHUNK) {
    const chunk = all.slice(at, at + CHUNK);
    const { data, error } = await Promise.resolve(read(chunk)).catch((thrown: unknown) => ({ data: null, error: thrown }));
    if (error || !Array.isArray(data)) { answer.unread = true; for (const id of chunk) answer.ids.add(id); continue; }
    for (const post of data as (PostState & { id: unknown })[]) {
      if (holds(post)) answer.texts.set(String(post.id), post.content ?? null); else answer.ids.add(String(post.id));
    }
  }
  return answer;
}

/** The posts whose copy nobody but the author may see now, and the words of the others. */
export async function postsNotOut(sc: SupabaseClient, postIds: readonly unknown[]): Promise<PostAnswer> {
  return ask(postIds, (ids) => sc.from("posts").select("id, status, deleted_at, post_status, visibility, content").in("id", ids), postcardIsOut);
}

/** For the author, who has a copy of each of their posts whatever its state: the words the posts have now. */
export async function postTexts(sc: SupabaseClient, postIds: readonly unknown[]): Promise<Pick<PostAnswer, "texts" | "unread">> {
  return ask(postIds, (ids) => sc.from("posts").select("id, content").in("id", ids), () => true);
}

/** An author's list whose texts could not be read is an error, as an unread list is: a card that lost its words, or has old ones, would look like a failed edit. */
export const POSTCARD_TEXTS_UNREAD = "The texts of the postcards could not be read";

/** These copies with the words of their posts. What a copy itself says is never handed on, also when its post was not found. */
export function withPostText<T extends { post_id?: unknown }>(copies: readonly T[], texts: ReadonlyMap<string, string | null>): (T & { caption: string | null })[] {
  return copies.map((copy) => ({ ...copy, caption: texts.get(String(copy.post_id)) ?? null }));
}

/**
 * The posts that were never released: they wait, are under review or were
 * cancelled. Until then a copy is no evidence, for anybody else, that its
 * author was there. A post that was out and is hidden or deleted later is not
 * among them: a stamp that was earned stays earned.
 */
export async function postsNotReleased(sc: SupabaseClient, postIds: readonly unknown[]): Promise<Pick<PostAnswer, "ids" | "unread">> {
  return ask(postIds, (ids) => sc.from("posts").select("id, status, deleted_at, post_status, visibility").in("id", ids), isPostPublished);
}
