/**
 * What the choices on the Compass Preferences page do to everything Rumazi
 * RECOMMENDS: one filter for every surface, so that none of them forgets one.
 *
 * A surface describes its rows (`Recommended`) and calls keepRecommendations.
 * What somebody asks for themselves does not come here: a typed search, a page
 * they open, what they saved, their own things, and the list of the people they
 * follow in order of time.
 *
 * Safety levels, on top of what CompassSafetyFilter always refuses:
 *   standard   nothing more
 *   cautious   nobody with a low trust score, and nothing of theirs; no adult venues
 *   very_safe  the same, and: only verified people, only public meetups, no bars or clubs
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { choiceSlug, CLOSED_CHOICES, DEFAULT_CHOICES, readCompassChoices, type BudgetStyle, type CompassChoices } from "./compassChoices.js";
import { listedCanonicalCategory } from "./placeCategories.js";
import { travelerIdentityFromProfile } from "./travelerVerification.js";
import { getDisplayTrustScores } from "../services/trust/TrustScoreService.js";
import { extractHashtagSlugs } from "../services/tagging/TaggingService.js";
import { logger } from "./logger.js";

export interface Recommended {
  /** event, post, place, hidden_gem, buddy, user, trip, ... */
  kind: string;
  /** Who wrote, hosts or is it. Null: nobody, as with a venue from the map. */
  authorId?: unknown;
  /** Category, kind of venue, tags. Lists are flattened. */
  labels?: unknown[];
  title?: unknown;
  /** Its #hashtags count as labels. */
  text?: unknown;
  /** Only when it is known. */
  budgetStyle?: BudgetStyle | null;
  /** Events and trips. */
  visibility?: unknown;
  /** Joined, invited or saved: it stays. */
  theirs?: boolean;
}

/** Below this the trust engine calls somebody's record worse than "Building trust". */
const LOW_TRUST_SCORE = 35;
const PEOPLE_PER_READ = 200;

const ALCOHOL = new Set(["bar", "pub", "nightclub", "nightlife", "brewery", "winery", "wine", "beer", "cocktail", "distillery", "biergarten", "taproom", "liquor", "alcohol"]);
const CLUBS = new Set(["nightclub", "nightlife", "disco", "discotheque", "rave", "clubbing"]);
const ADULT = new Set(["casino", "stripclub", "brothel", "swingerclub"]);
/** A bar where the word does not mean alcohol. */
const DRY_BAR = new Set(["snack", "juice", "salad", "coffee", "milk", "sushi", "dessert", "tea", "espresso", "smoothie", "nail", "brow", "lash"]);
/** The words for "without alcohol", in a category as in a title. */
const WITHOUT_ALCOHOL = /\b(?:alcohol|beer|wine)[ _-]?free\b|\bnon[ _-]?alcoholic\b|\bsober\b/i;
/** Words that name a tab alone and mean something else in a longer label: a flea market, an airport lounge, a car park, a book club. */
const VAGUE_IN_LABEL = new Set(["market", "lounge", "park", "club"]);
const IN_TITLE = {
  alcohol: /\b(?:pub|bar)[ -](?:crawl|hop|hopping)\b|\b(?:brewery|winery|beer(?! sheva)|wine|cocktails?|whisk(?:e)?y|happy hour|night ?club)\b/i,
  clubs: /\b(?:night ?club|clubbing|rave)\b/i,
};
const BUDGET_WORDS: Record<BudgetStyle, ReadonlySet<string>> = {
  budget: new Set(["budget", "cheap", "low_cost"]),
  mid_range: new Set(["mid_range", "midrange"]),
  luxury: new Set(["luxury", "luxurious", "upscale", "high_end"]),
};
/** The one word a kind goes by, whatever a surface calls it. */
const KIND: Record<string, string> = { suggestion: "place", traveler: "user", plan: "trip" };

