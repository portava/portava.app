import { getSecure, setSecure, deleteSecure } from '../lib/secureStore.ts';
import { newClientEventId } from './clientEventId.ts';
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';

type Review = { recipientContactId: string; reviewedRecipientUserId?: string | null; durationMinutes?: number };
const pending = new Set<string>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unknown = { ok: false, error: 'start_unconfirmed' } as const;

/** Only a fresh, explicit selection can retry. Never send in the background.
 * Keep the same identity until a definitive answer, including across restarts. */
export async function submitReviewedShare(sessionId: string, review: Review, context: OwnedApiContext) {
  const { owner } = context;
  const { recipientContactId, reviewedRecipientUserId, durationMinutes = 60 } = review;
  if (!owner || reviewedRecipientUserId === undefined ||
      ![owner.ownerId, sessionId, recipientContactId].every(id => uuid.test(id)) ||
      (reviewedRecipientUserId !== null && !uuid.test(reviewedRecipientUserId))) return unknown;
  const current = () => owner.isCurrent() && context.isCurrent?.() !== false && !context.signal?.aborted;
  const key = `safeReturn.start.${owner.ownerId}.${sessionId}.${recipientContactId}`;
  if (pending.has(key) || !current()) return unknown;
  pending.add(key);
  try {
    const saved = await getSecure(key);
    const terms = JSON.stringify([reviewedRecipientUserId, durationMinutes]);
    const attempt = saved === null ? { requestId: newClientEventId(), terms } : JSON.parse(saved);
    if (!current() || typeof attempt?.requestId !== 'string' || !uuid.test(attempt.requestId)) return unknown;
    if (attempt.terms !== terms) {
      // Never reinterpret an unresolved action as permission for another recipient.
      await deleteSecure(key);
      return { ok: false, error: 'recipient_changed' } as const;
    }
    if (saved === null) {
      const value = JSON.stringify(attempt);
      await setSecure(key, value);
      if (await getSecure(key) !== value) return unknown;
    }
    if (!current()) return unknown;
    // A prior dispatch may have been lost or its receipt retired. Recovery
    // may only read a receipt. A new start needs a separate selection.
    const recoverOnly = saved !== null;
    const { requestId } = attempt;
    const result = await fetchOwnedApi(`/api/me/safe-return/sessions/${sessionId}/live-share/start`, {
      ...context, method: 'POST', body: { reviewedShare: { recipientContactId, reviewedRecipientUserId, durationMinutes, requestId, recoverOnly } },
    });
    const data = await result.json();
    if (!current()) return unknown;
    if (result.status === 409 && data?.error === 'conflict') {
      await deleteSecure(key);
      return { ok: false, error: 'share_changed' } as const;
    }
    const share = data?.share;
    if (!result.ok || data?.ok !== true || data.requestId !== requestId ||
        !((!recoverOnly && result.status === 201 && data.replayed === false && typeof data.recipientNotified === 'boolean') ||
          (result.status === 200 && data.replayed === true && data.recipientNotified === null)) ||
        share?.status !== 'active' || share.sessionId !== sessionId || share.recipientContactId !== recipientContactId ||
        share.recipientUserId !== reviewedRecipientUserId || typeof share.id !== 'string' || !uuid.test(share.id) ||
        typeof share.expiresAt !== 'string' || !Number.isFinite(Date.parse(share.expiresAt))) return unknown;
    await deleteSecure(key);
    return { ok: true, share: { id: share.id, expiresAt: share.expiresAt },
      recipientNotified: data.recipientNotified, recipientNoticeReason: data.recipientNoticeReason, replayed: data.replayed };
  } catch {
    return unknown;
  } finally {
    pending.delete(key);
  }
}
