/**
 * PlanItemSheet: the hour of a plan item as the plan means it, and an edit that sends only what was changed.
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { TripPlanItem } from '../../types/models.ts';

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible }: any) => (visible === false ? null : R.createElement(actual.View, null, children));
  return new Proxy(actual, { get(target, prop, receiver) {
    if (prop === 'Modal') return MockModal;
    if (prop === 'ActivityIndicator') return () => null;
    return Reflect.get(target, prop, receiver);
  } });
});

const mockUpdate = jest.fn();
const mockRemove = jest.fn();
jest.mock('../../features/trips/planning/tripPlan.ts', () => ({
  ...jest.requireActual('../../features/trips/planning/tripPlan.ts'),
  updatePlanItem: (...args: unknown[]) => mockUpdate(...args),
  removePlanItem: (...args: unknown[]) => mockRemove(...args),
}));
type Picker = { mode?: string; value: Date | null; onChange: (d: Date) => void; onClear: () => void };
const mockPickers: { day?: Picker; time?: Picker } = {};
// NOTE: intentional stub — the native picker is replaced by its props, so a test can choose a day or an hour.
jest.mock('../DateTimePickerField', () => ({
  DatePickerField: (props: Picker) => { mockPickers[props.mode === 'time' ? 'time' : 'day'] = props; return null; },
}));
// NOTE: intentional stub — the place picker is not under test.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

import { PlanItemSheet } from '../itinerary/PlanItemSheet.tsx';

const phone = process.env.TZ ?? 'America/Los_Angeles';
const HANOI = 'Asia/Ho_Chi_Minh';
const item = (over: Partial<TripPlanItem>): TripPlanItem => ({
  id: 'i1', tripId: 't1', creatorId: 'me', title: 'Dinner', category: 'dining', status: 'tentative', sourceType: 'place', sourceId: 'p1',
  dayDate: '2031-05-10', startsAt: '2031-05-10T19:00:00+00:00', endsAt: '2031-05-10T21:00:00+00:00', timeKind: 'written', timeZone: HANOI, effectiveDay: '2031-05-10',
  locationName: null, notes: null, sortOrder: 1, visibility: 'members', lat: null, lng: null, locationIsPrivate: false, lockType: 'flexible', warnings: [],
  createdAt: '2031-01-01T00:00:00Z', updatedAt: '2031-01-01T00:00:00Z', ...over,
});
const open = (i: TripPlanItem, edit = false, tripZones?: React.ComponentProps<typeof PlanItemSheet>['tripZones']) => render(
  <PlanItemSheet item={i} tripZones={tripZones} tripId="t1" currentUserId="me" isOwner canEdit startInEditMode={edit} onClose={() => {}} onUpdated={mockUpdated} onRemoved={() => {}} />,
);
const mockUpdated = jest.fn();
const save = () => act(async () => { fireEvent.press(screen.getByLabelText('Save changes')); });
beforeEach(() => { jest.clearAllMocks(); mockUpdate.mockImplementation(async (_t: string, id: string, patch: object) => ({ ...item({}), id, ...patch })); });

const meetup = { sourceType: 'meetup' as const, dayDate: null };
const event = { sourceType: 'event' as never, startsAt: '2031-05-10T18:30:00+00:00', endsAt: null, timeKind: 'moment', effectiveDay: '2031-05-11' };
const elsewhere = phone === HANOI ? '' : ' · Ho Chi Minh time';
it.each<[string, Partial<TripPlanItem>, string]>([
  ['a written hour', {}, 'Sat, May 10, 2031, 7:00 PM'],
  ['a copied meetup without a day', meetup, 'Sat, May 10, 2031, 7:00 PM'],
  ['an event on the clock of the trip', event, `Sun, May 11, 2031, 1:30 AM${elsewhere}`],
  ['a booking that names only its date', { sourceType: 'manual', startsAt: '2031-05-10T00:00:00+00:00', timeKind: 'day', timeZone: null }, 'Sat, May 10, 2031'],
  ['an unsettled hour', { sourceType: 'manual', timeKind: 'unsettled', timeZone: null }, 'Sat, May 10, 2031, 7:00 PM'],
  ['a private item of another member', { title: 'Private plan', sourceId: null, locationWithheld: true, sourceType: 'manual' }, 'Sat, May 10, 2031, 7:00 PM'],
  ['an older server, which sends no kind', { ...meetup, timeKind: undefined, timeZone: undefined, effectiveDay: undefined }, 'Sat, May 10, 2031, 7:00 PM'],
])('shows %s', async (_name, over, text) => {
  await open(item(over));
  expect(screen.getByText(text)).toBeTruthy();
});

it('sends only the title when only the title was changed', async () => {
  await open(item(meetup), true);
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Title'), 'Late dinner'); });
  await save();
  expect(mockUpdate.mock.calls.map((call) => call.slice(0, 3))).toEqual([['t1', 'i1', { title: 'Late dinner' }]]);
});

it('writes nothing when nothing was changed', async () => {
  await open(item(event), true);
  await save();
  expect(mockUpdate).not.toHaveBeenCalled();
  expect(mockUpdated).not.toHaveBeenCalled();
});

it('does not put back what somebody else changed while the form was open', async () => {
  const sheet = (i: TripPlanItem) => <PlanItemSheet item={i} tripId="t1" currentUserId="me" isOwner canEdit startInEditMode onClose={() => {}} onUpdated={mockUpdated} onRemoved={() => {}} />;
  const view = await render(sheet(item({ notes: 'Window table' })));
  await view.rerender(sheet(item({ notes: 'Table 4, ask for Ana', startsAt: '2031-05-10T20:00:00+00:00', status: 'confirmed' })));
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Title'), 'Late dinner'); });
  await save();
  expect(mockUpdate.mock.calls.map((call) => call.slice(0, 3))).toEqual([['t1', 'i1', { title: 'Late dinner' }]]);
});

it('sends a field again after a save that was not answered, also when it is put back as it was', async () => {
  mockUpdate.mockRejectedValueOnce(new Error('Network request failed'));
  await open(item({ notes: 'Window table' }), true);
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Notes'), 'No nuts'); });
  await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 20, 15)));
  await save();
  expect(mockUpdate.mock.calls[0][2]).toEqual({ dayDate: '2031-05-10', startsAt: '2031-05-10T20:15:00', notes: 'No nuts' });
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Notes'), 'Window table'); });
  await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 19, 0)));
  await save();
  expect(mockUpdate.mock.calls[1][2]).toEqual({ dayDate: '2031-05-10', startsAt: '2031-05-10T19:00:00', notes: 'Window table' });
  expect(mockUpdated).toHaveBeenCalledTimes(1);
});

it.each<[string, Partial<TripPlanItem>, object]>([
  ['a written item', {}, { dayDate: '2031-05-10', startsAt: '2031-05-10T20:15:00' }],
  ['an event', event, { dayDate: '2031-05-11', startsAt: '2031-05-11T20:15:00', readIn: null }],
])('an hour typed for %s before the page was left is still in the form after it, and only it is sent', async (_name, over, sent) => {
  const buffer: { current: React.ComponentProps<typeof PlanItemSheet>['resume'] } = { current: null };
  const sheet = (resume?: typeof buffer.current) => <PlanItemSheet item={item(over)} tripId="t1" currentUserId="me" isOwner canEdit startInEditMode editBuffer={buffer as never} resume={resume} onClose={() => {}} onUpdated={mockUpdated} onRemoved={() => {}} />;
  const view = await render(sheet());
  await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 20, 15)));
  const draft = buffer.current;
  await view.rerender(<></>);
  await view.rerender(sheet(draft));
  expect(mockPickers.time!.value!.getHours()).toBe(20);
  await save();
  expect(mockUpdate.mock.calls.map((call) => call.slice(0, 3))).toEqual([['t1', 'i1', sent]]);
});

it('a day chosen before the page was left is still in the form after it; and a form that is closed or cancelled is given up', async () => {
  const buffer: { current: React.ComponentProps<typeof PlanItemSheet>['resume'] } = { current: null }, onDiscard = jest.fn(), onClose = jest.fn();
  const sheet = (resume?: typeof buffer.current) => <PlanItemSheet item={item({})} tripId="t1" currentUserId="me" isOwner canEdit startInEditMode editBuffer={buffer as never} resume={resume} onDiscard={onDiscard} onClose={onClose} onUpdated={mockUpdated} onRemoved={() => {}} />;
  const view = await render(sheet());
  await act(async () => mockPickers.day!.onChange(new Date(2031, 4, 12)));
  const draft = buffer.current;
  await view.rerender(<></>);
  await view.rerender(sheet(draft));
  expect(mockPickers.day!.value!.getDate()).toBe(12);
  expect(onDiscard).not.toHaveBeenCalled();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const answer = (text: string) => act(async () => { alert.mock.calls.at(-1)![2]!.find((b) => b.text === text)!.onPress!(); });
  await act(async () => { fireEvent.press(screen.getByLabelText('Close plan item')); });
  await answer('Keep editing');
  expect([onDiscard.mock.calls.length, onClose.mock.calls]).toEqual([0, []]);
  await act(async () => { fireEvent.press(screen.getByLabelText('Close plan item')); });
  await answer('Discard');
  expect([onDiscard.mock.calls.length, onClose.mock.calls]).toEqual([1, [[false]]]);
  await act(async () => { fireEvent.press(screen.getByLabelText('Cancel item editing')); });
  await answer('Discard');
  expect(onDiscard).toHaveBeenCalledTimes(2);
  alert.mockRestore();
});

it('sends the same save again with the same key, and another one with a new key', async () => {
  mockUpdate.mockRejectedValueOnce(new Error('Network request failed')).mockRejectedValueOnce(new Error('Network request failed'));
  await open(item({ notes: 'Window table' }), true);
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Notes'), 'No nuts'); });
  await save(); await save();
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Notes'), 'No milk'); });
  await save();
  const keys = mockUpdate.mock.calls.map((call) => call[3]);
  expect(keys[0]).toMatch(/^plan-edit:/);
  expect([keys[1] === keys[0], keys[2] === keys[0]]).toEqual([true, false]);
});

it('takes back an hour that may have been saved for an item without one', async () => {
  mockUpdate.mockRejectedValueOnce(new Error('Network request failed'));
  await open(item({ startsAt: null, endsAt: null }), true);
  await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 20, 15)));
  await save();
  await act(async () => mockPickers.time!.onClear());
  await save();
  expect(mockUpdate.mock.calls[1][2]).toEqual({ dayDate: '2031-05-10', startsAt: null });
});

it.each<[string, Partial<TripPlanItem>, number, string, object]>([
  ['a written item', {}, 19, '2031-05-10T20:15:00', {}],
  ['a copied meetup without a day', meetup, 19, '2031-05-10T20:15:00', {}],
  ['an unsettled item', { sourceType: 'manual', timeKind: 'unsettled', timeZone: null }, 19, '2031-05-10T20:15:00', {}],
  ['an event', event, 1, '2031-05-11T20:15:00', { readIn: null }],
])('opens %s on the hour it shows and sends a new one with its day', async (_name, over, hour, startsAt, more) => {
  await open(item(over), true);
  expect(mockPickers.time!.value!.getHours()).toBe(hour);
  await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 20, 15)));
  await save();
  expect(mockUpdate.mock.calls[0][2]).toEqual({ dayDate: startsAt.slice(0, 10), startsAt, ...more });
});

it('says in which zone the hour of an event is, and does not of a written one', async () => {
  await open(item(event), true);
  expect(Boolean(screen.queryByText('Times are in Ho Chi Minh time.'))).toBe(phone !== HANOI);
});

it('says that the hour of an event on a new day is local time there, and leaves its zone to the server', async () => {
  await open(item(event), true);
  await act(async () => mockPickers.day!.onChange(new Date(2031, 4, 13, 12)));
  expect(screen.getByText(/local time where the trip is on that day/)).toBeTruthy();
  await save();
  expect(mockUpdate.mock.calls[0][2]).toEqual({ dayDate: '2031-05-13', startsAt: '2031-05-13T01:30:00', readIn: null });
});

it('names the zone in which a new hour of an event is read before it is saved, also on the same day', async () => {
  const from = Date.parse('2031-05-11T06:00:00Z'); // 13:00 in Hanoi, 15:00 in Tokyo
  await open(item(event), true, { base: HANOI, stages: [{ zone: 'Asia/Tokyo', from, to: null }] });
  await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 9, 0)));
  expect(screen.getByText('This hour is read in Ho Chi Minh time.')).toBeTruthy();
  await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 13, 30)));
  expect(screen.getByText('We cannot tell which time zone this hour is in. Choose another hour.')).toBeTruthy();
  await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 20, 15)));
  expect(screen.getByText('This hour is read in Tokyo time.')).toBeTruthy();
  await save();
  expect(mockUpdate.mock.calls[0][2]).toEqual({ dayDate: '2031-05-11', startsAt: '2031-05-11T20:15:00', readIn: 'Asia/Tokyo' });
});

it('asks for a day instead of dropping the hour', async () => {
  await open(item({ dayDate: null, startsAt: null, endsAt: null, effectiveDay: null }), true);
  await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 20, 15)));
  await save();
  expect(mockUpdate).not.toHaveBeenCalled();
  expect(screen.getByText(/A time is saved together with its date/)).toBeTruthy();
});

describe('a slot whose title and place are withheld', () => {
  const slot = item({ creatorId: 'ana', title: 'Private plan', sourceType: 'manual', sourceId: null, locationWithheld: true });
  const refusal = 'Only the person who added this private plan can change it.';

  it('has no form for the organizer, also when it was asked for', async () => {
    await open(slot, true);
    expect(screen.queryByLabelText('Save changes')).toBeNull();
    expect(screen.getByText('Private plan')).toBeTruthy();
  });

  it('says why it is refused when it became private while the form was open, and keeps what was typed', async () => {
    mockUpdate.mockRejectedValueOnce(new Error(refusal));
    await open(item({ creatorId: 'ana' }), true);
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Title'), 'Dinner at Ana\'s'); });
    await save();
    expect(mockUpdate.mock.calls[0][2]).toEqual({ title: 'Dinner at Ana\'s' });
    expect(screen.getByText(refusal)).toBeTruthy();
    expect(screen.getByLabelText('Title').props.value).toBe('Dinner at Ana\'s');
    expect(mockUpdated).not.toHaveBeenCalled();
  });

  it('takes a new time and a new status from the person who added it, and sends nothing that is withheld', async () => {
    await open({ ...slot, creatorId: 'me' }, true);
    await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 20, 15)));
    await act(async () => { fireEvent.press(screen.getByText('Confirmed')); });
    await save();
    expect(mockUpdate.mock.calls.map((call) => call.slice(0, 3))).toEqual([['t1', 'i1', { dayDate: '2031-05-10', startsAt: '2031-05-10T20:15:00', status: 'confirmed' }]]);
    expect(mockUpdated).toHaveBeenCalledTimes(1);
  });

  it('sends the note of the person who added it again, since that one is shown to them', async () => {
    mockUpdate.mockRejectedValueOnce(new Error('Network request failed'));
    await open({ ...slot, creatorId: 'me', notes: 'Bring wine' }, true);
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Notes'), 'Bring water'); });
    await save();
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Notes'), 'Bring wine'); });
    await save();
    expect(mockUpdate.mock.calls[1][2]).toEqual({ notes: 'Bring wine' });
  });
});

describe('removing an item', () => {
  const onClose = jest.fn(), onRemoved = jest.fn();
  const remove = async () => {
    const asked = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await render(<PlanItemSheet item={item({})} tripId="t1" currentUserId="me" isOwner canEdit onClose={onClose} onUpdated={mockUpdated} onRemoved={onRemoved} />);
    await act(async () => { fireEvent.press(screen.getByText('Remove')); });
    const yes = asked.mock.calls[0][2]!.find((b) => b.text === 'Remove')!;
    await act(async () => { yes.onPress!(); });
    return asked;
  };
  afterEach(() => jest.restoreAllMocks());

  it('tells only that it is gone: closing it as well would offer Safe Return for it', async () => {
    mockRemove.mockResolvedValueOnce(undefined);
    await remove();
    expect(onRemoved).toHaveBeenCalledWith('i1');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says that the item is being removed when it is closed meanwhile, and no longer after a refusal', async () => {
    let refuse!: (e: Error) => void;
    mockRemove.mockReturnValueOnce(new Promise((_done, no) => { refuse = no; }));
    const asked = await remove();
    await act(async () => { fireEvent.press(screen.getByLabelText('Close plan item')); });
    expect(onClose.mock.calls).toEqual([[true]]);
    await act(async () => refuse(new Error('Not allowed')));
    expect(asked).toHaveBeenLastCalledWith('There was a problem', 'Not allowed');
    await act(async () => { fireEvent.press(screen.getByLabelText('Close plan item')); });
    expect(onClose.mock.calls).toEqual([[true], [false]]);
    expect(onRemoved).not.toHaveBeenCalled();
  });
});

it('a save that is repeated after somebody else changed the plan does not close as saved', async () => {
  const newer = { ...item({ title: 'Short walk' }), changedSince: true };
  mockUpdate.mockRejectedValueOnce(new Error('Network request failed')).mockResolvedValueOnce(newer);
  await open(item({ title: 'Walk' }), true);
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Title'), 'Long walk'); });
  await save(); await save();
  expect(mockUpdated).not.toHaveBeenCalled();
  expect(screen.getByText(/changed after your save/)).toBeTruthy();
  await save();
  const [first, second, third] = mockUpdate.mock.calls;
  expect([second[3] === first[3], third[3] === first[3], third[2]]).toEqual([true, false, { title: 'Long walk' }]);
  expect(mockUpdated).toHaveBeenCalledTimes(1);
});

it('leaving the form after such a save shows the plan as it is now', async () => {
  const newer = { ...item({ title: 'Short walk' }), changedSince: true };
  mockUpdate.mockResolvedValueOnce(newer);
  await open(item({ title: 'Walk' }), true);
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Title'), 'Long walk'); });
  await save();
  const asked = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await act(async () => { fireEvent.press(screen.getByLabelText('Cancel item editing')); });
  expect(mockUpdated).not.toHaveBeenCalled(); // the title that was typed is not dropped without a question
  await act(async () => { asked.mock.calls[0]![2]!.find((button) => button.text === 'Stop')!.onPress!(); });
  asked.mockRestore();
  expect(mockUpdated).toHaveBeenCalledWith(newer);
});

describe('closing the whole sheet after a save that somebody else changed', () => {
  const newer = { ...item({ title: 'Short walk' }), changedSince: true };
  const told: string[] = [];
  const sheet = (i: TripPlanItem, reload?: () => void) => <PlanItemSheet item={i} tripId="t1" currentUserId="me" isOwner canEdit startInEditMode
    onReloadRevision={reload} onClose={() => { told.push('closed'); }} onUpdated={(u) => { told.push(u.title); }} onRemoved={() => {}} />;
  const closeIt = async () => {
    const asked = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await act(async () => { fireEvent.press(screen.getByLabelText('Close plan item')); });
    if (asked.mock.calls.length) await act(async () => { asked.mock.calls[0]![2]!.find((button) => button.text === 'Stop')!.onPress!(); });
    asked.mockRestore();
  };
  const saveIt = async () => {
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Title'), 'Long walk'); });
    await save();
  };
  beforeEach(() => { told.length = 0; });

  it('shows the plan as it is now, as leaving the form does', async () => {
    mockUpdate.mockResolvedValueOnce(newer);
    await render(sheet(item({ title: 'Walk' })));
    await saveIt();
    await closeIt();
    expect(told).toEqual(['Short walk', 'closed']);
  });

  it('tells nothing older once the form was built again, a newer plan has been read, or the save went through', async () => {
    mockUpdate.mockResolvedValueOnce(newer);
    const view = await render(sheet(item({ title: 'Walk' })));
    await saveIt();
    await view.rerender(sheet(item({ title: 'Walk by the sea' }), () => {}));
    await closeIt();
    expect(told).toEqual(['closed']);

    told.length = 0;
    await view.rerender(sheet(item({ title: 'Walk by the sea', updatedAt: '2031-01-02T00:00:00Z' })));
    await closeIt();
    expect(told).toEqual(['closed']);

    told.length = 0;
    mockUpdate.mockResolvedValueOnce(newer);
    await saveIt();
    await save();
    expect(told).toEqual(['Long walk']);
    await closeIt();
    expect(told).toEqual(['Long walk', 'closed']);
  });
});
