import { Platform } from 'react-native';

/**
 * A browser scrolls to what the Tab key reaches only until it is inside the window. The bar with the name of the page and
 * the bar of the tabs float over that window, so a stop of the story could stand wholly behind one of them. Given to the
 * story, this brings such a stop to the middle, for the keyboard only: a finger and a mouse press what they see. A phone
 * has no such focus.
 */
export function focusInSight({ target }: { target: unknown }) {
  const at = target as HTMLElement;
  if (!at?.matches?.(':focus-visible')) return;
  // The browser scrolls after it has said where the focus is.
  requestAnimationFrame(() => {
    if (document.activeElement !== at || typeof document.elementFromPoint !== 'function') return; // no page is laid out in jsdom
    const { left, right, top, bottom } = at.getBoundingClientRect();
    const seen = (y: number) => { const there = document.elementFromPoint((left + right) / 2, y); return !!there && (at.contains(there) || there.contains(at)); };
    // All the way down: the bar of the tabs floats, and below it the stop can be seen again.
    for (let y = top + 4; ; y = Math.min(y + 20, bottom - 4)) {
      if (!seen(y)) { at.scrollIntoView({ block: 'center' }); return; }
      if (y >= bottom - 4) return;
    }
  });
}

export const keyboardInStory = Platform.OS === 'web' ? { onFocus: focusInSight } : null;
