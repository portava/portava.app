import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeReturnSetupSheet } from '../safeReturn/SafeReturnSetupSheet.tsx';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => mockToken,
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({top:0,left:0,bottom:0,right:0}),
}));

let mockToken = '';
const originalFetch = global.fetch;
const originalURL = process.env.EXPO_PUBLIC_API_BASE_URL;
const close = jest.fn(), started = jest.fn();
const response = (body:unknown, status = 200) => ({status, ok: status < 300, json:async () => body});
const drafts: Array<Record<string,unknown>> = [];
const starts: string[] = [];
let create: () => unknown;
let start: () => unknown;
function signIn(id:string) {
  mockToken = observedOwnerAccessToken(id, 'session-'+id);
  setDiscoveryViewerFromSession(id);
  seedObservedOwnerSession(id,'session-'+id);
}
beforeEach(() => {
  signIn('first');
  jest.spyOn(Alert,'alert').mockImplementation(() => {});
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://safe.test';
  drafts.length = starts.length = 0;
  close.mockClear(); started.mockClear();
  create = () => response({ok:true, session:{id:'timer-a',status:'pending'}},201);
  start = () => response({ok:true, session:{id:'timer-a',status:'active'}});
  global.fetch = jest.fn(async (url, init: RequestInit = {}) => {
    const path = new URL(String(url),'https://safe.test').pathname;
    if (path.endsWith('/sessions/active')) return response({session:null});
    if (path.endsWith('/trusted-contacts')) return response({contacts:people});
    if (path.endsWith('/emergency-contacts')) return response({contacts:[{id:'sms-id',name:'SMS contact',phone:'synthetic',notifyMethod:'sms'}]});
    if (path.endsWith('/sessions')) { drafts.push(JSON.parse(String(init.body))); return create(); }
    if (path.endsWith('/start')) { starts.push(path); return start(); }
    throw new Error('unexpected path');
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup(); jest.restoreAllMocks(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  global.fetch = originalFetch;
  if (originalURL === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalURL;
});

let people: { userId:string; displayName:string|null; handle?:string|null }[];
beforeEach(() => { people = [{userId:'friend-id',displayName:'Trusted friend'}]; });
const sheet = (tripId?:string, visible = true, planItemId = 'plan') =>
  <SafeReturnSetupSheet visible={visible} onClose={close} onStarted={started} planItemId={planItemId} tripId={tripId} />;
const press = async (label:string) => fireEvent.press(await screen.findByText(label));
async function chooseFull() {
  await press('Full escalation');
  await press('Trusted friend');
  expect(screen.queryByText('SMS contact')).toBeNull();
}
const privateOnly = {escalationLevel:0,trustedCircleEnabled:false,liveShareEnabled:false,
  notifyHostEnabled:false,notifyTripCrewEnabled:false,contacts:[]};
test('Notify me only withdraws every grant including previously selected people', async () => {
  await render(sheet('trip'));
  await chooseFull();
  await press('Notify me only');
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject(privateOnly);
  expect(started).toHaveBeenCalledWith('timer-a');
});

test.each(['a failed token refresh', 'a sign-out'])('opens only for somebody signed in, after %s', async why => {
  openDiscoveryLease(null);
  if (why === 'a sign-out') disposeObservedOwnerSession();
  await render(sheet());
  if (why === 'a sign-out') {
    expect(Alert.alert).toHaveBeenCalledWith('Sign in required', expect.any(String));
    expect(close).toHaveBeenCalledTimes(1);
    return;
  }
  await press('Start Safe Return');
  expect(started).toHaveBeenCalledWith('timer-a');
  expect(Alert.alert).not.toHaveBeenCalled();
});

test('a contact who shows no name is saved under their handle, so later screens can say who it is', async () => {
  people = [{userId:'friend-id',displayName:null,handle:'ana_travels'}];
  await render(sheet());
  await press('Alert Trusted Circle');
  expect(screen.getAllByText(/ana_travels/)).toHaveLength(1); // once, and spoken as it is seen (291)
  expect(screen.getByRole('checkbox', {name:'@ana_travels'})).toBeTruthy();
  await press('@ana_travels');
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({contacts:[{contactUserId:'friend-id',contactName:'@ana_travels'}]});
});

test('alert only keeps selected people and removes hidden location and trip permissions', async () => {
  await render(sheet('trip'));
  await chooseFull();
  await press('Alert Trusted Circle');
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({escalationLevel:1,trustedCircleEnabled:true,liveShareEnabled:false,
    notifyHostEnabled:false,notifyTripCrewEnabled:false,contacts:[
      {contactUserId:'friend-id',canReceiveLiveLocation:false},

    ]});
});
test('location can be shared with the app contact but not SMS, host or crew without a trip', async () => {
  await render(sheet());
  await press('Alert + Share location');
  await press('Trusted friend');
  expect(screen.queryByText('SMS contact')).toBeNull();
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({liveShareEnabled:true,notifyHostEnabled:false,notifyTripCrewEnabled:false,
    contacts:[{contactUserId:'friend-id',contactMethod:'in_app',canReceiveLiveLocation:true}]});
});
test('no full-trip escalation control without a trip', async () => {
  await render(sheet());
  await screen.findByText('Notify me only');
  expect(screen.queryByText('Full escalation')).toBeNull();
});
test.each(['close','change viewer','change trip','change plan'])('%s drops selections and private note', async how => {
  const view = await render(sheet('trip'));
  await chooseFull();
  await fireEvent.changeText(view.getByPlaceholderText(/night market/),'Private note');
  if (how === 'close') await view.rerender(sheet('trip',false));
  if (how === 'change viewer') await act(async () => {signIn('second');});
  await view.rerender(sheet(how === 'change trip' ? 'other' : 'trip', true, how === 'change plan' ? 'next':'plan'));
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject(privateOnly);
  expect(drafts[0]).not.toHaveProperty('emergencyNote');
});
test('does not turn a location refusal back on when trip alerts are enabled', async () => {
  await render(sheet('trip'));
  await press('Alert + Share location');
  await press('Trusted friend');
  await fireEvent(screen.getByLabelText('Share my approximate area'),'valueChange',false);
  await press('Full escalation');
  await fireEvent(screen.getByLabelText('Notify trip host'),'valueChange',false);
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({notifyTripCrewEnabled:true,notifyHostEnabled:false,liveShareEnabled:false,
    contacts:[{canReceiveLiveLocation:false}]});
});
describe('Discovery becomes anonymous for a while, as after a failed token refresh', () => {
  const leave = () => act(async () => {setDiscoveryViewerFromSession(null);});
  const back = (id = 'first') => act(async () => {setDiscoveryViewerFromSession(id);});
  test('while the setup is saved: the same form finishes it', async () => {
    let finish!: (v:unknown)=>void;
    create = () => new Promise(resolve => {finish = resolve;});
    await render(sheet('trip'));
    await fireEvent.changeText(await screen.findByPlaceholderText(/night market/),'Private note');
    await act(async () => { void fireEvent.press(screen.getByText('Start Safe Return')); });
    await waitFor(() => expect(drafts).toHaveLength(1));
    await leave(); await back();
    expect(screen.getByPlaceholderText(/night market/).props.value).toBe('Private note');
    await act(async () => {finish(response({ok:true,session:{id:'timer-a',status:'pending'}},201));});
    await waitFor(() => expect(started).toHaveBeenCalledWith('timer-a'));
    expect([drafts.length, starts.length]).toEqual([1,1]);
    expect(close).toHaveBeenCalledTimes(1);
  });
  test('before the setup is saved: the answers stay and it can still be started', async () => {
    await render(sheet('trip'));
    await chooseFull();
    await leave(); await back();
    await press('Start Safe Return');
    expect(drafts[0]).toMatchObject({escalationLevel:3,contacts:[{contactUserId:'friend-id'}]});
    expect(started).toHaveBeenCalledWith('timer-a');
  });
  test('a request that found no token leaves the form able to try again, and says so', async () => {
    await render(sheet('trip'));
    const token = mockToken;
    await screen.findByText('Start Safe Return');
    mockToken = ''; await leave();
    await press('Start Safe Return');
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('There was a problem', expect.any(String)));
    expect(drafts).toHaveLength(0);
    mockToken = token; await back();
    await press('Start Safe Return');
    expect(started).toHaveBeenCalledWith('timer-a');
  });
  test('the contacts that were read stay when they cannot be read again', async () => {
    await render(sheet('trip'));
    await chooseFull();
    const reads = () => (global.fetch as jest.Mock).mock.calls.filter(([url]) => String(url).endsWith('/trusted-contacts')).length;
    const answer = global.fetch, before = reads();
    global.fetch = jest.fn(async (url, init) => String(url).endsWith('/trusted-contacts') ? response({}, 503) : answer(url, init)) as unknown as typeof fetch;
    await leave();
    await waitFor(() => expect(reads()).toBeGreaterThan(0));
    await act(async () => {});
    expect(before).toBeGreaterThan(0);
    expect(screen.getByRole('checkbox',{name:'Trusted friend',checked:true})).toBeTruthy();
    global.fetch = answer; await back();
    await press('Start Safe Return');
    expect(drafts[0]).toMatchObject({escalationLevel:3,contacts:[{contactUserId:'friend-id'}]});
  });
  test('a new login of the same account, or another account, starts with an empty form', async () => {
    const view = await render(sheet('trip'));
    for (const next of ['new session', 'other account']) {
      await fireEvent.changeText(await screen.findByPlaceholderText(/night market/),'Private note');
      await leave();
      if (next === 'new session') { await back(); await act(async () => {emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('first','session-later'));}); }
      else await act(async () => {signIn('second');});
      await view.rerender(sheet('trip'));
      expect((await screen.findByPlaceholderText(/night market/)).props.value).toBe('');
    }
  });
});
test('a delayed create from a previous viewer cannot start a new timer', async () => {
  let finish!: (v:unknown)=>void;
  create = () => new Promise(resolve => {finish = resolve;});
  await render(sheet('trip'));
  const button = await screen.findByText('Start Safe Return');
  await act(async () => { void fireEvent.press(button); });
  await waitFor(() => expect(drafts).toHaveLength(1));
  await act(async () => {signIn('second');});
  await act(async () => {finish(response({ok:true,session:{id:'timer-a',status:'pending'}},201));});
  expect(starts).toEqual([]);
  expect(started).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});
test.each(['other timer','wrong status','failed response'])('requires an acknowledged start for this timer (%s)', async how => {
  start = () => response({ok:true,session:{id: how === 'other timer' ? 'timer-b' : 'timer-a',
    status:how === 'wrong status' ? 'cancelled' : 'active'}},how === 'failed response' ? 503 : 200);
  await render(sheet('trip'));
  await press('Start Safe Return');
  expect(starts).toHaveLength(1);
  expect(started).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

test.each(['invalid status','failed response','missing id'])('a bad creation receipt never starts a timer (%s)', async how => {
  create = () => response({ok:true, session:{id:how === 'missing id' ? '' : 'timer-a',
    status:how === 'invalid status' ? 'cancelled' : 'pending'}}, how === 'failed response' ? 503 : 201);
  await render(sheet());
  await press('Start Safe Return');
  expect(starts).toEqual([]);
  expect(started).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

test('selected permissions are announced and reflected in the same review', async () => {
  const view = await render(sheet('trip'));
  await chooseFull();
  expect(view.getByRole('radio',{name:'Full escalation',checked:true})).toBeTruthy();
  expect(view.getByRole('checkbox',{name:'Trusted friend',checked:true})).toBeTruthy();
  expect(view.getByRole('switch',{name:'Notify trip crew',checked:true})).toBeTruthy();
  await press('Notify me only');
  expect(view.queryByRole('switch')).toBeNull();
  await press('Alert Trusted Circle');
  expect(view.getByRole('checkbox',{name:'Trusted friend',checked:false})).toBeTruthy();
  expect(view.getByRole('button',{name:'Close Safe Return setup'})).toBeTruthy();
});

test('a pending start is single and a response after a plan change is ignored', async () => {
  let finish!: (v:unknown)=>void;
  start = () => new Promise(resolve => {finish = resolve;});
  const view = await render(sheet('trip'));
  const button = await screen.findByText('Start Safe Return');
  await act(async () => { void fireEvent.press(button); });
  await waitFor(() => expect(starts).toHaveLength(1));
  expect(view.getByRole('button',{name:'Start Safe Return',busy:true,disabled:true})).toBeTruthy();
  expect(started).not.toHaveBeenCalled();
  await view.rerender(sheet('trip',true,'other-plan'));
  await act(async () => { finish(response({ok:true,session:{id:'timer-a',status:'active'}})); });
  expect(starts).toHaveLength(1);
  expect(started).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

function planSheet(end:number|null) {
  return <SafeReturnSetupSheet visible onClose={close} onStarted={started} planItemId="plan" tripId="trip"
    planEndsAt={end === null ? null : new Date(end).toISOString()} />;
}

test('a matching preset and plan end never report two selected timers', async () => {
  const now=Date.now();
  jest.spyOn(Date,'now').mockReturnValue(now);
  const view=await render(planSheet(now+30*60000));
  await view.findByText('Until plan ends');
  expect(view.getByRole('radio',{name:'30 minutes',checked:true})).toBeTruthy();
  expect(view.getByRole('radio',{name:'Until plan ends',checked:false})).toBeTruthy();
  await press('Until plan ends');
  expect(view.getByRole('radio',{name:'30 minutes',checked:false})).toBeTruthy();
  expect(view.getByRole('radio',{name:'Until plan ends',checked:true})).toBeTruthy();
  await press('30 minutes');
  expect(view.getByRole('radio',{name:'Until plan ends',checked:false})).toBeTruthy();
  expect(view.getByRole('radio',{name:'30 minutes',checked:true})).toBeTruthy();
});

test('time spent reviewing contacts reduces only the plan-based timer',async()=>{
  const now=Date.now();
  const clock=jest.spyOn(Date,'now').mockReturnValue(now);
  const view=await render(planSheet(now+36*60000));
  await press('Until plan ends');
  clock.mockReturnValue(now+7*60000);
  await press('Alert Trusted Circle');
  await press('Trusted friend');
  expect(view.getByRole('radio',{name:'Until plan ends',checked:true})).toBeTruthy();
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({timerMinutes:29,tripId:'trip',planItemId:'plan'});
  expect(started).toHaveBeenCalledWith('timer-a');
});

test('selecting a preset after the plan ends option returns to a relative duration',async()=>{
  const now=Date.now();
  const clock=jest.spyOn(Date,'now').mockReturnValue(now);
  await render(planSheet(now+30*60000));
  await press('Until plan ends');
  await press('30 minutes');
  clock.mockReturnValue(now+12*60000);
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({timerMinutes:30});
});

test.each([4,0,-1])('a reviewed plan with %i minutes remaining requires a fresh timer choice',async minutes=>{
  const now=Date.now();
  const clock=jest.spyOn(Date,'now').mockReturnValue(now);
  await render(planSheet(now+30*60000));
  await press('Until plan ends');
  clock.mockReturnValue(now+(30-minutes)*60000);
  await press('Start Safe Return');
  expect(drafts).toEqual([]);
  expect(starts).toEqual([]);
  expect(started).not.toHaveBeenCalled();
  expect(jest.mocked(Alert.alert).mock.calls.at(-1)?.[0]).toBe('Choose another timer');
  await press('15 minutes');
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({timerMinutes:15});
});

test.each([5,480])('the permitted boundary of %i whole minutes is selectable',async minutes=>{
  const now=Date.now();
  jest.spyOn(Date,'now').mockReturnValue(now);
  await render(planSheet(now+minutes*60000));
  await press('Until plan ends');
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({timerMinutes:minutes});
});

test.each([4,481])('a plan end %i minutes away cannot become a different timer',async minutes=>{
  const now=Date.now();
  jest.spyOn(Date,'now').mockReturnValue(now);
  const view=await render(planSheet(now+minutes*60000));
  await view.findByText('Start Safe Return');
  expect(view.queryByText('Until plan ends')).toBeNull();
  expect(view.getByRole('radio',{name:'30 minutes',checked:true})).toBeTruthy();
});

const full = {escalationLevel:3,emergencyNote:'Near the night market',contacts:[{contactUserId:'friend-id'}]};
test.each([['moved',40],['no longer known',null]] as const)('a plan end that is %s discards only the choice of it',async(_how,minutes)=>{
  const now=Date.now();
  const view=await render(planSheet(now+33*60000));
  await press('Until plan ends');
  await chooseFull();
  await fireEvent.changeText(view.getByPlaceholderText(/night market/),'Near the night market');
  expect(view.queryByText(/end of this plan has changed/)).toBeNull();
  await view.rerender(planSheet(minutes && now+minutes*60000));
  expect(view.getByText(/end of this plan has changed\. Choose the timer again/)).toBeTruthy();
  expect(view.queryByRole('radio',{name:/minutes|hour|Until/,checked:true})).toBeNull();
  await press('Start Safe Return');
  expect(drafts).toEqual([]);
  expect(jest.mocked(Alert.alert).mock.calls.at(-1)?.[0]).toBe('Choose another timer');
  await press('30 minutes');
  expect(view.queryByText(/end of this plan has changed/)).toBeNull();
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({...full,timerMinutes:30});
});

test('a plan end that one poll could not read is still chosen when the next one reads it',async()=>{
  const now=Date.now();
  jest.spyOn(Date,'now').mockReturnValue(now);
  const view=await render(planSheet(now+33*60000));
  await press('Until plan ends');
  await view.rerender(planSheet(null));
  await view.rerender(planSheet(now+33*60000));
  expect(view.getByRole('radio',{name:'Until plan ends',checked:true})).toBeTruthy();
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({timerMinutes:33});
});

test('a timer that is being created is started though the plan end changes meanwhile',async()=>{
  let finish!: (v:unknown)=>void;
  create = () => new Promise(resolve => {finish = resolve;});
  const now=Date.now();
  const view=await render(planSheet(now+33*60000));
  await press('Until plan ends');
  const button = await screen.findByText('Start Safe Return');
  await act(async () => { void fireEvent.press(button); });
  await waitFor(() => expect(drafts).toHaveLength(1));
  await view.rerender(planSheet(null));
  await act(async () => {finish(response({ok:true,session:{id:'timer-a',status:'pending'}},201));});
  await waitFor(() => expect(started).toHaveBeenCalledWith('timer-a'));
  expect(starts).toHaveLength(1);
});

test('only in-app recipients can be selected and a contact alert needs a recipient', async () => {
  await render(sheet());
  await press('Alert Trusted Circle');
  await screen.findByText('Trusted friend');
  expect(screen.queryByText('SMS contact')).toBeNull();
  expect(screen.getByText(/SMS and email alerts are unavailable/)).toBeTruthy();
  expect((global.fetch as jest.Mock).mock.calls.some(([url]) => String(url).endsWith('/emergency-contacts'))).toBe(false);
  await press('Start Safe Return');
  expect(drafts).toHaveLength(0);
  expect(starts).toHaveLength(0);
  await press('Trusted friend');
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({ contacts: [{contactMethod:'in_app',contactUserId:'friend-id'}] });
  expect(JSON.stringify(drafts)).not.toMatch(/contactEmail|contactPhone|SMS contact/);
});

test('asks before chosen people and hours are dropped, and not when nothing was chosen', async () => {
  const alert = jest.mocked(Alert.alert);
  await render(sheet('trip'));
  await screen.findByText('Full escalation');
  await fireEvent.press(screen.getByLabelText('Close Safe Return setup'));
  expect(alert).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  await chooseFull();
  await fireEvent.press(screen.getByLabelText('Close Safe Return setup'));
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Discard your changes?']);
  expect(close).toHaveBeenCalledTimes(1);
});

test('asks nothing while the timer is being started: the form closes when that has succeeded', async () => {
  let answer!: (r: unknown) => void;
  create = () => new Promise((done) => { answer = done; });
  await render(sheet('trip'));
  await chooseFull();
  await act(async () => { void fireEvent.press(screen.getByText('Start Safe Return')); });
  await fireEvent(screen.getByText('Safe Return'), 'requestClose', {});
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await act(async () => { answer(response({ok:true, session:{id:'timer-a',status:'pending'}},201)); });
  expect(started).toHaveBeenCalledWith('timer-a');
  expect(close).toHaveBeenCalledTimes(1);
});
