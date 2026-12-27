/**
 * Which of the author's words limits a post: read for the rows a reader is about
 * to work with, right after they were read.
 *
 * Two sources: the word stored with the post when it was made
 * (`pulse_geo_tags.location_visibility`), and the author's setting of today.
 *
 *   - A word the author CHOSE on the settings page is a limit for all their
 *     posts; so is the word stored with a post, if that is narrower.
 *   - Without a choice the page says "Default". The composer then decides: it
 *     asks for every place that is attached, and says on screen what others will
 *     see of it. A stored city_only, neighborhood or venue_tagged of such a
 *     person is only that default, and does not take the place away again.
 *   - `no_location`, `exact_hidden` and the blur near a stay are never the
 *     default, so they always hold.
 *   - Nothing stored, or a word nobody knows: the setting of today decides.
 *   - While sharing is off or paused nobody else is told a place, of older posts
 *     either. That lasts as long as the pause does: nothing is stored for it.
 *   - What cannot be read shows no place.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { locationModeInUse, visibilityInUse, VISIBILITY_WORDS, type VisibilityWord } from "./locationPreferenceWords.js";
import { withPrivateCopy } from "./locationPrivateCopy.js";
import { logger } from "./logger.js";
import { narrowerWord, PLACE_WORD } from "./postPlaceWord.js";
import { readByIds } from "./idParts.js";

export interface TagRow { post_id?: unknown; location_visibility?: unknown; hotel_blur_applied?: unknown }
export interface SettingRow { user_id?: unknown; location_mode?: unknown; sharing_paused?: unknown; pulse_visibility?: unknown }
export interface PlacedPostRow { id?: unknown; author_id?: unknown; location_privacy_mode?: unknown; pulse_geo_tags?: unknown }

/** The limit from one post's tags and its author's setting; null: the composer's choice stands. */
export function wordInForce(tags: readonly TagRow[], setting: SettingRow | null | undefined): VisibilityWord | null {
  if (setting != null && (setting.sharing_paused === true || locationModeInUse(setting.location_mode) === "off")) return "no_location";
  const chosen = visibilityInUse(setting?.pulse_visibility);
  const known = tags.filter((tag) => (VISIBILITY_WORDS as readonly unknown[]).includes(tag.location_visibility));
  let word = chosen;
  const limit = (by: VisibilityWord) => { word = word ? narrowerWord(word, by) : by; };
  for (const tag of known) {
    const stored = tag.location_visibility as VisibilityWord;
    if (chosen || stored === "no_location" || stored === "exact_hidden") limit(stored);
    if (tag.hotel_blur_applied === true) limit(narrowerWord(stored, "neighborhood"));
  }
  return word;
}

/** The rows of these ids; null: they could not be read. */
async function readAll<T>(ids: string[], read: (part: string[]) => PromiseLike<{ data: any; error: any }>): Promise<T[] | null> {
  if (ids.length === 0) return [];
  try {
    const { data, error } = await readByIds<T>(ids, read);
    return error || !Array.isArray(data) ? null : data;
  } catch {
    return null;
  }
}

/** The tags a reader has already joined to its row; null: it has not. */
function joinedTags(row: PlacedPostRow): TagRow[] | null {
  if (row.pulse_geo_tags === undefined) return null;
  return row.pulse_geo_tags === null ? [] : ([row.pulse_geo_tags].flat() as TagRow[]);
}

/** What these people chose on the settings page; null: unreadable. */
export function readPlaceSettings(db: SupabaseClient, people: string[]): Promise<SettingRow[] | null> {
  return readAll<SettingRow>(people, (part) => withPrivateCopy(db, part, db.from("location_preferences").select("user_id, location_mode, sharing_paused, pulse_visibility").in("user_id", part)));
}

/**
 * `orThrow`: for work that changes something, where "unreadable" must not pass
 * for a choice. `settings`: the choices of all these authors, for a reader that
 * asks again and again for the same people within one request.
 */
export interface PlaceWordOptions { orThrow?: boolean; settings?: Promise<SettingRow[] | null> }

/** The word in force for each of these posts, by id. A post without a limit is not in the map. */
export async function readPlaceWords(client: SupabaseClient | null, rows: readonly PlacedPostRow[], { orThrow = false, settings: known }: PlaceWordOptions = {}): Promise<Map<string, VisibilityWord>> {
  const out = new Map<string, VisibilityWord>();
  if (rows.length === 0) return out;
  const db = client!; // without a client the reads below throw, and that is: unreadable
  const toAsk = [...new Set(rows.filter((row) => row.id != null && !joinedTags(row)).map((row) => String(row.id)))];
  const authors = [...new Set(rows.filter((row) => row.author_id != null).map((row) => String(row.author_id)))];
  const [tags, settings] = await Promise.all([
    readAll<TagRow>(toAsk, (part) => db.from("pulse_geo_tags").select("post_id, location_visibility, hotel_blur_applied").in("post_id", part)),
    known ?? readPlaceSettings(db, authors),
  ]);
  if (!tags || !settings) {
    if (orThrow) throw new Error("what these posts' authors show of a place could not be read");
    logger.warn({ code: "place_words_unreadable", posts: rows.length }, "posts: what their authors show of a place is unknown; these places are withheld");
    for (const row of rows) out.set(String(row.id), "no_location");
    return out;
  }
  const byPost = new Map<string, TagRow[]>();
  for (const tag of tags) {
    const id = String(tag.post_id), own = byPost.get(id);
    if (own) own.push(tag); else byPost.set(id, [tag]);
  }
  const byPerson = new Map(settings.map((one) => [String(one.user_id), one]));
  for (const row of rows) {
    const word = wordInForce(joinedTags(row) ?? byPost.get(String(row.id)) ?? [], byPerson.get(String(row.author_id)));
    if (word) out.set(String(row.id), word);
  }
  return out;
}

/**
 * The same rows, with the word on every one that it limits for THIS viewer.
 * After it, `mapPublicPost` and all that is built on it decide with the word.
 * The viewer's own posts come back as they are, and so does every post without
 * a limit. Rows need `id` and `author_id`; one without its id shows no place. No
 * viewer: nobody is their author.
 *
 * `db` is the SERVICE client: nobody else may read what a person chose, and to a
 * client of the viewer's the row of somebody else would look like no choice.
 */
export async function withPlaceWords<T extends PlacedPostRow>(db: SupabaseClient | null, rows: readonly T[], viewerId: string | null | undefined, options?: PlaceWordOptions): Promise<T[]> {
  const others = new Set(rows.filter((row) => row && !(viewerId && row.author_id != null && String(row.author_id) === viewerId) && row.location_privacy_mode !== "hidden"));
  const words = await readPlaceWords(db, [...others].filter((row) => row.id != null), options);
  return rows.map((row) => {
    const word = !others.has(row) ? undefined : row.id == null ? "no_location" : words.get(String(row.id));
    return word ? { ...row, [PLACE_WORD]: word } : row;
  });
}

/** What a person's settings allow for a post they are making now; null: the composer decides. Unreadable: no place. */
export async function wordForNewPost(db: SupabaseClient | null, authorId: string): Promise<VisibilityWord | null> {
  return (await readPlaceWords(db, [{ id: "new", author_id: authorId, pulse_geo_tags: null }])).get("new") ?? null;
}
