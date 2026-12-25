import { providerModel } from "../providerVersions.js";
/**
 * placeAiSummary — AI-generated community summaries for the Living Destination Page.
 *
 * generateAiSummary(placeId, topPosts, officialInfo):
 *   • Returns null when < 3 posts exist (not enough signal).
 *   • Reads from place_ai_summaries (24 h cache) when fresh.
 *   • Otherwise calls the OpenAI API with a grounded prompt (top-10 post
 *     captions + FSQ data only — no fabrication).
 *   • Stores the result in place_ai_summaries with the post IDs used.
 *   • Any error returns null; caller must treat the result as optional.
 *
 * The prompt is explicitly grounded so the model only summarises the provided
 * community observations. The disclaimer is mandatory on every non-null result.
 */

import { getOpenAI } from "../openai.js";
import { getServiceClient } from "../supabase.js";
import type { SupabaseClient } from "@supabase/supabase-js";

export const AI_SUMMARY_MIN_POSTS = 3;
const AI_SUMMARY_CACHE_TTL_MS = 24 * 60 * 60 * 1_000; // 24 hours
const MAX_CAPTION_CHARS = 200;
const TOP_POST_LIMIT = 10;

export interface AiSummaryPost {
  id: string;
  caption: string | null;
}

export interface AiSummary {
  text: string;
  groundedOn: "community+official";
  generatedAt: string;
  disclaimer: string;
}

/** Truncate a caption to MAX_CAPTION_CHARS. */
function truncate(s: string | null | undefined): string {
  if (!s) return "";
  return s.length > MAX_CAPTION_CHARS ? s.slice(0, MAX_CAPTION_CHARS) + "…" : s;
}

/**
 * Build the grounded prompt for the AI model.
 * Only uses the provided community captions and official info — no external
 * knowledge is invoked.
 */
function buildPrompt(
  placeName: string,
  posts: AiSummaryPost[],
  officialInfo: {
    address?: string | null;
    description?: string | null;
    category?: string | null;
  } | null,
): string {
  const communityLines = posts
    .slice(0, TOP_POST_LIMIT)
    .filter((p) => p.caption)
    .map((p, i) => `${i + 1}. "${truncate(p.caption)}"`)
    .join("\n");

  const officialLines = [
    officialInfo?.category   ? `Category: ${officialInfo.category}` : null,
    officialInfo?.address    ? `Address: ${officialInfo.address}` : null,
    officialInfo?.description ? `Official description: ${officialInfo.description}` : null,
  ].filter(Boolean).join("\n");

  return [
    `You are summarizing what travelers say about "${placeName}".`,
    `Only use the community observations and official information below — do not add any knowledge beyond what is provided.`,
    "",
    officialLines ? `Official information:\n${officialLines}\n` : null,
    `Community observations (${posts.length} posts):\n${communityLines}`,
    "",
    `Write a concise 2–3 sentence summary of what visitors say about this place. ` +
      `Focus on common themes, highlights, and practical insights. ` +
      `Do not include specific traveler names, usernames, or personal details.`,
  ].filter((l) => l !== null).join("\n");
}

/**
 * Generate (or return cached) an AI summary for a place.
 *
 * @param placeId     Canonical place UUID.
 * @param placeName   Display name for the place (used in the prompt).
 * @param posts       Top posts for this place (at least MIN_POSTS required).
 * @param officialInfo Optional FSQ/official data injected into the prompt.
 * @param sc          Optional Supabase client (defaults to service client).
 * @returns           AiSummary or null.
 */
