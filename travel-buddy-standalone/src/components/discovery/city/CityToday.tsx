import React, { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { listEvents, type EventListItem } from '../../../services/events.ts';
import { EventMenuScrollView } from '../../../features/eventMenu/EventMenuScrollView.tsx';
import { fromEvent, isHiddenCard, useHiddenChoices } from '../../../services/hiddenChoices.ts';
import { EventTicket, EventTicketsWaiting } from '../../events/EventTicket.tsx';
import { eventsOfToday } from './cityPlaces.ts';
import { ShelfMissing, ShelfTitle } from './CityShelf.tsx';
import { useCityRead } from './useCityRead.ts';

const DAY_MS = 86_400_000, MOST = 10;

/** The events of this city that are on now or still start today, as tickets. A day without one takes no room here. */
export const CityToday = memo(function CityToday({ city, refreshKey }: { city: string; refreshKey: number }) {
  const read = useCityRead<EventListItem[]>(async () => {
    // Today there can be yesterday or tomorrow here, so a day more is asked on each side.
    const now = Date.now();
    const answer = await listEvents({ city, dateFrom: new Date(now - DAY_MS).toISOString(), dateTo: new Date(now + DAY_MS).toISOString(), limit: 50 });
    return answer.ok && answer.data ? answer.data.events : null;
  }, refreshKey);
  const hidden = useHiddenChoices();
  const today = useMemo(() => eventsOfToday(read.data ?? [], new Date()).filter(({ event }) => !!event.myRsvp || !isHiddenCard(hidden, fromEvent(event))).slice(0, MOST), [read.data, hidden]);
  if (read.status === 'ready' && today.length === 0) return null;
  return (
    <View style={s.section} testID="city-today">
      <ShelfTitle title="On today" all={{ label: `All events in ${city}`, onPress: () => router.push({ pathname: '/events/list', params: { city } } as never) }} />
      {read.status === 'failed' ? <ShelfMissing testID="city-today-missing" text="Today's events did not load." onRetry={read.again} />
        : read.status === 'loading' ? <EventTicketsWaiting /> : (
          <EventMenuScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.rail}>
            {today.map(({ event, on }) => (
              <EventTicket key={event.id} id={event.id} title={event.title} startsAt={event.startsAt} timezone={event.timezone} locationName={event.locationName} city={event.city}
                coverUrl={event.coverUrl} goingCount={event.goingCount} maxAttendees={event.maxAttendees} category={event.category} state={on ? 'started' : event.state}
                coverDisclaimerRequired={event.coverDisclaimerRequired} coverDisclaimerText={event.coverDisclaimerText}
                onPress={() => router.push(`/event/${event.id}` as never)} />
            ))}
          </EventMenuScrollView>
        )}
    </View>
  );
});

const s = StyleSheet.create({
  section: { paddingTop: 44 },
  rail: { gap: 12, paddingHorizontal: 16 },
});
