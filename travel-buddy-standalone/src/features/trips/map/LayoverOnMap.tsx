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
import { avatar, color, space, type as t } from '../../../theme/tokens.ts';
import type { TripLayoverPoint } from './tripLayoverPoints.ts'; import { joinSentences, tr } from '../../../i18n/index.ts'; import { readingBox } from '../../../i18n/direction.ts';

/**
 * The marker. A pin with only a glyph would look like every other pin, so this one says what it is. Whoever places it
 * makes it a button, with the same words for a screen reader. With large text it grows only so far that its end, which
 * can be the day, still fits: the words beside the map are as large as the phone asks for.
 */
export function LayoverPill({ title, tint = color.deep, testID }: { title: string; tint?: string; testID?: string }) {
  return (
    <View testID={testID} style={[s.pill, { backgroundColor: tint }, readingBox()]}>
      <Plane size={12} color="#fff" />
      <Text style={s.pillText} numberOfLines={2} maxFontSizeMultiplier={1.3}>{title}</Text>
    </View>
  );
}

/** The same in words, with the same way in. `drawn` is false where there is no map to look at. */
export function LayoverOnMap({ layover, open, drawn = true }: { layover: TripLayoverPoint; open: (sessionId: string) => void; drawn?: boolean }) {
  const once = useOncePerVisit();
  const detail = joinSentences(layover.underWay && tr('map.layoverUnderWayNow'), drawn && tr('map.layoverOnMapAtAirport'));
  return (
    <Pressable
      style={s.row} testID={`trip-map-layover-${layover.sessionId}`} onPress={() => once(() => open(layover.sessionId))}
      accessibilityRole="button" accessibilityLabel={tr(layover.underWay ? (drawn ? 'map.layoverRowUnderWayOnMap' : 'map.layoverRowUnderWay') : drawn ? 'map.layoverRowOnMap' : 'map.layoverRow', { layover: layover.title })}
    >
      <Plane size={14} color={color.deep} />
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
      <MapPinOff size={14} color={color.mute} />
      <View style={s.words}>
        <Text style={s.title}>{tr('map.layoverNotOnMap', { layover: title })}</Text>
        <Text style={s.detail}>{tr('map.layoverAirportNoPosition')}</Text>
      </View>
    </View>
  );
}

/** The plan has a layover, and where it is could not be read. */
export function LayoverUnread({ retry }: { retry: () => void }) {
  return (
    <View style={s.row} testID="trip-map-layover-unread">
      <CloudOff size={14} color={color.mute} />
      <View style={s.words}>
        <Text style={s.title}>{tr('map.layoverCouldNotBePlaced')}</Text>
        <Text style={s.detail}>{tr('map.layoverAirportNotLoaded')}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('map.tryLoadLayoverAgain')} onPress={retry} hitSlop={8}>
        <Text style={s.retry}>{tr('common.tryAgain')}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  pill: {
    minHeight: avatar.s32,
    maxWidth: 220,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: avatar.s32 / 2,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderWidth: 2,
    borderColor: '#fff',
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  pillText: { flexShrink: 1, color: '#fff', fontSize: 12, fontWeight: '700' },
  row: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
    paddingHorizontal: space.lg, paddingVertical: space.sm,
  },
  words: { flex: 1 },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: 2 },
  retry: { ...t.small, fontWeight: '600', color: color.deep },
});
