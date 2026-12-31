/**
 * The quiet map under the radar: the dark style of the app, turned to north and held still, with the centre of the radar
 * in the middle of the picture. It is there for the streets only. Whatever goes wrong with it (no engine in this build,
 * no style, no tiles, a crash while it draws), the radar stands on ink instead.
 *
 * Metro gives the web `RadarMap.web.tsx`, which draws nothing.
 */
import React, { Component, useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { DARK_MAP_STYLE_URL, PORTAVA_DARK_MAP_STYLE } from '../../constants/mapStyle.ts';
import { MapCredit } from '../map/MapCredit.tsx';
import type { RadarMapProps } from './radarMapProps.ts';

const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
const { Map, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');

class Quietly extends Component<React.PropsWithChildren, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() { return this.state.failed ? null : this.props.children; }
}

function StillMap({ centre, zoom, width, height, onDrawn }: RadarMapProps & { onDrawn: () => void }) {
  const [style, setStyle] = useState<typeof PORTAVA_DARK_MAP_STYLE | string | null>(PORTAVA_DARK_MAP_STYLE);
  const [drawn, setDrawn] = useState(false);
  const shown = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!drawn) return;
    const fade = Animated.timing(shown, { toValue: 1, duration: 700, useNativeDriver: true, isInteraction: false });
    fade.start();
    return () => fade.stop();
  }, [drawn, shown]);
  if (!Map || !Camera || !style) return null;
  return (
    <Animated.View pointerEvents="none" style={[s.map, { width, height, opacity: shown }]}>
      <Map style={StyleSheet.absoluteFill} mapStyle={style} androidView="texture"
        logo={false} attribution={false} compass={false}
        dragPan={false} touchZoom={false} doubleTapZoom={false} doubleTapHoldZoom={false} touchRotate={false} touchPitch={false}
        onDidFinishRenderingMapFully={() => { setDrawn(true); onDrawn(); }}
        // The dark style of the app, then the plain dark one, then ink.
        onDidFailLoadingMap={() => setStyle(now => (now === PORTAVA_DARK_MAP_STYLE ? DARK_MAP_STYLE_URL : null))}>
        <Camera initialViewState={{ center: [centre.lng, centre.lat], zoom, bearing: 0, pitch: 0 }} />
      </Map>
    </Animated.View>
  );
}

export function RadarMap({ children, ...props }: RadarMapProps) {
  // The camera is only read when the map is made, so another picture is another map.
  const picture = [props.centre.lat.toFixed(5), props.centre.lng.toFixed(5), props.zoom.toFixed(3), props.width, props.height].join();
  const [drawn, setDrawn] = useState<string | null>(null);
  return (
    <>
      <Quietly key={picture}><StillMap {...props} onDrawn={() => setDrawn(picture)} /></Quietly>
      {children}
      {drawn === picture && <View style={s.credit}><MapCredit /></View>}
    </>
  );
}

const s = StyleSheet.create({
  map: { position: 'absolute', top: 0, left: 0, overflow: 'hidden' },
  credit: { position: 'absolute', right: 12, bottom: 4 },
});
