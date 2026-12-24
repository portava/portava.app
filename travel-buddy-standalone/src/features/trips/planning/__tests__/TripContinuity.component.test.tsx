import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Share} from 'react-native';
import {act,fireEvent,render,screen} from '@testing-library/react-native';
import {TripContinuity} from '../TripContinuity.tsx';
import {captureMessagingOwnerRequest} from '../../../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi} from '../../../../services/ownedApiRequest.ts';
import {noteDiscoveryViewer} from '../../../../services/discoveryViewerScope.ts';
import {tr} from '../../../../i18n/index.ts';
import {speaking} from '../../../../i18n/testing/speaking.ts';
jest.mock('../../../../services/messagingOwnerRequest',()=>({...jest.requireActual('../../../../services/messagingOwnerRequest'),captureMessagingOwnerRequest:jest.fn()}));
jest.mock('../../../../services/ownedApiRequest',()=>({...jest.requireActual('../../../../services/ownedApiRequest'),fetchOwnedApi:jest.fn()}));
const uid=(n:number)=>'fa000000-0000-4000-8000-'+String(n).padStart(12,'0');
const me=uid(1),trip=uid(2),place=uid(3),organizer=uid(4);
const view={version:2,organizer,status:'active',next:null,successors:[],pending:null,places:[{item:place,name:'Museum'}]};
const write=jest.mocked(fetchOwnedApi);
const ok=(body:object)=>({ok:true,status:200,json:async()=>body});
const tap=async(name:string)=>fireEvent.press(await screen.findByRole('button',{name}));
beforeEach(()=>{
  noteDiscoveryViewer('u:'+me);write.mockReset();
  jest.mocked(captureMessagingOwnerRequest).mockReturnValue({ownerId:me,sessionId:uid(10),isCurrent:()=>true,invalidate:()=>{}});
});
it('previews a scoped dated export privately and discards it on account switch',async()=>{
  const share=jest.spyOn(Share,'share').mockResolvedValue({action:'sharedAction'});
  write.mockResolvedValueOnce(ok(view)).mockResolvedValueOnce(ok({created_at:'2026-12-12',timezone:'UTC',scope:'selected_public_places',
    source_state:'visible_at_export',places:[{name:'Museum',city:'Lisbon',source_updated:'2026-12-10'}]}));
  await render(<TripContinuity tripId={trip} onChanged={()=>{}}/>);
  await tap('Copy, export or hand over this trip');await tap('Museum');await tap('Preview dated export');
  await screen.findByText(/Created 2026-12-12/);
  expect(share).not.toHaveBeenCalled();
  expect(write.mock.calls[1]?.[1]?.body).toEqual({version:2,items:[place]});
  await tap('Share this snapshot');expect(share).toHaveBeenCalledTimes(1);
  await act(()=>noteDiscoveryViewer('u:'+uid(9)));
  expect(screen.queryByText(/Created 2026-12-12/)).toBeNull();
  share.mockRestore();
});
it.each([
  ['en','selected_public_places',['Selected public places','Created 2026-12-12T09:30:00Z · Trip time zone UTC','Places visible at export. Availability and bookings require a new review.','Museum · Lisbon · Source updated 2026-12-10T08:00:00Z','Pier']],
  ['vi','selected_public_places',['Các địa điểm công khai đã chọn','Tạo lúc 09:30 UTC Thứ 7, 12 thg 12, 2026 · Múi giờ của chuyến đi: UTC','Đây là những địa điểm hiển thị vào lúc xuất. Tình trạng còn chỗ và lượt đặt cần được kiểm tra lại.','Museum · Lisbon · Nguồn cập nhật 08:00 UTC Thứ 5, 10 thg 12, 2026','Pier']],
  ['ar','selected_public_activities',['الأنشطة العامة المحددة','تاريخ الإنشاء: السبت، 12 ديسمبر 2026، 09:30 ص UTC · المنطقة الزمنية للرحلة: UTC','هذه هي الأماكن الظاهرة وقت التصدير. يجب التحقق من التوفر والحجوزات من جديد.','Museum · Lisbon · آخر تحديث للمصدر: الخميس، 10 ديسمبر 2026، 08:00 ص UTC','Pier']],
] as const)('shares the snapshot in the language of the person who sends it (%s)',async(locale,scope,lines)=>{
  const share=jest.spyOn(Share,'share').mockResolvedValue({action:'sharedAction'});
  write.mockResolvedValueOnce(ok(view)).mockResolvedValueOnce(ok({created_at:'2026-12-12T09:30:00Z',timezone:'UTC',scope,
    source_state:'visible_at_export',places:[{name:'Museum',city:'Lisbon',source_updated:'2026-12-10T08:00:00Z'},{name:'Pier',city:null,source_updated:null}]}));
  await render(<TripContinuity tripId={trip} onChanged={()=>{}}/>);
  await tap('Copy, export or hand over this trip');await tap('Museum');
  await speaking(locale,async()=>{await tap('Preview dated export');await screen.findByText(new RegExp(lines[0]));await tap(tr('tripPayments.shareThisSnapshot'));});
  expect(share).toHaveBeenCalledWith({message:lines.join('\n')});
  share.mockRestore();
});
it('sends acceptance for just the named successor and offer',async()=>{
  const offer=uid(5),changed=jest.fn();
  write.mockResolvedValueOnce(ok({...view,pending:{offer,successor:me}})).mockResolvedValueOnce(ok({version:3}));
  await render(<TripContinuity tripId={trip} onChanged={changed}/>);
  await tap('Copy, export or hand over this trip');
  expect(screen.queryByText('Withdraw handover offer')).toBeNull();
  await tap('Accept organizer role');
  await screen.findByText('Organizer handover accepted.');
  expect(write.mock.calls[1]?.[1]?.body).toMatchObject({version:2,action:'accept',successor:me,offer});
  expect(changed).toHaveBeenCalledTimes(1);
});

it('reuses the original copy command after a lost reply and a remount',async()=>{
  const store=new Map<string,string>();
  const read=jest.spyOn(AsyncStorage,'getItem').mockImplementation(async key=>store.get(key)??null);
  const save=jest.spyOn(AsyncStorage,'setItem').mockImplementation(async(key,value)=>{store.set(key,value);});
  try {
    write.mockResolvedValueOnce(ok(view)).mockRejectedValueOnce(new Error('response interrupted')).mockResolvedValueOnce(ok(view)).mockResolvedValueOnce(ok({trip:uid(12)}));
    const first=await render(<TripContinuity tripId={trip} onChanged={()=>{}}/>);
    await tap('Copy, export or hand over this trip');await tap('Museum');await tap('Create private draft');
    await screen.findByText('Read the current trip before trying again.');
    await first.unmount();
    await render(<TripContinuity tripId={trip} onChanged={()=>{}}/>);
    await tap('Copy, export or hand over this trip');await tap('Museum');await tap('Create private draft');
    await screen.findByText('Open copied trip');
    expect(write.mock.calls[1]?.[1]?.body).toMatchObject({items:[place],command:expect.any(String)});
    expect(write.mock.calls[3]?.[1]?.body).toEqual(write.mock.calls[1]?.[1]?.body);
  } finally {read.mockRestore();save.mockRestore();}
});
