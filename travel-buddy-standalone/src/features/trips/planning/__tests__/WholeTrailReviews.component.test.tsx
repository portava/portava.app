import {TripFareFollowup} from '../TrailFarePayments.tsx';
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native';
import { captureMessagingOwnerRequest } from '../../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi, RequestNotSentError } from '../../../../services/ownedApiRequest.ts';
import { noteDiscoveryViewer } from '../../../../services/discoveryViewerScope.ts';
import { ReservationLinks } from '../../../../components/trip/ReservationLinks.tsx';
import { WholeTrailReviews } from '../WholeTrailReviews.tsx';

jest.mock('../../../../services/messagingOwnerRequest', () => ({
  ...jest.requireActual('../../../../services/messagingOwnerRequest'), captureMessagingOwnerRequest: jest.fn(),
}));
jest.mock('../../../../services/ownedApiRequest', () => ({
  ...jest.requireActual('../../../../services/ownedApiRequest'), fetchOwnedApi: jest.fn(),
}));
const uid = (n: number) => 'af000000-0000-4000-8000-' + String(n).padStart(12, '0');
const request = uid(1), version = uid(2), quote = uid(3), trip = uid(4), self = uid(5), sponsor = uid(6);
const head = {
  request, version, quote, scope: 'whole_trail', deadline: 1800001000, ready: 1800000000, currency: 'USD',
  revision: 1, generation: 3, attending: true, paying: true, approved: false, facts_shared: true, can_approve: true,
  attendance_decision: null, payment_decision: null, attendance_approved: false, payment_approved: false,
  session_budget: 2000, session_requirements: [], my_facts: null, my_amount: 101, my_shares: [101,0,0,0,0],
  stops: [7,8].map((n,i) => ({stop: uid(n), name: ['Market','Garden'][i], start: 1800000100+n, duration: 10, price: i ? 0 : 101})),
  legs: [9,7,8].map((n,i) => ({ from_stop: uid(n), to_stop: uid([7,8,10][i]!), fare: 0, mode: 'walk',
    provider: 'fixture', seconds: 10, depart_from: 1800000000, depart_until: 1800000900, until: 1800001000, party: 2 })),
  allocation_editor: { payers: [{id: sponsor,name: 'Kai', approved:false}, {id: self,name:'Jo',approved:false}],
    allocations: [{[self]:101},{},{},{},{}] },
};
const call = jest.mocked(fetchOwnedApi);
const ok = (value: object) => ({ok:true,status:200,json:async()=>value});
const list = ok({ requests: [{ request, current:true, title:'Food walk' }] });
const tap = async (label: string) => fireEvent.press(await screen.findByRole('button',{name:label}));
const write = () => call.mock.calls.filter(([,o]) => o?.method === 'POST');
beforeEach(() => {
  noteDiscoveryViewer('u:'+self);
  call.mockReset();
  jest.mocked(captureMessagingOwnerRequest).mockImplementation(() => {
    let active = true;
    return {ownerId:self,sessionId:uid(11),isCurrent:()=>active,invalidate:()=>{active=false;}};
  });
});
async function open() {
  await render(<WholeTrailReviews tripId={trip}/>);
  await tap('Review Food walk');
}
it('sends only the chosen scope and resolves a lost reply from the current review', async () => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head)).mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce(ok({...head, revision:2, attendance_approved:true}));
  await open(); await tap('Approve my attendance');
  expect(await screen.findByText('Attendance approved')).toBeTruthy();
  expect(screen.getByText('Proposed share awaiting approval')).toBeTruthy();
  expect(write()).toHaveLength(1);
  expect(write()[0]?.[1]?.body).toEqual({action:'approve_attendance',expected:1,version,generation:3,quote});
});
it.each([
  ['never sent', new RequestNotSentError('Request timed out. Try again.'), /was not sent, so nothing was changed/, /reply was interrupted/],
  ['sent without a reply', new Error('Request timed out. Try again.'), /reply was interrupted/, /was not sent/],
] as const)('a share approval that was %s says so, is not repeated, and can be approved again', async (_, error, said, unsaid) => {
  const ready = {...head, attendance_approved:true};
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(ready)).mockRejectedValueOnce(error).mockResolvedValueOnce(ok(ready));
  await open(); await tap('Approve my proposed share');
  expect(await screen.findByText(said)).toBeTruthy();
  expect(screen.queryByText(unsaid)).toBeNull();
  expect(await screen.findByRole('button',{name:'Approve my proposed share'})).toBeTruthy();
  expect(write()).toHaveLength(1);
});
it('keeps the payment warning after withdrawing shared constraints and refreshing the review', async () => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_approved:true}))
    .mockResolvedValueOnce(ok({withdrawn:false, constraints_withdrawn:true, payment:'capture_started', revision:2}))
    .mockResolvedValueOnce(ok({...head, facts_shared:false, revision:2}));
  await open(); await tap('Withdraw my shared constraints and approval');
  expect(await screen.findByText(/Your payment was not: it was already started, its outcome is unresolved and it may still go through/)).toBeTruthy();
  await waitFor(() => expect(call).toHaveBeenCalledTimes(4));
  expect(screen.getByText(/Your shared constraints were withdrawn/)).toBeTruthy();
  expect(screen.queryByText('Share approval withdrawn')).toBeNull();
  expect(write()).toHaveLength(1);
});
it.each([
  ['released', 'The hold on your funds was released.'],
  ['releasing', 'The hold on your funds is not confirmed as released yet. Until then the amount may stay reserved.'],
  ['unknown', 'We could not check whether funds are still held. Check your fare payment history.'],
  ['something newer', 'We could not check whether funds are still held. Check your fare payment history.'],
])('a confirmed withdrawal states the hold (%s) apart from the permission', async (hold, text) => {
  for (const [label, receipt, said] of [
    ['Withdraw share approval', {revision:2, hold}, 'Your payment permission was withdrawn. '],
    ['Withdraw my shared constraints and approval', {withdrawn:true, revision:2, hold}, 'Your shared constraints and your payment permission were withdrawn. '],
  ] as const) {
    call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_approved:true})).mockResolvedValueOnce(ok(receipt)).mockResolvedValueOnce(ok({...head, revision:2}));
    await open(); await tap(label);
    expect(await screen.findByText(said + text)).toBeTruthy();
    expect(screen.queryByText(/refund/i)).toBeNull();
    await screen.unmount();
  }
});
it('says nothing about a hold when none was placed', async () => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_approved:true})).mockResolvedValueOnce(ok({revision:2})).mockResolvedValueOnce(ok({...head, revision:2}));
  await open(); await tap('Withdraw share approval');
  await waitFor(() => expect(call).toHaveBeenCalledTimes(4));
  expect(screen.queryByText(/permission was withdrawn|hold on your funds/)).toBeNull();
});
it.each([
  ['pending', /Your answer was saved. Your Trail payment is still pending and may still go through. It was not cancelled or refunded./],
  ['unknown', /Your answer was saved. We could not check your Trail payments/],
  [undefined, null],
])('leaving while a payment is %s goes ahead and says what stays open', async (payment, text) => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, attendance_approved:true})).mockResolvedValueOnce(ok({revision:2, ...(payment ? {payment} : {})}))
    .mockResolvedValueOnce(ok({...head, revision:2, attendance_decision:'withdraw_attendance'}));
  await open(); await tap('Withdraw attendance approval');
  expect(await screen.findByText('Attendance approval withdrawn')).toBeTruthy();
  if (text) expect(screen.getByText(text)).toBeTruthy(); else expect(screen.queryByText(/Your answer was saved/)).toBeNull();
  expect(write()).toHaveLength(1);
});
it.each([['Withdraw share approval', true], ['Decline proposed share', false]])('%s: says that the payment was already started, and that nothing was confirmed', async (label, payment_approved) => {
  const shown = {...head, payment_approved};
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(shown))
    .mockResolvedValueOnce({ok:false, status:409, json:async () => ({error:'conflict', message:'This payment is already being taken.', reason:'capture_started'})} as never)
    .mockResolvedValueOnce(ok(shown));
  await open(); await tap(label);
  expect(await screen.findByText(/This was not confirmed. Your payment was already started and may go through/)).toBeTruthy();
  expect(screen.queryByText(/Review the latest terms before deciding again/)).toBeNull();
  expect(screen.queryByText('Share approval withdrawn')).toBeNull();
  expect(write()).toHaveLength(1);
});
it.each([['Withdraw my shared constraints and approval', /^Your shared constraints were withdrawn\. Somebody else's payment for a fare you share was already started or taken/],
  ['Withdraw share approval', /^Somebody else's payment for a fare you share was already started or taken/]])('%s while somebody else is charged: recorded and on hold, never called withdrawn', async (label, text) => {
  const whole = label !== 'Withdraw share approval';
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_approved:true}))
    .mockResolvedValueOnce(whole ? ok({withdrawn:false, constraints_withdrawn:true, payment:'withdrawal_paused', revision:2})
      : {ok:false, status:409, json:async () => ({error:'conflict', message:'On hold.', reason:'withdrawal_paused'})} as never)
    .mockResolvedValueOnce(ok({...head, payment_approved:!whole, facts_shared:!whole, withdrawal_paused:true}));
  await open(); await tap(label);
  await waitFor(() => expect(call).toHaveBeenCalledTimes(4));
  expect(await screen.findByText(text)).toBeTruthy();
  expect(screen.getAllByText(/your fare payments\.$/)).toHaveLength(1);
  expect(screen.queryByText(/could not be confirmed|already started and may go through|permission was withdrawn/)).toBeNull();
});
const ENDS_IT = 'Withdrawing or declining ends the payment you started for these fares. It cannot be started again for them.';
const ENDED = 'Your payment for these fares has ended and cannot be started again. Paying for this review takes new fares.';
it.each([[{payment_sent:true}, true], [{payment_sent:false}, false], [{}, false]])('%j: says before a withdrawal that it ends a payment which was sent', async (more, shown) => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_approved:true, ...more}));
  await open();
  expect(await screen.findByRole('button', {name:'Withdraw share approval'})).toBeTruthy();
  expect(!!screen.queryByText(ENDS_IT)).toBe(shown);
});
it.each([[false, false], [true, true]])('a payment that ended is said, and its approval is not offered again (approved %s)', async (payment_approved, reapprove_payment) => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_approved, reapprove_payment, payment_sent:false, payment_ended:true}));
  await open();
  expect(await screen.findByText(ENDED)).toBeTruthy();
  for (const name of ['Approve my proposed share','Approve my replacement share']) expect(screen.queryByRole('button', {name})).toBeNull();
  expect(screen.getByRole('button', {name:'Approve my attendance'})).toBeTruthy();
});
it.each([[[3], 'fare 4'], [[0, 3], 'fare 1 and fare 4']])('%j: says which payment ended, and the others can still be approved', async (ended_fares, which) => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_ended:false, ended_fares}));
  await open();
  expect(await screen.findByText(`Your payment for ${which} has ended and cannot be started again. You can still approve and pay your other fares. Completing this review takes new fares.`)).toBeTruthy();
  expect(screen.queryByText(ENDED)).toBeNull();
  expect(screen.getByRole('button', {name:'Approve my proposed share'})).toBeTruthy();
});
const SHARE_ENDED = "Somebody else's payment for your fares has ended, so they cannot be booked any more. Paying for this review takes new fares.";
const OTHERS = ' You can still approve and pay your other fares. Completing this review takes new fares.', NEW = ' Paying for this review takes new fares.';
it.each([
  [{share_ended_fares:[2]}, "Somebody else's payment for fare 3 has ended, so it cannot be booked any more." + OTHERS, true],
  [{share_ended_fares:[2,4]}, "Somebody else's payment for fare 3 and fare 5 has ended, so they cannot be booked any more." + OTHERS, true],
  [{share_ended:true, share_ended_fares:[2]}, "Somebody else's payment for fare 3 has ended, so it cannot be booked any more." + NEW, false],
  [{share_ended:true, ended_fares:[0], share_ended_fares:[2]}, "Your payment for fare 1 has ended and cannot be started again. Somebody else's payment for fare 3 has ended, so it cannot be booked any more." + NEW, false],
] as const)('%j: says whose payment ended, and offers an approval only while a fare is left', async (more, text, offered) => {
  for (const [payment_approved, name] of [[false, 'Approve my proposed share'], [true, 'Approve my replacement share']] as const) {
    call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_approved, reapprove_payment:payment_approved, payment_ended:false, ...more}));
    await open();
    expect(await screen.findByText(text)).toBeTruthy();
    expect(!!screen.queryByRole('button', {name})).toBe(offered);
    expect(screen.getByRole('button', {name:'Approve my attendance'})).toBeTruthy();
    await screen.unmount();
  }
});
it("an approval refused because of somebody else's payment says that, and not that it was the payer's own", async () => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head))
    .mockResolvedValueOnce({ok:false, status:409, json:async () => ({error:'conflict', message:'ended', reason:'share_ended'})} as never).mockResolvedValueOnce(ok(head));
  await open(); await tap('Approve my proposed share');
  expect(await screen.findByText(SHARE_ENDED)).toBeTruthy();
  expect(screen.queryByText(/before deciding again|may go through|^Your payment/)).toBeNull();
  expect(write()).toHaveLength(1);
});
const PENDING = 'A payment you started for this review has no confirmed outcome yet. It may still go through. New fares for the same activity are only charged after it is settled. Check your fare payments.';
it.each([[{payment_pending:true, paying:true}, true], [{payment_pending:true, paying:false}, true], [{payment_pending:false, paying:true}, false], [{paying:true}, false]])('%j: says that a started payment may still go through, also after the share itself is gone, and nothing of one that ended', async (more, shown) => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_approved:false, payment_ended:false, ended_fares:[], ...more}));
  await open();
  expect(await screen.findByRole('button', {name:'Approve my attendance'})).toBeTruthy();
  expect(!!screen.queryByText(PENDING)).toBe(shown);
  expect(screen.queryByText(/has ended|takes new fares/)).toBeNull();
});
const OTHERS_FIRST = 'held, waiting for the others. Nobody is charged before everybody\'s share is on hold.', EARLIER_OPEN = 'waits for an earlier payment for the same activity, yours or somebody else\'s on this trip, which has no confirmed outcome yet. You are only charged if that one was not taken, or after it was refunded in full.',
  EARLIER_PAID = 'an earlier payment for the same activity went through, yours or somebody else\'s on this trip. You are only charged for this one once that one was refunded in full.';
