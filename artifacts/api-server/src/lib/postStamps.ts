/**
 * postStamps — a post has one stamp per person, wherever it was given.
 *
 * Watch, the Grid and the media viewer stored a stamp on a post as
 * entity_type 'media', the post's own page as 'post'. So the same post had two
 * counts, and a person could hold two stamps on it. Owner decision, 2027-01-02:
 * a stamp in Watch and a stamp on the post's own page are the same stamp.
 *
 *   - Written: a stamp on a post is stored as 'post', also when the caller says
 *     'media' (the media item's id IS the post's id), and not at all while the
 *     person still has one of either type.
 *   - Removed: both types go, or the older one would bring the stamp back.
 *   - Read: both types, and a person who has both counts ONCE.
 *
 * The rows stored as 'media' before this stay where they are. 'media' is also
 * the type of a hidden gem stamped from a media surface; that id is no post's,
 * so nothing here counts it for one.
 */
import { FailedSources, countRowsPerId, exactCount, known, readWhole, afterKey, viewerRowIds, type Read } from "./feedReads.js";

/** The types under which a stamp on a post is, or was, stored. */
export const POST_STAMP_TYPES = ["post", "media"] as const;

/** The types to read, or to remove, for a stamp asked for as `entityType`. */
export function storedStampTypes(entityType: string): readonly string[] {
  return (POST_STAMP_TYPES as readonly string[]).includes(entityType) ? POST_STAMP_TYPES : [entityType];
}

/** Ids per `in (…)` — keeps the request URL small. */
const CHUNK = 150;

interface StampRow { id: string; entity_id: string; user_id: string }

/**
 * How many people stamped each post of one page. Rows are read whole, by key;
 * every id gets an entry; a failed or cut read is no count at all.
 *
 * `authorOf` leaves out the author's own stamp, for a caller that ranks: an
 * author may stamp their own post, and must not lift it by doing so.
 */
export async function countPostStampers(
  sc: any,
  ids: readonly string[],
  authorOf?: ReadonlyMap<string, string>,
): Promise<Read<Map<string, number>>> {
  const unique = [...new Set(ids)];
  const people = new Map<string, Set<string>>(unique.map((id) => [id, new Set<string>()]));
  if (unique.length > 0) {
    const base = () => sc.from("content_stamps").select("id, entity_id, user_id", { count: "exact" })
      .in("entity_id", unique).in("entity_type", POST_STAMP_TYPES);
    const rows = await readWhole<StampRow>(
      (after, size) => afterKey(base().order("id", { ascending: true }).limit(size), "id", after),
      (r) => String(r.id),
      { first: base },
    );
    if (!rows.ok) return rows;
    for (const r of rows.value) {
      if (authorOf?.get(String(r.entity_id)) === r.user_id) continue;
      people.get(String(r.entity_id))?.add(String(r.user_id));
    }
  }
  return { ok: true, value: new Map([...people].map(([id, who]) => [id, who.size])) };
}

/**
 * How many stamps these posts have together, a person once per post. Counted by
 * Postgres; rows are read only where a post has stamps of both types, which
 * only posts stamped before the two became one can have.
 */
export async function countPostStamps(sc: any, ids: readonly string[]): Promise<Read<number>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return { ok: true, value: 0 };
  const count = (types: readonly string[]) => exactCount(
    sc.from("content_stamps").select("id", { count: "exact", head: true }).in("entity_id", unique).in("entity_type", types),
  );
  const [all, older] = await Promise.all([count(POST_STAMP_TYPES), count(["media"])]);
  if (!all.ok) return all;
  if (!older.ok) return older;
  if (older.value === 0 || older.value >= all.value) return all;

  const base = () => sc.from("content_stamps").select("id, entity_id, user_id", { count: "exact" })
    .in("entity_id", unique).eq("entity_type", "media");
  const rows = await readWhole<StampRow>(
    (after, size) => afterKey(base().order("id", { ascending: true }).limit(size), "id", after),
    (r) => String(r.id),
    { first: base },
  );
  if (!rows.ok) return rows;
  let twice = 0;
  for (let i = 0; i < rows.value.length; i += CHUNK) {
    const part = rows.value.slice(i, i + CHUNK);
    const pairs = new Set(part.map((r) => `${r.entity_id}:${r.user_id}`));
    const same = () => sc.from("content_stamps").select("id, entity_id, user_id", { count: "exact" })
      .in("entity_id", [...new Set(part.map((r) => r.entity_id))])
      .in("user_id", [...new Set(part.map((r) => r.user_id))])
      .eq("entity_type", "post");
    const found = await readWhole<StampRow>(
      (after, size) => afterKey(same().order("id", { ascending: true }).limit(size), "id", after),
      (r) => String(r.id),
      { first: same },
    );
    if (!found.ok) return found;
    twice += found.value.filter((r) => pairs.has(`${r.entity_id}:${r.user_id}`)).length;
  }
  return { ok: true, value: all.value - twice };
}

