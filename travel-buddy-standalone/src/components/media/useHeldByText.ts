import React, { useCallback, useRef, useState } from 'react';
import { Platform, type FlatList } from 'react-native';

/**
 * An iPhone hands a drag on to the list as soon as the text under the finger is at its end. So the list stands still from
 * the moment a finger is on it, and lies on its picture again when the finger is gone. Android and the browser need none of
 * this (WatchPostText), and a list that is held there would only miss a swipe. `offset`: where the list lies on it.
 */
export function useHeldByText<T>(list: React.RefObject<FlatList<T> | null>, offset: number) {
  const [held, setHeld] = useState(false), at = useRef(offset), was = useRef(false);
  React.useLayoutEffect(() => { at.current = offset; });
  const onTextTouch = useCallback((touching: boolean) => {
    setHeld(touching);
    if (was.current && !touching) list.current?.scrollToOffset?.({ offset: at.current, animated: true });
    was.current = touching;
  }, [list]);
  return { held, onTextTouch: Platform.OS === 'ios' ? onTextTouch : undefined };
}
