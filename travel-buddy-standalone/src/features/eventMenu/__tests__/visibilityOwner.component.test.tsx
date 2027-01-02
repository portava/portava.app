import React from 'react';
import { AppState, View } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { LivePulseRail } from '../../../components/LivePulseRail.tsx';
import type { UseLivePulseResult } from '../../../hooks/useLivePulse.ts';
import { useVisibleEvent } from '../useVisibleEvent.ts';
import { EventMenuFlatList } from '../EventMenuScrollView.tsx';
import { VisibleRecommendation } from '../../../components/discovery/VisibleRecommendation.tsx';
import { recordCardEvidence, postAttributedEvent } from '../../../services/eventMenuEvidence.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import {
  _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession, invalidateDiscoveryCaches,
} from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: Deliver local sign-ins to the actual owner observer without starting the native SDK.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured:true, supabase:{auth:{listeners,
    onAuthStateChange(listener:unknown) {
      listeners.add(listener);
      return {data:{subscription:{unsubscribe:()=>listeners.delete(listener)}}};
    },
  }}};
});
// NOTE: Observe signed-in request ownership and delay replies without a network connection.
jest.mock('../../../services/ownedApiRequest.ts', () => ({fetchOwnedApi:jest.fn()}));

const post = jest.mocked(fetchOwnedApi);
const ok = {ok:true, status:200, json:async()=>({status:'accepted'})};
const initialObserver = globalThis.IntersectionObserver;
const initialState = AppState.currentState;
let measured: Array<() => void>;
function login(id:string,session:string) {
  seedObservedOwnerSession(id,session);
  setDiscoveryViewerFromSession(id);
}
function EventCard({response}:{response:string}) {
  const ref = useVisibleEvent('event', response);
  return <View ref={ref} collapsable={false}/>;
}
beforeEach(() => {
  jest.useFakeTimers();
  AppState.currentState = 'active';
  post.mockReset().mockResolvedValue(ok);
  measured=[];
  globalThis.IntersectionObserver = class {
    constructor(private readonly notify:(entries:Partial<IntersectionObserverEntry>[])=>void) {}
    observe(target:Element) {
      measured.push(()=>this.notify([{target,isIntersecting:true,intersectionRatio:0.6,
        intersectionRect:{width:20,height:10} as DOMRectReadOnly}]));
    }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  login('alice','a1');
});
afterEach(() => {
  globalThis.IntersectionObserver=initialObserver;
  AppState.currentState=initialState;
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
  jest.useRealTimers();
});

it.each(['different viewer','same viewer, new login','privacy change'])(
  'withholds a late menu measurement after %s until the new response arrives', async change=>{
    const view = await render(<EventCard response="first"/>);
    expect(measured).toHaveLength(1);
    if (change==='privacy change') invalidateDiscoveryCaches();
    else if (change==='different viewer') login('bob','b1');
    else login('alice','a2');
    await act(async () => measured[0]!());
    expect(post).not.toHaveBeenCalled();
    await view.rerender(<EventCard response="new"/>);
    await act(async () => measured[1]!());
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/api/events/event/menu-evidence',expect.objectContaining({
      owner:expect.objectContaining({sessionId:change==='privacy change'?'a1':change==='different viewer'?'b1':'a2'}),
      body:{response:'new',kind:'visible_impression'},
    }));
    await view.unmount();
  });

it('does not retry an interrupted impression with the next login', async () => {
  post.mockRejectedValueOnce(new Error('offline'));
  const view=await render(<EventCard response="retry"/>);
  await act(async () => measured[0]!());
  expect(post).toHaveBeenCalledTimes(1);
  login('alice','a2');
  await act(async () => {jest.advanceTimersByTime(1100);});
  await act(async () => {for(const read of measured)read();});
  expect(post).toHaveBeenCalledTimes(1);
  await view.unmount();
});

it('keeps duplicate reads and saves with the same login even if an old reply arrives after a replacement', async () => {
  let first!: (answer:typeof ok)=>void;
  let second!: (answer:typeof ok)=>void;
  post.mockImplementationOnce(()=>new Promise(resolve=>{first=resolve;}))
    .mockImplementationOnce(()=>new Promise(resolve=>{second=resolve;}));
  const read = () => recordCardEvidence('visit','same','visible_impression');
  const before = read();
  expect(read()).toBe(before);
  login('alice','a2');
  const after = read();
  expect(post).toHaveBeenCalledTimes(2);
  first(ok);
  expect(await before).toBe(false);
  expect(read()).toBe(after);
  const save = postAttributedEvent('visit','same','/api/events/visit/save',{});
  await Promise.resolve();
  expect(post).toHaveBeenCalledTimes(2);
  second(ok);
  expect(await after).toBe(true);
  await save;
  expect(post).toHaveBeenCalledTimes(3);
  expect(post).toHaveBeenLastCalledWith('/api/events/visit/save',expect.objectContaining({
    owner:expect.objectContaining({sessionId:'a2'}),headers:{'x-event-menu-response':'same'},
  }));
});

