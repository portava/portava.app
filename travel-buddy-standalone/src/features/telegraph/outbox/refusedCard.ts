import { showAlert } from '../../../lib/showAlert.ts';
import { cancelPendingMessage } from '../../../services/messaging.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';
import type { OutboxEntry } from './types.ts'; import { tr } from '../../../i18n/index.ts';

/** The server's reason for a card the chat will never take. */
export const CARD_REFUSED = 'card_source_required';
export const CARD_REFUSED_TITLE = tr('telegraph.couldntShare');
export const CARD_REFUSED_MESSAGE = tr('telegraph.thisCantSharedChatYet');

/** Entries stored by an older app version carry no reason and stay ordinary failed messages. */
export function isRefusedCard(entry: OutboxEntry): boolean {
  return entry.state === 'blocked' && entry.failureReason === CARD_REFUSED;
}

// A refusal can reach the open chat and the sender of the card at the same time; the person is told once.
const told = new Set<string>();
/** For a sender that shows the refusal itself. Returns the way to hand that back to the open chat. */
export function tellRefusalMyself(clientId: string): () => void {
  told.add(clientId);
  return () => { told.delete(clientId); };
}

/**
 * Takes refused cards out of the chat and off this device, and says why once.
 * The person is told before the storage is touched, so leaving the chat in
 * between never removes a card without a word.
 */
export async function takeBackRefusedCards(
  cards: { clientId: string; message?: string }[], cancel: (clientId: string) => Promise<void>, removeRows: (clientIds: string[]) => void,
): Promise<void> {
  removeRows(cards.map((card) => card.clientId));
  const untold = cards.filter((card) => !told.has(card.clientId));
  if (untold.length > 0) {
    untold.forEach((card) => told.add(card.clientId));
    showAlert(CARD_REFUSED_TITLE, errorCopy(untold.find((card) => card.message)?.message, CARD_REFUSED_MESSAGE));
  }
  // An entry that could not be removed keeps its reason, and the open chat tries again.
  await Promise.all(cards.map((card) => cancel(card.clientId).catch(() => undefined)));
}

/** After a send or a manual retry: true when the card was refused and has been taken back. */
export function takeBackIfRefused(
  clientId: string, result: { ok: boolean; reason?: string; message?: string }, removeRows: (clientIds: string[]) => void,
): boolean {
  if (result.ok || result.reason !== CARD_REFUSED) return false;
  void takeBackRefusedCards([{ clientId, message: result.message }], cancelPendingMessage, removeRows);
  return true;
}
