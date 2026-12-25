/**
 * AI drafts of a memory's summary in the languages besides English: what the model is asked for, and the check that a
 * draft has to pass before its owner sees it.
 *
 * The English check (memoryNarrative.ts checkAiNarrative) is an allowlist of English words and would refuse every draft
 * in another language. This one keeps its rule, nothing but the facts and a few connecting words, and is stricter where
 * the grammar of another language would open a gap: the facts are sent already worded for the reader, and a draft may
 * use the date, a count or a place only as that exact run of words. A draft that says anything else costs the owner
 * nothing; they get the template in their language.
 */
import { tr, type ServerLocale } from "../../i18n/index.js";
import { writeInLanguage } from "../../i18n/ai.js";
import { KOREAN_PARTICLES, withoutParticle } from "./memoryNarrativeKorean.js"; import { JOINED_AS_A_WHOLE, JOINING_WORDS, lengthInWords, WORD } from "./memoryNarrativeWords.js"; import { AI_NARRATIVE_MAX_CHARS, AI_NARRATIVE_MAX_WORDS, type AiNarrativeCheck, type AiNarrativeRejection, type NarrativeAiFacts } from "./memoryNarrative.js";

type Language = Exclude<ServerLocale, "en">;

/** Words that join facts and state none themselves: no person, place, time, amount, feeling, activity or negation. */
const JOINING: Record<Language, readonly string[]> = { ...JOINING_WORDS,
  vi: ["một", "kỷ niệm", "của", "bạn", "ở", "tại", "từ", "vào", "ngày", "với", "cùng", "và", "có", "này", "là", "về", "trong"],
  ar: ["ذكرى", "الذكرى", "هذه", "في", "من", "مع", "و", "بتاريخ", "يوم", "عن", "هي", "إلى"], ko: ["추억", "함께", "함께한", "담은", "있는", "날", "및", "그리고", ...KOREAN_PARTICLES], zh: ["这", "这是", "这段", "一段", "段", "回忆", "的", "在", "于", "和", "与", "及", "一起", "是", "有", "里", "中", "关于", "来自"],
};

const plain = (text: string): string => text.normalize("NFC").replace(/[\u2066-\u2069\u200E\u200F]/g, "").trim();
const wordsOf = (text: string): string[] => (plain(text).match(WORD) ?? []).map((word) => word.toLowerCase()); // a sign of Chinese, Japanese or Thai is a word of its own: there are no spaces to cut at

