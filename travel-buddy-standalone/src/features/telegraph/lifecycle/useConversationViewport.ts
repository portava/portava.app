import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Platform, type FlatList, type NativeScrollEvent, type NativeSyntheticEvent, type ViewToken } from 'react-native';
import type { ReadStateMessage } from './useThreadReadState.ts';

/** A message that is on its way, or waits on this phone, has the time of this phone and no number: nothing can be told from it about the others. */
export const confirmed = (message: ReadStateMessage) => message.deliveryStatus !== 'sending' && message.deliveryStatus !== 'failed';
export const before = (a: ReadStateMessage, b: ReadStateMessage) => Number.isSafeInteger(a.sequence) && Number.isSafeInteger(b.sequence) ? a.sequence! < b.sequence! : Date.parse(a.createdAt) < Date.parse(b.createdAt);

/** How long the list may take to scroll to its end. */
const TO_THE_END_MS = 1000;
export const CONVERSATION_VIEWABILITY = { itemVisiblePercentThreshold: 65, minimumViewTime: 200 };
/**
 * The list works its end out from rows it has not measured, so its own jump can land short of it. A browser stops at the
 * real end by itself when asked for a place below it; a phone would show the empty room there, so there the list decides
 * and `onScroll` puts it right.
 */
const toTheEnd = (list: Pick<FlatList, 'scrollToEnd' | 'scrollToOffset'> | null, animated: boolean) =>
  Platform.OS === 'web' ? list?.scrollToOffset({ offset: 1e7, animated }) : list?.scrollToEnd({ animated });
/**
 * Loaded rows are not seen rows. Keep the reader's position when new rows arrive.
 * Who reads the newest message keeps it (`follow`), also when a row grows or a bar takes some of the list's height.
 * Only a move up in an unchanged list lets go of it: the list's own jumps to an estimated end land short of the real one.
 */
export function useConversationViewport(threadId: string | null, viewerId: string | null, messages: readonly ReadStateMessage[], list: RefObject<Pick<FlatList, 'scrollToEnd' | 'scrollToOffset'> | null>) {
  const identity = `${viewerId ?? ''}:${threadId ?? ''}`;
  const [view, setView] = useState({ identity, visible: [] as string[], pending: [] as string[], away: false });
  const scope = useRef({ identity, known: new Set<string>(), oldest: null as ReadStateMessage | null, follow: true, away: false, last: null as { content: number; height: number; y: number } | null, jumped: false, held: false, toEndUntil: 0 });
  if (scope.current.identity !== identity) scope.current = { identity, known: new Set(), oldest: null, follow: true, away: false, last: null, jumped: false, held: false, toEndUntil: 0 };
  const currentMessages = useRef(messages); currentMessages.current = messages;
  useLayoutEffect(() => {
    const state = scope.current;
    if (messages.length === 0) return;
    // Until the first confirmed message is there, nothing is new. After that, what was not there has just arrived, unless it goes before the oldest one.
    const oldest = state.oldest, added = oldest ? messages.filter(message => !state.known.has(message.id)) : [];
    const arrivals = added.filter(message => !confirmed(message) || !before(message, oldest!));
    if (arrivals.length) state.follow ||= !state.away && !state.held;
    else if (added.length) state.follow = false; // older ones came in above
    const incoming = arrivals.filter(message => message.senderId !== viewerId && !message.deleted && confirmed(message));
    setView(previous => {
      const base = previous.identity === identity ? previous : { identity, visible: [], pending: [], away: false };
      return { ...base, pending: [...new Set([...base.pending, ...incoming.filter(message => !base.visible.includes(message.id)).map(message => message.id)])] };
    });
    for (const message of messages) state.known.add(message.id);
    state.oldest = messages.find(confirmed) ?? oldest;
  }, [identity, messages, viewerId]);
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    const validIds = new Set(currentMessages.current.map(message => message.id));
    const visible = viewableItems.filter(item => item.isViewable && item.item?._t === 'msg' && validIds.has(item.item.data?.id)).map(item => item.item.data.id as string);
    const key = scope.current.identity;
    setView(previous => ({ identity: key, visible, pending: previous.identity === key ? previous.pending.filter(id => !visible.includes(id)) : [], away: scope.current.away }));
  }, []);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentSize, layoutMeasurement, contentOffset } = event.nativeEvent;
    const below = contentSize.height - layoutMeasurement.height - contentOffset.y;
    const away = below > 120;
    const now = { content: contentSize.height, height: layoutMeasurement.height, y: contentOffset.y }, last = scope.current.last;
    scope.current.last = now;
    if (scope.current.held) return; // on its way to a message: the list's first scroll to the end can still be reported after that began
    scope.current.away = away;
    // While the list goes to its end, the last reports of the swipe before it can still come in. A finger or the wheel is told of by `release`.
    const byReader = Date.now() >= scope.current.toEndUntil && last?.content === now.content && last.height === now.height && now.y < last.y;
    if (below <= 40) { scope.current.follow = true; scope.current.toEndUntil = 0; }
    else if (byReader) scope.current.follow = false;
    // Our own jump went to an end worked out from rows not yet measured. This event has the real one.
    const jumped = scope.current.jumped;
    scope.current.jumped = false;
    if (jumped && !byReader && scope.current.follow && below > 1) list.current?.scrollToOffset({ offset: now.content - now.height, animated: false });
    setView(previous => ({ ...previous, away }));
  }, [list]);
  const holdTheEnd = useCallback(() => {
    if (!scope.current.follow || !currentMessages.current.length) return;
    scope.current.jumped = true;
    toTheEnd(list.current, false);
  }, [list]);
  /** Until `release` nothing but the caller moves the list. */
  const holdPosition = useCallback(() => {
    Object.assign(scope.current, { follow: false, jumped: false, away: true, held: true, toEndUntil: 0 });
    setView(previous => previous.away ? previous : { ...previous, away: true });
  }, []);
  /** The reader has the list where it stands now. */
  const release = useCallback(() => {
    const { last, held } = scope.current;
    scope.current.toEndUntil = 0;
    if (!last && !held) return;
    const below = last ? last.content - last.height - last.y : Infinity;
    Object.assign(scope.current, { held: false, follow: below <= 40, away: below > 120 });
    setView(previous => previous.away === below > 120 ? previous : { ...previous, away: below > 120 });
  }, []);
  const jumpToLatest = useCallback(() => {
    const { last } = scope.current, away = !!last && last.content - last.height - last.y > 40;
    Object.assign(scope.current, { held: false, follow: true, toEndUntil: away ? Date.now() + TO_THE_END_MS : 0 });
    toTheEnd(list.current, true);
  }, [list]);
  /** For a list that was just built: it stands at its top, whatever the one before it did. */
  const startAtTheEnd = useCallback(() => { Object.assign(scope.current, { held: false, follow: true, toEndUntil: 0 }); holdTheEnd(); }, [holdTheEnd]);
  /** Whether the list keeps its end by itself now. If not, it stands where the reader is. */
  const follows = useCallback(() => scope.current.follow, []);
  const visibleMessageIds = view.identity === identity ? view.visible : [];
  return { holdPosition, release, follows, startAtTheEnd, visibleMessageIds, newMessageCount: view.identity === identity ? view.pending.length : 0, away: view.identity === identity && view.away, onViewableItemsChanged, onScroll, onContentSizeChange: holdTheEnd, onLayout: holdTheEnd, jumpToLatest };
}
