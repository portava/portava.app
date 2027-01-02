/**
 * A private plan is changed and removed by the person who added it, and by nobody else, the trip's owner included. The
 * server refuses it, so the plan does not offer it: not in the menu of the row, not in its details, not in a form that was
 * open. Where it stands in the list is the owner's to decide as before. Everything else in the plan is as it was.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { TimelineView } from '../TimelineView.tsx';
import { PlanItemSheet } from '../PlanItemSheet.tsx';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
// NOTE: exhaustive for what the plan calls take from it: the token of the signed-in person.
jest.mock('../../../services/apiToken.ts', () => ({ freshToken: async () => 'token' }));
// NOTE: stubs: native date and place pickers.
jest.mock('../../DateTimePickerField', () => ({ DatePickerField: () => null }));
// NOTE: stub: see above.
jest.mock('../../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

const DAY = '2097-03-06';
const row = (over: Record<string, unknown> = {}) => ({
  id: 'row', tripId: 'trip', creatorId: 'ana', title: 'Dinner', category: 'dining', status: 'confirmed', sourceType: 'manual', sourceId: null,
  dayDate: DAY, startsAt: null, endsAt: null, locationName: 'Soho', notes: null, sortOrder: 0, visibility: 'members', privacyScope: 'crew', lat: null, lng: null, locationIsPrivate: false,
  warnings: [], createdAt: DAY, updatedAt: DAY, ...over,
}) as any;
type Viewer = { currentUserId?: string; isOwner?: boolean; canEdit?: boolean };
const details = jest.fn();
const list = (items: unknown[], who: Viewer = {}) => (
  <TimelineView buckets={[{ key: DAY, items: items as any }]} tripId="trip" currentUserId="me" isOwner canEdit onItemPress={details} onEditPress={jest.fn()} onItemsChanged={jest.fn()} {...who} />
);
const sheet = (item: unknown, who: Viewer & { startInEditMode?: boolean } = {}) => (
  <PlanItemSheet item={item as any} tripId="trip" currentUserId="me" isOwner onClose={jest.fn()} onUpdated={jest.fn()} onRemoved={jest.fn()} {...who} />
);
const optionsFor = (title: string) => screen.queryByRole('button', { name: `Options for ${title}` });
const CHANGES = ['Edit / Reschedule', 'Move to unscheduled', 'Mark as done', 'Mark as tentative', 'Remove from plan'];
const offered = () => CHANGES.filter((x) => screen.queryByText(x));
const inDetails = () => ['Edit', 'Remove', 'Status', 'Mark Tentative', 'Mark Done', 'Mark Cancelled'].filter((x) => screen.queryByText(x));
const ALL_DETAILS = ['Edit', 'Remove', 'Status', 'Mark Tentative', 'Mark Done', 'Mark Cancelled'];
beforeEach(() => { details.mockClear(); });

/** Each way in which the server says that a plan is private. */
const PRIVATE: [string, Record<string, unknown>][] = [
  ['its place is private, and withheld', { title: 'Private plan', locationName: null, locationIsPrivate: true, locationWithheld: true }],
  ['its place is private, and was shared with the viewer', { locationIsPrivate: true }],
  ['its place is open and only chosen people see the plan', { privacyScope: 'selected_participants' }],
  ['a scope this app does not know', { privacyScope: 'my_family' }],
  ['a gem that is closed to the viewer', { title: 'Private plan', locationName: null, locationWithheld: true }],
  ['an older server, which names no scope', { locationIsPrivate: true, privacyScope: undefined }],
];

describe.each(PRIVATE)('somebody else\'s private plan: %s', (_, over) => {
  it('the trip\'s owner sees it, opens its details, and is offered no change', async () => {
    const item = row(over);
    const view = await render(list([item]));
    expect(optionsFor(item.title)).toBeNull(); // there would be nothing in it that a tap on the row does not do
    await fireEvent.press(screen.getByText(item.title));
    expect(details).toHaveBeenCalledWith(item);
    await view.unmount();
    await render(sheet(item));
    expect(screen.getByText(item.title)).toBeTruthy();
    expect(inDetails()).toEqual([]);
  });
});

describe('everything else is as before', () => {
  it.each<[string, Record<string, unknown>, Viewer]>([
    ['the owner, on somebody\'s plan for the crew', {}, {}],
    ['the owner, on a public one', { visibility: 'public', privacyScope: 'public' }, {}],
    ['the owner, on one whose scope was not read', { privacyScope: null }, {}],
    ['the owner, on one of an older server', { privacyScope: undefined }, {}],
    ['a member, on their own private one', { creatorId: 'me', locationIsPrivate: true, privacyScope: 'private' }, { isOwner: false }],
    ['a member, on their own copy of a gem that was closed to them', { creatorId: 'me', title: 'Private plan', locationIsPrivate: true, locationWithheld: true }, { isOwner: false }],
  ])('%s: every change is offered', async (_, over, who) => {
    const item = row(over);
    const view = await render(list([item], who));
    await fireEvent.press(optionsFor(item.title)!);
    expect(offered()).toEqual(CHANGES);
    expect(screen.getByText('View details')).toBeTruthy();
    await view.unmount();
    await render(sheet(item, who));
    expect(inDetails()).toEqual(ALL_DETAILS);
  });

  it.each<[string, Record<string, unknown>, Viewer]>([
    ['a member on somebody else\'s plan', {}, { isOwner: false }],
    ['the owner of a trip whose plan cannot be changed', {}, { canEdit: false }],
    ['the maker, when the plan cannot be changed', { creatorId: 'me', locationIsPrivate: true }, { isOwner: false, canEdit: false }],
  ])('%s is offered nothing', async (_, over, who) => {
    const view = await render(list([row(over)], who));
    expect(optionsFor('Dinner')).toBeNull();
    await view.unmount();
    await render(sheet(row(over), who));
    expect(inDetails()).toEqual([]);
  });
});

