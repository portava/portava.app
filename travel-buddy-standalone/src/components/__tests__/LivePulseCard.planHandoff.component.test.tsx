import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { router } from 'expo-router';
import { LivePulseCard } from '../LivePulseCard.tsx';
import type { LivePulseItem } from '../../services/livePulse.ts';
import { useRankOutcome } from '../../hooks/useRankOutcome.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
// NOTE: intentional stub — record attribution without sending outcomes.
jest.mock('../../hooks/useRankOutcome.ts', () => ({
  useRankOutcome: jest.fn(() => ({ reportSave: jest.fn(), reportRsvp: jest.fn() })),
}));

const trip: LivePulseItem = {
  id: 'trip:abc', item_type: 'trip', item_id: 'abc', status_label: 'My Plan', title: 'Winter trip',
  subtitle: null, city: null, starts_at: null, ends_at: null, people_count: null,
  user_relationship: 'joined', primary_action: { type: 'navigate_trip', label: 'View plan' },
  secondary_action: null, reason_labels: [], expires_at: null, is_joinable: false,
};

beforeEach(() => jest.clearAllMocks());

it.each([
  ['trip', 'View plan', '/plan/abc'],
  ['trip_request', 'Review', '/trip/abc'],
] as const)('opens the owner route for %s after a tap', async (type, label, route) => {
  const item = { ...trip, item_type: type, primary_action: { type: 'navigate_trip', label } };
  const screen = await render(<LivePulseCard item={item} sessionId="this-batch" />);
  expect(router.push).not.toHaveBeenCalled();
  expect(useRankOutcome).toHaveBeenCalledWith({ surface: 'live_pulse', sessionId: 'this-batch' });
  await fireEvent.press(screen.getByText(label));
  expect(router.push).toHaveBeenCalledWith(route);
});
