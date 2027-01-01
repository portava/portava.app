/**
 * A layover that is live decides what its row in the trip's plan says. For the person whose it is, the row offers only the
 * rest; for everybody else, and once the layover is over, it is like any other. A change the server refuses all the same is
 * told in the server's own words: only fetch is replaced here, so they come all the way from its answer to the screen.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { TimelineView } from '../TimelineView.tsx';
import { PlanItemSheet } from '../PlanItemSheet.tsx';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: (...a: unknown[]) => mockPush(...a) } }));
// NOTE: exhaustive for what the plan calls take from it: the token of the signed-in person.
jest.mock('../../../services/apiToken.ts', () => ({ freshToken: async () => 'token' }));
// NOTE: stubs: native date and place pickers.
jest.mock('../../DateTimePickerField', () => ({ DatePickerField: () => null }));
// NOTE: stub: see above.
jest.mock('../../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

const DAY = '2097-03-06', NOTE = 'This follows your layover. Change it there.';
const LIVE = { endInstant: '2097-03-06T16:20:00Z' };
const row = (over: Record<string, unknown> = {}) => ({
  id: 'row', tripId: 'trip', creatorId: 'me', title: 'Layover in London (LHR)', category: 'layover', status: 'confirmed', sourceType: 'layover_session', sourceId: 'sess-1',
  dayDate: DAY, startsAt: null, endsAt: null, locationName: 'Heathrow', notes: null, sortOrder: 0, visibility: 'members', lat: null, lng: null, locationIsPrivate: true,
  warnings: [], createdAt: DAY, updatedAt: DAY, ...over,
}) as any;
const list = (item: unknown) => (
  <TimelineView buckets={[{ key: DAY, items: [item as any] }]} tripId="trip" currentUserId="me" isOwner canEdit onItemPress={jest.fn()} onEditPress={jest.fn()} onItemsChanged={jest.fn()} />
);
const sheet = (item: unknown, over: Partial<React.ComponentProps<typeof PlanItemSheet>> = {}) => (
  <PlanItemSheet item={item as any} tripId="trip" currentUserId="me" isOwner onClose={jest.fn()} onUpdated={jest.fn()} onRemoved={jest.fn()} {...over} />
);
const openMenu = () => fireEvent.press(screen.getByRole('button', { name: /^Options for/ }));

const realFetch = global.fetch, fetched = jest.fn();
let told: jest.SpyInstance;
const sent = () => fetched.mock.calls.map(([url, o]) => [o.method, url.replace(/^.*\/api\/trips\/trip\/plan/, ''), o.body ? JSON.parse(o.body) : undefined]);
const refuse = (status: number, message?: string) => fetched.mockResolvedValue({ ok: false, status, json: async () => ({ ok: false, error: 'conflict', reason: 'TRIP_PLAN_FOLLOWS_LAYOVER', message }) });
beforeEach(() => {
  mockPush.mockClear();
  fetched.mockReset().mockImplementation(async (_url: string, o: { body: string }) => ({ ok: true, status: 200, json: async () => row(JSON.parse(o.body)) }));
  global.fetch = fetched as any;
  told = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { global.fetch = realFetch; jest.restoreAllMocks(); });

describe('while the layover is live', () => {
  it('its row\'s menu offers only what the layover does not decide, says where the rest is, and leads there', async () => {
    await render(list(row(LIVE)));
    await openMenu();
    for (const gone of ['Move to unscheduled', 'Mark as done', 'Mark as tentative', 'Remove from plan', 'Edit / Reschedule']) expect(screen.queryByText(gone)).toBeNull();
    for (const there of ['View details', 'Edit', NOTE]) expect(screen.getByText(there)).toBeTruthy();
    const open = screen.getByText('Open this layover');
    await act(async () => { fireEvent.press(open); fireEvent.press(open); });
    expect(screen.queryByText('Open this layover')).toBeNull(); // the menu goes first: a page opened under it takes no touch
    expect(mockPush).not.toHaveBeenCalled();
    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => { setTimeout(r, 50); }); });
    expect(mockPush.mock.calls).toEqual([['/layover/sess-1']]);
  });

  it('its details offer neither Remove nor another status, and editing asks only for the notes', async () => {
    await render(sheet(row(LIVE)));
    for (const gone of ['Remove', 'Status', 'Mark Done', 'Mark Cancelled']) expect(screen.queryByText(gone)).toBeNull();
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.getByText('Open this layover')).toBeTruthy();
    await fireEvent.press(screen.getByText('Edit'));
    expect(screen.queryByText(/^(Title|Category|Date|Time|Location|Status)\b/)).toBeNull();
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.queryByText(/Autopilot/)).toBeNull(); // it never moves a layover
    await fireEvent.changeText(screen.getByLabelText('Notes'), 'Lounge 3');
    await fireEvent.press(screen.getByLabelText('Save changes'));
    expect(sent()).toEqual([['PATCH', '/items/row', { notes: 'Lounge 3' }]]);
  });

  it('what an earlier draft says about the rest is not sent with the notes', async () => {
    const resume = { id: 'row', tripId: 'trip', viewer: 'me', updatedAt: DAY, title: 'My lunch', category: 'dining', dayDate: null, startsAt: null, locationName: 'Soho', status: 'tentative', lockType: 'fixed', notes: 'Lounge 3', time: '' };
    await render(sheet(row(LIVE), { resume: resume as any, startInEditMode: true }));
    await fireEvent.press(screen.getByLabelText('Save changes'));
    expect(sent()).toEqual([['PATCH', '/items/row', { notes: 'Lounge 3' }]]);
  });

  it('it ends on its own: the menu that is opened after that has everything again', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2097-03-06T16:00:00Z'));
    await render(list(row(LIVE)));
    await openMenu();
    expect(screen.queryByText('Remove from plan')).toBeNull();
    await fireEvent.press(screen.getByText('Cancel'));
    now.mockReturnValue(Date.parse('2097-03-06T16:21:00Z'));
    await openMenu();
    expect(screen.getByText('Remove from plan')).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

it.each([
  ['it is done', { ...LIVE, status: 'done' }],
  ['it was cancelled', { ...LIVE, status: 'cancelled' }],
  ['it was skipped', { ...LIVE, status: 'skipped' }],
  ['its end has passed', { endInstant: '2020-01-01T00:00:00Z' }],
  ['the server does not say when it ends, as an older one', {}],
  ['it is another kind of plan', { ...LIVE, sourceType: 'place', sourceId: 'p-1' }],
])('the row is like any other when %s', async (_, over) => {
  const view = await render(list(row(over)));
  await openMenu();
  for (const there of ['Edit / Reschedule', 'Move to unscheduled', 'Mark as tentative', 'Remove from plan']) expect(screen.getByText(there)).toBeTruthy();
  expect(screen.queryByText(NOTE)).toBeNull();
  await view.unmount();
  await render(sheet(row(over)));
  expect(screen.getByText('Remove')).toBeTruthy();
  expect(screen.getByText('Mark Tentative')).toBeTruthy();
  expect(screen.queryByText(NOTE)).toBeNull();
  await fireEvent.press(screen.getByText('Edit'));
  expect(screen.getByText('Title')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Category, Layover' })).toBeTruthy();
  expect(screen.getByText('Autopilot handling')).toBeTruthy();
  expect(screen.queryByText(NOTE)).toBeNull();
});

it.each([
  ['as the owner of the trip sees it', { title: 'Private plan', sourceType: 'manual', sourceId: null }],
  ['shared together with its source', {}],
  ['opened to the whole trip', { locationIsPrivate: false, privacyScope: 'crew' }],
])('somebody else\'s layover, %s, is theirs alone to change: no menu, and nothing in its details', async (_, over) => {
  const item = row({ ...LIVE, creatorId: 'other', ...over });
  const view = await render(list(item));
  expect(screen.queryByRole('button', { name: /^Options for/ })).toBeNull();
  await view.unmount();
  await render(sheet(item));
  for (const gone of ['Edit', 'Remove', 'Mark Done', NOTE, 'Open this layover']) expect(screen.queryByText(gone)).toBeNull();
});

describe('a change the server refuses, as from a screen that is out of date, is told in its own words', () => {
  const CHANGE = 'This follows your layover. Open the layover to change it.', REMOVE = 'This follows your layover. To take it out of this trip, open the layover.';
  const OTHERS = 'Only the person who added this private plan can change it.';

  it.each(['Move to unscheduled', 'Mark as done', 'Mark as tentative'])('"%s" in the menu', async (what) => {
    refuse(409, CHANGE);
    await render(list(row()));
    await openMenu();
    await fireEvent.press(screen.getByText(what));
    await waitFor(() => expect(told.mock.calls).toEqual([['There was a problem', CHANGE]]));
  });

  it('"Remove" in the menu and in the details', async () => {
    refuse(409, REMOVE);
    const agree = () => act(async () => { told.mock.calls[0][2].find((b: { text: string }) => b.text === 'Remove').onPress(); });
    const view = await render(list(row()));
    await openMenu();
    await fireEvent.press(screen.getByText('Remove from plan'));
    await agree();
    expect(told).toHaveBeenLastCalledWith('There was a problem', REMOVE);
    await view.unmount();
    told.mockClear();
    await render(sheet(row()));
    await fireEvent.press(screen.getByText('Remove'));
    await agree();
    expect(told).toHaveBeenLastCalledWith('There was a problem', REMOVE);
  });

  it('another status, and saving the form, in the details', async () => {
    refuse(409, CHANGE);
    await render(sheet(row()));
    await fireEvent.press(screen.getByText('Mark Done'));
    await waitFor(() => expect(told.mock.calls).toEqual([['Could not mark this as done', CHANGE]]));
    await fireEvent.press(screen.getByText('Edit'));
    await fireEvent.changeText(screen.getByLabelText('Title'), 'Lunch in Soho');
    await fireEvent.press(screen.getByLabelText('Save changes'));
    expect(await screen.findByText(CHANGE)).toBeTruthy();
  });

  it('for a row that somebody else has just closed, whose words name no layover; and the app\'s own words when the server sent none', async () => {
    refuse(403, OTHERS);
    await render(list(row({ title: 'Lunch', category: 'dining', creatorId: 'other', sourceType: 'manual', sourceId: null, locationIsPrivate: false })));
    await openMenu();
    await fireEvent.press(screen.getByText('Mark as done'));
    await waitFor(() => expect(told.mock.calls).toEqual([['There was a problem', OTHERS]]));
    refuse(500);
    await openMenu();
    await fireEvent.press(screen.getByText('Mark as done'));
    await waitFor(() => expect(told).toHaveBeenLastCalledWith('There was a problem', 'Could not update item.'));
  });
});
