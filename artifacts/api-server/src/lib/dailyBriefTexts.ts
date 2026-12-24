/**
 * The daily brief in the reader's language.
 *
 * One brief per person and day is built and kept, in memory and in daily_briefs, and served for up to a day. It is
 * kept in English, so that somebody who changes the language gets the same brief in the new one. Ideas of our own
 * are found by their id; sentences by their English text (i18n/stored.ts). Names of places and events stay as they are.
 */
import { formatDate, formatList, withUnit } from "../i18n/format.js";
import { SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "../i18n/index.js";
import { storedText } from "../i18n/stored.js";
import { placeWordInside } from "./placeWords.js";
import type { BriefSuggestion, TripDailyBrief } from "./dailyBriefEngine.js";

const weekday = (locale: ServerLocale, isoDay: string): string => formatDate(locale, `${isoDay}T00:00:00Z`, { weekday: "long", timeZone: "UTC" });

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Friday", "2026-03-02" or "Mon, Mar 2 and Tue, Mar 3" (the days of `year`) in the reader's language. */
function daysText(locale: ServerLocale, english: string, year: string): string {
  const day = WEEKDAYS.indexOf(english);
  if (day >= 0) return formatDate(locale, Date.UTC(2026, 1, 1 + day), { weekday: "long", timeZone: "UTC" }); // 1 February 2026 is a Sunday
  if (/^\d{4}-\d{2}-\d{2}$/.test(english)) return formatDate(locale, `${english}T00:00:00Z`, { day: "numeric", month: "long", timeZone: "UTC" });
  return formatList(locale, english.split(" and ").map((part) => {
    const date = new Date(`${part} ${year} UTC`);
    return Number.isNaN(date.getTime()) ? part : formatDate(locale, date, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  }));
}

export function briefForReader<T extends Partial<TripDailyBrief> | null>(locale: ServerLocale, brief: T): T & { weather_text?: string } {
  if (locale === SOURCE_LOCALE || !brief) return brief as T & { weather_text?: string };
  const year = (brief.date ?? "").slice(0, 4);
  const text = (english: string): string => storedText(locale, "brief", english, (name, value) =>
    name === "summary" || name === "plans" || name === "windows" || name === "meal" || name === "weather" ? text(value)
      : name === "city" ? text(value) // "the area" where no city is known
        : name === "day" || name === "days" ? daysText(locale, value, year)
          : name === "sky" ? lowerFirst(locale, storedText(locale, "weather", value))
            : name === "category" ? placeWordInside(locale, value)
              : name === "hours" ? withUnit(locale, value, "hour") : name === "min" ? withUnit(locale, value, "minute")
                : name === "cities" ? formatList(locale, value.split(" or "), " or ", "disjunction") : value);

  const suggestion = (idea: BriefSuggestion): BriefSuggestion => {
    const city = brief.destination ?? null;
    const key = `brief.${idea.id}` as MessageKey;
    const own = tr(locale, key);
    let title = idea.title;
    if (idea.forGapDay) title = tr(locale, city ? "brief.gapDayIn" : "brief.gapDay", { day: weekday(locale, idea.forGapDay), city });
    else if (own !== key) title = city && idea.title.endsWith(` in ${city}`) ? tr(locale, "brief.titleIn", { title: own, city }) : own;
    return { ...idea, title: title === idea.title ? title : upperFirst(locale, title), reason: upperFirst(locale, text(idea.reason)), // an event keeps its own spelling: "iPhone photo walk"
      estimatedTime: text(idea.estimatedTime) };
  };

  return {
    ...brief,
    ...(brief.summaryText ? { summaryText: text(brief.summaryText) } : {}),
    // The app picks the icon by the English words, so they stay beside the text to show.
    ...(brief.weatherSummary ? { weather_text: text(brief.weatherSummary) } : {}),
    ...(brief.openWindows ? { openWindows: brief.openWindows.map((window) => ({ ...window, label: text(window.label) })) } : {}),
    ...(brief.quickActions ? { quickActions: brief.quickActions.map((action) => ({
      ...action, label: text(action.label), ...(action.params?.prompt ? { params: { ...action.params, prompt: text(action.params.prompt) } } : {}),
    })) } : {}),
    ...(brief.suggestions ? { suggestions: brief.suggestions.map(suggestion) } : {}),
  };
}

const lowerFirst = (locale: ServerLocale, text: string): string => text.charAt(0).toLocaleLowerCase(locale) + text.slice(1);
const upperFirst = (locale: ServerLocale, text: string): string => text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
