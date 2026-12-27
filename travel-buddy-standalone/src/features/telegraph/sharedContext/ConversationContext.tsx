import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'; import { showAlert } from '../../../lib/showAlert.ts';
import { ActivityIndicator, AppState, Pressable, ScrollView, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { SharedContextRail } from './SharedContextRail.tsx';
import { answerFor } from '../sharing/shareRevocationPoller.ts'; import { isCancelledItem } from './railBehavior.ts';
import { useSession } from '../../../context/SessionContext.tsx';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts'; import { captureObservedOwnerSnapshot } from '../../../services/observedOwnerSnapshot.ts'; import { signInMissing, signInUncheckedCopy } from '../../../services/signInMissing.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts'; import { currentDiscoveryScope, onDiscoveryScopeChange } from '../../../services/discoveryViewerScope.ts';
import { useTelegraphPalette } from '../theme/telegraphTheme.ts'; import { showMeetupDayTime } from '../../../lib/meetupTime.ts';
import { resolveShareProjections, type ShareRef } from '../sharing/shareApi.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';
import type { SharedContextItem, TelegraphAction, TelegraphSharedContextProjection } from './types.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts'; import { eventClock, eventDay } from '../../../lib/eventDateTime.ts';

interface Revealed<T> { revealed: boolean; value: T | null }
interface ContextAnswer {
  conversationId: string;
  capabilities: Record<string, boolean>;
  offeredActions: Array<{ action: TelegraphAction; capability: string; objectId?: string }>;
  degraded: boolean;
  inputs: {
    sharedObjects: Revealed<{ projection: TelegraphSharedContextProjection; incomplete: boolean }>;
    time: Revealed<{ band: string | null; nextStartsAt: string | null }>;
    proximity: Revealed<{ people: Array<{ bucket: string; freshness: string }> }>;
  };
}
export interface ContextAction { label: string; run: () => void }
/** Moves with a mute, a block and a missing token: each ends the read on its way, and the answer that is shown. */
const answerScope = () => { const { viewer, epoch } = currentDiscoveryScope(); return `${viewer}:${epoch}`; };

/** Never navigate using the old rail snapshot; recheck the source for this member. */
export async function currentSharedObjectLink(threadId: string, item: ShareRef): Promise<string | null> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return null;
  const ref = { objectType: item.objectType, objectId: item.objectId, ...(item.messageId ? { messageId: item.messageId } : {}) };
  const answer = await resolveShareProjections(threadId, [ref]);
  if (!owner.isCurrent()) return null;
  if (!answer.ok || answer.data.threadId !== threadId) throw new Error('This shared item could not be checked. Try again.');
  const source = answerFor(ref, answer.data.projections);
  if (!source?.available) throw new Error('This shared item is no longer available.');
  const link = source.deepLink;
  if (typeof link !== 'string' || !link.startsWith('/') || link === '/' || link.startsWith('//') || link.includes('\\')) throw new Error('This shared item cannot be opened.');
  return link;
}

