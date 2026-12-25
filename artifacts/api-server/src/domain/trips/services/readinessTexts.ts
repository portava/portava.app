/**
 * Trip readiness in the reader's language.
 *
 * The items are rows of trip_readiness_items, written once in English for a crew whose members read different
 * languages, so each is translated when it is read. The headline is not stored: it is said again from the same
 * categories and items (explainReadiness in tripReadiness.ts says it in English).
 */
import { formatDate, formatList, formatNumber, semicolon } from "../../../i18n/format.js";
import { SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "../../../i18n/index.js";
import { storedText } from "../../../i18n/stored.js"; import { usualCountryName } from "../../../i18n/countries.js";
import { READINESS_CATEGORIES, type ReadinessCategory, type ReadinessItem, type ReadinessSummary } from "./tripReadiness.js";

/** "VN" → "Việt Nam". */
export function countryName(locale: ServerLocale, code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return code;
  return usualCountryName(locale, code) ?? new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
}

const text = (locale: ServerLocale, english: string): string => storedText(locale, "readiness", english, (name, value) =>
  name === "question" || name === "requirement" ? text(locale, value)
    : name === "from" || name === "to" ? countryName(locale, value)
      : (name === "spent" || name === "total") && Number.isFinite(Number(value)) ? formatNumber(locale, Number(value)) : value);

type Shown = Pick<ReadinessItem, "title" | "detail" | "actionRef">;

function itemForReader<T extends Shown>(locale: ServerLocale, item: T): T {
  const days = (item.actionRef as { dates?: unknown } | null)?.dates;
  const openDays = /^(\d+) open days?: .*?(…?)$/.exec(item.title);
  const title = openDays && Array.isArray(days)
    ? tr(locale, "readiness.openDays", {
      count: Number(openDays[1]),
      days: formatList(locale, days.slice(0, 5).map((day) => formatDate(locale, `${day}T00:00:00Z`, { month: "short", day: "numeric", timeZone: "UTC" }))) + openDays[2],
    }) : text(locale, item.title);
  return { ...item, title, detail: item.detail && text(locale, item.detail) };
}

function headline(locale: ServerLocale, items: ReadinessItem[], summary: ReadinessSummary): string {
  const { categories, unmeasuredCategories, explanation: { measured } } = summary;
  const checks = (list: ReadinessCategory[]) => formatList(locale, list.map((category) => tr(locale, `readiness.${category}` as MessageKey)));
  const inState = (state: string) => READINESS_CATEGORIES.filter((category) => categories[category] === state);
  const critical = items.filter((item) => item.severity === "critical" && item.status !== "ready");
  const parts: string[] = [];
  if (critical.length > 0) {
    const named = critical.slice(0, 3).map((item) => item.title).join(semicolon(locale));
    const titles = critical.length > 3 ? tr(locale, "readiness.andMore", { titles: named, count: critical.length - 3 }) : named;
    parts.push(tr(locale, "readiness.criticalItems", { count: critical.length, titles }));
  } else {
    const [needsAction, incomplete] = [inState("action_needed"), inState("incomplete")];
    if (needsAction.length > 0) parts.push(tr(locale, "readiness.needAction", { count: needsAction.length, checks: checks(needsAction) }));
    if (incomplete.length > 0) parts.push(tr(locale, "readiness.areIncomplete", { count: incomplete.length, checks: checks(incomplete) }));
    if (parts.length === 0) parts.push(tr(locale, measured === 0 ? "readiness.nothingChecked" : unmeasuredCategories.length > 0 ? "readiness.allMeasuredReady" : "readiness.allReady"));
  }
  if (unmeasuredCategories.length > 0 && measured > 0) parts.push(tr(locale, "readiness.couldNotCheck", { checks: checks(unmeasuredCategories) }));
  const sentence = parts.join(semicolon(locale));
  return sentence.charAt(0).toLocaleUpperCase(locale) + sentence.slice(1);
}

export function readinessForReader(locale: ServerLocale, summary: ReadinessSummary): ReadinessSummary {
  if (locale === SOURCE_LOCALE) return summary;
  const items = summary.items.map((item) => itemForReader(locale, item));
  return {
    ...summary, items, criticalItems: summary.criticalItems.map((item) => itemForReader(locale, item)),
    explanation: {
      ...summary.explanation, headline: headline(locale, items, summary),
      byCategory: summary.explanation.byCategory.map((entry) => {
        const next = entry.nextAction && itemForReader(locale, entry.nextAction);
        return { ...entry, nextAction: next, because: next ? (next.detail ? `${next.title} — ${next.detail}` : next.title) : text(locale, entry.because) };
      }),
    },
  };
}

/** One suggestion of what to do next: a readiness item, or a fix the trip's Autopilot proposes. */
export function nextActionForReader<T extends Shown>(locale: ServerLocale, action: T, fixText: (locale: ServerLocale, english: string) => string): T {
  if (locale === SOURCE_LOCALE) return action;
  if ((action.actionRef as { kind?: string } | null)?.kind !== "autopilot_proposal") return itemForReader(locale, action);
  const fix = fixText(locale, action.detail ?? "");
  return { ...action, title: tr(locale, "readiness.reviewFix", { fix: fix.length > 140 ? `${fix.slice(0, 137)}…` : fix }), detail: fix };
}
