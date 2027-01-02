import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'; import { showAlert } from '../../../lib/showAlert.ts';
import { ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'; import { CalendarDays, ChevronDown, ChevronRight, ChevronUp } from 'lucide-react-native';
import { router, useFocusEffect } from 'expo-router';
import { SharedContextRail } from './SharedContextRail.tsx';
import { answerFor } from '../sharing/shareRevocationPoller.ts'; import { isCancelledItem } from './railBehavior.ts';
import { useSession } from '../../../context/SessionContext.tsx';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts'; import { captureObservedOwnerSnapshot } from '../../../services/observedOwnerSnapshot.ts'; import { signInMissing, signInUncheckedCopy } from '../../../services/signInMissing.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts'; import { currentDiscoveryScope, onDiscoveryScopeChange } from '../../../services/discoveryViewerScope.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../theme/telegraphTheme.ts'; import { makeStripLook, pressedLook, say } from '../ui/look.ts'; import { StripChip } from '../ui/StripChip.tsx'; import { showMeetupDayTime } from '../../../lib/meetupTime.ts';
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
export function ConversationContext({ threadId, expanded, onExpanded, actions, onOpenObject, lead, summary }: {
  threadId: string; expanded: boolean; onExpanded: (value: boolean) => void;
  /** Other small buttons of this conversation, in the same row and before this one. */ lead?: React.ReactNode; /** What the collapsed rail says about the shared plans, such as "2 shared plans". */ summary?: string | null;
  actions: Partial<Record<TelegraphAction, ContextAction>>; onOpenObject: (item: SharedContextItem) => void;
}) {
  const { palette: p, styles: s } = useTelegraphTheme(makeContextStyles);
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
  const button = (label: string, run: () => void) => <StripChip raised label={label} onPress={run} />;
  return <View>
    <ContextRow lead={lead}>
      <StripChip EndIcon={expanded ? ChevronUp : ChevronDown} accessibilityState={{ expanded }}
        Icon={summary && !expanded ? CalendarDays : undefined} label={expanded ? 'Hide shared plans & suggestions' : summary ? `${summary} & suggestions` : 'Shared plans & suggestions'} onPress={() => onExpanded(!expanded)} />
    </ContextRow>
    {expanded && <View style={s.panel}>
      {loading && <ActivityIndicator accessible accessibilityLabel="Loading shared plans" color={p.mute} />}
      {error && <><Text style={s.words}>{error}</Text><View style={s.buttons}>{button('Retry shared plans', () => setRefresh(n => n + 1))}</View></>}
      {live?.degraded && <Text style={s.words}>Some conversation information could not be updated.</Text>}
      {live && !projection && <Text style={s.words}>Shared plans are not available right now.</Text>}
      {projection && !items.length && <Text style={s.words}>{shared?.value?.incomplete ? 'Shared plans could not be fully loaded.' : 'No shared plans to show yet.'}</Text>}
      {items.length > 0 && <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 240 }} nestedScrollEnabled>{items.map(item => <Pressable key={`${item.objectType}:${item.objectId}`}
        accessibilityRole="button" onPress={() => { if (currentRequest.current?.isCurrent()) onOpenObject(item); }} style={({ pressed }) => [s.item, pressed && pressedLook]}>
        <View style={s.itemWords}>
          <Text style={s.itemTitle}>{item.title}</Text>
          <Text style={s.itemWhen}>{isCancelledItem(item) ? 'Cancelled' : item.orderBand.replace(/_/g, ' ').toLowerCase()}{startLabel(item)}</Text>
        </View>
        <ChevronRight size={18} strokeWidth={2.2} color={p.mute} />
      </Pressable>)}</ScrollView>}
      {unique.length > 0 && <View style={s.buttons}>{unique.map(action => <View key={action}>{button(actions[action]!.label, () => { if (currentRequest.current?.isCurrent() && live?.capabilities[offered.find(a => a.action === action)!.capability]) actions[action]?.run(); })}</View>)}</View>}
    </View>}
  </View>;
}

/** One row of small buttons above the conversation. It moves sideways where it does not fit, and never takes a second line. */
export function ContextRow({ lead, children }: { lead?: React.ReactNode; children?: React.ReactNode }) {
  return <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} style={rowStyles.row} contentContainerStyle={rowStyles.inside}>{lead}{children}</ScrollView>;
}
const rowStyles = StyleSheet.create({
  row: { flexGrow: 0 },
  inside: { gap: 8, paddingHorizontal: 12, paddingBottom: 8 },
});

const makeContextStyles = (p: TelegraphPalette) => StyleSheet.create({
  panel: { ...makeStripLook(p).panel, paddingVertical: 14, gap: 10 },
  words: { ...say.body, color: p.recvText },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  item: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  itemWords: { flex: 1, minWidth: 0, gap: 1 },
  itemTitle: { ...say.name, fontSize: 16, color: p.recvText },
  itemWhen: { ...say.small, color: p.mute },
});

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

export function GroupSharedContext({ threadId, lead, scrolled }: { threadId: string; /** The way to the trip or the circle, before what the chat shares. */ lead?: React.ReactNode; /** The conversation has moved past its first messages: the cards fold into one small button, as in a direct chat. */ scrolled?: boolean }) {
  const { userId, sessionRevision } = useSession();
  return <GroupContextContent key={JSON.stringify([threadId, userId, sessionRevision])} threadId={threadId} lead={lead} scrolled={scrolled} />;
}

function GroupContextContent({ threadId, lead, scrolled }: { threadId: string; lead?: React.ReactNode; scrolled?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const open = useOpenSharedObject(threadId);
  return <SharedContextRail threadId={threadId} scrolled={scrolled} onOpenObject={open} onSeeAll={() => setExpanded(true)} row={(summary) => expanded
    ? <ConversationContext threadId={threadId} expanded onExpanded={setExpanded} lead={lead}
      actions={{}} onOpenObject={open} />
    : lead || summary ? <ContextRow lead={lead}>{summary ? <StripChip Icon={CalendarDays} EndIcon={ChevronDown} testID="telegraph-rail-minimized" accessibilityLabel={`Shared context: ${summary}`} label={summary} onPress={() => setExpanded(true)} /> : null}</ContextRow> : null} />;
}

/** A meetup's start is the day and hour its people chose; an event's is that of the clock at its place, a trip's a real moment. */
function startLabel(item: SharedContextItem): string {
  const at = item.startsAt ? new Date(item.startsAt) : null;
  const text = item.objectType === 'MEETUP' ? showMeetupDayTime(item.startsAt) : !at || !Number.isFinite(at.getTime()) ? '' : item.objectType === 'EVENT' ? `${eventDay(item.startsAt, item.timezone, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}, ${eventClock(item.startsAt, item.timezone)}` : dayTime(at);
  return text && ` · ${text}`;
}
