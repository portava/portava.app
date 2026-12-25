import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { CircleCompassSuggestions } from '../CircleCompassSuggestions.tsx';
import { PeopleYouMayKnow } from '../PeopleYouMayKnow.tsx';
import { getCompassSuggestions } from '../../services/circle.ts';
import { space } from '../../theme/tokens.ts';
import { followUser, getFollowStatus, getSuggestedTravelers } from '../../services/follows.ts';

let mockViewer = 'me';
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
jest.mock('../../context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => ({ userId: mockViewer, isAuthed: true }),
}));
jest.mock('../../services/circle.ts', () => ({
  ...jest.requireActual('../../services/circle.ts'), getCompassSuggestions: jest.fn(),
}));
jest.mock('../../services/follows.ts', () => ({
  ...jest.requireActual('../../services/follows.ts'), followUser: jest.fn(), getFollowStatus: jest.fn(), getSuggestedTravelers: jest.fn(),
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
  expect(StyleSheet.flatten(retry.props.style)).toMatchObject({ marginHorizontal: space.lg }); // the page's margin, as the title has
  await fireEvent.press(retry);
  await screen.findByText('Cebu Traveler');
});

describe('Pulse suggestions use the relationship returned for this person', () => {
  const user = { id: 'person', username: 'cebu', displayName: null, isPrivate: true, isFollowing: false,
    followerCount: 0, avatarUrl: null };
  beforeEach(() => {
    jest.clearAllMocks();
    mockViewer = 'me';
    jest.mocked(getFollowStatus).mockResolvedValue({ ok: true, data: {
      userId: 'me', isFollowing: false, followsYou: false, followersCount: 0, followingCount: 9,
    } });
    jest.mocked(getSuggestedTravelers).mockResolvedValue({ ok: true, data: [user] });
  });
  afterEach(() => { mockViewer = 'me'; jest.useRealTimers(); });

  it.each([['outgoing_pending','Pending'],['friends','Friends']] as const)('keeps %s distinct from a follow', async (status, label) => {
    jest.mocked(followUser).mockResolvedValue({ ok: true, data: { userId: 'person', following: false, friendRequest: true, status } });
    await render(<PeopleYouMayKnow />);
    await fireEvent.press(await screen.findByText('Request'));
    expect(screen.getByRole('button', { name: label + ' @cebu' }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByText(label));
    expect(followUser).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Following')).toBeNull();
    expect(screen.getByText('People you may know')).toBeTruthy();
  });

  it('names the individual controls and never sends another pending request', async () => {
    jest.mocked(getSuggestedTravelers).mockResolvedValue({ ok: true, data: [{ ...user, friendRequestPending: true }] });
    await render(<PeopleYouMayKnow />);
    await screen.findByText('@cebu');
    await fireEvent.press(screen.getByText('Pending'));
    expect(followUser).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Dismiss @cebu' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Refresh people suggestions' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'View profile @cebu' }));
    expect(router.push).toHaveBeenCalledWith('/u/cebu');
  });

  it('does not count a different recipient, allows retry and debounces a real follow', async () => {
    jest.mocked(getSuggestedTravelers).mockResolvedValue({ ok: true, data: [{ ...user, isPrivate: false }] });
    let finish!: () => void;
    jest.mocked(followUser).mockResolvedValueOnce({ ok: true, data: { userId: 'other', following: true } })
      .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true, data: { userId: user.id, following: true } }); }));
    await render(<PeopleYouMayKnow />);
    await screen.findByText('Follow');
    jest.useFakeTimers();
    await fireEvent.press(screen.getByText('Follow'));
    expect(screen.getByText('Could not confirm. Try again.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Follow'));
    const busy = screen.getByRole('button', { name: 'Follow @cebu' });
    expect(busy.props.accessibilityState.busy).toBe(true);
    await fireEvent.press(busy);
    expect(followUser).toHaveBeenCalledTimes(2);
    await act(async () => { finish(); });
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(screen.queryByText('People you may know')).toBeNull();
  });

  it('retires Undo on account switch without reinserting a previous suggestion', async () => {
    const view = await render(<PeopleYouMayKnow />);
    await screen.findByText('@cebu');
    jest.useFakeTimers();
    await fireEvent.press(screen.getByLabelText('Dismiss @cebu'));
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(screen.getByRole('button', { name: 'Undo dismissal' })).toBeTruthy();
    mockViewer = 'next-viewer';
    jest.mocked(getSuggestedTravelers).mockResolvedValue({ ok: true, data: [{ ...user, id: 'new', username: 'next' }] });
    await view.rerender(<PeopleYouMayKnow />);
    expect(screen.getByText('@next')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo dismissal' })).toBeNull();
    expect(screen.queryByText('@cebu')).toBeNull();
  });
});
