import React, { useCallback, useEffect, useRef } from 'react';
import { Platform, ScrollView, type FlatListProps, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewProps } from 'react-native';
import { EventMenuFlatList, EventMenuScrollView } from '../../features/eventMenu/EventMenuScrollView.tsx';

/** In a browser, what the keyboard reaches stops below the folded header and above the tab bar, not under them. */
const CLEAR = Platform.OS === 'web' ? ({ scrollPaddingTop: 164, scrollPaddingBottom: 112 } as object) : undefined;

/** Told how far the list has moved, in points. */
export type OnListScroll = (y: number) => void;

/**
 * Discover floats its headline, its tabs and a few rows over the list. These lists tell it how far they have moved, so
 * that what floats leaves with them, like a header that stands in the list itself. A list that goes (a reload, an error,
 * the map) says 0 on its way out, because the next one starts at its top. Without a listener a list is not asked for
 * scroll events.
 */
function useFollowed(tell: OnListScroll | undefined) {
  const latest = useRef(tell);
  useEffect(() => { latest.current = tell; }, [tell]);
  useEffect(() => () => latest.current?.(0), []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => latest.current?.(e.nativeEvent.contentOffset.y), []);
  return tell ? { onScroll, scrollEventThrottle: 16 } : null;
}

export function FollowedFlatList<Item>({ onListScroll, ...props }: FlatListProps<Item> & { onListScroll?: OnListScroll }) {
  return <EventMenuFlatList {...props} style={[CLEAR, props.style]} {...useFollowed(onListScroll)} />;
}

export function FollowedScrollView({ onListScroll, ...props }: ScrollViewProps & { onListScroll?: OnListScroll }) {
  return <EventMenuScrollView {...props} style={[CLEAR, props.style]} {...useFollowed(onListScroll)} />;
}

/** For a page that stands in for the list and holds no cards. */
export function FollowedPage({ onListScroll, ...props }: ScrollViewProps & { onListScroll?: OnListScroll }) {
  return <ScrollView keyboardShouldPersistTaps="handled" {...props} style={[CLEAR, props.style]} {...useFollowed(onListScroll)} />;
}