it('continues to bind the feed stamp to the original login across a flat list update', async () => {
  const token='f'.repeat(22);
  const list=(stamp:string)=><EventMenuFlatList data={[stamp]} keyExtractor={()=> 'same'}
    renderItem={({item})=><VisibleRecommendation item="place" token={item} session="feed"/>}/>;
  const view=await render(list(token));
  login('bob','b1');
  await act(async () => measured[0]!());
  expect(post).not.toHaveBeenCalled();
  const next='g'.repeat(22);
  await view.rerender(list(next));
  await act(async () => measured[1]!());
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith('/api/rank-events/visible',expect.objectContaining({
    owner:expect.objectContaining({sessionId:'b1'}),
    body:{item_id:'place',recommendation_id:next,session_id:'feed',surface:'discovery'},
  }));
  await view.unmount();
});

it('rejects a queued trip add after withdrawal and accepts a new reading with the same login', async () => {
  let finish!: (answer:typeof ok)=>void;
  post.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const original = recordCardEvidence('trip-event','review','visible_impression');
  const adding = postAttributedEvent('trip-event','review','/api/events/trip-event/add-to-trip',{trip:'trip'});
  invalidateDiscoveryCaches();
  expect(await recordCardEvidence('trip-event','review','visible_impression')).toBe(true);
  finish(ok);
  expect(await original).toBe(false);
  await expect(adding).rejects.toThrow('session changed');
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls.every(([url])=>url.endsWith('/menu-evidence'))).toBe(true);
});

it('does not merge distinct event and response pairs that contain separators', async () => {
  const a=recordCardEvidence('one/two','first','visible_impression');
  const b=recordCardEvidence('two','first/one','visible_impression');
  expect(await Promise.all([a,b])).toEqual([true,true]);
  expect(post.mock.calls.map(([url])=>url)).toEqual([
    '/api/events/one%2Ftwo/menu-evidence','/api/events/two/menu-evidence',
  ]);
});

it('does not attach a later sign-in to an anonymous row, even when the same row renders again', async () => {
  setDiscoveryViewerFromSession(null);
  disposeObservedOwnerSession();
  const view=await render(<EventCard response="anonymous"/>);
  login('alice','a2');
  await view.rerender(<EventCard response="anonymous"/>);
  await act(async () => {for (const read of measured) read();});
  expect(post).not.toHaveBeenCalled();
  await view.rerender(<EventCard response="fresh"/>);
  await act(async () => {for (const read of measured) read();});
  expect(post).toHaveBeenCalledTimes(1);
  await view.unmount();
});

it('observes only issued Live Pulse cards while expanded and retires a prior poll and login', async () => {
  const session = 'ef032001-2111-4000-8000-000000000001';
  const token = 'r'.repeat(22);
  const live = (sessionId:string|null, recommendationId?:string) => {
    const card = { id:'event:evening', item_id:'evening', item_type:'event',
      title:'Evening market', status_label:'Upcoming', reason_labels:[], recommendationId };
    const pulse = { items:[card, { ...card, id:'compass:other', item_id:'other', item_type:'compass' }],
      loading:false, error:null, sessionId, refresh:jest.fn(), dismiss:jest.fn(), changeContext:jest.fn() };
    return <LivePulseRail pulse={pulse as unknown as UseLivePulseResult} />;
  };
  const view = await render(live(null, token));
  expect(measured).toHaveLength(0);
  await view.rerender(live(session));
  expect(measured).toHaveLength(0);
  await view.rerender(live(session, token));
  expect(measured).toHaveLength(1);
  expect(post).not.toHaveBeenCalled();
  const header = () => view.getByRole('button', { name:'Live Pulse' });
  await fireEvent.press(header());
  await act(async () => measured[0]!());
  expect(post).not.toHaveBeenCalled();
  await fireEvent.press(header());
  expect(measured).toHaveLength(2);
  await view.rerender(live(session, 'v'.repeat(22)));
  await act(async () => measured[1]!());
  expect(post).not.toHaveBeenCalled();
  await act(async () => { measured[2]!(); measured[2]!(); });
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith('/api/rank-events/visible', expect.objectContaining({
    owner:expect.objectContaining({sessionId:'a1'}),
    body:{item_id:'evening',recommendation_id:'v'.repeat(22),session_id:session,surface:'live_pulse'},
  }));
  await view.rerender(live(session, 'y'.repeat(22)));
  login('alice','a2');
  await act(async () => measured[3]!());
  expect(post).toHaveBeenCalledTimes(1);
  await view.unmount();
});
