import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { LayoutChangeEvent, ScrollView } from 'react-native';

/** A Plan link may arrive before the itinerary has loaded or been measured. */
export function useTripPlanFocus(
  tripId: string | undefined,
  focus: string | undefined,
  scroll: RefObject<ScrollView | null>,
) {
  const [layout, setLayout] = useState<{ tripId: string; y: number }>();
  const handled = useRef<string | null>(null);
  const planY = layout?.tripId === tripId ? layout?.y : undefined;
  const measurePlan = useCallback((event: LayoutChangeEvent) => {
    if (tripId) setLayout({ tripId, y: event.nativeEvent.layout.y });
  }, [tripId]);
  const scrollToPlan = useCallback(() => {
    if (planY != null) scroll.current?.scrollTo({ y: Math.max(0, planY - 16), animated: true });
  }, [planY, scroll]);

  useEffect(() => {
    if (!tripId || focus !== 'plan') {
      handled.current = null;
    } else if (handled.current !== tripId && planY != null && scroll.current) {
      scrollToPlan();
      handled.current = tripId;
    }
  }, [focus, tripId, planY, scroll, scrollToPlan]);
  return { measurePlan, scrollToPlan, planY };
}
