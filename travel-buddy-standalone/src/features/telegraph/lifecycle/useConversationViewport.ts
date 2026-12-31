import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Platform, type FlatList, type NativeScrollEvent, type NativeSyntheticEvent, type ViewToken } from 'react-native';
import type { ReadStateMessage } from './useThreadReadState.ts';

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
  const scope = useRef({ identity, initialized: false, known: new Set<string>(), newest: null as ReadStateMessage | null, follow: true, away: false, last: null as { content: number; height: number; y: number } | null, jumped: false, held: false });
  if (scope.current.identity !== identity) scope.current = { identity, initialized: false, known: new Set(), newest: null, follow: true, away: false, last: null, jumped: false, held: false };
  const currentMessages = useRef(messages); currentMessages.current = messages;
  useLayoutEffect(() => {
    const state = scope.current;
    if (messages.length === 0) return;
    const later = (a: ReadStateMessage, b: ReadStateMessage) => Number.isSafeInteger(a.sequence) && Number.isSafeInteger(b.sequence) ? a.sequence! > b.sequence! : Date.parse(a.createdAt) > Date.parse(b.createdAt);
    const arrivals = state.initialized ? messages.filter(message => !state.known.has(message.id) && (!state.newest || later(message, state.newest))) : [];
    if (arrivals.length) state.follow ||= !state.away && !state.held;
    else if (state.initialized && messages.some(message => !state.known.has(message.id))) state.follow = false; // older ones came in above
    const incoming = arrivals.filter(message => message.senderId !== viewerId && !message.deleted && message.deliveryStatus !== 'sending' && message.deliveryStatus !== 'failed');
    setView(previous => {
      const base = previous.identity === identity ? previous : { identity, visible: [], pending: [], away: false };
      return { ...base, pending: [...new Set([...base.pending, ...incoming.filter(message => !base.visible.includes(message.id)).map(message => message.id)])] };
    });
    for (const message of messages) {
      state.known.add(message.id);
      if (!state.newest || later(message, state.newest)) state.newest = message;
    }
    state.initialized = true;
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
    if (below <= 40) scope.current.follow = true;
    else if (last && last.content === now.content && last.height === now.height && now.y < last.y) scope.current.follow = false;
    // Our own jump went to an end worked out from rows not yet measured. This event has the real one.
    const byReader = last?.content === now.content && last.height === now.height && now.y < last.y, jumped = scope.current.jumped;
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
    Object.assign(scope.current, { follow: false, jumped: false, away: true, held: true });
    setView(previous => previous.away ? previous : { ...previous, away: true });
  }, []);
  const release = useCallback(() => {
    if (!scope.current.held) return;
    const last = scope.current.last, below = last ? last.content - last.height - last.y : Infinity;
    Object.assign(scope.current, { held: false, follow: below <= 40, away: below > 120 });
    setView(previous => ({ ...previous, away: below > 120 }));
  }, []);
  const jumpToLatest = useCallback(() => { scope.current.held = false; scope.current.follow = true; toTheEnd(list.current, true); }, [list]);
  const visibleMessageIds = view.identity === identity ? view.visible : [];
  return { holdPosition, release, visibleMessageIds, newMessageCount: view.identity === identity ? view.pending.length : 0, away: view.identity === identity && view.away, onViewableItemsChanged, onScroll, onContentSizeChange: holdTheEnd, onLayout: holdTheEnd, jumpToLatest };
}
