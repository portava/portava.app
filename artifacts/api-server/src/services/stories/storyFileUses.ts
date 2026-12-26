/**
 * Where a person still uses the file of one of their stories.
 *
 * A story and something else can hold the same upload: the save routes take any
 * upload of the caller, and saving a story as a highlight copies its address.
 * Two places need to know about the something else before they end the file:
 *
 *   - the clean-up of old stories (storyRetention.ts), before it removes the
 *     bytes, which nothing brings back;
 *   - the file check (lib/mediaAccess.ts, ownerDeletedThisStory), before it
 *     refuses the owner the file of a story they deleted for good.
 *
 * Both read `OWN_USES` from here. Highlights, memories and stories follow a rule
 * of their own in each of the two, so they stand there.
 *
 * ── WHAT COUNTS ──────────────────────────────────────────────────────────────
 * A row of the file's owner that is not deleted. Hidden, archived and not yet
 * published counts, because it can come back or be published. A review that its
 * author took back is only hidden, so it counts too. Another person's row does
 * not: it opens the file to nobody. Trips, events and places are the exception,
 * and the reason stands beside them.
 *
 * ── WHAT IS NOT ASKED ────────────────────────────────────────────────────────
 * A photo given as evidence for the map (`intel_evidence`). Its address is
 * stored sealed, so no question to the database can find it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { configuredStorageOrigin } from "../../lib/mediaUrl.js";
import { gemWithdrawn } from "../hiddenGems/gemWithdrawal.js";

/**
 * What is known about one file. A file without a verdict is used nowhere.
 *
 * The two answers are apart on purpose. "Something uses it" and "I could not
 * find out" once were the same text, and the clean-up then took an outage for a
 * use: it kept the bytes, deleted the story and reported success.
 */
export type ReferenceVerdict =
  /** A live use names this file. */
  | { kind: "referenced"; detail: string }
  /** A source could not be read, so whether anything uses the file is UNKNOWN. Never a reason to delete. */
  | { kind: "unverifiable"; detail: string };

/** The same files in every form a question needs. */
export interface FileQuestion {
  owner: string;
  /** Without the bucket, as `post_media.storage_path` has them. */
  paths: string[];
  /** Every stored spelling of every file. */
  addresses: string[];
  /** The spellings as the text of a database array, for a column that is a list. */
  anyOf: string;
  /** A pattern for a longer text that has one of the files in it. */
  like: string;
}

export interface FileUse {
  table: string;
  /** For the log, beside the table. */
  column: string;
  /** Written out for each use, so that the checks that compare every select with the schema can read it. */
  read?: (sc: any, q: FileQuestion) => any;
  /** Instead of `read`, where no row may leave the question: yes or no about one file. It throws when it cannot say. */
  holds?: (sc: SupabaseClient, owner: string, bucket: string, path: string) => Promise<boolean>;
  /** What the row names: an address, a path, or a list of them. Its column, unless said otherwise. */
  names?: (row: any) => unknown;
  /** What it names is a longer text, with the address somewhere inside. */
  text?: true;
  /** Whether the row still stands, where the question could not ask that. */
  live?: (row: any) => boolean;
}

/**
 * Whether a message this person sent, and did not take back, shows this file: as
 * its photo, video or recording, as the picture of its video, or in an album.
 *
 * One bit leaves, never a row and never a word of a conversation: only an id is
 * asked for, and the database looks into the text of an album, where the address
 * ends with the quotation mark after it. conversationMemoryBoundary.ts holds it
 * to that. Taking a message back sets `deleted_at` as deleting it does.
 */
async function messageShowsFile(sc: SupabaseClient, sender: string, bucket: string, path: string): Promise<boolean> {
  const addresses = spellingsOf(bucket, path);
  const answers = await Promise.all([
    sc.from("messages").select("id").in("media_url", addresses).eq("sender_id", sender).is("deleted_at", null).limit(1),
    sc.from("messages").select("id").in("media_thumbnail_url", addresses).eq("sender_id", sender).is("deleted_at", null).limit(1),
    sc.from("messages").select("id").in("msg_type", ["media_album", "gif"]).ilike("body", `%${path}"%`).eq("sender_id", sender).is("deleted_at", null).limit(1),
  ]);
  if (answers.some(({ data }) => (data?.length ?? 0) > 0)) return true;
  for (const { data, error } of answers) if (error || !data) throw error ?? new Error("no answer");
  return false;
}

