/**
 * What Compass says in English and keeps, in the language of whoever reads it.
 *
 * The reasons of a pick are stored with it, nudges and suggested fixes wait in tables, the cards of an answer are
 * stored with the conversation and given to the assistant again. All of that stays English; a person may also change
 * the language in between. So the texts are translated here, at the reading end, out of the English ones.
 */
import { formatDate, formatList, formatNumber, utcMoment, withUnit } from "../i18n/format.js";
import { languageInside } from "../i18n/languages.js";
import { trName } from "../i18n/names.js";
import { SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "../i18n/index.js";
import { storedText } from "../i18n/stored.js";
import { placeWord, placeWordInside } from "../lib/placeWords.js"; import { withMarksFor } from "./compassMemoryLanguages.js";
import type { RankingFactor } from "./CompassRecommendationEngine.js";

const dayText = (locale: ServerLocale, isoDay: string): string =>
  /^\d{4}-\d{2}-\d{2}$/.test(isoDay) ? formatDate(locale, `${isoDay}T00:00:00Z`, { dateStyle: "medium", timeZone: "UTC" }) : isoDay;

/** "Traveler report — unverified · a few recent traveler reports", "busy right now", "10–20 min line". */
export const liveReadingText = (locale: ServerLocale, english: string): string =>
  storedText(locale, "liveReading", english, (name, value) =>
    name === "level" || name === "trend" ? trName(locale, "liveReading", value.replace(/ /g, "_"), value)
      : name === "min" || name === "limit" ? withUnit(locale, value, "minute") : liveReadingText(locale, value));

// ── Why this? ────────────────────────────────────────────────────────────────

const RHYTHM: Record<string, MessageKey> = {
  morning: "compassFactor.rhythmMorning", afternoon: "compassFactor.rhythmAfternoon",
  evening: "compassFactor.rhythmEvening", night: "compassFactor.rhythmNight",
};
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** Reasons whose detail is a list of interests. */
const LISTS_INTERESTS = new Set(["interest_match", "memory_preference", "circle_memory_preference"]);

function detailText(locale: ServerLocale, { key, detail }: RankingFactor): string | undefined {
  if (!detail) return undefined;
  if (LISTS_INTERESTS.has(key)) return formatList(locale, detail.split(", ").map((word) => placeWordInside(locale, word)));
  if (key === "city_match") return detail;
  if (key === "language_match") return languageInside(locale, detail);
  if (key === "social_style") { const style = trName(locale, "dna", `choice_${detail.replace("-", "_")}`, detail); return style === detail ? undefined : style; }
  if (key === "city_rhythm") {
    const [day, part] = detail.split(" ");
    const weekday = WEEKDAYS.indexOf(day!);
    // 1 February 2026 is a Sunday.
    return weekday < 0 || !RHYTHM[part!] ? undefined
      : tr(locale, RHYTHM[part!]!, { day: formatDate(locale, Date.UTC(2026, 1, 1 + weekday), { weekday: "long", timeZone: "UTC" }) });
  }
  const live = liveReadingText(locale, detail);
  const text = live === detail ? storedText(locale, "compassFactor", detail) : live;
  return text === detail ? undefined : text; // a note of the ranker's own; the reason stands without it
}

export function factorForReader(locale: ServerLocale, factor: RankingFactor): RankingFactor {
  if (locale === SOURCE_LOCALE) return factor;
  const { detail: _english, ...rest } = factor;
  const detail = detailText(locale, factor);
  const label = storedText(locale, "compassFactor", factor.label, (name, value) =>
    name === "category" ? placeWordInside(locale, value)
      : name === "value" || name === "reason" ? liveReadingText(locale, value)
        : name === "level" ? trName(locale, "liveReading", value, value)
          : name === "intent" || name === "kind" ? trName(locale, "compassFactor", `${name}_${value.replace(/[ -]/g, "_")}`, value)
            : name === "until" && !Number.isNaN(Date.parse(value)) ? utcMoment(locale, value) : value);
  return { ...rest, label, ...(detail ? { detail } : {}) };
}

/** "Recommended for you: …" from at most three reasons, heaviest first. The English sentence is built where it always was. */
export function whyThisForReader(locale: ServerLocale, factors: readonly RankingFactor[]): string {
  const reasons = factors.map((factor) => {
    const { label, detail } = factorForReader(locale, factor);
    const beginsWithName = factor.label.includes(label.split(" ")[0]!); // "Da Nang ..." stands in the English as well
    const inSentence = beginsWithName ? label : label.charAt(0).toLocaleLowerCase(locale) + label.slice(1);
    return detail ? tr(locale, "compassWhy.withDetail", { factor: inSentence, detail }) : inSentence;
  });
  return tr(locale, "compassFactor.whyThis", { reasons: formatList(locale, reasons) });
}

// ── Nudges ───────────────────────────────────────────────────────────────────

interface Confident { sourceClass?: string; label?: string; dataNote?: string }

/** "Verified live" and the note that explains it. */
export function confidenceForReader<T>(locale: ServerLocale, confidence: T): T {
  if (locale === SOURCE_LOCALE || !confidence || typeof confidence !== "object") return confidence;
  const { sourceClass, label, dataNote } = confidence as Confident;
  const note = dataNote && [storedText(locale, "confidence", dataNote), storedText(locale, "sense", dataNote)].find((text) => text !== dataNote);
  return { ...confidence, ...(label ? { label: trName(locale, "confidence", sourceClass, label) } : {}), ...(note ? { dataNote: note } : {}) };
}

/** "12.4" as the reader writes it. */
const decimal = (locale: ServerLocale, value: string): string => (Number.isFinite(Number(value)) ? formatNumber(locale, Number(value)) : value);

const nudgeText = (locale: ServerLocale, english: string): string => storedText(locale, "sense", english, (name, value) =>
  name === "summary" ? storedText(locale, "weather", value) : name === "min" ? withUnit(locale, value, "minute") : name === "mm" ? decimal(locale, value) : value);

export function nudgeForReader<T extends { title: string; body: string; confidence?: unknown }>(locale: ServerLocale, nudge: T): T {
  if (locale === SOURCE_LOCALE) return nudge;
  return { ...nudge, title: nudgeText(locale, nudge.title), body: nudgeText(locale, nudge.body), confidence: confidenceForReader(locale, nudge.confidence) };
}

// ── Trip Heartbeat ───────────────────────────────────────────────────────────

/** A problem of a trip plan, a suggested fix ("{problem} {suggestion}") or the reason a fix was not made. */
export const heartbeatText = (locale: ServerLocale, english: string): string => storedText(locale, "heartbeat", english, (name, value) =>
  name === "issue" ? heartbeatText(locale, value)
    : name === "weather" ? storedText(locale, "weather", value)
      : name === "day" ? dayText(locale, value)
        : name === "min" || name === "gap" ? withUnit(locale, value, "minute") : name === "mm" ? decimal(locale, value) : value);

export function heartbeatForReader<T extends { issues: readonly { reason: string }[]; risks: readonly { label: string; detail: string }[] }>(locale: ServerLocale, heartbeat: T): T {
  if (locale === SOURCE_LOCALE) return heartbeat;
  return {
    ...heartbeat,
    issues: heartbeat.issues.map((issue) => ({ ...issue, reason: heartbeatText(locale, issue.reason) })),
    risks: heartbeat.risks.map((risk) => ({ ...risk, label: heartbeatText(locale, risk.label), detail: heartbeatText(locale, risk.detail) })),
  };
}

// ── What Portava remembers, recaps, On this day ──────────────────────────────

interface Remembered { group: string; label: string; title: string; detail?: string; subjectType: string }

export const remembered = (locale: ServerLocale, english: string): string => storedText(locale, "remembers", english, (name, value) =>
  name === "interest" ? placeWordInside(locale, value) : value);

/** Titles are ours for what Portava worked out or read from settings. Elsewhere they are names people gave, or the kind of the item. */
function rememberedItemForReader<T extends Remembered>(locale: ServerLocale, item: T): T {
  const { inferredNote, controls } = item as { inferredNote?: string; controls?: { correct: { note?: string } } };
  const isChoice = item.subjectType === "passport:interest" || item.subjectType === "passport:travel_style";
  const title = isChoice ? placeWord(locale, item.title)
    : item.group === "derived_memory" || item.group === "profile" || item.group === "availability" ? remembered(locale, item.title)
      : item.label === "Saved place" || item.label === "Stamp" ? item.title.replace(item.label, remembered(locale, item.label))
        : item.title === item.label || item.title === "Compass memory" ? remembered(locale, item.title) : item.group === "saved_compass_memory" ? withMarksFor(locale, item.title) : item.title;
  return {
    ...item, label: remembered(locale, item.label), title,
    ...(item.group === "availability" && item.detail ? { detail: remembered(locale, item.detail) } : {}),
    ...(inferredNote ? { inferredNote: remembered(locale, inferredNote) } : {}),
    ...(controls?.correct.note ? { controls: { ...controls, correct: { ...controls.correct, note: remembered(locale, controls.correct.note) } } } : {}),
  };
}

interface RememberedPart { label: string; description?: string; items: Remembered[] }

/** One of the three surfaces: its groups or sections, its items, the time it covers and the notes under it. */
export function rememberedForReader<T extends { notes: string[] }>(locale: ServerLocale, surface: T): T {
  if (locale === SOURCE_LOCALE) return surface;
  const parts = (list: RememberedPart[]) => list.map((part) => ({
    ...part, label: remembered(locale, part.label), ...(part.description ? { description: remembered(locale, part.description) } : {}),
    items: part.items.map((item) => rememberedItemForReader(locale, item)),
  }));
  const { groups, sections, items, window, kind } = surface as {
    groups?: RememberedPart[]; sections?: RememberedPart[]; items?: Remembered[]; kind?: string; window?: { from: string | null; label: string };
  };
  return {
    ...surface, notes: surface.notes.map((note) => remembered(locale, note)),
    ...(groups ? { groups: parts(groups) } : {}), ...(sections ? { sections: parts(sections) } : {}),
    ...(items ? { items: items.map((item) => rememberedItemForReader(locale, item)) } : {}),
    ...(window ? { window: { ...window, label: windowText(locale, kind, window) } } : {}),
  };
}

function windowText(locale: ServerLocale, kind: string | undefined, window: { from: string | null; label: string }): string {
  if (kind === "month" && window.from) return formatDate(locale, window.from, { month: "long", year: "numeric", timeZone: "UTC" });
  return kind === "milestone" || !window.from ? remembered(locale, window.label) : window.label;
}

// ── The feed when Compass itself is down ─────────────────────────────────────

/** The titles compass/CompassFallbackFeedBuilder.ts gives an item that has no name of its own. */
const FALLBACK_TITLES = new Map(([
  "compass.emergencyContacts", "compass.safeReturn", "compass.sos", "compass.activeTrip", "compass.upcomingTrip", "compass.activeBooking",
  "compass.telegraphThread", "compass.verifiedEvent", "compass.cityGuide", "compass.passportStamp", "compass.suggestedTraveler",
] satisfies MessageKey[]).map((key) => [tr(SOURCE_LOCALE, key), key] as const));

export function fallbackItemForReader<T extends { title: string }>(locale: ServerLocale, item: T): T {
  const key = locale === SOURCE_LOCALE ? undefined : FALLBACK_TITLES.get(item.title);
  return key ? { ...item, title: tr(locale, key) } : item;
}
