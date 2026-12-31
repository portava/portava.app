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
/** At the very bottom the map has its line of numbers (26 high, 20 above the edge) and its "Center map on my location" button (44 high, 14 above the edge). */
export const MAP_STATUS_ROOM = 60;
/** The card's strip, and the cards below it (MapCarousel's PEEK_HEIGHT and CARD_AREA_HEIGHT). */
export const CARD_STRIP_HEIGHT = 52;
export const CARD_CARDS_HEIGHT = 200;
/** MapFloatingControls: three buttons of 44 and the two gaps between them. */
export const ZOOM_BUTTONS_HEIGHT = 148;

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
  /** How tall the shelf may become before it goes under the controls at the top. It never crosses the lines below them,
   *  and above the open card it also leaves the buttons at the right alone: one tap folds the card and makes room. */
  shelfRoom: number;
  /** Where the zoom buttons begin; null where they would lie on the controls at the top. Two fingers zoom as well. */
  zoom: number | null;
}

export function mapBottomLayout({ windowHeight, safeBottom, controlsBottom, buttonsBottom, noticesBottom, bar, detent, shelfHeight }: {
  windowHeight: number;
  safeBottom: number;
  /** From the top of the screen: the end of the header with its controls, and of the lowest button at the right. */
  controlsBottom: number;
  buttonsBottom: number;
  /** The end of the row All / Picks / Venues below the controls, and of the lines below it that say what is missing. Both stand
   *  beside those buttons. */
  noticesBottom: number;
  /** The measured height of the "Ask Compass" bar with the safe area below it; 0 without a bar. */
  bar: number;
  detent: PreviewDetent;
  /** The measured height of the shelf; 0 while nothing stands on it. */
  shelfHeight: number;
}): MapBottom {
  const card = Math.max(safeBottom + 2 * GAP, MAP_STATUS_ROOM, bar > 0 ? bar + GAP : 0);
  const cardMax = Math.max(CARD_STRIP_HEIGHT, windowHeight - controlsBottom - GAP - card);
  if (detent === 'full') return { card, cardMax, shelf: null, shelfRoom: 0, zoom: null };
  const shelf = card + Math.min(cardHeight(detent, windowHeight), cardMax) + GAP;
  const top = detent === 'collapsed' ? noticesBottom : Math.max(noticesBottom, buttonsBottom);
  const zoom = shelfHeight > 0 ? shelf + shelfHeight + GAP : shelf;
  return { card, cardMax, shelf, shelfRoom: Math.max(0, windowHeight - top - GAP - shelf), zoom: windowHeight - zoom - ZOOM_BUTTONS_HEIGHT >= buttonsBottom ? zoom : null };
}

/** Heights of the Time Machine, of a Live Pulse card and of the row for a chosen pin before they were measured for the first time. */
export const PIN_ACTIONS_HEIGHT = 64;
export const TIME_MACHINE_HEIGHT = 149;
export const LIVE_PULSE_HEIGHT = 128;

/**
 * Which parts of the shelf are shown. The buttons always stay; without room for all, the Time Machine goes first and then
 * the Live Pulse card. A part keeps its last measured height while it is not shown, so that the same room gives the same
 * answer every time and nothing flickers.
 */
export function shelfParts({ room, chips, pinActions = null, timeMachine, livePulse }: {
  room: number;
  /** The height of the row of buttons; 0 when it is empty. */
  chips: number;
  /** The height of the row for a chosen pin; null without one. */
  pinActions?: number | null;
  /** The heights of the two cards; null for a card that has nothing to show. */
  timeMachine: number | null;
  livePulse: number | null;
}): { timeMachine: boolean; livePulse: boolean } {
  const pulse = livePulse === null ? 0 : GAP + livePulse, machine = timeMachine === null ? 0 : GAP + timeMachine;
  const buttons = chips + (pinActions === null ? 0 : GAP + pinActions);
  if (buttons + machine + pulse <= room) return { timeMachine: timeMachine !== null, livePulse: livePulse !== null };
  return { timeMachine: false, livePulse: livePulse !== null && buttons + pulse <= room };
}
