/**
 * Where else is an uploaded file used?
 *
 * The clean-up of stories asks before it deletes a file (services/stories/storyRetention.ts).
 * The server lets a person put one upload in many places, so the list below has every column
 * that a request can fill with an upload and that somebody is then shown.
 * test/fileUses.test.ts holds it against the lists account deletion keeps
 * (services/accountDeletion), so a new column needs a decision here as well.
 *
 * The clean-up only. It says which rows hold a file, whoever may see them, so it is no
 * answer to who may open the file: that is lib/mediaAccess.ts.
 *
 * ── A USE TOO MANY KEEPS A FILE, ONE TOO FEW DESTROYS IT ─────────────────────
 * So a row counts whoever made it: the crew of a trip that was handed over keeps the cover
 * its first organiser uploaded. A row counts whatever its audience and state. The only rows
 * that do not count are deleted ones that nobody can bring back: a message, a highlight, a post
 * and a postcard (one way to delete a post sets only its `status`), and a contribution taken out
 * of a shared moment. What a moderator removed is not one of them: see inRemovedPosts.
 *
 * Left out on purpose: `intel_evidence.reference`, which is sealed and cannot be compared
 * (the app uploads anew for each report from the map), the media record of the file
 * (`media_assets`), which is no use of it, and copies with a path of their own.
 */
import { ownerFromPath, publicUrlFor } from "../mediaAccess.js";

export type FileUse =
  /** A named live row holds this file. */
  | { kind: "referenced"; detail: string }
  /** A place could not be read, so whether anything holds the file is UNKNOWN. Never a reason to delete. */
  | { kind: "unverifiable"; detail: string };

/**
 * How a column names a file. `address`: `<bucket>/<path>` or the full address. `path`: without
 * the bucket. `list`: an array of addresses. `within`: anywhere in a text, in any spelling;
 * nothing can index that, so it is for small tables and for the rows of one person.
 */
type Place = { table: string; column: string; how: "address" | "path" | "list" | "within"; rows: (sc: any, owner: string | null) => any };

