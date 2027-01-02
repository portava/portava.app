import { getSecure, setSecure, deleteSecure } from '../lib/secureStore.ts';
import { sha256Hex } from '../lib/sensing/commitment.ts';
import { newClientEventId } from './clientEventId.ts';
import { fetchOwnedApi, requestNotSent, type OwnedApiContext } from './ownedApiRequest.ts';

type Review = { recipientContactId: string; reviewedRecipientUserId?: string | null; durationMinutes?: number };
type Start = { requestId: string; terms: string; at: number };
type Starts = Record<string, Start>;

const pending = new Set<string>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A share may be active. Only the list of shares can tell. */
const unknown = { ok: false, error: 'start_unconfirmed' } as const;
/** This selection started nothing. */
const notStarted = { ok: false, error: 'not_started' } as const;
/** An earlier request could not be confirmed, and is given up. */
const shareChanged = { ok: false, error: 'share_changed' } as const;
const recipientChanged = { ok: false, error: 'recipient_changed' } as const;

/** The server lets a share last four hours, so an older request cannot concern an open one. */
const KEPT_FOR_MS = 5 * 60 * 60 * 1000;

/** One slot per account, for the one open Safe Return session, so that it can be found without knowing the contact. */
const slot = (ownerId: string) => `safeReturn.start.${ownerId}`;

// Every read and write of the slot in turn, so two contacts cannot overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

/** The stored starts of this session. Null: the slot was damaged and is removed. Throws when it cannot be read. */
async function readStarts(ownerId: string, sessionId: string): Promise<Starts | null> {
  const saved = await getSecure(slot(ownerId));
  if (saved === null) return {};
  try {
    const value = JSON.parse(saved);
    if (typeof value.sessionId !== 'string') throw new Error('Damaged');
    if (value.sessionId !== sessionId) return {};
    const starts = Object.entries(value.starts as Starts);
    if (!starts.every(([, s]) => uuid.test(s.requestId) && typeof s.terms === 'string' && Number.isFinite(s.at))) throw new Error('Damaged');
    const kept = starts.filter(([, s]) => Math.abs(Date.now() - s.at) < KEPT_FOR_MS);
    if (!kept.length) await deleteSecure(slot(ownerId)).catch(() => {});
    return Object.fromEntries(kept);
  } catch {
    await deleteSecure(slot(ownerId)).catch(() => {});
    return null;
  }
}

async function save(ownerId: string, sessionId: string, starts: Starts): Promise<void> {
  if (!Object.keys(starts).length) return deleteSecure(slot(ownerId));
  const value = JSON.stringify({ sessionId, starts });
  await setSecure(slot(ownerId), value);
  if (await getSecure(slot(ownerId)) !== value) throw new Error('The request could not be stored.');
}

/** The answer is known, or nothing was sent. A failed delete never changes what the person is told. */
function drop(ownerId: string, sessionId: string, contactId: string): Promise<void> {
  return inOrder(async () => {
    const starts = await readStarts(ownerId, sessionId);
    if (!starts?.[contactId]) return;
    delete starts[contactId];
    await save(ownerId, sessionId, starts);
  }).catch(() => {});
}

/**
 * At sign-out in the app, and when SessionContext hears that a login ended in another way, without a
 * session ID: everything of this account goes. And when this phone
 * confirms the return, the arrival on the Safe Return card or a cancellation, for that session only.
 * A session that ends elsewhere, also by the layover's own airport check-in, clears nothing. What it
 * leaves is never used for another session.
 * Answers whether that worked; a login that has ended is cleared again until it did (lib/endedLogins.ts).
 */
export function forgetShareStarts(ownerId: string, sessionId?: string): Promise<boolean> {
  return inOrder(async () => {
    if (sessionId !== undefined) {
      const starts = await readStarts(ownerId, sessionId);
      if (!starts || !Object.keys(starts).length) return true;
    }
    await deleteSecure(slot(ownerId));
    return (await getSecure(slot(ownerId))) === null; // an iPhone does not report a deletion that failed
  }).catch(() => false);
}

/** Only a fresh, explicit selection can retry. Never send in the background.
 * Keep the same identity until a definitive answer, including across restarts. */
