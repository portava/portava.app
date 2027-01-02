/**
 * useCardRecheck: when it asks, for which cards, and what it makes of the answer.
 *
 * The hook, the page's focus, the measuring and the timers are real; the cards are native hosts with a frame.
 *
 * Run with: pnpm test:component
 */
import React, { useRef } from 'react';
import { AppState, type View } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { act, render } from '@testing-library/react-native';
import { EventViewportContext } from '../../features/eventMenu/EventMenuScrollView.tsx';
import type { NativeMeasurement } from '../../features/eventMenu/viewport.ts';
import { CardsInViewContext, cardInViewKey, useCardInView, useCardRecheck, useCardsInView } from '../useCardRecheck.ts';

const frame = (y: number): NativeMeasurement => ({ measureInWindow: (told) => told(0, y, 200, 100) });
const list: NativeMeasurement = { measureInWindow: (told) => told(0, 0, 200, 400) };
const hosts = [() => list];
const originalState = AppState.currentState;

let front: boolean;
let listeners: { app: ((state: string) => void)[]; focus: (() => void)[]; blur: (() => void)[] };
const page = {
  isFocused: () => front,
  addListener: (type: 'focus' | 'blur', tell: () => void) => {
    listeners[type].push(tell);
    return () => { listeners[type] = listeners[type].filter((other) => other !== tell); };
  },
} as never;

type Answer = ReadonlySet<string> | null;
let answer: (names: string[], signal: AbortSignal) => Promise<Answer>;
const ask = jest.fn((names: string[], signal: AbortSignal) => answer(names, signal));
const withdraw = jest.fn();

function Card({ item, host }: { item: string; host: NativeMeasurement }) {
  const ref = useRef<View | null>(host as unknown as View);
  useCardInView('discovery', item, ref);
  return null;
}

function List({ viewer = 'mai', items }: { viewer?: string | null; items: Record<string, NativeMeasurement> }) {
  const cards = useCardsInView();
  useCardRecheck({
    cards, viewer, ask, withdraw: (names) => withdraw([...names]),
    askable: new Map(Object.keys(items).filter((item) => item !== 'nobody').map((item) => [cardInViewKey('discovery', item), item])),
  });
  return (
    <CardsInViewContext.Provider value={cards}>
      <EventViewportContext.Provider value={hosts}>
        {Object.entries(items).map(([item, host]) => <Card key={item} item={item} host={host} />)}
      </EventViewportContext.Provider>
    </CardsInViewContext.Provider>
  );
}
const tree = (props: React.ComponentProps<typeof List>) => <NavigationContext.Provider value={page}><List {...props} /></NavigationContext.Provider>;

const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const app = (state: string) => act(async () => { for (const tell of [...listeners.app]) tell(state); });
const show = (next: boolean) => act(async () => { front = next; for (const tell of [...listeners[next ? 'focus' : 'blur']]) tell(); });
const asked = () => ask.mock.calls.map(([names]) => names);
const all = { a: frame(0), b: frame(120) };