it.each([
  [{share_waiting_fares:[0]}, 'Fare 1: ' + OTHERS_FIRST], [{earlier_pending_fares:[3]}, 'Fare 4: ' + EARLIER_OPEN], [{earlier_taken_fares:[0, 3]}, 'Fare 1 and fare 4: ' + EARLIER_PAID],
  [{share_waiting_fares:[0], earlier_pending_fares:[1], earlier_taken_fares:[2]}, `Fare 1: ${OTHERS_FIRST} Fare 2: ${EARLIER_OPEN} Fare 3: ${EARLIER_PAID}`],
])('%j: says which fares are not charged yet and why, and approving stays possible', async (more, text) => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_approved:false, payment_ended:false, ended_fares:[], ...more}));
  await open();
  expect(await screen.findByText(text)).toBeTruthy();
  expect(screen.getByRole('button', {name:'Approve my proposed share'})).toBeTruthy();
});
it.each([[{share_waiting_fares:[], earlier_pending_fares:[], earlier_taken_fares:[]}], [{share_waiting_fares:null, earlier_pending_fares:null, earlier_taken_fares:null}], [{}]])('%j: says nothing about waiting', async more => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, ...more}));
  await open();
  expect(await screen.findByRole('button', {name:'Approve my proposed share'})).toBeTruthy();
  expect(screen.queryByText(/waiting for|waits for|went through/)).toBeNull();
});
it.each([[[]], [null], [undefined]])('ended_fares %j: says nothing about an ended payment', async ended_fares => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_ended:false, ended_fares}));
  await open();
  expect(await screen.findByRole('button', {name:'Approve my proposed share'})).toBeTruthy();
  expect(screen.queryByText(/has ended/)).toBeNull();
});
it('an approval refused because the payment ended says that, and not to try again', async () => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head))
    .mockResolvedValueOnce({ok:false, status:409, json:async () => ({error:'conflict', message:'ended', reason:'payment_ended'})} as never).mockResolvedValueOnce(ok({...head, payment_ended:true}));
  await open(); await tap('Approve my proposed share');
  expect((await screen.findAllByText(ENDED)).length).toBe(2);
  expect(screen.queryByText(/before deciding again|may go through/)).toBeNull();
  expect(write()).toHaveLength(1);
});
it('keeps its own wording for a refusal that has another reason', async () => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, payment_approved:true}))
    .mockResolvedValueOnce({ok:false, status:409, json:async () => ({error:'conflict', message:'conflict'})} as never).mockResolvedValueOnce(ok(head));
  await open(); await tap('Withdraw share approval');
  expect(await screen.findByText(/The change was refused. Review the latest terms before deciding again/)).toBeTruthy();
});
it('does not confirm a contradictory withdrawal receipt when the follow-up read fails', async () => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head))
    .mockResolvedValueOnce(ok({withdrawn:true, payment:'capture_started'}))
    .mockRejectedValueOnce(new Error('offline'));
  await open(); await tap('Withdraw my shared constraints and approval');
  expect(await screen.findByText('Current Trail reviews could not be read.')).toBeTruthy();
  expect(screen.getByText(/Withdrawal could not be confirmed/)).toBeTruthy();
  expect(write()).toHaveLength(1);
});
it('reserves the approved whole party against the displayed version and quote',async()=>{
  const approved=ok({...head,payment_approved:true});
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(approved).mockResolvedValueOnce(ok({reserved:true})).mockResolvedValueOnce(approved);
  await open(); await tap('Reserve funds for the whole party');
  expect(await screen.findByText('Funds reserved for the whole party.')).toBeTruthy();
  expect(write()[0]?.[0]).toBe('/api/trips/'+trip+'/plan/whole-trails/'+request+'/funding');
  expect(write()[0]?.[1]?.body).toEqual({version,quote,generation:3,currency:'USD'});
});
it('records only the signed-in traveler’s choice on the displayed recurring rule',async()=>{
  const rule=uid(50),revision='e'.repeat(64);
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head))
    .mockResolvedValueOnce(ok({version,rules:[{rule,label:'Breakfast',local_time:'08:30',timezone:'UTC',revision,attending:null}]}))
    .mockResolvedValueOnce(ok({saved:true})).mockResolvedValueOnce(ok(head));
  await open();await tap('Review my recurring commitments');await tap('I attend');
  expect(write()[0]?.[0]).toBe('/api/trips/'+trip+'/plan/whole-trails/'+request+'/routines');
  expect(write()[0]?.[1]?.body).toEqual({version,rule,revision,attending:true});
});
it('shows the service destination and starts the next leg there before approval',async()=>{
  const stops=head.stops.map((stop,i)=>i===0?{...stop,end_name:'Harbor',booking_service:{
    kind:'transport',issuer:'local ferry',occurrence:'sailing',movement:{end_place:uid(901),mode:'transit',travel_seconds:10,walking:0}}}:stop);
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head,stops}));
  await open();
  expect(await screen.findByText(/Market → Harbor · transport/)).toBeTruthy();
  expect(screen.getByText(/Harbor → Garden/)).toBeTruthy();
  expect(write()).toHaveLength(0);
});
it('asks for renewed payer consent after the original releases', async()=>{
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head,payment_approved:true,reapprove_payment:true}))
    .mockResolvedValueOnce(ok({revision:2})).mockResolvedValueOnce(ok({...head,revision:2,payment_approved:true}));
  await open(); await tap('Approve my replacement share');
  expect(write()[0]?.[1]?.body).toEqual({action:'approve_payment',expected:1,version,generation:3,quote,amount:101,currency:'USD'});
});
it('lets an organizer balance uneven and zero-cost lines in exact minor units', async () => {
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head)).mockResolvedValueOnce(ok({})).mockResolvedValueOnce(ok(head));
  await open(); await tap('Edit stop and fare splits'); await tap('Split Market equally');
  expect(screen.getByLabelText('Market share for Jo (000005)').props.value).toBe('0.51');
  expect(screen.getByLabelText('Market share for Kai (000006)').props.value).toBe('0.50');
  await fireEvent.changeText(screen.getByLabelText('Market share for Kai (000006)'), '0.49');
  await tap('Publish proposed split');
  expect(write()).toHaveLength(0);
  await fireEvent.changeText(screen.getByLabelText('Market share for Jo (000005)'), '0.52');
  await tap('Publish proposed split');
  expect(write()[0]?.[1]?.body).toEqual({id:expect.any(String),replaces:version,quote,allocations:[{[self]:52,[sponsor]:49},{},{},{},{}]});
});
it('shows a sponsor only their payment decision and rereads a conflict',async()=>{
  const personal={...head,attending:false,allocation_editor:null};
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(personal)).mockResolvedValueOnce({...ok({}),ok:false,status:409})
    .mockResolvedValueOnce(ok({...personal,version:uid(12),my_amount:80}));
  await open();
  expect(screen.queryByText('Approve my attendance')).toBeNull();
  expect(screen.queryByText('Edit stop and fare splits')).toBeNull();
  await tap('Approve my proposed share');
  expect(write()[0]?.[1]?.body).toEqual({action:'approve_payment',expected:1,generation:3,version,quote,amount:101,currency:'USD'});
  await waitFor(()=>expect(screen.getByText('Your proposed total USD 0.80')).toBeTruthy());
});
it.each(['walk','transit'])('reviews a personal %s and leaves unconfirmed calendar coverage incomplete',async(mode)=>{
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head, facts_shared:false,can_approve:false,private_walk_options:[{key:uid(70)+':outbound',from_name:'Workshop',to_name:'Market',seconds:55,until:Math.floor(Date.now()/1000)+600,...(mode==='transit'?{mode,fare:45,currency:'USD'}:{})}]}))
    .mockResolvedValueOnce(ok({})).mockResolvedValueOnce(ok(head));
  await open(); await tap('Share my planning constraints');
  await fireEvent.changeText(screen.getByLabelText('Additional currency limits'),'JPY 2500 100\nEUR 50.00 5.50');
  expect(screen.getByRole('button',{name:'Share reviewed constraints'})).toBeDisabled();
  await fireEvent.changeText(screen.getByLabelText('Personal goal'),'Visit the market');
  await fireEvent.changeText(screen.getByLabelText('Walking limit in meters'),'25');
  await fireEvent.changeText(screen.getByLabelText('Additional reserves by day'),'2027-01-14 1.00\n2027-01-15 2.00');
  await fireEvent.changeText(screen.getByLabelText('Budget including reserve'), '23.00');
  await tap(mode==='walk'?'Use my measured walk from Workshop to Market (1 min)':'Use my transit for USD 0.45 from Workshop to Market (1 min)');
  await tap('Start my day at Workshop using the '+mode+' to Market');
  await tap('These route and personal constraints apply to me'); await tap('Share reviewed constraints');
  expect(write()[0]?.[1]?.body).toMatchObject({action:'share',expected:1,version,facts:{budget_minor:2300,reserve_minor:300,currency_limits:{JPY:{budget_minor:2500,reserve_minor:100},EUR:{budget_minor:5000,reserve_minor:550}},reserve_schedule:[{day:"2027-01-14",minor:100},{day:"2027-01-15",minor:200}],walk_limit:25,modes:expect.arrayContaining([mode]),private_origin_walk:uid(70)+':outbound',private_walks:[uid(70)+':outbound'],
    calendar_complete:false,recurrence_complete:false,goals:{'Visit the market':{target:1,weight:1}}}});
});

