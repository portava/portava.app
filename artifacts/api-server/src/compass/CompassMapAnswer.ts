/**
 * The answer to a question that was asked on the map: what was found for it goes through the same checks and the same
 * ranking as every Compass list, then the clearest matches come first and what has no place on a map is counted, not shown.
 *
 * Not through a section of the feed: a section holds at most a quarter of nightlife, and "bars" asks for nothing else.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { CLOSED_CHOICES } from "../lib/compassChoices.js";
import { choicesForRecommendations, choicesWhenNamed, keepRecommendations } from "../lib/recommendationChoices.js";
import { recommendedItem, type PipelineResult } from "./CompassPipeline.js";
import type { CompassContext, CompassItem, CompassProfile } from "./types.js";
import { rankItemsForDiscovery } from "./CompassFeedBuilder.js";
import { asksFor, type CompassQuestion, type MapKind, type NeverOnMap } from "./CompassQuestion.js";
import { hasPlace, pickAnswers } from "./CompassQuestionMatch.js";

/** What the app needs to say what the answer is, above all when it is empty. */
export interface AnsweredQuestion {
  /** The kinds that were asked for. Empty: any. */
  kinds: MapKind[];
  neverOnMap: NeverOnMap[];
  city: string | null;
  cityNamed: boolean;
  /** A place that the question names and that Compass does not know: "Porto", while it has looked in the city of the map. */
  unknownPlace: string | null;
  /** No word of the question says anything to Compass, so it can be the name of a place. */
  onlyUnknownWords: boolean;
  /** False: the traveler lets Compass look only in the city they are in. */
  mayChooseCity: boolean;
  /** False: these are the closest, and not everything that was asked for holds for all of them. */
  everyWord: boolean;
  /** Found, but without a place that may be shown. */
  withoutPlace: number;
  /** There is something, and the traveler's own Compass settings or a Safe Return that is on keep all of it back. */
  heldBack: "choices" | "safe_return" | null;
}

export async function answerOnMap(
  db: SupabaseClient, question: CompassQuestion, found: CompassItem[], profile: CompassProfile, context: CompassContext, unread: Set<string>, mayChooseCity: boolean,
): Promise<{ items: PipelineResult[]; question: AnsweredQuestion }> {
  const dismissed = new Set(profile.ignoredItemIds), offered = found.filter((item) => !dismissed.has(item.id));
  // What somebody hid from suggestions still comes when they ask for it by its name, as in the chat of Compass.
  const own = await choicesForRecommendations(db, profile.userId), choices = own === CLOSED_CHOICES ? own : choicesWhenNamed(own, [...question.named]);
  // How active an owner is would only order what is equally clear, at six reads and writes for each of up to 360 owners.
  const ranked = offered.length > 0 ? await rankItemsForDiscovery(offered, profile, context, db, { skipActiveRewards: true }, unread, choices) : [];
  const { rows, everyWord } = pickAnswers(question, ranked, (row) => row.item);
  const items = rows.filter((row) => hasPlace(row.item));
  let heldBack: AnsweredQuestion["heldBack"] = null;
  if (ranked.length === 0 && offered.length > 0 && own !== CLOSED_CHOICES) {
    const kept = await keepRecommendations(db, profile.userId, offered, recommendedItem, { choices });
    heldBack = kept.length === 0 ? "choices" : profile.safeReturnActive ? "safe_return" : null;
  }
  const asked = (["place", "event", "hidden_gem"] as const).filter((kind) => asksFor(question, kind)), kinds = asked.length === 3 ? [] : asked;
  return {
    items,
    question: {
      kinds, neverOnMap: [...question.neverOnMap], city: question.city, cityNamed: question.cityNamed, unknownPlace: question.unknownPlace,
      onlyUnknownWords: question.onlyUnknownWords, mayChooseCity, everyWord, withoutPlace: rows.length - items.length, heldBack,
    },
  };
}
