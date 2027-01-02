import { normalizeSourceId, parseCardBody, sharedCardKindOf, SHARED_CARD_REGISTRY } from './sharedCardTruth.js';
import { decodeObjectReference, encodeObjectReference } from './objectReference.js';
import { shareableFor, type ShareLoadContext } from './shareables.js'; import { readCanonicalPlaceVisibility } from '../../lib/places/placeGovernance.js';
import type { SupabaseClient } from '@supabase/supabase-js';

export function prepareLegacyCardWrite(row: { body: string | null; msg_type: string; subtype?: string | null }) {
  const kind = sharedCardKindOf(row);
  const parsed = kind ? parseCardBody(row.body) : null;
  if (!kind || !parsed) return { body: row.body, contentRef: null };
  const ref = SHARED_CARD_REGISTRY[kind].refOf(parsed, row);
  const id = ref ? normalizeSourceId(ref.objectId) : null;
  return { body: JSON.stringify({ ...parsed, cardSchemaVersion: 1 }),
    contentRef: ref && id ? encodeObjectReference({ objectType: ref.objectType, objectId: id }) : null };
}

/** What the app shows, and the reason it recognises: the card names nothing the chat can open. */
export const CARD_NOT_SHAREABLE = { code: 'invalid_payload', reason: 'card_source_required', message: "This can't be shared in a chat yet." } as const;
const CARD_NOT_CHECKED = { code: 'degraded_unavailable', reason: undefined, message: 'We could not check this item right now. Please try again shortly.' } as const;

/**
 * D35-2: a shared card must name an object the chat can open. Null means send it.
 * A place or Compass card's source must exist; private, deleted or moderated, it
 * is sent and each reader gets their own answer. Only a withheld place opens for
 * nobody: the sender is told it can't be shared, not why. A post or meetup card
 * must only name an id. The other cards keep their own rules.
 */
export async function legacyCardSendRefusal(
  client: SupabaseClient, viewerId: string, row: Parameters<typeof prepareLegacyCardWrite>[0], contentRef: string | null, ctx: ShareLoadContext,
): Promise<typeof CARD_NOT_SHAREABLE | typeof PLACE_NOT_SHAREABLE | typeof CARD_NOT_CHECKED | null> {
  const kind = sharedCardKindOf(row);
  if (kind === 'post_card' || kind === 'meetup_card') return contentRef ? null : CARD_NOT_SHAREABLE;
  if (kind !== 'discovery_card' && kind !== 'compass_card') return null;
  const ref = decodeObjectReference(contentRef);
  const source = ref && shareableFor(client, ref.objectType, ref.objectId, undefined, ctx);
  if (!source) return CARD_NOT_SHAREABLE;
  const reason = await source.getCurrentState(viewerId).then((state) => state.reason, () => 'unknown' as const);
  if (reason === 'not_found') return missingOrWithheld(client, ref);
  return reason === 'unknown' ? CARD_NOT_CHECKED : null;
}

/** The app takes the card back on the same reason; only the words differ. */
const PLACE_NOT_SHAREABLE = { ...CARD_NOT_SHAREABLE, message: "This place can't be shared in a chat." } as const;

/** The loaders answer `not_found` for a withheld place as well as for a missing one. */
async function missingOrWithheld(client: SupabaseClient, ref: { objectType: string; objectId: string }) {
  let placeId: string | null = ref.objectType === 'PLACE' ? ref.objectId : null;
  if (ref.objectType === 'HIDDEN_GEM') {
    const { data, error } = await client.from('hidden_gems').select('canonical_place_id').eq('id', ref.objectId).maybeSingle();
    if (error) return CARD_NOT_CHECKED;
    placeId = data?.canonical_place_id ?? null;
  }
  if (!placeId) return CARD_NOT_SHAREABLE;
  const places = await readCanonicalPlaceVisibility(client, [placeId]);
  if (!places.ok) return CARD_NOT_CHECKED;
  return places.existingIds.has(placeId) ? PLACE_NOT_SHAREABLE : CARD_NOT_SHAREABLE;
}