export async function generateAiSummary(
  placeId: string,
  placeName: string,
  posts: AiSummaryPost[],
  officialInfo: {
    address?: string | null;
    description?: string | null;
    category?: string | null;
  } | null,
  sc?: SupabaseClient,
): Promise<AiSummary | null> {
  if (posts.length < AI_SUMMARY_MIN_POSTS) return null;

  const nowMs = Date.now();
  const client = sc ?? getServiceClient();

  // Check cache
  if (client) {
    const { data: cached, error: cacheErr } = await client
      .from("place_ai_summaries")
      .select("text, generated_at")
      .eq("place_id", placeId)
      .maybeSingle();

    // This cache read is the only thing standing between a place-detail request
    // and a paid gpt-5.4-mini call. Unchecked, an unreadable place_ai_summaries
    // reads as a cache MISS on every request — so for as long as the table is
    // unavailable the TTL stops existing, every viewer of every busy place
    // triggers a fresh generation, and each one upserts over a summary that was
    // still inside its cache window. Return the null this function already uses
    // for "no summary" so the caller renders without one, instead of spending
    // per-request money to rewrite a cache we could not read.
    if (cacheErr) {
      console.warn("placeAiSummary: cache read failed:", cacheErr.message);
      return null;
    }

    if (cached) {
      const ageMs = Date.now() - new Date((cached as any).generated_at).getTime();
      if (ageMs < AI_SUMMARY_CACHE_TTL_MS) {
        return {
          text:         (cached as any).text as string,
          groundedOn:   "community+official",
          generatedAt:  (cached as any).generated_at as string,
          disclaimer:   "AI-generated summary based on community posts and official information. May not reflect current conditions.",
        };
      }
    }
  }

  // Generate fresh summary
  try {
    const topPosts = posts.slice(0, TOP_POST_LIMIT);
    const prompt = buildPrompt(placeName, topPosts, officialInfo);

    const response = await getOpenAI().chat.completions.create({
      model:       SUMMARY_MODEL,
      messages:    [{ role: "user", content: prompt }],
      max_completion_tokens: 400,
      reasoning_effort:      "none",
    });

    const text = response.choices[0]?.message?.content?.trim();
    if (!text) return null;

    const generatedAt = new Date(nowMs).toISOString();
    const postIdsUsed = topPosts.map((p) => p.id);

    // Cache the result (best-effort)
    if (client) {
      await client
        .from("place_ai_summaries")
        .upsert(
          {
            place_id:      placeId,
            text,
            generated_at:  generatedAt,
            post_ids_used: postIdsUsed,
          },
          { onConflict: "place_id" },
        )
        .then(({ error }) => {
          if (error) console.warn("placeAiSummary: cache upsert failed:", error.message);
        });
    }

    return {
      text,
      groundedOn:  "community+official",
      generatedAt,
      disclaimer:  "AI-generated summary based on community posts and official information. May not reflect current conditions.",
    };
  } catch (err) {
    console.warn("placeAiSummary: AI generation failed:", err instanceof Error ? err.message : String(err));
    return null;
  }
}

// ── The summary in another language ───────────────────────────────────────────

/** How long a page waits for a translation. If it takes longer, this reader gets the English text and the next one the translation. */
const TRANSLATION_WAIT_MS = 5_000;
/** After an attempt nothing is paid for the same summary and language for this long, whatever became of the attempt. */
const TRANSLATION_REST_MS = 60 * 60 * 1_000;
const MOST_ATTEMPTS_KEPT = 1_000;
const attempts = new Map<string, { at: number; text: Promise<string | null> }>();

/**
 * The same summary in the reader's language.
 *
 * The page of a place is built once and kept for every reader, with the summary in English. The finished English text is
 * translated the first time somebody opens the page in another language, and kept in content_translations, whose key has
 * the language. The row names the summary it was made from: a new summary is translated anew, and one that may not be
 * shown any more (placeLivingCommunity.ts) takes its translations with it.
 *
 * More languages do not loosen the brake on paid calls. A place gets a new summary at most once a day, and each summary
 * is translated once per language we write in. After a failed attempt nothing is paid for an hour, and nothing at all
 * while the table cannot be read. `attempts` holds the same when nothing can be stored, and when many people open one
 * place at once.
 */
export async function summaryInLanguage(
  locale: ServerLocale, placeId: string, summary: AiSummary, sc: SupabaseClient, waitMs = TRANSLATION_WAIT_MS,
): Promise<AiSummary> {
  if (locale === SOURCE_LOCALE) return summary;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
  const text = await Promise.race([translationOf(locale, placeId, summary, sc).catch(() => null), late]);
  clearTimeout(timer);
  return { ...summary, text: text ?? summary.text, disclaimer: tr(locale, "area.aiSummary") };
}

