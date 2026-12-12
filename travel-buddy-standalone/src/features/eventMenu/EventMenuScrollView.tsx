import React, { createContext, useContext, useMemo, useRef, type RefObject } from 'react';
import { ScrollView, type ScrollViewProps } from 'react-native';
import type { NativeMeasurement } from './viewport.ts';

type ScrollHost = () => NativeMeasurement | null;
export const EventViewportContext = createContext<ReadonlyArray<ScrollHost>>([]);

// Keep the actual scroll viewport accessible to native hosts that expose only
// measureInWindow. Nested horizontal rails inherit the vertical page viewport.
export function EventMenuScrollView({
  scrollRef,
  ...props
}: ScrollViewProps & { scrollRef?: RefObject<ScrollView | null> }) {
  const local = useRef<ScrollView>(null);
  const ref = scrollRef ?? local;
  const parents = useContext(EventViewportContext);
  const hosts = useMemo(() => [...parents, () => ref.current?.getNativeScrollRef?.() ?? null], [parents, ref]);
  return (
    <EventViewportContext.Provider value={hosts}>
      <ScrollView {...props} ref={ref} />
    </EventViewportContext.Provider>
  );
}
