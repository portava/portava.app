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
import { View, Text, ActivityIndicator, Pressable, StyleSheet } from 'react-native'; import { router } from 'expo-router';
import { Layers, CloudOff, AlertTriangle, MapPinOff, Plane } from 'lucide-react-native';

import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts';
import {
  fetchTripMapProjection, allPoints, unreadLayers, isAttributable, LAYER_LABEL,
  stagesNotDrawn, coarseStagePoints,
  type ProjectionRead,
} from './tripMapProjection.ts'; import { layoverRoute, layoversNotDrawn, ownLayovers, type TripLayoverPoint } from './tripLayoverPoints.ts';

interface Props {
  tripId: string;
  load?: typeof fetchTripMapProjection; /** Test seam. */ openLayover?: (sessionId: string) => void;
}

export function TripMapLayersCard({ tripId, load = fetchTripMapProjection, openLayover = (id) => router.push(layoverRoute(id) as any) }: Props) {
  const [read, setRead] = useState<ProjectionRead | undefined>(undefined);

  const run = useCallback(async () => {
    setRead(undefined);
    try {
      setRead(await load(tripId));
    } catch (e: any) {
      setRead({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') });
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
            <Text style={s.title}>Map layers unavailable</Text>
            <Text style={s.detail}>
              We couldn&apos;t work out what this trip has on the map.
            </Text>
          </View>
        </View>
      </View>
    );
  }

  const p = read.projection;
  // Private anchors are excluded by allPoints, and their COUNT is not shown
  // either — on a two-stop trip, "1 private location" is close to naming it.
  const shown = allPoints(p).length;
  const missing = unreadLayers(p);
  // census-trips wave-5 follow-up: a stage with no known position is not drawn,
  // and a city-anchored one is drawn at its city's centre. Both are said here.
  const notDrawn = stagesNotDrawn(p) ?? [];
  const coarse = coarseStagePoints(p).length; const layovers = ownLayovers(p), layoversAway = layoversNotDrawn(p); // TR425: the viewer's own; the server sends nobody else's

  // Read, and genuinely nothing to show, and nothing failed, and no stage left
  // off the map. The one honest blank.
  if (shown === 0 && missing.length === 0 && notDrawn.length === 0 && layoversAway.length === 0) return null;

  return (
    <View style={[s.wrap, missing.length > 0 && s.wrapWarn]} testID="trip-map-layers-card">
      <View style={s.row}>
        <Layers size={14} color={color.signal} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>
            {shown} thing{shown === 1 ? '' : 's'} on this trip&apos;s map
          </Text>
          {!isAttributable(p) && (
            // A projection with no version cannot be compared with another, so
            // it cannot be said to be up to date.
            <Text style={s.detail} testID="map-layers-unattributable">
              We couldn&apos;t confirm which version of the trip this reflects.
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
              {coarse} stage{coarse === 1 ? ' is' : 's are'} drawn at {coarse === 1 ? 'its' : 'their'} city&apos;s centre, not at an exact spot.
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
              {notDrawn.length} stage{notDrawn.length === 1 ? '' : 's'} not on the map
            </Text>
            <Text style={s.detail}>
              No position is known for {notDrawn.length === 1 ? 'its' : 'their'} city or place, so {notDrawn.length === 1 ? 'it is' : 'they are'} listed with the trip&apos;s stages but not drawn.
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
            <Text style={s.title}>Some layers didn&apos;t load</Text>
            <Text style={s.detail}>
              {missing.map((k) => LAYER_LABEL[k]).join(', ')} could not be read, so the map is
              showing less than this trip has.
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

/** The viewer's own layover, said as the marker on the trip's map says it, and with the same way in. */
function LayoverOnMap({ layover, open }: { layover: TripLayoverPoint; open: (sessionId: string) => void }) {
  return (
    <Pressable
      style={s.row} testID={`trip-map-layover-${layover.sessionId}`} onPress={() => open(layover.sessionId)}
      accessibilityRole="button" accessibilityLabel={`${layover.title}, on the map at its airport. Open layover`}
    >
      <Plane size={14} color={color.deep} />
      <View style={{ flex: 1 }}>
        <Text style={s.title}>{layover.title}</Text>
        <Text style={s.detail}>{layover.underWay ? 'Under way now. ' : ''}On the map at its airport.</Text>
      </View>
    </Pressable>
  );
}

/** A layover the map leaves out, because nobody knows where its airport is. An absent marker would read as no layover. */
function LayoverNotOnMap({ title }: { title: string }) {
  return (
    <View style={s.row} testID="trip-map-layover-not-drawn">
      <MapPinOff size={14} color={color.mute} />
      <View style={{ flex: 1 }}>
        <Text style={s.title}>{title} is not on the map</Text>
        <Text style={s.detail}>No position is known for its airport.</Text>
      </View>
    </View>
  );
}
