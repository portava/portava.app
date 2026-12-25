/**
 * The map in the reader's language: its objects, its search results and what a wish did to it.
 *
 * Everything is built in English, and ranked, coarsened, aggregated and compared that way. It is translated last, as it
 * is sent, into copies. A title is only translated when the object says itself that nobody gave it one: a person, a
 * place, an event or a trip may be called anything, also "Traveler". Where an object does not carry that, its producer
 * is told the language (a meeting point, a memory, a saved place, a safety notice or a nearby event without a name).
 */
import { formatDate, formatDecimal } from "../i18n/format.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../i18n/index.js";
import { trName } from "../i18n/names.js";
import { storedText } from "../i18n/stored.js";
import { remembered } from "../compass/readerTexts.js";
import { attributionText } from "./claimTexts.js";
import type { MapObject } from "./mapObjects.js";
import type { MapSearchResult } from "./mapSearch.js";
import { placeWord } from "./placeWords.js";

const SEPARATOR = " · ";

/** Our words at the start or the end of "food · Hanoi". The rest is a name and stays. */
const swapStart = (text: string, english: string, own: string): string =>
  text === english ? own : text.startsWith(english + SEPARATOR) ? own + text.slice(english.length) : text;
const swapEnd = (text: string, english: string, own: string): string =>
  text === english ? own : text.endsWith(SEPARATOR + english) ? text.slice(0, -english.length) + own : text;

const DAY: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" };

