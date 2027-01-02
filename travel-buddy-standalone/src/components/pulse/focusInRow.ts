import { Platform } from 'react-native';

/** What stands at the edge of a row stops as far from the edge as the first one does. */
const EDGE = 20;

/**
 * A browser leaves a button that has the focus where it is when some of it can be seen already, so in a row to swipe it
 * can stand almost wholly outside the window. Given to the page, this moves the row under it at once, for the keyboard
 * only: a finger and a mouse press what they see. A phone has no such focus.
 */
export function focusInRow({ target }: { target: unknown }) {
  const at = target as HTMLElement;
  if (!at?.matches?.(':focus-visible')) return;
  for (let row = at.parentElement; row; row = row.parentElement) {
    if (row.scrollWidth <= row.clientWidth || !/auto|scroll/.test(getComputedStyle(row).overflowX)) continue;
    const { left, right } = at.getBoundingClientRect(), box = row.getBoundingClientRect();
    const start = left - box.left - EDGE, end = right - box.right + EDGE;
    // One that is wider than the row begins at its start.
    if (start < 0 || end > 0) row.scrollLeft += start < 0 ? start : Math.min(start, end);
    return;
  }
}

export const keyboardInRows = Platform.OS === 'web' ? { onFocus: focusInRow } : null;