const notDeleted = (row: any): boolean => row.status !== "deleted";

/**
 * The uses that count for both readers. Each one is a column that a save route
 * fills with an upload of the caller.
 *
 * Trips, events and places are asked without their owner. A trip can be handed
 * over and keeps the cover of whoever uploaded it, a co-host sets the cover of
 * somebody else's event, and all three outlive the account of the person.
 */
export const OWN_USES: readonly FileUse[] = [
  // `*`, because `deleted_at` comes with migration 4039 and a question that names it fails without.
  { table: "post_media", column: "storage_path", live: (r) => r.deleted_at == null && notDeleted(r.posts),
    read: (sc, q) => sc.from("post_media").select("*, posts!inner(author_id, status, deleted_at)").in("storage_path", q.paths).eq("posts.author_id", q.owner).is("posts.deleted_at", null) },
  { table: "posts", column: "media_urls", live: notDeleted,
    read: (sc, q) => sc.from("posts").select("media_urls, status").overlaps("media_urls", q.anyOf).eq("author_id", q.owner).is("deleted_at", null) },
  { table: "posts", column: "media_thumbnail_url", live: notDeleted,
    read: (sc, q) => sc.from("posts").select("media_thumbnail_url, status").in("media_thumbnail_url", q.addresses).eq("author_id", q.owner).is("deleted_at", null) },
  { table: "passport_postcards", column: "media_url", live: notDeleted,
    read: (sc, q) => sc.from("passport_postcards").select("media_url, status").in("media_url", q.addresses).eq("user_id", q.owner).is("deleted_at", null) },
  { table: "messages", column: "media_url, media_thumbnail_url, body", holds: messageShowsFile },
  { table: "trips", column: "cover_url", read: (sc, q) => sc.from("trips").select("cover_url").in("cover_url", q.addresses) },
  { table: "events", column: "cover_url", read: (sc, q) => sc.from("events").select("cover_url").in("cover_url", q.addresses) },
  { table: "discovery_places", column: "photos", read: (sc, q) => sc.from("discovery_places").select("photos").overlaps("photos", q.anyOf) },
  { table: "event_media", column: "media_url", read: (sc, q) => sc.from("event_media").select("media_url").in("media_url", q.addresses).eq("uploader_id", q.owner) },
  { table: "event_posts", column: "media_urls", read: (sc, q) => sc.from("event_posts").select("media_urls").overlaps("media_urls", q.anyOf).eq("author_id", q.owner) },
  { table: "event_drafts", column: "data", names: (r) => r.data?.coverUrl,
    read: (sc, q) => sc.from("event_drafts").select("data").in("data->>coverUrl", q.addresses).eq("host_id", q.owner) },
  { table: "profiles", column: "avatar_url, cover_photo_url", names: (r) => [r.avatar_url, r.cover_photo_url],
    read: (sc, q) => sc.from("profiles").select("avatar_url, cover_photo_url").eq("id", q.owner) },
  { table: "collections", column: "cover_url", read: (sc, q) => sc.from("collections").select("cover_url").in("cover_url", q.addresses).eq("owner_id", q.owner) },
  { table: "rent_buddy_profiles", column: "cover_photo_url, gallery_urls, intro_video_url", names: (r) => [r.cover_photo_url, r.intro_video_url, ...(r.gallery_urls ?? [])],
    read: (sc, q) => sc.from("rent_buddy_profiles").select("cover_photo_url, gallery_urls, intro_video_url").eq("user_id", q.owner) },
  { table: "reviews", column: "photos", read: (sc, q) => sc.from("reviews").select("photos").overlaps("photos", q.anyOf).eq("reviewer_id", q.owner) },
  { table: "rent_buddy_reviews", column: "photos", read: (sc, q) => sc.from("rent_buddy_reviews").select("photos").overlaps("photos", q.anyOf).eq("reviewer_id", q.owner) },
  { table: "hidden_gems", column: "image_url", live: (r) => !gemWithdrawn(r),
    read: (sc, q) => sc.from("hidden_gems").select("image_url, moderation_status").in("image_url", q.addresses).eq("submitted_by", q.owner) },
  { table: "appeals", column: "evidence_url", read: (sc, q) => sc.from("appeals").select("evidence_url").in("evidence_url", q.addresses).eq("appellant_id", q.owner) },
];