/** "Beaches" and "beach" are one category. */
const singular = (word: string) => word.replace(/ies$/, "y").replace(/(ch|sh)es$/, "$1").replace(/([^s])s$/, "$1");

/** "$" to "$$$$" as the page calls it. Free is not a budget style: leaving out cheap places does not hide a free museum. */
export function budgetStyleOf(range: unknown): BudgetStyle | null {
  return range === "$" ? "budget" : range === "$$" ? "mid_range" : range === "$$$" || range === "$$$$" ? "luxury" : null;
}

/** The hashtags as they are written in a text, in the spelling of the choices. */
export function writtenHashtags(text: unknown): string[] {
  return typeof text === "string" ? [...new Set([...text.matchAll(/#([\p{L}\p{M}\p{N}_]+)/gu)].map((tag) => choiceSlug(tag[1])))] : [];
}

/** The same and what the server stores of them: it cuts "#food_tour" to "food", and a card offers that one. */
export function hashtagsIn(text: unknown): string[] {
  return typeof text === "string" ? [...new Set([...writtenHashtags(text), ...extractHashtagSlugs(text)])] : [];
}

/** What can be hidden from a card: its category, and its topics as they are saved. */
export interface CardFeedback { category: string | null; hashtags: string[] }
export const feedbackOf = (category: unknown, text: unknown): CardFeedback =>
  ({ category: typeof category === "string" && category.trim() ? category : null, hashtags: hashtagsIn(text) }); /** The same for a row whose topics are tags. */ export const taggedFeedback = (category: unknown, tags: unknown): CardFeedback => ({ ...feedbackOf(category, null), hashtags: Array.isArray(tags) ? [...new Set(tags.filter((tag): tag is string => typeof tag === "string").map(choiceSlug).filter(Boolean))] : [] });

interface Words { slugs: Set<string>; words: Set<string>; categories: Set<string> }

function wordsOf(label: string): Words {
  const slug = choiceSlug(label);
  const parts = slug.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(singular);
  const name = singular(slug), words = new Set([name, ...parts]);
  if (parts.some((part) => DRY_BAR.has(part))) words.delete("bar");
  if (name === "strip_club") words.add("stripclub");
  if (name === "night_club") words.add("nightclub");
  // "Food & Drinks" is a meal; "Drinks" alone is not.
  if (name === "drink") words.add("alcohol");
  if (WITHOUT_ALCOHOL.test(slug.replaceAll("_", " "))) for (const word of ALCOHOL) words.delete(word);
  const categories = new Set(words);
  // The tab it is listed under ("bar" is nightlife). "Places" and "events" say too little: a museum is an event there.
  // Of a longer label only the words that are clear by themselves count, and no market is food.
  const whole = name === "market" ? null : listedCanonicalCategory(slug) ?? listedCanonicalCategory(name);
  for (const tab of whole ? [whole] : [...words].filter((word) => !VAGUE_IN_LABEL.has(word)).map(listedCanonicalCategory)) {
    if (tab && tab !== "places" && tab !== "events" && tab !== "other") categories.add(singular(tab));
  }
  return { slugs: new Set([slug]), words, categories };
}

const meets = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].some((one) => b.has(one));

function refusedByLabel(label: Words, choices: CompassChoices, hidden: ReadonlySet<string>, muted: ReadonlySet<string>): boolean {
  const strict = choices.safety === "very_safe";
  return meets(label.categories, hidden) || meets(label.slugs, muted) ||
    ((strict || choices.avoid.includes("alcohol")) && meets(label.words, ALCOHOL)) ||
    ((strict || choices.avoid.includes("clubs")) && (meets(label.words, CLUBS) || label.slugs.has("club") || label.slugs.has("clubs"))) ||
    (choices.safety !== "standard" && meets(label.words, ADULT)) ||
    choices.excludedBudgets.some((style) => meets(label.slugs, BUDGET_WORDS[style]) || meets(label.words, BUDGET_WORDS[style]));
}

/** Everything that can be decided without asking who the author is. */
function refusedByContent(item: Recommended, choices: CompassChoices): boolean {
  const kind = KIND[item.kind] ?? item.kind;
  const hidden = new Set(choices.hiddenCategories.map(singular));
  const muted = new Set(choices.mutedTopics);
  if (hidden.has(kind)) return true;
  if (item.budgetStyle && choices.excludedBudgets.includes(item.budgetStyle)) return true;
  const strict = choices.safety === "very_safe";
  if ((strict || choices.publicMeetupsOnly) && (kind === "event" || kind === "trip" || kind === "meetup") &&
    item.visibility !== undefined && item.visibility !== "public") return true;
  if (kind !== "post" && kind !== "user" && kind !== "buddy" && typeof item.title === "string") {
    if ((strict || choices.avoid.includes("alcohol")) && IN_TITLE.alcohol.test(item.title) && !WITHOUT_ALCOHOL.test(item.title)) return true;
    if ((strict || choices.avoid.includes("clubs")) && IN_TITLE.clubs.test(item.title)) return true;
  }
  const labels = [...(item.labels ?? []), hashtagsIn(item.text)].flat(2).filter((one): one is string => typeof one === "string" && one.trim() !== "").map(wordsOf);
  const refused = (label: Words) => refusedByLabel(label, choices, hidden, muted);
  // A Buddy offers several things and leaves only when all of them were refused.
  return kind === "buddy" ? labels.length > 0 && labels.every(refused) : labels.some(refused);
}

/** A row of `events`, read with category, tags, visibility, title and host_id. */
export const recommendedEvent = (row: Record<string, any>): Recommended =>
  ({ kind: "event", authorId: row.host_id, title: row.title, labels: [row.category, row.tags], visibility: row.visibility });

/** A row of `posts`, read with category, content and author_id. */
export const recommendedPost = (row: Record<string, any>): Recommended =>
  ({ kind: "post", authorId: row.author_id, labels: [row.category], text: row.content });

/** A row of `hidden_gems`, read with category, vibe_tags, price_range, name and submitted_by. */
export const recommendedGem = (row: Record<string, any>): Recommended =>
  ({ kind: "hidden_gem", authorId: row.submitted_by, title: row.name, labels: [row.category, row.vibe_tags], budgetStyle: budgetStyleOf(row.price_range) });

/** Who added these places. For lists whose rows leave that out, because the client must not get it. Ids with or without "db/". */
export async function placeSubmitters<T extends { id: unknown }>(db: SupabaseClient, rows: T[]): Promise<Map<T, string> | null> {
  const uuidOf = (row: T) => String(row.id).replace(/^db\//, "");
  const ids = [...new Set(rows.map(uuidOf))].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (ids.length === 0) return new Map();
  const { data, error } = await db.from("discovery_places").select("id, submitted_by").in("id", ids);
  if (error || !Array.isArray(data)) return null;
  const by = new Map((data as { id: string; submitted_by: string | null }[]).map((row) => [row.id, row.submitted_by]));
  return new Map(rows.flatMap((row): [T, string][] => { const id = by.get(uuidOf(row)); return id ? [[row, id]] : []; }));
}

export type AuthorRefusal = (authorId: string) => boolean;

/** Who of these may be recommended. A read that failed answers "nobody" (NOT_READ). Null when no choice asks for it. */
async function authorRule(db: SupabaseClient, ids: string[], choices: CompassChoices): Promise<AuthorRefusal | null> {
  const verifiedOnly = choices.verifiedUsersOnly || choices.safety === "very_safe";
  const trusted = choices.safety !== "standard";
  if (!verifiedOnly && !trusted) return null;
  const official = new Set<string>(), verified = new Set<string>(), low = new Set<string>();
  try {
    for (let at = 0; at < ids.length; at += PEOPLE_PER_READ) {
      const some = ids.slice(at, at + PEOPLE_PER_READ);
      const [people, trust] = await Promise.all([
        db.from("profiles").select("id, is_official, verified, verification_level, verification_status, id_verified_at").in("id", some),
        trusted ? getDisplayTrustScores(db, some) : null,
      ]);
      if (people.error || !Array.isArray(people.data) || trust?.state === "unavailable") return NOT_READ;
      for (const row of people.data as unknown as Record<string, unknown>[]) {
        if (row.is_official === true) official.add(String(row.id));
        if (row.verified === true || travelerIdentityFromProfile(row).idVerified) verified.add(String(row.id));
      }
      for (const [id, score] of trust?.scores ?? []) if (score < LOW_TRUST_SCORE) low.add(id);
    }
  } catch (err) {
    logger.warn({ err }, "recommendations: the authors could not be checked, nothing of theirs is shown");
    return NOT_READ;
  }
  return (id) => !official.has(id) && (low.has(id) || (verifiedOnly && !verified.has(id)));
}

/** Whether any choice can remove something. */
export function removesNothing(choices: CompassChoices): boolean {
  return choices.safety === "standard" && !choices.verifiedUsersOnly && !choices.publicMeetupsOnly &&
    choices.hiddenCategories.length + choices.mutedTopics.length + choices.excludedBudgets.length + choices.avoid.length === 0;
}

/** The choices of somebody who has just switched on exactly these categories. Hiding "bar" still holds when they ask for "nightlife". */
export function withoutHiding(choices: CompassChoices, asked: string[]): CompassChoices {
  const wanted = new Set(asked.map((one) => singular(choiceSlug(one))));
  return wanted.size === 0 ? choices : { ...choices, hiddenCategories: choices.hiddenCategories.filter((one) => !wanted.has(singular(one))) };
}

/** The same for a kind or topic they named in their own words: "bars" also brings back a hidden nightlife. Budget, alcohol and safety still hold. */
export function choicesWhenNamed(choices: CompassChoices, named: unknown[]): CompassChoices {
  const said = named.filter((one): one is string => typeof one === "string" && one.trim() !== "").flatMap((one) => [one, ...one.trim().split(/\s+/)]).map(wordsOf);
  return {
    ...choices, hiddenCategories: choices.hiddenCategories.filter((one) => !said.some((word) => word.categories.has(singular(one)))),
    mutedTopics: choices.mutedTopics.filter((one) => !said.some((word) => word.slugs.has(one))),
  };
}

/** The viewer's choices for a page of recommendations. A failed read gives the closed ones. */
export async function choicesForRecommendations(db: SupabaseClient | null, viewerId: string | null | undefined): Promise<CompassChoices> {
  if (!db || !viewerId) return DEFAULT_CHOICES;
  const read = await readCompassChoices(db, viewerId);
  if (!read.ok) logger.warn({ viewerId }, "recommendations: the choices could not be read, using the closed ones");
  return read.ok ? read.choices : CLOSED_CHOICES;
}

/**
 * The rows that may be recommended to this viewer, in the order they came.
 * At most three reads, whatever the number of rows; one for somebody without choices.
 * `authorsOf` is for rows that do not say who added them; null: could not be read. `mustRead`: throw instead of hiding what could not be checked. `notRead`: hide it, and be told.
 */
export async function keepRecommendations<T>(
  db: SupabaseClient | null, viewerId: string | null | undefined, rows: T[], describe: (row: T) => Recommended,
  { choices: known, authorsOf, mustRead = false, notRead }: { choices?: CompassChoices; authorsOf?: (rows: T[]) => Promise<Map<T, string> | null>; mustRead?: boolean; notRead?: () => void } = {},
): Promise<T[]> {
  if (!db || !viewerId || rows.length === 0) return rows;
  const choices = known ?? await choicesForRecommendations(db, viewerId);
  if (removesNothing(choices)) return rows;

  const told = rows.map((row) => ({ row, item: describe(row) }));
  const kept = told.filter(({ item }) => item.theirs || item.authorId === viewerId || !refusedByContent(item, choices));
  if (choices.safety === "standard" && !choices.verifiedUsersOnly) return kept.map(({ row }) => row);

  const added = authorsOf ? await authorsOf(kept.map(({ row }) => row)) : new Map<T, string>();
  if (!added) { if (mustRead) throw new Error("who added the rows could not be read"); notRead?.(); return []; }
  const authorOf = (one: { row: T; item: Recommended }) => String(one.item.authorId ?? added.get(one.row) ?? "");
  const people = [...new Set(kept.filter(({ item }) => !item.theirs).map(authorOf))].filter((id) => id && id !== viewerId);
  const refused = people.length > 0 ? await authorRule(db, people, choices) : null; if (mustRead && refused === NOT_READ) throw new Error("the authors could not be checked"); if (refused === NOT_READ) notRead?.();
  return kept.filter((one) => {
    const id = authorOf(one);
    return !refused || !id || id === viewerId || one.item.theirs || !refused(id);
  }).map(({ row }) => row);
}

/** For a reader that is handed the choices: whose they are, and the client that may read the authors. */
export interface AskedFor { db: SupabaseClient; viewerId: string; choices: CompassChoices }
export const keepFor = async <T>(asked: AskedFor | undefined, rows: T[], describe: (row: T) => Recommended): Promise<T[]> =>
  asked ? keepRecommendations(asked.db, asked.viewerId, rows, describe, { choices: asked.choices }) : rows;

/** A row of `rent_buddy_profiles`, read with user_id and categories. */
export const recommendedBuddy = (row: Record<string, any>): Recommended => ({ kind: "buddy", authorId: row.user_id, labels: [row.categories] });

/**
 * Reads on, window after window, until `enough` rows are left after the choices,
 * the list ends, or `most` rows were looked at: an app takes a short page as the
 * end of the list. The order of the read must be total. Null from `keep`: it answered itself.
 * `cut`: `most` rows were looked at, the page is not full, and the list goes on.
 */
export async function readUntilEnough<T extends { id: unknown }>(
  read: (from: number, to: number) => PromiseLike<{ data: unknown; error: any }>, keep: (rows: T[]) => Promise<T[] | null>,
  { enough, window, most = 1_000 }: { enough: number; window: number; most?: number },
): Promise<{ data: T[] | null; error: any; cut?: boolean }> {
  const kept: T[] = [], seen = new Set<unknown>(); let ended = false;
  for (let from = 0; from < most && kept.length < enough && !ended; from += window) {
    const { data, error } = await read(from, from + window - 1);
    if (error) return { data: null, error };
    const rows = (Array.isArray(data) ? data : []) as T[];
    // Something new above moves every row down by one: it would come twice.
    const left = await keep(rows.filter((row) => !seen.has(row.id)));
    if (!left) return { data: null, error: null };
    for (const row of rows) seen.add(row.id);
    kept.push(...left);
    ended = rows.length < window;
  }
  return { data: kept, error: null, cut: !ended && kept.length < enough };
}

const LANGUAGE_LIFT = 5;
const language = (code: unknown) => String(code ?? "").toLowerCase().split(/[-_]/)[0]!;

/** For lists that have an order but no language in their score: what is in a chosen language moves up five places. Nothing leaves. */
export function liftLanguages<T>(rows: T[], languageOf: (row: T) => unknown, choices: Pick<CompassChoices, "preferredLanguages">): T[] {
  if (choices.preferredLanguages.length === 0) return rows;
  const chosen = new Set<string>(choices.preferredLanguages);
  return rows
    .map((row, at) => ({ row, at, place: chosen.has(language(languageOf(row))) ? at - LANGUAGE_LIFT - 0.5 : at }))
    .sort((a, b) => a.place - b.place || a.at - b.at).map(({ row }) => row);
}

/** The refusal of everybody when the authors could not be read. A list hides them all; a card in view must not take it for a withdrawal (`mustRead`). */
const NOT_READ: AuthorRefusal = () => true;