async function translationOf(locale: Translated, placeId: string, summary: AiSummary, sc: SupabaseClient): Promise<string | null> {
  const madeFrom = Date.parse(summary.generatedAt);
  const key = `${placeId} ${locale} ${madeFrom}`;
  const attempt = () => { const last = attempts.get(key); return last && Date.now() - last.at < TRANSLATION_REST_MS ? last.text : null; };
  const known = attempt();
  if (known) return known;
  const { data: kept, error } = await sc.from("content_translations").select("translated_fields, status, updated_at")
    .eq("entity_type", TRANSLATED_ENTITY).eq("entity_id", placeId).eq("target_language", locale).maybeSingle();
  if (error) {
    console.warn("placeAiSummary: translation read failed:", error.message);
    return null;
  }
  const fields = (kept as { translated_fields?: { text?: unknown; generatedAt?: unknown } } | null)?.translated_fields;
  if (kept && Date.parse(String(fields?.generatedAt)) === madeFrom) {
    if (kept.status === "translated" && typeof fields?.text === "string") return fields.text;
    if (Date.now() - Date.parse(String(kept.updated_at)) < TRANSLATION_REST_MS) return null;
  }
  const begunMeanwhile = attempt();
  if (begunMeanwhile) return begunMeanwhile;
  const text = translateSummary(locale, placeId, summary, sc);
  attempts.delete(key); // so that the order of the map is the order of the attempts
  attempts.set(key, { at: Date.now(), text });
  if (attempts.size > MOST_ATTEMPTS_KEPT) attempts.delete(attempts.keys().next().value!);
  return text;
}

async function translateSummary(locale: Translated, placeId: string, summary: AiSummary, sc: SupabaseClient): Promise<string | null> {
  let text: string | null = null;
  try {
    const response = await getOpenAI().chat.completions.create({
      model: SUMMARY_MODEL,
      messages: [
        { role: "system", content: `Translate this short summary of what travelers say about a place. Keep its meaning exactly: add nothing, leave nothing out, and keep every doubt and condition. Answer with the translation only. ${writeInLanguage(locale)}` },
        { role: "user", content: summary.text },
      ],
      max_completion_tokens: 1_200,
      reasoning_effort: "none",
    });
    const answer = response.choices[0]?.message?.content?.trim().normalize("NFC") ?? "";
    if (validateTranslation(summary.text, answer, locale).valid && isWrittenIn(locale, answer)) text = answer;
    else console.warn("placeAiSummary: the model did not answer with a translation");
  } catch (err) {
    console.warn("placeAiSummary: translation failed:", err instanceof Error ? err.message : String(err));
  }
  try {
    const { error } = await sc.from("content_translations").upsert({
      entity_type: TRANSLATED_ENTITY, entity_id: placeId, source_language: SOURCE_LOCALE, target_language: locale,
      translated_fields: { ...(text === null ? {} : { text }), generatedAt: summary.generatedAt },
      status: text === null ? "failed" : "translated", provider: "openai", error_message: text === null ? "not_translated" : null,
      updated_at: new Date().toISOString(),
    }, { onConflict: "entity_type,entity_id,target_language" });
    if (error) console.warn("placeAiSummary: translation could not be stored:", error.message);
  } catch (err) {
    console.warn("placeAiSummary: translation could not be stored:", err instanceof Error ? err.message : String(err));
  }
  return text;
}

/** Writes the summaries, and translates them. */
const SUMMARY_MODEL = providerModel("openai", "gpt-5.4-mini");

type Translated = Exclude<ServerLocale, "en">;
/** `entity_type` of these rows in content_translations; `entity_id` is the place. */
const TRANSLATED_ENTITY = "place_summary";

/** The letters only this language has. Names of places alone do not make up a third of the words. */
const OWN_LETTERS: Record<Translated, RegExp> = { vi: /[\u00C0-\u024F\u1E00-\u1EFF]/, ar: /\p{Script=Arabic}/u, ko: /\p{Script=Hangul}/u, zh: /\p{Script=Han}/u };

/** A model asked for another language sometimes answers in English all the same. Chinese has no spaces, so there every character is a word. */
function isWrittenIn(locale: Translated, text: string): boolean {
  const words = locale === "zh" ? text.match(/\p{Script=Han}|[^\s\p{Script=Han}]+/gu) ?? [] : text.split(/\s+/);
  return words.filter((word) => OWN_LETTERS[locale].test(word)).length * 3 >= words.length;
}

import { writeInLanguage } from "../../i18n/ai.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js";
import { validateTranslation } from "../translation.js";
