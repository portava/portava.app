import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import CompassSettings from '../../../../app/compass-settings.tsx';
import {
  _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession, invalidateDiscoveryCaches,
} from '../../../services/discoveryViewerScope.ts';
import {
  disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession,
} from '../../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: Deliver real owner change events without connecting the mobile SDK.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured:true, supabase:{auth:{listeners,
    onAuthStateChange(listener:unknown) {
      listeners.add(listener);
      return {data:{subscription:{unsubscribe:()=>listeners.delete(listener)}}};
    },
  }}};
});
// NOTE: Only local fixture sessions may authorize the intercepted requests.
jest.mock('../../../services/apiToken.ts', () => ({ freshToken: async () => mockToken }));
// NOTE: The test renderer has no native screen insets.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

const oldBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const oldFetch = globalThis.fetch;
const oldState = AppState.currentState;
const historyLabel = 'Use event & trip history';
const command = '11111111-1111-4111-a111-111111111111';
const defaults = {use_history:true, use_location:false, use_chosen_city:true, use_trip_data:false,
  use_saved_items:true, show_buddy_recommendations:false, show_people_recommendations:false,
  allow_smart_notifications:false, onboarding_completed:true};
let settings: typeof defaults;
let mockToken: string;
let stored: boolean;
let reads: string[];
let writes: Array<{path:string;body:Record<string,unknown>}>;
let intercept: (path:string, request:RequestInit) => Response | Promise<Response> | undefined;
let grant: {receipt:string;granted_s:number;until_s:number;revoked_at:string|null} | null;
function reply(value:unknown, status=200) { return new Response(JSON.stringify(value), {status}); }
function consent(surface:string) {
  return {surface,nextCommand:command,historyEnabled:stored && settings.use_history,
    grant:surface==='pulse'?grant:null,disclosure:{version:'v1',text:'Use history for recommendations.'}};
}
function changeLogin(id:string) {
  const session=observedOwnerSession(id,'second');
  mockToken=session.access_token;
  emitObservedAuthEvent('SIGNED_IN',session);
  setDiscoveryViewerFromSession(id);
}
beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(()=>{});
  AppState.currentState='active';
  mockToken=seedObservedOwnerSession('alice','first').access_token;
  setDiscoveryViewerFromSession('alice');
  process.env.EXPO_PUBLIC_API_BASE_URL='https://api.test';
  settings={...defaults};
  stored=true;
  reads=[];
  writes=[];
  grant=null;
  intercept=()=>undefined;
  globalThis.fetch=async (input, request={})=>{
    const url=new URL(String(input));
    if(url.origin!=='https://api.test'||!url.pathname.startsWith('/api/compass/')) throw new Error('unexpected request');
    const path=url.pathname.slice('/api/compass/'.length);
    const body=JSON.parse(String(request.body??'{}'));
    const read=(request.method??'GET')==='GET';
    if(read) reads.push(path);
    else writes.push({path,body});
    const result=intercept(path,request);
    if(result) return result;
    if(path==='settings'){
      if(!read){ settings={...settings,...body}; stored=true; if(!settings.use_history) grant=null; }
      return reply({settings,stored});
    }
    if(path.endsWith('/consent')){
      if(read) return reply(consent(path.split('/')[2]!));
      grant=body.action==='withdraw'?null:{receipt:command,granted_s:Math.floor(Date.now()/1000),until_s:body.until_s,revoked_at:null};
      return reply({command,status:'published'});
    }
    return reply({ok:true});
  };
});
afterEach(()=>{
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
  globalThis.fetch=oldFetch;
  AppState.currentState=oldState;
  if(oldBase===undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL=oldBase;
});
async function confirmReset() {
  await fireEvent.press(screen.getByText('Reset personalisation'));
  const confirm=jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.find(b=>b.text==='Reset')?.onPress;
  if(!confirm) throw new Error('missing confirmation');
  return confirm;
}
const paths=()=>writes.map(w=>w.path);
it.each(['offline','incomplete'])('withholds unknown switches on %s and allows retry without granting consent', async failure=>{
  intercept=path=>path==='settings'?(failure==='offline'?reply({},503):reply({settings:{use_history:true}})):undefined;
  await render(<CompassSettings/>);
  expect(screen.queryByText('Use trip data')).toBeNull();
  expect(screen.queryByLabelText('Allow Pulse history')).toBeNull();
  intercept=()=>undefined;
  await fireEvent.press(screen.getByText('Retry settings'));
  expect(screen.getByLabelText('Use trip data').props.value).toBe(false);
  expect(writes).toEqual([]);
});
it('keeps first access separate from history grants and confirms the explicit setting first',async()=>{
  stored=false;
  await render(<CompassSettings/>);
  expect(screen.queryByLabelText('Allow Pulse history')).toBeNull();
  await fireEvent.press(screen.getByText('Confirm history setting'));
  expect(screen.getByLabelText('Allow Pulse history').props.accessibilityState.disabled).toBe(true);
  expect(writes.filter(w=>w.path!=='analytics')).toEqual([{path:'settings',body:{use_history:true}}]);
});
it('shows pending without enabling history or sending another write until the server acknowledges it',async()=>{
  settings.use_history=false;
  let done!:(r:Response)=>void;
  intercept=(_,r)=>r.method==='PATCH'?new Promise<Response>(resolve=>{done=resolve;}):undefined;
  await render(<CompassSettings/>);
  const toggle=screen.getByLabelText(historyLabel).props.onChange;
  const event={nativeEvent:{value:true}};
  await act(async()=>{toggle(event); toggle(event);});
  expect(screen.getByLabelText(historyLabel).props.value).toBe(false);
  expect(screen.getByLabelText(historyLabel).props.disabled).toBe(true);
  expect(paths()).toEqual(['settings']);
  settings.use_history=true;
  await act(async()=>{done(reply({settings}));});
  expect(screen.getByLabelText(historyLabel).props.value).toBe(true);
  expect(paths()).toEqual(['settings','analytics']);
  expect(reads.filter(p=>p.endsWith('/consent'))).toHaveLength(4);
});
it.each(['rejected','partial','different'])('reconciles a %s acknowledgement without recording success or replaying the command',async fault=>{
  intercept=(_,r)=>{
    if(r.method!=='PATCH') return;
    if(fault==='partial'){
      settings.use_history=false;
      return reply({settings:{use_history:false},refreshRequired:true});
    }
    return fault==='rejected'?reply({},503):reply({settings});
  };
  await render(<CompassSettings/>);
  await fireEvent(screen.getByLabelText(historyLabel),'valueChange',false);
  expect(paths()).toEqual(['settings']);
  expect(reads.filter(p=>p==='settings')).toHaveLength(2);
  expect(screen.getByLabelText(historyLabel).props.value).toBe(settings.use_history);
  expect(screen.getByLabelText('Use current location').props.value).toBe(false);
  expect(Alert.alert).toHaveBeenCalledWith('Check your settings',expect.any(String));
});
it.each(['other','same account','privacy'])('retires a stored confirmation after a change of %s', async change=>{
  await render(<CompassSettings/>);
  const confirm=await confirmReset();
  await act(async()=>{if(change==='privacy')invalidateDiscoveryCaches();else changeLogin(change==='other'?'bob':'alice');});
  await act(async()=>{await confirm();});
  expect(writes).toEqual([]);
  expect(Alert.alert).toHaveBeenCalledTimes(1);
});
it('refuses a missing reset acknowledgement and confirms only a separate successful retry',async()=>{
  intercept=p=>p==='context'?reply({}):undefined;
  await render(<CompassSettings/>);
  const first=await confirmReset();
  await act(async()=>{await first();});
  expect(Alert.alert).toHaveBeenLastCalledWith('Reset incomplete',expect.any(String));
  intercept=()=>undefined;
  const second=await confirmReset();
  await act(async()=>{await second();});
  expect(Alert.alert).toHaveBeenLastCalledWith('Done',expect.any(String));
  expect(paths()).toEqual(['context','context']);
});
it('reads each surface once per decision, rechecks lost replies and rejects a stale withdraw',async()=>{
  await render(<CompassSettings/>);
  const card=()=>within(screen.getByTestId('event-consent-pulse'));
  await fireEvent.press(card().getByLabelText('7 days'));
  await fireEvent.press(card().getByLabelText('Allow Pulse history'));
  const button=card().getByLabelText('Withdraw Pulse consent');
  const old=button.props.onPress ?? button.props.onClick;
  expect(grant?.until_s).toBeGreaterThanOrEqual(Math.floor(Date.now()/1000)+7*86400-1);
  expect(screen.getByLabelText('Allow Trips/Plan history')).toBeTruthy();
  intercept=(p,r)=>{
    if(!p.endsWith('/consent')||r.method!=='POST') return;
    grant=null;
    return reply({},503);
  };
  await fireEvent.press(card().getByLabelText('Withdraw Pulse consent'));
  expect(card().getByText('History sharing is off')).toBeTruthy();
  await act(async()=>{await old();});
  expect(paths()).toEqual(Array(2).fill('settings/event-menu/pulse/consent'));
  expect(reads.filter(p=>p.endsWith('/consent'))).toHaveLength(6);
});

it.each(['read', 'write'])('drops a delayed %s after the same account signs back in',async phase=>{
  let finish!:(value:Response)=>void;
  intercept=(p,req)=>{
    if(p==='settings' && req.method===(phase==='read'?'GET':'PATCH'))
      return new Promise<Response>(resolve=>{finish=resolve;});
  };
  await render(<CompassSettings/>);
  if(phase==='write') await act(async()=>{
    screen.getByLabelText(historyLabel).props.onChange({nativeEvent:{value:false}});
  });
  intercept=()=>undefined;
  settings.use_location=true;
  await act(async()=>{changeLogin('alice');});
  expect(screen.getByLabelText('Use current location').props.value).toBe(true);
  await act(async()=>{finish(reply({stored:true,settings:{...defaults,use_history:false}}));});
  expect(screen.getByLabelText('Use current location').props.value).toBe(true);
  expect(paths()).toEqual(phase==='write'?['settings']:[]);
  expect(Alert.alert).not.toHaveBeenCalled();
});
it('allows withdrawal with an unavailable global read and withholds grant controls',async()=>{
  const now=Math.floor(Date.now()/1000);
  grant={receipt:command,granted_s:now-40,until_s:now+65,revoked_at:null};
  intercept=p=>p==='settings'?reply({},503):undefined;
  await render(<CompassSettings/>);
  expect(screen.queryByLabelText('Allow Trips/Plan history')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Withdraw Pulse consent'));
  expect(paths()).toEqual(['settings/event-menu/pulse/consent']);
  expect(screen.queryByLabelText('Withdraw Pulse consent')).toBeNull();
  expect(screen.queryByLabelText('Allow Pulse history')).toBeNull();
});
it('disabling and re-enabling global history cannot restore a prior surface grant',async()=>{
  const now=Math.floor(Date.now()/1000);
  grant={receipt:command,granted_s:now-40,until_s:now+65,revoked_at:null};
  await render(<CompassSettings/>);
  expect(screen.getByLabelText('Withdraw Pulse consent')).toBeTruthy();
  await fireEvent(screen.getByLabelText(historyLabel),'valueChange',false);
  expect(screen.queryByLabelText('Withdraw Pulse consent')).toBeNull();
  expect(screen.queryByLabelText('Allow Pulse history')).toBeNull();
  await fireEvent(screen.getByLabelText(historyLabel),'valueChange',true);
  expect(screen.queryByLabelText('Withdraw Pulse consent')).toBeNull();
  expect(screen.getByLabelText('Allow Pulse history').props.accessibilityState.disabled).toBe(true);
  expect(paths()).toEqual(['settings','analytics','settings','analytics']);
});
it('retires the old grant and callback at the exclusive expiry boundary', async()=>{
  jest.useFakeTimers();
  try {
    const now=1800080100;
    jest.setSystemTime(now*1000);
    grant={receipt:command,granted_s:now-1,until_s:now+1,revoked_at:null};
    await render(<CompassSettings/>);
    const button=screen.getByLabelText('Withdraw Pulse consent');
    const old=button.props.onPress??button.props.onClick;
    await act(async()=>{jest.advanceTimersByTime(999);});
    expect(screen.getByLabelText('Withdraw Pulse consent')).toBeTruthy();
    await act(async()=>{jest.advanceTimersByTime(1);});
    expect(screen.queryByLabelText('Withdraw Pulse consent')).toBeNull();
    await act(async()=>{await old();});
    expect(writes).toEqual([]);
    expect(screen.getByLabelText('Allow Pulse history').props.accessibilityState.disabled).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});
