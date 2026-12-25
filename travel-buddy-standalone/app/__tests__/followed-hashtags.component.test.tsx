/** The hashtags one follows: opened, unfollowed, and a list that could not be read is no empty one. */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (effect: () => void) => { const R = require('react'); R.useEffect(effect, [effect]); },
}));
// NOTE: intentional exhaustive stub — insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional exhaustive stub — one viewer throughout.
jest.mock('../../src/hooks/usePrivateSurfaceKey', () => ({ usePrivateSurfaceKey: () => 'me' }));
jest.mock('../../src/services/hashtag', () => ({ ...jest.requireActual('../../src/services/hashtag'), getFollowedHashtags: jest.fn(), unfollowHashtag: jest.fn() }));

import { getFollowedHashtags, unfollowHashtag } from '../../src/services/hashtag';
import FollowedHashtagsScreen from '../followed-hashtags';

const TAGS = [{ id: '1', slug: 'nightmarket', name: 'nightmarket', usageCount: 1 }, { id: '2', slug: 'surf', name: 'surf', usageCount: 12 }];
let alert: jest.SpyInstance;
beforeEach(() => { jest.clearAllMocks(); alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => alert.mockRestore());

it('lists them and opens one', async () => {
  jest.mocked(getFollowedHashtags).mockResolvedValue({ ok: true, data: TAGS });
  await render(<FollowedHashtagsScreen />);
  await fireEvent.press(await screen.findByLabelText('Open #surf'));
  expect(router.push).toHaveBeenCalledWith('/hashtag/surf');
  expect(screen.getByText('Used once')).toBeTruthy();
  expect(screen.getByText('Used 12 times')).toBeTruthy();
});

it('takes one off only once that is confirmed', async () => {
  jest.mocked(getFollowedHashtags).mockResolvedValue({ ok: true, data: TAGS });
  jest.mocked(unfollowHashtag).mockResolvedValueOnce({ ok: false, error: 'no' }).mockResolvedValueOnce({ ok: true, data: { ok: true, following: false } });
  await render(<FollowedHashtagsScreen />);
  await fireEvent.press(await screen.findByLabelText('Unfollow #surf'));
  await waitFor(() => expect(alert.mock.calls.map((call) => call[0])).toEqual(['Could not unfollow #surf']));
  await fireEvent.press(screen.getByLabelText('Unfollow #surf'));
  await waitFor(() => expect(screen.queryByText('#surf')).toBeNull());
  expect(screen.getByText('#nightmarket')).toBeTruthy();
});

it('says when it could not be read and reads again', async () => {
  jest.mocked(getFollowedHashtags).mockResolvedValueOnce({ ok: false, error: 'no' }).mockResolvedValueOnce({ ok: true, data: [] });
  await render(<FollowedHashtagsScreen />);
  expect(await screen.findByText("We couldn't load the hashtags you follow.")).toBeTruthy();
  expect(screen.queryByText('No hashtags yet')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /again|retry/i }));
  expect(await screen.findByText('No hashtags yet')).toBeTruthy();
});
