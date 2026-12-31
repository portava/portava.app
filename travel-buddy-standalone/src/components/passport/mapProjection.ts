/**
 * Where a pin stands on a drawn map: a flat projection that is fitted around the pins, and pins that lie on each other
 * moved apart. The places behind it are cities and countries, never a point where somebody was.
 */
export interface PlacedPin { key: string; lat: number; lng: number }
export interface DrawnPin { key: string; x: number; y: number }
type Point = readonly [lat: number, lng: number];

/** A map never looks closer than this, in degrees, or one city would fill the page with nothing. */
const LEAST_SPAN = 46;
/** A degree north is drawn longer than a degree east, about as wide as it is where most people live. */
const TALL = 1.28;

/** Nobody travels past these latitudes, so a map does not spend its room on them. */
const SOUTH = -62;
const NORTH = 84;

function spans(pins: PlacedPin[]) {
  const lats = pins.length ? pins.map(p => p.lat) : [-40, 65];
  const lngs = pins.length ? pins.map(p => p.lng) : [-120, 150];
  const west = Math.min(...lngs), east = Math.max(...lngs), south = Math.min(...lats), north = Math.max(...lats);
  return {
    middle: [(south + north) / 2, (west + east) / 2],
    wide: Math.max(LEAST_SPAN, east - west),
    tall: Math.max(LEAST_SPAN / 2, north - south) * TALL,
  };
}

/** The height a map needs at this width: low when it shows the whole world, taller when it looks at one part of it. */
export function mapHeight(pins: PlacedPin[], width: number, margin = 44): number {
  const world = (NORTH - SOUTH) * TALL * (Math.max(1, width - margin * 2) / spans(pins).wide);
  return Math.round(Math.max(230, Math.min(world + margin, width * 0.86, 420)));
}

/** Fits the pins into the box, and gives back the same projection for the dots behind them. */
export function drawMap(pins: PlacedPin[], width: number, height: number, margin = 44, apart = 44): { pins: DrawnPin[]; project: (point: Point) => { x: number; y: number } } {
  const { middle, wide, tall } = spans(pins);
  const inside = [Math.max(1, width - margin * 2), Math.max(1, height - margin * 2)];
  const scale = Math.min(inside[0] / wide, inside[1] / tall);
  const seen = height / (TALL * scale);
  const latitude = seen >= NORTH - SOUTH ? (NORTH + SOUTH) / 2 : Math.min(Math.max(middle[0], SOUTH + seen / 2), NORTH - seen / 2);
  const project = ([lat, lng]: Point) => ({
    x: width / 2 + (lng - middle[1]) * scale,
    y: height / 2 - (lat - latitude) * TALL * scale,
  });

  const drawn = pins.map(p => ({ key: p.key, ...project([p.lat, p.lng]) }));
  const hold = (value: number, limit: number) => Math.min(Math.max(value, margin / 2), Math.max(margin / 2, limit - margin / 2));
  for (let turn = 0; turn < 40; turn++) {
    let moved = false;
    for (let a = 0; a < drawn.length; a++) for (let b = a + 1; b < drawn.length; b++) {
      const dx = drawn[b].x - drawn[a].x, dy = drawn[b].y - drawn[a].y;
      const far = Math.hypot(dx, dy);
      if (far >= apart) continue;
      // Two pins on the same point part along a direction of their own, or they would never part.
      const way = far > 0.5 ? [dx / far, dy / far] : [Math.cos(b * 2.4), Math.sin(b * 2.4)];
      const push = (apart - far) / 2 + 0.5;
      drawn[a].x = hold(drawn[a].x - way[0] * push, width); drawn[a].y = hold(drawn[a].y - way[1] * push, height);
      drawn[b].x = hold(drawn[b].x + way[0] * push, width); drawn[b].y = hold(drawn[b].y + way[1] * push, height);
      moved = true;
    }
    if (!moved) break;
  }
  return { pins: drawn, project };
}