beforeEach(() => {
  jest.useFakeTimers();
  front = true;
  listeners = { app: [], focus: [], blur: [] };
  answer = async (names) => new Set(names);
  ask.mockClear(); withdraw.mockClear();
  AppState.currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, tell: (state: string) => void) => {
    if (type === 'change') listeners.app.push(tell);
    return { remove: () => { listeners.app = listeners.app.filter((other) => other !== tell); } };
  }) as never);
});
afterEach(() => {
  AppState.currentState = originalState;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('tells what was withdrawn within five seconds, wherever in the wait it happened', async () => {
  const gone = new Set<string>();
  answer = async (names) => { await new Promise((resolve) => { setTimeout(resolve, 800); }); return new Set(names.filter((name) => !gone.has(name))); };
  await render(tree({ items: all }));
  for (const moment of [0, 1_000, 3_100, 3_900]) {
    await pass(moment);
    withdraw.mockClear();
    gone.add('b');
    await pass(5_000);
    expect(withdraw).toHaveBeenCalledWith(['b']);
    gone.clear();
  }
});

it('asks for the cards in view that can be withdrawn, and for nothing when there is none', async () => {
  const view = await render(tree({ items: { ...all, below: frame(900), nobody: frame(240) } }));
  await pass(3_000);
  expect(asked()).toEqual([['a', 'b']]);
  await view.rerender(tree({ items: { below: frame(900), nobody: frame(240) } }));
  await pass(30_000);
  expect(ask).toHaveBeenCalledTimes(1);
});

it('asks for a card whose place the phone does not tell', async () => {
  await render(tree({ items: { silent: { measureInWindow: () => {} } } }));
  await pass(3_300);
  expect(asked()).toEqual([['silent']]);
});

it('never has two questions on their way', async () => {
  let open = 0, most = 0;
  answer = async (names) => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => { setTimeout(resolve, 7_000); });
    open--;
    return new Set(names);
  };
  await render(tree({ items: all }));
  await pass(4_000);
  // Leaving and coming back does not start a second one either, although the first is not back yet.
  await show(false);
  await show(true);
  await app('background');
  await app('active');
  await pass(40_000);
  expect(ask.mock.calls.length).toBeGreaterThan(3);
  expect(most).toBe(1);
});

it.each([['in the background', () => app('background'), () => app('active')], ['behind another page', () => show(false), () => show(true)]])(
  'asks nothing %s, and at once after a longer absence', async (_where, leave, back) => {
    await render(tree({ items: all }));
    await pass(3_000);
    await leave();
    await pass(60_000);
    expect(ask).toHaveBeenCalledTimes(1);
    await back();
    await pass(0);
    expect(ask).toHaveBeenCalledTimes(2);
  });

it('drops an answer that comes back after the page was left', async () => {
  answer = async () => { await new Promise((resolve) => { setTimeout(resolve, 1_000); }); return new Set(); };
  await render(tree({ items: all }));
  await pass(3_500);
  await app('background');
  expect(ask.mock.calls[0]![1].aborted).toBe(true);
  await pass(5_000);
  expect(withdraw).not.toHaveBeenCalled();
});

it('removes nothing without an answer, waits longer after each failure, and is back at once after an answer', async () => {
  const at: number[] = [];
  const start = Date.now();
  let down = true;
  answer = async (names) => {
    at.push(Math.round((Date.now() - start) / 1_000));
    if (!down) return new Set(names);
    if (at.length % 2) throw new Error('offline');
    return null;
  };
  await render(tree({ items: all }));
  await pass(200_000);
  expect(at).toEqual([3, 9, 21, 45, 93, 153]);
  down = false;
  await pass(20_000);
  expect(at.slice(6)).toEqual([213, 216, 219]);
  expect(withdraw).not.toHaveBeenCalled();
});

it('drops the question of an account that signs out or changes, and starts afresh for the next one', async () => {
  answer = async () => { await new Promise((resolve) => { setTimeout(resolve, 1_000); }); return new Set(); };
  const view = await render(tree({ viewer: 'mai', items: all }));
  await pass(3_500);
  await view.rerender(tree({ viewer: 'tom', items: all }));
  expect(ask.mock.calls[0]![1].aborted).toBe(true);
  await pass(2_000);
  expect(withdraw).not.toHaveBeenCalled();
  answer = async (names) => new Set(names);
  await pass(5_000);
  expect(ask.mock.calls.length).toBeGreaterThan(1);
  await view.rerender(tree({ viewer: null, items: all }));
  ask.mockClear();
  await pass(60_000);
  expect(ask).not.toHaveBeenCalled();
});

it('stops when the list leaves the page', async () => {
  const view = await render(tree({ items: all }));
  await pass(3_000);
  await view.unmount();
  await pass(60_000);
  expect(ask).toHaveBeenCalledTimes(1);
});