/** What a tile shows of a post's stamps. Null: could not be read, and named in `failed` — never 0 or "not stamped". */
export type PostStampState = { count: number | null; own: boolean | null };

/** The stamp state of one page of posts, for one viewer. */
export async function loadPostStampStates(
  sc: any, ids: readonly string[], viewerId: string, failed: FailedSources,
): Promise<(id: string) => PostStampState> {
  const [countRead, ownRead] = await Promise.all([
    countPostStampers(sc, ids),
    viewerRowIds(sc, "content_stamps", "entity_id", ids, (q) => q.eq("user_id", viewerId).in("entity_type", POST_STAMP_TYPES)),
  ]);
  const counts = known(countRead, failed, "content_stamps"), own = known(ownRead, failed, "content_stamps");
  return (id) => ({ count: counts ? (counts.get(id) ?? 0) : null, own: own ? own.has(id) : null });
}

/** The same for a page of hidden gems, whose stamps are kept as 'gem'. The Gems feed answered 0 and "not stamped" for every one. */
export async function loadGemStampStates(
  sc: any, ids: readonly string[], viewerId: string, failed: FailedSources,
): Promise<(id: string) => PostStampState> {
  const [countRead, ownRead] = await Promise.all([
    countRowsPerId(sc, "content_stamps", "entity_id", ids, (q) => q.eq("entity_type", "gem")),
    viewerRowIds(sc, "content_stamps", "entity_id", ids, (q) => q.eq("user_id", viewerId).eq("entity_type", "gem")),
  ]);
  const counts = known(countRead, failed, "content_stamps"), own = known(ownRead, failed, "content_stamps");
  return (id) => ({ count: counts ? (counts.get(id) ?? 0) : null, own: own ? own.has(id) : null });
}

/**
 * The posts this person has stamped, each once, newest stamp first. An id stored
 * as 'media' may be a hidden gem's, so those are looked up among the posts.
 */
export async function readStampedPostIds(
  sc: any, userId: string, limit: number,
): Promise<{ data: string[] | null; error: { message: string } | null }> {
  const { data, error } = await sc
    .from("content_stamps")
    .select("entity_id, entity_type")
    .eq("user_id", userId)
    .in("entity_type", POST_STAMP_TYPES)
    .order("created_at", { ascending: false })
    .limit(limit * 2); // at most two stored stamps a post
  if (error) return { data: null, error };
  const rows = (data ?? []) as Array<{ entity_id: string; entity_type: string }>;
  const ids = [...new Set(rows.map((r) => r.entity_id))];
  const posts = new Set(rows.filter((r) => r.entity_type !== "media").map((r) => r.entity_id));
  const unsure = ids.filter((id) => !posts.has(id));
  for (let i = 0; i < unsure.length; i += CHUNK) {
    const found = await sc.from("posts").select("id").in("id", unsure.slice(i, i + CHUNK));
    if (found.error) return { data: null, error: found.error };
    for (const p of (found.data ?? []) as Array<{ id: string }>) posts.add(p.id);
  }
  return { data: ids.filter((id) => posts.has(id)).slice(0, limit), error: null };
}

/**
 * Of one page of a post's stamps, newest first, those to list: a person once, at
 * their newest. Who stamped both in Watch and on the page before the two became
 * one has two rows, perhaps on two pages. Null when that cannot be read.
 */
export async function newestStampPerPerson<R extends { user_id: string; created_at: string }>(
  sc: any, postId: string, page: readonly R[],
): Promise<R[] | null> {
  const first = new Map<string, R>();
  for (const r of page) if (!first.has(r.user_id)) first.set(r.user_id, r);
  if (first.size === 0) return [];
  const { data, error } = await sc.from("content_stamps").select("user_id, created_at")
    .in("entity_type", POST_STAMP_TYPES).eq("entity_id", postId).in("user_id", [...first.keys()]);
  if (error) return null;
  for (const r of (data ?? []) as R[]) if (r.created_at > (first.get(r.user_id)?.created_at ?? r.created_at)) first.delete(r.user_id);
  return [...first.values()];
}
