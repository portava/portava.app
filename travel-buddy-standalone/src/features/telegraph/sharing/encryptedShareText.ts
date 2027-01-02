import { entityUrl, type PathKind } from '../../../services/shareAdapters.ts';

const KINDS: Partial<Record<string, PathKind>> = { PLACE: 'place', HIDDEN_GEM: 'gem', EVENT: 'event', TRIP: 'trip', POST: 'post' };

/**
 * A shared item for an encrypted chat: the note, the name and Portava's own
 * link, as ordinary text. The reader's phone asks nothing about it until the
 * reader opens the link. Null: there is no page to link to.
 */
export function encryptedShareText(ref: { objectType: string; objectId: string } | null, title: string, note?: string | null): string | null {
  const kind = ref && KINDS[ref.objectType];
  const url = kind ? entityUrl(kind, ref.objectId) : null;
  return url && [note?.trim(), title.replace(/\s+/g, ' ').trim(), url].filter(Boolean).join('\n');
}
