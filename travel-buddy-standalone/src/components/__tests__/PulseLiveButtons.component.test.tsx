/**
 * Pulse tab buttons outside the Live Pulse card do what their words say
 * (Pulse buttons lab, 2026-12-17): the empty rail's "Choose City", the Circle
 * suggestion button, and People you may know's "See all".
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { LivePulseRail } from '../LivePulseRail.tsx';
import { CircleCompassSuggestions } from '../CircleCompassSuggestions.tsx';
import { PeopleYouMayKnow } from '../PeopleYouMayKnow.tsx';
import { getCompassSuggestions, type CompassCircleCard } from '../../services/circle.ts';
import { getFollowStatus, getSuggestedTravelers } from '../../services/follows.ts';
import type { UseLivePulseResult } from '../../hooks/useLivePulse.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
const mockOpenCityPicker = jest.fn();
jest.mock('../../context/LocationContext.tsx', () => ({
  ...jest.requireActual('../../context/LocationContext.tsx'),
  useLocationContext: () => ({ openCityPicker: mockOpenCityPicker }),
}));
jest.mock('../../context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => ({ userId: 'me', isAuthed: true }),
}));
jest.mock('../../services/circle.ts', () => ({
  ...jest.requireActual('../../services/circle.ts'), getCompassSuggestions: jest.fn(),
}));
jest.mock('../../services/follows.ts', () => ({
  ...jest.requireActual('../../services/follows.ts'), getFollowStatus: jest.fn(), getSuggestedTravelers: jest.fn(),
}));

beforeEach(() => jest.clearAllMocks());

it('Choose City on the empty Live Pulse rail opens the city picker, not traveler search', async () => {
  const pulse = { items: [], loading: false, error: null, sessionId: null, refresh: jest.fn(), dismiss: jest.fn(),
    changeContext: jest.fn() } as unknown as UseLivePulseResult;
  await render(<LivePulseRail pulse={pulse} />);
  await fireEvent.press(screen.getByText('Choose City'));
  expect(mockOpenCityPicker).toHaveBeenCalledTimes(1);
  expect(router.push).not.toHaveBeenCalled();
});

it.each([null, 'offline'])('retains plan shortcuts when there are no cards (error=%s)', async error => {
  const pulse = { items: [], loading: false, error, sessionId: null, refresh: jest.fn(), dismiss: jest.fn(),
    changeContext: jest.fn() } as unknown as UseLivePulseResult;
  await render(<LivePulseRail pulse={pulse} cityPickerInHeader />);
  expect(screen.queryByRole('button', { name: 'Choose City' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Now' })).toBeNull();
  for (const [name, path] of [['Create Event', '/events/create'], ['New Trip', '/trip/new'], ['Find Your Circle', '/circle']]) {
    await fireEvent.press(screen.getByRole('button', { name }));
    expect(router.push).toHaveBeenLastCalledWith(path);
  }
  expect(router.push).toHaveBeenCalledTimes(3);
});

it('exposes the expanded rail, selected filter, reset and retry to screen readers', async () => {
  const pulse = { items: [{ id: 'e', item_id: 'e', item_type: 'event', status_label: 'Upcoming',
    title: 'Market', reason_labels: [], primary_action: { label: 'View', type: 'navigate_event' } }],
    loading: false, error: null, sessionId: null, refresh: jest.fn(), dismiss: jest.fn(),
    changeContext: jest.fn() } as unknown as UseLivePulseResult;
  const view = await render(<LivePulseRail pulse={pulse} />);
  const header = () => screen.getByRole('button', { name: 'Live Pulse' });
  expect(header().props.accessibilityState.expanded).toBe(true);
  await fireEvent.press(header());
  expect(header().props.accessibilityState.expanded).toBe(false);
  await fireEvent.press(header());
  await fireEvent.press(screen.getByRole('button', { name: 'My Trip' }));
  expect(screen.getByRole('button', { name: 'My Trip' }).props.accessibilityState.selected).toBe(true);
  await fireEvent.press(screen.getByRole('button', { name: 'Show all' }));
  expect(screen.getByRole('button', { name: 'All' }).props.accessibilityState.selected).toBe(true);
  await view.rerender(<LivePulseRail pulse={{ ...pulse, error: 'offline' }} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  expect(pulse.refresh).toHaveBeenCalledTimes(1);
});

describe('Circle suggestions name what the Circle screen offers', () => {
  const card = (cardType: CompassCircleCard['cardType'], contextId: string, title: string): CompassCircleCard =>
    ({ cardType, contextType: 'trip', contextId, contextTitle: title, metadata: { activeCount: 2, othersActiveCount: 1 } });

  it.each([
    ['circle_active', "See who's here", {}],
    ['turn_on_circle', 'Open Circle', {}],
    ['set_meeting_point', 'Set meeting point', { isHost: 'true' }],
  ] as const)('%s → "%s"', async (type, label, extra) => {
    jest.mocked(getCompassSuggestions).mockResolvedValue({ ok: true, data: { cards: [card(type, 'trip-1', 'Cebu group')] } } as any);
    await render(<CircleCompassSuggestions />);
    await fireEvent.press(await screen.findByLabelText(`${label}: Cebu group`));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/circle-presence',
      params: { contextType: 'trip', contextId: 'trip-1', contextLabel: 'Cebu group', ...extra } });
    expect(screen.queryByText('Invite')).toBeNull();
  });
});

it('See all on People you may know opens Find Travelers, which lists the same suggestions', async () => {
  jest.mocked(getFollowStatus).mockResolvedValue({ ok: true, data: {
    userId: 'me', isFollowing: false, followsYou: false, followersCount: 0, followingCount: 0,
  } } as any);
  jest.mocked(getSuggestedTravelers).mockResolvedValue({ ok: true, data: [{ id: 'p1', displayName: 'Cebu Traveler',
    username: 'cebu', avatarUrl: null, followerCount: 0, isFollowing: false, isPrivate: false }] } as any);
  await render(<PeopleYouMayKnow />);
  await screen.findByText('Cebu Traveler');
  await fireEvent.press(screen.getByLabelText('See all people you may know'));
  expect(router.push).toHaveBeenCalledWith('/discover');
});
