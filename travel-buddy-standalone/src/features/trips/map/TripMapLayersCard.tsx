/**
 * TripMapLayersCard — §14.1's projection, said in words.
 *
 * WHY THIS IS NOT A MAP
 * =====================
 * The map surface has its own gateway, its own layer-toggle contract and its
 * own census. Adding a stage layer to it is Map-lane work. What §14.1 is
 * about, and what census-trips TR254 says is missing, is the PROJECTION: a
 * versioned, generated-at description of what the trip puts on a map, whose
 * layers each say whether they were read.
 *
 * So this card renders the projection's SHAPE rather than its geometry: what
 * this trip has to show, what could not be read, and what has no producer.
 * That is the part a marker list could never carry, and it is the part a user
 * needs in order to know whether the map they are looking at is the whole
 * trip.
 *
 * THE THREE THINGS IT WILL NOT DO
 * ==============================
 *   It will not draw an unread layer as an absence. `unread` is named.
 *   It will not show private anchors. `allPoints` excludes them, and this card
 *     never reads `privateAnchors` — the count of them is not shown either,
 *     because on a small trip a count is a location.
 *   It will not present an unattributable projection as current. A projection
 *     with no `sourceTripVersion` says so.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ActivityIndicator, StyleSheet } from 'react-native'; import { router } from 'expo-router';
import { Layers, CloudOff, AlertTriangle, MapPinOff } from 'lucide-react-native';

import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts';
import {
  fetchTripMapProjection, allPoints, unreadLayers, isAttributable, LAYER_LABEL,
  stagesNotDrawn, coarseStagePoints,
  type ProjectionRead,
} from './tripMapProjection.ts'; import { LayoverNotOnMap, LayoverOnMap } from './LayoverOnMap.tsx'; import { layoverRoute, ownLayovers } from './tripLayoverPoints.ts'; import { useTripLayoverPins } from './useTripLayoverPins.ts'; import { tr } from '../../../i18n/index.ts'; import { listed } from '../shared/tripWords.ts';

interface Props {
  tripId: string;
  load?: typeof fetchTripMapProjection; /** Test seam. */ openLayover?: (sessionId: string) => void;
}

export function TripMapLayersCard({ tripId, load = fetchTripMapProjection, openLayover = (id) => router.push(layoverRoute(id) as any) }: Props) {
  const [read, setRead] = useState<ProjectionRead | undefined>(undefined); const { layovers, notDrawn: layoversAway } = useTripLayoverPins(tripId, load); // TR425: the viewer's own; the server sends nobody else's. Asked for again when the page comes back to the front, for a layover may have been ended or started meanwhile. The first time the two reads are one request (shared/tripPanelRead.ts)

  const run = useCallback(async () => {
    setRead(undefined);
    try {
      setRead(await load(tripId));
    } catch (e: any) {
      setRead({ state: 'unavailable', detail: String(e?.message ?? tr('itinerary.unexpectedError')) });
    }
  }, [tripId, load]);

  useEffect(() => { void run(); }, [run]);

  if (read === undefined) {
    return (
      <View style={s.wrap} testID="trip-map-layers-loading">
        <ActivityIndicator size="small" color={color.signal} style={{ margin: space.lg }} />
      </View>
    );
  }

  if (read.state === 'off') return null;

  if (read.state === 'unavailable') {
    return (
      <View style={s.wrap} testID="trip-map-layers-unavailable">
        <View style={s.row}>
          <CloudOff size={14} color={color.mute} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>{tr('itinerary.mapLayersUnavailable')}</Text>
            <Text style={s.detail}>
              {tr('itinerary.weCouldntWorkOutWhatTripHas')}
            </Text>
          </View>
        </View>
      </View>
    );
  }

  const p = read.projection;
  // Private anchors are excluded by allPoints, and their COUNT is not shown
  // either — on a two-stop trip, "1 private location" is close to naming it.
  const shown = allPoints(p).length - ownLayovers(p).length + layovers.length;
  const missing = unreadLayers(p);
  // census-trips wave-5 follow-up: a stage with no known position is not drawn,
  // and a city-anchored one is drawn at its city's centre. Both are said here.
  const notDrawn = stagesNotDrawn(p) ?? [];
  const coarse = coarseStagePoints(p).length;

  // Read, and genuinely nothing to show, and nothing failed, and no stage left
  // off the map. The one honest blank.
  if (shown === 0 && missing.length === 0 && notDrawn.length === 0 && layoversAway.length === 0) return null;

  return (
    <View style={[s.wrap, missing.length > 0 && s.wrapWarn]} testID="trip-map-layers-card">
      <View style={s.row}>
        <Layers size={14} color={color.signal} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>
            {tr('itinerary.thingsTripsMap', { count: shown })}
          </Text>
          {!isAttributable(p) && (
            // A projection with no version cannot be compared with another, so
            // it cannot be said to be up to date.
            <Text style={s.detail} testID="map-layers-unattributable">
              {tr('itinerary.weCouldntConfirmWhichVersionTripReflects')}
            </Text>
          )}
        </View>
      </View>
      {layovers.map((l) => <LayoverOnMap key={l.sessionId} layover={l} open={openLayover} />)}{layoversAway.map((l) => <LayoverNotOnMap key={l.sessionId} title={l.title} />)}
      {coarse > 0 && (
        <View style={s.row} testID="trip-map-stages-coarse">
          <Layers size={14} color={color.mute} />
          <View style={{ flex: 1 }}>
            <Text style={s.detail}>
              {tr('itinerary.stagesDrawnTheirCitysCentreNotExact', { count: coarse })}
            </Text>
          </View>
        </View>
      )}

      {notDrawn.length > 0 && (
        // A stage whose anchor has no position is on the stage list and not on
        // the map. Without this line an absent pin reads as an absent stage.
        <View style={s.row} testID="trip-map-stages-not-drawn">
          <MapPinOff size={14} color={color.mute} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>
              {tr('itinerary.stagesNotMap', { count: notDrawn.length })}
            </Text>
            <Text style={s.detail}>
              {tr('itinerary.noPositionKnownTheirCityPlaceSo', { count: notDrawn.length })}
            </Text>
          </View>
        </View>
      )}

      {missing.length > 0 && (
        // The load-bearing line. Without it, a map missing its saved places
        // looks exactly like a trip with none saved.
        <View style={s.row} testID="trip-map-layers-unread">
          <AlertTriangle size={14} color={color.warn} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>{tr('itinerary.someLayersDidntLoad')}</Text>
            <Text style={s.detail}>
              {tr('itinerary.couldNotReadSoMapShowingLess', { missing: listed(missing.map((k) => LAYER_LABEL[k])) })
}
            </Text>
          </View>
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: {
    marginHorizontal: space.lg, marginTop: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, ...shadow.card,
    overflow: 'hidden', paddingVertical: space.sm,
  },
  wrapWarn: { borderColor: color.warn },
  row: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
    paddingHorizontal: space.lg, paddingVertical: space.sm,
  },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: 2 },
});