/** Letters, marks, digits 0-9, spaces and ordinary punctuation. Emoji, symbols, links and handles are refused with everything else. */
const ALLOWED = /^[\p{L}\p{M}0-9\s.,;:!?()\-–—…'‘’"“”«»،؛؟，。、；：！？（）·「」『』]*$/u;
const QUOTED = /[“"«「『]([^“”"«»「」『』]*)[”"»」』]/gu;

const ownerForm = (text: string): string => plain(text).replace(/’/g, "'").replace(/[.!?…]+$/u, "").trim();

/** The facts as the model gets them: counts and the date in the reader's own words, the rest as stored. */
export interface WordedFacts { title: string | null; caption: string | null; date: string | null; place: string | null; photos: string | null; people: string | null }

export const wordFacts = (locale: Language, facts: NarrativeAiFacts, date: string | null): WordedFacts => ({
  title: facts.title, caption: facts.caption, place: facts.place, date,
  photos: facts.photos === null ? null : plain(tr(locale, "memoryText.photos", { count: facts.photos })),
  people: facts.people === null ? null : plain(tr(locale, "memoryText.andPeople", { count: facts.people })),
});

export function narrativeMessagesIn(locale: Language, facts: WordedFacts): Array<{ role: "system" | "user"; content: string }> {
  return [
    {
      role: "system",
      content: `You draft a one-sentence summary of one travel Memory for the person who owns it, at most 40 words, using ONLY the facts in the user message. ${writeInLanguage(locale)} `
        + `Use the title, the place, the date and the phrases with a number exactly as they are written; join them only with these words: ${JOINING[locale].join(", ")}. `
        + "Add no other word: no person, name, pronoun, place, venue, time, food, activity, weather, season, feeling or outcome. Do not quote, paraphrase or translate the title or the caption. "
        + "No quotation marks, emoji, hashtags, @-mentions or links. Reply with the summary text only.",
    },
    { role: "user", content: `Facts (JSON):\n${JSON.stringify(Object.fromEntries(Object.entries(facts).filter(([, fact]) => fact !== null)))}` },
  ];
}

/** Marks every run of `phrase` in `words` as accounted for and says how many there are. */
function cover(words: readonly string[], covered: Set<number>, phrase: string | null): number {
  const run = phrase === null ? [] : wordsOf(phrase);
  let runs = 0;
  for (let at = 0; run.length > 0 && at + run.length <= words.length; at += 1) {
    if (!run.every((word, i) => words[at + i] === word)) continue;
    run.forEach((_, i) => covered.add(at + i));
    runs += 1;
  }
  return runs;
}

export function checkNarrativeIn(locale: Language, raw: string, facts: WordedFacts): AiNarrativeCheck {
  const refuse = (reason: AiNarrativeRejection, detail: string): AiNarrativeCheck => ({ ok: false, reason, detail });
  const text = plain(String(raw ?? "")).replace(/^[“"«「『]([^“”"«»「」『』]*)[”"»」』]$/u, "$1").trim();
  if (!text) return refuse("empty_output", "blank");
  if (text.length > AI_NARRATIVE_MAX_CHARS || lengthInWords(text) > AI_NARRATIVE_MAX_WORDS) return refuse("too_long", `${text.length} chars`);
  if (!ALLOWED.test(text)) return refuse("unsupported_fact", "symbol");
  // Words in quotation marks are said to be the owner's, so they have to be the whole title or the whole caption.
  const own = [facts.title, facts.caption].filter((one): one is string => one !== null).map(ownerForm);
  const quotes = locale === "ko" || locale === "zh" ? /[“"«‘]([^“”"«»‘’]*)[”"»’]/gu : QUOTED; /* where ’ is no apostrophe */ for (const [, quoted] of text.matchAll(quotes)) if (!own.includes(ownerForm(quoted!))) return refuse("altered_owner_text", `quoted: ${quoted}`);
  const unquoted = text.replace(quotes, " ");
  if (/["“”«»「」『』]/u.test(unquoted)) return refuse("altered_owner_text", "unmatched quotation mark");
  const joining = new Set(JOINING[locale].flatMap(wordsOf));
  const known = new Set([...joining, ...Object.values(facts).flatMap((fact: string | null) => (fact === null ? [] : wordsOf(fact)))]);
  // Arabic writes "and" onto the word that follows it: "وصورتان". Korean writes its particles behind a word: "다낭에서".
  const words = wordsOf(unquoted).flatMap((word) => (locale === "ar" && !known.has(word) && word.startsWith("و") ? ["و", word.slice(1)] : locale === "ko" ? withoutParticle(word, known) : [word]));
  const covered = new Set<number>();
  for (const phrase of [facts.title, facts.caption, ...(JOINED_AS_A_WHOLE.has(locale) ? JOINING[locale] : [])]) cover(words, covered, phrase);
  // Twice "4 photos" reads as more photos than there are.
  for (const phrase of [facts.date, facts.photos, facts.people]) if (cover(words, covered, phrase) > 1) return refuse("unsupported_fact", `repeated: ${phrase}`);
  for (const phrase of [facts.place, ...(facts.place?.split(/[,،] |[，、]/) ?? [])]) cover(words, covered, phrase);
  const foreign = words.find((word, at) => !covered.has(at) && (JOINED_AS_A_WHOLE.has(locale) || !joining.has(word))); // a Chinese joining word counts only as a whole: "回" alone is another word
  return foreign === undefined ? { ok: true, summary: text } : refuse("unsupported_fact", `word: ${foreign}`);
}