it('opens a proposal with independent named stop attendance, fare passengers and a nonattending sponsor',async()=>{
  const other=uid(12);
  const option={context:uid(30),layout:uid(31),plan:uid(32),title:'Food walk',surface:'pulse',party:2,
    starts_s:1800000000,ends_s:1800001000,replaces:null,previous:null,
    stops:head.stops.map(s=>({id:s.stop,name:s.name})), members:[{id:self,name:'Jo'},{id:other,name:'Alex'},{id:sponsor,name:'Kai'}]};
  call.mockResolvedValueOnce(ok({requests:[]})).mockResolvedValueOnce(ok({choices:[option],truncated:false}))
    .mockImplementationOnce(async (_path,o)=>ok({request:(o?.body as {id:string}).id,active:true})).mockResolvedValueOnce(list);
  await render(<WholeTrailReviews tripId={trip}/>);
  await tap('Start or revise a Trail review');
  await fireEvent.press(await screen.findByRole('button',{name:/Food walk · Pulse/}));
  expect(screen.getByRole('button',{name:'Propose party for review'})).toBeDisabled();
  for(const row of ['Market','Garden','Origin → Market','Market → Garden','Garden → Return']) await tap(row+' · Jo (000005)');
  await tap('Market · Alex (000012)'); await tap('Origin → Market · Alex (000012)');
  await tap('Proposed payers · Kai (000006)'); await tap('Propose party for review');
  expect(await screen.findByRole('button',{name:'Review Food walk'})).toBeTruthy();
  expect(write()[0]?.[1]?.body).toMatchObject({attendees:[self,other],payers:[sponsor],stop_attendees:[[self,other],[self]],
    leg_passengers:[[self,other],[self],[self]],context:option.context,replaces:null});
});

