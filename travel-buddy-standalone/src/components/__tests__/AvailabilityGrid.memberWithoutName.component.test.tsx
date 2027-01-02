/** Availability: a member who shows no name is "@handle", in the grid and in the summary of a day. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { AvailabilityGrid } from '../AvailabilityGrid.tsx';
import type { MemberAvailability } from '../../services/availability.ts';

const member = (userId: string, name: string | null, handle: string | null): MemberAvailability => ({
  userId, name, handle, avatarUrl: null, weeklyDays: {}, openToMeet: false, quickStatus: null, openDays: { '2030-06-01': ['morning'] },
});

it('names a member by the handle on the line and on the button that opens the profile', async () => {
  const members = [member('a', null, 'lab_ana'), member('b', 'Ben', 'ben_h'), member('c', null, null)];
  const grid = (selectedDay: string | null) => <AvailabilityGrid members={members} days={['2030-06-01']} currentUserId="me" mode="trip" selectedDay={selectedDay} />;
  const view = await render(grid(null));
  expect(screen.getByText('@lab_ana')).toBeTruthy();
  expect(screen.getByText('Ben')).toBeTruthy();
  expect(screen.getByText('…')).toBeTruthy();
  await view.rerender(grid('2030-06-01'));
  expect(screen.getByLabelText('View profile, @lab_ana')).toBeTruthy();
  expect(screen.getByLabelText('View profile, Ben')).toBeTruthy();
  expect(screen.queryByText('lab_ana')).toBeNull();
});
