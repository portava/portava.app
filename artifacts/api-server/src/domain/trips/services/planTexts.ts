/** Our own words among the plans of a trip, in the reader's language: the title of a plan somebody may not see, and what is wrong with a plan. */
import { countryForReader } from "../../../i18n/countries.js";
import { answersInReadersLanguage } from "../../../i18n/fields.js";
import { formatDate, formatNumber, semicolon } from "../../../i18n/format.js"; import { tripNowText } from "./tripNowTexts.js";
import { SERVER_LOCALES, SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "../../../i18n/index.js";
import { storedText } from "../../../i18n/stored.js";

/** WITHHELD_PLAN_TITLE (policies/privateAnchorAccess.ts) and UNCHECKED_PLAN_TITLE (server/trips/planItemAudience.ts). */
const SLOT_TITLES: readonly MessageKey[] = ["tripInfo.privatePlan", "tripInfo.planNotLoaded"];
const keyOf = new Map(SLOT_TITLES.map((key) => [tr(SOURCE_LOCALE, key), key]));
const inAnyLanguage = new Set(SLOT_TITLES.flatMap((key) => SERVER_LOCALES.map((locale) => tr(locale, key))));

/** Whether an app sends back the title it was shown in place of the real one, in whatever language it was shown. */
export const isSlotTitle = (title: unknown): boolean => typeof title === "string" && inAnyLanguage.has(title);

/** Only a title that is marked as withheld is ours: somebody may call their own plan "Private plan". */
export function slotTitlesForReader<T>(locale: ServerLocale, answer: T): T {
  if (Array.isArray(answer)) return answer.map((item) => slotTitlesForReader(locale, item)) as T;
  if (!answer || typeof answer !== "object" || Object.getPrototypeOf(answer) !== Object.prototype) return answer;
  const own = Object.fromEntries(Object.entries(answer).map(([field, value]) => [field, slotTitlesForReader(locale, value)]));
  const key = own.locationWithheld === true || own.location_withheld === true ? keyOf.get(own.title as string) : undefined; if (own.sourceType === "opportunity" || own.source_type === "opportunity") own.notes = suggestionNote(locale, own.notes);
  return (key ? { ...own, title: tr(locale, key) } : own) as T;
}

/** In front of the routes that answer with plans or stops (app.ts). */
export const slotTitlesInReadersLanguage = answersInReadersLanguage(slotTitlesForReader);

/** What does not fit together in a trip (invariants/TripSpatialConsistency.ts). The app shows only what is inconsistent; the rest stays English. */
export function findingsForReader<T extends { detail: string }>(locale: ServerLocale, findings: T[]): T[] {
  if (locale === SOURCE_LOCALE) return findings;
  return findings.map((finding) => ({ ...finding, detail: storedText(locale, "planFinding", finding.detail, (name, value) =>
    (name === "km" ? formatNumber(locale, Number(value)) : value)) }));
}

/** What to do when something goes wrong: the steps and the reasons to call somebody (TripRescue.ts). The codes in it stay. */
export function rescueForReader<T extends { steps: { action: string; detail: string }[]; escalation: { why: string }[] }>(locale: ServerLocale, plan: T): T {
  if (locale === SOURCE_LOCALE) return plan;
  const text = (english: string) => storedText(locale, "rescue", english, (name, value) =>
    (name === "home" || name === "country" ? (value === "the destination" ? tr(locale, "tripInfo.theDestination") : countryForReader(locale, value)) : value));
  return {
    ...plan, steps: plan.steps.map((step) => ({ ...step, action: text(step.action), detail: text(step.detail) })),
    escalation: plan.escalation.map((one) => ({ ...one, why: text(one.why) })),
  };
}

/** The days of a trip in its timeline (projections/TripTimelineProjection.ts): "SAT 14 MAR" and "Day 3". */
export function timelineDayForReader<T extends { iso: string; dateLabel: string; dateSub: string }>(locale: ServerLocale, day: T): T {
  if (locale === SOURCE_LOCALE) return day;
  const at = Date.parse(`${day.iso}T00:00:00Z`);
  return {
    ...day, dateSub: storedText(locale, "tripInfo", day.dateSub),
    dateLabel: Number.isNaN(at) ? day.dateLabel : formatDate(locale, at, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }),
  };
}

/** "Did you make it to Hoi An?" (TripCloseout.ts). The answer to it is stored with the English question. */
export const closeoutQuestion = (locale: ServerLocale, english: string): string => storedText(locale, "tripInfo", english, (_name, plan) => {
  const slot = keyOf.get(plan);
  return slot ? tr(locale, slot) : plan;
});

export function closeoutForReader<T extends { questions: { question: string }[] }>(locale: ServerLocale, closeout: T): T {
  if (locale === SOURCE_LOCALE) return closeout;
  return { ...closeout, questions: closeout.questions.map((one) => ({ ...one, question: closeoutQuestion(locale, one.question) })) };
}

/**
 * The note of a plan that was added from one of our suggestions (POST /opportunities/:id/accept in tripProjections.ts) is
 * stored in English with the reasons for it. One that somebody has rewritten stays. The app sends a note back only when
 * the person has changed it.
 */
function suggestionNote(locale: ServerLocale, note: unknown): unknown {
  if (typeof note !== "string") return note;
  return storedText(locale, "tripInfo", note, (name, value) => (name === "why" ? value.split("; ").map((line) => tripNowText(locale, line)).join(semicolon(locale)) : value));
}
