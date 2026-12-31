/**
 * The people of a trip on its boarding pass. The server leaves the reader out of the list of members, so the number says
 * one more, as the list behind the faces does. Somebody across a block is counted and has no face. A read that failed
 * claims no number.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { CrewFaces } from '../CrewFaces.tsx';

const mockMembers = jest.fn();
// NOTE: only the roster read is replaced.
jest.mock('../../../../services/friends.ts', () => ({ ...jest.requireActual('../../../../services/friends.ts'), getTripMembers: (...a: unknown[]) => mockMembers(...a) }));
// NOTE: intentionally exhaustive. One person is blocked.
jest.mock('../../../../context/BlockedIdsContext.tsx', () => ({ useBlockedIds: () => ({ blockedIds: new Set(['blocked']), blockerIds: new Set() }) }));

const person = (id: string, name: string) => ({ id, name, handle: id, avatarUrl: null });
const answer = (...members: unknown[]) => mockMembers.mockResolvedValue({ ok: true, data: { members } });

it('counts the reader too', async () => {
  answer(person('a', 'Ana'));
  await render(<CrewFaces tripId="t" onOpen={jest.fn()} />);
  expect(await screen.findByText('2 on this trip')).toBeTruthy();
});

it('counts somebody who is blocked, and shows and names only the others', async () => {
  answer(person('a', 'Ana'), person('blocked', ''), person('b', 'Ben'));
  const onOpen = jest.fn();
  await render(<CrewFaces tripId="t" onOpen={onOpen} />);
  expect(await screen.findByText('4 on this trip')).toBeTruthy();
  const button = screen.getByTestId('trip-crew-faces');
  expect(button.props.accessibilityValue).toEqual({ text: 'Ana, Ben' });
  await fireEvent.press(button);
  expect(onOpen).toHaveBeenCalled();
});

it('claims no number when the members could not be read', async () => {
  mockMembers.mockResolvedValue({ ok: false, error: 'x' });
  await render(<CrewFaces tripId="t" onOpen={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('Who is on this trip')).toBeTruthy());
  expect(screen.queryByText(/\d/)).toBeNull();
});