it('reviews separate visits without assigning anybody to the unused group leg',async()=>{
  const other=uid(12);
  const option={context:uid(30),layout:uid(31),plan:uid(32),title:'Independent visits',surface:'pulse',party:2,
    starts_s:head.ready,ends_s:head.deadline,replaces:null,previous:null,
    stops:head.stops.map(s=>({id:s.stop,name:s.name})),members:[{id:self,name:'Jo'},{id:other,name:'Alex'}]};
  call.mockResolvedValueOnce(ok({requests:[]})).mockResolvedValueOnce(ok({choices:[option],truncated:false}))
    .mockImplementationOnce(async (_path,o)=>ok({request:(o?.body as {id:string}).id,active:true})).mockResolvedValueOnce(list);
  await render(<WholeTrailReviews tripId={trip}/>);
  await tap('Start or revise a Trail review');
  await fireEvent.press(await screen.findByRole('button',{name:/Independent visits · Pulse/}));
  await tap('Market · Jo (000005)'); await tap('Garden · Alex (000012)');
  await tap('Origin → Market · Jo (000005)'); await tap('Garden → Return · Alex (000012)');
  await tap('Proposed payers · Jo (000005)'); await tap('Propose party for review');
  expect(write()[0]?.[1]?.body).toMatchObject({stop_attendees:[[self],[other]],leg_passengers:[[self],[],[other]]});
});

