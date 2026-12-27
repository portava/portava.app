/**
 * Which of the Compass cards a phone shows right now may still be shown.
 *
 * A card can be withdrawn while somebody looks at it, and then it has to go
 * within five seconds. The phone therefore asks every few seconds, for the few
 * cards on its screen only. This answers that question and nothing else: it
 * ranks nothing, stores nothing and gives out no receipt, so asking again does
 * not count as showing the card again.
 *
 * The rules are those that let the card into the feed: what is offered at all
 * (CompassItemHydrator), the choices on the viewer's Compass Preferences page
 * and the kinds an operator stopped (CompassPipeline). What only moves a card,
 * such as its score, an event that filled up or a live queue, takes none away
 * here. Content that was edited but not withdrawn keeps its card.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { eventsStillOpenTo } from "./CompassEventAccess.js";
import { isLiveOffer, OFFER_STATE_COLUMNS } from "../lib/buddyOfferAudience.js";
import { maySuggest } from "../lib/chosenVisibility.js";
import { readManyCompassChoices, type CompassChoices } from "../lib/compassChoices.js";
import { filterCurrentPostAuthors } from "../lib/postAuthorAudience.js";
import { isPostPublished } from "../lib/postVisibility.js";
import { keepRecommendations, recommendedBuddy, recommendedEvent, recommendedGem, recommendedPost, type Recommended } from "../lib/recommendationChoices.js";
import { mayDiscloseGemIdentity } from "../services/hiddenGems/HiddenGemPrivacyGuard.js";

/** More than a phone shows at a time (useCardRecheck.ts sends no more). */
export const MAX_ASKED_CARDS = 40;

const KINDS = ["post", "event", "buddy", "place", "hidden_gem"] as const;
type Kind = typeof KINDS[number];
interface AskedCard { key: string; kind: Kind; itemId: string; rowId: string }
type Row = Record<string, any>;

