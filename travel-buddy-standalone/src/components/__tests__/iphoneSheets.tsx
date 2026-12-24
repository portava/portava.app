/**
 * Stands in for React Native's Modal and does with sheets what an iPhone does. Measured in the finished
 * app on iOS 27.0; the usual stand-in shows every sheet at once and hides all of this.
 *
 *  - A sheet takes about half a second to come in, and as long to leave.
 *  - Asked for while another one leaves, it waits for its turn.
 *  - Asked for while another one comes in, or is open beside it, it is refused, and React Native never asks again.
 *    One that lies inside an open sheet comes up on top of it.
 *  - Taken away while it comes in, it comes in first and then leaves.
 *  - Taken away while it waits, it comes up all the same: empty, unseen and over everything. No touch gets
 *    through any more, and no other sheet comes up, until the app is started again. That is `phone.frozen`.
 *
 * What is drawn in a sheet that is not on the screen is hidden from the queries. To use it:
 *   jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('<this file>').IphoneModal }));
 */
import React, { createContext, useContext, useLayoutEffect, useReducer, useRef } from 'react';
import { View, type ModalProps } from 'react-native';

export const MOVE_MS = 520;

/** Where sheets come up, one at a time: over the page, or over the sheet they lie in. */
interface Place { up: Sheet | null; next: Sheet | null }
interface Sheet {
  state: 'waits' | 'comes' | 'open' | 'leaves' | 'refused' | 'gone';
  unwanted: boolean;
  over: Place;
  onShown: () => void;
  onGone: () => void;
  redraw: () => void;
}

const newPlace = (): Place => ({ up: null, next: null });
export const phone = {
  page: newPlace(),
  frozen: false,
  /** Another app's sheet, or a system one, is in the way of the next one. */
  refuseNext: false,
  reset() { phone.page = newPlace(); phone.frozen = false; phone.refuseNext = false; },
};

const become = (sheet: Sheet, state: Sheet['state']) => { sheet.state = state; sheet.redraw(); };

function comeIn(sheet: Sheet) {
  sheet.over.up = sheet;
  become(sheet, 'comes');
  setTimeout(() => {
    become(sheet, 'open');
    sheet.onShown();
    if (sheet.unwanted) leave(sheet);
  }, MOVE_MS);
}

function leave(sheet: Sheet) {
  become(sheet, 'leaves');
  setTimeout(() => {
    const { over } = sheet, next = over.next;
    over.up = over.next = null;
    become(sheet, 'gone');
    sheet.onGone();
    if (!next) return;
    if (!next.unwanted) { comeIn(next); return; }
    over.up = next;
    phone.frozen = true;
  }, MOVE_MS);
}

function ask(sheet: Sheet) {
  const { over } = sheet, refused = phone.frozen || phone.refuseNext;
  phone.refuseNext = false;
  if (refused) become(sheet, 'refused');
  else if (!over.up) comeIn(sheet);
  else if (over.up.state === 'leaves' && !over.next) { over.next = sheet; become(sheet, 'waits'); }
  else become(sheet, 'refused');
}

function takeAway(sheet: Sheet) {
  sheet.unwanted = true;
  if (sheet.state === 'open') leave(sheet);
  else if (sheet.state === 'waits' || sheet.state === 'refused') sheet.onGone();
}

const Over = createContext<Place | null>(null);

export function IphoneModal({ visible = true, children, onShow, onDismiss }: ModalProps) {
  const over = useContext(Over);
  const inside = useRef(newPlace()).current;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const sheet = useRef<Sheet | null>(null);
  const mounted = useRef(true);
  const tell = useRef({ onShow, onDismiss });
  useLayoutEffect(() => { tell.current = { onShow, onDismiss }; });
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    if (!visible) return;
    const mine: Sheet = {
      state: 'gone', unwanted: false, over: over ?? phone.page,
      onShown: () => { if (mounted.current) tell.current.onShow?.({} as never); },
      onGone: () => { if (mounted.current) tell.current.onDismiss?.(); },
      redraw: () => { if (mounted.current) redraw(); },
    };
    sheet.current = mine;
    ask(mine);
    return () => takeAway(mine);
  }, [visible, over]);
  const state = sheet.current?.state ?? 'gone';
  const onScreen = state === 'comes' || state === 'open' || state === 'leaves';
  if (!visible && !onScreen) return null;
  return <Over.Provider value={inside}><View style={{ display: onScreen ? 'flex' : 'none' }}>{children}</View></Over.Provider>;
}
