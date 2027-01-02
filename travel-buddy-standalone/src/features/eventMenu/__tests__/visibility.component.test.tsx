import React, { useLayoutEffect } from 'react';
import { AppState, type View } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { act, render } from '@testing-library/react-native';
import { useVisibleEvent } from '../useVisibleEvent.ts';
import { EventMenuFlatList, EventMenuScrollView, EventViewport, EventViewportContext } from '../EventMenuScrollView.tsx';
import { observeEventCard } from '../observeEventCard.ts';
import type { NativeMeasurement } from '../viewport.ts';

const originalObserver = globalThis.IntersectionObserver;
const originalState = AppState.currentState;
const rect = (x: number, y: number, w: number, h: number): NativeMeasurement => ({
  measureInWindow: cb => cb(x,y,w,h),
});
const element = (host: NativeMeasurement) => host as unknown as Element;
function navigation(initial: boolean) {
  let focused = initial;
  const listeners = {focus:new Set<() => void>(), blur:new Set<() => void>()};
  const value = {
    isFocused: () => focused,
    addListener(name: keyof typeof listeners, callback: () => void) {
      listeners[name].add(callback);
      return () => { listeners[name].delete(callback); };
    },
  } as unknown as React.ContextType<typeof NavigationContext>;
  return {value, set(next:boolean) {
    focused = next;
    for (const listener of listeners[next?'focus':'blur']) listener();
  }};
}

function Card({host, publish, item = 'first'}: {
  host: NativeMeasurement;
  publish: (item:string, response:string) => Promise<unknown>;
  item?: string;
}) {
  const ref = useVisibleEvent(item, 'issued', publish);
  // Substitute only the native element. The hook, observer, focus and timers are real.
  useLayoutEffect(() => {
    ref.current = host as unknown as View;
    return () => { ref.current = null; };
  }, [ref,host]);
  return null;
}

