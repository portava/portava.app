/**
 * DailyBriefCard: the hours of today's plan, as the plan means them.
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native'; import { speaking } from '../../i18n/testing/speaking.ts';

process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
// NOTE: intentionally exhaustive — the real Supabase client pulls react-native
// native internals that crash under jest-expo; the service reads only this flag.
jest.mock('../../lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: true }));
jest.mock('../../services/apiToken', () => ({ ...jest.requireActual('../../services/apiToken'), freshToken: jest.fn(async () => 'tok') }));

const { DailyBriefCard } = require('../DailyBriefCard.tsx');
const phone = process.env.TZ ?? 'America/Los_Angeles';

const row = (id: string, startsAt: string, timeKind?: string, timeZone?: string | null) =>
  ({ id, title: id, startsAt, locationName: null, warnings: [], ...(timeKind ? { timeKind, timeZone, effectiveDay: '2031-05-10' } : {}) });
const show = async (planPreview: unknown[], compact = false, seen: string | RegExp = compact ? 'Full Brief' : "TODAY'S PLAN") => {
  (global as any).fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ access: 'full', brief: {
    briefType: 'trip', date: '2031-05-10', destination: 'Hanoi', summaryText: 'A calm day', generatedAt: Date.now(), isStale: false,
    dismissalsApplied: true, suggestions: [], quickActions: [], planPreview,
  } }) }));
  await render(<DailyBriefCard tripId="11111111-2222-4333-8444-555555555555" compact={compact} />);
  await screen.findByText(seen);
};

it('shows each kind of hour as it is meant', async () => {
  await show([
    row('Dinner', '2031-05-10T19:00:00+00:00', 'written', 'Asia/Ho_Chi_Minh'),
    row('Flight', '2031-05-10T01:15:00+00:00', 'moment', 'Asia/Ho_Chi_Minh'),
    row('Hotel', '2031-05-10T00:00:00+00:00', 'day', null),
    row('Lost booking', '2031-05-10T09:05:00+00:00', 'unsettled', null),
  ]);
  expect(screen.getByText('7:00 PM')).toBeTruthy();
  expect(screen.getByText(`8:15 AM${phone === 'Asia/Ho_Chi_Minh' ? '' : ' · Asia/Ho Chi Minh time'}`)).toBeTruthy();
  expect(screen.getByText('9:05 AM')).toBeTruthy();
  expect(screen.getByText('Hotel')).toBeTruthy();
  expect(screen.queryByText(/12:00 AM/)).toBeNull();
  expect(screen.queryAllByText('')).toEqual([]); // nor an empty line above the hotel
});

it('shows the digits of an older server, which says neither kind nor source', async () => {
  await show([row('Dinner', '2031-05-10T19:00:00+00:00')]);
  expect(screen.getByText('7:00 PM')).toBeTruthy();
});

it.each<[string, string, string | undefined]>([
  ['a settled hour', 'Next', 'written'],
  ['an unsettled one', 'In the plan', 'unsettled'],
  ['an older server, which does not say', 'In the plan', undefined],
  ['a kind this app does not know', 'In the plan', 'something newer'],
])('names the first item on the compact card for %s: %s', async (_name, lead, kind) => {
  await show([row('Dinner', '2031-05-10T19:00:00+00:00', kind, null)], true);
  expect(screen.getByText(`${lead}: Dinner`)).toBeTruthy();
});

it('names a layover, whose title the server writes in English, in the language of the reader', async () => {
  const layover = [row('Layover in London (LHR)', '2031-05-10T19:00:00+00:00', 'written', null)];
  await speaking('es', async () => {
    await show(layover, false, 'Escala en London (LHR)');
    await screen.unmount();
    await show(layover, true, /: Escala en London \(LHR\)$/);
  });
});
