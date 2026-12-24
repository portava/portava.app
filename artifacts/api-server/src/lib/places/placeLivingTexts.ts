/**
 * The page of a place in the reader's language.
 *
 * It is built once per place and kept for everybody (place_living_cache), in English: our own sentences on it are the
 * weather and the note under the summary, and the summary itself is written by a language model. All of them are put into
 * the reader's language on the way out, behind the cache. What travelers wrote stays as it is.
 */
import { SOURCE_LOCALE, type ServerLocale } from "../../i18n/index.js";
import { storedText } from "../../i18n/stored.js";
import { summaryInLanguage } from "./placeAiSummary.js";

/** The weather of the day in one sentence, as lib/weatherCache.ts keeps it. */
export const placeWeatherText = <T extends string | null>(locale: ServerLocale, english: T): T =>
  (english === null ? english : storedText(locale, "area", english, (name, value) => {
    if (name !== "sky") return value;
    const sky = storedText(locale, "weather", value);
    return sky.charAt(0).toLocaleLowerCase(locale) + sky.slice(1);
  })) as T;

export async function livingForReader(locale: ServerLocale, sc: any, payload: any): Promise<any> {
  if (locale === SOURCE_LOCALE) return payload;
  const { aiSummary, weather, timeline } = payload;
  return {
    ...payload,
    ...(aiSummary ? { aiSummary: await summaryInLanguage(locale, payload.placeId, aiSummary, sc) } : {}),
    ...(weather ? { weather: {
      ...weather, briefSummary: placeWeatherText(locale, weather.briefSummary ?? null),
      forecasts: weather.forecasts?.map((day: any) => ({ ...day, summary: storedText(locale, "weather", day.summary) })),
    } } : {}),
    ...(timeline ? { timeline: { ...timeline, weatherBrief: placeWeatherText(locale, timeline.weatherBrief ?? null) } } : {}),
  };
}
