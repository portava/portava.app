/** Under the map of the plan: the viewer's own layovers in words, because their airport is usually out of its sight. */
import React from 'react';
import { StyleSheet, View } from 'react-native';

import { LayoverNotOnMap, LayoverOnMap, LayoverUnread } from '../../features/trips/map/LayoverOnMap.tsx';
import type { PlanMapLayovers } from '../../features/trips/map/usePlanMapLayovers.ts';
import { color, radius } from '../../theme/tokens.ts';

/** `drawn` is false on the web, where there is no map to look at. */
export function PlanMapLayoverLines({ own, open, drawn = true }: { own: Omit<PlanMapLayovers, 'stops'>; open: (sessionId: string) => void; drawn?: boolean }) {
  if (!own.any) return null;
  return (
    <View style={s.lines} testID="plan-map-layovers">
      {own.layovers.map((l) => <LayoverOnMap key={l.sessionId} layover={l} open={open} drawn={drawn} />)}
      {own.notDrawn.map((l) => <LayoverNotOnMap key={l.sessionId} title={l.title} />)}
      {own.unread ? <LayoverUnread retry={() => { void own.refresh(); }} /> : null}
    </View>
  );
}

const s = StyleSheet.create({
  lines: { backgroundColor: '#fff', borderRadius: radius.md, borderWidth: 1, borderColor: color.haze },
});
