/**
 * The edit page of an official post: opening it and saving another change must leave the scheduled time alone.
 * In a zone away from UTC, because in UTC a wrong clock looks right. Also run with TZ=Asia/Tokyo and TZ=Europe/Berlin.
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import PortavaPostEditScreen from '../portava-post-edit.tsx';
import { adminPatch } from '../../../src/services/adminApi.ts';

let mockPost: Record<string, unknown> = {};
// NOTE: insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: the list hands the post over in the address; only that and the way back are controlled.
jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), back: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ postJson: JSON.stringify(mockPost) }),
}));
// NOTE: the server checks the role itself.
jest.mock('../../../src/hooks/useRequireAdmin.ts', () => ({ useRequireAdmin: () => {} }));
// NOTE: what is sent is what is under test.
jest.mock('../../../src/services/adminApi.ts', () => ({ adminPatch: jest.fn() }));

const patch = jest.mocked(adminPatch);
const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
const field = () => screen.getByLabelText('Date and time (your local time zone)');
const save = async () => { await fireEvent.press(screen.getByText('Save changes')); };
const body = () => patch.mock.calls[0]![1] as Record<string, unknown>;
const later = (hours: number) => { const d = new Date(Date.now() + hours * 3600_000); d.setSeconds(41, 0); return d; };
const post = (over: Record<string, unknown>) => ({
  id: 'post-1', content: 'What to pack for rain.', category: 'travel_tip', postStatus: 'pending_delay', scheduledAt: null,
  publishedAt: null, visibility: 'public', mediaUrls: [], locationCity: null, locationCountry: null, status: 'active',
  createdAt: '2026-12-01T00:00:00Z', updatedAt: null, ...over,
});

beforeEach(() => { jest.clearAllMocks(); patch.mockResolvedValue({ ok: true, data: { post: {} } } as never); });

it('runs in a zone away from UTC', () => { expect(new Date(2027, 0, 15).getTimezoneOffset()).not.toBe(0); });

it('shows the local hour, and does not send a time that nobody changed', async () => {
  const stored = new Date(new Date().getFullYear() + 1, 6, 4, 12, 15, 41);
  mockPost = post({ scheduledAt: stored.toISOString() });
  await render(<PortavaPostEditScreen />);
  const shown = field().props.value as string;
  expect(new Date(shown).getTime()).toBe(stored.getTime() - 41_000); // no offset in the text: read as the local hour
  expect(screen.getByText(/^In your local time zone \(.+\)\. Example: /)).toBeTruthy();

  await fireEvent.changeText(screen.getByDisplayValue('What to pack for rain.'), 'What to pack for snow.');
  await save();
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(body()).toEqual({ content: 'What to pack for snow.', category: 'travel_tip' });
});

it('keeps the later of the two hours that autumn has under one name', async () => {
  mockPost = post({ scheduledAt: '2027-11-07T09:30:00+00:00' }); // 01:30 in Los Angeles for the second time
  await render(<PortavaPostEditScreen />);
  await save();
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(body()).not.toHaveProperty('scheduledAt');
});

it('leaves a post alone whose time passed while the page was open', async () => {
  mockPost = post({ scheduledAt: later(-1).toISOString() });
  await render(<PortavaPostEditScreen />);
  await save();
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(body()).not.toHaveProperty('scheduledAt');
});

it('sends a changed time as the local hour that was typed', async () => {
  mockPost = post({ scheduledAt: later(50).toISOString() });
  await render(<PortavaPostEditScreen />);
  const year = new Date().getFullYear() + 1;
  await fireEvent.changeText(field(), `${year}-07-04T09:30`);
  await save();
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(body().scheduledAt).toBe(new Date(year, 6, 4, 9, 30).toISOString());
});

it.each([['a day without an hour', '2030-01-15', 'Invalid date'], ['a time that is over', '2020-01-15T10:00', 'Date in the past'], ['nothing', '', 'Invalid date']])(
  'still refuses %s', async (_what, typed, title) => {
    mockPost = post({ scheduledAt: later(50).toISOString() });
    await render(<PortavaPostEditScreen />);
    await fireEvent.changeText(field(), typed);
    await save();
    expect(alert).toHaveBeenCalledWith(title, expect.any(String));
    expect(patch).not.toHaveBeenCalled();
  });

it('does not take an unreadable stored time for an untouched one', async () => {
  mockPost = post({ scheduledAt: null });
  await render(<PortavaPostEditScreen />);
  await save();
  expect(alert).toHaveBeenCalledWith('Invalid date', expect.any(String));
  expect(patch).not.toHaveBeenCalled();
});

it('publishes at once only when the schedule is switched off, and says so first', async () => {
  mockPost = post({ scheduledAt: later(50).toISOString() });
  await render(<PortavaPostEditScreen />);
  await fireEvent(screen.getByRole('switch', { name: 'Schedule for later' }), 'valueChange', false);
  expect(screen.getByText('Turning off the schedule will publish this post immediately.')).toBeTruthy();
  await save();
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(body().scheduledAt).toBeNull();
});
