import React from 'react';
import { AppState } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { act, renderHook } from '@testing-library/react-native';
import { useCompassFeed } from '../compass/useCompassFeed.ts';
import {
  _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession, invalidateDiscoveryCaches,
} from '../../services/discoveryViewerScope.ts';
import {
  disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession,
} from '../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: Drive the SDK event observer using fixture accounts without contacting a project.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: {auth: {listeners,
    onAuthStateChange(listener:unknown) {
      listeners.add(listener);
      return {data:{subscription:{unsubscribe:()=>listeners.delete(listener)}}};
    },
  }}};
});
// NOTE: Intercept native storage to detect any legacy account-only read or receipt written to disk.
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule:true, default:{ getItem:jest.fn(), setItem:jest.fn(), removeItem:jest.fn() },
}));
// NOTE: The viewer remains the same across replacement sign-ins.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({userId:'alice',isAuthed:true}) }));
// NOTE: Return only the token from the test login.
jest.mock('../../services/apiToken.ts', () => ({ freshToken: async () => mockToken }));

const disk=jest.mocked(require('@react-native-async-storage/async-storage').default);
const original=globalThis.fetch;
const oldBase=process.env.EXPO_PUBLIC_API_BASE_URL;
const initial={city:'Lisbon',section:'for_you',enabled:true};
let mockToken:string;
function feed(id:string,section='for_you'){
  return {sections:[{name:section,total:1,items:[{id,type:'place',category:'food',recommendationToken:'private-'+id}]}],
    fallback:false,compassEnabled:true,nextCursor:null};
}
function response(id:string,section?:string){
  return new Response(JSON.stringify(feed(id,section)));
}
function pending(){
  let resolve!:(response:Response)=>void;
  const promise=new Promise<Response>(done=>{resolve=done;});
  return {promise,resolve};
}
function mount(){
  return renderHook((props:typeof initial)=>useCompassFeed(props),{initialProps:initial});
}
beforeEach(()=>{
  process.env.EXPO_PUBLIC_API_BASE_URL='https://api.test';
  mockToken=seedObservedOwnerSession('alice','first').access_token;
  setDiscoveryViewerFromSession('alice');
  jest.clearAllMocks();
  disk.getItem.mockResolvedValue(JSON.stringify({_cachedAt:Date.now(),feed:feed('old-file')}));
  disk.removeItem.mockResolvedValue(undefined);
  disk.setItem.mockResolvedValue(undefined);
  globalThis.fetch=jest.fn(async()=>response('fresh'));
});
afterEach(()=>{
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
  globalThis.fetch=original;
  if(oldBase===undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL=oldBase;
});
it('does not read or display a saved personalized feed while disabled',async()=>{
  const view=await renderHook(()=>useCompassFeed({...initial,enabled:false}));
  expect(disk.getItem).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(view.result.current.data).toBeNull();
});
it('deletes the old account-only entry and keeps issued recommendations off disk',async()=>{
  const view=await mount();
  expect(view.result.current.data?.sections[0].items[0].id).toBe('fresh');
  expect(disk.removeItem).toHaveBeenCalledWith('compass_feed_cache:alice');
  expect(disk.getItem).not.toHaveBeenCalled();
  expect(disk.setItem).not.toHaveBeenCalled();
});
it.each(['city','section','opt-out','privacy','login'])('retires a visible page immediately on %s change',async kind=>{
  const view=await mount();
  const staleRefresh=view.result.current.refresh;
  expect(view.result.current.data?.sections[0].items[0].id).toBe('fresh');
  const next=pending();
  globalThis.fetch=jest.fn(()=>next.promise);
  if(kind==='privacy') await act(async()=>{invalidateDiscoveryCaches();});
  else if(kind==='login') await act(async()=>{
    const session=observedOwnerSession('alice','second');
    mockToken=session.access_token;
    emitObservedAuthEvent('SIGNED_IN',session);
  });
  else await view.rerender({...initial,...(kind==='city'?{city:'Cebu'}:kind==='section'?{section:'compass_picks'}:{enabled:false})});
  expect(view.result.current.data).toBeNull();
  await act(async()=>{void staleRefresh();});
  expect(globalThis.fetch).toHaveBeenCalledTimes(kind==='opt-out'?0:1);
  await act(async()=>{next.resolve(response('new',kind==='section'?'compass_picks':'for_you'));});
  if(kind==='opt-out') expect(view.result.current.data).toBeNull();
  else expect(view.result.current.data?.sections[0].items[0].id).toBe('new');
});
it.each([401,403,503])('retires cached picks on a %i and keeps retry available',async status=>{
  const view=await mount();
  globalThis.fetch=jest.fn(async()=>new Response('{}',{status}));
  await act(async()=>{await view.result.current.refresh();});
  expect(view.result.current.data).toBeNull();
  expect(view.result.current.error).toBe('http_'+status);
  await view.unmount();
  const next=pending();
  globalThis.fetch=jest.fn(()=>next.promise);
  const again=await mount();
  expect(again.result.current.data).toBeNull();
  await act(async()=>{next.resolve(response('restored'));});
  expect(again.result.current.data?.sections[0].items[0].id).toBe('restored');
});
it('rejects a different section and a reply from before privacy withdrawal',async()=>{
  const previous=pending();
  globalThis.fetch=jest.fn().mockReturnValueOnce(previous.promise).mockResolvedValueOnce(response('foreign','compass_picks'));
  const view=await mount();
  await act(async()=>{invalidateDiscoveryCaches();});
  await act(async()=>{previous.resolve(response('old'));});
  expect(view.result.current.data).toBeNull();
  expect(view.result.current.error).toBeTruthy();
  expect(globalThis.fetch).toHaveBeenCalledTimes(2);
});

it('does not resurrect a page across a disabled interval in the same session',async()=>{
  const view=await mount();
  expect(view.result.current.data).toBeTruthy();
  await view.rerender({...initial,enabled:false});
  const next=pending();
  globalThis.fetch=jest.fn(()=>next.promise);
  await view.rerender(initial);
  expect(view.result.current.data).toBeNull();
  await act(async()=>{next.resolve(response('after'));});
  expect(view.result.current.data?.sections[0].items[0].id).toBe('after');
});
it.each([59_999,60_000,-1])('bounds same-session reuse at an age of %i milliseconds',async elapsed=>{
  const start=Date.now();
  const time=jest.spyOn(Date,'now').mockReturnValue(start);
  try {
    const view=await mount();
    await view.unmount();
    time.mockReturnValue(start+elapsed);
    const next=pending();
    globalThis.fetch=jest.fn(()=>next.promise);
    const again=await mount();
    if(elapsed===59_999) expect(again.result.current.data?.sections[0].items[0].id).toBe('fresh');
    else expect(again.result.current.data).toBeNull();
    await act(async()=>{next.resolve(response('verified'));});
    expect(again.result.current.data?.sections[0].items[0].id).toBe('verified');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  } finally { time.mockRestore(); }
});

describe('returning to the app',()=>{
  const appState=(...states:string[])=>act(async()=>{
    for(const state of states) for(const [event,listener] of [...listen.mock.calls]) if(event==='change') (listener as (s:string)=>void)(state);
  });
  let listen:jest.SpyInstance; let clock:jest.SpyInstance; let now:number;
  beforeEach(()=>{
    now=Date.now();
    listen=jest.spyOn(AppState,'addEventListener').mockReturnValue({remove:jest.fn()} as never);
    clock=jest.spyOn(Date,'now').mockImplementation(()=>now);
  });
  afterEach(()=>{listen.mockRestore();clock.mockRestore();});
  const empty=()=>new Response(JSON.stringify({sections:[],fallback:false,compassEnabled:true,nextCursor:null}));
  const withdrawn=[['a withdrawal',empty],['a refusal',()=>new Response('{}',{status:503})]] as const;
  it.each(withdrawn)('reads once and removes the card after %s',async(_name,answer)=>{
    const view=await mount();
    expect(view.result.current.data?.sections[0].items[0].id).toBe('fresh');
    globalThis.fetch=jest.fn(async()=>answer());
    now+=61_000;
    await appState('inactive','background','inactive','active','active');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(view.result.current.data?.sections??[]).toEqual([]);
    await view.unmount();
  });
  it('does not read for a short absence or a system dialog (control)',async()=>{
    const view=await mount();
    globalThis.fetch=jest.fn(async()=>empty());
    now+=59_000;
    await appState('background','active');
    now+=61_000;
    await appState('inactive','active');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    await view.unmount();
  });
  it('leaves a covered screen until it is focused again',async()=>{
    let focused=true; const focus=new Set<()=>void>();
    const navigation={isFocused:()=>focused,addListener:(_event:string,run:()=>void)=>{focus.add(run);return()=>focus.delete(run);}};
    const view=await renderHook(()=>useCompassFeed(initial),{wrapper:({children}:{children:React.ReactNode})=>
      <NavigationContext.Provider value={navigation as never}>{children}</NavigationContext.Provider>});
    globalThis.fetch=jest.fn(async()=>empty());
    focused=false; now+=61_000;
    await appState('background','active');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    focused=true;
    await act(async()=>{for(const run of focus) run();});
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(view.result.current.data?.sections).toEqual([]);
    await view.unmount();
  });
});
