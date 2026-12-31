import { useState } from 'react';
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * The clock over a page that begins with a photograph and scrolls, also when the keyboard pushes the form up: `past` goes
 * to a PageClock beside the list, `onHero` to the layout of the photograph, `onScroll` to the list.
 *
 * `page`: another value is another page in the same place. Its list starts at the top again, and says nothing of that.
 */
export function useHeroClock(page = 0) {
  const { top } = useSafeAreaInsets();
  const [height, setHeight] = useState(0);
  const [gone, setGone] = useState<number | null>(null);
  return {
    past: gone === page,
    onHero: (event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height),
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) =>
      setGone(height > 0 && event.nativeEvent.contentOffset.y > height - top ? page : null),
  };
}