/** Each read is written out, so that the checks which compare the source with the schema can see it. */
export const FILE_PLACES: readonly Place[] = [
  { table: "highlights", column: "media_url", how: "address", rows: (sc) => sc.from("highlights").select("media_url").is("deleted_at", null) },
  { table: "highlights", column: "media_thumbnail_url", how: "address", rows: (sc) => sc.from("highlights").select("media_thumbnail_url").is("deleted_at", null) },
  { table: "memory_items", column: "media_url", how: "address", rows: (sc) => sc.from("memory_items").select("media_url") },
  { table: "passport_memories", column: "photo_url", how: "address", rows: (sc) => sc.from("passport_memories").select("photo_url") },
  { table: "passport_postcards", column: "media_url", how: "address", rows: (sc) => sc.from("passport_postcards").select("media_url").is("deleted_at", null).neq("status", "deleted") },
  { table: "posts", column: "media_urls", how: "list", rows: (sc) => sc.from("posts").select("media_urls").is("deleted_at", null).neq("status", "deleted") },
  { table: "posts", column: "media_thumbnail_url", how: "address", rows: (sc) => sc.from("posts").select("media_thumbnail_url").is("deleted_at", null).neq("status", "deleted") },
  { table: "post_media", column: "storage_path", how: "path", rows: (sc) => sc.from("post_media").select("storage_path, posts!inner(status, deleted_at)").is("posts.deleted_at", null).neq("posts.status", "deleted") },
  { table: "post_media", column: "thumbnail_storage_path", how: "path", rows: (sc) => sc.from("post_media").select("thumbnail_storage_path, posts!inner(status, deleted_at)").is("posts.deleted_at", null).neq("posts.status", "deleted") },
  { table: "post_media", column: "feed_storage_path", how: "path", rows: (sc) => sc.from("post_media").select("feed_storage_path, posts!inner(status, deleted_at)").is("posts.deleted_at", null).neq("posts.status", "deleted") },
  { table: "messages", column: "media_url", how: "address", rows: (sc) => sc.from("messages").select("media_url").is("deleted_at", null) },
  { table: "messages", column: "media_thumbnail_url", how: "address", rows: (sc) => sc.from("messages").select("media_thumbnail_url").is("deleted_at", null) },
  // An album and a GIF keep their files inside the text of the message. The text is searched and not read out.
  { table: "messages", column: "body", how: "within", rows: (sc, owner) => sc.from("messages").select("id").eq("sender_id", owner).in("msg_type", ["media_album", "gif"]).is("deleted_at", null) },
  { table: "shared_moment_contributions", column: "media_assets.storage_path", how: "path", rows: (sc) => sc.from("shared_moment_contributions").select("media_assets!inner(storage_path)").neq("status", "removed") },
  { table: "trips", column: "cover_url", how: "within", rows: (sc) => sc.from("trips").select("cover_url") },
  { table: "events", column: "cover_url", how: "within", rows: (sc) => sc.from("events").select("cover_url") },
  { table: "event_drafts", column: "data->>coverUrl", how: "within", rows: (sc) => sc.from("event_drafts").select("data") },
  { table: "event_media", column: "media_url", how: "within", rows: (sc) => sc.from("event_media").select("media_url") },
  { table: "event_posts", column: "media_urls", how: "list", rows: (sc) => sc.from("event_posts").select("media_urls") },
  { table: "collections", column: "cover_url", how: "within", rows: (sc) => sc.from("collections").select("cover_url") },
  { table: "hidden_gems", column: "image_url", how: "within", rows: (sc) => sc.from("hidden_gems").select("image_url") },
  { table: "discovery_places", column: "photos", how: "list", rows: (sc) => sc.from("discovery_places").select("photos") },
  { table: "reviews", column: "photos", how: "list", rows: (sc) => sc.from("reviews").select("photos") },
  { table: "rent_buddy_reviews", column: "photos", how: "list", rows: (sc) => sc.from("rent_buddy_reviews").select("photos") },
  { table: "rent_buddy_profiles", column: "cover_photo_url", how: "within", rows: (sc) => sc.from("rent_buddy_profiles").select("cover_photo_url") },
  { table: "rent_buddy_profiles", column: "gallery_urls", how: "list", rows: (sc) => sc.from("rent_buddy_profiles").select("gallery_urls") },
  { table: "rent_buddy_profiles", column: "intro_video_url", how: "within", rows: (sc) => sc.from("rent_buddy_profiles").select("intro_video_url") },
  { table: "profiles", column: "avatar_url", how: "within", rows: (sc, owner) => sc.from("profiles").select("avatar_url").eq("id", owner) },
  { table: "profiles", column: "cover_photo_url", how: "within", rows: (sc, owner) => sc.from("profiles").select("cover_photo_url").eq("id", owner) },
  { table: "appeals", column: "evidence_url", how: "within", rows: (sc) => sc.from("appeals").select("evidence_url") },
  // What somebody reported has to stay for whoever looks into it, also when its sender deletes everything else.
  { table: "moderation_reports", column: "image_url", how: "within", rows: (sc) => sc.from("moderation_reports").select("image_url") },
  { table: "moderation_reports", column: "details", how: "within", rows: (sc) => sc.from("moderation_reports").select("id") },
  { table: "telegraph_report_evidence", column: "media_url_snapshot", how: "within", rows: (sc) => sc.from("telegraph_report_evidence").select("media_url_snapshot") },
  { table: "telegraph_report_evidence", column: "body_snapshot", how: "within", rows: (sc) => sc.from("telegraph_report_evidence").select("report_id") },
  { table: "telegraph_report_evidence", column: "context->>messages", how: "within", rows: (sc) => sc.from("telegraph_report_evidence").select("report_id") },
];

/** A file to ask about. `key`: what the answer calls it. `path` is null for an address that is no file of ours. */
export type AskedFile = { key: string; addresses: readonly string[]; path: string | null };

/** The spellings under which rows hold one stored file. `stored`: the one that is already known. */
export function askedFile(key: string, bucket: string, path: string, stored?: string): AskedFile {
  const bare = `${bucket}/${path}`, full = publicUrlFor(bucket, path) ?? bare;
  return { key, path, addresses: [...new Set([stored ?? bare, bare, full, encodeURI(bare), encodeURI(full)])] };
}

/** Names asked for in one read. The question travels in an address, which must not get too long: some servers take 8 KB of it, and long names fill that with fewer. */
const NAMES_PER_READ = 60, LETTERS_PER_READ = 5_500;
/** Rows taken from one read. The database cuts an answer at 1000 and does not say so; below that, a full answer shows. */
const ROWS_PER_READ = 500;
const PLAIN = /^[\w.:/-]+$/;

