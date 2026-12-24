/**
 * Telegraph §5.3 — the hook that makes a shared card revocable.
 *
 * "If the source becomes deleted, private or unauthorized, the Telegraph
 * reference must degrade to an unavailable state. Telegraph is never a
 * backdoor into revoked source content."
 *
 * THREE STATES, NOT TWO, and the third one matters. `unknown` means the
 * resolve could not run — no thread id, an unmappable legacy source type, a
 * network failure, an unconfigured build. A card in `unknown` renders exactly
 * as it did before §5 existed. Collapsing `unknown` into `available` is the
 * backdoor; collapsing it into `unavailable` blanks every card in the thread
 * the moment the network hiccups. Neither is acceptable, so it is its own
 * state and every caller must handle it.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  resolveShareProjections,
  type ResolvedShare, type SharedCardTruth,
  type ShareRef,
  type UnavailableReason,
} from './shareApi.ts'; import { answerFor, revocationFromResolved, shareRevocationPoller, threadRefusal } from './shareRevocationPoller.ts'; import { tr } from '../../../i18n/index.ts';

export type RevocationState = 'loading' | 'available' | 'unavailable' | 'unknown';

export interface ShareRevocation {
  state: RevocationState;
  reason: UnavailableReason | null;
  resolved: ResolvedShare | null;
}

const UNKNOWN: ShareRevocation = { state: 'unknown', reason: null, resolved: null };

/** Human copy for an unavailable reference. Never names the source. */
export function revokedLabel(reason: UnavailableReason | null): string {
  switch (reason) {
    case 'deleted':
      return tr('telegraph.thisContentWasRemoved');
    case 'private':
      return tr('telegraph.thisContentNowPrivate');
    case 'unauthorized':
      return tr('telegraph.youNoLongerHaveAccess');
    case 'not_found':
      return tr('telegraph.thisContentNoLongerAvailable');
    default:
      return tr('telegraph.thisContentNoLongerAvailable');
  }
}

export function useShareRevocation(
  threadId: string | null | undefined,
  ref: ShareRef | null, /** census-telegraph T448: the server's truth for this card, when the message carried one. */ serverCard?: SharedCardTruth | null,
): ShareRevocation {
  const objectType = ref?.objectType;
  const objectId = ref?.objectId;
  const messageId = ref?.messageId ?? null;
  const source = useMemo(() => {
    const target = threadId && objectType && objectId ? { objectType, objectId, messageId } : null;
    const embedded = revocationFromServerCard(serverCard, messageId);
    // A withheld or mismatched page must not unlock a different object through polling.
    if (serverCard?.state === 'withheld' || (embedded?.state === 'available'
      && (!target || !embedded.resolved || !answerFor(target, [embedded.resolved])))) {
      return { target: null, embedded: UNKNOWN };
    }
    return { target, embedded };
  }, [threadId, objectType, objectId, messageId, serverCard]);
  const [answer, setAnswer] = useState<{ source: typeof source; value: ShareRevocation } | null>(null);

  useEffect(() => {
    const { target, embedded } = source;
    if (!threadId || !target) return;
    let cancelled = false;
    let heardPoll = false;
    // Only older servers need a per-card resolve. A newer page or poll retires it.
    if (!embedded) {
      void resolveShareProjections(threadId, [target]).then(result => {
        if (cancelled || heardPoll) return;
        const match = result.ok && result.data.threadId === threadId ? answerFor(target, result.data.projections) : null;
        const value = result.ok ? (match ? revocationFromResolved(match) : UNKNOWN) : threadRefusal(result.error) ?? UNKNOWN;
        setAnswer({ source, value });
      }).catch(() => {
        if (!cancelled && !heardPoll) setAnswer({ source, value: UNKNOWN });
      });
    }
    const unsubscribe = shareRevocationPoller.subscribe(threadId, target, value => {
      if (cancelled) return;
      heardPoll = true;
      setAnswer({ source, value });
    });
    return () => { cancelled = true; unsubscribe(); };
  }, [threadId, source]);

  if (answer?.source === source) return answer.value;
  return source.embedded ?? (source.target ? { state: 'loading', reason: null, resolved: null } : UNKNOWN);
}

/**
 * The server's card truth as this hook's three states.
 *
 *   live                     → available, with the server's projection and actions;
 *   unavailable (a reason)   → unavailable — the card draws the revoked notice;
 *   unavailable (`unknown`)  → unknown: the server could not READ the source, which
 *                              is "cannot tell", not "revoked" — the card draws the
 *                              reference only, never the snapshot;
 *   withheld                 → unknown: the card names no source the server can
 *                              resolve, so nothing from one may be shown.
 *
 * Returns null when there is no server truth (an older server): the hook then
 * resolves for itself as it always did.
 */
export function revocationFromServerCard(
  card: SharedCardTruth | null | undefined,
  messageId: string | null,
): ShareRevocation | null {
  if (!card) return null;
  if (card.state === 'live') {
    return {
      state: 'available',
      reason: null,
      resolved: {
        objectType: card.objectType,
        objectId: card.objectId,
        messageId,
        available: true,
        status: card.status,
        projection: card.projection,
        actions: card.actions,
        deepLink: card.deepLink,
      },
    };
  }
  if (card.state === 'unavailable' && card.reason !== 'unknown') {
    return {
      state: 'unavailable',
      reason: card.reason,
      resolved: {
        objectType: card.objectType,
        objectId: card.objectId,
        messageId,
        available: false,
        status: card.reason,
        reason: card.reason,
        projection: null,
        actions: [],
        deepLink: card.deepLink,
      },
    };
  }
  return UNKNOWN;
}
