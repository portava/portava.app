import React from 'react';
import { AppState } from 'react-native';
import { readFileSync } from 'node:fs';
import {act, fireEvent, render, screen} from '@testing-library/react-native';
import EarningsScreen from '../earnings';
import {captureMessagingOwnerRequest} from '../../../src/services/messagingOwnerRequest';
import {fetchOwnedApi} from '../../../src/services/ownedApiRequest';
import {noteDiscoveryViewer} from '../../../src/services/discoveryViewerScope';
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock('../../../src/services/messagingOwnerRequest',()=>({...jest.requireActual('../../../src/services/messagingOwnerRequest'),captureMessagingOwnerRequest:jest.fn()}));
jest.mock('../../../src/services/ownedApiRequest',()=>({...jest.requireActual('../../../src/services/ownedApiRequest'),fetchOwnedApi:jest.fn()}));
const api=jest.mocked(fetchOwnedApi);
const response=(body:object,status=200)=>({ok:status===200,status,json:async()=>body});
beforeEach(()=>{
  noteDiscoveryViewer('u:first');
  api.mockReset();
  jest.mocked(captureMessagingOwnerRequest).mockReturnValue({ownerId:'first',sessionId:'s',isCurrent:()=>true,invalidate:()=>{}});
});
it('renders each unit and the original correction separately, clears private results when the viewer changes',async()=>{
  const base={sourceLedger:'creator_earning_entries',unitKind:'currency',unitCode:'USD',provisional:123,held:12,reversedNet:-5,lifetimeNet:130};
  api.mockResolvedValueOnce(response({earnings:[base,{...base,sourceLedger:'intel_reward_ledger',unitKind:'qiu',unitCode:'QIU',provisional:0.25}],
    entries:[{...base,entryId:'e',amount:-5,status:'reversed',entryReason:'refund_correction',occurredAt:'2026-12-12'}]}))
    .mockResolvedValueOnce(response({payoutEligibility:{status:'undecided',payable:false}}))
    .mockResolvedValueOnce(response({error:'feature_disabled'},404));
  await render(<EarningsScreen/>);
  expect(await screen.findByText('Payout eligibility is undecided.')).toBeTruthy();
  for(const label of ['Provisional USD 1.23','Held USD 0.12','Net reversals USD -0.05','Provisional 0.25 QIU','USD -0.05 · refund correction'])expect(screen.getByText(label)).toBeTruthy();
  await act(()=>noteDiscoveryViewer('u:second'));
  expect(await screen.findByText('Creator earnings are turned off.')).toBeTruthy();
  expect(screen.queryByText('Provisional USD 1.23')).toBeNull();
  expect(screen.queryByText('No earnings recorded.')).toBeNull();
});
it('distinguishes an unreadable ledger from an empty one and permits retry',async()=>{
  api.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(response({earnings:[],entries:[]})).mockResolvedValueOnce(response({},503));
  await render(<EarningsScreen/>);
  await screen.findByText('Your earnings could not be loaded.');
  await fireEvent.press(screen.getByText('Refresh earnings'));
  expect(await screen.findByText('No earnings recorded.')).toBeTruthy();
  expect(await screen.findByText('Payout eligibility is unavailable.')).toBeTruthy();
});

function transitions() {
  const handlers = new Set<(state:string)=>void>();
  jest.spyOn(AppState,'addEventListener').mockImplementation((event,callback)=>{
    const fn=callback as (state:string)=>void;
    if(event==='change') handlers.add(fn);
    return {remove:()=>{handlers.delete(fn);}};
  });
  return (state:string)=>act(async()=>{handlers.forEach(fn=>fn(state));});
}
afterEach(()=>{jest.restoreAllMocks();});

const eligibility={payoutEligibility:{status:'undecided',payable:false}};
const grant=()=>response(eligibility);
const fixture={sourceLedger:'creator_earning_entries',unitKind:'currency',unitCode:'USD',reversedNet:0};
const original={earnings:[{...fixture,provisional:7000,held:0,lifetimeNet:7000}],entries:[]};

