import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { FlatList, NativeScrollEvent, NativeSyntheticEvent, ViewToken } from 'react-native';
import type { ReadStateMessage } from './useThreadReadState.ts';

export const CONVERSATION_VIEWABILITY = { itemVisiblePercentThreshold: 65, minimumViewTime: 200 };
/**
 * Loaded rows are not seen rows. Keep the reader's position when new rows arrive.
 * Who reads the newest message keeps it (`follow`), also when a row grows or a bar takes some of the list's height.
 * Only a move up in an unchanged list lets go of it: the list's own jumps to an estimated end land short of the real one.
 */
export function useConversationViewport(threadId: string | null, viewerId: string | null, messages: readonly ReadStateMessage[], list: RefObject<Pick<FlatList, 'scrollToEnd' | 'scrollToOffset'> | null>) {
  const identity = `${viewerId ?? ''}:${threadId ?? ''}`;
  const [view, setView] = useState({ identity, visible: [] as string[], pending: [] as string[], away: false });
  const scope = useRef({ identity, initialized: false, known: new Set<string>(), newest: null as ReadStateMessage | null, follow: true, away: false, last: null as { content: number; height: number; y: number } | null, jumped: false });
  if (scope.current.identity !== identity) scope.current = { identity, initialized: false, known: new Set(), newest: null, follow: true, away: false, last: null, jumped: false };
  const currentMessages = useRef(messages); currentMessages.current = messages;
  useLayoutEffect(() => {
    const state = scope.current;
    if (messages.length === 0) return;
    const later = (a: ReadStateMessage, b: ReadStateMessage) => Number.isSafeInteger(a.sequence) && Number.isSafeInteger(b.sequence) ? a.sequence! > b.sequence! : Date.parse(a.createdAt) > Date.parse(b.createdAt);
    const arrivals = state.initialized ? messages.filter(message => !state.known.has(message.id) && (!state.newest || later(message, state.newest))) : [];
    if (arrivals.length) state.follow ||= !state.away;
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
    scope.current.away = away;
    const now = { content: contentSize.height, height: layoutMeasurement.height, y: contentOffset.y }, last = scope.current.last;
    scope.current.last = now;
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
    list.current?.scrollToEnd({ animated: false });
  }, [list]);
  const holdPosition = useCallback(() => {
    scope.current.follow = false;
    scope.current.jumped = false;
    scope.current.away = true;
  }, []);
  const jumpToLatest = useCallback(() => { scope.current.follow = true; list.current?.scrollToEnd({ animated: true }); }, [list]);
  const visibleMessageIds = view.identity === identity ? view.visible : [];
  return { holdPosition, visibleMessageIds, newMessageCount: view.identity === identity ? view.pending.length : 0, away: view.identity === identity && view.away, onViewableItemsChanged, onScroll, onContentSizeChange: holdTheEnd, onLayout: holdTheEnd, jumpToLatest };
}
