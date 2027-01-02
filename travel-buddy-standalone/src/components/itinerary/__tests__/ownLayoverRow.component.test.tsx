/**
 * A layover in a trip's plan leads into the layover, for the person whose it is and for nobody else.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { TimelineView } from '../TimelineView.tsx';
import { PlanItemSheet } from '../PlanItemSheet.tsx';
import * as page from '../../../features/trips/layover/__tests__/pageFocus.ts';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { push: (...a: unknown[]) => mockPush(...a) },
  useFocusEffect: (effect: () => void) => jest.requireActual('../../../features/trips/layover/__tests__/pageFocus.ts').useFocusEffect(effect),
}));
// NOTE: stubs: native date and place pickers belong to the edit form only.
jest.mock('../../DateTimePickerField', () => ({ DatePickerField: () => null }));
// NOTE: stub: see above.
jest.mock('../../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

const DAY = '2097-03-06';
const row = (over: Record<string, unknown> = {}) => ({
  id: 'row', tripId: 'trip', creatorId: 'me', title: 'Layover in London (LHR)', category: 'layover', status: 'confirmed', sourceType: 'layover_session', sourceId: 'sess-1',
  dayDate: DAY, startsAt: null, endsAt: null, locationName: 'Heathrow', notes: null, sortOrder: 0, visibility: 'members', lat: null, lng: null, locationIsPrivate: true,
  warnings: [], createdAt: DAY, updatedAt: DAY, ...over,
}) as any;
const details = jest.fn();
const list = (item: unknown) => (
  <TimelineView buckets={[{ key: DAY, items: [item as any] }]} tripId="trip" currentUserId="me" isOwner canEdit onItemPress={details} onEditPress={jest.fn()} onItemsChanged={jest.fn()} />
);
beforeEach(() => { mockPush.mockClear(); details.mockClear(); });

it('one\'s own layover opens from its row, and its details are still under Options', async () => {
  await render(list(row()));
  expect(screen.getAllByText('Layover')).toHaveLength(1); // what it is, and not where it is from as well
  await fireEvent.press(screen.getByText('Layover in London (LHR)'));
  expect(mockPush.mock.calls).toEqual([['/layover/sess-1']]);
  expect(details).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Options for Layover in London (LHR)' }));
  await fireEvent.press(screen.getByText('View details'));
  expect(details).toHaveBeenCalledTimes(1);
  expect(mockPush).toHaveBeenCalledTimes(1);
});

it('two quick taps on the row open it once, and it opens again after coming back', async () => {
  await render(list(row()));
  const title = screen.getByText('Layover in London (LHR)');
  await act(async () => { fireEvent.press(title); fireEvent.press(title); });
  expect(mockPush.mock.calls).toEqual([['/layover/sess-1']]);
  await act(async () => { page.leave(); });
  await act(async () => { page.comeBack(); });
  await fireEvent.press(screen.getByText('Layover in London (LHR)'));
  expect(mockPush).toHaveBeenCalledTimes(2);
});

it.each([
  ['somebody else\'s, sent without its source', row({ title: 'Private plan', creatorId: 'other', sourceType: 'manual', sourceId: null })],
  ['somebody else\'s, shared with its source', row({ creatorId: 'other' })],
  ['one without its source', row({ sourceId: null })],
  ['another kind of plan', row({ sourceType: 'place', sourceId: 'p-1' })],
])('%s shows its details as before', async (_, item) => {
  await render(list(item));
  await fireEvent.press(screen.getByText(item.title));
  expect(details).toHaveBeenCalledWith(item);
  expect(mockPush).not.toHaveBeenCalled();
});

it('the details of one\'s own layover lead into it once the sheet is gone, and those of somebody else\'s do not', async () => {
  const onClose = jest.fn();
  const sheet = (item: unknown) => <PlanItemSheet item={item as any} tripId="trip" currentUserId="me" isOwner onClose={onClose} onUpdated={jest.fn()} onRemoved={jest.fn()} />;
  const view = await render(sheet(row()));
  expect(screen.getByText('Layover')).toBeTruthy();
  expect(screen.queryByText(/^From /)).toBeNull();
  expect(screen.queryByText(/Source ID/)).toBeNull();
  const button = screen.getByText('Open this layover');
  expect(StyleSheet.flatten(screen.getByRole('button', { name: 'Open this layover' }).props.style).minHeight).toBeGreaterThanOrEqual(44);
  await act(async () => { fireEvent.press(button); fireEvent.press(button); }); // two quick taps are one
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(mockPush).not.toHaveBeenCalled();
  await waitFor(() => expect(mockPush.mock.calls).toEqual([['/layover/sess-1']]));
  await view.rerender(sheet(row({ creatorId: 'other' })));
  expect(screen.queryByText('Open this layover')).toBeNull();
});