it('clears earnings while hidden and refuses a late eligibility reply after the feature is withdrawn',async()=>{
  const move=transitions();
  let finish!:(r:ReturnType<typeof response>)=>void;
  api.mockResolvedValueOnce(response(original)).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}))
    .mockResolvedValueOnce(response({error:'feature_disabled'},404));
  await render(<EarningsScreen/>);
  expect(await screen.findByText('Provisional USD 70.00')).toBeTruthy();
  await move('inactive'); await move('active');
  expect(api).toHaveBeenCalledTimes(2);
  await move('background');
  expect(screen.queryByText(/USD|Checking payout/)).toBeNull();
  expect(api.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  await move('active'); await move('active');
  expect(await screen.findByText('Creator earnings are turned off.')).toBeTruthy();
  await act(async()=>{finish(grant());});
  expect(screen.queryByText(/USD|Payout eligibility/)).toBeNull();
  expect(api).toHaveBeenCalledTimes(3);
});
it('rejects a late balance after returning to a newer private review',async()=>{
  const move=transitions();
  let finish!:(r:ReturnType<typeof response>)=>void;
  api.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}))
    .mockResolvedValueOnce(response({earnings:[{...fixture,provisional:0,held:7000,lifetimeNet:7000}],entries:[]}))
    .mockResolvedValueOnce(grant());
  await render(<EarningsScreen/>);
  await move('background'); await move('active');
  await act(async()=>{finish(response(original));});
  expect(screen.queryByText('Provisional USD 70.00')).toBeNull();
  expect(screen.getByText('Held USD 70.00')).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(3);
});

// When the mounted database test exports its synthetic HTTP responses, exercise
// the private view on the exact hold, restoration and reversal records it wrote.
if (process.env.CREATOR_REVIEW_EXPORT) {
  const source=JSON.parse(readFileSync(process.env.CREATOR_REVIEW_EXPORT,'utf8'));
  it('renders both creators’ actual correction history across returns without transferring credit',async()=>{
    const move=transitions();
    for (const key of ['original','held','released','reversed','other','disputed','restored']) {
      api.mockResolvedValueOnce(response(source[key])).mockResolvedValueOnce(grant());
    }
    await render(<EarningsScreen/>);
    expect(await screen.findByText('Provisional USD 70.00')).toBeTruthy();
    async function resume() {
      await move('background');
      expect(screen.queryByText(/USD|Payout eligibility/)).toBeNull();
      await move('active');
      expect(await screen.findByText('Payout eligibility is undecided.')).toBeTruthy();
    }
    await resume();
    expect(screen.getByText('Held USD 70.00')).toBeTruthy();
    expect(screen.getByText('Provisional USD 0.00')).toBeTruthy();
    await resume();
    expect(screen.getByText('Provisional USD 70.00')).toBeTruthy();
    await resume();
    expect(screen.getByText('Lifetime total USD 0.00')).toBeTruthy();
    expect(screen.getByText('USD -70.00 · reversal')).toBeTruthy();
    expect(screen.getByText('USD 70.00 · revenue share')).toBeTruthy();
    jest.mocked(captureMessagingOwnerRequest).mockReturnValue({ownerId:'second',sessionId:'s2',isCurrent:()=>true,invalidate:()=>{}});
    await act(()=>noteDiscoveryViewer('u:second'));
    expect(await screen.findByText('Provisional USD 28.00')).toBeTruthy();
    expect(screen.queryByText(/70\.00|reversal$/)).toBeNull();
    await resume();
    expect(screen.getByText('Held USD 28.00')).toBeTruthy();
    expect(screen.queryByText(/private-dispute-note/)).toBeNull();
    await resume();
    expect(screen.getByText('Provisional USD 28.00')).toBeTruthy();
    expect(screen.getByText('Held USD 0.00')).toBeTruthy();
    expect(api.mock.calls.map(([,options])=>options?.owner?.ownerId)).toEqual([...Array(8).fill('first'),...Array(6).fill('second')]);
  });
}
