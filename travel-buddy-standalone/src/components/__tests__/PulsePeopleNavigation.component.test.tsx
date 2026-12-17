import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { CircleCompassSuggestions } from '../CircleCompassSuggestions.tsx';
import { PeopleYouMayKnow } from '../PeopleYouMayKnow.tsx';
import { getCompassSuggestions } from '../../services/circle.ts';
import { getFollowStatus, getSuggestedTravelers } from '../../services/follows.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
jest.mock('../../context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => ({ userId: 'me', isAuthed: true }),
}));
jest.mock('../../services/circle.ts', () => ({
  ...jest.requireActual('../../services/circle.ts'), getCompassSuggestions: jest.fn(),
}));
jest.mock('../../services/follows.ts', () => ({
  ...jest.requireActual('../../services/follows.ts'), getFollowStatus: jest.fn(), getSuggestedTravelers: jest.fn(),
}));

it('opens the Circle context and removes it when a later read withdraws the invitation', async () => {
  const card = { cardType: 'turn_on_circle' as const, contextType: 'trip', contextId: 'trip-1', contextTitle: 'Cebu group', metadata: {} };
  const service = jest.mocked(getCompassSuggestions);
  const allowed = { ok: true as const, data: { cards: [card] } };
  let obsolete!: (value: typeof allowed) => void;
  service.mockResolvedValueOnce(allowed).mockImplementationOnce(() => new Promise(resolve => { obsolete = resolve; }))
    .mockResolvedValueOnce({ ok: true, data: { cards: [] } });
  const view = await render(<CircleCompassSuggestions />);
  await fireEvent.press(await screen.findByText('Open Circle'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/circle-presence',
    params: { contextType: 'trip', contextId: 'trip-1', contextLabel: 'Cebu group' } });
  await fireEvent.press(screen.getByText('Manage →'));
  expect(router.push).toHaveBeenCalledWith('/circle');
  await view.rerender(<CircleCompassSuggestions refreshKey={1} />);
  await view.rerender(<CircleCompassSuggestions refreshKey={2} />);
  await act(async () => { obsolete(allowed); });
  expect(screen.queryByText('Cebu group')).toBeNull();
});

it('opens the suggested profile and clears it on a failed refresh until an explicit retry succeeds', async () => {
  const traveler = { id: 'person', displayName: 'Cebu Traveler', username: 'cebu', avatarUrl: null,
    followerCount: 0, isFollowing: false, isPrivate: false };
  jest.mocked(getFollowStatus).mockResolvedValue({ ok: true, data: {
    userId: 'me', isFollowing: false, followsYou: false, followersCount: 0, followingCount: 0,
  } });
  const people = jest.mocked(getSuggestedTravelers);
  people.mockResolvedValueOnce({ ok: true, data: [traveler] }).mockResolvedValueOnce({ ok: false, data: null })
    .mockResolvedValueOnce({ ok: true, data: [traveler] });
  const view = await render(<PeopleYouMayKnow />);
  await fireEvent.press(await screen.findByText('Cebu Traveler'));
  expect(router.push).toHaveBeenCalledWith('/u/cebu');
  await view.rerender(<PeopleYouMayKnow refreshKey={1} />);
  const retry = await screen.findByText('People suggestions unavailable · Retry');
  expect(screen.queryByText('Cebu Traveler')).toBeNull();
  await fireEvent.press(retry);
  await screen.findByText('Cebu Traveler');
});