it.each([
  ['pending', /^You replaced the earlier review. Your Trail payment is still pending and may still go through. It was not cancelled or refunded.$/],
  ['unknown', /^You replaced the earlier review. We could not check your Trail payments./],
  [undefined, null],
])('replacing a review whose payment is %s goes ahead and names the old payment',async(previous_payment,text)=>{
  const option={context:uid(30),layout:uid(31),plan:uid(32),title:'Food walk',surface:'pulse',party:1,starts_s:head.ready,ends_s:head.deadline,replaces:request,
    previous:{stops:[[self],[self]],legs:[[self],[self],[self]],payers:[self]},stops:head.stops.map(s=>({id:s.stop,name:s.name})),members:[{id:self,name:'Jo'}]};
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({choices:[option],truncated:false}))
    .mockImplementationOnce(async (_path,o)=>ok({request:(o?.body as {id:string}).id,active:true,...(previous_payment?{previous_payment}:{})})).mockResolvedValueOnce(list);
  await render(<WholeTrailReviews tripId={trip}/>);
  await tap('Start or revise a Trail review');
  await fireEvent.press(await screen.findByRole('button',{name:/Food walk · Pulse/})); await tap('Propose revised party');
  expect(await screen.findByRole('button',{name:'Review Food walk'})).toBeTruthy();
  if(text) expect(screen.getByText(text)).toBeTruthy(); else expect(screen.queryByText(/You replaced/)).toBeNull();
  expect(write()).toHaveLength(1);
});

it('opens a personal Compass preview only for the current review and shows no departure confirmation',async()=>{
  const preview={scope:'private_trail_proposal',version,quote,request,generation:3,revision:1,
    departure_ready:false,commitment:'unverified',funding:'unverified',currency:'USD',proposed_total:101,return_by:head.deadline,
    fare_budget:{currency:'USD',reserve_minor:10,selected_credit_minor:'0',remaining_minor:'-5'},
    additional_fare_budgets:[{currency:'JPY',remaining_minor:'-1'}],
    fare_processor_exposure:[{currency:'USD',amount_minor:'9007199254740993123'}],
    ready_at:head.ready,personal_window_reviewed:true,endpoint_prep:60,valid_until:Math.floor(Date.now()/1000)+600,stops:[{stop:uid(7),name:'Market',start:head.ready,end:head.deadline,attending:false,share:101}],legs:[]};
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head,attending:false})).mockResolvedValueOnce(ok(preview))
    .mockResolvedValueOnce(ok({...preview,version:uid(20)}));
  await open(); await tap('View my Trail in Compass');
  expect(await screen.findByText(/Market · Sponsoring/)).toBeTruthy();
  expect(screen.getByText(/Allow 1 minute/)).toBeTruthy();
  expect(screen.getByText(/-0.05 remaining/)).toBeTruthy();
  expect(screen.getByText(/JPY -1 remaining/)).toBeTruthy();
  expect(screen.getByText(/90071992547409931.23/)).toBeTruthy();
  expect(screen.getByText(/Departure still needs confirmed bookings/)).toBeTruthy();
  await tap('View my Trail in Compass');
  expect(await screen.findByText(/Could not verify this Compass view/)).toBeTruthy();
  expect(screen.queryByText(/Market · Sponsoring/)).toBeNull();
  expect(write()).toHaveLength(0);
});

it('shows the reviewed personal connection mode and fare in Compass and drops an expired quote',async()=>{
  const now=Math.floor(Date.now()/1000);
  const route={from_name:'Station',to_name:'Museum',seconds:65,until:now+120};
  const preview={scope:'private_trail_proposal',version,quote,request,generation:3,revision:1,
    departure_ready:false,commitment:'unverified',funding:'unverified',currency:'KWD',proposed_total:145,
    valid_until:now+120,return_by:head.deadline,stops:[],legs:[],private_walks:[
      {...route,mode:'transit',fare:145,currency:'KWD'},
      {...route,from_name:'Museum',to_name:'Garden'}]};
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head,currency:'KWD'})).mockResolvedValueOnce(ok(preview))
    .mockResolvedValueOnce(ok({...preview,private_walks:[{...route,until:now}]}))
    .mockResolvedValueOnce(ok({...preview,private_walks:[{...route,mode:'transit',fare:145}]}));
  await open(); await tap('View my Trail in Compass');
  expect(await screen.findByText(/transit from Station to Museum.*2 min.*KWD 0\.145/i)).toBeTruthy();
  expect(screen.getByText(/reviewed walk from Museum to Garden/i)).toBeTruthy();
  expect(screen.getByText(/Proposed total KWD 0\.145/)).toBeTruthy();
  await tap('View my Trail in Compass');
  expect(await screen.findByText(/Could not verify this Compass view/)).toBeTruthy();
  expect(screen.queryByText(/Station to Museum/)).toBeNull();
  await tap('View my Trail in Compass');
  expect(await screen.findByText(/Could not verify this Compass view/)).toBeTruthy();
  expect(screen.queryByText(/Proposed total KWD/)).toBeNull();
  expect(write()).toHaveLength(0);
});

it('shows the payer the changed lines when a revised split leaves their total unchanged',async()=>{
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head,previous_my_shares:[0,101,0,0,0],
    stops:head.stops.map(s=>({...s,price:101})),allocation_editor:null}));
  await open();
  expect(await screen.findByText('Your share changed from USD 0.00 to 1.01.')).toBeTruthy();
  expect(screen.getByText('Your share changed from USD 1.01 to 0.00.')).toBeTruthy();
  expect(screen.getByText('Your proposed total USD 1.01')).toBeTruthy();
  expect(screen.getByText('Proposed share awaiting approval')).toBeTruthy();
});

it('edits a member’s own return in the Trip timezone and keeps untouched start seconds and obligations',async()=>{
  const originalStart=Date.UTC(2027,2,14,5,0,29)/1000;
  const originalEnd=Date.UTC(2027,2,14,10,0,31)/1000;
  const prior={ready_at:originalStart,deadline:originalEnd,endpoint_prep:90,
    commitments:[{id:'private-appointment',place:uid(9),start:originalStart+300,end:originalStart+600}],
    origin_confirmed:true,use_group_route:true,endpoint_access:{},stop_coverage:[{},{}],requirements:[],modes:['walk'],
    budget_minor:1000,reserve_minor:50,walk_limit:10,goals:{food:{target:1,weight:1}}};
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head,ready:originalStart,deadline:originalEnd,
    session_budget:null,my_facts:prior})).mockResolvedValueOnce(ok({})).mockResolvedValueOnce(ok(head));
  await render(<WholeTrailReviews tripId={trip} zone="America/New_York"/>);
  await tap('Review Food walk'); await tap('Review my private constraints');
  await fireEvent.changeText(screen.getByTestId('trail-personal-return-time'),'02:30');
  await tap('These route and personal constraints apply to me'); await tap('Share reviewed constraints');
  expect(write()).toHaveLength(0);
  await fireEvent.changeText(screen.getByTestId('trail-personal-return-time'),'04:15');
  await fireEvent.changeText(screen.getByLabelText('Return preparation in seconds'),'120');
  await tap('Share reviewed constraints');
  expect(write()[0]?.[1]?.body).toMatchObject({facts:{ready_at:originalStart,deadline:Date.UTC(2027,2,14,8,15)/1000,
    endpoint_prep:120,commitments:prior.commitments}});
});

const fareUntil=Math.floor(Date.now()/1000)+1200;
const fareOffer={line:0,provider:'Test transit',from_stop:uid(9),to_stop:uid(7),party:1,amount:101,currency:'USD',
  depart_from:fareUntil-100,depart_until:fareUntil-50,until:fareUntil,booking:'carrier-booking',token:'a'.repeat(64)};
