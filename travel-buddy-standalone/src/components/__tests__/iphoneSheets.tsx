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
 *  - The same happens when a sheet is closed while another one lies open inside it: iOS closes that one instead,
 *    also when both are closed in one step. It goes well when the inner one is no longer drawn, or left first.
 *
 * What is drawn in a sheet that is not on the screen is hidden from the queries. To use it:
 *   jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('<this file>').IphoneModal }));
 *
 * IphoneLayer stands in for FullWindowOverlay in the same way. It lies above every sheet and page at once, but in
 * the window that was in front when something was last added to it: that of an alert, or none while the app is away.
 *   jest.mock('react-native-screens', () => ({ ...jest.requireActual('react-native-screens'), FullWindowOverlay: require('<this file>').IphoneLayer }));
 */
import React, { createContext, useContext, useLayoutEffect, useReducer, useRef } from 'react';
import { View, type ModalProps } from 'react-native';
import { jest } from '@jest/globals';
import { act } from '@testing-library/react-native';

export const MOVE_MS = 520;

/** Lets time pass on jest's fake clock, in small steps: React draws only when an `act` ends, and the phone looks at what is drawn. */
export const wait = async (ms: number) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await jest.advanceTimersByTimeAsync(Math.min(left, 20)); }); };

/** Where sheets come up, one at a time: over the page, or over the sheet they lie in. */
interface Place { sheet: Sheet | null; up: Sheet | null; next: Sheet | null }
interface Sheet {
  state: 'asked' | 'waits' | 'comes' | 'open' | 'leaves' | 'refused' | 'gone';
  unwanted: boolean;
  /** It is no longer drawn at all, and not only closed. */
  removed: boolean;
  over: Place;
  inside: Place;
  /** Sheets inside it that were asked for while it was coming in. */
  early: Sheet[];
  /** Goes on once it has left. */
  after: (() => void) | null;
  onShown: () => void;
  onGone: () => void;
  onBack: () => void;
  redraw: () => void;
}

interface Window { there: boolean }
const appWindow: Window = { there: true };
const layers = new Set<{ in: Window | null; redraw: () => void }>();

const newPlace = (): Place => ({ sheet: null, up: null, next: null });
export const phone = {
  page: newPlace(),
  frozen: false,
  /** Another app's sheet, or a system one, is in the way of the next one. */
  refuseNext: false,
  /** The window in front. */
  front: appWindow as Window | null,
  goAway() { phone.front = null; },
  comeBack() { phone.front = appWindow; },
  /** Opens an alert, in a window of its own that goes with it. */
  alert() {
    const own: Window = { there: true };
    phone.front = own;
    return {
      close() { own.there = false; phone.front = appWindow; layers.forEach(layer => layer.redraw()); },
      covered: () => [...layers].some(layer => layer.in === own),
    };
  },
  /** Android's back button: the sheet on top gets it. */
  back() {
    let top = phone.page.up;
    while (top?.inside.up) top = top.inside.up;
    top?.onBack();
  },
  reset() { phone.page = newPlace(); phone.frozen = false; phone.refuseNext = false; phone.front = appWindow; asked = []; ended = []; },
};

const become = (sheet: Sheet, state: Sheet['state']) => { sheet.state = state; sheet.redraw(); };

function comeIn(sheet: Sheet) {
  sheet.over.up = sheet;
  become(sheet, 'comes');
  setTimeout(() => {
    become(sheet, 'open');
    sheet.onShown();
    if (sheet.unwanted) leave(sheet);
    else sheet.early.splice(0).forEach(ask);
  }, MOVE_MS);
}

function leave(sheet: Sheet) {
  become(sheet, 'leaves');
  setTimeout(() => {
    const { over } = sheet, next = over.next;
    over.up = over.next = null;
    become(sheet, 'gone');
    sheet.onGone();
    sheet.after?.();
    if (!next) return;
    if (!next.unwanted) { comeIn(next); return; }
    over.up = next;
    phone.frozen = true;
  }, MOVE_MS);
}

