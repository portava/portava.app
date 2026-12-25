/**
 * What the server says about somebody's memories, in the reader's language, as an answer leaves.
 *
 * The English is built where it always was: memoryNarrative.ts also writes a stored projection, the action engine is
 * read by tests and by the assistant. Here the same facts are said again, from the parts of the answer and not from its
 * sentences, so that a title, a caption or the name of a place is never taken for one of our words.
 */
import { countryForReader, placeWithCountry } from "../../i18n/countries.js";
import { formatDate, formatList, utcMoment } from "../../i18n/format.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js";
import { storedText } from "../../i18n/stored.js";
import { translateFailure } from "../../i18n/errors/translate.js";
import { confidenceForReader } from "../../compass/readerTexts.js";
import type { FusedAnswer } from "./historicalTruth.js";
import type { ActionMenu, DoAgainPlan } from "./memoryActionService.js";
import { occurrenceDate, type MemoryNarrative, type NarrativeCounts, type NarrativeFactKind, type NarrativeMemoryRow } from "./memoryNarrative.js";
import type { MemoryResurfacingControl } from "./memoryResurfacingControls.js";

// ── The summary ──────────────────────────────────────────────────────────────

/** The day, month or year of a memory, exactly as precise as the English says it. */
export const memoryDate = (locale: ServerLocale, memory: NarrativeMemoryRow): string | null =>
  occurrenceDate(memory, (ms, options, timeZone) => formatDate(locale, ms, { ...options, timeZone }, "en-GB"))?.text ?? null;

/** "Hội An, Vietnam" as the memory stores it, with the country as the reader knows it. A place without a city is the country itself. */
export const memoryPlace = (locale: ServerLocale, place: string, memory: NarrativeMemoryRow): string =>
  place === memory.location_country?.trim() ? countryForReader(locale, place) : placeWithCountry(locale, place);

/** The deterministic summary clause by clause: the same facts in the same order, each still naming the fact it states. */
export function narrativeForReader(locale: ServerLocale, narrative: MemoryNarrative, memory: NarrativeMemoryRow, counts: NarrativeCounts): MemoryNarrative {
  if (locale === SOURCE_LOCALE) return narrative;
  const date = memoryDate(locale, memory);
  const facts = narrative.facts.map((fact) => (fact.kind === "occurred_on" && date ? { ...fact, text: date }
    : fact.kind === "place" ? { ...fact, text: memoryPlace(locale, fact.text, memory) } : fact));
  const factOf = (at: number) => facts.find((fact) => fact.fact_id === narrative.segments[at]?.fact_ids[0]);
  const clause = (kind: NarrativeFactKind, text: string, at: number): string => {
    switch (kind) {
      case "title": return tr(locale, "memoryText.title", { title: text });
      case "occurred_on": return at === 0 ? tr(locale, "memoryText.fromDate", { date: text }) : text;
      case "place": return tr(locale, at === 0 ? "memoryText.inPlace" : "memoryText.place", { place: text });
      case "photo_count": return tr(locale, "memoryText.photos", { count: counts.photos });
      case "people_count": return tr(locale, factOf(at - 1)?.kind === "photo_count" ? "memoryText.andPeople" : "memoryText.people", { count: counts.people });
      case "caption": return tr(locale, "memoryText.caption", { caption: text });
    }
  };
  const segments = narrative.segments.map((segment, at) => {
    const fact = factOf(at)!;
    return { ...segment, text: clause(fact.kind, fact.text, at), after: BETWEEN[locale]?.[segment.after] ?? segment.after };
  });
  return {
    ...narrative, facts, segments,
    summary: segments.length ? segments.map((segment) => segment.text + segment.after).join("") : tr(locale, "memoryText.nothing"),
  };
}

export const aiDisclosure = (locale: ServerLocale): string => tr(locale, "memoryText.aiDisclosure");

/** Why a memory is not sent to the AI, naming the settings that forbid it. */
export const notSentToAi = (locale: ServerLocale, controls: readonly MemoryResurfacingControl[]): string =>
  tr(locale, "memoryText.notSent", { names: formatList(locale, controls.map((control) => tr(locale, `memoryText.control_${control}`)), " and ") });

/** "place:<id>" or "person:<id>", as the graph names a chapter. */
export function chapterLabel(locale: ServerLocale, key: string, english: string): string {
  const [, kind, id] = /^(place|person):(.+)$/s.exec(key) ?? [];
  if (locale === SOURCE_LOCALE || !kind) return english;
  return tr(locale, kind === "place" ? "memoryText.returningTo" : "memoryText.travellingWith", { id: id! });
}

// ── What can be done with a memory ───────────────────────────────────────────

const said = (locale: ServerLocale, english: string): string => storedText(locale, "memoryAction", english, (name, value) => (name === "at" ? utcMoment(locale, value) : value));

/** A refused action says why in the words of the refusal itself (i18n/errors), so the menu and the route agree. */
export function menuForReader(locale: ServerLocale, menu: ActionMenu): ActionMenu {
  if (locale === SOURCE_LOCALE) return menu;
  return { ...menu, actions: menu.actions.map((action) => (action.message === null ? action : { ...action, message: translateFailure(locale, action.message) ?? said(locale, action.message) })) };
}

function fusionForReader(locale: ServerLocale, { historical, current, ...rest }: FusedAnswer): FusedAnswer {
  const noted = <T extends { dataNote?: string }>(confidence: T): T =>
    ({ ...confidenceForReader(locale, confidence), ...(confidence.dataNote ? { dataNote: said(locale, confidence.dataNote) } : {}) });
  const day = historical.as_of?.slice(0, 10);
  const date = day && formatDate(locale, day, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return {
    ...rest,
    fusion_note: said(locale, rest.fusion_note),
    historical: {
      ...historical, confidence: noted(historical.confidence),
      claim: date ? tr(locale, "memoryAction.recordedOn", { place: historical.subject, date }) : tr(locale, "memoryAction.recorded", { place: historical.subject }),
    },
    current: current.available ? { ...current, statement: said(locale, current.statement), confidence: noted(current.confidence) } : { ...current, reason: said(locale, current.reason) },
  };
}

/** The engine's own note on why it was not asked names tables and flags; a reader is told the one thing that matters to them. */
function freeTimeNote(locale: ServerLocale, english: string): string {
  const own = said(locale, english);
  return own === english ? tr(locale, "memoryAction.freeTimeUnread") : own;
}

export function planForReader(locale: ServerLocale, plan: DoAgainPlan): DoAgainPlan {
  if (locale === SOURCE_LOCALE) return plan;
  return {
    ...plan, fusion: fusionForReader(locale, plan.fusion),
    freedom: plan.freedom.consulted ? plan.freedom : { ...plan.freedom, info: freeTimeNote(locale, plan.freedom.info) },
  };
}

/** Where to go. The label is a place, a title, or, where the memory has neither, a sentence of ours. */
export const wayBackForReader = <T extends { navigation: { label: string } }>(locale: ServerLocale, way: T): T =>
  way.navigation.label === tr(SOURCE_LOCALE, "memoryAction.whereItHappened") ? { ...way, navigation: { ...way.navigation, label: tr(locale, "memoryAction.whereItHappened") } } : way;

/** What stands between two clauses of a summary, by what stands there in English. Thai has a space and no full stop. */
const BETWEEN: Partial<Record<ServerLocale, Record<string, string>>> = {
  ar: { ", ": "، " }, zh: { ", ": "，", ". ": "。", ".": "。" }, ja: { ", ": "、", ". ": "。", ".": "。" }, th: { ", ": " ", ". ": " ", ".": "" },
};
