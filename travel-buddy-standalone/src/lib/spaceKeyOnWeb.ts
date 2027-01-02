/**
 * The space bar on the web. react-native-web presses only an element with the role "button" when the space bar is hit; a
 * switch, a radio, a checkbox, a tab and a menu item answer Enter alone, and the space bar scrolls the page away instead.
 * The space bar is the key for exactly these controls, so one listener for the whole page presses them. A phone has none.
 */
const PRESSED_BY_SPACE = new Set(['switch', 'radio', 'checkbox', 'tab', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'option']);
const TAKES_TEXT = /^(INPUT|TEXTAREA|SELECT|BUTTON)$/;

interface Key { key: string; repeat?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; defaultPrevented?: boolean }
interface Control { tagName?: string; isContentEditable?: boolean; getAttribute?: (name: string) => string | null }

/** Whether this key on this element has to press it: 'press', 'hold' (it belongs to the control, but presses nothing), or null (not ours). */
export function spacePress(event: Key, target: Control | null): 'press' | 'hold' | null {
  if (event.key !== ' ' && event.key !== 'Spacebar') return null;
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return null;
  if (!target?.getAttribute || target.isContentEditable || TAKES_TEXT.test(target.tagName ?? '')) return null;
  if (!PRESSED_BY_SPACE.has(target.getAttribute('role') ?? '')) return null;
  return event.repeat || target.getAttribute('aria-disabled') === 'true' ? 'hold' : 'press';
}

/** Listens until the returned function is called. Does nothing where there is no page. */
export function answerSpaceOnWeb(page: Document | undefined = typeof document === 'undefined' ? undefined : document): () => void {
  if (!page?.addEventListener) return () => {};
  const listen = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    const what = spacePress(event, target);
    if (!what) return;
    event.preventDefault(); // else the page scrolls
    if (what === 'press') target!.click();
  };
  page.addEventListener('keydown', listen);
  return () => page.removeEventListener('keydown', listen);
}
