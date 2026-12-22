import React from 'react';
import {Alert} from 'react-native';
import {act,fireEvent,render,screen} from '@testing-library/react-native';
import ServiceCases from '../admin/service-cases';
import {decideSegmentCase,getPaymentCaseEvidence,listSegmentCases,listServiceAppeals,readSegmentCaseReaders} from '../../../src/services/rentABuddy';

// NOTE: intentionally exhaustive — the screen reads only useRequireAdmin; the real hook
// pulls in expo-router and the Supabase-backed session context.
jest.mock('../../../src/hooks/useRequireAdmin',()=>({useRequireAdmin:()=>false}));
// NOTE: intentionally exhaustive — these five calls are the screen's whole service
// boundary, and each test sets its own response; the real module reaches the API client.
jest.mock('../../../src/services/rentABuddy',()=>({
  decideSegmentCase:jest.fn(),getPaymentCaseEvidence:jest.fn(),listSegmentCases:jest.fn(),listServiceAppeals:jest.fn(),
  readSegmentCaseReaders:jest.fn(async()=>({ok:true,data:{otherAdministrator:true}})),
}));
// NOTE: intentionally exhaustive — only useSafeAreaInsets is used; the full module
// needs native init that jest does not have.
jest.mock('react-native-safe-area-context',()=>({useSafeAreaInsets:()=>({top:0,bottom:0,left:0,right:0})}));

it('reviews a fixed milestone, requires its tax credit receipt and restores the same decision after restart',async()=>{
  const evidence={acceptedTerms:{milestones:[{id:'arrival',label:'Arrival',amountMinor:1107},{id:'walk',label:'Walk',amountMinor:2593}],tipMinor:225},
    payments:[{paymentId:'original',state:'succeeded',currency:'USD',capturedMinor:4225,refundedMinor:0,refunds:[]}],
    taxReceipts:[{paymentId:'original',taxMinor:300,references:['tax-original']}],ledger:[]};
  const correction={paymentId:'original',deliveredMilestones:['arrival'],taxCreditMinor:212,taxReference:'credit-1'};
  (listServiceAppeals as jest.Mock).mockResolvedValue({ok:true,data:[]});
  (listSegmentCases as jest.Mock).mockResolvedValue({ok:true,data:[{id:'booking',reviewed_total_minor:3700,rab_served_segments:{
    began_at:'2040-08-01T10:00Z',ended_at:'2040-08-01T10:30Z',agreed_minor:1107,currency:'USD'}}]});
  (decideSegmentCase as jest.Mock).mockResolvedValue({ok:false,error:'network_error'});
  const alert=jest.spyOn(Alert,'alert').mockImplementation(()=>{});
  const open=async(data:unknown)=>{
    (getPaymentCaseEvidence as jest.Mock).mockResolvedValue({ok:true,data});
    const rendered=await render(<ServiceCases/>);
    await fireEvent.press(await screen.findByText('Settlement'));
    await fireEvent.press(await screen.findByText('Read payment evidence'));
    return rendered;
  };
  const apply=async()=>{
    await fireEvent.press(screen.getByText('Review settlement decision'));
    const confirm=alert.mock.lastCall?.[2]?.find(b=>b.text==='Apply decision');
    expect(confirm).toBeDefined();
    await act(async()=>{await confirm!.onPress?.();});
    expect(decideSegmentCase).toHaveBeenLastCalledWith('booking',1107,'partial',correction);
  };
  try {
    const view=await open(evidence);
    await fireEvent.press(await screen.findByText('Mark delivered · Arrival · 1107'));
    await fireEvent.changeText(screen.getByLabelText('Finance decision reference'),'partial');
    await fireEvent.changeText(screen.getByLabelText('Tax credit in minor units'),'212');
    expect(screen.getByText('Review settlement decision')).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Tax credit receipt reference'),'credit-1');
    await apply();
    await view.unmount();
    await open({...evidence,reviewedCorrection:{...correction,dueMinor:1107,reference:'partial'}});
    expect(await screen.findByText(/Recorded decision/)).toBeTruthy();
    await apply();
    expect(decideSegmentCase).toHaveBeenCalledTimes(2);
  } finally {alert.mockRestore();}
});

it('says that a hold is confidential, and lets Finance change its amount',async()=>{
  const served={began_at:'2040-08-01T10:00Z',ended_at:'2040-08-01T13:00Z',currency:'USD'};
  (listServiceAppeals as jest.Mock).mockResolvedValue({ok:true,data:[]});
  (listSegmentCases as jest.Mock).mockResolvedValue({ok:true,data:[
    {id:'hidden',internal_hold:true,reviewed_total_minor:6000,rab_served_segments:{...served,agreed_minor:6000}},
    {id:'ordinary',internal_hold:false,reviewed_total_minor:5000,rab_served_segments:{...served,agreed_minor:5000}}]});
  await render(<ServiceCases/>);
  await fireEvent.press(await screen.findByText('Settlement'));
  expect(await screen.findAllByText(/Confidential hold\. Neither person can see it/)).toHaveLength(1);
  const [hidden,ordinary]=screen.getAllByLabelText('Service amount due in minor units');
  expect([hidden.props.value,hidden.props.editable,ordinary.props.value,ordinary.props.editable]).toEqual(['6000',true,'5000',false]);
});

it('tells the only administrator that nobody else decides their own cases, and never whether there is one',async()=>{
  (listServiceAppeals as jest.Mock).mockResolvedValue({ok:true,data:[]});
  (listSegmentCases as jest.Mock).mockResolvedValue({ok:true,data:[]});
  for(const [readers,times] of [[{ok:true,data:{otherAdministrator:false}},1],[{ok:true,data:{otherAdministrator:true}},0],[{ok:false,error:'network_error'},0]] as const){
    (readSegmentCaseReaders as jest.Mock).mockResolvedValueOnce(readers);
    const view=await render(<ServiceCases/>);
    await fireEvent.press(await screen.findByText('Settlement'));
    expect(await screen.findByText('No open segment settlements')).toBeTruthy();
    expect(screen.queryAllByText(/You are the only active administrator/)).toHaveLength(times);
    await view.unmount();
  }
});