const fareView={request,version,quote,generation:3,revision:1,offers:[fareOffer],instructions:[]};
const pending={id:uid(22),request,line:0,provider:'Test transit',amount:101,currency:'USD',withdrawn:true,state:'pending',processorExposure:101};
it('records only the reviewed fare token and recovers an interrupted answer with a read',async()=>{
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head)).mockResolvedValueOnce(ok(fareView))
    .mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(ok({...fareView,instructions:[pending]}));
  await open(); await tap('Review my fare payments'); await tap('Authorize USD 1.01 for fare 1');
  expect(await screen.findByText('Payment pending')).toBeTruthy();
  expect(screen.getByText('Permission withdrawn')).toBeTruthy();
  expect(write()).toHaveLength(1);
  expect(write()[0]?.[1]?.body).toEqual({action:'authorize',line:0,token:fareOffer.token});
});
it('pays the existing hold and requests only the reviewed carrier credit',async()=>{
  const row={...pending,withdrawn:false,state:'held',can_capture:true};
  const captured={...row,state:'captured',can_capture:false,refund_offer:{amount_minor:30,token:'c'.repeat(64)}};
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head))
    .mockResolvedValueOnce(ok({...fareView,instructions:[{...row,state:'authorized_by_payer',can_capture:false,can_place_hold:true}]}))
    .mockResolvedValueOnce(ok({state:'held'})).mockResolvedValueOnce(ok({...fareView,instructions:[row]})).mockResolvedValueOnce(ok({state:'captured'}))
    .mockResolvedValueOnce(ok({...fareView,instructions:[captured]})).mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce(ok({...fareView,instructions:[{...captured,refund_offer:null,refund_pending_minor:30}]}));
  await open(); await tap('Review my fare payments');
  await tap('Place fare hold USD 1.01'); await tap('Pay held fare USD 1.01'); await tap('Request fare refund USD 0.30');
  expect(await screen.findByText('Fare refund awaiting reconciliation USD 0.30')).toBeTruthy();
  expect(screen.getByText('Payment captured')).toBeTruthy();
  expect(write().map(r=>r[1]?.body)).toEqual([{action:'place_hold',instruction:row.id},{action:'capture',instruction:row.id},
    {action:'request_refund',instruction:row.id,token:captured.refund_offer.token}]);
});
it('keeps historical recovery available at closeout and clears it when the viewer changes',async()=>{
  const row={...pending,can_capture:true,can_place_hold:true,withdrawn:false,refund_pending_minor:30};
  call.mockResolvedValueOnce(ok({instructions:[row],next:null}));
  await render(<TripFareFollowup tripId={trip}/>);
  await tap('Review my post-trip fares');
  expect(await screen.findByText('Fare refund awaiting reconciliation USD 0.30')).toBeTruthy();
  expect(screen.queryByText('Pay held fare USD 1.01')).toBeNull();
  expect(screen.queryByText('Place fare hold USD 1.01')).toBeNull();
  expect(call.mock.calls.at(-1)![0]).toContain('/'+trip+'/plan/whole-trails/fare-instructions');
  await act(async()=>{noteDiscoveryViewer('u:'+uid(901));});
  expect(screen.queryByText('Fare refund awaiting reconciliation USD 0.30')).toBeNull();
  expect(write()).toHaveLength(0);
});
it('refuses stale review details and reads private history outside current proposals',async()=>{
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head)).mockResolvedValueOnce(ok({...fareView,revision:2}))
    .mockResolvedValueOnce(ok({requests:[]})).mockResolvedValueOnce(ok({instructions:[pending]}));
  await open(); await tap('Review my fare payments');
  await screen.findByText(/Current fare details are unavailable/);
  expect(screen.queryByText('Booking carrier-booking')).toBeNull();
  await tap('Back to Trail reviews'); await tap('My fare payment history');
  expect(await screen.findByText('Payment pending')).toBeTruthy();
  expect(write()).toHaveLength(0);
});

it('clears a visible fare and the previous private review when the viewer changes',async()=>{
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head)).mockResolvedValueOnce(ok(fareView))
    .mockResolvedValueOnce(ok({requests:[]}));
  await open(); await tap('Review my fare payments');
  await screen.findByText('Booking carrier-booking');
  await act(async()=>{noteDiscoveryViewer('u:'+uid(901));});
  expect(await screen.findByText('No current reviews for you on this trip.')).toBeTruthy();
  expect(screen.queryByText('Booking carrier-booking')).toBeNull();
  expect(screen.queryByText(/Your proposed total/)).toBeNull();
  expect(write()).toHaveLength(0);
});

it('loads older fare decisions with the returned cursor and can return to the newest page',async()=>{
  const next={before:'2026-01-01T00:00:00+00:00',id:uid(44)};
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({instructions:[pending],next}))
    .mockResolvedValueOnce(ok({instructions:[{...pending,provider:'Older carrier'}],next:null}))
    .mockResolvedValueOnce(ok({instructions:[pending],next}));
  await render(<WholeTrailReviews tripId={trip}/>);
  await tap('My fare payment history'); await tap('Older fare decisions');
  expect(await screen.findByText(/Older carrier/)).toBeTruthy();
  const query=call.mock.calls.at(-1)![0].split('?')[1];
  expect(Object.fromEntries(new URLSearchParams(query))).toEqual(next);
  await tap('My fare payment history');
  await screen.findByRole('button',{name:'Older fare decisions'});
  expect(screen.queryByText(/Older carrier/)).toBeNull();
  expect(write()).toHaveLength(0);
});

it('compares two current trip requests and opens the selected one for a fresh decision',async()=>{
  const alternate=uid(77);
  const options=ok({requests:[{request,title:'Thursday walk',current:true},{request:alternate,title:'Friday concert',current:true}]});
  const other={...head,request:alternate,version:uid(78),deadline:head.deadline+86400,my_amount:55,
    stops:head.stops.map((s,i)=>({...s,start:s.start+86400,name:i===0?'Concert':s.name}))};
  call.mockResolvedValueOnce(options).mockResolvedValueOnce(ok({...head,selection_budget:{currency:'USD',remaining_minor:'970',selected_credit_minor:'101'},
    additional_fare_budgets:[{currency:'EUR',remaining_minor:'4950'}]}))
    .mockResolvedValueOnce(ok({...other,selection_budget:{currency:'USD',remaining_minor:'915',selected_credit_minor:'0'}}))
    .mockResolvedValueOnce(ok({...other,revision:2,my_amount:60}));
  await render(<WholeTrailReviews tripId={trip}/>);
  await tap('Compare Thursday walk');await tap('Compare with Friday concert');
  expect(await screen.findByText('Your proposed total USD 0.55')).toBeTruthy();
  expect(screen.getByText('Your remaining budget with this choice USD 9.70')).toBeTruthy();
  expect(screen.getByText('Your remaining budget with this choice EUR 49.50')).toBeTruthy();
  expect(screen.getByText('Your remaining budget with this choice USD 9.15')).toBeTruthy();
  fireEvent.press(screen.getAllByRole('button',{name:'Open this review for approval'})[1]!);
  expect(await screen.findByText('Your proposed total USD 0.60')).toBeTruthy();
  expect(write()).toHaveLength(0);
});