/** Read on expansion, so opening a chat does not wait for another context request. */
export function ConversationContext({ threadId, expanded, onExpanded, actions, onOpenObject }: {
  threadId: string; expanded: boolean; onExpanded: (value: boolean) => void;
  actions: Partial<Record<TelegraphAction, ContextAction>>; onOpenObject: (item: SharedContextItem) => void;
}) {
  const p = useTelegraphPalette();
  const { userId } = useSession(); const scope = useSyncExternalStore(onDiscoveryScopeChange, answerScope);
  const [answer, setAnswer] = useState<ContextAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  const [loading, setLoading] = useState(false);
  const renderedOwner = useRef<string | null>(null);
  const currentRequest = useRef<ReturnType<typeof captureMessagingOwnerRequest>>(null);
  useFocusEffect(useCallback(() => { setFocused(true); return () => { currentRequest.current?.invalidate(); setFocused(false); setAnswer(null); }; }, [threadId, userId]));
  useEffect(() => { const sub = AppState.addEventListener('change', state => { if (state !== 'active') { currentRequest.current?.invalidate(); setAnswer(null); } setActive(state === 'active'); }); return () => sub.remove(); }, []);
  useEffect(() => {
    setAnswer(null); setError(null); setLoading(false);
    if (!expanded || !focused || !active) return;
    const owner = captureMessagingOwnerRequest();
    const abort = new AbortController();
    currentRequest.current = owner; renderedOwner.current = userId;
    if (!owner || owner.ownerId !== userId) { setError(!owner && userId && captureObservedOwnerSnapshot({ loginOnly: true })?.ownerId === userId ? signInUncheckedCopy('loaded') : 'Sign in again to view shared plans.'); return; }
    setLoading(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      try {
        const response = await fetchOwnedApi(`/api/threads/${encodeURIComponent(threadId)}/context-kernel`, { owner, signal: abort.signal });
        if (!response.ok) throw new Error('Shared plans and suggestions could not be loaded. Try again.');
        const value = await response.json() as ContextAnswer;
        if (value?.conversationId !== threadId || !value.inputs?.sharedObjects || !value.inputs?.time || !value.inputs?.proximity || !Array.isArray(value.offeredActions) || !value.capabilities) throw new Error('Shared plans and suggestions are unavailable. Try again.');
        const shared = value.inputs.sharedObjects;
        if (shared.revealed) {
          const projection = shared.value?.projection;
          if (!projection || projection.conversationId !== threadId || ![projection.now, projection.upcoming, projection.unresolved, projection.past].every(items => Array.isArray(items) && items.every(item => typeof item?.objectId === 'string' && typeof item?.objectType === 'string' && typeof item?.title === 'string' && typeof item?.orderBand === 'string'))) throw new Error('Shared plans are incomplete. Try again.');
        }
        if (abort.signal.aborted) return; if (!owner.isCurrent()) throw new Error('This request ended.');
        setAnswer(value);
        timer = setTimeout(() => { if (owner.isCurrent()) setRefresh(n => n + 1); }, 60_000);
      } catch (e) { if (!abort.signal.aborted) setError(signInMissing(e) || !owner.isCurrent() ? signInUncheckedCopy('loaded') : errorCopy(e, 'Shared plans and suggestions could not be loaded. Try again.')); }
      finally { if (!abort.signal.aborted) setLoading(false); }
    })();
    return () => { if (timer) clearTimeout(timer); abort.abort(); owner.invalidate(); };
  }, [threadId, userId, expanded, focused, active, refresh, scope]);
  const live = renderedOwner.current === userId && currentRequest.current?.isCurrent() && focused && active ? answer : null;
  const shared = live?.inputs.sharedObjects;
  const projection = shared?.revealed ? shared.value?.projection : null;
  const items = projection ? [...projection.now, ...projection.upcoming, ...projection.unresolved, ...projection.past] : [];
  const offered = live?.offeredActions.filter(item => live.capabilities[item.capability] === true && actions[item.action]) ?? [];
  const unique = [...new Set(offered.map(item => item.action))];
  const text = { color: p.recvText, fontSize: 15, lineHeight: 22 };
  const button = (label: string, run: () => void) => <Pressable accessibilityRole="button" onPress={run} style={{ minHeight: 44, justifyContent: 'center', paddingVertical: 10 }}><Text style={{ ...text, color: p.operational, fontWeight: '600' }}>{label}</Text></Pressable>;
  return <View style={{ paddingHorizontal: 16, backgroundColor: p.surfaceRaised }}>
    {button(expanded ? 'Hide shared plans & suggestions' : 'Shared plans & suggestions', () => onExpanded(!expanded))}
    {expanded && <View style={{ gap: 8, paddingBottom: 12 }}>
      {loading && <ActivityIndicator accessible accessibilityLabel="Loading shared plans" />}
      {error && <><Text style={text}>{error}</Text>{button('Retry shared plans', () => setRefresh(n => n + 1))}</>}
      {live?.degraded && <Text style={text}>Some conversation information could not be updated.</Text>}
      {live && !projection && <Text style={text}>Shared plans are not available right now.</Text>}
      {projection && !items.length && <Text style={text}>{shared?.value?.incomplete ? 'Shared plans could not be fully loaded.' : 'No shared plans to show yet.'}</Text>}
      {items.length > 0 && <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 240 }} nestedScrollEnabled>{items.map(item => <View key={`${item.objectType}:${item.objectId}`}>
        {button(item.title, () => { if (currentRequest.current?.isCurrent()) onOpenObject(item); })}
        <Text style={{ ...text, color: p.mute }}>{isCancelledItem(item) ? 'Cancelled' : item.orderBand.replace(/_/g, ' ').toLowerCase()}{startLabel(item)}</Text>
      </View>)}</ScrollView>}
      {unique.map(action => <View key={action}>{button(actions[action]!.label, () => { if (currentRequest.current?.isCurrent() && live?.capabilities[offered.find(a => a.action === action)!.capability]) actions[action]?.run(); })}</View>)}
    </View>}
  </View>;
}

/** Ignore a completion after leaving the thread or switching accounts. */
export function useOpenSharedObject(threadId: string | undefined) {
  const pending = useRef<symbol | null>(null);
  useFocusEffect(useCallback(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') pending.current = null;
    });
    return () => { pending.current = null; subscription.remove(); };
  }, [threadId]));
  return useCallback(async (item: ShareRef) => {
    if (!threadId || pending.current) return;
    const token = Symbol();
    pending.current = token;
    try {
      const link = await currentSharedObjectLink(threadId, item);
      if (pending.current === token && link) router.push(link as never);
    } catch {
      if (pending.current === token) showAlert('Shared item unavailable', 'Check the conversation and try again.');
    } finally {
      if (pending.current === token) pending.current = null;
    }
  }, [threadId]);
}

export function GroupSharedContext({ threadId }: { threadId: string }) {
  const { userId, sessionRevision } = useSession();
  return <GroupContextContent key={JSON.stringify([threadId, userId, sessionRevision])} threadId={threadId} />;
}

function GroupContextContent({ threadId }: { threadId: string }) {
  const [expanded, setExpanded] = useState(false);
  const open = useOpenSharedObject(threadId);
  return <>
    <SharedContextRail threadId={threadId} onOpenObject={open} onSeeAll={() => setExpanded(true)} />
    {expanded && <ConversationContext threadId={threadId} expanded onExpanded={setExpanded}
      actions={{}} onOpenObject={open} />}
  </>;
}

/** A meetup's start is the day and hour its people chose; an event's is that of the clock at its place, a trip's a real moment. */
function startLabel(item: SharedContextItem): string {
  const at = item.startsAt ? new Date(item.startsAt) : null;
  const text = item.objectType === 'MEETUP' ? showMeetupDayTime(item.startsAt) : !at || !Number.isFinite(at.getTime()) ? '' : item.objectType === 'EVENT' ? `${eventDay(item.startsAt, item.timezone, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}, ${eventClock(item.startsAt, item.timezone)}` : dayTime(at);
  return text && ` · ${text}`;
}
