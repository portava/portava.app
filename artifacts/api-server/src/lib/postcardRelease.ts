/**
 * Who may meet the copy of a post that lies in the passport, and what it says.
 *
 * `passport_postcards` is written when the post is made, also when that post
 * still waits until its author has left, and nothing keeps its caption, its
 * town or its audience in step afterwards. So the copy is never asked: every
 * reader that shows it to somebody else, or draws a conclusion from it for
 * them, asks the post, each time. Its words are read from the post for everybody,
 * the author too: the copy still has what an edit took away. Its place is read from
 * the post for others, because a post that is released without its location has none
 * any more; the author's own list keeps the place, as their record of it. The
 * author's `note` on a card is not a copy; it is served as it is. `can_see_postcard` (4425) is the same rule in
 * the database. The copy's own audience can only narrow it further ("Make
 * private", or an owner who hides one card).
 *
 * The author always has their own copy; the callers do not ask for them.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isPostPublished } from "./postVisibility.js";

type PostState = { status?: string | null; deleted_at?: string | null; post_status?: string | null; visibility?: string | null };

/** What a card takes from its post. The place only where the reader asks for it. */
export interface PostSays { caption: string | null; location_name?: string | null; location_city?: string | null; location_country?: string | null }

/** Out for everybody: not waiting, under review or cancelled, not hidden, reported or deleted, and public. */
export function postcardIsOut(post: PostState): boolean {
  return (post.status ?? "active") === "active" && post.deleted_at == null && isPostPublished(post) && (post.visibility ?? "public") === "public";
}

/** As many ids as one address of a request holds. */
const CHUNK = 100;

/** `ids` are the posts that are refused, `says` what the others say now. */
export interface PostAnswer { ids: Set<string>; says: Map<string, PostSays>; unread: boolean }

/** The author's copies: the place on them is their own. */
const words = (post: any): PostSays => ({ caption: post.content ?? null });
const wordsAndPlace = (post: any): PostSays => ({ ...words(post), location_name: post.location_name ?? null, location_city: post.location_city ?? null, location_country: post.location_country ?? null });

/**
 * Those of these posts that `holds` refuses, by what they are now, and what those
 * say that it lets through, out of the same row: words that are written
 * while a post is being closed never go with its earlier, open state. A post that
 * cannot be read is refused, and `unread` says so. A copy whose post is gone cannot be there: it goes
 * with the post (foreign key, ON DELETE CASCADE).
 */
async function ask(postIds: readonly unknown[], read: (ids: string[]) => PromiseLike<{ data: unknown; error: unknown }>, holds: (post: PostState) => boolean, says = words): Promise<PostAnswer> {
  const all = [...new Set(postIds.filter((id): id is string => typeof id === "string" && id !== ""))];
  const answer: PostAnswer = { ids: new Set(), says: new Map(), unread: false };
  for (let at = 0; at < all.length; at += CHUNK) {
    const chunk = all.slice(at, at + CHUNK);
    const { data, error } = await Promise.resolve(read(chunk)).catch((thrown: unknown) => ({ data: null, error: thrown }));
    if (error || !Array.isArray(data)) { answer.unread = true; for (const id of chunk) answer.ids.add(id); continue; }
    for (const post of data as (PostState & { id: unknown })[]) {
      if (holds(post)) answer.says.set(String(post.id), says(post)); else answer.ids.add(String(post.id));
    }
  }
  return answer;
}

/** The posts whose copy nobody but the author may see now, and what the others say, with their place. */
export async function postsNotOut(sc: SupabaseClient, postIds: readonly unknown[]): Promise<PostAnswer> {
  return ask(postIds, (ids) => sc.from("posts").select("id, status, deleted_at, post_status, visibility, content, location_name, location_city, location_country").in("id", ids), postcardIsOut, wordsAndPlace);
}

/** For the author, who has a copy of each of their posts whatever its state: the words the posts have now. */
export async function postTexts(sc: SupabaseClient, postIds: readonly unknown[]): Promise<Pick<PostAnswer, "says" | "unread">> {
  return ask(postIds, (ids) => sc.from("posts").select("id, content").in("id", ids), () => true);
}

/** An author's list whose texts could not be read is an error, as an unread list is: a card that lost its words, or has old ones, would look like a failed edit. */
export const POSTCARD_TEXTS_UNREAD = "The texts of the postcards could not be read";

/** These copies as their posts are now. The words of a copy itself are never handed on, also when its post was not found. */
export function asPostSays<T extends { post_id?: unknown }>(copies: readonly T[], says: ReadonlyMap<string, PostSays>): (T & PostSays)[] {
  return copies.map((copy) => ({ ...copy, ...(says.get(String(copy.post_id)) ?? { caption: null }) }));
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
