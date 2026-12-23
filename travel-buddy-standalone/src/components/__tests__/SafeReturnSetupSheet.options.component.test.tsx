import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeReturnSetupSheet } from '../safeReturn/SafeReturnSetupSheet.tsx';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../services/__tests__/observedOwnerSessionFixture.ts';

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
    if (path.endsWith('/trusted-contacts')) return response({contacts:[{userId:'friend-id',displayName:'Trusted friend'}]});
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

function planSheet(end:number) {
  return <SafeReturnSetupSheet visible onClose={close} onStarted={started} planItemId="plan" tripId="trip"
    planEndsAt={new Date(end).toISOString()} />;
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

test('an edited plan end discards the previous choice and the private draft',async()=>{
  const now=Date.now();
  const view=await render(planSheet(now+33*60000));
  await press('Until plan ends');
  await chooseFull();
  await view.rerender(planSheet(now+40*60000));
  await view.findByText('Until plan ends');
  expect(view.getByRole('radio',{name:'30 minutes',checked:true})).toBeTruthy();
  await press('Start Safe Return');
  expect(drafts[0]).toMatchObject({...privateOnly,timerMinutes:30});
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
