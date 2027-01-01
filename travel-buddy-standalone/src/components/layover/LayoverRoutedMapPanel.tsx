import React, { useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Polyline } from 'react-native-svg';
import { brand } from '../../theme/brand.ts'; import { color } from '../../theme/tokens.ts'; import { lay, Notice } from './layoverKit.tsx';
import { projectRoutedPoint, routedMapState, routingTermsExist, type RoutedMapData, type RoutedReturnContract } from '../../lib/layoverRoutedMap.ts';
import type { AbortReturnRoute } from '../../services/layover.ts';
import { fmtClock, legMinutesWords, travelModeWords } from './layoverFormat.ts';

const SIZE = 240;
export function LayoverRoutedMapPanel({ data, currentSnapshotId, selectedRecommendationIds = [], timezone, nowMs, offline = false, budgetActive = false, abortRoute }: {
  data: RoutedMapData | null; currentSnapshotId?: string | null; selectedRecommendationIds?: readonly string[];
  timezone: string; nowMs: number; offline?: boolean; budgetActive?: boolean; abortRoute?: AbortReturnRoute | null;
}) {
  const state = routedMapState(data, currentSnapshotId, nowMs);
  const envelope = data?.envelope;
  // Hold the geographic scale for this airport. Fresh server answers replace the outline at the same scale.
  const scaleRef = useRef<{ centre: string; value: number } | null>(null);
  const centreKey = envelope ? `${envelope.centre.lat},${envelope.centre.lng}` : '';
  if (envelope && scaleRef.current?.centre !== centreKey) scaleRef.current = { centre: centreKey, value: Math.max(20, (envelope.outerBound?.radiusMetres ?? Math.max(1000, ...envelope.members.map(m => m.distanceMetres))) / 110) };
  const scale = scaleRef.current?.value ?? 100;
  const draw = !!envelope && envelope.displayPolicy !== 'google_map_only' && (state === 'current' || state === 'stale') && !!data?.snapshotId && !budgetActive;
  const projection = (p: { lat: number; lng: number }) => projectRoutedPoint(p, envelope!.centre, scale, SIZE);
  const outline = draw ? [...envelope.polygon, ...(envelope.polygon.length > 2 ? [envelope.polygon[0]!] : [])].map(p => { const at = projection(p); return `${at.x},${at.y}`; }).join(' ') : '';
  const selected = [...selectedRecommendationIds].reverse().map(id => data?.cards.find(c => c.id === id)).find(Boolean);
  const route = !budgetActive && state !== 'superseded' && data?.snapshotId && selected && routingTermsExist(selected.routing) ? selected.routing.returnContract : null;
  const missingSectors = envelope?.sectors.filter(s => !s.measured).length ?? 0;
  return <View style={lay.panel} testID="layover-routed-map-panel">
    <Text style={styles.heading}>Measured route area</Text>{envelope?.displayPolicy === 'google_map_only' ? <Text style={styles.note}>The route is drawn on the Google map above when there is one.</Text> : null}
    {offline ? <Notice alarm>OFFLINE: saved routes and deadlines. Conditions may have changed.</Notice> : null}
    {state === 'stale' ? <Notice alarm>OUT OF DATE: these routes have expired. Refresh before you rely on their times.</Notice> : null}
    {state === 'superseded' ? <Notice>The plan has changed. Refresh to see routes for the current plan.</Notice> : null}
    {budgetActive ? <Text style={styles.note}>This area was not measured for the time you chose. How well each stop below fits is what Rumazi worked out for it.</Text>
      : state === 'unavailable' ? <Text style={styles.note}>This area could not be measured right now.</Text> : null}
    {draw ? <>
      <Svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} accessible accessibilityRole="image" accessibilityLabel="Measured points around the airport. Nothing is confirmed for what lies between them">
        {envelope.outerBound ? <Circle cx={SIZE / 2} cy={SIZE / 2} r={envelope.outerBound.radiusMetres / scale} stroke={color.faint} strokeDasharray="2 5" fill="none" testID="layover-routed-outer-bound" /> : null}
        <Line x1={SIZE / 2} y1={6} x2={SIZE / 2} y2={SIZE - 6} stroke="#DFE0E5" />
        <Line x1={6} y1={SIZE / 2} x2={SIZE - 6} y2={SIZE / 2} stroke="#DFE0E5" />
        <Polyline points={outline} stroke={state === 'stale' ? color.mute : brand.ink} strokeWidth={2} strokeDasharray="5 4" fill="none" testID="layover-routed-outline" />
        <Circle cx={SIZE / 2} cy={SIZE / 2} r={5} fill={color.ink} />
        {envelope.members.map(m => { const at = projection(m.point); return <Circle key={m.key} cx={at.x} cy={at.y} r={5} fill={state === 'stale' ? color.mute : m.band === 'SAFE' ? color.success : color.warn} testID={`layover-routed-point-${m.band}-${m.key}`} />; })}
        {envelope.excluded.map(m => { const at = projection(m.point); return <Circle key={m.key} cx={at.x} cy={at.y} r={5} stroke={m.band === 'BLOCKED' ? color.warn : color.mute} strokeWidth={2} fill="none" testID={`layover-routed-point-${m.band}-${m.key}`} />; })}
      </Svg>
      <Text style={styles.note}>North is up, and the airport is in the middle. The picture is about {Math.max(1, Math.round((scale * SIZE) / 1000))} km wide.</Text>
      <Text style={styles.note}>{state === 'stale' ? '' : 'Green points fit into your time, and orange ones only just. '}This is only about the measured points. Nothing is confirmed for what lies between them.{missingSectors === 0 ? '' : missingSectors === 1 ? ' On one side of the airport nothing was measured.' : ` On ${missingSectors} sides of the airport nothing was measured.`}</Text>
      {envelope.outerBound ? <Text style={styles.note}>Dotted circle: nothing outside it can be reached in time. Being inside it does not mean that there is a route.</Text> : null}
      {envelope.excluded.map(m => <Text key={m.key} style={styles.warning} testID={`layover-routed-exclusion-${m.key}`}>{m.band === 'BLOCKED' ? 'Unavailable' : 'Unmeasured'}: {m.reason ?? 'The route could not be measured right now.'}</Text>)}
    </> : null}
    {abortRoute ? <RoutedReturnItinerary contract={{ hardReturnBy: abortRoute.hardReturnBy, leaveBy: abortRoute.leaveBy, route: abortRoute }} timezone={timezone} expiresAt={abortRoute.expiresAt} nowMs={nowMs} late={!abortRoute.canMeetDeadline} />
      : route ? <RoutedReturnItinerary contract={route} timezone={timezone} expiresAt={selected!.routing.expiresAt} nowMs={nowMs} />
        : <Text style={styles.note} testID="layover-routed-return-unavailable">Return route could not be measured right now{envelope && state !== 'superseded' ? `. Be at the airport by ${fmtClock(envelope.hardReturnBy, timezone)}` : ''}.</Text>}
  </View>;
}

