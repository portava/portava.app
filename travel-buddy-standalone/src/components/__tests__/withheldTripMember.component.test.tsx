/**
 * A trip member across a block comes with an id and without handle, name and photo.
 * The places that list the members call this person "Traveler", draw no lone "@", and still act on the id.
 * TripPlanSettingsSheet does the same; see TripPlanSettingsSheet.members.component.test.tsx.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: exhaustive for the attendance list; the real module imports the Supabase client.
jest.mock('../../services/geofence.ts', () => ({ getAttendance: jest.fn(), overrideAttendance: jest.fn(async () => {}) }));

import { PrivatePlacesCard } from '../../features/trips/anchors/PrivatePlacesCard.tsx';
import { HostAttendanceDashboard } from '../itinerary/HostAttendanceDashboard.tsx';
import { getAttendance } from '../../services/geofence.ts';

const WITHHELD = { id: 'gone', handle: '', name: '', avatarUrl: null };
const BEN = { id: 'ben', handle: 'ben_r', name: 'Ben', avatarUrl: null };
const people = { ok: true as const, data: { members: [WITHHELD, BEN] } };
const nobodyIsHalfNamed = () => { expect(screen.queryByText('@')).toBeNull(); expect(screen.queryByText('')).toBeNull(); };
const settle = () => act(async () => { await new Promise((r) => setImmediate(r)); });
afterEach(async () => { await cleanup(); jest.restoreAllMocks(); });

it('a private place shared with the person earlier can be taken back', async () => {
  const revoke = jest.fn(async () => ({ state: 'done' as const, status: 200, data: { ok: true, sharingEnabled: true, memberIds: [] } }));
  const load = jest.fn(async () => ({ state: 'ok' as const, projection: { privateAnchors: { status: 'ok', items: [{ id: 'h1', kind: 'private_anchor', lat: 1, lng: 1, label: 'Hotel', privateAnchor: true, meta: { relation: 'own' } }] } } }));
  await render(<PrivatePlacesCard tripId="t1" currentUserId="me" load={load as never} loadMembers={async () => people as never} loadShares={async () => ({ state: 'ok', data: { sharingEnabled: true, memberIds: ['gone'] } }) as never} revoke={revoke as never} />);
  await settle();
  await act(async () => { fireEvent.press(screen.getByTestId('private-place-h1')); });
  await settle();
  expect(screen.getByText('Traveler')).toBeTruthy();
  nobodyIsHalfNamed();
  expect(screen.getByLabelText('Stop showing this place to Traveler')).toBeTruthy();
  await act(async () => { fireEvent(screen.getByTestId('anchor-share-toggle-gone'), 'valueChange', false); });
  expect(revoke).toHaveBeenCalledWith('t1', 'h1', 'gone');
});

/** The picker of one own place, opened, with these members and grants. */
async function openPicker(members: unknown[], memberIds: string[], grant = jest.fn()) {
  const load = jest.fn(async () => ({ state: 'ok' as const, projection: { privateAnchors: { status: 'ok', items: [{ id: 'h1', kind: 'private_anchor', lat: 1, lng: 1, label: 'Hotel', privateAnchor: true, meta: { relation: 'own' } }] } } }));
  await render(<PrivatePlacesCard tripId="t1" currentUserId="me" load={load as never} loadMembers={async () => ({ ok: true, data: { members } }) as never} loadShares={async () => ({ state: 'ok', data: { sharingEnabled: true, memberIds } }) as never} grant={grant as never} />);
  await settle();
  await act(async () => { fireEvent.press(screen.getByTestId('private-place-h1')); });
  await settle();
  return grant;
}
const disabled = (id: string) => screen.getByTestId(`anchor-share-toggle-${id}`).props.disabled;

it('a person without a name cannot be picked for a new share; the named person beside them can', async () => {
  const grant = await openPicker([WITHHELD, BEN], []);
  expect([disabled('gone'), disabled('ben')]).toEqual([true, false]);
  expect(screen.getByTestId('anchor-share-nameless')).toHaveTextContent("Someone here is shown without a name. You can't start sharing with them, but you can stop.");
  await act(async () => { screen.getByTestId('anchor-share-toggle-gone').props.onValueChange?.(true); });
  expect(grant).not.toHaveBeenCalled();
});

it('when every name is missing the card says so, and only an earlier share can be taken back', async () => {
  await openPicker([WITHHELD, { ...WITHHELD, id: 'gone2' }], ['gone2']);
  expect(screen.getByTestId('anchor-share-nameless')).toHaveTextContent(/The names could not be loaded/);
  expect([disabled('gone'), disabled('gone2')]).toEqual([true, false]);
});

it('CONTROL: with every name there, nothing is said about names', async () => {
  await openPicker([BEN], []);
  expect(screen.queryByTestId('anchor-share-nameless')).toBeNull();
  expect(disabled('ben')).toBe(false);
});

it('the attendance list keeps the person, without a name', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const row = (p: typeof BEN) => ({ userId: p.id, handle: p.handle, name: p.name, avatarUrl: null, status: 'not_checked_in', statusLabel: 'Not checked in', checkedInAt: null });
  jest.mocked(getAttendance).mockResolvedValue({ totals: { accepted: 2, checkedIn: 0, noShow: 0, onTheWay: 0, nearby: 0, notCheckedIn: 2 }, attendees: [row(WITHHELD), row(BEN)] } as never);
  await render(<HostAttendanceDashboard tripId="t1" visible onClose={() => {}} />);
  await settle();
  expect([screen.getByText('Traveler'), screen.getByText('Ben'), screen.getByText('@ben_r')]).toHaveLength(3);
  nobodyIsHalfNamed();
  await act(async () => { fireEvent.press(screen.getByLabelText('Attendance options for traveler')); });
  await act(async () => { fireEvent.press(screen.getByText('Late arrival')); });
  expect(alert.mock.calls[0][1]).toBe('Set Traveler to "Late arrival"?');
});
