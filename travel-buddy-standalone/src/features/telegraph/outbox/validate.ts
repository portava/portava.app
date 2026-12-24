import type { OutboxEntry, OutboxScope } from './types.ts'; import { tr } from '../../../i18n/index.ts';
export function validate(value: unknown, scope: OutboxScope, clientId?: string): OutboxEntry {
  const e = value as OutboxEntry;
  if (!e || e.ownerId !== scope.ownerId || e.sessionId !== scope.sessionId || (clientId && e.clientId !== clientId) || typeof e.clientId !== 'string' || typeof e.threadId !== 'string' || !e.payload || typeof e.display?.body !== 'string' || !['queued', 'retryable', 'blocked', 'accepted'].includes(e.state)) throw new Error(tr('telegraph.aPendingMessageFailedAccountCheck'));
  if (e.display.isE2ee && ('body' in e.payload || typeof e.payload.ciphertext !== 'string')) throw new Error(tr('telegraph.encryptedPendingMessageHasInvalidPayload'));
  return e;
}
