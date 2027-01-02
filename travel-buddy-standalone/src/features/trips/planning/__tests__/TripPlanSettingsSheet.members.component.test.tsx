/**
 * TripPlanSettingsSheet: a member list that could not be read is not an empty trip,
 * and a member without a name (across a block, or blocks not readable) can be taken off the editors but not newly chosen.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: exhaustive for this sheet; the real modules import the Supabase client.
jest.mock('../tripPlan.ts', () => ({ fetchTripPlanPermission: jest.fn(async () => ({ planEditPermission: 'specific_members', planEditors: [] })), updateTripPlanPermission: jest.fn(async () => {}) }));
// NOTE: exhaustive for this sheet, for the same reason.
jest.mock('../../../../services/friends.ts', () => ({ getTripMembers: jest.fn() }));

import { TripPlanSettingsSheet } from '../TripPlanSettingsSheet.tsx';
import { fetchTripPlanPermission, updateTripPlanPermission } from '../tripPlan.ts';
import { getTripMembers } from '../../../../services/friends.ts';

const EMPTY = 'No other members in this trip yet.';
const FAILED = 'The trip members could not be loaded. Tap to try again.';
const BEN = { id: 'ben', handle: 'ben_r', name: 'Ben', avatarUrl: null };
const answer = (members: unknown) => ({ ok: true, data: { members } }) as never;
const settle = () => act(async () => { await new Promise((r) => setImmediate(r)); });
const open = async () => { await render(<TripPlanSettingsSheet visible tripId="t1" onClose={() => {}} />); await settle(); };
beforeEach(() => { jest.mocked(getTripMembers).mockReset(); jest.mocked(updateTripPlanPermission).mockClear(); });
afterEach(async () => { await cleanup(); });

it.each([
  ['a refusal', async () => ({ ok: false, data: null, errorKind: 'server_error' })],
  ['a thrown read', async () => { throw new Error('offline'); }],
  ['an answer without a list', async () => ({ ok: true, data: {} })],
])('%s says that the members could not be loaded, and trying again loads them', async (_what, read) => {
  jest.mocked(getTripMembers).mockImplementationOnce(read as never).mockResolvedValueOnce(answer([BEN]));
  await open();
  expect(screen.getByText(FAILED)).toBeTruthy();
  expect(screen.queryByText(EMPTY)).toBeNull();
  await act(async () => { fireEvent.press(screen.getByTestId('plan-editors-unread')); });
  await settle();
  expect(screen.getByText('Ben')).toBeTruthy();
  expect(screen.queryByText(FAILED)).toBeNull();
});

it('CONTROL: a list that was read and is empty says so', async () => {
  jest.mocked(getTripMembers).mockResolvedValue(answer([]));
  await open();
  expect(screen.getByText(EMPTY)).toBeTruthy();
  expect(screen.queryByText(FAILED)).toBeNull();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
});

const GONE = { id: 'gone', handle: '', name: '', avatarUrl: null };
const NONE_NAMED = "The names could not be loaded, so you can't choose anyone new right now. You can still take someone off.";
const ONE_UNNAMED = "Someone here is shown without a name. You can't choose them, but you can take them off.";
const press = (what: () => ReturnType<typeof screen.getByText>) => act(async () => { fireEvent.press(what()); });
const saved = async () => { await press(() => screen.getByLabelText('Save')); return jest.mocked(updateTripPlanPermission).mock.calls; };

it('a member without a name cannot be chosen as editor, and the sheet says so; the others can', async () => {
  jest.mocked(getTripMembers).mockResolvedValue(answer([GONE, BEN]));
  await open();
  expect(screen.queryByText('@')).toBeNull();
  expect(screen.getByText(ONE_UNNAMED)).toBeTruthy();
  await press(() => screen.getByText('Traveler'));
  await press(() => screen.getByText('Ben'));
  expect(await saved()).toEqual([['t1', 'specific_members', ['ben']]]);
});

it('an editor without a name can still be taken off, by the id', async () => {
  jest.mocked(fetchTripPlanPermission).mockResolvedValueOnce({ planEditPermission: 'specific_members', planEditors: ['gone', 'ben'] } as never);
  jest.mocked(getTripMembers).mockResolvedValue(answer([GONE, BEN]));
  await open();
  await press(() => screen.getByText('Traveler'));
  expect(await saved()).toEqual([['t1', 'specific_members', ['ben']]]);
});

it('with no name at all, the sheet says that the names could not be loaded, and nobody new can be chosen', async () => {
  jest.mocked(fetchTripPlanPermission).mockResolvedValueOnce({ planEditPermission: 'specific_members', planEditors: ['gone'] } as never);
  jest.mocked(getTripMembers).mockResolvedValue(answer([GONE, { ...GONE, id: 'gone2' }]));
  await open();
  expect(screen.getByText(NONE_NAMED)).toBeTruthy();
  expect(screen.queryByText(EMPTY)).toBeNull();
  await press(() => screen.getAllByText('Traveler')[1]!);
  await press(() => screen.getAllByText('Traveler')[0]!);
  expect(await saved()).toEqual([['t1', 'specific_members', []]]);
});

it('opened again, the sheet reads a list without any name once more', async () => {
  jest.mocked(getTripMembers).mockResolvedValueOnce(answer([GONE])).mockResolvedValue(answer([BEN]));
  const sheet = (visible: boolean) => <TripPlanSettingsSheet visible={visible} tripId="t1" onClose={() => {}} />;
  await open();
  expect(screen.getByText(NONE_NAMED)).toBeTruthy();
  expect(getTripMembers).toHaveBeenCalledTimes(1);
  await screen.rerender(sheet(false)); await settle();
  await screen.rerender(sheet(true)); await settle();
  expect(screen.getByText('Ben')).toBeTruthy();
  expect(screen.queryByText(NONE_NAMED)).toBeNull();
});

it('CONTROL: when everybody has a name, nothing is said about names', async () => {
  jest.mocked(getTripMembers).mockResolvedValue(answer([BEN]));
  await open();
  expect(screen.queryByTestId('plan-editors-nameless')).toBeNull();
});
