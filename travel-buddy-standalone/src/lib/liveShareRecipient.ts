/**
 * Pure helpers for Safe Return live sharing (TRUST-F10).
 *
 * `classifyRecipientResponse` reads the answer of
 * GET /api/safe-return/live-share/:shareId for the trusted contact's screen
 * (app/safe-return/[shareId].tsx → LiveShareRecipientView). The server keeps
 * three answers apart (routes/safeReturn.ts, the recipient route): a 404 says
 * the share is over (retryable with newerShareUnknown), a 403 says it is not shared with you, a 503 says it could
 * not be read and to try again. A contact must never be told a share "has
 * ended" because a read failed — that is the difference between checking again
 * and assuming their friend is fine.
 *
 * `liveShareNoticeCopy` turns the start route's `recipientNotified` answer into
 * what the SHARER is told, so a contact who was not notified is never presented
 * as one who was.
 */
import { errorCopy } from './errorCopy.ts';
/** Whether a share shows an area of the sharer, and how old it is. */
export interface SharedArea {
  areaStatus?: 'known' | 'none_recorded' | 'unavailable';
  /** When the traveller was seen there; null when the area was never observed (picked by hand). An older server sends neither field. */
  areaObservedAt?: string | null;
  areaFreshness?: 'LIVE' | 'RECENT' | 'LAST_KNOWN' | 'OFFLINE';
}

export interface RecipientShareData extends SharedArea {
  shareId: string;
  status: 'active' | 'stopped' | 'expired';
  sharingUserName: string;
  approximateArea: string;
  expiresAt: string | null;
  secondsRemaining?: number | null; // counted by the server's clock; an older server may leave it out
}

export type RecipientOutcome =
  | { kind: 'ok'; share: RecipientShareData }
  | { kind: 'ended'; message: string; /** The share that replaced it, when this contact may open it. */ newerShareId?: string }
  | { kind: 'forbidden'; message: string }
  | { kind: 'disabled'; message: string }
  | { kind: 'error'; message: string };

const RETRY_COPY = "We couldn't load this live share. Check your connection and try again."; const NEWER_UNKNOWN_COPY = "This share is over, but a newer one with you may be open. We couldn't check. Try again."; const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function classifyRecipientResponse(status: number | null, body: unknown): RecipientOutcome {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const code = typeof b.error === 'string' ? b.error : null;
  const serverMessage = typeof b.message === 'string' && b.message.length > 0 ? b.message : null;

  if (status === 200) {
    const s = b.share as RecipientShareData | undefined;
    if (b.ok === true && s && typeof s === 'object' && typeof s.shareId === 'string') return { kind: 'ok', share: s };
    return { kind: 'error', message: RETRY_COPY };
  }
  if (code === 'feature_disabled') {
    return { kind: 'disabled', message: 'Live location sharing is not available right now.' };
  }
  if (status === 404) { if (b.newerShareUnknown === true && !b.newerShareId) return { kind: 'error', message: NEWER_UNKNOWN_COPY };
    if (typeof b.newerShareId === 'string' && UUID.test(b.newerShareId)) return { kind: 'ended', message: 'A newer live share with you is open.', newerShareId: b.newerShareId }; const m = errorCopy(serverMessage, 'This live share is no longer available');
    return { kind: 'ended', message: m.endsWith('.') ? m : `${m}.` };
  }
  if (status === 403) {
    return { kind: 'forbidden', message: "This live share wasn't shared with you." };
  }
  return { kind: 'error', message: RETRY_COPY };
}

/**
 * How old the area is, when it is not current. The refresh time on the screen is
 * when we ASKED; without this line a city from last week reads as live. Null when
 * the area is current, when there is no area, or when the server did not say.
 */
export function areaAgeCopy(share: SharedArea, now: number): string | null {
  if (share.areaStatus !== 'known' || !share.areaFreshness) return null;
  const seen = typeof share.areaObservedAt === 'string' ? Date.parse(share.areaObservedAt) : NaN;
  if (!Number.isFinite(seen)) return share.areaFreshness === 'LIVE' ? null : 'Not a live location · their phone did not confirm this city';
  const minutes = Math.floor((now - seen) / 60_000);
  // Unlimited and legacy shares may lack a server countdown. Never discard
  // the server's stale classification when the local age contradicts it.
  if (minutes < 60 && (share.areaFreshness === 'LAST_KNOWN' || share.areaFreshness === 'OFFLINE')) {
    return 'Last known area · not a live location';
  }
  if (minutes < 15) return null;
  const ago = minutes < 60 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)} hr` : `${Math.floor(minutes / 1440)} days`;
  return minutes < 60 ? `Seen here ${ago} ago` : `Last seen here ${ago} ago · not a live location`;
}

export function isSharedArea(value: unknown): value is SharedArea {
  return ['known', 'none_recorded', 'unavailable'].includes((value as SharedArea | null | undefined)?.areaStatus ?? '');
}

/** The sharer's own side: what the people in the list see now. Sharing without a known city shows them nothing. */
export function seenByContactsCopy(area: SharedArea, now: number): string {
  if (area.areaStatus === 'none_recorded') return "They can't see an area yet: the app doesn't know which city you are in. Choose your city, or tell them where you are.";
  if (area.areaStatus !== 'known') return "We couldn't check whether they see your area.";
  const age = areaAgeCopy(area, now);
  return `They see the city you are in, never your exact place.${age ? ` ${age}` : ''}`;
}

/** This choice started nothing, for certain. An earlier share is another question, and the list answers it. */
export const LIVE_SHARE_NOT_STARTED = ['Sharing did not start', 'Check who can see your area and try again. If you need someone now, contact them another way.'] as const;

export function liveShareNoticeCopy(
  res: { recipientNotified?: boolean | null; recipientNoticeReason?: string; replayed?: boolean },
  name: string | null,
): string | null {
  const contactName = name ?? 'your contact';
  if (res.recipientNotified === null) return `Your existing share is active. We couldn't confirm whether ${contactName} was notified. Check with them directly.`;
  // A replay is the share from before, with its own end: never announce a new hour.
  if (res.replayed && res.recipientNotified) return `Your existing share is active and ${contactName} was notified. See below when it stops.`;
  if (res.recipientNotified !== false) return null;
  if (res.recipientNoticeReason === 'recipient_not_on_portava') {
    return `${name ?? 'Your contact'} isn't on Rumazi, so they weren't notified in the app. Let them know another way that you're sharing your location.`;
  }
  // Blocked, suppressed by a privacy setting, or the notice failed: the sharer
  // is told only that the contact was not notified. A block is never disclosed.
  return `Sharing started, but ${contactName} wasn't notified in the app. A link you shared with them earlier may have stopped. Let them know another way.`;
}
