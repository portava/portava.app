/**
 * postPlaceDisclosure — mapPublicPost's place decision, carried to the post
 * readers census-media §42.6 left open (census-media §43).
 *
 * What the author chose is decided by `postPlaceWithheld` (lib/postSchemas), itself
 * defined as "mapPublicPost does not hand back the row it was given"; a place near a
 * hidden gem is decided by `gemPlaceTest` below. This module adds the two things
 * every remaining reader needs around those decisions:
 *
 *   1. THE OWNER BYPASS, written once. An author always sees their own post in
 *      full; every other viewer — a stranger, a follower, an anonymous caller,
 *      a viewer the caller could not identify — gets the rule.
 *
 *   2. AN INTERNAL MARK for readers whose place is still needed INSIDE the
 *      server after the decision is known (Compass's live constraints and
 *      place-affinity boost, the Wall's discovery explanation, intent steer,
 *      Live strip assembly and context threads). The mark is a SYMBOL-keyed
 *      property: `JSON.stringify` skips symbol keys, so it can never reach a
 *      response, a cache row or a log line; object spread copies it, so it
 *      survives the pipelines' shallow copies. It is set ONLY on a row the rule
 *      withholds, so a `none`-mode object is byte-for-byte what it was — not
 *      even an extra symbol key.
 *
 * The serialisation boundary of each reader then strips the place from a
 * marked object unless the viewer is the mark's author. Order, membership and
 * scoring upstream of that boundary read the same place they always read.
 *
 * Like mapPublicPost, a row whose `location_privacy_mode` was not SELECTed
 * reads as `none`. Every caller must SELECT it (and `post_status`, so a
 * released delayed post is not mistaken for an unreleased one — that mistake
 * fails closed, never open).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { gemCeilingAtPlace, loadGemPlaceContext } from "./mediaLocationVisibility.js";
import { logger } from "./logger.js";
import { mapPublicPost, postPlaceWithheld, postTownWithheld } from "./postSchemas.js";

/** The row shape the rule reads. */
export interface PostPlaceRow {
  author_id?: unknown;
  location_privacy_mode?: unknown;
  post_status?: unknown;
}

/**
 * Is this post's place withheld from THIS viewer? False for the author (the
 * owner bypass), otherwise exactly `postPlaceWithheld(row)`. A viewer that is
 * absent (anonymous) or empty is never the author.
 */
export function postPlaceWithheldFrom(row: PostPlaceRow, viewerId: string | null | undefined): boolean {
  if (typeof viewerId === "string" && viewerId.length > 0 && row.author_id != null && String(row.author_id) === viewerId) {
    return false;
  }
  return postPlaceWithheld(row);
}

/** The internal mark's key. Never serialised (symbol keys are skipped by JSON). */
export const POST_PLACE_WITHHELD: unique symbol = Symbol("census-media §43: post place withheld");

/** What the mark records: whose post it is, so the boundary can apply the owner bypass. */
export interface PostPlaceWithheldMark {
  authorId: string;
}

/**
 * The mark for a post row, to spread into the object that carries its place:
 * `{ [POST_PLACE_WITHHELD]: { authorId } }` when the rule withholds the place,
 * `{}` otherwise — so spreading it into a `none`-mode object changes nothing.
 */
export function postPlaceMark(row: PostPlaceRow): { [POST_PLACE_WITHHELD]?: PostPlaceWithheldMark } {
  if (!postPlaceWithheld(row)) return {};
  return { [POST_PLACE_WITHHELD]: { authorId: row.author_id == null ? "" : String(row.author_id) } };
}

/**
 * `ref` with the mark added when the rule withholds `row`'s place, else `ref`
 * itself (the same object). Null stays null. `nearGem`: the place is near a
 * hidden gem (gemPlaceTest below), which withholds it in the same way.
 */
export function withPostPlaceMark<T extends object>(ref: T | null, row: PostPlaceRow, nearGem = false): T | null {
  if (ref == null || !(nearGem || postPlaceWithheld(row))) return ref;
  return { ...ref, [POST_PLACE_WITHHELD]: { authorId: row.author_id == null ? "" : String(row.author_id) } };
}

/**
 * Does a marked object's place have to be withheld from this viewer? False for
 * an unmarked object (the rule did not withhold it) and for the mark's author.
 * A mark with no known author is withheld from everyone.
 */
