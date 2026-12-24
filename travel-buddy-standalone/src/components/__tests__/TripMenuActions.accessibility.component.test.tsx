import React from 'react';
import { Alert,AppState } from 'react-native';
import { act,cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react-native';
import { TripAvailabilitySection } from '../TripAvailabilitySection.tsx';
import { TimelineView } from '../itinerary/TimelineView.tsx';
import type { TripPlanItem } from '../../types/models.ts';

jest.mock('expo-router',()=>({
  ...jest.requireActual('expo-router'),
  useFocusEffect:(fn:()=>void)=>require('react').useEffect(fn,[fn]),
}));
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../services/__tests__/observedOwnerSessionFixture.ts';
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'),freshToken:async()=>mockToken,
}));

let mockToken='';
const savedFetch=global.fetch;
const savedOrigin=process.env.EXPO_PUBLIC_API_BASE_URL;
function signIn(user:string){
  mockToken=observedOwnerAccessToken(user,'s-'+user);
  setDiscoveryViewerFromSession(user);
  seedObservedOwnerSession(user,'s-'+user);
}
beforeEach(()=>{
  process.env.EXPO_PUBLIC_API_BASE_URL='https://api.test';
  signIn('owner');
});
afterEach(async()=>{
  await cleanup();
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch=savedFetch;
  if(savedOrigin===undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL=savedOrigin;
});
function checkButton(name:string) {
  const button=screen.getByRole('button',{name});
  for(let parent=button.parent;parent;parent=parent.parent) expect(parent.props.accessible).not.toBe(true);
  return button;
}
const result=(status:number,data:unknown)=>({status,ok:status>=200&&status<300,json:async()=>data});


const day='2097-03-06', next='2097-03-07';
const item:TripPlanItem={
  id:'activity',tripId:'trip',creatorId:'author',title:'Museum',category:'activity',status:'confirmed',
  sourceType:'manual',sourceId:null,dayDate:day,startsAt:null,endsAt:null,locationName:'Library',notes:null,
  sortOrder:0,visibility:'members',lat:null,lng:null,locationIsPrivate:false,warnings:[],
  createdAt:day,updatedAt:day,
};
const details=jest.fn(),edit=jest.fn(),changed=jest.fn();
const timeline=(isOwner=true,canEdit=true)=><TimelineView buckets={[{key:day,items:[item]}]}
  tripId="trip" currentUserId="owner" isOwner={isOwner} canEdit={canEdit} onItemPress={details}
  onEditPress={edit} onItemsChanged={changed}/>;

beforeEach(()=>{jest.clearAllMocks();});

it('keeps item details, rescheduling and cancellation separate',async()=>{
  await render(timeline());
  await fireEvent.press(checkButton('Options for Museum'));
  for(const label of ['View details','Edit / Reschedule','Move to unscheduled','Mark as done',
    'Mark as tentative','Remove from plan','Cancel']) checkButton(label);
  await fireEvent.press(checkButton('Cancel'));
  expect(changed).not.toHaveBeenCalled();
  expect(details).not.toHaveBeenCalled();
  expect(edit).not.toHaveBeenCalled();
  await fireEvent.press(checkButton('Options for Museum'));
  await fireEvent.press(checkButton('Edit / Reschedule'));
  expect(edit).toHaveBeenCalledWith(item);
  expect(details).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Museum'));
  expect(details).toHaveBeenCalledTimes(1);
});

it('a viewer who loses editing rights cannot use a menu opened by the previous owner',async()=>{
  const view=await render(timeline());
  await fireEvent.press(checkButton('Options for Museum'));
  expect(screen.getByText('Edit / Reschedule')).toBeTruthy();
  await view.rerender(timeline(false,true));
  expect(screen.queryByText('Edit / Reschedule')).toBeNull();
  expect(screen.queryByLabelText('Options for Museum')).toBeNull();
  await view.rerender(timeline());
  expect(screen.queryByText('Edit / Reschedule')).toBeNull();
  expect(changed).not.toHaveBeenCalled();
});

type Days=Record<string,string[]>;
const me=(openDays:Days)=>({userId:'owner',handle:'myself',name:'Ana',weeklyDays:{},openDays,quickStatus:null});
const friend={userId:'friend',handle:'friend',name:'Ben',weeklyDays:{},openDays:{[day]:['morning']},quickStatus:null};
const meetup=jest.fn();
const section=(tripId='trip')=><TripAvailabilitySection tripId={tripId} currentUserId="owner"
  startDate={day} endDate={next} onPlanMeetup={meetup}/>;
let days:Days;
let get:(id:string)=>unknown;
let update:(changes:Days)=>unknown;
const writes:Days[]=[];
const reads:string[]=[];
const confirm=(tripId:string,openDays:Days,userId='owner')=>result(200,{tripId,userId,openDays});
const grid=(tripId:string)=>result(200,{tripId,members:[me(days),friend],bestDays:[]});
function changeState(spy:jest.SpyInstance,state:string){
  for(const [name,handler] of spy.mock.calls) if(name==='change') handler(state);
}
describe('Trip availability',()=>{
  beforeEach(()=>{
    jest.spyOn(Alert,'alert').mockImplementation(()=>{});
    days={[day]:['morning']};
    writes.length=reads.length=0;
    get=id=>grid(id);
    update=changes=>{days=changes;return confirm('trip',changes);};
    global.fetch=jest.fn(async(url,init:RequestInit={})=>{
      const path=new URL(String(url)).pathname;
      const id=path.match(/^\/api\/trips\/([^/]+)\/availability$/)?.[1];
      if(!id) throw new Error('unexpected path');
      if(init.method==='PATCH'){
        const {openDays}=JSON.parse(String(init.body));
        writes.push(openDays);
        return update(openDays);
      }
      reads.push(id);
      return get(id);
    }) as unknown as typeof fetch;
  });
  const cell=async()=>fireEvent.press((await screen.findAllByRole('button',{name:/Edit my availability/}))[0]!);
  const choice=(label:string)=>screen.getByRole('radio',{name:label});
  test('a delayed grid cannot replace a different trip or expose a stale name',async()=>{
    let finish!:(value:unknown)=>void;
    get=id=>id==='trip'?new Promise(resolve=>{finish=resolve;}):grid(id);
    const view=await render(section());
    await waitFor(()=>expect(reads).toEqual(['trip']));
    await view.rerender(section('second'));
    await screen.findByText('Ben');
    await act(async()=>{finish(result(200,{tripId:'trip',members:[me(days),{...friend,name:'Previous'}],bestDays:[]}));});
    expect(screen.queryByText('Previous')).toBeNull();
    expect(screen.getByText('Ben')).toBeTruthy();
    expect(reads).toEqual(['trip','second']);
  });
  test('a pending save excludes a second edit and cannot show an error on a new trip',async()=>{
    let finish!:(value:unknown)=>void;
    update=()=>new Promise(resolve=>{finish=resolve;});
    const view=await render(section());
    await cell();
    const busy=choice('Mark as Busy');
    await act(async()=>{void fireEvent.press(busy);void fireEvent.press(busy);});
    await waitFor(()=>expect(writes).toEqual([{[day]:[]}]));
    expect(screen.getAllByRole('button',{name:/Edit my availability/,busy:true,disabled:true})).toHaveLength(2);
    await view.rerender(section('second'));
    await screen.findByText('Ben');
    await act(async()=>finish(result(403,{})));
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(reads).toEqual(['trip','second']);
    expect(writes).toHaveLength(1);
    await cell();
    expect(screen.getByRole('radio',{name:'Mark as Free',checked:true})).toBeTruthy();
  });
  test('a committed write with a lost reply is read once and never repeated',async()=>{
    update=changes=>{days=changes;throw new Error('lost');};
    await render(section());
    await cell();
    await fireEvent.press(choice('Clear'));
    await waitFor(()=>expect(reads).toEqual(['trip','trip']));
    expect(writes).toEqual([{}]);
    await cell();
    expect(screen.getByRole('radio',{name:'Clear',checked:true})).toBeTruthy();
  });
  test.each(['repeated member','invalid date map','missing hours'])('a malformed response with %s fails closed',async fault=>{
    get=id=>result(200,{tripId:id,bestDays:[],members:[
      me(days),fault==='repeated member'?me(days):fault==='invalid date map'?{...friend,openDays:{noon:[]}}:{...friend,weeklyDays:null},
    ]});
    await render(section());
    await screen.findByText('Retry availability');
    expect(screen.queryByText('Ben')).toBeNull();
    expect(writes).toEqual([]);
  });
  test('crew can inspect a day and plan a meetup without editing another traveler',async()=>{
    await render(section());
    const headers=await screen.findAllByRole('button',{name:/Day summary/});
    expect(headers).toHaveLength(2);
    expect(screen.getAllByRole('button',{name:/Edit my availability/})).toHaveLength(2);
    await fireEvent.press(headers[0]!);
    checkButton('View profile, Ben');
    await fireEvent.press(checkButton('Close day summary'));
    expect(meetup).not.toHaveBeenCalled();
    await fireEvent.press(headers[1]!);
    await fireEvent.press(checkButton('Plan meetup this day'));
    expect(meetup).toHaveBeenCalledWith(next);
    expect(writes).toEqual([]);
  });

  test('an unset day is not labeled busy and only the chosen date changes',async()=>{
    await render(section());
    const cells=await screen.findAllByRole('button',{name:/Edit my availability/});
    await fireEvent.press(cells[1]!);
    expect(screen.getByRole('radio',{name:'Clear',checked:true})).toBeTruthy();
    for(const name of ['Mark as Free','Mark as Busy','Clear']){
      for(let p=choice(name).parent;p;p=p.parent) expect(p.props.accessible).not.toBe(true);
    }
    await fireEvent.press(checkButton('Close availability editor'));
    expect(writes).toEqual([]);
    await fireEvent.press(cells[1]!);
    await fireEvent.press(choice('Mark as Busy'));
    await waitFor(()=>expect(writes).toEqual([{[day]:['morning'],[next]:[]}]));
    await fireEvent.press(screen.getAllByRole('button',{name:/Edit my availability/})[1]!);
    expect(screen.getByRole('radio',{name:'Mark as Busy',checked:true})).toBeTruthy();
  });

  test.each(['another trip','another traveler','wrong hours','lost'])('reconciles a write receipt for %s',async how=>{
    update=changes=>{
      if(how==='lost') throw new Error('lost');
      return confirm(how==='another trip'?'other':'trip',how==='wrong hours'?{}:changes,how==='another traveler'?'friend':'owner');
    };
    await render(section());
    await cell();
    await fireEvent.press(choice('Mark as Busy'));
    await waitFor(()=>expect(reads).toEqual(['trip','trip']));
    expect(writes).toEqual([{[day]:[]}]);
    await cell();
    expect(screen.getByRole('radio',{name:'Mark as Free',checked:true})).toBeTruthy();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
  });

  test('retry is reachable on an unavailable read and refuses a different trip',async()=>{
    get=()=>grid('other');
    await render(section());
    await screen.findByText('Retry availability');
    expect(screen.queryByText('Ben')).toBeNull();
    get=grid;
    await fireEvent.press(checkButton('Retry availability'));
    await screen.findByText('Ben');
  });

  test('background, access loss and account changes retire an open editor',async()=>{
    const spy=jest.spyOn(AppState,'addEventListener');
    await render(section());
    await cell();
    get=()=>result(403,{});
    await act(async()=>changeState(spy,'background'));
    expect(screen.queryByText('Ben')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    await act(async()=>changeState(spy,'active'));
    await screen.findByText('Retry availability');
    expect(screen.queryByText('Ben')).toBeNull();
    get=grid;
    await fireEvent.press(checkButton('Retry availability'));
    await cell();
    await act(async()=>signIn('someone-else'));
    expect(screen.queryByText('Ben')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(writes).toEqual([]);
  });
});

describe('itinerary ordering without dragging',()=>{
  const second={...item,id:'later',title:'Gallery'};
  const other={...item,id:'next',dayDate:next,sortOrder:41};
  const refresh=jest.fn();
  const list=(owner=true,b=second,categoryFiltered=false)=><TimelineView buckets={[{key:day,items:[item,b]}]}
    onOrderUncertain={refresh} categoryFiltered={categoryFiltered} tripId="trip" currentUserId="author" canEdit isOwner={owner} onItemPress={details}
    onEditPress={edit} onItemsChanged={changed}/>;
  const options=async()=>fireEvent.press(checkButton('Options for Museum'));
  it('confirms one move, preserves other days and never restores a deleted stop',async()=>{
    const send=jest.fn(async()=>result(200,{status:'reordered',order:['later','activity'],slots:[0,1]}));
    global.fetch=send as unknown as typeof fetch;
    await render(list());
    await options();
    expect(screen.queryByText('Move earlier')).toBeNull();
    await fireEvent.press(checkButton('Move later'));
    await waitFor(()=>expect(changed).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledTimes(1);
    const [url,init]=send.mock.calls[0] as unknown as [string,RequestInit];
    expect(String(url)).toMatch(/trips\/trip\/plan\/reorder$/);
    expect(JSON.parse(String(init.body))).toEqual({orderedItemIds:['later','activity'],timeline:true});
    const apply=changed.mock.calls[0][0];
    expect(apply([item,other,second])).toEqual([second,other,{...item,sortOrder:1}]);
    expect(apply([other,item])).toEqual([other,item]);
    expect(apply([{...item,dayDate:next},second])).toEqual([{...item,dayDate:next},second]);
  });
  it('moves an own stop past an event and a booking that have no hour either',async()=>{
    const at=(over:Partial<TripPlanItem>):TripPlanItem=>({...item,timeKind:'written',timeZone:'Asia/Tokyo',effectiveDay:day,...over});
    const own=at({}), event=at({id:'event',title:'Concert',sourceType:'event' as never,sourceId:'e1',timeKind:'moment'}),
      booking=at({id:'booking',title:'Hotel',sourceId:'b1',startsAt:day+'T00:00:00Z',timeKind:'day',timeZone:null});
    const send=jest.fn(async()=>result(200,{status:'reordered',order:['event','activity','booking'],slots:[0,1,2]}));
    global.fetch=send as unknown as typeof fetch;
    await render(<TimelineView buckets={[{key:day,items:[own,event,booking]}]} tripId="trip" currentUserId="author" canEdit isOwner
      onItemPress={details} onEditPress={edit} onItemsChanged={changed}/>);
    await options();
    await fireEvent.press(checkButton('Move later'));
    await waitFor(()=>expect(changed).toHaveBeenCalledTimes(1));
    const [,init]=send.mock.calls[0] as unknown as [string,RequestInit];
    expect(JSON.parse(String(init.body)).orderedItemIds).toEqual(['event','activity','booking']);
    expect(changed.mock.calls[0][0]([own,event,booking]).map((row:TripPlanItem)=>[row.id,row.sortOrder])).toEqual([['event',0],['activity',1],['booking',2]]);
  });
  it('leaves a private stop of somebody else out of a move, of which it is only told the day',async()=>{
    const send=jest.fn(async()=>result(200,{status:'reordered',order:['later','activity'],slots:[0,1]}));
    global.fetch=send as unknown as typeof fetch;
    const hidden={...item,id:'hidden',title:'Private plan',startsAt:day+'T00:00:00Z',timeKind:'day',timeZone:null,effectiveDay:day,locationWithheld:true};
    const own=(over:Partial<TripPlanItem>):TripPlanItem=>({...item,timeKind:'written',timeZone:'Asia/Tokyo',effectiveDay:day,...over});
    await render(<TimelineView buckets={[{key:day,items:[hidden,own({}),own({id:'later',title:'Gallery'})]}]} tripId="trip" currentUserId="author" canEdit isOwner
      onItemPress={details} onEditPress={edit} onItemsChanged={changed}/>);
    await options();
    expect(screen.queryByText('Move earlier')).toBeNull();
    await fireEvent.press(checkButton('Move later'));
    await waitFor(()=>expect(changed).toHaveBeenCalledTimes(1));
    const [,init]=send.mock.calls[0] as unknown as [string,RequestInit];
    expect(JSON.parse(String(init.body)).orderedItemIds).toEqual(['later','activity']);
  });
  it.each([result(503,{}),result(200,{status:'reordered',order:['activity','later'],slots:[0,1]})])('does not publish an unconfirmed move %#',async response=>{
    const notice=jest.spyOn(Alert,'alert').mockImplementation(()=>{});
    global.fetch=jest.fn(async()=>response) as unknown as typeof fetch;
    await render(list());
    await options();
    await fireEvent.press(checkButton('Move later'));
    await waitFor(()=>expect(notice).toHaveBeenCalled());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
  });
  it('does not offer a move through hidden categories',async()=>{
    await render(list(true,second,true));
    await options();
    expect(screen.queryByText('Move later')).toBeNull();
  });
  it('leaves collaborators and timed visits the reschedule action',async()=>{
    const view=await render(list(false));
    await options();
    expect(screen.queryByText('Move later')).toBeNull();
    await fireEvent.press(checkButton('Cancel'));
    await view.rerender(list(true,{...second,startsAt:day+'T12:00:00Z'}));
    await options();
    expect(screen.queryByText('Move later')).toBeNull();
    checkButton('Edit / Reschedule');
  });
});
