/** Walking over Pulse with the Tab key in a browser: what has the focus stands wholly in its row, at once. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SharedValue } from 'react-native-reanimated';
import { BeatRail } from '../BeatRail.tsx';
import { focusInRow } from '../focusInRow.ts';
import { activitiesAround, collectActivities, MINUTE } from '../cityBeat.ts';
import { PITCH, type BeatMotion } from '../useBeatMotion.ts';
import type { CityEvent } from '../../../types/models.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));

const NOW = Date.UTC(2026, 11, 30, 3);
const cell = <T,>(value: T) => ({ value, get(this: { value: T }) { return this.value; }, set(this: { value: T }, next: T) { this.value = next; } }) as unknown as SharedValue<T>;
const events = (ids: string[]) => activitiesAround(collectActivities([], ids.map((id, i) => ({
  id, title: `Event ${id}`, startAt: new Date(NOW + (i + 1) * 10 * MINUTE).toISOString(), city: 'Tokyo', timezone: 'Asia/Tokyo', attendeeCount: 3,
}) as CityEvent)), NOW);

/** jsdom does not know which focus came from the keyboard. */
let keyboard = true;
const matches = Element.prototype.matches;
beforeAll(() => { Element.prototype.matches = function (what: string) { return what === ':focus-visible' ? keyboard : matches.call(this, what); }; });
afterAll(() => { Element.prototype.matches = matches; });
beforeEach(() => { keyboard = true; });

describe('the row that moves by itself', () => {
  let root: Root, motion: BeatMotion;
  const show = (ids: string[]) => act(async () => { root.render(<BeatRail activities={events(ids)} motion={motion} still={false} now={NOW} />); });
  const ticket = (id: string) => document.querySelector<HTMLElement>(`[aria-label^="Event ${id},"]`)!;
  const mouse = (id: string, comes: boolean) => act(async () => {
    for (const kind of ['mouse', 'pointer']) ticket(id).dispatchEvent(Object.assign(new Event(kind + (comes ? 'enter' : 'leave')), { pointerType: 'mouse' }));
  });
  beforeEach(async () => {
    motion = { offset: cell(5000), velocity: cell(0), time: cell(0), held: cell(false), over: cell(false), track: { loops: true, room: 1400 }, count: 7 };
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await show(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  });
  afterEach(async () => { await act(async () => { root.unmount(); }); document.body.replaceChildren(); });

  it('has each ticket in front as soon as the keyboard is on it, and stands still until it leaves', async () => {
    for (const [index, id] of ['a', 'b', 'c'].entries()) {
      await act(async () => { ticket(id).focus(); });
      expect([motion.offset.get(), motion.over.get()]).toEqual([index * PITCH, true]);
    }
    await act(async () => { ticket('c').blur(); });
    expect(motion.over.get()).toBe(false);
  });

  it('does not move under a click', async () => {
    keyboard = false;
    await act(async () => { ticket('d').focus(); });
    expect([motion.offset.get(), motion.over.get()]).toEqual([5000, false]);
  });

  it('waits for the keyboard also when the mouse goes over it and away, or another ticket ends', async () => {
    await mouse('e', true);
    expect(motion.over.get()).toBe(true);
    await mouse('e', false);
    expect(motion.over.get()).toBe(false);
    await act(async () => { ticket('b').focus(); });
    await mouse('e', true);
    await mouse('e', false);
    expect(motion.over.get()).toBe(true);
    await show(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(motion.over.get()).toBe(true);
    await show(['a', 'c', 'd', 'e', 'f']);
    expect(motion.over.get()).toBe(false);
  });
});

describe('a row to swipe', () => {
  const place = (left: number, width: number) => () => ({ left, right: left + width, width }) as DOMRect;
  const row = (left: number, width: number, overflowX = 'auto') => {
    const page = document.body.appendChild(document.createElement('div')), list = page.appendChild(document.createElement('div')), chip = list.appendChild(document.createElement('button'));
    list.style.overflowX = overflowX;
    Object.defineProperties(list, { scrollWidth: { value: 900 }, clientWidth: { value: 390 }, getBoundingClientRect: { value: place(0, 390) } });
    list.scrollLeft = 100;
    chip.getBoundingClientRect = place(left, width);
    focusInRow({ target: chip });
    return list.scrollLeft;
  };
  afterEach(() => { document.body.replaceChildren(); });

  it.each([
    ['one that is cut off on the right comes in', 366, 81, 177],
    ['one that is cut off on the left comes in', -40, 81, 40],
    ['one that is in it stays where it is', 147, 122, 100],
    ['one that is wider than the row begins at its start', 200, 500, 280],
  ])('%s', (_, left, width, then) => { expect(row(left, width)).toBe(then); });

  it('stays for a finger and a mouse, and a box that cannot be swiped is left alone', () => {
    expect(row(366, 81, 'hidden')).toBe(100);
    keyboard = false;
    expect(row(366, 81)).toBe(100);
  });
});
