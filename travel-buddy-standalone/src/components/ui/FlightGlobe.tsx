import React, { memo } from 'react';
import Svg, { Circle, Defs, G, LinearGradient, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import { StyleSheet } from 'react-native';
import { brand } from '../../theme/brand.ts';

// Simplified coastlines around the visible hemisphere, in degrees longitude/latitude.
// Plot every point on a sphere so the coastlines and the graticule foreshorten together.
const coasts = [
  [-17,15,-13,27,-6,35,10,37,12,32,22,32,31,31,35,23,43,11,51,12,48,4,42,-2,39,-10,41,-17,35,-22,32,-29,26,-34,18,-35,12,-24,12,-17,9,-7,8,4,0,5,-8,4,-15,10],
  [43,-25,44,-17,50,-12,50,-18,46,-26],
  [-10,36,-9,44,-2,44,-5,49,8,54,10,58,15,54,26,58,21,60,31,60,35,67,40,66,43,69,52,68,59,70,72,72,70,65,76,73,90,73,100,79,110,74,132,73,148,71,156,63,162,61,155,51,143,56,138,49,131,42,127,39,130,35,125,34,124,40,118,39,122,31,120,25,110,20,106,20,109,11,105,9,101,14,100,6,104,1,100,2,97,10,91,22,85,21,80,16,78,7,74,10,68,23,59,26,55,26,49,30,51,24,57,23,58,19,51,16,44,12,39,21,35,28,36,36,28,36,27,41,35,42,40,41,42,45,35,46,30,45,28,41,24,40,23,36,20,40,14,45,13,43,18,39,15,38,10,44,4,43,1,41,-3,36],
  [5,58,6,62,12,66,20,70,31,71,30,66,25,61,19,60,15,56,12,57,12,60],
  [-6,50,-3,53,-7,58,-3,59,0,55,2,51],[-11,52,-10,55,-6,55,-6,51],
  [-25,63,-19,67,-13,66,-15,63],[-52,60,-64,67,-70,78,-50,83,-20,81,-24,72,-40,64],
  [79,9,82,8,81,5,79,6],[96,5,104,0,107,-6,103,-5],[108,1,116,7,119,1,116,-5,109,-3],
  [105,-6,115,-8,114,-9,106,-8],[121,19,124,17,122,12,120,15],
];

const rad = Math.PI / 180;
function project(lon: number, lat: number) {
  const a = (lon - 43) * rad, b = lat * rad, tilt = 24 * rad;
  const y = Math.sin(b), z = Math.cos(b) * Math.cos(a);
  if (y * Math.sin(tilt) + z * Math.cos(tilt) <= 0) return null;
  const u = Math.cos(b) * Math.sin(a), v = z * Math.sin(tilt) - y * Math.cos(tilt);
  return [(125 * u).toFixed(1), (125 * v).toFixed(1)].join(' ');
}

function onLand(lon: number, lat: number) {
  return coasts.some(ring => {
    let inside = false;
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const y0 = ring[i + 1], y1 = ring[j + 1];
      if ((y0 > lat) !== (y1 > lat) && lon < ring[i] + (ring[j] - ring[i]) * (lat - y0) / (y1 - y0)) inside = !inside;
    }
    return inside;
  });
}

// Batch thousands of points into a single native SVG path. No per-frame JS work.
function drawGlobe() {
  let dots = '', grid = '';
  for (let lat = -40; lat < 84; lat += 1.65) {
    const step = 1.65 / Math.cos(lat * rad);
    for (let lon = -74; lon < 164; lon += step) {
      const point = project(lon, lat);
      if (point && onLand(lon, lat)) dots += 'M' + point + 'h.05';
    }
  }
  for (let line = -180; line < 180; line += 20) {
    for (const parallel of [true, false]) {
      if (parallel && Math.abs(line) >= 90) continue;
      const limit = parallel ? 180 : 90;
      let pen = 'M';
      for (let t = -limit; t <= limit; t += 3) {
        const point = parallel ? project(t, line) : project(line, t);
        if (point) grid += pen + point;
        pen = point ? 'L' : 'M';
      }
    }
  }
  return { dots, grid };
}

let drawing: ReturnType<typeof drawGlobe> | undefined;
export const FlightGlobe = memo(function FlightGlobe({ compact }: { compact: boolean }) {
  const { dots, grid } = drawing ??= drawGlobe();
  return (
    <Svg width="100%" height="100%" viewBox="0 0 360 206" preserveAspectRatio="xMaxYMid slice"
      style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
      <Defs>
        <LinearGradient id="sunset" x1="0%" y1="0%" x2="98%" y2="42%">
          <Stop offset="0%" stopColor="#FFF5E9" />
          <Stop offset="41%" stopColor="#FFE1C5" />
          <Stop offset="70%" stopColor="#FFAB73" />
          <Stop offset="100%" stopColor={brand.orange} />
        </LinearGradient>
        <RadialGradient id="earth" cx="25%" cy="18%" rx="84%" ry="84%">
          <Stop offset="0%" stopColor="#FF7943" />
          <Stop offset="62%" stopColor="#FA4320" />
          <Stop offset="100%" stopColor="#BA2715" />
        </RadialGradient>
      </Defs>
      <Rect width={360} height={206} fill="url(#sunset)" />
      <G transform={compact ? 'translate(52 0)' : undefined}>
        <G transform="translate(323 169) rotate(17)">
          <Circle r={142} fill="none" stroke="#FFF" strokeOpacity={0.34} strokeWidth={0.65} />
          <Circle r={125} fill="url(#earth)" stroke="#FFF3D5" strokeWidth={1} />
          <Path d={grid} fill="none" stroke="#FFF4DF" strokeOpacity={0.32} strokeWidth={0.6} />
          <Path d={dots} fill="none" stroke="#FFF4DB" strokeWidth={1.95} strokeLinecap="round" />
        </G>
        <Path d="M185 209C168 149 202 70 295 31" fill="none" stroke="#FFF" strokeWidth={1.65} />
        <Path d="M295 31Q333 16 370 19" fill="none" stroke="#FFF" strokeWidth={1.4} strokeDasharray="3 5" />
        <G transform="translate(205 106)">
          <Circle r={10} fill="#FFF" fillOpacity={0.32} />
          <Circle r={5} fill={brand.orange} stroke="#FFF" strokeWidth={2.5} />
        </G>
        <Path transform="translate(291 33) rotate(-21)" fill={brand.ink}
          d="M21 0Q20-3 14-3L5-3 -6-17 -10-17 -5-3 -15-2 -19-7 -21-7 -20 0 -21 7 -19 7 -15 2 -5 3 -10 17 -6 17 5 3 14 3Q20 3 21 0Z" />
      </G>
    </Svg>
  );
});
