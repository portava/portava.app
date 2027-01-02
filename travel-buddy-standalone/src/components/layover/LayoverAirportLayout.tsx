import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { DiscoveryMapView } from '../discovery/DiscoveryMapView';
import { airportTopologyOf, airportTopologyCurrent, type AirportMapFeature } from '../../lib/layoverAirportGeometry.ts';
import { ChevronDown, ChevronUp, Circle, CircleDot } from 'lucide-react-native'; import { brand, corner } from '../../theme/brand.ts'; import { color } from '../../theme/tokens.ts'; import { lay, press } from './layoverKit.tsx'; import { spokenValue } from '../../lib/spokenValue.ts'; import { webState } from '../../lib/spokenOnWeb.ts';
const sdk: typeof import('@maplibre/maplibre-react-native') | null = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return null; } })();

export function LayoverAirportLayout({ geometry, nowMs, offline = false }: { geometry: unknown; nowMs: number; offline?: boolean }) {
  const value = useMemo(() => airportTopologyOf(geometry), [geometry]);
  const [open, setOpen] = useState(false), [selected, setSelected] = useState<AirportMapFeature | null>(null);
  const current = airportTopologyCurrent(value, nowMs);
  const first = value?.features.find(f => f.geometry.type === 'Point');
  if (!value?.available) return <Text style={lay.quiet}>There is no plan of this airport here.</Text>;
  const chosen = selected && value.features.find(f => f.id === selected.id);
  return <View style={styles.box} testID="layover-airport-layout">
    <Pressable onPress={() => setOpen(v => !v)} accessibilityRole="button" accessibilityLabel="Airport layout" accessibilityState={{ expanded: open }} {...webState({ expanded: open })} style={press(lay.second, lay.soft, styles.fold)}><Text style={lay.secondText}>Airport layout</Text>{open ? <ChevronUp size={22} strokeWidth={2.3} color={brand.ink} /> : <ChevronDown size={22} strokeWidth={2.3} color={brand.ink} />}</Pressable>
    {!current ? <Text style={lay.warn}>The saved airport layout has expired. Refresh before using its paths.</Text> : null}
    {open ? <>
      <Text style={lay.quiet}>{offline ? 'Saved published layout' : 'Published airport layout'} · version {value.topologyVersion}. Walking times are source estimates, not live checkpoint waits.</Text>
      {current && first?.geometry.type === 'Point' ? <View style={styles.map}><DiscoveryMapView places={[]} onSelectPlace={() => undefined} fallbackLat={first.geometry.coordinates[1]} fallbackLng={first.geometry.coordinates[0]} fallbackZoom={15}>
        <AirportLayoutLayer features={value.features} onSelect={setSelected} />
      </DiscoveryMapView></View> : null}
      {value.features.map(f => <Pressable key={f.id} accessibilityRole="button" accessibilityLabel={f.label} accessibilityState={{ selected: chosen?.id === f.id }} {...webState({ selected: chosen?.id === f.id })} accessibilityValue={spokenValue(f.minutes !== null && `${f.minutes} min`)} onPress={() => setSelected(f)} style={press(lay.head, styles.step)}>{chosen?.id === f.id ? <CircleDot size={22} strokeWidth={2.3} color={brand.ink} /> : <Circle size={22} strokeWidth={2} color="#85858D" />}<Text style={[current ? lay.lead : lay.quiet, styles.words]}>{f.label}{f.minutes === null ? '' : ` · ${f.minutes} min`}</Text></Pressable>)}
      {chosen ? <Text testID="layover-airport-layout-selection" style={lay.body}>{chosen.label} · {chosen.kind.replace('_', ' ')}{chosen.minutes === null ? ' · no walking time stated' : ` · ${chosen.minutes} min from the published source`}</Text> : null}
    </> : null}
  </View>;
}
const styles = StyleSheet.create({
  box: { gap: 10 }, fold: { justifyContent: 'space-between' }, step: { minHeight: 48 }, words: { flex: 1 },
  map: { height: 260, borderRadius: corner.card, overflow: 'hidden' },
});
function AirportLayoutLayer({ features, onSelect }: { features: AirportMapFeature[]; onSelect: (f: AirportMapFeature) => void }) {
  if (!sdk?.GeoJSONSource || !sdk.Layer) return null;
  const { GeoJSONSource, Layer } = sdk;
  const collection: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: features.map(f => ({ type: 'Feature', id: f.id, properties: { id: f.id, label: f.label, kind: f.kind }, geometry: f.geometry })) };
  return <GeoJSONSource id="layover-airport-topology" data={collection} onPress={event => { const id = event.nativeEvent.features[0]?.properties?.id; const feature = features.find(f => f.id === id); if (feature) onSelect(feature); }}>
    <Layer id="layover-airport-paths" type="line" filter={['==', ['geometry-type'], 'LineString']} paint={{ 'line-color': color.ink, 'line-width': 3 }} />
    <Layer id="layover-airport-points" type="circle" filter={['==', ['geometry-type'], 'Point']} paint={{ 'circle-color': color.ink, 'circle-radius': 6, 'circle-stroke-color': color.paper, 'circle-stroke-width': 2 }} />
    <Layer id="layover-airport-labels" type="symbol" filter={['==', ['geometry-type'], 'Point']} layout={{ 'text-field': ['get', 'label'], 'text-size': 12, 'text-offset': [0, 1.2], 'text-anchor': 'top' }} paint={{ 'text-color': color.ink, 'text-halo-color': color.paper, 'text-halo-width': 2 }} />
  </GeoJSONSource>;
}
