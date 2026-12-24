/** "Make private" on a waiting post. It used to publish the post to everybody, only without its place. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import PendingPosts from '../pending-posts.tsx';
import { changeLocationPrivacy, updatePost } from '../../src/services/posts.ts';

jest.mock('../../src/services/posts.ts', () => ({
  ...jest.requireActual('../../src/services/posts.ts'),
  getPendingPosts: jest.fn(async () => ({ ok: true, data: [{ id: 'p1', content: 'Coffee', postStatus: 'pending_location_exit', locationName: 'Blue Cup' }] })),
  updatePost: jest.fn(), changeLocationPrivacy: jest.fn(async () => ({ ok: true })),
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