/** Names in portions for one read each. One with other signs is asked for alone, because a list in an address needs escapes of its own. */
export function portionsOf(names: readonly string[]): string[][] {
  const plain = names.filter((name) => PLAIN.test(name));
  const other = names.filter((name) => !PLAIN.test(name));
  return [...other.map((name) => [name]), ...partsThatFit(plain)];
}
export const anyOf = (query: any, column: string, names: readonly string[]): any => (names.length === 1 ? query.eq(column, names[0]) : query.in(column, names));
/** An array for the database, with every element in quotes: a comma in a file name would otherwise make two of it. */
const arrayOf = (names: readonly string[]): string => `{${names.map((name) => `"${name.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;

const textsIn = (value: unknown): string[] => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(textsIn) : []);

/** Which of these names the column holds. Throws what the database answers when it does not answer the question. */
async function namesHeld(sc: any, place: Place, names: readonly string[]): Promise<string[]> {
  const rows = place.rows(sc, null);
  const { data, error } = await (place.how === "list" ? rows.overlaps(place.column, arrayOf(names)) : anyOf(rows, place.column, names)).limit(ROWS_PER_READ);
  if (error || !Array.isArray(data)) throw error ?? new Error("no rows in the answer");
  if (names.length === 1) return data.length > 0 ? [...names] : [];
  const texts = new Set(textsIn(data)), held = names.filter((name) => texts.has(name));
  if (data.length < ROWS_PER_READ) return held;
  // The answer may have been cut: one file with many rows can hide the only row of another.
  const rest = names.filter((name) => !texts.has(name)), half = Math.ceil(rest.length / 2);
  for (const part of [rest.slice(0, half), rest.slice(half)]) if (part.length > 0) held.push(...await namesHeld(sc, place, part));
  return held;
}

/** Whether the column has this path somewhere in its text. Any sign that a spelling may write in another way matches anything. */
async function isWithin(sc: any, place: Place, path: string): Promise<boolean> {
  const { data, error } = await place.rows(sc, ownerFromPath(path)).ilike(place.column, `%${path.replace(/[^\w./-]+/g, "%")}%`).limit(1);
  if (error || !Array.isArray(data)) throw error ?? new Error("no rows in the answer");
  return data.length > 0;
}

/** Every row of a question, in pages by `id`: the database cuts a long answer and does not say so. */
export async function everyRow(question: () => any): Promise<any[]> {
  const rows: any[] = [];
  for (let after = ""; ;) {
    const page = question().order("id", { ascending: true }).limit(ROWS_PER_READ);
    const { data, error } = await (after ? page.gt("id", after) : page);
    if (error || !Array.isArray(data)) throw error ?? new Error("no rows in the answer");
    rows.push(...data);
    if (data.length < ROWS_PER_READ) return rows;
    after = String(data.at(-1).id);
  }
}

/** The audited removal of reported content (migration 4004). */
const REMOVAL_COMMAND = "REMOVE_REPORTED_CONTENT_V1";

/**
 * Which of these files a post holds that a moderator removed. An approved appeal gives the post
 * back (services/appeals/resolveAppeal.ts), and its photo has to be there then. The removal
 * writes the same words into the post as its author's own "Delete", so the record of the
 * removal is asked: it carries the moment that the post was deleted at. With another moment
 * its author deleted it later themselves, and nobody brings it back. So it is with highlights.
 */
async function inRemovedPosts(sc: any, files: readonly AskedFile[]): Promise<string[]> {
  const authors = new Set(files.flatMap(({ path }) => (path === null ? [] : ownerFromPath(path) ?? [])));
  const moments = new Set<string>();
  for (const names of portionsOf([...authors])) {
    const records = await everyRow(() => sc.from("moderation_actions").select("id, created_at, metadata").in("target_user_id", names)
      .eq("action_type", "content_removed").eq("metadata->>command", REMOVAL_COMMAND).in("metadata->>target_type", ["post", "highlight"]));
    for (const { created_at, metadata } of records) moments.add(`${metadata.target_id} ${Date.parse(created_at)}`);
  }
  const held = new Set<string>();
  for (const ids of portionsOf([...new Set([...moments].map((moment) => moment.split(" ")[0]!))])) {
    const removed = (row: any) => moments.has(`${row.id} ${Date.parse(row.deleted_at)}`);
    const highlights = await everyRow(() => sc.from("highlights").select("id, deleted_at, media_url, media_thumbnail_url").in("id", ids));
    for (const text of textsIn(highlights.filter(removed))) held.add(text);
    const posts = (await everyRow(() => sc.from("posts").select("id, deleted_at, media_urls, media_thumbnail_url").in("id", ids))).filter(removed);
    if (posts.length === 0) continue;
    const attachments = await everyRow(() => sc.from("post_media").select("id, storage_path, thumbnail_storage_path, feed_storage_path").in("post_id", posts.map(({ id }) => id)));
    for (const text of textsIn([posts, attachments])) held.add(text);
  }
  return files.filter(({ addresses, path }) => addresses.some((address) => held.has(address)) || (path !== null && held.has(path))).map(({ key }) => key);
}

