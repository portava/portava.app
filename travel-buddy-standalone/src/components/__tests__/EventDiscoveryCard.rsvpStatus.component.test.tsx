/**
 * EventDiscoveryCard — saved RSVP status labels.
 *
 * The list card must display the status returned by the API instead of
 * collapsing every non-going RSVP into "Maybe".
 */

import React from 'react';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { EventDiscoveryCard } from '../EventDiscoveryCard.tsx';
import type { EventListItem, EventRsvpStatus } from '../../services/events.ts';

jest.mock('expo-image', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    Image: ({ testID, ...rest }: { testID?: string; [k: string]: unknown }) =>
      React.createElement(View, { testID: testID ?? 'expo-image', ...rest }),
  };
});

jest.mock('expo-linear-gradient', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    LinearGradient: ({ children, ...rest }: { children?: React.ReactNode; [k: string]: unknown }) =>
      React.createElement(View, rest, children),
  };
});

function makeEvent(myRsvp: EventRsvpStatus | null): EventListItem {
  return {
    id: 'evt-rsvp',
    hostId: 'host-1',
    hostName: 'Jane Host',
    hostHandle: null,
    hostAvatarUrl: null,
    title: 'Coastal cliff hike',
    description: null,
    locationName: 'Coastal cliffs',
    locationLat: null,
    locationLng: null,
    startsAt: '2099-08-01T18:00:00Z',
    endsAt: null,
    coverUrl: null,
    coverMediaType: null,
    coverImageSourceType: null,
    coverDisclaimerRequired: null,
    coverDisclaimerText: null,
    maxAttendees: null,
    ageMin: null,
    ageMax: null,
    trustScoreMin: null,
    verifiedOnly: false,
    visibility: 'public',
    state: 'open',
    chatEnabled: false,
    chatThreadId: null,
    waitlistEnabled: false,
    priceType: 'free',
    priceUrl: null,
    rsvpOptions: ['going', 'maybe', 'interested', 'cant_go'],
    goingCount: 4,
    waitlistCount: 0,
    category: 'Hiking',
    city: 'Portava',
    country: 'PT',
    rsvpClosed: false,
    showExactLocation: true,
    isHost: false,
    createdAt: '2099-07-01T00:00:00Z',
    updatedAt: '2099-07-01T00:00:00Z',
    myRsvp,
  };
}

describe('EventDiscoveryCard — RSVP status label', () => {
  it.each([
    ['going', 'Going ✅'],
    ['maybe', 'Maybe 🤔'],
    ['interested', 'Interested 👀'],
    ['cant_go', "Can't go ❌"],
  ] as const)('shows %s as %s', async (status, label) => {
    await render(<EventDiscoveryCard event={makeEvent(status)} onPress={jest.fn()} />);

    expect(screen.getByText(label)).toBeTruthy();
  });
});
it.each([null, 'going'] as const)('the host is told so and is not asked to answer their own event (%p)', async (status) => {
  await render(<EventDiscoveryCard event={{ ...makeEvent(status), isHost: true }} onPress={jest.fn()} onRsvp={jest.fn()} />);
  expect(screen.getByText('You host this')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'RSVP to event' })).toBeNull();
  expect(screen.queryByText('Going ✅')).toBeNull();
});
it('leaves room for the words of another time zone', async () => {
  await render(<EventDiscoveryCard event={{ ...makeEvent(null), timezone: 'Asia/Tokyo' }} onPress={jest.fn()} />);
  expect(screen.getByText(/\(Tokyo time\)$/).props.numberOfLines).toBe(2);
});
it('keeps opening the event, RSVP, save and the host as separate actions', async () => {
  const open = jest.fn(), save = jest.fn(), host = jest.fn(), reply = jest.fn();
  await render(<EventDiscoveryCard event={makeEvent(null)} onPress={open} onToggleSave={save} onHostPress={host} onRsvp={reply} />);
  const button = (name: string) => screen.getByRole('button', { name });
  for (const name of ['RSVP to event', 'Save event', "View Jane Host's profile", 'Coastal cliff hike']) {
    expectSeparateAction(button(name));
  }
  await fireEvent.press(button('RSVP to event'), { stopPropagation: jest.fn() });
  expect(reply).toHaveBeenCalledWith('going');
  await fireEvent.press(button('Save event'), { stopPropagation: jest.fn() });
  expect(save).toHaveBeenCalledTimes(1);
  await fireEvent.press(button("View Jane Host's profile"), { stopPropagation: jest.fn() });
  expect(host).toHaveBeenCalledWith('host-1');
  expect(open).not.toHaveBeenCalled();
  await fireEvent.press(button('Coastal cliff hike'));
  expect(open).toHaveBeenCalledTimes(1);
});
