/** Event invitations: the person who invites is "@handle" when they show no name. The bare handle stood there. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import EventInvitesScreen from '../invites.tsx';
import { getMyEventInvites } from '../../../src/services/events';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (cb: () => void | (() => void)) => require('react').useEffect(cb, [cb]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/events', () => ({ ...jest.requireActual('../../../src/services/events'), getMyEventInvites: jest.fn() }));

it.each([
  [{ displayName: null, handle: 'lab_ana' }, '@lab_ana invited you to an event'],
  [{ displayName: 'Ana Reis', handle: 'lab_ana' }, 'Ana Reis invited you to an event'],
  [{ displayName: null, handle: null }, 'Someone invited you to an event'],
])('an invitation from %j reads "%s"', async (who, line) => {
  jest.mocked(getMyEventInvites).mockResolvedValue({ ok: true, data: { invites: [{
    id: 'i1', eventId: 'e1', status: 'pending', createdAt: '2026-12-01T00:00:00Z',
    inviter: { id: 'ana', avatarUrl: null, ...who }, event: null,
  }] } } as unknown as Awaited<ReturnType<typeof getMyEventInvites>>);
  await render(<EventInvitesScreen />);
  expect(await screen.findByText(line)).toBeTruthy();
});
