/**
 * The invite sheets and the host's lists, for somebody who does not show a real
 * name (name null, handle sent) and for somebody the server names in no way
 * (both null): "@lab_ana" exactly once, seen and spoken, and the neutral word.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — one signed-in person, whose screen stays open.
jest.mock('../../hooks/useNotificationScope.ts', () => {
  const R = jest.requireActual('react');
  const scope = { key: 'k', owner: { ownerId: 'me', isCurrent: () => true }, enabled: true, mounted: true, isCurrent: () => true };
  return {
    useNotificationScope: () => scope,
    useNotificationState: (_scope: unknown, initial: unknown) => R.useState(initial),
  };
});
const mockToast = jest.fn();
// NOTE: intentionally exhaustive — what the toast says is all that counts here.
jest.mock('../NotificationToast.tsx', () => ({ showNotificationToast: (n: unknown) => mockToast(n) }));
jest.mock('../../services/friends.ts', () => ({
  ...jest.requireActual('../../services/friends.ts'),
  getTripInvitableUsers: jest.fn(), getTripMembers: jest.fn(), sendTripInvite: jest.fn(), getMyFriends: jest.fn(), getCircleInvitableUsers: jest.fn(),
}));
// NOTE: the real module imports the Supabase client; these three calls are all the sheet makes of it.
jest.mock('../../services/meetups.ts', () => ({ createMeetup: jest.fn(), addTimeOption: jest.fn(), getFrequentInvitees: jest.fn() }));
// NOTE: exhaustive; the picker opens its own native sheet and is not part of inviting.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));
jest.mock('../../services/events.ts', () => ({
  ...jest.requireActual('../../services/events.ts'), getEventAttendees: jest.fn(), getJoinRequests: jest.fn(async () => ({ ok: true, data: { requests: [] } })),
}));
jest.mock('../../services/follows.ts', () => ({ ...jest.requireActual('../../services/follows.ts'), searchUsers: jest.fn() }));
// NOTE: exhaustive for the attendance list; the real module imports the Supabase client.
jest.mock('../../services/geofence.ts', () => ({ getAttendance: jest.fn(), overrideAttendance: jest.fn(async () => {}) }));
jest.mock('../../services/trips.ts', () => ({ ...jest.requireActual('../../services/trips.ts'), getInviteLinks: jest.fn() }));
jest.mock('../../context/BlockedIdsContext.tsx', () => ({
  ...jest.requireActual('../../context/BlockedIdsContext.tsx'), useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), isLoading: false }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import { getCircleInvitableUsers, getMyFriends, getTripInvitableUsers, getTripMembers, sendTripInvite } from '../../services/friends.ts';
import { getFrequentInvitees } from '../../services/meetups.ts';
import { getEventAttendees } from '../../services/events.ts';
import { searchUsers } from '../../services/follows.ts';
import { getAttendance } from '../../services/geofence.ts';
import { getInviteLinks } from '../../services/trips.ts';
import { TripInviteSheet } from '../TripInviteSheet.tsx';
import { MeetupCreationSheet } from '../MeetupCreationSheet.tsx';
import { HostDashboardPanel } from '../HostDashboardPanel.tsx';
import { TripInviteLinksSheet } from '../TripInviteLinksSheet.tsx';
import { EventAttendancePanel } from '../events/EventAttendancePanel.tsx';
import { HostAttendanceDashboard } from '../itinerary/HostAttendanceDashboard.tsx';

type Person = { id: string; name: string | null; handle: string | null; avatarUrl: null };
const ana = (id = 'ana', over: Partial<Person> = {}): Person => ({ id, name: null, handle: 'lab_ana', avatarUrl: null, ...over });
const nobody = (id = 'gone'): Person => ({ id, name: null, handle: null, avatarUrl: null });
const settle = () => act(async () => { await new Promise((r) => setImmediate(r)); });
/** A bare handle, as a text or as (a part of) what a screen reader says. */
const neverBare = () => {
  const said = screen.root ? JSON.stringify(screen.toJSON()) : '';
  expect(said.match(/(?<![@\w/])lab_ana/g)).toBeNull();
  expect(said).not.toMatch(/"@"|\bnull\b '|undefined/);
};
beforeEach(() => jest.clearAllMocks());
afterEach(async () => { await cleanup(); });

describe('inviting to a trip', () => {
  const open = async (available: Person[], onTrip: Person[] = [], invited: Person[] = []) => {
    const member = (p: Person) => ({ ...p, status: 'accepted' });
    jest.mocked(getTripInvitableUsers).mockResolvedValue({ ok: true, data: { groupMembers: onTrip, otherFollowers: [...invited, ...available] } } as never);
    jest.mocked(getTripMembers).mockResolvedValue({ ok: true, data: { members: onTrip.map(member), invited, viewerRole: 'owner' } } as never);
    await render(<TripInviteSheet visible tripId="t1" onDismiss={() => {}} />);
    await settle();
  };
  it('each list names them once as "@handle", and the button says the same', async () => {
    await open([ana('a1')], [ana('a2')], [ana('a3')]);
    expect(screen.getAllByText('@lab_ana')).toHaveLength(3);
    expect(screen.getByLabelText('Invite @lab_ana')).toBeTruthy();
    neverBare();
  });
  it('the note after sending says "@handle"', async () => {
    jest.mocked(sendTripInvite).mockResolvedValue({ ok: true, data: { tripId: 't1', userId: 'a1', status: 'invited' } } as never);
    await open([ana('a1')]);
    await act(async () => { fireEvent.press(screen.getByLabelText('Invite @lab_ana')); });
    await settle();
    const bodies = mockToast.mock.calls.map(([n]) => n.body);
    expect(bodies).toEqual(['@lab_ana has been invited to your trip']);
  });
  it('a shown name stands over the handle; nobody at all is a Traveler', async () => {
    await open([ana('a1', { name: 'Ana Real' }), nobody()]);
    for (const text of ['Ana Real', '@lab_ana', 'Traveler']) expect(screen.getAllByText(text)).toHaveLength(1);
    expect(screen.getByLabelText('Invite Ana Real')).toBeTruthy();
    expect(screen.getByLabelText('Invite Traveler')).toBeTruthy();
    neverBare();
  });
});

describe('inviting to a meetup', () => {
  const open = async (usual: Person[], friends: Person[], scope = {}) => {
    jest.mocked(getFrequentInvitees).mockResolvedValue({ ok: true, data: { invitees: usual.map((p) => ({ ...p, count: 2 })) } } as never);
    jest.mocked(getMyFriends).mockResolvedValue({ ok: true, data: { friends } } as never);
    for (const read of [getTripInvitableUsers, getCircleInvitableUsers]) jest.mocked(read).mockResolvedValue({ ok: true, data: { groupMembers: friends, otherFollowers: [] } } as never);
    await render(<MeetupCreationSheet {...scope} initialTitle="Dinner" onDismiss={() => {}} />);
    await settle();
    await act(async () => { fireEvent.press(screen.getByText('tripId' in scope ? 'Invite Trip members' : 'Invite Friends')); });
  };
  it('the chip, its button and the rows of friends say "@handle" once each', async () => {
    await open([ana()], [ana()]);
    expect(screen.getAllByText('@lab_ana').length).toBeGreaterThanOrEqual(2); // the chip and a row, never two lines in one
    expect(screen.getByLabelText('Remove @lab_ana from invitees')).toBeTruthy();
    neverBare();
  });
  it('the rows of a trip too, and nobody at all is a Traveler', async () => {
    await open([], [ana(), nobody()], { tripId: 't1' });
    expect(screen.getAllByText('@lab_ana').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Traveler').length).toBeGreaterThanOrEqual(1);
    neverBare();
  });
});

describe('the lists of a host', () => {
  const event = (people: Person[]) => ({ id: 'e1', state: 'open', rsvpClosed: false, coverUrl: null, isHost: true, myRole: 'host', hostId: 'me',
    goingAttendees: people.map((p) => ({ id: p.id, displayName: p.name, handle: p.handle, avatarUrl: null, role: null })) }) as never;

  it('who is going, and every button about them, say "@handle"; nobody at all keeps a number', async () => {
    await render(<HostDashboardPanel event={event([ana(), nobody()])} onDismiss={() => {}} onRefresh={() => {}} />);
    await settle();
    await act(async () => { fireEvent.press(screen.getByText(/^Attendees/)); });
    expect(screen.getAllByText('@lab_ana')).toHaveLength(1);
    expect(screen.getByLabelText('Ban @lab_ana from this event')).toBeTruthy();
    expect(screen.getByText('Traveler 2')).toBeTruthy();
    neverBare();
  });
  it('the search for somebody to invite names them once', async () => {
    jest.mocked(searchUsers).mockResolvedValue({ ok: true, data: [{ id: 'ana', displayName: null, username: 'lab_ana', avatarUrl: null }] } as never);
    await render(<HostDashboardPanel event={event([])} onDismiss={() => {}} onRefresh={() => {}} />);
    await act(async () => { fireEvent.press(screen.getByText('Invite')); });
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Search by name or @handle'), 'lab'); });
    await settle();
    expect(screen.getAllByText('@lab_ana')).toHaveLength(1);
    neverBare();
  });
  it('the attendance of an event: the buttons say what the row shows', async () => {
    const row = (p: Person) => ({ userId: p.id, handle: p.handle, displayName: p.name, avatarUrl: null, rsvpStatus: 'going', checkedInAt: null, confirmedAt: null, noShowAt: null, identityBadge: null });
    jest.mocked(getEventAttendees).mockResolvedValue({ ok: true, data: { attendees: [row(ana()), row(ana('real', { name: 'Ana Real', handle: 'real_h' })), row(nobody())] } } as never);
    await render(<EventAttendancePanel event={{ id: 'e1', state: 'started' } as never} />);
    await settle();
    for (const who of ['@lab_ana', 'Ana Real', 'Traveler']) {
      expect(screen.getAllByText(who)).toHaveLength(1);
      expect(screen.getByLabelText(`Confirm ${who} attended`)).toBeTruthy();
      expect(screen.getByLabelText(`Mark ${who} as a no-show`)).toBeTruthy();
    }
    neverBare();
  });
  it('the attendance of a trip: the options button says "@handle"', async () => {
    const row = (p: Person) => ({ userId: p.id, handle: p.handle, name: p.name, avatarUrl: null, status: 'not_checked_in', statusLabel: 'Not checked in', checkedInAt: null });
    jest.mocked(getAttendance).mockResolvedValue({ totals: { accepted: 2, checkedIn: 0, noShow: 0, onTheWay: 0, nearby: 0, notCheckedIn: 2 }, attendees: [row(ana()), row(nobody())] } as never);
    await render(<HostAttendanceDashboard tripId="t1" visible onClose={() => {}} />);
    await settle();
    expect(screen.getByLabelText('Attendance options for @lab_ana')).toBeTruthy();
    expect(screen.getByLabelText('Attendance options for traveler')).toBeTruthy();
    neverBare();
  });
  it('who joined by a link: the picture is called what the line says', async () => {
    jest.mocked(getInviteLinks).mockResolvedValue([{
      id: 'link', token: 'example', useCount: 2, maxUses: null, expiresAt: null, createdAt: '2026-01-01T00:00:00Z', revokedAt: null,
      isActive: true, isRevoked: false, isExpired: false, isExhausted: false, joiners: [ana(), nobody()],
    }] as never);
    await render(<TripInviteLinksSheet visible tripId="t1" onDismiss={() => {}} />);
    await settle();
    expect(screen.getByLabelText('@lab_ana, person', { includeHiddenElements: true })).toBeTruthy();
    neverBare();
  });
});
