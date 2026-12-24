import React, { useEffect, useRef, useState } from 'react';
import { Platform, Text, View, UIManager } from 'react-native';
import Constants from 'expo-constants';
import type MapViewType from 'react-native-maps';
import { googleMapContent, type LayoverGoogleMapProps } from '../../lib/layoverGoogleMap.ts';
import { color, space, type as t } from '../../theme/tokens.ts'; import { formatSpan, tr } from '../../i18n/index.ts';
const maps: typeof import('react-native-maps') | null = (() => { try { return require('react-native-maps'); } catch { return null; } })();
const at = (p: [number, number]) => ({ latitude: p[1], longitude: p[0] });
function nativeMapAvailable(): boolean { try { return !!UIManager.getViewManagerConfig(Platform.OS === 'ios' ? 'AIRGoogleMap' : 'AIRMap'); } catch { return false; } }

export function LayoverGoogleRouteMap(props: LayoverGoogleMapProps) {
  const content = googleMapContent(props), map = useRef<MapViewType | null>(null);
  const [ready, setReady] = useState(false), [selected, setSelected] = useState<string | null>(null);
  const configured = Constants.expoConfig?.extra?.layoverGoogleMap?.[Platform.OS] === true;
  const coordinateKey = JSON.stringify(content?.lines.map(l => l.value.geometry.coordinates));
  useEffect(() => {
    if (!ready || !content || props.airport.lat === null || props.airport.lng === null) return;
    const coordinates = [{ latitude: props.airport.lat, longitude: props.airport.lng }, ...content.lines.flatMap(l => l.value.geometry.coordinates.map(at)), ...(content.coverage?.geometry.coordinates.flatMap(p => p.flatMap(r => r.map(at))) ?? [])];
    if (coordinates.length > 1) map.current?.fitToCoordinates(coordinates, { edgePadding: { top: 35, right: 35, bottom: 45, left: 35 }, animated: false });
  }, [ready, coordinateKey, content?.coverage?.expiresAt, props.airport.lat, props.airport.lng]);
  if (!content || (!content.lines.length && !content.coverage)) return <Text style={{ ...t.small, color: color.mute }}>{tr('layover.streetRouteGeometryUnavailableReturn')}</Text>;
  if (!configured || !nativeMapAvailable() || !maps?.default || props.airport.lat === null || props.airport.lng === null) return <Text testID="layover-google-map-unavailable" style={{ ...t.small, color: color.mute }}>{tr('layover.googleRouteMapUnavailableAppBuildReturn')}</Text>;
  const { default: MapView, Marker, Polyline, Polygon, PROVIDER_GOOGLE } = maps;
  return <View testID="layover-google-route-map" style={{ gap: space.sm }}>
    <Text style={{ ...t.bodyStrong, color: color.ink }}>{content.title ? tr('layover.routesFor', { title: content.title }) : tr('layover.walkingArea')}</Text>
    <View style={{ height: 260 }}><MapView ref={map} provider={PROVIDER_GOOGLE} style={{ flex: 1 }} initialRegion={{ latitude: props.airport.lat, longitude: props.airport.lng, latitudeDelta: 0.08, longitudeDelta: 0.08 }} onMapReady={() => setReady(true)} toolbarEnabled={false}>
      {content.coverage?.geometry.coordinates.map((polygon, i) => <Polygon key={`coverage:${i}`} coordinates={polygon[0]!.map(at)} holes={polygon.slice(1).map(ring => ring.map(at))} fillColor="rgba(46,125,91,0.15)" strokeColor={color.success} strokeWidth={1} tappable onPress={() => setSelected(tr('layover.walkingNetworkAreaReservedVisit', { span: formatSpan(content.coverage!.dwellMinutes, 'minute', 'short') }))} />)}
      {content.lines.map(line => <Polyline key={line.id} coordinates={line.value.geometry.coordinates.map(at)} strokeColor={line.direction === 'return' ? color.signal : color.deep} strokeWidth={4} tappable onPress={() => setSelected(line.label)} />)}
      <Marker coordinate={{ latitude: props.airport.lat, longitude: props.airport.lng }} title={tr('layover.airport', { iataCode: props.airport.iataCode })} description={tr('layover.returnDestination')} />
    </MapView></View>
    <Text style={{ ...t.small, color: color.mute }}>{tr('layover.googleMapsOrangeLineReturnsAirport', { value: content.planRoute ? tr('layover.blueLinesFollowReviewedStopOrder') : content.multiStop ? tr('layover.betweenStopNavigationNotShown') : tr('layover.blueLineOutwardRoute') })}</Text>
    {content.coverage ? <Text style={{ ...t.small, color: color.mute }}>{tr('layover.walkingNetworkEstimateOnlyVisitReturn', { span: formatSpan(content.coverage.dwellMinutes, 'minute', 'short'), span2: formatSpan(content.coverage.uncertaintyMinutes, 'minute', 'short') })}</Text> : null}
    {selected ? <Text style={{ ...t.small, color: color.ink }}>{selected}</Text> : null}
  </View>;
}