export function RoutedReturnItinerary({ contract, timezone, expiresAt, nowMs, late = false }: {
  contract: { hardReturnBy: string; leaveBy: string; route: Pick<RoutedReturnContract['route'], 'mode' | 'minutes' | 'conservativeMinutes' | 'departAt' | 'conveyances'> }; timezone: string; expiresAt: string | null; nowMs: number; late?: boolean;
}) {
  const route = contract.route;
  const stale = !expiresAt || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= nowMs;
  return <View style={styles.returnBox} testID="layover-routed-return-itinerary">
    <Text style={styles.heading}>Return to the airport</Text>
    <Text style={styles.note}>Allow {route.conservativeMinutes} min for the return ({route.minutes} min measured).</Text>
    <Text style={lay.lead}>Leave by {fmtClock(contract.leaveBy, timezone)} · airport by {fmtClock(contract.hardReturnBy, timezone)}.</Text>
    <Text style={styles.note}>Route if you leave at {fmtClock(route.departAt, timezone)}: {route.conveyances.map(l => `${travelModeWords(l.mode)} ${legMinutesWords(l)}`).join(', then ') || `${travelModeWords(route.mode)} ${route.minutes} min`}, then the airport.</Text>
    {stale ? <Notice alarm>The times of this way back are out of date. This is the last saved route.</Notice> : null}
    {late ? <Notice alarm>This route does not meet the return deadline.</Notice> : null}
  </View>;
}
const styles = StyleSheet.create({
  heading: { ...lay.title, flex: undefined },
  note: lay.body, warning: lay.warn,
  returnBox: { ...lay.inset, gap: 8, marginTop: 4 },
});