it('compares only the viewer’s selected connections and personal returns with unchanged group terms',async()=>{
  const alternate=uid(79);
  const route={key:'one',from_name:'Dock',to_name:'Garden',seconds:420,until:head.deadline,mode:'bus',fare:45,currency:'USD'};
  const available=[route,{...route,key:'two',from_name:'Hill'},{...route,key:'hidden',from_name:'Unselected address'}];
  const option=(key:string,deadline:number)=>({...head,private_walk_options:available,
    my_facts:{private_walks:[key],private_origin_walk:key,deadline}});
  call.mockResolvedValueOnce(ok({requests:[{request,title:'A',current:true},{request:alternate,title:'B',current:true}]}))
    .mockResolvedValueOnce(ok(option('one',head.deadline-100)))
    .mockResolvedValueOnce(ok({...option('two',head.deadline-300),request:alternate,version:uid(80)}));
  await render(<WholeTrailReviews tripId={trip} zone="Asia/Tokyo"/>);
  await tap('Compare A');await tap('Compare with B');
  expect(await screen.findByText('Your private connection changes')).toBeTruthy();
  expect(screen.getByText('Your firm return changes')).toBeTruthy();
  expect(screen.getAllByText(/Your firm return .*Asia\/Tokyo/)).toHaveLength(2);
  expect(screen.getByText(/Dock → Garden .*USD 0.45/)).toBeTruthy();
  expect(screen.getByText(/Hill → Garden/)).toBeTruthy();
  expect(screen.queryByText(/Unselected address|Schedule changes for|Cost changes for/)).toBeNull();
  expect(write()).toHaveLength(0);
});

it('keeps both occurrences of 01:30 distinguishable on a linked booking in the destination trip', async () => {
  call.mockResolvedValueOnce(ok({links:[{
    id:uid(42), title:'Night train', status:'confirmed', note:'Gate B',
    start:'2026-11-01T05:30:00Z', end:'2026-11-01T06:30:00Z',
  }]}));
  await render(<ReservationLinks trip={trip} zone="America/New_York"/>);
  await fireEvent.press(await screen.findByText('Show bookings linked from other trips'));
  expect(await screen.findByText('2026-11-01 01:30 America/New_York (GMT-4) to 2026-11-01 01:30 America/New_York (GMT-5)')).toBeTruthy();
  expect(screen.getByText('Gate B')).toBeTruthy();
});

it('shows a linked booking with the hours as they were booked, and says that bookings of others are missing', async () => {
  const row={id:uid(42),title:'Hotel Azul',status:'confirmed',note:'',start:'2031-05-10T15:00:00Z',end:'2031-05-12T00:00:00Z',
    shownStart:'2031-05-10T15:00:00',shownEnd:'2031-05-12'};
  call.mockResolvedValueOnce(ok({links:[row],notShown:'more'})).mockResolvedValueOnce(ok({links:[],notShown:'unchecked'}))
    .mockResolvedValueOnce(ok({links:[],notShown:null}));
  await render(<ReservationLinks trip={trip} zone="America/New_York"/>);
  await fireEvent.press(await screen.findByText('Show bookings linked from other trips'));
  expect(await screen.findByText('May 10, 3:00 PM to May 12')).toBeTruthy();
  expect(screen.getByText('There are more linked bookings that are not shown to you.')).toBeTruthy();
  await fireEvent.press(screen.getByText('Show bookings linked from other trips'));
  expect(await screen.findByText('We could not check whether others have linked bookings here. Try again in a moment.')).toBeTruthy();
  expect(screen.queryByText('Hotel Azul · confirmed')).toBeNull();
  await fireEvent.press(screen.getByText('Show bookings linked from other trips'));
  expect(await screen.findByText('No linked bookings.')).toBeTruthy();
});

function bookedPreview() {
  const now=Math.floor(Date.now()/1000);
  return {scope:'private_trail_proposal',version,quote,request,generation:3,revision:1,
    departure_ready:true,commitment:'confirmed',funding:'confirmed',currency:'USD',proposed_total:101,
    personal_window_reviewed:true,attendance_approved:true,payment_approved:true,
    valid_until:now+120,ready_at:now+180,return_by:now+1800,endpoint_prep:60,
    stops:[{stop:uid(7),name:'Market',end_name:'Harbor',start:now+200,end:now+800,attending:true,share:101},
      {stop:uid(8),name:'Garden',start:now+1200,end:now+1600,attending:true,share:0}],
    legs:[{from_stop:uid(7),to_stop:uid(8),mode:'transit',depart_from:now+800,depart_until:now+1000,seconds:120,riding:true,share:0}]};
}
it('starts the Compass connection at the actual arrival venue and shows the trip time zone',async()=>{
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head,attendance_approved:true,payment_approved:true}))
    .mockResolvedValueOnce(ok(bookedPreview()));
  await render(<WholeTrailReviews tripId={trip} zone="Asia/Tokyo"/>);
  await tap('Review Food walk'); await tap('View my Trail in Compass');
  expect(await screen.findByText(/Ready to depart/)).toBeTruthy();
  expect(screen.getByText(/Harbor → Garden · transit/)).toBeTruthy();
  expect(screen.queryByText(/Market → Garden · transit/)).toBeNull();
  expect(screen.getByText(/Proposed total USD .*Return by .*Asia\/Tokyo/)).toBeTruthy();
});
it.each([403,409])('clears private details and stale decisions when a Compass read returns %d',async status=>{
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head,attendance_approved:true,payment_approved:true}))
    .mockResolvedValueOnce(ok(bookedPreview())).mockResolvedValueOnce({...ok({}),ok:false,status})
    .mockResolvedValueOnce(ok({requests:[]}));
  await open(); await tap('View my Trail in Compass');
  expect(await screen.findByText(/Ready to depart/)).toBeTruthy();
  await tap('View my Trail in Compass');
  expect(await screen.findByText(/This Trail review is no longer current/)).toBeTruthy();
  expect(screen.queryByText(/Ready to depart|Harbor|Proposed total|Your proposed total|Reserve funds/)).toBeNull();
  await tap('Back to Trail reviews');
  expect(await screen.findByText(/No current reviews/)).toBeTruthy();
  expect(write()).toHaveLength(0);
});
it.each([{commitment:'unverified'},{funding:'unverified'},{attendance_approved:false},{payment_approved:false},{personal_window_reviewed:false}])(
  'rejects inconsistent positive departure evidence %j',async changed=>{
    call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head,attendance_approved:true,payment_approved:true}))
      .mockResolvedValueOnce(ok({...bookedPreview(),...changed}));
    await open(); await tap('View my Trail in Compass');
    expect(await screen.findByText(/Could not verify this Compass view/)).toBeTruthy();
    expect(screen.queryByText(/Ready to depart/)).toBeNull();
  });
