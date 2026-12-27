/**
 * The small questions behind useCardRecheck: which of these cards may stay on the screen?
 *
 * The server answers with names only. It ranks nothing, sends no new receipt and counts no view, so these can be asked
 * every few seconds. An answer in any other form, also that of an older server which returns its whole list, is no answer.
 */
import type { CompassFeedItem } from './compass.ts';
import type { DiscoveryPlace } from './discovery.ts';
import type { DiscoveryEventPost } from '../types/discovery.ts';
import type { OutputKind } from './discoveryRecommendations.ts';
import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';

const TIMEOUT_MS = 8_000;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export const isServerId = (id: string): boolean => UUID.test(id);

function namesIn(body: unknown): ReadonlySet<string> | null {
  const still = (body as { still?: unknown } | null)?.still;
  return Array.isArray(still) ? new Set(still.filter((one): one is string => typeof one === 'string')) : null;
}

/** The id of a place that a traveler gave, as the server keeps it. Null for the catalogue and the map data, which nobody can withdraw. */
export function givenPlaceId(place: Pick<DiscoveryPlace, 'id' | 'canonicalPlaceId'>): string | null {
  const id = place.id.replace(/^(db|comm)\//, '');
  return !place.canonicalPlaceId && UUID.test(id) ? id : null;
}

async function answerOf(list: string, asked: Record<string, string>, ids: string[], signal: AbortSignal): Promise<unknown> {
  const query = new URLSearchParams({ ...asked, ids: ids.join(',') });
  const answer = await fetchOwnedApi(`/api/${list}?${query}`, { signal, timeoutMs: TIMEOUT_MS });
  return answer.ok ? answer.json() : null;
}
/** Null: the server did not say. */
const stillShown = async (...question: Parameters<typeof answerOf>) => namesIn(await answerOf(...question));

export const communityCardsStillShown = (city: string, ids: string[], signal: AbortSignal) => stillShown('discovery/community', { city }, ids, signal);

/**
 * The posts of "Live from events". Neither the position nor the town is sent: they withdraw no post. A card names its
 * event, so one of `cardsNow`, read when the answer is here, goes too when that event closed and the post now stands elsewhere.
 */
export async function eventPostsStillShown(
  ids: string[], signal: AbortSignal, cardsNow: () => readonly Pick<DiscoveryEventPost, 'id' | 'linkedEventId'>[] = () => [],
): Promise<ReadonlySet<string> | null> {
  const body = await answerOf('discovery/feed', {}, ids, signal);
  const still = namesIn(body), under = (body as { under?: Record<string, unknown> } | null)?.under, cards = cardsNow();
  return still && new Set([...still].filter((id) => {
    const card = cards.find((one) => one.id === id), events = under?.[id];
    return !card || !Array.isArray(events) || events.includes(card.linkedEventId ?? null);
  }));
}

/** The trails, shared moments or emerging places of a strip. The server reads the last kind for one town only. */
export const outputKindsStillShown = (kind: OutputKind, destination: string | null, ids: string[], signal: AbortSignal) =>
  stillShown(`v1/discovery/recommendations/${kind}`, kind === 'emerging_discoveries' && destination ? { destination } : {}, ids, signal);

/** What stands before the id in a pick of each kind that can be asked about. */
const PREFIX = new Map([['post', ''], ['event', ''], ['buddy', ''], ['place', 'place:'], ['hidden_gem', 'gem:']]);

/** The name of a Compass pick in the question. Null for a kind the server cannot be asked about. */
export function compassCardName({ type, id }: Pick<CompassFeedItem, 'type' | 'id'>): string | null {
  const prefix = PREFIX.get(type);
  return prefix !== undefined && id.startsWith(prefix) && UUID.test(id.slice(prefix.length)) ? `${type}/${id}` : null;
}

/** 'closed': the server gives this account no recommendations now, so the list has to be read again. Null: it did not say. */
export async function compassCardsStillShown(
  section: string, names: string[], owner: MessagingOwnerRequest, signal: AbortSignal,
): Promise<ReadonlySet<string> | 'closed' | null> {
  const query = new URLSearchParams({ check: names.join(',') });
  const answer = await fetchOwnedApi(`/api/compass/feed/section/${encodeURIComponent(section)}?${query}`, { owner, signal, timeoutMs: TIMEOUT_MS });
  if (answer.status === 401 || answer.status === 403) return 'closed';
  if (!answer.ok) return null;
  const body = await answer.json() as { compassEnabled?: unknown } | null;
  return body?.compassEnabled === false ? 'closed' : namesIn(body);
}
