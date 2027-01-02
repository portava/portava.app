/**
 * Buddy administration: a question before a step says which city, which person or which review it is about.
 *
 *   Q1  "Remove review" asks once, says what happens, and sends nothing until it is confirmed
 *   Q2  CONTROL: "Keep review" sends at once, as before
 *   Q3  the questions before a pause and before a revoked beta access name the city and the person
 *   Q4  the buttons of a row are spoken with their row
 *
 * The pages are the real ones. Played are the server's answers.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import Rollout from '../admin/rollout';
import ServiceCases from '../admin/service-cases';

// NOTE: intentional stub — navigation is not under test.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }, useLocalSearchParams: () => ({}) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub — the role redirect is covered by useRequireAdmin's own tests.
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: () => false }));
// NOTE: intentional stub — the switch has its own tests.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: true, loading: false }) }));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => 'synthetic-token' }));

const appeal = { id: 'ap-1', review_id: 'c0de0000-0000-4000-8000-000000000001', reason: 'synthetic appeal', hold_basis: null };
const city = { id: 'city-1', city: 'Lisbon', country: 'PT', status: 'public_mvp' };
const beta = { id: 'beta-1', user_id: 'c0de0000-0000-4000-8000-000000000002', city: 'Naha', access_type: 'invited', status: 'active', created_at: '2026-01-01T00:00:00Z' };
const reads = (url: string) => (url.includes('review-appeals') ? [appeal] : url.includes('segment-settlements') ? [] : url.includes('/rollout/cities') ? { cities: [city] }
  : url.includes('beta-access') ? { access: [beta], entries: [beta], betaAccess: [beta], items: [beta] } : {});
const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); });
const press = async (element: any) => { await fireEvent.press(element); await settle(); };
const asked = () => (Alert.alert as jest.Mock).mock.calls;
const choose = async (words: string) => { await act(async () => { asked().at(-1)![2].find((b: { text: string }) => b.text === words).onPress?.(); }); await settle(); };
let sent: [string, unknown][];
const realFetch = global.fetch;
beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  sent = [];
  global.fetch = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const change = !!init?.method && init.method !== 'GET';
    if (change) sent.push([url.replace(/^.*\/api\//, ''), JSON.parse(init!.body ?? '{}')]);
    const body = change ? { ok: true } : reads(url);
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
  }) as never;
});
afterEach(() => { global.fetch = realFetch; jest.restoreAllMocks(); });

it('Q1 Remove review asks once, and sends only after the answer', async () => {
  await render(<ServiceCases />); await settle();
  await fireEvent.changeText(screen.getByLabelText('Decision reason. Review c0de0000'), 'names a third person');
  await press(screen.getByRole('button', { name: 'Remove review. Review c0de0000' }));
  expect(asked()).toHaveLength(1);
  expect(asked()[0]!.slice(0, 2)).toEqual(['Remove this review?',
    'Review c0de0000. It is no longer shown to others, and it no longer counts in the rating of the person it is about. This decision cannot be changed afterwards.']);
  expect(asked()[0]![2].map((b: { text: string }) => b.text)).toEqual(['Cancel', 'Remove review']);
  expect(sent).toEqual([]);

  await choose('Cancel');
  expect(sent).toEqual([]);
  await press(screen.getByRole('button', { name: 'Remove review. Review c0de0000' }));
  await choose('Remove review');
  expect(sent).toEqual([['rent-a-buddy/admin/review-appeals/ap-1', { uphold: false, reason: 'names a third person' }]]);
});

it('Q1 Remove review stays closed without a reason, and Q2 Keep review sends at once', async () => {
  await render(<ServiceCases />); await settle();
  await press(screen.getByRole('button', { name: 'Remove review. Review c0de0000' }));
  expect(asked()).toEqual([]);
  await fireEvent.changeText(screen.getByLabelText('Decision reason. Review c0de0000'), 'fair');
  await press(screen.getByRole('button', { name: 'Keep review. Review c0de0000' }));
  expect(asked()).toEqual([]);
  expect(sent).toEqual([['rent-a-buddy/admin/review-appeals/ap-1', { uphold: true, reason: 'fair' }]]);
});

it('Q3 and Q4 the question before a pause names the city', async () => {
  await render(<Rollout />); await settle();
  await press(screen.getByText(/Lisbon/));
  await press(screen.getByRole('button', { name: 'Pause. Lisbon' }));
  expect(asked().at(-1)!.slice(0, 2)).toEqual(['Pause Lisbon?', 'New bookings there will be blocked. Existing confirmed bookings remain accessible.']);
  expect(sent).toEqual([]);
  await choose('Pause');
  expect(sent.map(([path]) => path)).toEqual(['admin/rent-buddy/rollout/cities/city-1/pause']);
});

it('Q3 and Q4 the question before beta access is revoked names the person and the city', async () => {
  await render(<Rollout />); await settle();
  await press(screen.getByText(/Beta/i));
  await press(screen.getByRole('button', { name: 'Revoke. User c0de0000, Naha' }));
  expect(asked().at(-1)!.slice(0, 2)).toEqual(['Revoke beta access?', 'User c0de0000-0000-4000-8000-000000000002 will immediately lose beta access in Naha.']);
  expect(sent).toEqual([]);
  await choose('Revoke');
  expect(sent.map(([path]) => path)).toEqual(['admin/rent-buddy/beta-access/beta-1/revoke']);
});