/** "2026-09-04", or "2026-09-04 18:00" on the clock of the place, as the reader writes it. */
function dayText(locale: ServerLocale, written: string): string {
  const [, day, time] = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?$/.exec(written) ?? [];
  const at = Date.parse(`${day}T${time ?? "00:00"}:00Z`);
  if (Number.isNaN(at)) return written;
  return formatDate(locale, at, time ? { ...DAY, hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : DAY);
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** What stands under the name of an object. `p` is the payload its producer filled. */
function subtitleText(locale: ServerLocale, obj: MapObject, english: string, p: Record<string, any>): string {
  switch (obj.kind) {
    case "hidden_gem":
      return isText(p.category) ? swapStart(english, p.category, trName(locale, "gemCategory", p.category, p.category)) : english;
    case "place":
    case "saved_place": {
      if (!isText(p.category)) return english;
      const shown = obj.kind === "place" ? p.category.replace(/_/g, " ") : p.category;
      return swapStart(english, shown, placeWord(locale, p.category));
    }
    case "event": {
      const day = p.startsAt ? /\d{4}-\d{2}-\d{2}$/.exec(english)?.[0] : undefined; // on the clock of its place, so not always the day of `startsAt`
      return day ? swapEnd(english, day, dayText(locale, day)) : english;
    }
    case "meeting_point": {
      const at = String(p.startsAt ?? "").slice(0, 16).replace("T", " ");
      return at ? swapEnd(english, at, dayText(locale, at)) : english;
    }
    case "trip_stop": {
      const [from, to] = [p.startDate, p.endDate].map((day) => (day ? String(day).slice(0, 10) : "?"));
      return swapEnd(english, `${from} → ${to}`, tr(locale, "map.fromTo", { from: dayText(locale, from!), to: dayText(locale, to!) }));
    }
    case "memory":
      return remembered(locale, english);
    case "traveler_flow":
      return tr(locale, "map.movement", { count: Number(p.windowDays), level: trName(locale, "map", `movement_${p.cohortBucket}`, "") });
    case "city_model": {
      const parts = [
        p.rhythm?.length > 0 ? tr(locale, "map.activeBands", { count: p.rhythm.length }) : "",
        p.topZones?.length > 0 ? tr(locale, "map.busyAreas", { count: p.topZones.length }) : "",
      ].filter(Boolean);
      return parts.join(SEPARATOR) || tr(locale, "map.cityProfile");
    }
    case "activity_zone":
    case "crowd_flow":
    case "world_pulse":
    case "personal_city":
      return storedText(locale, "map", english);
    case "prediction":
      return p.source === "accepted_plan" ? storedText(locale, "map", english) : english;
    default:
      return english;
  }
}

function titleText(locale: ServerLocale, obj: MapObject, p: Record<string, any>): string {
  switch (obj.kind) {
    case "social_zone":
    case "buddy_zone":
      return p.displayName == null ? storedText(locale, "map", obj.title) : obj.title;
    case "crew_member":
      return p.name == null ? storedText(locale, "map", obj.title) : obj.title;
    case "traveler_flow":
      return p.fromCityLabel && p.toCityLabel
        ? tr(locale, "map.fromTo", { from: p.fromCityLabel, to: p.toCityLabel }) : storedText(locale, "map", obj.title);
    case "activity_zone":
    case "crowd_flow":
    case "world_pulse":
    case "safety_notice":
      return storedText(locale, "map", obj.title);
    case "prediction":
      return p.source === "accepted_plan" ? storedText(locale, "map", obj.title) : obj.title;
    default:
      return obj.title;
  }
}

/** The sentences inside a payload: a possible cause, the areas of a city, what is remembered of a place. */
function payloadTexts(locale: ServerLocale, kind: MapObject["kind"], p: Record<string, any>): Record<string, unknown> {
  if (kind === "crowd_flow" && p.inferred) {
    return { inferred: { ...p.inferred, label: storedText(locale, "map", p.inferred.label), cause: storedText(locale, "map", p.inferred.cause) } };
  }
  if (kind === "city_model" && Array.isArray(p.topZones)) {
    return { topZones: p.topZones.map((zone: { title: string }) => ({ ...zone, title: storedText(locale, "map", zone.title) })) };
  }
  return kind === "memory" && isText(p.content) ? { content: remembered(locale, p.content) } : {};
}

function objectForReader(locale: ServerLocale, obj: MapObject): MapObject {
  const payload = (obj.payload ?? {}) as Record<string, any>;
  const inPayload = payloadTexts(locale, obj.kind, payload);
  return {
    ...obj, title: titleText(locale, obj, payload),
    ...(isText(obj.subtitle) ? { subtitle: subtitleText(locale, obj, obj.subtitle, payload) } : {}),
    ...(obj.provenance ? {
      provenance: { ...obj.provenance, lines: obj.provenance.lines.map((line) => ({ ...line, text: attributionText(locale, line.text) })) },
    } : {}),
    ...(Object.keys(inPayload).length > 0 ? { payload: { ...payload, ...inPayload } } : {}),
  };
}

export const mapObjectsForReader = (locale: ServerLocale, objects: MapObject[]): MapObject[] =>
  locale === SOURCE_LOCALE ? objects : objects.map((obj) => objectForReader(locale, obj));

// ── Search (GET /map/search) ─────────────────────────────────────────────────

/** Why a result stands where it does: "1.2 km away", "starts 2026-09-04", "area precision · live". */
function rankingText(locale: ServerLocale, english: string): string {
  const [first = "", freshness] = english.split(SEPARATOR);
  const precision = /^(\w+) precision$/.exec(first)?.[1];
  if (precision) {
    const own = trName(locale, "map", `precision_${precision}`, first);
    return freshness ? own + SEPARATOR + trName(locale, "map", `freshness_${freshness}`, freshness) : own;
  }
  return storedText(locale, "map", english, (name, value) => (name === "km" ? formatDecimal(locale, Number(value), 1) : dayText(locale, value)));
}

function resultForReader(locale: ServerLocale, result: MapSearchResult): MapSearchResult {
  const { badges, subtitle } = result.preview;
  const category = result.resultType === "gem" ? subtitle?.split(SEPARATOR)[0] : undefined;
  const day = result.resultType === "event" ? /\d{4}-\d{2}-\d{2}$/.exec(result.rankingReason ?? "")?.[0] : undefined;
  const own = !subtitle ? subtitle
    : category ? swapStart(subtitle, category, trName(locale, "gemCategory", category, category))
      : day ? swapEnd(subtitle, day, dayText(locale, day)) : subtitle;
  return {
    ...result, preview: { ...result.preview, subtitle: own, badges: badges.map((badge) => trName(locale, "map", `badge_${badge.replace(/\W+/g, "_")}`, badge)) },
    rankingReason: result.rankingReason && rankingText(locale, result.rankingReason),
  };
}

export const mapSearchResultsForReader = (locale: ServerLocale, results: MapSearchResult[]): MapSearchResult[] =>
  locale === SOURCE_LOCALE ? results : results.map((result) => resultForReader(locale, result));

/** What a wish did to the map (lib/mapCommands.ts): "Centred the map on Hanoi." */
export const mapCommandText = (locale: ServerLocale, english: string): string => storedText(locale, "map", english);
