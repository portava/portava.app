import React from 'react';
import { act, render } from '@testing-library/react-native';
import { CompassTravelerRow } from '../CompassTravelerRow.tsx';
import { fetchCompassSettings, fetchCompassTravelerMatches, type CompassTravelerResult } from '../../../services/compass.ts';
import { invalidateDiscoveryCaches } from '../../../services/discoveryViewerScope.ts';

jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'),
  fetchCompassSettings: jest.fn(),
  fetchCompassTravelerMatches: jest.fn(),
}));
jest.mock('../../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../../services/apiToken.ts'), freshToken: jest.fn(async () => null),
}));

const person: CompassTravelerResult = {
  id: 'traveler', title: 'Ada', category: 'traveler', type: 'traveler', reason: 'Shared interests', city: 'Bath',
  data: { userId: 'traveler', username: 'ada', displayName: 'Ada', avatarUrl: null, homeCity: 'Bath',
    isPrivate: false, verified: false, sharedInterests: [], reasonCode: 'shared', followStatus: 'not_following' },
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(fetchCompassSettings).mockResolvedValue({ ok: true, data: { show_people_recommendations: true } });
  jest.mocked(fetchCompassTravelerMatches).mockResolvedValue({ ok: true, data: [person] });
});

it('drops previous travelers when people recommendations are disabled', async () => {
  const view = await render(<CompassTravelerRow city="Bath" />);
  expect(await view.findByText('Ada')).toBeTruthy();
  jest.mocked(fetchCompassSettings).mockResolvedValue({ ok: true, data: { show_people_recommendations: false } });
  await view.rerender(<CompassTravelerRow city="York" />);
  expect(view.queryByText('Ada')).toBeNull();
  expect(fetchCompassTravelerMatches).toHaveBeenCalledTimes(1);
});

it('does not request people when the settings owner is unavailable', async () => {
  jest.mocked(fetchCompassSettings).mockResolvedValue({ ok: false });
  const view = await render(<CompassTravelerRow city="Bath" />);
  expect(fetchCompassTravelerMatches).not.toHaveBeenCalled();
  expect(view.queryByText('Ada')).toBeNull();
});

it('withdraws people after an audience change even when the city stays the same', async () => {
  const view = await render(<CompassTravelerRow city="Bath" />);
  expect(await view.findByText('Ada')).toBeTruthy();
  jest.mocked(fetchCompassTravelerMatches).mockResolvedValue({ ok: true, disabled: true });
  await act(async () => invalidateDiscoveryCaches());
  expect(view.queryByText('Ada')).toBeNull();
});
