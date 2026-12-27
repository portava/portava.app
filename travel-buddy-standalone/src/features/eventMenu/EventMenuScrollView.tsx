import React, { createContext, useContext, useMemo, useRef, type RefObject } from 'react';
import { FlatList, type FlatListProps, type ScrollView, type ScrollViewProps } from 'react-native'; import { FormScrollView } from '../../components/ui/FormScrollView.tsx'; import { useAwayFromTop } from '../../hooks/useAwayFromTop.ts';
import type { NativeMeasurement } from './viewport.ts';

type ScrollHost = () => NativeMeasurement | null;
type Viewport = NativeMeasurement | { getNativeScrollRef(): unknown };

function measurable(node: unknown): node is NativeMeasurement {
  return !!node && typeof node === 'object' && 'measureInWindow' in node && typeof node.measureInWindow === 'function';
}
// null also disables browser observations when an ancestor hides the whole list.
export const EventViewportContext = createContext<ReadonlyArray<ScrollHost> | null>([]);

export function EventViewport({ viewportRef, active = true, children }: {
  viewportRef: RefObject<Viewport | null>;
  active?: boolean;
  children: React.ReactNode;
}) {
  const parents = useContext(EventViewportContext);
  const hosts = useMemo(() => {
    if (!parents || !active) return null;
    const read = () => {
      const host = viewportRef.current;
      if (!host) return null;
      try {
        // A FlatList may return its backing ScrollView, which owns the actual native ref.
        const node = 'getNativeScrollRef' in host ? host.getNativeScrollRef() : host;
        if (measurable(node)) return node;
        if (node && typeof node === 'object' && 'getNativeScrollRef' in node
            && typeof node.getNativeScrollRef === 'function') {
          const scroll = node.getNativeScrollRef();
          if (measurable(scroll)) return scroll;
        }
        return null;
      } catch {
        // A virtualized list may detach its scroll node during a transition.
        return null;
      }
    };
    return [...parents, read];
  }, [active, parents, viewportRef]);
  return <EventViewportContext.Provider value={hosts}>{children}</EventViewportContext.Provider>;
}

export function EventMenuFlatList<Item>({ onAwayFromTop, ...props }: FlatListProps<Item> & { onAwayFromTop?: (away: boolean) => void }) {
  const list = useRef<FlatList<Item>>(null), top = useAwayFromTop(onAwayFromTop);
  return (
    <EventViewport viewportRef={list}>
      <FlatList keyboardShouldPersistTaps="handled" {...props} {...top} ref={list} />
    </EventViewport>
  );
}

// Keep the actual scroll viewport accessible to native hosts that expose only
// measureInWindow. Nested horizontal rails inherit the vertical page viewport.
export function EventMenuScrollView({
  scrollRef, onAwayFromTop,
  ...props
}: ScrollViewProps & { scrollRef?: RefObject<ScrollView | null>; onAwayFromTop?: (away: boolean) => void }) {
  const local = useRef<ScrollView>(null), top = useAwayFromTop(onAwayFromTop);
  const ref = scrollRef ?? local;
  return (
    <EventViewport viewportRef={ref}>
      <FormScrollView {...props} {...top} ref={ref} />
    </EventViewport>
  );
}
