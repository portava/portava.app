/**
 * Telegraph §2.2 — read the conversation header's availability and safe
 * presence once per thread open.
 *
 * ONE READ, NOT A POLL. §4.3 says repeated refreshes must not become a
 * movement-tracking side channel, and safe presence carries a coarse venue
 * label. A header that re-read every few seconds would turn opening a chat into
 * a movement trace of the person on the other end, so this hook reads when the
 * thread is opened or resumed and does not poll. That is a client-side property and not a
 * guarantee — the server has no refresh budget — which is why §4.3's T26 stays
 * unbuilt rather than being claimed here.
 *
 * A FAILED READ DISCLOSES NOTHING. There is no fallback string: when the read
 * fails the header withholds the previous identity, exactly as it does when the server
 * legitimately has nothing to say. The two are indistinguishable on purpose —
 * the alternative leaks that the person HAS presence the viewer may not see.
 */
import { useDeadlineClock } from '../../../hooks/useDeadlineClock.ts';
import { useCallback, useMemo, useState } from 'react';
import { useSession } from '../../../context/SessionContext.tsx';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import type { ThreadSummary } from '../../../services/messaging.ts';
import { fetchConversationHeader } from '../sharedContext/api.ts';
import type { ConversationHeaderParticipant, ConversationHeaderResponse } from '../sharedContext/types.ts';

export interface ConversationHeaderState {
  loading: boolean;
  response: ConversationHeaderResponse | null;
  other: ConversationHeaderParticipant | null;
}

type ThreadType = ThreadSummary['threadType'] | 'event';
type Header = ConversationHeaderResponse & { threadType: ThreadType };
interface Details {
  response: Header;
  other: ConversationHeaderParticipant | null;
}

function resolveHeader(data: ConversationHeaderResponse, threadId: string, viewerId: string): Details | null {
  if (data?.threadId !== threadId || !Array.isArray(data.participants)) return null;
  const { participants } = data;
  // An event's chat is stored as a direct one, with everybody who is going in it.
  const threadType = data.threadType === 'direct' && data.context?.kind === 'event' ? 'event' : data.threadType;
  if (threadType !== 'direct' && threadType !== 'rent_buddy_booking' &&
      threadType !== 'group' && threadType !== 'trip' && threadType !== 'circle' && threadType !== 'event') return null;

  // The server returns only the other active members. A two-person group is
  // still a group. A peer who has left a DM no longer has a callable target.
  const direct = threadType === 'direct' || threadType === 'rent_buddy_booking';
  if (direct && participants.length > 1) return null;
  const other = direct && participants.length === 1 ? participants[0] : null;
  if (direct && participants.length && (!other || typeof other.userId !== 'string' ||
      !other.userId.trim() || other.userId === viewerId)) return null;
  return { response: { ...data, threadType }, other: other ?? null };
}

export function useConversationHeader(threadId: string | null | undefined) {
  const { userId: viewerId, sessionRevision } = useSession();
  const surface = usePrivateSurfaceKey();
  const [attempt, setAttempt] = useState(0);
  const scope = useMemo(() => ({ threadId, viewerId, sessionRevision, surface, attempt }), [threadId, viewerId, sessionRevision, surface, attempt]);
  const [read, setRead] = useState<{ scope: typeof scope; current: () => boolean; details: Details | null }>();
  usePrivateFocusEffect(useCallback(() => {
    const owner = captureMessagingOwnerRequest();
    let live = true;
    const current = () => live && !!owner && owner.ownerId === viewerId && owner.isCurrent();
    setRead(undefined);
    if (threadId && viewerId && current()) {
      void fetchConversationHeader(threadId).then(result => {
        if (!current()) return;
        setRead({ scope, current, details: result.ok ? resolveHeader(result.data, threadId, viewerId) : null });
      }).catch(() => { if (current()) setRead({ scope, current, details: null }); });
    } else {
      setRead({ scope, current, details: null });
    }
    return () => { live = false; };
  }, [scope, threadId, viewerId]));
  const result = read?.scope === scope ? read : undefined;
  const details = result?.current() ? result.details : null;
  const participants = details?.response.participants ?? [];
  const now = useDeadlineClock(participants.map(p => p.safePresence?.expiresAt));
  const expired = (p: ConversationHeaderParticipant) => p.safePresence?.expiresAt != null
    && !(Date.parse(p.safePresence.expiresAt) > now);
  const current = (p: ConversationHeaderParticipant) => expired(p) ? { ...p, safePresence: null } : p;
  const response = details && participants.some(expired)
    ? { ...details.response, participants: participants.map(current) } : details?.response ?? null;
  return {
    loading: !result, response, other: details?.other ? current(details.other) : null,
    isCurrent: () => !!details && result?.current() === true,
    retry: () => setAttempt(n => n + 1),
  };
}
