import React, { createContext, useContext, useEffect, useMemo, useRef, type RefObject } from 'react';
import { Platform, type View } from 'react-native';
import { afterWindowReturns } from '../../hooks/androidWindowReturn.ts';
import { useIsOnScreen } from '../../hooks/useIsOnScreen.ts';
import { holdAnnouncements, holdForWindowReturn } from './menuAnnouncements.ts';
import { moveAccessibilityFocusTo } from '../../platform/input-assistance/components/a11yFocus.ts';

/** Time for a sheet removed together with its row to leave the screen. A removed
 * Modal cannot report its dismissal, so there is no event to wait for. Android reports
 * its window instead. */
export const ROW_HANDOFF_MS = 600;

interface Row { opener: RefObject<View | null>; isOpen: () => boolean; cancelReturn: () => void }
interface Scope { using: (id: string) => void; register: (id: string, row: Row) => () => void; leave: (id: string) => void }
const ScopeContext = createContext<Scope | null>(null);
export const useMenuFocusScope = () => useContext(ScopeContext);

type List = { order: readonly string[]; fallback: RefObject<unknown> };
const Host = createContext<ReturnType<typeof useController> | null>(null);

/** Keep one list's focus request across privacy refreshes. Key this above the
 * private content by route and session so neither can inherit another's move. */
export function MenuFocusHost({ children }: { children: React.ReactNode }) {
  const controller = useController();
  return <Host.Provider value={controller}>{children}</Host.Provider>;
}

export function MenuFocusList(props: List & { children: React.ReactNode }) {
  const controller = useContext(Host);
  if (!controller) throw new Error('MenuFocusList requires a MenuFocusHost'); // i18n-ignore: for developers
  const { order, fallback, children } = props;
  // A leaving row needs the previous order during layout cleanup. Discard old
  // refs before installing the replacement list, even when it loads slowly.
  useEffect(() => {
    const list = { order, fallback };
    controller.latest.current = list;
    return () => {
      if (controller.latest.current === list) controller.latest.current = null;
    };
  }, [controller, order, fallback]);
  return <ScopeContext.Provider value={controller.scope}>{children}</ScopeContext.Provider>;
}

/** For lists that do not replace their private subtree on refresh. */
export function MenuFocusScope(props: List & { children: React.ReactNode }) {
  return <MenuFocusHost><MenuFocusList {...props} /></MenuFocusHost>;
}

function useController() {
  const onScreen = useIsOnScreen();
  const latest = useRef<List | null>(null);
  const cancelMove = useRef<(() => void) | null>(null);
  useEffect(() => () => { cancelMove.current?.(); }, []);

  const scope = useMemo<Scope>(() => {
    const rows = new Map<string, Row>();
    let last: string | null = null;
    return {
      using(id) {
        // TalkBack may still be waiting for the previous dialog to disappear.
        if (last !== null && last !== id) rows.get(last)?.cancelReturn();
        last = id;
      },
      register(id, row) {
        rows.set(id, row);
        return () => { if (rows.get(id) === row) rows.delete(id); };
      },
      leave(id) {
        const ids = latest.current?.order ?? [];
        const at = ids.indexOf(id);
        const nearest = [id, ...ids.slice(at + 1), ...ids.slice(0, Math.max(at, 0)).reverse()];
        // The traveler has since used another menu, or another screen covers the list.
        const elsewhere = () => last !== id || !onScreen() || [...rows.values()].some(row => row.isOpen());
        if (elsewhere()) return;
        cancelMove.current?.();
        const move = () => {
          cancelMove.current = null;
          if (elsewhere()) return;
          const target = nearest.map(next => rows.get(next)?.opener.current).find(Boolean) ?? latest.current?.fallback.current;
          if (!target) return;
          holdAnnouncements();
          if (Platform.OS === 'web') (target as { focus?: () => void } | null)?.focus?.();
          else moveAccessibilityFocusTo(target);
        };
        if (Platform.OS === 'android') cancelMove.current = afterWindowReturns(move, holdForWindowReturn);
        else {
          const timer = setTimeout(move, ROW_HANDOFF_MS);
          cancelMove.current = () => clearTimeout(timer);
        }
      },
    };
  }, [onScreen]);
  return useMemo(() => ({ scope, latest }), [scope]);
}
