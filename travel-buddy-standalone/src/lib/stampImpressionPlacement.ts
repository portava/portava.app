/**
 * stampImpressionPlacement — where a stamp mark lands inside the item it belongs to.
 *
 * The stamp used to fly to a fixed point of the WINDOW (half its width, 42% or
 * 50% of its height), whichever item was pressed, so it could land on another
 * card or on an unrelated control. A mark now belongs to one item and is placed
 * in that item's own coordinates:
 *
 *   - a touch point is used as it is, and moved only as far as is needed to
 *     keep the whole mark inside the item;
 *   - an axis nobody measured lands on the middle of that axis (in place);
 *   - an item that is not laid out yet also lands in the middle: its overlay is
 *     centred by layout, so no screen position is ever guessed.
 *
 * Pure, so the rule can be tested without a renderer.
 */

/** A point in the overlay's own coordinates. A missing axis means "the middle". */
export interface ImpressionPoint {
  x?: number | null;
  y?: number | null;
}

export interface ImpressionSize {
  width: number;
  height: number;
}

export interface ImpressionPlacement {
  /** Offset of the mark's centre from the overlay's centre. */
  dx: number;
  dy: number;
  /** Centre of the mark in the overlay's coordinates; null while the overlay has no measured size. */
  x: number | null;
  y: number | null;
  /** True when the touch point had to be moved to keep the mark inside the item. */
  clamped: boolean;
  /** True when no touch point was used on at least one axis. */
  inPlace: boolean;
}

/** Space kept between the mark and the edge of the item. */
export const IMPRESSION_EDGE = 8;

const usable = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

function alongAxis(length: number, mark: number, at: number | null | undefined, edge: number) {
  const middle = length / 2;
  if (!usable(at)) return { centre: middle, clamped: false, inPlace: true };
  const low = mark / 2 + edge;
  const high = length - mark / 2 - edge;
  // An item too small to hold the mark with its edge: the middle is the only place that is not worse on one side.
  if (low > high) return { centre: middle, clamped: at !== middle, inPlace: false };
  const centre = Math.min(high, Math.max(low, at));
  return { centre, clamped: centre !== at, inPlace: false };
}

export function placeImpression(
  bounds: ImpressionSize | null | undefined,
  point: ImpressionPoint | null | undefined,
  mark: ImpressionSize,
  edge: number = IMPRESSION_EDGE,
): ImpressionPlacement {
  if (!bounds || !usable(bounds.width) || !usable(bounds.height) || bounds.width <= 0 || bounds.height <= 0) {
    return { dx: 0, dy: 0, x: null, y: null, clamped: false, inPlace: true };
  }
  const h = alongAxis(bounds.width, mark.width, point?.x, edge);
  const v = alongAxis(bounds.height, mark.height, point?.y, edge);
  return {
    dx: h.centre - bounds.width / 2,
    dy: v.centre - bounds.height / 2,
    x: h.centre,
    y: v.centre,
    clamped: h.clamped || v.clamped,
    inPlace: h.inPlace || v.inPlace,
  };
}

/** What a press or a tap says about where the finger was. */
export interface TapPoint {
  /** In the coordinates of the root view (native) or the document (web). */
  pageX?: number | null;
  pageY?: number | null;
  /** On the web: relative to the pressed element itself. On native: relative to whichever child was hit, so not used there. */
  locationX?: number | null;
  locationY?: number | null;
}

/**
 * The touch point in the coordinates of the item whose top-left corner is at
 * (`originX`, `originY`) in the same space as the tap's page coordinates.
 * Null when either side is unreadable, so the caller lands the mark in place.
 */
export function pointInside(
  tap: TapPoint | null | undefined,
  originX: number | null | undefined,
  originY: number | null | undefined,
): ImpressionPoint | null {
  if (!tap || !usable(tap.pageX) || !usable(tap.pageY) || !usable(originX) || !usable(originY)) return null;
  return { x: tap.pageX - originX, y: tap.pageY - originY };
}