export function postPlaceMarkedWithheldFrom(obj: unknown, viewerId: string | null | undefined): boolean {
  if (obj == null || typeof obj !== "object") return false;
  const mark = (obj as { [POST_PLACE_WITHHELD]?: PostPlaceWithheldMark })[POST_PLACE_WITHHELD];
  if (!mark) return false;
  if (typeof viewerId === "string" && viewerId.length > 0 && mark.authorId === viewerId) return false;
  return true;
}

/**
 * Is a canonical place near a hidden gem that others may not be shown? Read once
 * for a page of places, by their registered positions (which stay here), so the
 * place that IS the gem is answered as its neighbours are. What cannot be read
 * is near: every place of the page is then withheld.
 */
export async function gemPlaceTest(sc: SupabaseClient, placeIds: readonly string[]): Promise<(placeId: string | null | undefined) => boolean> {
  try {
    const near = await loadGemPlaceContext(sc, placeIds.map((placeId) => ({ placeId })));
    return (placeId) => placeId != null && gemCeilingAtPlace(near, { placeId }) !== null;
  } catch (err) {
    logger.warn({ err, code: "gem_places_unreadable" }, "posts: whether these places are near a hidden gem is unknown; they are withheld");
    return () => true;
  }
}

/** Where a post is, as its own page judges it: by the place it is tagged with, and by the point it shows. */
export interface PostPointRow { canonical_place_id?: string | null; public_lat?: number | null; public_lng?: number | null }

/**
 * gemPlaceTest for posts whose place is read from the post itself, for a reader
 * that shows a copy of it: is this post near a hidden gem that others may not be
 * shown? Then its own page does not name the venue (gemProtectPost, routes/posts),
 * and neither may the copy. The post's city and country stay, as there. What
 * cannot be read is near.
 */
export async function gemPostTest(sc: SupabaseClient, posts: readonly PostPointRow[]): Promise<(post: PostPointRow) => boolean> {
  const at = (post: PostPointRow) => ({ placeId: post.canonical_place_id ?? null, lat: post.public_lat ?? null, lng: post.public_lng ?? null });
  try {
    const near = await loadGemPlaceContext(sc, posts.map(at));
    return (post) => gemCeilingAtPlace(near, at(post)) !== null;
  } catch (err) {
    logger.warn({ err, code: "gem_places_unreadable" }, "postcards: whether these posts are near a hidden gem is unknown; their venues are withheld");
    return () => true;
  }
}

// ── Mode `hidden`: town and country too (owner decision 2026-12-26) ───────────

/** Are this post's town and country withheld from THIS viewer as well? Never from its author. */
export function postTownWithheldFrom(row: PostPlaceRow, viewerId: string | null | undefined): boolean {
  return postTownWithheld(row) && postPlaceWithheldFrom(row, viewerId);
}

/**
 * A post row as a reader may work with it for THIS viewer: the same object, or,
 * when the town is withheld from them, a copy without any place.
 *
 * Applied where the rows are READ, not where they are served. A town that is
 * still in the row is told in many ways: a label, a reason ("Popular in ..."), a
 * place on a list that is chosen by town, an order. A row that no longer has it
 * can tell none of them. (The other withholding modes keep the town, and their
 * venue is stripped at the response: census-media §43.)
 */
export function postRowForViewer<T extends PostPlaceRow>(row: T, viewerId: string | null | undefined): T {
  return postTownWithheldFrom(row, viewerId) ? (mapPublicPost(row) as T) : row;
}

/**
 * A post's media as THIS viewer may be given it. A stamp that is drawn on a
 * photo carries the name of its town, so it goes with the town.
 */
export function postMediaForViewer<M extends object>(media: M[], row: PostPlaceRow, viewerId: string | null | undefined): M[];
export function postMediaForViewer<M extends object>(media: M[] | null, row: PostPlaceRow, viewerId: string | null | undefined): M[] | null;
export function postMediaForViewer<M extends object>(media: M[] | null, row: PostPlaceRow, viewerId: string | null | undefined): M[] | null {
  return media && postTownWithheldFrom(row, viewerId) ? media.map((one) => ({ ...one, stamp_overlay: null })) : media;
}
