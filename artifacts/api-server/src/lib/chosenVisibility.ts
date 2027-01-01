/**
 * What the Compass choices of the person it is ABOUT allow, when somebody else
 * is served: whom Compass may suggest, and whose items may be lifted.
 *
 * Asked for a whole list at once and on every serve, so switching off counts
 * for everybody at once. Choices that cannot be read suggest and lift nobody
 * (whoAllows). The main switch "Boost my visibility" changes nothing here: a
 * switch that was saved off stays off while the main one hides it.
 *
 * Not asked by what somebody opens or looks up themselves: a link, a search,
 * the Buddy marketplace, the list of events, their bookings, plans and invitations.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { whoAllows, type CompassChoices } from "./compassChoices.js"; import { askOwners } from "./contentOwnerAccounts.js"; import { withoutLimited } from "./buddyOfferAudience.js"; import { readFlagState } from "./featureFlags.js";

type Rule = (choices: CompassChoices) => boolean;
export interface About { id?: unknown; type: string; personId: string | null | undefined }

const crew: Rule = (c) => c.visibility.recommend_crew;
const SUGGESTED = new Map<string, Rule>([
  ["buddy", (c) => c.buddyDiscoverable], ["event", (c) => c.visibility.recommend_events], ["user", crew], ["traveler", crew],
]);

const posts: Rule = (c) => c.visibility.wider_post_reach;
const buddies: Rule = (c) => c.visibility.boost_buddy_profile;
/** The kinds the feed, Pulse and the Wall rank. A place or a trip has no switch of its own. */
const LIFTED = new Map<string, Rule>([
  ...["buddy", "contextual_opportunity"].map((kind): [string, Rule] => [kind, buddies]),
  ...["post", "social_post", "video", "postcard", "shared_moment", "social_update"].map((kind): [string, Rule] => [kind, posts]),
]);

/** The items that the person they are about switched off, by one read per rule. */
async function switchedOff<T>(db: SupabaseClient, items: readonly T[], about: (item: T) => About, rules: Map<string, Rule>, viewerId?: string, notRead?: () => void): Promise<Set<T>> {
  const asked = new Map<Rule, T[]>();
  for (const item of items) {
    const { type, personId } = about(item), rule = rules.get(type);
    if (!rule || !personId || personId === viewerId) continue;
    asked.set(rule, [...(asked.get(rule) ?? []), item]);
  }
  const off = new Set<T>();
  await Promise.all([...asked].map(async ([rule, held]) => {
    const allowing = await whoAllows(db, held.map((item) => String(about(item).personId)), rule, notRead);
    for (const item of held) if (!allowing.has(String(about(item).personId))) off.add(item);
  }));
  return off;
}

/**
 * The list without Buddies, events and people who do not want to be recommended, and without Buddies whose account is
 * closed or could not be read, or whom an administrator closed: none of it stands on their offer. Their own things stay for the viewer. While Rent a Buddy is switched off (`rent_buddy_enabled`; a switch that cannot be read counts as off) no Buddy is offered at all.
 `notRead`: their choices, their accounts, their limits or that switch could not be read, so theirs are missing. */
export async function onlySuggestable<T>(db: SupabaseClient, viewerId: string, items: readonly T[], about: (item: T) => About, notRead?: () => void, ages = true): Promise<T[]> {
  const buddyOf = (item: T) => { const { type, personId } = about(item); return type === "buddy" && personId ? personId : null; };
  const [off, accounts, unlimited, market] = await Promise.all([
    switchedOff(db, items, about, SUGGESTED, viewerId, notRead),
    askOwners(db, viewerId, items.flatMap((item) => buddyOf(item) ?? []), undefined, "suggested Buddies"), withoutLimited(db, viewerId, items.filter(buddyOf), (item) => buddyOf(item) ?? "", ages), items.some((item) => about(item).type === "buddy") ? readFlagState(db, "rent_buddy_enabled") : "off",
  ]); if (accounts.unreadable || !unlimited || market === "unknown") notRead?.(); const open = new Set(unlimited);
  return items.filter((item) => (market === "on" || about(item).type !== "buddy") && !off.has(item) && !accounts.refused.has(buddyOf(item) ?? "") && (!buddyOf(item) || open.has(item)));
}

/** The same for search results that are offered while somebody types. An event they go to is no suggestion. Their ages are asked where the search looks for people (readDiscoveryPeopleGate): it reads no date of birth. */
export function onlySuggestableResults<T extends { type: string; id: string; metadata?: unknown; actionState?: unknown }>(
  db: SupabaseClient, viewerId: string, rows: readonly T[],
): Promise<T[]> {
  return onlySuggestable(db, viewerId, rows, (row) => {
    if (row.type === "buddies") return { type: "buddy", personId: row.id };
    if (row.type !== "events" || (row.actionState as { isAttending?: boolean } | null)?.isAttending) return { type: "other", personId: null };
    return { type: "event", personId: (row.metadata as { hostId?: string } | null)?.hostId };
  }, undefined, false);
}

/** The ids of the posts and Buddy profiles that get no lift. They keep the place that ranking gives them. */
export async function withoutLift(db: SupabaseClient, items: readonly About[]): Promise<Set<string>> {
  return new Set([...await switchedOff(db, items, (item) => item, LIFTED)].map((item) => String(item.id)));
}

/** For a feed of posts alone, by author: the lifts that are withheld already, and those the authors switched off. */
export async function withPostLiftSwitchedOff(db: SupabaseClient, held: ReadonlySet<string>, authorIds: readonly (string | null | undefined)[]): Promise<Set<string>> {
  return new Set([...held, ...await withoutLift(db, authorIds.map((id) => ({ id, type: "post", personId: id })))]);
}

/** The rule of onlySuggestable for one item, for a caller that read the choices itself and has to tell "switched off" from "could not be read". */
export const maySuggest = (type: string, choices: CompassChoices): boolean => SUGGESTED.get(type)?.(choices) ?? true;
