import type { Message } from '../../../services/messaging.ts';
import { forgetSavedConversations } from '../sharing/savedConversations.ts';
import { MessageOutbox } from './engine.ts';
import { encryptedOutboxStorage } from './storage.ts';
export const messageOutbox = new MessageOutbox<Message>(encryptedOutboxStorage);
/** Call before completing sign-out or account replacement. Invalidates in-flight
 * queue writes before erasing this account's device-local pending messages, and
 * with them the copies of its inbox and conversations kept for offline reading.
 * Rejects when a pending message may be left, false when only such a copy may be. */
export async function clearTelegraphOutboxForOwner(ownerId: string): Promise<boolean> {
  const saved = forgetSavedConversations(ownerId); // never rejects
  try { await messageOutbox.clearOwner(ownerId); } finally { await saved; }
  return saved;
}
