import React from 'react';
import { AppState } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import { CompassPicksSection } from '../CompassPicksSection.tsx';
import { useCompassFeed } from '../../../hooks/compass/useCompassFeed.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { _resetDiscoveryViewerScopeForTests, invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { _resetReportedOutcomes, postCompassAnalyticsEvent } from '../../../services/compass.ts';

// NOTE: Observe navigation without the device stack.
jest.mock('expo-router', () => ({router:{push:jest.fn()}}));
// NOTE: Drive a retained, signed page without the network.
jest.mock('../../../hooks/compass/useCompassFeed.ts', () => ({useCompassFeed:jest.fn()}));
// NOTE: Exercise the real service response handling with controlled receipts.
jest.mock('../../../services/ownedApiRequest.ts', () => ({fetchOwnedApi:jest.fn()}));
jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'), postCompassAnalyticsEvent:jest.fn(),
}));
// NOTE: Supply local sign-in changes to the real session observer.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners=new Set<unknown>();
  return {isSupabaseConfigured:true,supabase:{auth:{listeners,onAuthStateChange(listener:unknown) {
    listeners.add(listener);
    return {data:{subscription:{unsubscribe:()=>listeners.delete(listener)}}};
  }}}};
});

const post=jest.mocked(fetchOwnedApi);
const analytics=jest.mocked(postCompassAnalyticsEvent);
const initialObserver=globalThis.IntersectionObserver;
const initialState=AppState.currentState;
const base=process.env.EXPO_PUBLIC_API_BASE_URL;
const ok={ok:true,status:204,json:async()=>({})};
let measure:Array<(visible:boolean)=>void>;
function login(session:string) {
  seedObservedOwnerSession('alice',session);
  setDiscoveryViewerFromSession('alice');
}
const event={id:'event-a',type:'event',title:'Night market',category:'food',recommendationToken:'a'.repeat(36)};
const gem={id:'gem:cafe',type:'hidden_gem',title:'Cafe',category:'food',recommendationToken:'b'.repeat(36),data:{id:'cafe'}};
function page(items: Array<typeof event>=[event,gem],enabled=true) {
  const scope={owner:captureMessagingOwnerRequest(),withdrawn:new Set<string>(),compassEnabled:enabled,loading:false,refreshing:false,
    fallback:!enabled,error:null,refresh:jest.fn(),refreshIfStale:jest.fn(),
    data:{sections:[{name:'compass_picks',total:items.length,items}],nextCursor:null,fallback:!enabled}};
  jest.mocked(useCompassFeed).mockReturnValue(scope);
}
// NOTE: The mounted-feed case below needs a signed-in account; the other cases never read it.
jest.mock('../../../context/SessionContext.tsx', () => ({useSession:()=>({userId:'alice',isAuthed:true})}));
const rail=()=> <CompassPicksSection city="Paris" enabled/>;
beforeEach(()=>{
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL='https://api.test';
  AppState.currentState='active';
  post.mockReset().mockResolvedValue(ok);
  analytics.mockClear();
  jest.mocked(router.push).mockClear();
  _resetReportedOutcomes();
  measure=[];
  globalThis.IntersectionObserver=class {
    constructor(private notify:(entries:Partial<IntersectionObserverEntry>[])=>void) {}
    observe(target:Element) {
      measure.push(visible=>this.notify([{target,isIntersecting:visible,intersectionRatio:visible?0.6:0,
        intersectionRect:{width:visible?20:0,height:10} as DOMRectReadOnly}]));
    }
    disconnect(){}
  } as unknown as typeof IntersectionObserver;
  login('a1');
  page();
});
afterEach(()=>{
  if (base===undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL=base;
  globalThis.IntersectionObserver=initialObserver;
  AppState.currentState=initialState;
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
  jest.useRealTimers();
});

it('separates a clipped pick, a confirmed view and opening a detail',async()=>{
  const view=await render(rail());
  expect(analytics).not.toHaveBeenCalled();
  expect(measure).toHaveLength(2);
  await act(async()=>measure[1]!(false));
  expect(post).not.toHaveBeenCalled();
  await act(async()=>{measure[0]!(true);measure[0]!(true);});
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith('/api/rank-events/visible',expect.objectContaining({
    owner:expect.objectContaining({sessionId:'a1'}),body:{surface:'compass',item_id:event.id,recommendation_id:event.recommendationToken,session_id:null},
  }));
  expect(analytics).toHaveBeenCalledTimes(1);
  expect(analytics).toHaveBeenCalledWith(expect.objectContaining({event_name:'compass_card_viewed',item_id:event.id}),
    expect.objectContaining({sessionId:'a1'}));
  await fireEvent.press(view.getByText('View event'));
  expect(router.push).toHaveBeenCalledWith('/event/event-a');
  expect(post).toHaveBeenLastCalledWith('/api/compass/outcomes',expect.objectContaining({
    owner:expect.objectContaining({sessionId:'a1'}),body:{recommendationId:event.recommendationToken,stage:'viewed'},
  }));
});

it('does not count a refused view or a late acknowledgement for a corrected pick',async()=>{
  post.mockResolvedValueOnce({...ok,ok:false,status:409});
  let finish!:(value:typeof ok)=>void;
  post.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const view=await render(rail());
  await act(async()=>{measure[0]!(true);measure[1]!(true);});
  expect(analytics).not.toHaveBeenCalled();
  page([{...gem,recommendationToken:'c'.repeat(36)}]);
  await view.rerender(rail());
  await act(async()=>finish(ok));
  expect(analytics).not.toHaveBeenCalled();
  await act(async()=>measure.at(-1)!(true));
  expect(analytics).toHaveBeenCalledTimes(1);
});

it.each(['sign-in','corrected page','withdrawn page'])('ignores retained actions and measurements after %s',async reason=>{
  const view=await render(rail());
  const button=view.getByText('View event');
  let target=button;
  while(!target.props.onPress && !target.props.onClick && target.parent) target=target.parent;
  const press=target.props.onPress ?? target.props.onClick;
  expect(typeof press).toBe('function');
  analytics.mockClear();
  // The finger goes down here. A refresh keeps the button, so only a press that
  // began on the earlier page is an old one.
  await fireEvent(button,'pressIn');
  if (reason==='sign-in') login('a2');
  else {
    page([{...event,recommendationToken:'d'.repeat(36)}],reason!=='withdrawn page');
    await view.rerender(rail());
  }
  await act(async()=>{measure[0]?.(true);press();});
  expect(router.push).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
  expect(analytics).not.toHaveBeenCalled();
});

it('withholds mismatched gem destinations and ambiguous source receipts',async()=>{
  const conflict={...gem,data:{id:'wrong'}};
  page([conflict,event,{...event,recommendationToken:'different'.repeat(4)}]);
  const view=await render(rail());
  expect(view.queryByText('Cafe')).toBeNull();
  expect(view.queryByText('Night market')).toBeNull();
  expect(measure).toHaveLength(0);
  expect(analytics).not.toHaveBeenCalled();
});

it('restores an optimistic hide on a negative acknowledgement and emits no success',async()=>{
  let finish!:(value:{ok:true;status:number;json:()=>Promise<{updated:boolean}>})=>void;
  post.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const view=await render(rail());
  let target=view.getByText('View event');
  while(!target.props.onPress && !target.props.onClick && target.parent) target=target.parent;
  const retained=target.props.onPress ?? target.props.onClick;
  await fireEvent.press(view.getAllByLabelText('More options')[0]!);
  await fireEvent.press(view.getByText('Hide this'));
  await act(async()=>retained());
  expect(router.push).not.toHaveBeenCalled();
  expect(view.queryByText('Night market')).toBeNull();
  expect(post).toHaveBeenCalledWith('/api/compass/feedback',expect.objectContaining({
    owner:expect.objectContaining({sessionId:'a1'}),body:expect.objectContaining({action:'hide_this',recommendationId:event.recommendationToken,servedItemId:event.id}),
  }));
  await act(async()=>finish({ok:true,status:200,json:async()=>({updated:false})}));
  expect(view.getByText('Night market')).toBeTruthy();
  expect(analytics).not.toHaveBeenCalled();
});

/** The iOS dismissal report of the open menu; read it before the menu closes. */
const menuGone=(root:any):(()=>void)|undefined=>{
  const find=(node:any):any=>!node||typeof node==='string'?null:node.props?.onRequestClose?node:(node.children??[]).map(find).find(Boolean);
  return find(root)?.props.onDismiss;
};
it('forgets a pending explanation on correction even when the item ID stays the same',async()=>{
  let finish!:(value:typeof ok)=>void;
  post.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const view=await render(rail());
  await fireEvent.press(view.getAllByLabelText('More options')[0]!);
  const gone=menuGone(view.container);
  await fireEvent.press(view.getByText('Why am I seeing this?'));
  await act(async()=>gone?.());
  expect(post).toHaveBeenCalledWith('/api/compass/why/'+event.recommendationToken,
    expect.objectContaining({owner:expect.objectContaining({sessionId:'a1'})}));
  page([{...event,recommendationToken:'z'.repeat(36)}]);
  await view.rerender(rail());
  await act(async()=>finish({...ok,json:async()=>({explanation:'Retired explanation'})}));
  expect(view.queryByText('Retired explanation')).toBeNull();
  expect(view.queryByText('Why am I seeing this?')).toBeNull();
});

it('never transfers a pending report to a second login',async()=>{
  let finish!:(value:typeof ok)=>void;
  post.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const view=await render(rail());
  await fireEvent.press(view.getAllByLabelText('More options')[1]!);
  await fireEvent.press(view.getByText('Report'));
  expect(post).toHaveBeenCalledTimes(1);
  login('a2');
  await act(async()=>finish({...ok,json:async()=>({updated:true})}));
  expect(post).toHaveBeenCalledTimes(1);
  expect(analytics).not.toHaveBeenCalled();
});

it('sends the underlying gem to moderation using the initiating login',async()=>{
  post.mockResolvedValueOnce({...ok,json:async()=>({updated:true})})
    .mockResolvedValueOnce({...ok,status:200,json:async()=>({ok:true,alreadyReported:false})});
  const view=await render(rail());
  await fireEvent.press(view.getAllByLabelText('More options')[1]!);
  await fireEvent.press(view.getByText('Report'));
  expect(post).toHaveBeenLastCalledWith('/api/hidden-gems/cafe/report',expect.objectContaining({
    owner:expect.objectContaining({sessionId:'a1'}),body:expect.objectContaining({reason:'other'}),
  }));
  expect(view.queryByText('Cafe')).toBeNull();
  expect(analytics).toHaveBeenCalledTimes(1);
});

it.each([true,false])('uses the real place ID and waits for a moderation receipt (%s)',async accepted=>{
  const id='00000000-0000-4000-8000-000000000007';
  page([{...event,id:'place:'+id,type:'place'}]);
  post.mockResolvedValueOnce({...ok,status:200,json:async()=>({updated:true})})
    .mockResolvedValueOnce({...ok,status:200,json:async()=>accepted?{reportId:'saved'}:{}});
  const view=await render(rail());
  await fireEvent.press(view.getByLabelText('More options'));
  await fireEvent.press(view.getByText('Report'));
  expect(post).toHaveBeenLastCalledWith('/api/reports',expect.objectContaining({
    owner:expect.objectContaining({sessionId:'a1'}),body:expect.objectContaining({target_id:id,target_type:'place',reason_code:'other'}),
  }));
  expect(Boolean(view.queryByText('Night market'))).toBe(!accepted);
  expect(analytics).toHaveBeenCalledTimes(accepted?1:0);
});

it('drops a pick withdrawn while the app was in the background',async()=>{
  jest.mocked(useCompassFeed).mockImplementation(jest.requireActual('../../../hooks/compass/useCompassFeed.ts').useCompassFeed);
  const original = AppState.addEventListener;
  const listen = jest.fn<ReturnType<typeof original>, Parameters<typeof original>>().mockReturnValue({remove:jest.fn()});
  AppState.addEventListener = listen;
  try {
    const answer=(...items:object[])=>({ok:true,status:200,json:async()=>({fallback:false,compassEnabled:true,nextCursor:null,
      sections:[{name:'compass_picks',total:items.length,items}]})});
    const reads=()=>post.mock.calls.filter(([path])=>path.startsWith('/api/compass/feed/section/compass_picks'));
    post.mockResolvedValue(answer(event) as never);
    const view=await render(rail());
    expect(view.getByText('Night market')).toBeTruthy();
    expect(reads()).toHaveLength(1);
    post.mockResolvedValue(answer() as never);
    jest.setSystemTime(Date.now()+61_000);
    await act(async()=>{
      for(const state of ['background','active']) for(const [kind,run] of [...listen.mock.calls]) if(kind==='change') (run as (s:string)=>void)(state);
    });
    expect(reads()).toHaveLength(2);
    expect(view.queryByText('Night market')).toBeNull();
    await view.unmount();
  } finally { AppState.addEventListener = original; }
});

it('still sends a report when the feed is replaced while the feedback is on its way',async()=>{
  let finish!:(value:typeof ok)=>void;
  post.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}))
    .mockResolvedValueOnce({...ok,status:200,json:async()=>({ok:true,alreadyReported:false})} as never);
  const view=await render(rail());
  await fireEvent.press(view.getAllByLabelText('More options')[1]!);
  await fireEvent.press(view.getByText('Report'));
  page([{...event,recommendationToken:'z'.repeat(36)}]);
  await view.rerender(rail());
  await act(async()=>finish({...ok,json:async()=>({updated:true})}));
  expect(post).toHaveBeenLastCalledWith('/api/hidden-gems/cafe/report',expect.objectContaining({
    owner:expect.objectContaining({sessionId:'a1'})}));
});

