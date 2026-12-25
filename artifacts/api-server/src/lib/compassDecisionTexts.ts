/**
 * What Compass says about going to a place, in the reader's language.
 *
 * `summariseDecision` (compassDecision.ts) writes the English sentence into the decision, and the assistant's tools
 * read it there. Another reader gets the same messages put together again from the decision itself: which reading, how
 * it came about, how old it is, and every reason that has a sentence. None is left out and none is made milder.
 */
import { sentences, withUnit } from "../i18n/format.js";
import { SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "../i18n/index.js";
import { trName } from "../i18n/names.js";
import type { CompassDecisionResult, DecisionReason } from "./compassDecision.js";

/** The reasons that are said, in the order the English says them. */
const SAID: ReadonlyArray<[DecisionReason, MessageKey]> = [
  ["safety_outranks_opportunity", "placeDecision.safetyFirst"],
  ["switching_cost_not_exceeded", "placeDecision.notWorseHere"],
  ["current_value_unknown", "placeDecision.nothingSaysWorse"],
  ["building_not_yet_live", "placeDecision.buildingNotLive"],
  ["evidence_not_observational", "placeDecision.notObservation"],
];

type Said = Pick<CompassDecisionResult, "decision" | "reasons" | "candidate" | "interception" | "summary">;

/** Also writes the English, so that a test can hold the messages against summariseDecision. */
export function composeDecision(locale: ServerLocale, { decision, reasons, candidate, interception }: Said): string {
  const word = (kind: string, code: string) => trName(locale, "placeDecision", `${kind}_${code}`, tr(SOURCE_LOCALE, `placeDecision.${kind}_${code}` as MessageKey));
  const known = (kind: string, code: string | null) => code !== null && tr(SOURCE_LOCALE, `placeDecision.${kind}_${code}` as MessageKey) !== `placeDecision.${kind}_${code}`;
  const { truthClass, freshness } = candidate.truth;
  const truth = word("truth", truthClass);
  const parts = [tr(locale, `placeDecision.decide_${decision}`)];
  if (candidate.live && known("crowd", candidate.crowdLevel)) {
    parts.push(tr(locale, "placeDecision.crowd", { level: word("crowd", candidate.crowdLevel!), truth, fresh: word("fresh", freshness) }));
  } else parts.push(tr(locale, "placeDecision.noCrowd", { truth }));
  if (candidate.live && known("vibe", candidate.vibe)) parts.push(tr(locale, "placeDecision.vibe", { vibe: word("vibe", candidate.vibe!) }));
  if (reasons.includes("window_may_decay_before_arrival") && interception.marginMinutes !== null) {
    parts.push(tr(locale, "placeDecision.mayHaveChanged", { min: withUnit(locale, Math.abs(interception.marginMinutes), "minute") }));
  }
  for (const [reason, message] of SAID) if (reasons.includes(reason)) parts.push(tr(locale, message));
  return sentences(locale, parts);
}

export const decisionSummary = (locale: ServerLocale, result: Said): string => (locale === SOURCE_LOCALE ? result.summary : composeDecision(locale, result));