export async function submitReviewedShare(sessionId: string, review: Review, context: OwnedApiContext) {
  const { owner } = context;
  const { recipientContactId, reviewedRecipientUserId, durationMinutes = 60 } = review;
  if (!owner || reviewedRecipientUserId === undefined ||
      ![owner.ownerId, sessionId, recipientContactId].every(id => uuid.test(id)) ||
      (reviewedRecipientUserId !== null && !uuid.test(reviewedRecipientUserId))) return notStarted;
  const { ownerId } = owner;
  const current = () => owner.isCurrent() && context.isCurrent?.() !== false && !context.signal?.aborted;
  const termsOf = (requestId: string) => sha256Hex(JSON.stringify([requestId, reviewedRecipientUserId, durationMinutes]));
  const forget = () => drop(ownerId, sessionId, recipientContactId);
  const key = `${ownerId}.${sessionId}.${recipientContactId}`;
  if (pending.has(key) || !current()) return unknown;
  pending.add(key);

  const prepare = () => inOrder(async () => {
    const starts = await readStarts(ownerId, sessionId).catch(() => undefined);
    // An earlier request may be stored there, and its share may be running.
    if (starts === undefined) return unknown;
    if (!starts) return shareChanged;
    const { [recipientContactId]: known, ...others } = starts;
    if (known?.terms === termsOf(known?.requestId ?? '')) return { requestId: known.requestId, recoverOnly: true };
    // Without this request, whatever was stored of it.
    const withdraw = () => save(ownerId, sessionId, others).catch(() => {});
    if (known) {
      // Never reinterpret an unresolved action as permission for another recipient.
      await withdraw();
      return recipientChanged;
    }
    if (!current()) return notStarted;
    const requestId = newClientEventId();
    try {
      await save(ownerId, sessionId, { ...others, [recipientContactId]: { requestId, terms: termsOf(requestId), at: Date.now() } });
    } catch {
      await withdraw();
      return notStarted;
    }
    return { requestId, recoverOnly: false };
  });

  async function attempt() {
    const request = await prepare().catch(() => notStarted);
    if ('error' in request) return request;
    // A prior dispatch may have been lost or its receipt retired. Recovery
    // may only read a receipt. A new start needs a separate selection.
    const { requestId, recoverOnly } = request;
    const nothingSent = async () => {
      if (recoverOnly) return unknown;
      await forget();
      return notStarted;
    };
    if (!current()) return nothingSent();
    let result: Awaited<ReturnType<typeof fetchOwnedApi>>;
    try {
      result = await fetchOwnedApi(`/api/me/safe-return/sessions/${sessionId}/live-share/start`, {
        ...context, method: 'POST', body: { reviewedShare: { recipientContactId, reviewedRecipientUserId, durationMinutes, requestId, recoverOnly } },
      });
    } catch (error) {
      return requestNotSent(error) ? nothingSent() : unknown;
    }
    // Refused before any share was written. A server without this form answers 400.
    if ([400, 401, 403, 404].includes(result.status)) return nothingSent();
    const data = await result.json();
    if (!current()) return unknown;
    if (result.status === 409 && data?.error === 'conflict') {
      await forget();
      if (data.reason === 'ended' && recoverOnly) return 'ended' as const;
      if (data.reason === 'contact_changed') return recipientChanged;
      return data.reason === 'not_started' ? notStarted : shareChanged;
    }
    const share = data?.share;
    const told = typeof data?.recipientNotified === 'boolean';
    if (!result.ok || data?.ok !== true || data.requestId !== requestId ||
        !((!recoverOnly && result.status === 201 && data.replayed === false && told) ||
          (result.status === 200 && data.replayed === true && (told || data.recipientNotified === null))) ||
        share?.status !== 'active' || share.sessionId !== sessionId || share.recipientContactId !== recipientContactId ||
        share.recipientUserId !== reviewedRecipientUserId || typeof share.id !== 'string' || !uuid.test(share.id) ||
        typeof share.expiresAt !== 'string' || !Number.isFinite(Date.parse(share.expiresAt))) return unknown;
    await forget();
    return { ok: true, share: { id: share.id as string, expiresAt: share.expiresAt as string },
      recipientNotified: data.recipientNotified as boolean | null, recipientNoticeReason: data.recipientNoticeReason as string | undefined,
      replayed: data.replayed as boolean };
  }

  try {
    const first = await attempt();
    if (first !== 'ended') return first;
    // The earlier share is over for certain, and the person has just chosen this contact again. That is a new start.
    const next = await attempt();
    return next === 'ended' ? shareChanged : next;
  } catch {
    return unknown;
  } finally {
    pending.delete(key);
  }
}