it('shows on a returned pick why its report failed, until another choice succeeds',async()=>{
  post.mockResolvedValueOnce({...ok,json:async()=>({updated:true})}).mockRejectedValueOnce(new Error('offline'));
  const view=await render(rail());
  await fireEvent.press(view.getAllByLabelText('More options')[1]!);
  await fireEvent.press(view.getByText('Report'));
  await act(async()=>{});
  expect(view.getByText('Cafe')).toBeTruthy();
  expect(view.getAllByText('Could not send the report. Try again.')).toHaveLength(1);
  post.mockResolvedValueOnce({...ok,status:200,json:async()=>({updated:true})} as never);
  await fireEvent.press(view.getAllByLabelText('More options')[1]!);
  await fireEvent.press(view.getByText('Too expensive'));
  await act(async()=>{});
  expect(view.queryByText('Could not send the report. Try again.')).toBeNull();
});

it('keeps the heading, with a short line, after the last pick is hidden',async()=>{
  page([event]);
  post.mockResolvedValue({...ok,status:200,json:async()=>({updated:true})} as never);
  const view=await render(rail());
  await fireEvent.press(view.getByLabelText('More options'));
  await fireEvent.press(view.getByText('Hide this'));
  await act(async()=>{});
  expect(view.queryByText('Night market')).toBeNull();
  expect(view.getByText('Compass Picks')).toBeTruthy();
  expect(view.getByText('No more picks')).toBeTruthy();
  page([]);
  await view.rerender(rail());
  expect(view.queryByText('Compass Picks')).toBeNull();
});

it('still sends a report when a block or another hide refreshes the caches meanwhile',async()=>{
  let finish!:(value:typeof ok)=>void;
  post.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}))
    .mockResolvedValueOnce({...ok,status:200,json:async()=>({ok:true,alreadyReported:false})} as never);
  const view=await render(rail());
  await fireEvent.press(view.getAllByLabelText('More options')[1]!);
  await fireEvent.press(view.getByText('Report'));
  await act(async()=>invalidateDiscoveryCaches());
  await act(async()=>finish({...ok,json:async()=>({updated:true})}));
  expect(post).toHaveBeenCalledTimes(2);
  const [path,options]=post.mock.calls[1]!;
  expect(path).toBe('/api/hidden-gems/cafe/report');
  // The transport asks this owner again before it sends.
  expect(options?.owner?.isCurrent()).toBe(true);
  login('a2');
  expect(options?.owner?.isCurrent()).toBe(false);
});
