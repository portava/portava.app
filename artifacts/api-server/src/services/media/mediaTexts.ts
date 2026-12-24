/**
 * Our own words in the answers about photos and videos, in the reader's language.
 *
 * The services put their answers together in English, and the app and other services compare the keys, ids and codes
 * in them. So an answer is translated last, as it is sent, into a copy: a label by the key beside it, a sentence by its
 * English text (i18n/stored.ts). Captions, titles and the names of people and places stay as they are.
 *
 * What stands for a missing name ("Nearby", "Stop") cannot be told from a name afterwards. The services that write it
 * are told the language instead.
 */
import { attributionText, claimWords } from "../../lib/claimTexts.js";
import { placeWord } from "../../lib/placeWords.js";
import type { VisualCoverage } from "../../lib/mediaVisualFreshness.js";
import type { TimeBand } from "../../lib/media/mediaTimeBands.js";
import type { DubbingPlaybackOptions } from "../../lib/media/dubbing/options.js";
import { remembered } from "../../compass/readerTexts.js";
import { intlTag } from "../../i18n/format.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js";
import { trName } from "../../i18n/names.js";
import { storedText } from "../../i18n/stored.js";
import type { MediaAction, MediaActionSet } from "./MediaActionResolver.js";
import type { MyWorldProjection, PlaceProjection, TimelineProjection, WorldProjection, WorldZone } from "./MediaProjectionService.js";
import type { MediaSearchResults } from "./MediaSearchService.js";
import type { MyWorldMemoryEntry } from "./MyWorldMemoryService.js";

const sentence = (locale: ServerLocale, english: string): string => storedText(locale, "media", english);

/** A category or a spot at the place. A category without words of its own here has them among the kinds of place. */
function perspectiveText(locale: ServerLocale, key: string, english: string): string {
  const own = trName(locale, "media", `perspective_${key}`, english);
  return own === english ? placeWord(locale, english) : own;
}

// ── The lenses (routes/mediaWorld.ts) ────────────────────────────────────────

/** "• You saved this place", one reason a line. */
const whyText = (locale: ServerLocale, english: string): string => english.split("\n").map((line) => {
  const [, dot = "", reason = ""] = /^(• )?(.*)$/s.exec(line) ?? [];
  return dot + storedText(locale, "media", reason, (name, value) => (name === "category" ? perspectiveText(locale, value.toLowerCase(), value) : value));
}).join("\n");

const disagreement = <T extends { uncertaintyLabel: string | null }>(locale: ServerLocale, consensus: T): T =>
  consensus.uncertaintyLabel ? { ...consensus, uncertaintyLabel: sentence(locale, consensus.uncertaintyLabel) } : consensus;

function world(locale: ServerLocale, answer: WorldProjection): WorldProjection {
  const zone = (one: WorldZone & { whyThis?: string }) => ({
    ...one, consensus: disagreement(locale, one.consensus), ...(one.whyThis ? { whyThis: whyText(locale, one.whyThis) } : {}),
  });
  return {
    ...answer, cityVisualState: answer.cityVisualState.map(zone), changingNow: answer.changingNow.map(zone),
    forYouNow: answer.forYouNow.map((bucket) => ({ ...bucket, label: perspectiveText(locale, bucket.category, bucket.label) })),
  };
}

const place = (locale: ServerLocale, answer: PlaceProjection): PlaceProjection => ({
  ...answer, consensus: disagreement(locale, answer.consensus),
  perspectives: { ...answer.perspectives, groups: answer.perspectives.groups.map((group) => ({ ...group, label: perspectiveText(locale, group.key, group.label) })) },
});

/** The detail is what Portava remembers of a place, the kind of thing that was recommended, or a name. */
function memoryDetail(locale: ServerLocale, { group, detail }: MyWorldMemoryEntry): string | undefined {
  if (!detail) return detail;
  if (group === "returned_to_place" || group === "favorite_atmosphere") return remembered(locale, detail);
  return group === "experience_matched_expectation" ? trName(locale, "media", `item_${detail}`, detail) : detail;
}

const myWorld = (locale: ServerLocale, answer: MyWorldProjection): MyWorldProjection => ({
  ...answer, buckets: answer.buckets.map((bucket) => ({ ...bucket, label: trName(locale, "media", `bucket_${bucket.key}`, bucket.label) })),
  memory: {
    ...answer.memory, notes: answer.memory.notes.map((note) => sentence(locale, note)),
    groups: answer.memory.groups.map((group) => ({
      ...group, label: trName(locale, "media", `memory_${group.group}`, group.label),
      description: trName(locale, "media", `memoryAbout_${group.group}`, group.description),
      entries: group.entries.map((entry) => ({
        ...entry, title: trName(locale, "media", `memory_${entry.group}`, entry.title), ...(entry.detail ? { detail: memoryDetail(locale, entry) } : {}),
      })),
    })),
    hiddenGemMemory: answer.memory.hiddenGemMemory.map((line) => ({ ...line, label: trName(locale, "media", `gemMemory_${line.kind}`, line.label) })),
  },
});

