// Place search supplies a current open/closed signal, not exact opening hours.
// Event price_type supplies free admission, not a price for other venues.
type ToolResult = { name: string; result: unknown };
type Payload = Record<string, unknown> | null;
const HOURS = /\b(?:open(?:ing|s)?|clos(?:es|ed|ing)|last (?:entry|admission)|hours|until|24\s*\/\s*7|around the clock)\b/i;
const CLOCK = /\b(?:\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?\b|o['’]?clock)|\d{1,2}:\d{2}|midnight|noon|24\s*\/\s*7|around the clock|\d{1,2}\s*(?:to|[-–])\s*\d{1,2})\b/i;
const MONEY = /(?:[$€£¥₫₹]\s*\d|\b(?:USD|EUR|GBP|VND|PHP|THB|JPY|CAD|AUD)\s*\d|\d[\d,.]*\s*(?:USD|EUR|GBP|VND|PHP|THB|JPY|CAD|AUD|dollars?|euros?|pounds?|dong|pesos?|baht|yen|rupees?)\b)/i;
const PRICE = /\b(?:admission|entry|entrance|ticket|price|fees?|charges?|costs?|priced|tickets?|paid|complimentary)\b/i;
const NON_VENUE = /\b(?:flight|train|bus|taxi|transport|route|transfer|booking|hotel|reservation|estimated travel cost)\b/i;
const FREE = /\b(?:free (?:admission|entry|tickets?)|(?:admission|entry|tickets?) (?:is |are )?free|(?:is|are) free(?:\s+to enter)?|complimentary (?:admission|entry))\b/i;
const BUDGET = /\b(?:budget|limit|set aside|allowance|aim to spend|spending cap|maximum spend|spend at most)\b/i;
// The same checks in the reader's language: compass/answerWords.ts. The sentence put in place follows the words that matched.
const checkedIn = (locale: ServerLocale): [ServerLocale, VenueWords][] => (locale === "en" ? [["en", ENGLISH]] : [[locale, VENUE_WORDS[locale]], ["en", ENGLISH]]); // the reader's first: "24/7" is a word of every language
const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

function claimKinds(text: string, prompt: string, words: VenueWords) {
  const kinds: string[] = [];
  const planningTime = words.planned.test(text);
  if (words.clock.test(text) && (words.hours.test(text) || (words.hours.test(prompt) && !planningTime))) kinds.push("hours");
  const priceContext = words.price.test(text) || words.price.test(prompt);
  const budgetOnly = words.budget.test(text) && !words.stated.test(text);
  if (!words.notVenue.test(text) && !budgetOnly && (words.free.test(text) || (priceContext && (words.money.test(text) || words.gratis.test(text))))) kinds.push("price");
  return kinds;
}
function freeEvents(log: readonly ToolResult[]) {
  const names = new Set<string>();
  for (const tool of log) {
    const rows = asObject(tool.result)?.candidates;
    if (tool.name !== "search_events" || !Array.isArray(rows)) continue;
    for (const row of rows) {
      const event = asObject(row);
      if (event?.priceType !== "free" || typeof event.title !== "string") continue;
      const title = event.title.replace(/^<portava:ugc>|<\/portava:ugc>$/g, "").trim();
      if (title.length >= 3 && title.length < 150 && !/[\p{C}<>]/u.test(title)) names.add(title);
    }
  }
  return [...names];
}

export function groundVenueTerms<A extends { label: string }>(message: string, payload: Payload, toolLog: readonly ToolResult[], prompt = "", actions: readonly A[] = [], locale: ServerLocale = "en") {
  const venues = freeEvents(toolLog);
  const violations = new Set<string>();
  function safeText(text: string) {
    return text.replace(/[^\n]+/g, line => (locale === "th" ? onceInThai : String)(line.split(locale === "en" ? ENGLISH_PARTS : locale === "th" ? THAI_PARTS : PARTS).map(part => {
      const [language, words, kinds] = checkedIn(locale).map(([l, w]) => [l, w, claimKinds(readable(l, part), readable(l, prompt), w).filter(kind => l === locale || kind !== "price" || !aboutTravel(locale, part))] as const).find(found => found[2].length) ?? [];
      if (!language || !words || !kinds) return part;
      // Rebuild supported data from the named source. Matching the number
      // somewhere else on the turn cannot authorize this sentence or its subject.
      if (kinds.length === 1 && kinds[0] === "price" && words.free.test(readable(language, part))) {
        const matching = venues.filter(name => part.toLocaleLowerCase().includes(name.toLocaleLowerCase()));
        if (matching.length) return matching.map(name => tr(remarkLanguage(language, locale, part), "compassChecks.freeAdmission", { name })).join(between(remarkLanguage(language, locale, part)));
      }
      return kinds.map(kind => {
        violations.add(kind === "hours" ? "unverified_venue_hours" : "unverified_admission_price");
        return tr(remarkLanguage(language, locale, part), kind === "hours" ? "compassChecks.unknownHours" : "compassChecks.unknownPrice");
      }).join(between(remarkLanguage(language, locale, part)));
    }).join("")));
  }
  const result = safeText(message);
  let corrected = false;
  function safeField(value: unknown) {
    if (typeof value !== "string") return value;
    const safe = safeText(value);
    if (safe !== value) corrected = true;
    return safe;
  }
  let safePayload = payload;
  if (payload?.type === "itinerary" && Array.isArray(payload.days)) {
    safePayload = { ...payload, destination: safeField(payload.destination), days: payload.days.map(day => {
      const d = asObject(day);
      if (!d) return day;
      return { ...d, label: safeField(d.label), highlights: Array.isArray(d.highlights) ? d.highlights.map(safeField) : [] };
    }) };
  }
  const quickActions = actions.filter(action => safeText(action.label) === action.label);
  return { message: result, payload: safePayload, quickActions, violations: [...violations], changed: corrected || result !== message || quickActions.length !== actions.length };
}

/** Send safe complete narrative sentences early. The remaining model JSON is
 * held until the validated envelope is available, including its itinerary. */
export class CompassVenueStream {
  private raw = "";
  private chunks: string[] = [];
  private sent = 0;
  private prefixText = "";
  constructor(private readonly emit: (chunk: string) => void, private readonly prompt: string, private readonly locale: ServerLocale = "en") {}
  push(chunk: string) {
    if (this.chunks.length === 0) this.emit(""); // Let a caller disconnect before a complete sentence arrives.
    this.raw += chunk;
    this.chunks.push(chunk);
    const header = /^\s*\{\s*"message"\s*:\s*"/.exec(this.raw);
    if (!header) return;
    const content = /^(?:[^"\\]|\\.)*/.exec(this.raw.slice(header[0].length))![0];
    const boundary = [...content.matchAll(this.locale === "en" ? /[.!?]\s+(?=[A-Z])/g : this.locale === "th" ? THAI_FINISHED : /(?:[.!?؟]\s+|[。！？][”’）」』]?\s*)(?=[¿¡«“]?\s?[\p{Lu}\p{Script=Arabic}\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu)].at(-1);
    if (!boundary) return;
    const end = boundary.index! + boundary[0].length;
    const position = header[0].length + end;
    if (position <= this.sent) return;
    let prefix: string;
    try { prefix = JSON.parse('"' + content.slice(0, end) + '"'); } catch { return; }
    if (groundVenueTerms(prefix, null, [], this.prompt, [], this.locale).changed) return;
    this.emit(this.raw.slice(this.sent, position));
    this.sent = position;
    this.prefixText = prefix;
  }
  finish(corrected?: { message: string; payload: Payload; quickActions: unknown[] }) {
    if (corrected) {
      if (!this.sent) { this.emit(JSON.stringify(corrected)); return; }
      // Only complete, unchanged prefix sentences can have been sent.
      const rest = corrected.message.slice(this.prefixText.length);
      this.emit(JSON.stringify(rest).slice(1) + ',"payload":' + JSON.stringify(corrected.payload) + ',"quickActions":' + JSON.stringify(corrected.quickActions) + '}');
      return;
    }
    let position = 0;
    for (const chunk of this.chunks) {
      const end = position + chunk.length;
      if (end > this.sent) this.emit(chunk.slice(Math.max(0, this.sent - position)));
      position = end;
    }
  }
}

import { readable, remarkLanguage, VENUE_WORDS, type VenueWords } from "./answerWords.js"; import { THAI_SENTENCE_SPACE } from "./answerWordsThai.js";
import { tr, type ServerLocale } from "../i18n/index.js"; import { isFullWidth } from "../i18n/locale.js";

/** Between two sentences of ours. And whether a sentence is about a journey or a room in the reader's language: then an English word in it ("ticket", "charges") is no price of admission either. */
const between = (locale: ServerLocale): string => (isFullWidth(locale) ? "" : " "), aboutTravel = (locale: ServerLocale, text: string): boolean => locale !== "en" && VENUE_WORDS[locale].notVenue.test(readable(locale, text));

/** "เปิด 9 โมง ปิด 3 ทุ่ม" is two parts in Thai, and one remark is enough for both. */ const onceInThai = (line: string): string => (["unknownHours", "unknownPrice"] as const).reduce((said, key) => { const remark = tr("th", `compassChecks.${key}`); while (said.includes(`${remark} ${remark}`)) said = said.replace(`${remark} ${remark}`, remark); return said; }, line); /** Where a line is cut into the parts that are judged one by one. An English reader's answer is cut as it always was. */
const ENGLISH_PARTS = /((?<=[.!?;])\s+(?=[\p{Lu}\d])|(?<=;)\s+)/u;
const PARTS = /((?<=[.!?;؟؛])\s+(?=[¿¡«“]?\s?[\p{Lu}\p{Script=Arabic}\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])|(?<=[.!?;؟؛])(?<!(?<!\p{L})(?:aprox|approx|env|max|min|máx|mín)\.)\s+(?=\d)|(?<=[;؛])\s+|(?<=[。！？；][”’）」』]?)\s*(?![”’）」』\s]|$))/u, THAI_PARTS = new RegExp(`(${THAI_SENTENCE_SPACE}|${PARTS.source.slice(1, -1)})`, "u"), THAI_FINISHED = new RegExp(`${THAI_SENTENCE_SPACE}(?=[^\\n]{12})`, "gu"); // Chinese has no space behind its full stop, and Thai has no full stop; what has been written so far ends with a Thai sentence only once enough follows to see that it does not go on

const ENGLISH: VenueWords = {
  hours: HOURS, clock: CLOCK, money: MONEY, price: PRICE, notVenue: NON_VENUE, free: FREE, budget: BUDGET,
  gratis: /\b(?:free|complimentary)\b/i,
  planned: /\b(?:meet|visit|arrive|schedule|aim|suggest|plan to|leave by|set out)\b/i,
  stated: /\b(?:admission|entry|entrance|ticket)(?:\s+fee)?\s+(?:costs?|is|at|of|=)/i,
};