describe('when the server says whether this person may change somebody else\'s private plan, that decides', () => {
  const left = { title: 'Private plan', locationName: null, locationIsPrivate: true, locationWithheld: true, mayChange: true };

  it('its maker has left the trip: the owner may finish it and take it out, and not edit it or give it another day', async () => {
    const view = await render(list([row(left)]));
    await fireEvent.press(optionsFor('Private plan')!);
    expect(offered()).toEqual(['Mark as done', 'Mark as tentative', 'Remove from plan']);
    await view.unmount();
    await render(sheet(row(left)));
    expect(inDetails()).toEqual(ALL_DETAILS.filter((x) => x !== 'Edit'));
  });

  it('nor is there a form when one is asked for, and it can still be taken out there', async () => {
    await render(sheet(row(left), { startInEditMode: true }));
    expect(screen.queryByLabelText('Save changes')).toBeNull();
    expect(inDetails()).toEqual(ALL_DETAILS.filter((x) => x !== 'Edit'));
  });

  it.each<[string, Record<string, unknown>]>([['a private one', { locationIsPrivate: true }], ['one that nothing else tells is private', {}]])('no: nothing is offered on %s', async (_, over) => {
    const view = await render(list([row({ ...over, mayChange: false })]));
    expect(optionsFor('Dinner')).toBeNull();
    await view.unmount();
    await render(sheet(row({ ...over, mayChange: false })));
    expect(inDetails()).toEqual([]);
  });

  it('a yes does not open a plan of which this person may change nothing at all', async () => {
    await render(list([row(left)], { canEdit: false }));
    expect(optionsFor('Private plan')).toBeNull();
  });

  it.each([null, 'true', 1])('anything but yes or no (%p) says nothing', async (mayChange) => {
    const view = await render(list([row({ locationIsPrivate: true, mayChange })]));
    expect(optionsFor('Dinner')).toBeNull();
    await view.rerender(list([row({ mayChange })]));
    await fireEvent.press(optionsFor('Dinner')!);
    expect(offered()).toEqual(CHANGES);
  });
});

it('the owner still moves somebody\'s private plan up and down among those of the same time, and that is all the menu has', async () => {
  const theirs = row({ id: 'b', title: 'Private plan', locationIsPrivate: true, locationWithheld: true, sortOrder: 1 });
  await render(list([row({ id: 'a', title: 'Museum' }), theirs, row({ id: 'c', title: 'Park', sortOrder: 2 })]));
  expect(screen.getAllByTestId('plan-item-drag-handle')).toHaveLength(3);
  await fireEvent.press(optionsFor('Private plan')!);
  expect(offered()).toEqual([]);
  for (const there of ['View details', 'Move earlier', 'Move later', 'Cancel']) expect(screen.getByText(there)).toBeTruthy();
});

it('a menu that is open loses the changes when its plan becomes private', async () => {
  const view = await render(list([row()]));
  await fireEvent.press(optionsFor('Dinner')!);
  expect(offered()).toEqual(CHANGES);
  await view.rerender(list([row({ locationIsPrivate: true })]));
  expect(offered()).toEqual([]);
  expect(screen.queryByText('View details')).toBeNull();
});

it('so does a form that is open, and nothing of it can be sent any more', async () => {
  const view = await render(sheet(row(), { startInEditMode: true }));
  await fireEvent.changeText(screen.getByLabelText('Title'), 'Late dinner');
  await view.rerender(sheet(row({ privacyScope: 'private' }), { startInEditMode: true }));
  expect(screen.queryByLabelText('Save changes')).toBeNull();
  expect(screen.getByText('Dinner')).toBeTruthy();
});

describe('a refusal that arrives all the same, because the plan became private a moment ago, is told in the server\'s words', () => {
  const SAID = 'Only the person who added this private plan can change it.';
  const realFetch = global.fetch;
  let told: jest.SpyInstance;
  beforeEach(() => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 403, json: async () => ({ ok: false, error: 'forbidden', message: SAID }) })) as any;
    told = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => { global.fetch = realFetch; told.mockRestore(); });

  it.each(['Move to unscheduled', 'Mark as done', 'Mark as tentative'])('"%s" in the menu', async (what) => {
    await render(list([row()]));
    await fireEvent.press(optionsFor('Dinner')!);
    await fireEvent.press(screen.getByText(what));
    await waitFor(() => expect(told.mock.calls).toEqual([['There was a problem', SAID]]));
  });

  it('removing it, another status, and saving the form', async () => {
    await render(sheet(row()));
    await fireEvent.press(screen.getByText('Remove'));
    await act(async () => { told.mock.calls[0][2].find((b: { text: string }) => b.text === 'Remove').onPress(); });
    expect(told).toHaveBeenLastCalledWith('There was a problem', SAID);
    await fireEvent.press(screen.getByText('Mark Done'));
    await waitFor(() => expect(told).toHaveBeenCalledTimes(3));
    expect(told).toHaveBeenLastCalledWith('Could not mark this as done', SAID);
    await fireEvent.press(screen.getByText('Edit'));
    await fireEvent.changeText(screen.getByLabelText('Title'), 'Late dinner');
    await fireEvent.press(screen.getByLabelText('Save changes'));
    expect(await screen.findByText(SAID)).toBeTruthy();
  });
});