/** An item of a band is a photo with the name of its place, or a reading: the code of a claim, alone or behind its source. */
const band = (locale: ServerLocale, one: TimeBand): TimeBand => ({
  ...one, label: trName(locale, "media", `band_${one.key}`, one.label),
  items: one.items.map((item) => (item.itemKind === "media" || item.label === null ? item
    : { ...item, label: item.itemKind === "liveClaim" ? claimWords(locale, item.label) : attributionText(locale, item.label) })),
});

function timeline(locale: ServerLocale, answer: TimelineProjection): TimelineProjection {
  const { earlier, now, typical, likelyNext } = answer.bands;
  return {
    ...answer, rails: answer.rails.map((rail) => ({ ...rail, label: trName(locale, "media", `rail_${rail.key}`, rail.label) })),
    bands: { earlier: band(locale, earlier), now: band(locale, now), typical: band(locale, typical), likelyNext: band(locale, likelyNext) },
  };
}

const search = (locale: ServerLocale, answer: MediaSearchResults): MediaSearchResults =>
  ({ ...answer, unsupported: answer.unsupported.map((limit) => sentence(locale, limit)) });

/** One answer of routes/mediaWorld.ts, by the name of its lens. The other lenses have no words of ours in them. */
export function lensForReader(locale: ServerLocale, lens: string, answer: unknown): unknown {
  if (locale === SOURCE_LOCALE) return answer;
  switch (lens) {
    case "world": return world(locale, answer as WorldProjection);
    case "place": return place(locale, answer as PlaceProjection);
    case "me": return myWorld(locale, answer as MyWorldProjection);
    case "timeline": return timeline(locale, answer as TimelineProjection);
    case "search": return search(locale, answer as MediaSearchResults);
    default: return answer;
  }
}

// ── What can be done with a perspective (routes/mediaActions.ts) ─────────────

function actionForReader(locale: ServerLocale, action: MediaAction): MediaAction {
  const { params } = action.target;
  const isTrail = action.id === "do_this_experience" && params?.source === "trail";
  return {
    ...action, label: isTrail ? tr(locale, "media.doThisTrail") : trName(locale, "media", `action_${action.id}`, action.label),
    // What Compass is asked is sent as the person's own words, so that they read it and get an answer in their language.
    ...(typeof params?.prompt === "string" ? { target: { ...action.target, params: { ...params, prompt: sentence(locale, params.prompt) } } } : {}),
  };
}

export const mediaActionsForReader = (locale: ServerLocale, answer: MediaActionSet): MediaActionSet =>
  (locale === SOURCE_LOCALE ? answer : { ...answer, actions: answer.actions.map((action) => actionForReader(locale, action)) });

// ── Smaller answers ──────────────────────────────────────────────────────────

/** How long ago the last photo or video of a place was taken: "28m ago" (lib/mediaVisualFreshness.ts). */
export function coverageForReader(locale: ServerLocale, coverage: VisualCoverage): VisualCoverage {
  const { ageMinutes } = coverage;
  if (locale === SOURCE_LOCALE || ageMinutes === null || coverage.lastUpdateLabel === null) return coverage;
  const ago = (amount: number, unit: "minute" | "hour" | "day") => new Intl.RelativeTimeFormat(intlTag(locale)).format(-Math.floor(amount), unit);
  return {
    ...coverage, lastUpdateLabel: ageMinutes < 1 ? tr(locale, "media.justNow") : ageMinutes < 60 ? ago(ageMinutes, "minute")
      : ageMinutes < 24 * 60 ? ago(ageMinutes / 60, "hour") : ago(ageMinutes / (24 * 60), "day"),
  };
}

/** What a person agrees to before an image or a text is processed. */
export const disclosureForReader = <T extends { disclosure: string }>(locale: ServerLocale, answer: T): T =>
  (locale === SOURCE_LOCALE ? answer : { ...answer, disclosure: sentence(locale, answer.disclosure) });

interface Generation { disclosure: string; models: Record<"image" | "video", { label: string }> }

export function generationForReader<T extends Generation>(locale: ServerLocale, answer: T): T {
  if (locale === SOURCE_LOCALE) return answer;
  const { image, video } = answer.models;
  return {
    ...disclosureForReader(locale, answer),
    models: { ...answer.models, image: { ...image, label: tr(locale, "media.imageModel") }, video: { ...video, label: tr(locale, "media.videoModel") } },
  };
}

/** English readers have always been shown the code of a language; the others get its name. */
export function dubbingOptionsForReader(locale: ServerLocale, options: DubbingPlaybackOptions): DubbingPlaybackOptions {
  if (locale === SOURCE_LOCALE) return options;
  const names = new Intl.DisplayNames([intlTag(locale)], { type: "language" });
  return {
    ...options, languages: options.languages.map((language) => ({ ...language, label: names.of(language.code) ?? language.label })),
    ...(options.disclosure ? { disclosure: { ...options.disclosure, text: sentence(locale, options.disclosure.text) } } : {}),
  };
}