const CARD = /^(?:(post|event|buddy)\/|(place)\/place:|(hidden_gem)\/gem:)([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/;

/** `type/id` of each card, as the feed served them. Null: not such a list. */
export function askedCards(value: unknown): AskedCard[] | null {
  if (typeof value !== "string") return null;
  const keys = [...new Set(value.split(","))];
  if (keys.length > MAX_ASKED_CARDS) return null;
  const cards: AskedCard[] = [];
  for (const key of keys) {
    const match = CARD.exec(key);
    if (!match) return null;
    cards.push({ key, kind: (match[1] ?? match[2] ?? match[3]) as Kind, itemId: key.slice(key.indexOf("/") + 1), rowId: match[4]! });
  }
  return cards;
}

export interface CardViewer {
  id: string;
  /** Blocks in both directions, and mutes. */
  excluded: ReadonlySet<string>;
  /** Items the viewer hid or dismissed. */
  hidden: ReadonlySet<string>;
  /** Kinds the viewer switched off or an operator stopped. */
  off: ReadonlySet<string>;
  /** What the viewer chose on the Compass Preferences page. */
  choices: CompassChoices;
}

/** The kinds that these switches keep out of the feed (rule 15 of CompassSafetyFilter, rule 1 of CompassEligibilityEngine). */
export function kindsStoppedBy(flags: Readonly<Record<string, boolean>>): string[] {
  return KINDS.filter((kind) => flags[`COMPASS_${kind.toUpperCase()}_SAFETY_BLOCK`] || flags[`COMPASS_${kind.toUpperCase()}_ENABLED`] === false);
}

interface CurrentRow { id: string; author: string | null; item: Recommended }

/** The rows of one kind that may still be shown. Throws when that could not be read. */
async function currentRows(db: SupabaseClient, viewer: string, kind: Kind, ids: string[]): Promise<CurrentRow[]> {
  const rowsOf = async (read: PromiseLike<{ data: unknown; error: unknown }>): Promise<Row[]> => {
    const { data, error } = await read;
    if (error || !Array.isArray(data)) throw new Error(`the ${kind} cards could not be read`);
    return data as Row[];
  };
  switch (kind) {
    case "post": {
      const rows = (await rowsOf(db.from("posts").select("id, author_id, status, visibility, post_status, category, content").in("id", ids)))
        .filter((r) => r.visibility === "public" && r.status === "active" && isPostPublished(r));
      const kept = await filterCurrentPostAuthors(db, viewer, rows as (Row & { author_id?: string })[], { throwOnUnavailable: true });
      return kept.map((r) => ({ id: r.id, author: r.author_id ?? null, item: recommendedPost(r) }));
    }
    case "event": {
      const rows = (await rowsOf(db.from("events").select("id, host_id, state, visibility, starts_at, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max, title, category, tags").in("id", ids)))
        .filter((r) => r.host_id && r.visibility === "public" && ["open", "full", "waitlist"].includes(r.state) && Date.parse(r.starts_at) > Date.now());
      const open = await eventsStillOpenTo(db, rows as (Row & { id: string; host_id: string })[], viewer);
      if (!open) throw new Error("who may open the events could not be read");
      return open.map((r) => ({ id: r.id, author: r.host_id, item: recommendedEvent(r) }));
    }
    case "buddy":
      return (await rowsOf(db.from("rent_buddy_profiles").select(`user_id, categories, ${OFFER_STATE_COLUMNS}`).in("user_id", ids)))
        .filter(isLiveOffer).map((r) => ({ id: r.user_id, author: r.user_id, item: recommendedBuddy(r) }));
    case "place":
      return (await rowsOf(db.from("discovery_places").select("id, submitted_by, status, name, category, place_type").in("id", ids)))
        .filter((r) => r.status === "active")
        .map((r) => ({ id: r.id, author: r.submitted_by ?? null, item: { kind: "place", authorId: r.submitted_by, title: r.name, labels: [r.category, r.place_type] } }));
    case "hidden_gem":
      return (await rowsOf(db.from("hidden_gems").select("id, submitted_by, status, sensitivity_level, visibility, moderation_status, name, category, vibe_tags, price_range").in("id", ids)))
        .filter((r) => r.status === "active" && r.sensitivity_level === "public" && mayDiscloseGemIdentity(r as any, viewer))
        .map((r) => ({ id: r.id, author: r.submitted_by ?? null, item: recommendedGem(r) }));
  }
}

/**
 * The keys of the cards that may stay, in the order they were asked for. Null
 * when a source could not be read: that is not a withdrawal, and the phone
 * keeps what it shows.
 */
export async function cardsStillShown(db: SupabaseClient, viewer: CardViewer, cards: readonly AskedCard[]): Promise<string[] | null> {
  try {
    const kinds = [...new Set(cards.map((card) => card.kind))].filter((kind) => !viewer.off.has(kind));
    const current = new Map(await Promise.all(kinds.map(async (kind) => {
      const rows = await currentRows(db, viewer.id, kind, cards.filter((card) => card.kind === kind).map((card) => card.rowId));
      return [kind, new Map(rows.map((row) => [row.id, row]))] as const;
    })));
    const offered = cards.flatMap((card) => {
      const row = current.get(card.kind)?.get(card.rowId);
      if (!row || viewer.hidden.has(card.itemId) || (row.author && viewer.excluded.has(row.author))) return [];
      return [{ key: card.key, type: card.kind, personId: row.author, item: row.item }];
    });
    const here = await keepRecommendations(db, viewer.id, offered, (card) => card.item, { choices: viewer.choices, mustRead: true });
    // Elsewhere choices that cannot be read suggest nobody. For a card in view that is "cannot tell".
    const choices = await readManyCompassChoices(db, here.flatMap((card) => card.personId && card.personId !== viewer.id ? [card.personId] : []));
    return choices && here.filter((card) => {
      const theirs = card.personId ? choices.get(card.personId) : undefined;
      return !theirs || maySuggest(card.type, theirs);
    }).map((card) => card.key);
  } catch {
    return null;
  }
}