it('lets the traveler recover a withdrawn personal connection without acting on old approval',async()=>{
  const key=uid(88)+':outbound';
  const review={...head,payment_approved:true,attendance_approved:true,can_approve:false,
    my_facts:{private_walks:[key],private_origin_walk:key},private_walk_options:[]};
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(review))
    .mockResolvedValueOnce(ok({...bookedPreview(),private_walks:[],private_start:null,departure_ready:false,
      private_connection_unavailable:true,funding:'unverified'}));
  await open();
  expect(screen.queryByText(/Reserve funds for the whole party/)).toBeNull();
  await tap('View my Trail in Compass');
  expect(await screen.findByText(/Your personal connection is no longer available/)).toBeTruthy();
  await tap('Review my private constraints');
  await tap('Remove unavailable route quotes');
  expect(screen.queryByText('Remove unavailable route quotes')).toBeNull();
  expect(screen.queryByText(/Ready to depart/)).toBeNull();
  expect(write()).toHaveLength(0);
});

it('retires an open review when Compass first learns of a lost route and reads the updated options',async()=>{
  const key=uid(88)+':outbound', approved={...head,payment_approved:true,attendance_approved:true,
    my_facts:{private_walks:[key]},private_walk_options:[{key,from_name:'Clinic',to_name:'Hotel',seconds:90,until:Math.floor(Date.now()/1000)+300}]};
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(approved))
    .mockResolvedValueOnce(ok({...bookedPreview(),private_connection_unavailable:true,departure_ready:false}))
    .mockResolvedValueOnce(ok({...approved,private_walk_options:[],can_approve:false}));
  await open();
  expect(await screen.findByText(/Reserve funds for the whole party/)).toBeTruthy();
  await tap('View my Trail in Compass');
  expect(await screen.findByText(/Your personal connection is no longer available/)).toBeTruthy();
  expect(screen.queryByText(/Ready to depart|Reserve funds|Approve my|Review my fare payments/)).toBeNull();
  await tap('Reload reviews');
  await tap('Review my private constraints');
  expect(await screen.findByText('Remove unavailable route quotes')).toBeTruthy();
  expect(screen.getByText('Withdraw share approval')).toBeTruthy();
  expect(write()).toHaveLength(0);
});
it.each([{}, {reserved:false}, {reserved:'true'}])('withholds success without a reservation acknowledgement %j',async reply=>{
  const approved=ok({...head,payment_approved:true});
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(approved).mockResolvedValueOnce(ok(reply)).mockResolvedValueOnce(approved);
  await open(); await tap('Reserve funds for the whole party');
  expect(await screen.findByText('Proposed share approved')).toBeTruthy();
  expect(screen.queryByText('Funds reserved for the whole party.')).toBeNull();
  expect(screen.getByText(/Could not confirm the reservation/)).toBeTruthy();
  expect(write()).toHaveLength(1);
});
it('uses the arrival venue from the review when sponsoring only the onward fare',async()=>{
  const view=bookedPreview();
  call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok({...head,attending:false,payment_approved:true,
    stops:[{...head.stops[0],end_name:'Harbor'},head.stops[1]]}))
    .mockResolvedValueOnce(ok({...view,stops:[],legs:[{...view.legs[0],riding:false}],departure_ready:false}));
  await open(); await tap('View my Trail in Compass');
  expect(await screen.findByText(/Harbor → Garden · Sponsoring fare/)).toBeTruthy();
  expect(screen.queryByText(/Ready to depart/)).toBeNull();
});

it('retires an expired private connection while the review stays open and preserves withdrawal',async()=>{
  jest.useFakeTimers();
  try {
    const key=uid(91)+':outbound';
    const approved={...head,payment_approved:true,attendance_approved:true,my_facts:{private_walks:[key]},
      private_walk_options:[{key,from_name:'Clinic',to_name:'Hotel',seconds:90,until:Math.floor(Date.now()/1000)+5}]};
    call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(approved));
    await open(); await tap('Review my private constraints');
    expect(screen.getByText('Reserve funds for the whole party')).toBeTruthy();
    await act(async()=>{jest.advanceTimersByTime(5000);});
    expect(screen.queryByText(/Reserve funds|Clinic|Review my fare payments/)).toBeNull();
    expect(screen.getByText('Remove unavailable route quotes')).toBeTruthy();
    expect(screen.getByText('Withdraw share approval')).toBeTruthy();
    expect(write()).toHaveLength(0);
  } finally {jest.useRealTimers();}
});

describe('recurring commitments read recovery', () => {
  const toggle = 'Review my recurring commitments';
  const rule = {rule:uid(50), label:'Breakfast', local_time:'08:30', timezone:'UTC', revision:'e'.repeat(64), attending:true};
  const loaded = ok({version, rules:[rule]});
  const failed = 'Recurring commitments could not be read.';

  it('hides stale choices during a fresh read and after a version mismatch', async () => {
    let finish!: (value: ReturnType<typeof ok>) => void;
    call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head)).mockResolvedValueOnce(loaded)
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await open(); await tap(toggle);
    await screen.findByText(/Breakfast/);
    await tap(toggle); await tap(toggle);
    expect(screen.queryByText(/Breakfast/)).toBeNull();
    expect(screen.getByText('Checking recurring commitments…')).toBeTruthy();
    await act(async () => finish(ok({version:uid(55), rules:[rule]})));
    expect(await screen.findByText(failed)).toBeTruthy();
    expect(screen.queryByText('I attend')).toBeNull();
    expect(write()).toHaveLength(0);
  });

  it('announces a failed read and lets the traveler retry only that read', async () => {
    call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head)).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(ok({version,rules:[]}));
    await open(); await tap(toggle);
    expect((await screen.findByText(failed)).props.accessibilityRole).toBe('alert');
    await tap('Retry recurring commitments');
    expect(await screen.findByText('No trip routines in this period.')).toBeTruthy();
    expect(screen.queryByText(failed)).toBeNull();
    expect(call.mock.calls.map(([path]) => path).filter(path => String(path).endsWith('/routines'))).toHaveLength(2);
    expect(write()).toHaveLength(0);
  });

  it('clears errors on reopening and ignores late answers from a closed panel', async () => {
    let finish!: (value: ReturnType<typeof ok>) => void;
    call.mockResolvedValueOnce(list).mockResolvedValueOnce(ok(head)).mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(ok({version,rules:[]}));
    await open(); await tap(toggle); await screen.findByText(failed);
    await tap(toggle); await tap(toggle); await tap(toggle); await tap(toggle);
    await screen.findByText('No trip routines in this period.');
    await act(async () => finish(loaded));
    expect(screen.queryByText(/Breakfast/)).toBeNull();
    expect(screen.queryByText(failed)).toBeNull();
  });
});
