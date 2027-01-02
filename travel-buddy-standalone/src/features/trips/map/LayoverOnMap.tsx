/**
 * The viewer's own layover on the maps of a trip (census-trips TR425): how it is drawn, and how it is said in words.
 *
 * One look for all of them: the trip's map, the map of the plan and the card that says the map's layers. The words have
 * to be there beside the marker, because an airport can be half a world away from the rest of the trip, and then the
 * marker is out of sight on a map that opens where the trip is.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CloudOff, MapPinOff, Plane } from 'lucide-react-native';

import { useOncePerVisit } from '../../../hooks/useOncePerVisit.ts';
import { avatar } from '../../../theme/tokens.ts';
import { brand } from '../../../theme/brand.ts';
import { tripCard } from '../shared/tripLook.tsx';
import type { TripLayoverPoint } from './tripLayoverPoints.ts';

/**
 * The marker. A pin with only a glyph would look like every other pin, so this one says what it is. Whoever places it
 * makes it a button, with the same words for a screen reader. With large text it grows only so far that its end, which
 * can be the day, still fits: the words beside the map are as large as the phone asks for.
 */
export function LayoverPill({ title, tint = brand.ink, testID }: { title: string; tint?: string; testID?: string }) {
  return (
    <View testID={testID} style={[s.pill, { backgroundColor: tint }]}>
      <Plane size={16} strokeWidth={2.4} color={brand.paper} />
      <Text style={s.pillText} numberOfLines={2} maxFontSizeMultiplier={1.3}>{title}</Text>
    </View>
  );
}

/** The same in words, with the same way in. `drawn` is false where there is no map to look at. */
export function LayoverOnMap({ layover, open, drawn = true }: { layover: TripLayoverPoint; open: (sessionId: string) => void; drawn?: boolean }) {
  const once = useOncePerVisit();
  const detail = [layover.underWay ? 'Under way now.' : '', drawn ? 'On the map at its airport.' : ''].filter(Boolean).join(' ');
  return (
    <Pressable
      style={({ pressed }) => [s.row, pressed && s.pressed]} testID={`trip-map-layover-${layover.sessionId}`} onPress={() => once(() => open(layover.sessionId))}
      accessibilityRole="button" accessibilityLabel={`${layover.title}${layover.underWay ? ', under way now' : ''}${drawn ? ', on the map at its airport' : ''}. Open layover`}
    >
      <Plane size={24} strokeWidth={2.1} color={brand.ink} />
      <View style={s.words}>
        <Text style={s.title}>{layover.title}</Text>
        {detail ? <Text style={s.detail}>{detail}</Text> : null}
      </View>
    </Pressable>
  );
}

/** A layover the map leaves out, because nobody knows where its airport is. An absent marker would read as no layover. */
export function LayoverNotOnMap({ title }: { title: string }) {
  return (
    <View style={s.row} testID="trip-map-layover-not-drawn">
      <MapPinOff size={24} strokeWidth={2.1} color={brand.ink} />
      <View style={s.words}>
        <Text style={s.title}>{title} is not on the map</Text>
        <Text style={s.detail}>No position is known for its airport.</Text>
      </View>
    </View>
  );
}

/** The plan has a layover, and where it is could not be read. */
export function LayoverUnread({ retry }: { retry: () => void }) {
  return (
    <View style={s.row} testID="trip-map-layover-unread">
      <CloudOff size={24} strokeWidth={2.1} color={brand.ink} />
      <View style={s.words}>
        <Text style={s.title}>Your layover could not be placed on the map</Text>
        <Text style={s.detail}>Its airport could not be loaded.</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Try to load your layover again" onPress={retry} style={s.again}>
        <Text style={s.retry}>Try again</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  pill: {
    minHeight: avatar.s36,
    maxWidth: 220,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderRadius: avatar.s36 / 2,
    paddingHorizontal: 13,
    paddingVertical: 6,
    borderWidth: 2,
    borderColor: brand.paper,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  pillText: { flexShrink: 1, color: brand.paper, fontSize: 14, fontWeight: '700', letterSpacing: -0.2 },
  row: tripCard.row,
  pressed: { opacity: 0.7 },
  words: { flex: 1 },
  title: tripCard.title,
  detail: tripCard.detail,
  again: { minHeight: 44, justifyContent: 'center' },
  retry: { ...tripCard.link, color: brand.ink },
});
