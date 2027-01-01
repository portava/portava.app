/**
 * What a browser needs beside React Native's own accessibility props. react-native-web hands `accessibilityState` and
 * `accessibilityValue` on to nothing, so the chosen one of three audiences sounded like the other two, and a row whose
 * name covers its words kept its value to itself. Spread these after the native props; on a phone they are nothing.
 */
import { Platform, type AccessibilityState } from 'react-native';

/** The state of a control. A button that stays down is "pressed" there: "selected" belongs to tabs and options. */
export function webState(state: AccessibilityState | undefined, role: string | undefined = 'button') {
  if (Platform.OS !== 'web' || !state) return undefined;
  const option = role === 'radio' || role === 'checkbox' || role === 'switch' || role === 'menuitem';
  const tab = role === 'tab';
  return {
    'aria-checked': option ? state.checked ?? state.selected : undefined,
    'aria-selected': tab ? state.selected : undefined,
    'aria-pressed': option || tab ? undefined : state.selected,
    'aria-expanded': state.expanded,
    'aria-busy': state.busy || undefined,
  };
}

/** The name of a control with the facts that a phone says after it as its value. */
export function webName(name: string | undefined, facts: string | null | undefined | false) {
  return Platform.OS === 'web' && name && facts ? { 'aria-label': `${name}, ${facts}` } : undefined;
}
