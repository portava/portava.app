import { normalizeSourceId, parseCardBody, sharedCardKindOf, SHARED_CARD_REGISTRY } from './sharedCardTruth.js';
import { decodeObjectReference, encodeObjectReference } from './objectReference.js';
import { shareableFor, type ShareLoadContext } from './shareables.js';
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
 * D35-2: a card a person shares must name an object the chat can open; stored
 * without one it reaches every reader withheld. Null means send it. For a place
 * or Compass card the source must exist too: one that is private, deleted or
 * moderated keeps its reference, and each reader gets their own answer. A post
 * or meetup card must only name an id. The other cards keep their own rules.
 */
export async function legacyCardSendRefusal(
  client: SupabaseClient, viewerId: string, row: Parameters<typeof prepareLegacyCardWrite>[0], contentRef: string | null, ctx: ShareLoadContext,
): Promise<typeof CARD_NOT_SHAREABLE | typeof CARD_NOT_CHECKED | null> {
  const kind = sharedCardKindOf(row);
  if (kind === 'post_card' || kind === 'meetup_card') return contentRef ? null : CARD_NOT_SHAREABLE;
  if (kind !== 'discovery_card' && kind !== 'compass_card') return null;
  const ref = decodeObjectReference(contentRef);
  const source = ref && shareableFor(client, ref.objectType, ref.objectId, undefined, ctx);
  if (!source) return CARD_NOT_SHAREABLE;
  const reason = await source.getCurrentState(viewerId).then((state) => state.reason, () => 'unknown' as const);
  return reason === 'not_found' ? CARD_NOT_SHAREABLE : reason === 'unknown' ? CARD_NOT_CHECKED : null;
}
