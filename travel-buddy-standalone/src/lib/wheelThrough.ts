/**
 * In a browser: the mouse wheel over something that floats above a list, moves the list below it. The two are neighbours
 * in the page and not one inside the other, so the browser alone does nothing there.
 */
type Wheel = { currentTarget?: unknown; nativeEvent?: unknown };

const scrolls = (el: Element) => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY);

export function wheelThrough(event: Wheel) {
  const wheel = (event.nativeEvent ?? event) as WheelEvent, floating = event.currentTarget as Element | null;
  if (!floating || wheel.defaultPrevented || wheel.ctrlKey || Math.abs(wheel.deltaX) >= Math.abs(wheel.deltaY)) return;
  // A panel that scrolls by itself keeps its wheel.
  for (let el = wheel.target as Element | null; el && el !== floating; el = el.parentElement) if (scrolls(el)) return;
  const below = document.elementsFromPoint(wheel.clientX, wheel.clientY).find((el) => !floating.contains(el) && scrolls(el));
  if (below) below.scrollTop += wheel.deltaY * (wheel.deltaMode === 1 ? 16 : wheel.deltaMode === 2 ? below.clientHeight : 1);
}
