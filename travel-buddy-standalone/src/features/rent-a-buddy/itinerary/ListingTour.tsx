import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { getBookedTour, getTourPreview } from '../../../services/rentABuddy.ts';
import { useSession } from '../../../context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { color, space } from '../../../theme/tokens.ts';
import { TourRoute } from './TourRoute.tsx';
import type { PreviewStop, BookedTourStop, TourUseOption } from './types.ts';

type Props = { id: string; booked?: boolean; onUseOption?: (option?: TourUseOption) => void };
type Route = { revision: number; stops: (PreviewStop | BookedTourStop)[]; totalStops: number; city?: string | null };
export function ListingTour(props: Props) {
  const { userId } = useSession();
  const scope = usePrivateSurfaceKey();
  return userId ? <CurrentTour key={JSON.stringify([props.id, userId, scope, props.booked])} {...props} /> : null;
}
function CurrentTour({ id, booked = false, onUseOption }: Props) {
  const [route, setRoute] = useState<Route | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let stale = false;
    async function load() {
      setFailed(false);
      setRoute(null);
      onUseOption?.();
      const result = booked ? await getBookedTour(id) : await getTourPreview(id);
      if (stale) return;
      if (!result.ok) { setFailed(result.error !== 'not_found' && result.error !== 'forbidden'); return; }
      if ('useOption' in result.data && result.data.useOption?.revision === result.data.revision) onUseOption?.(result.data.useOption);
      setRoute({ revision: result.data.revision, stops: result.data.stops, city: 'city' in result.data ? result.data.city : null, totalStops: 'totalStops' in result.data ? result.data.totalStops : result.data.stops.length });
    }
    void load();
    return () => { stale = true; onUseOption?.(); };
  }, [id, booked, attempt, onUseOption]);
  if (failed) return <View style={{ marginVertical: space.sm }}><Pressable accessibilityRole="button" onPress={() => setAttempt(n => n + 1)}>
    <Text style={{ color: color.deep, paddingVertical: space.sm }}>Itinerary unavailable · Retry</Text>
  </Pressable></View>;
  return route ? <TourRoute stops={route.stops} totalStops={route.totalStops} booked={booked} city={route.city}
    photoFor={index => 'hasPhoto' in route.stops[index] && route.stops[index].hasPhoto ? { surface: booked ? 'booking' : 'preview', id, revision: route.revision, index } : undefined} /> : null;
}
