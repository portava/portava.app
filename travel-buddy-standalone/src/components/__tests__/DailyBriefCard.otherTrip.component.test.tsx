/**
 * The server writes one brief a day, for the trip a person is on. Seen in the running app: the page of a January trip to
 * Porto showed today's brief of the trip in Lisbon, with its free days and with buttons that act on the trip of the page.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { brand } from '../../theme/brand.ts';

process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
// NOTE: intentionally exhaustive — the real Supabase client pulls react-native
// native internals that crash under jest-expo; the service reads only this flag.
jest.mock('../../lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: true }));
jest.mock('../../services/apiToken', () => ({ ...jest.requireActual('../../services/apiToken'), freshToken: jest.fn(async () => 'tok') }));

const { DailyBriefCard } = require('../DailyBriefCard.tsx');
const PORTO = '11111111-2222-4333-8444-555555555555', LISBON = '66666666-2222-4333-8444-555555555555';

const show = async (brief: Record<string, unknown> | null, props: Record<string, unknown> = {}) => {
  const onGapDays = jest.fn();
  (global as any).fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ access: 'full', brief: brief && {
    briefType: 'trip', date: '2031-05-10', destination: 'Lisbon', summaryText: 'Your day in Lisbon is open', generatedAt: Date.now(), isStale: false,
    dismissalsApplied: true, suggestions: [], quickActions: [], planPreview: [], gapDays: ['2031-05-11'], ...brief,
  } }) }));
  await render(<DailyBriefCard tripId={PORTO} onGapDays={onGapDays} {...props} />);
  await act(async () => {}); await act(async () => {});
  expect(screen.queryByText("Loading today's brief…")).toBeNull();
  return onGapDays;
};

it.each([[false], [true]])('shows nothing of the brief of another trip (compact: %s)', async (compact) => {
  const onGapDays = await show({ activeTripId: LISBON }, { compact });
  expect(screen.toJSON()).toBeNull();
  expect(onGapDays.mock.calls.flat(2)).toEqual([]);
});

it.each([['of this trip', { activeTripId: PORTO }], ['of an older server, which does not say the trip', {}]])('shows the brief %s', async (_name, brief) => {
  await show(brief);
  expect(screen.getByText('Your day in Lisbon is open')).toBeTruthy();
});

it('does not tell a member that the brief is for members only when there is none today', async () => {
  await show({ briefType: 'general' });
  expect(screen.toJSON()).toBeNull();
});

it('is dark in a dark chat, and stays on paper on the page of the trip', async () => {
  // NOTE: The scheme of the phone is the one thing this case varies.
  const scheme = jest.spyOn(require('react-native'), 'useColorScheme').mockReturnValue('dark');
  const { TELEGRAPH_PALETTES: { dark } } = require('../../features/telegraph/theme/telegraphTheme.ts');
  const colour = () => StyleSheet.flatten(screen.getByText('Your day in Lisbon is open').props.style).color;
  await show({}, { compact: true });
  expect(colour()).toBe(dark.recvText);
  expect(JSON.stringify(screen.toJSON())).toContain(dark.soft);
  await screen.unmount();
  await show({});
  expect(colour()).toBe(brand.ink);
  scheme.mockRestore();
});
