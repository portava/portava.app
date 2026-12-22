import React, { createContext, useContext, useEffect, useMemo, useRef, type RefObject } from 'react';
import { Platform, type View } from 'react-native';
import { moveAccessibilityFocusTo } from '../../platform/input-assistance/components/a11yFocus.ts';

/** Time for a sheet removed together with its row to leave the screen. A removed
 * Modal cannot report its dismissal, so there is no event to wait for. */
export const ROW_HANDOFF_MS = 600;

interface Row { opener: RefObject<View | null>; isOpen: () => boolean }
interface Scope { register: (id: string, row: Row) => () => void; leave: (id: string) => void }
const ScopeContext = createContext<Scope | null>(null);
export const useMenuFocusScope = () => useContext(ScopeContext);

/** Wrap a list whose rows carry a UserOverflowMenu. When a row disappears with
 * focus in its menu, focus moves to the next row's button, then the previous
 * one, then `fallback`. `order` is the list order of user ids. */
export function MenuFocusScope({ order, fallback, children }: {
  order: readonly string[];
  fallback: RefObject<unknown>;
  children: React.ReactNode;
}) {
  const latest = useRef({ order, fallback });
  // Passive on purpose: a leaving row still has to find its place in the previous order.
  useEffect(() => { latest.current = { order, fallback }; });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const scope = useMemo<Scope>(() => {
    const rows = new Map<string, Row>();
    return {
      register(id, row) {
        rows.set(id, row);
        return () => { if (rows.get(id) === row) rows.delete(id); };
      },
      leave(id) {
        const ids = latest.current.order;
        const at = ids.indexOf(id);
        const nearest = [id, ...ids.slice(at + 1), ...ids.slice(0, Math.max(at, 0)).reverse()];
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          timer.current = null;
          // The traveler has already opened another menu, which owns focus.
          if ([...rows.values()].some(row => row.isOpen())) return;
          const target = nearest.map(next => rows.get(next)?.opener.current).find(Boolean) ?? latest.current.fallback.current;
          if (Platform.OS === 'web') (target as { focus?: () => void } | null)?.focus?.();
          else moveAccessibilityFocusTo(target);
        }, ROW_HANDOFF_MS);
      },
    };
  }, []);
  return <ScopeContext.Provider value={scope}>{children}</ScopeContext.Provider>;
}
