/** "Make private" on a waiting post. It used to publish the post to everybody, only without its place. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import PendingPosts from '../pending-posts.tsx';
import * as Location from 'expo-location';
import { changeLocationPrivacy, getPendingPosts, updatePost } from '../../src/services/posts.ts';

jest.mock('../../src/services/posts.ts', () => ({
  ...jest.requireActual('../../src/services/posts.ts'),
  getPendingPosts: jest.fn(async () => ({ ok: true, data: [{ id: 'p1', content: 'Coffee', postStatus: 'pending_location_exit', locationName: 'Blue Cup' }] })),
  updatePost: jest.fn(), changeLocationPrivacy: jest.fn(async () => ({ ok: true })),
}));
jest.mock('expo-location', () => ({
  ...jest.requireActual('expo-location'),
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })), hasServicesEnabledAsync: jest.fn(async () => true),
}));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn() } }));
// NOTE: intentionally exhaustive; the tab bar's animated context is not under test.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => undefined, NavBarFiller: () => null }));

const makePrivate = async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<PendingPosts />);
  await fireEvent.press(await screen.findByText('Make private'));
  const confirm = alert.mock.calls[0]![2]!.find((button) => button.text === 'Make private')!;
  await act(async () => { await confirm.onPress!(); });
  return alert;
};
beforeEach(() => { jest.clearAllMocks(); });

it('is private before it leaves the waiting list', async () => {
  jest.mocked(updatePost).mockResolvedValue({ ok: true } as never);
  await makePrivate();
  expect(updatePost).toHaveBeenCalledWith('p1', { visibility: 'private' });
  expect(jest.mocked(updatePost).mock.invocationCallOrder[0]!).toBeLessThan(jest.mocked(changeLocationPrivacy).mock.invocationCallOrder[0]!);
  await waitFor(() => expect(screen.queryByText('Coffee')).toBeNull());
});

it('keeps waiting when it could not be made private', async () => {
  jest.mocked(updatePost).mockResolvedValue({ ok: false, message: 'Try again' } as never);
  const alert = await makePrivate();
  expect(changeLocationPrivacy).not.toHaveBeenCalled();
  expect(alert).toHaveBeenLastCalledWith('Error', 'Try again');
  expect(screen.getByText('Coffee')).toBeTruthy();
});

it('a post whose place cannot be watched says when it goes out, and why', async () => {
  const at = new Date(Date.now() + 23 * 3_600_000);
  const post = { id: 'p1', content: 'Coffee', postStatus: 'pending_delay', publishEligibleAt: at.toISOString(), locationName: 'Blue Cup' };
  jest.mocked(getPendingPosts).mockResolvedValueOnce({ ok: true, data: [
    { ...post, publishAfterExit: false, locationPrivacyMode: 'delayed_until_exit' },
    { ...post, id: 'p2', content: 'Left', publishAfterExit: true, locationPrivacyMode: 'delayed_until_exit' },
    { ...post, id: 'p3', content: 'Chosen', publishAfterExit: false, locationPrivacyMode: 'delayed_until_time' },
  ] } as never);
  await render(<PendingPosts />);
  await screen.findByText('Coffee');
  expect(screen.getAllByText(/waits 24 hours/)).toHaveLength(1);
  expect(screen.queryByText('Waiting to leave')).toBeNull();
  expect(screen.getAllByText(/^Publishing /)).toHaveLength(3);
});

const LINE = "We can't tell when you left this place. Post it now or cancel it.";
const waits = { content: 'Coffee', postStatus: 'pending_location_exit', locationName: 'Blue Cup', locationLat: 38.7, locationLng: -9.1 };

it('a post that nothing will ever publish says so, with the ways to decide; a watched one does not', async () => {
  jest.mocked(getPendingPosts).mockResolvedValueOnce({ ok: true, data: [
    { ...waits, id: 'old', locationLat: null, locationLng: null, decisionNeeded: 'place' }, { ...waits, id: 'watched', decisionNeeded: null },
    { ...waits, id: 'no-time', postStatus: 'pending_delay', decisionNeeded: 'time' },
  ] } as never);
  await render(<PendingPosts />);
  expect(await screen.findAllByText(LINE)).toHaveLength(1);
  expect(screen.getByText('This post has no time to go out. Post it now or cancel it.')).toBeTruthy();
  expect(screen.queryByText(/waits 24 hours/)).toBeNull();
  expect(screen.getAllByText('Waiting to leave')).toHaveLength(1);
  expect([screen.getAllByText('Release now').length, screen.getAllByText('Cancel').length]).toEqual([3, 3]);
});

it.each(['the location is not allowed', 'the location is switched off'])('says it of a watched place too when %s on this phone', async (why) => {
  if (why.endsWith('allowed')) jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValueOnce({ status: 'denied' } as never);
  else jest.mocked(Location.hasServicesEnabledAsync).mockResolvedValueOnce(false);
  jest.mocked(getPendingPosts).mockResolvedValueOnce({ ok: true, data: [
    { ...waits, id: 'watched' }, { ...waits, id: 'timed', postStatus: 'pending_delay', publishEligibleAt: new Date().toISOString() },
  ] } as never);
  await render(<PendingPosts />);
  expect(await screen.findAllByText(LINE)).toHaveLength(1);
});

it('a post under review can only be deleted: its author cannot send it out, nor take it out of the review', async () => {
  jest.mocked(getPendingPosts).mockResolvedValueOnce({ ok: true, data: [{ ...waits, id: 'held', postStatus: 'pending_safety_review' }] } as never);
  await render(<PendingPosts />);
  expect(await screen.findByText('Under review')).toBeTruthy();
  expect(screen.queryByText('Release now')).toBeNull();
  expect(screen.queryByText('Make private')).toBeNull();
  expect(screen.queryByText('Cancel')).toBeNull();
  expect(screen.getByText('Delete')).toBeTruthy();
});
