/**
 * The areas of a city in the reader's language.
 *
 * Areas are computed once per city, stored with their scores and read by everybody, in English. An area that
 * OpenStreetMap has no name for is called by us ("Southwest area"). That name is the key of its row, and the app sends it
 * back as the place somebody is heading to. So `name` never changes, and `nameText` beside it is what to show.
 */
import { formatList, withUnit } from "../i18n/format.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../i18n/index.js";
import { trName } from "../i18n/names.js";
import { storedText } from "../i18n/stored.js";
import type { CenterOfGravity, ComputedArea, RankFactor, RankedArea } from "./neighborhoodMatch.js";

type Named = Pick<ComputedArea, "name" | "source">;

/** What the reader sees as the name of an area: the name on the map, or ours in their language. */
export const areaName = (locale: ServerLocale, area: Named): string => (area.source === "grid" ? storedText(locale, "area", area.name) : area.name);

/** `{ nameText }` where the reader sees another name than the stored one. */
export function areaNameText(locale: ServerLocale, area: Named): { nameText?: string } {
  const nameText = areaName(locale, area);
  return nameText === area.name ? {} : { nameText };
}

/** Where the places of a trip lie: `areas` are the stored ones, whose names the shares carry. */
export function centerForReader(locale: ServerLocale, center: CenterOfGravity | null, areas: readonly Named[]): CenterOfGravity | null {
  if (locale === SOURCE_LOCALE || !center) return center;
  const byName = new Map(areas.map((area) => [area.name, area]));
  return { ...center, shares: center.shares.map((share) => ({ ...share, areaName: areaName(locale, byName.get(share.areaName) ?? { name: share.areaName, source: "osm" }) })) };
}

/** "lively", "moderate" or "quieter", by day and by night. */
export const dayNightForReader = <T extends Record<string, string>>(locale: ServerLocale, dayNight: T): T =>
  Object.fromEntries(Object.entries(dayNight).map(([part, life]) => [part, trName(locale, "area", `life_${life}`, life)])) as T;

/** "strong nightlife (92/100)", as part of a sentence. The words are found again in the English label. */
const factorText = (locale: ServerLocale, factor: RankFactor): string => storedText(locale, "area", factor.label, (name, value) =>
  name === "score" ? value : storedText(locale, "area", value));

export function rankedAreaForReader(locale: ServerLocale, area: RankedArea): RankedArea {
  if (locale === SOURCE_LOCALE) return area;
  return {
    ...area,
    factors: area.factors.map((factor) => {
      const label = factorText(locale, factor);
      return { ...factor, label: label.charAt(0).toLocaleUpperCase(locale) + label.slice(1) };
    }),
    dayNight: dayNightForReader(locale, area.dayNight),
    ...(area.caveat ? { caveat: tr(locale, "area.limitedData") } : {}),
  };
}

/** Why Compass picks the area at the top, from its strongest factors and nothing else. */
export function whyThisArea(locale: ServerLocale, top: RankedArea): string {
  const score = top.matchScore;
  const factors = formatList(locale, top.factors.map((factor) => (locale === SOURCE_LOCALE ? factor.label.toLowerCase() : factorText(locale, factor))));
  return tr(locale, factors ? "area.highest" : "area.highestWeak", { name: areaName(locale, top), score, factors });
}

/** How the verdict about a place to stay was reached. English names the codes of the verdicts, as it always has. */
export const thresholdText = (locale: ServerLocale, limits: { nearKm: number; farKm: number; leastPoints: number }, points: number): string =>
  tr(locale, "area.thresholds", { near: withUnit(locale, limits.nearKm, "kilometer"), far: withUnit(locale, limits.farKm, "kilometer"), least: limits.leastPoints, count: points });
