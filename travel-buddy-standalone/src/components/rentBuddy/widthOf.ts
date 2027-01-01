import type { LayoutChangeEvent } from 'react-native';

/**
 * For `onLayout`: hands on how wide something is. In a browser a page that is covered by the next one measures 0. That is
 * no width to draw for, and it would lose the place on the page for whoever comes back.
 */
export const widthOf = (set: (width: number) => void) => (event: LayoutChangeEvent) => {
  const { width } = event.nativeEvent.layout;
  if (width > 0) set(width);
};