/** Rows read for one use. A file that is not on a page this long may be on the next one, so then nothing is known. */
const ROWS_READ = 200;
/** A table that is not there holds no use. That is an answer, unlike a table that does not reply. */
const NO_SUCH_TABLE = new Set(["42P01", "PGRST205", "PGRST106"]);

/** The stored spellings of a file: the short address and the full public one. A row can have either (migration 2081). */
export function spellingsOf(bucket: string, path: string): string[] {
  const origin = configuredStorageOrigin();
  return [`${bucket}/${path}`, ...(origin ? [`${origin}/storage/v1/object/public/${bucket}/${path}`] : [])];
}

/** Whether what a row names is this file. In a text the name has to end there: `1.mp4` is not in `1.mp4.poster.jpg`. */
function isNamed(named: unknown, path: string, spellings: ReadonlySet<string>, text: boolean): boolean {
  if (Array.isArray(named)) return named.some((one) => isNamed(one, path, spellings, text));
  if (typeof named !== "string") return false;
  if (named === path || spellings.has(named)) return true;
  if (text) for (let at = named.indexOf(path); at >= 0; at = named.indexOf(path, at + 1)) if (!/^(?:[\w-]|\.\w)/.test(named.slice(at + path.length, at + path.length + 2))) return true;
  return false;
}

/** One upload: the file, and the smaller copies whose names are made from it. */
export interface OwnFile {
  path: string;
  /** Another way in which the asking row has this address. */
  alsoAs?: string;
}

/**
 * Which of `files`, all of one upload of `owner`, the given uses still name.
 *
 * FAILS CLOSED. A use that cannot be read gives `unverifiable` for every file no
 * other use names. A use that does name the file settles it, in whatever order
 * the answers are looked at.
 */
export async function usesOfFiles(
  sc: SupabaseClient, uses: readonly FileUse[], owner: string, bucket: string, files: readonly OwnFile[],
): Promise<Map<string, ReferenceVerdict>> {
  const found = new Map<string, ReferenceVerdict>();
  if (files.length === 0) return found;
  const spellings = new Map(files.map(({ path, alsoAs }) => [path, new Set([...spellingsOf(bucket, path), ...(alsoAs ? [alsoAs] : [])])]));
  const addresses = [...new Set([...spellings.values()].flatMap((all) => [...all]))], first = files[0]!.path;
  const question: FileQuestion = {
    owner, addresses, paths: files.map(({ path }) => path),
    anyOf: `{${addresses.map((one) => `"${one.replace(/["\\]/g, "\\$&")}"`).join(",")}}`,
    like: `%${first.slice(0, first.lastIndexOf(".") > first.lastIndexOf("/") ? first.lastIndexOf(".") : undefined)}%`,
  };
  const unknown = (detail: string) => { for (const { path } of files) if (!found.has(path)) found.set(path, { kind: "unverifiable", detail }); };

  const answers = await Promise.all(uses.map(async (use): Promise<{ use: FileUse; data?: unknown; held?: boolean[]; error?: any }> => {
    try {
      if (use.holds) return { use, held: await Promise.all(files.map(({ path }) => use.holds!(sc, owner, bucket, path))) };
      const { data, error } = await use.read!(sc, question).limit(ROWS_READ);
      return { use, data, error };
    } catch (error) { return { use, error: error ?? new Error("no answer") }; }
  }));
  for (const { use, data, held, error } of answers) {
    const where = `${use.table}.${use.column}`, isUsed = (path: string) => found.set(path, { kind: "referenced", detail: `referenced by ${where}` });
    if (error && NO_SUCH_TABLE.has(String(error.code ?? ""))) continue;
    if (held) { files.forEach(({ path }, at) => { if (held[at]) isUsed(path); }); continue; }
    if (error || !Array.isArray(data)) { unknown(`${where} unreadable (${error?.code || "unknown"})`); continue; }
    for (const row of data) {
      if (use.live && !use.live(row)) continue;
      const named = use.names ? use.names(row) : row[use.column];
      for (const { path } of files) if (isNamed(named, path, spellings.get(path)!, use.text === true)) isUsed(path);
    }
    if (data.length >= ROWS_READ) unknown(`${where} has more rows than are read`);
  }
  return found;
}
