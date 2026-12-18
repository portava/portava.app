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

jest.mock('../../services/events.ts', () => ({ ...jest.requireActual('../../services/events.ts'), rsvpEvent: jest.fn() }));
import { rsvpEvent } from '../../services/events.ts';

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

it.each(['waitlisted','going','refused'])('credits only a confirmed Live Pulse RSVP for %s', async status => {
  const item: LivePulseItem = { ...trip, id:'event:abc', item_type:'event',user_relationship:'available', recommendationId:'e'.repeat(22),
    primary_action:{ type:'rsvp_event_going',label:'Join' } };
  const report = jest.fn();
  (useRankOutcome as jest.Mock).mockReturnValue({ reportRsvp:report, reportSave:jest.fn() });
  (rsvpEvent as jest.Mock).mockResolvedValue({ ok:status!=='refused',data:{ status, eventId:'abc' } });
  const screen = await render(<LivePulseCard item={item} sessionId="ef032001-2111-4000-8000-000000000001" />);
  await fireEvent.press(screen.getByText('Join'));
  expect(rsvpEvent).toHaveBeenCalledWith('abc','going');
  expect(report).toHaveBeenCalledTimes(status==='going'?1:0);
  if (status==='going') expect(report).toHaveBeenCalledWith('abc','e'.repeat(22));
});