function ask(sheet: Sheet) {
  if (sheet.unwanted) return;
  const { over } = sheet, refused = phone.frozen || phone.refuseNext;
  if (over.sheet?.state === 'comes') { over.sheet.early.push(sheet); return; }
  phone.refuseNext = false;
  if (refused || (over.sheet && over.sheet.state !== 'open')) become(sheet, 'refused');
  else if (!over.up) comeIn(sheet);
  else if (over.up.state === 'leaves' && !over.next) { over.next = sheet; become(sheet, 'waits'); }
  else become(sheet, 'refused');
}

function takeAway(sheet: Sheet) {
  sheet.unwanted = true;
  const inner = sheet.inside.up;
  if (inner && (inner.state === 'comes' || inner.state === 'open')) phone.frozen = true;
  else if (sheet.state === 'open' && inner?.state === 'leaves') { become(sheet, 'leaves'); inner.after = () => leave(sheet); }
  else if (sheet.state === 'open') leave(sheet);
  else if (sheet.state !== 'comes') sheet.onGone();
}

// What React changes in one step reaches iOS together: what is no longer drawn (from the inside out), then what is
// closed (from the outside in), and last what is asked for.
let asked: Sheet[] = [];
let ended: Sheet[] = [];
let planned = false;
const depth = ({ over }: Sheet): number => (over.sheet ? depth(over.sheet) + 1 : 0);
function settle() {
  const going = ended, coming = asked;
  ended = []; asked = []; planned = false;
  going.filter(s => s.removed).sort((a, b) => depth(b) - depth(a)).forEach(takeAway);
  going.filter(s => !s.removed).sort((a, b) => depth(a) - depth(b)).forEach(takeAway);
  coming.sort((a, b) => depth(a) - depth(b)).forEach(ask);
}
function tellPhone(list: Sheet[], sheet: Sheet) {
  list.push(sheet);
  if (planned) return;
  planned = true;
  void Promise.resolve().then(settle);
}

const Over = createContext<Place | null>(null);

export function IphoneModal({ visible = true, children, onShow, onDismiss, onRequestClose }: ModalProps) {
  const over = useContext(Over);
  const inside = useRef(newPlace()).current;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const sheet = useRef<Sheet | null>(null);
  const mounted = useRef(true);
  const tell = useRef({ onShow, onDismiss, onRequestClose });
  useLayoutEffect(() => { tell.current = { onShow, onDismiss, onRequestClose }; });
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    if (!visible) return;
    const mine: Sheet = {
      state: 'asked', unwanted: false, removed: false, over: over ?? phone.page, inside, early: [], after: null,
      onShown: () => { if (mounted.current) tell.current.onShow?.({} as never); },
      onGone: () => { if (mounted.current) tell.current.onDismiss?.(); },
      onBack: () => { if (mounted.current) tell.current.onRequestClose?.({} as never); },
      redraw: () => { if (mounted.current) redraw(); },
    };
    inside.sheet = sheet.current = mine;
    tellPhone(asked, mine);
    return () => {
      mine.removed = !mounted.current;
      tellPhone(ended, mine);
    };
  }, [visible, over, inside]);
  const state = sheet.current?.state ?? 'gone';
  const onScreen = state === 'comes' || state === 'open' || state === 'leaves';
  if (!visible && !onScreen) return null;
  return <Over.Provider value={inside}><View style={{ display: onScreen ? 'flex' : 'none' }}>{children}</View></Over.Provider>;
}

export function IphoneLayer({ children }: { children?: React.ReactNode }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const layer = useRef({ in: null as Window | null, redraw }).current;
  const added = React.Children.toArray(children).map(child => (child as React.ReactElement).key).join();
  useLayoutEffect(() => { layer.in = phone.front; redraw(); }, [added, layer]);
  useLayoutEffect(() => { layers.add(layer); return () => { layers.delete(layer); }; }, [layer]);
  return <View style={{ display: layer.in?.there ? 'flex' : 'none' }}>{children}</View>;
}
