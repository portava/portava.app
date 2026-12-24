/**
 * What stands where at the bottom of the full map, counted in points from the bottom edge of the screen.
 *
 * From below: the "Ask Compass" bar, the card of nearby places, the shelf (everything that comes and goes: a Live Pulse
 * card, "N more nearby", the Time Machine, the buttons for a chosen pin …), the zoom buttons. Each stands on what the
 * one below it really takes. They used to hang at fixed distances of their own, and the card covered the bar, so that
 * nobody could ask, and covered most of what is on the shelf now.
 */
import type { PreviewDetent } from '../../stores/mapStore.tsx';

/** The room between two parts. */
const GAP = 8;
/** At the very bottom the map says how many places it shows (DiscoveryMapView's status row: 26 high, 20 above the edge). */
export const MAP_STATUS_ROOM = 48;
/** The card's strip, and the cards below it (MapCarousel's PEEK_HEIGHT and CARD_AREA_HEIGHT). */
export const CARD_STRIP_HEIGHT = 52;
export const CARD_CARDS_HEIGHT = 200;
/** MapFloatingControls: two joined buttons and a single one, 44 each, their gap and their hairlines. */
export const ZOOM_BUTTONS_HEIGHT = 146;

export function cardHeight(detent: PreviewDetent, windowHeight: number): number {
  if (detent === 'collapsed') return CARD_STRIP_HEIGHT;
  if (detent === 'full') return Math.round(windowHeight * 0.72);
  return CARD_STRIP_HEIGHT + CARD_CARDS_HEIGHT;
}

export interface MapBottom {
  /** Where the card of nearby places begins, and how tall it may become below the controls at the top. */
  card: number;
  cardMax: number;
  /** Where the shelf begins; null while the card is pulled all the way up and takes its place. */
  shelf: number | null;
  /** Where the zoom buttons begin; null where they would lie on the controls at the top. Two fingers zoom as well. */
  zoom: number | null;
}

export function mapBottomLayout({ windowHeight, safeBottom, controlsBottom, buttonsBottom, bar, detent, shelfHeight }: {
  windowHeight: number;
  safeBottom: number;
  /** From the top of the screen: the end of the header with its controls, and of the lowest button at the right. */
  controlsBottom: number;
  buttonsBottom: number;
  /** The measured height of the "Ask Compass" bar with the safe area below it; 0 without a bar. */
  bar: number;
  detent: PreviewDetent;
  /** The measured height of the shelf; 0 while nothing stands on it. */
  shelfHeight: number;
}): MapBottom {
  const card = Math.max(safeBottom + 2 * GAP, MAP_STATUS_ROOM, bar > 0 ? bar + GAP : 0);
  const cardMax = Math.max(CARD_STRIP_HEIGHT, windowHeight - controlsBottom - GAP - card);
  if (detent === 'full') return { card, cardMax, shelf: null, zoom: null };
  const shelf = card + Math.min(cardHeight(detent, windowHeight), cardMax) + GAP;
  const zoom = shelfHeight > 0 ? shelf + shelfHeight + GAP : shelf;
  return { card, cardMax, shelf, zoom: windowHeight - zoom - ZOOM_BUTTONS_HEIGHT >= buttonsBottom ? zoom : null };
}