/** A table or a column that is not there holds nothing, and that is an answer. Everything else means that nobody knows. */
export function saysNothingThere(error: any, column: string): boolean {
  const code = String(error?.code ?? "");
  if (["42P01", "PGRST205", "PGRST106"].includes(code)) return true;
  return code === "42703" && String(error?.message ?? "").includes(column.split(/->>?|\./).at(-1)!);
}
const nameOf = (place: Place): string => `${place.table}.${place.column}`;

/**
 * What else holds each of these files, by its key. A file without an entry is in none of the
 * places, and all of them were read. A use that was found stands, whatever else could not be read.
 */
export async function findFileUses(sc: any, files: readonly AskedFile[]): Promise<Map<string, FileUse>> {
  const uses = new Map<string, FileUse>();
  const note = (keys: Iterable<string>, use: FileUse) => { for (const key of keys) if (uses.get(key)?.kind !== "referenced" && (use.kind === "referenced" || !uses.has(key))) uses.set(key, use); };
  const unread = (place: Place, error: any): FileUse => ({ kind: "unverifiable", detail: `${nameOf(place)} unreadable (${String(error?.code ?? "") || "unknown"})` });

  const byAddress = new Map<string, string[]>(), byPath = new Map<string, string[]>();
  const add = (names: Map<string, string[]>, name: string, key: string) => { names.set(name, [...(names.get(name) ?? []), key]); };
  for (const { key, addresses, path } of files) {
    for (const address of addresses) add(byAddress, address, key);
    if (path !== null) add(byPath, path, key);
  }

  const exact = FILE_PLACES.filter((place) => place.how !== "within");
  const answers = await Promise.all(exact.map(async (place) => {
    const names = place.how === "path" ? byPath : byAddress, found: Array<[string[], FileUse]> = [];
    for (const portion of portionsOf([...names.keys()])) {
      try {
        for (const name of await namesHeld(sc, place, portion)) found.push([names.get(name)!, { kind: "referenced", detail: `referenced by ${nameOf(place)}` }]);
      } catch (error) { if (!saysNothingThere(error, place.column)) found.push([portion.flatMap((name) => names.get(name)!), unread(place, error)]); }
    }
    return found;
  }));
  for (const [keys, use] of answers.flat()) note(keys, use);

  const open = files.filter(({ key }) => uses.get(key)?.kind !== "referenced");
  try { note(await inRemovedPosts(sc, open), { kind: "referenced", detail: "referenced by a post or highlight that a moderator removed" }); }
  catch (error) { if (!saysNothingThere(error, "metadata")) note(open.map(({ key }) => key), { kind: "unverifiable", detail: `posts and highlights that a moderator removed unreadable (${String((error as any)?.code ?? "") || "unknown"})` }); }

  // The slower question, only about files that nothing holds so far.
  for (const { key, path } of files) {
    if (path === null || uses.get(key)?.kind === "referenced") continue;
    const found = await Promise.all(FILE_PLACES.filter((place) => place.how === "within").map(async (place): Promise<FileUse | null> => {
      try { return await isWithin(sc, place, path) ? { kind: "referenced", detail: `referenced by ${nameOf(place)}` } : null; }
      catch (error) { return saysNothingThere(error, place.column) ? null : unread(place, error); }
    }));
    for (const use of found) if (use) note([key], use);
  }
  return uses;
}

function partsThatFit(names: readonly string[]): string[][] {
  const parts: string[][] = [];
  let room = 0;
  for (const name of names) {
    const letters = encodeURIComponent(name).length + 9; // with its quotes and its comma
    if (letters > room || parts.at(-1)?.length === NAMES_PER_READ) { parts.push([]); room = LETTERS_PER_READ; }
    parts.at(-1)!.push(name);
    room -= letters;
  }
  return parts;
}
