import type { ThreadSummary } from '../../../services/messaging.ts';
import { E2EE_WELCOME_SUBTYPE } from '../../../lib/e2ee/threadCrypto.ts';

/**
 * What the chat list says about encryption, as far as it can be believed later.
 *
 * Only a new 1:1 chat can become encrypted, and that takes a moment. A list that
 * was loaded meanwhile says "not encrypted". So that answer counts only once the
 * chat holds an ordinary message; before that it is not known, and the sender
 * asks the server.
 */
export function listedEncryption(thread: Pick<ThreadSummary, 'threadType' | 'isE2ee' | 'lastMessagePreview'>): boolean | undefined {
  const last = thread.lastMessagePreview;
  const stillNew = thread.threadType === 'direct' && (!last || last.subtype === E2EE_WELCOME_SUBTYPE);
  return thread.isE2ee === false && stillNew ? undefined : thread.isE2ee;
}