const page = rect(0,20,240,220);
const rail = rect(0,60,140,40);
const hosts = [() => page, () => rail];
const advance = async (ms=350) => act(async () => { jest.advanceTimersByTime(ms); });
beforeEach(() => {
  jest.useFakeTimers();
  AppState.currentState = 'active';
  globalThis.IntersectionObserver = undefined as unknown as typeof IntersectionObserver;
});
afterEach(() => {
  globalThis.IntersectionObserver = originalObserver;
  AppState.currentState = originalState;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('never observes a preloaded route until focus and discards an old native reading across batched blur and return', async () => {
  const nav = navigation(false);
  const callbacks: Array<Parameters<NativeMeasurement['measureInWindow']>[0]> = [];
  const host: NativeMeasurement = {measureInWindow: cb => {callbacks.push(cb);}};
  const publish = jest.fn(async () => true);
  const screen = await render(
    <NavigationContext.Provider value={nav.value}>
      <EventViewportContext.Provider value={hosts}><Card host={host} publish={publish} /></EventViewportContext.Provider>
    </NavigationContext.Provider>);
  await advance();
  expect(callbacks).toHaveLength(0);
  await act(async () => nav.set(true));
  await advance();
  expect(callbacks).toHaveLength(1);
  await act(async () => { nav.set(false); nav.set(true); callbacks[0]!(10,70,60,20); });
  expect(publish).not.toHaveBeenCalled();
  await advance();
  await act(async () => callbacks[1]!(10,70,60,20));
  await advance(1400);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledWith('first','issued');
  await screen.unmount();
});

it('a measured edge touch, a late result and a stale retry never authorize the next item', async () => {
  const callbacks: Array<Parameters<NativeMeasurement['measureInWindow']>[0]> = [];
  const host: NativeMeasurement = {measureInWindow: cb => { callbacks.push(cb); }};
  const publish = jest.fn(async (_item:string,_response:string) => true).mockRejectedValueOnce(new Error('offline'));
  const show = (item:string) => <EventViewportContext.Provider value={hosts}>
    <Card host={host} publish={publish} item={item} /></EventViewportContext.Provider>;
  const screen = await render(show('first'));
  await advance(700);
  await act(async () => { callbacks[0]!(10,70,10,10); callbacks[1]!(140,60,10,10); });
  expect(publish).not.toHaveBeenCalled();
  await advance();
  await act(async () => callbacks[2]!(10,65,20,10));
  await screen.rerender(show('second'));
  await advance(1400);
  expect(publish.mock.calls).toEqual([['first','issued']]);
  await act(async () => callbacks.at(-1)!(20,80,20,10));
  expect(publish.mock.calls).toEqual([['first','issued'],['second','issued']]);
  await screen.unmount();
});

it('checks actual intersecting area even when a browser reports ratio one for a zero-size target', () => {
  let notify!: (entries: Partial<IntersectionObserverEntry>[]) => void;
  const target = {} as Element;
  globalThis.IntersectionObserver = class {
    constructor(cb:typeof notify) { notify=cb; }
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  const seen: boolean[] = [];
  const stop=observeEventCard(target, value => seen.push(value));
  try {
    for (const width of [0,4]) notify([{target,isIntersecting:true,intersectionRatio:1,
      intersectionRect:{width,height:10} as DOMRectReadOnly}]);
    expect(seen).toEqual([false,true]);
  } finally {stop();}
});

it('falls back to the measured rail when the observer constructor is present but unsupported', () => {
  globalThis.IntersectionObserver = class {
    constructor() { throw new Error('not supported'); }
  } as unknown as typeof IntersectionObserver;
  const seen: boolean[] = [];
  const stop=observeEventCard(element(rect(0,65,10,10)),value=>seen.push(value),hosts);
  try {
    jest.advanceTimersByTime(350);
    expect(seen).toEqual([true]);
  } finally {stop();}
});

it('measures each common native viewport once per sample and reads it afresh on scroll', () => {
  let calls=0;
  let offset=60;
  const host = (read: NativeMeasurement): NativeMeasurement => ({
    measureInWindow(cb){ calls++; read.measureInWindow(cb); },
  });
  const vertical=host(page);
  const horizontal=host({measureInWindow: cb => cb(0,offset,140,40)});
  const readings: number[] = [];
  const stops=Array.from({length:48},(_,id)=>observeEventCard(element(host(rect(id*20,64,20,8))),
    value=>{if(value) readings.push(id);}, [()=>vertical,()=>horizontal]));
  try {
    jest.advanceTimersByTime(350);
    const first=calls;
    offset=100;
    jest.advanceTimersByTime(350);
    console.log('Native viewport samples', {cards:48,containers:2,first,next:calls-first,readings});
    expect(readings).toEqual([0,1,2,3,4,5,6]);
    expect([first,calls-first]).toEqual([50,50]);
  } finally {for(const stop of stops) stop();}
});

it('keeps one clip for each nested list and page without adding another native scroll container', async () => {
  const depths: number[] = [];
  function Probe() {
    depths.push(React.useContext(EventViewportContext)?.length ?? -1);
    return null;
  }
  const view = await render(<EventMenuScrollView testID="page">
    <EventMenuFlatList horizontal testID="items" data={['one']} keyExtractor={v=>v} renderItem={()=><Probe/>}/>
  </EventMenuScrollView>);
  expect(depths.length).toBeGreaterThan(0);
  expect(new Set(depths)).toEqual(new Set([2]));
  expect(view.getByTestId('items').props.horizontal).toBe(true);
  await view.unmount();
});

it('requires both native clips, recovers a detached list and excludes a collapsed sheet', async () => {
  const publish = jest.fn(async () => true);
  const frame = {current:page};
  const scroll = {current:{getNativeScrollRef:jest.fn<unknown,[]>()}};
  const host = rect(20,65,10,10);
  const show = (active:boolean) => <EventViewport viewportRef={frame} active={active}>
    <EventViewport viewportRef={scroll}><Card host={host} publish={publish}/></EventViewport>
  </EventViewport>;
  const view = await render(show(false));
  await advance();
  expect(scroll.current.getNativeScrollRef).not.toHaveBeenCalled();
  scroll.current.getNativeScrollRef
    .mockImplementationOnce(()=>{throw new Error('unmounted');})
    .mockReturnValueOnce(null)
    .mockReturnValueOnce({measureInWindow:()=>{throw new Error('detached');}})
    .mockReturnValueOnce(rect(30,60,10,10))
    .mockReturnValue({getNativeScrollRef:()=>rail});
  await view.rerender(show(true));
  await advance(4*350);
  expect(publish).not.toHaveBeenCalled();
  frame.current=rect(0,75,240,80);
  await advance();
  expect(publish).not.toHaveBeenCalled();
  frame.current=page;
  await advance();
  expect(publish).toHaveBeenCalledTimes(1);
  await view.unmount();
});

it('invalidates a delayed shared reading on a later sample, including when one card unmounts',async () => {
  const pending:Array<Parameters<NativeMeasurement['measureInWindow']>[0]>=[];
  const scroll = {current:{measureInWindow(cb:typeof pending[number]){pending.push(cb);}}};
  const publish = jest.fn(async (_item:string,_response:string) => true);
  const row=rect(10,65,20,10);
  const show=(both:boolean)=><EventViewport viewportRef={scroll}>
    <Card host={row} publish={publish}/>
    {both && <Card item="second" host={rect(50,65,20,10)} publish={publish}/>}
  </EventViewport>;
  const view = await render(show(true));
  await advance(700);
  expect(pending).toHaveLength(2);
  await view.rerender(show(false));
  await act(async () => { pending[0]!(0,60,100,30); pending[1]!(30,60,100,30); });
  expect(publish).not.toHaveBeenCalled();
  await advance();
  await act(async () => { pending[2]!(0,60,100,30); pending[2]!(0,60,100,30); });
  expect(publish.mock.calls).toEqual([['first','issued']]);
  await view.unmount();
});

it('never retries on a stale reading if the next native measurements do not arrive', async () => {
  let attached = true;
  const host:NativeMeasurement={measureInWindow(cb){if(attached)cb(10,70,20,10);}};
  const publish=jest.fn(async () => true).mockRejectedValueOnce(new Error('offline'));
  const view=await render(<EventViewportContext.Provider value={hosts}>
    <Card host={host} publish={publish}/></EventViewportContext.Provider>);
  await advance();
  expect(publish).toHaveBeenCalledTimes(1);
  attached=false;
  await advance(1400);
  expect(publish).toHaveBeenCalledTimes(1);
  attached=true;
  await advance();
  expect(publish).toHaveBeenCalledTimes(2);
  await view.unmount();
});

it('waits for an active bridge and rejects late readings from before a background and return', async () => {
  const listeners = new Set<(state: 'active'|'background')=>void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((event, listener) => {
    const notify = listener as (state: 'active'|'background')=>void;
    if (event==='change') listeners.add(notify);
    return { remove: () => { listeners.delete(notify); } };
  });
  const setState=(next:'active'|'background')=>{
    AppState.currentState=next;
    for(const listener of listeners) listener(next);
  };
  AppState.currentState='unknown';
  const pending:Array<Parameters<NativeMeasurement['measureInWindow']>[0]>=[];
  const row: NativeMeasurement = {measureInWindow: cb => {pending.push(cb);}};
  const publish = jest.fn(async () => true);
  const view = await render(<EventViewportContext.Provider value={hosts}>
    <Card host={row} publish={publish}/></EventViewportContext.Provider>);
  await advance();
  expect(pending).toHaveLength(0);
  await act(async () => setState('active'));
  await advance();
  await act(async () => {setState('background'); setState('active'); pending[0]!(10,70,20,10);});
  expect(publish).not.toHaveBeenCalled();
  await advance();
  await act(async () => pending[1]!(10,70,20,10));
  expect(publish).toHaveBeenCalledTimes(1);
  await view.unmount();
  expect(listeners.size).toBe(0);
});

it('caps failures at three fresh observations and releases the shared timer', async () => {
  const publish=jest.fn(async () => {throw new Error('offline');});
  const card=rect(10,70,20,10);
  const measure=jest.spyOn(card,'measureInWindow');
  const view=await render(<EventViewportContext.Provider value={hosts}>
    <Card host={card} publish={publish}/></EventViewportContext.Provider>);
  await advance();
  await advance(1350);
  await advance(2350);
  expect(publish).toHaveBeenCalledTimes(3);
  const calls=measure.mock.calls.length;
  await advance(6000);
  expect(publish).toHaveBeenCalledTimes(3);
  expect(measure).toHaveBeenCalledTimes(calls);
  await view.unmount();
});
