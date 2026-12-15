import React from 'react';
import {act, fireEvent, render, screen} from '@testing-library/react-native';
import EarningsScreen from '../earnings';
import {captureMessagingOwnerRequest} from '../../../src/services/messagingOwnerRequest';
import {fetchOwnedApi} from '../../../src/services/ownedApiRequest';
import {noteDiscoveryViewer} from '../../../src/services/discoveryViewerScope';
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
