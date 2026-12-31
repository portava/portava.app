/**
 * StampsToCollect — the rail "Still to collect" on the page of one's stamps.
 *
 *   1. It says only what GET /stamps/me/collections answered: open collections with their count and the next stamp.
 *      A full collection has nothing left to collect and is not shown.
 *   2. While collections are switched off, did not load or are all full it is not there at all: never "0 of 0".
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StampsToCollect } from '../StampsToCollect.tsx';

const mockRead = jest.fn(), mockPush = jest.fn();
// NOTE: intentionally exhaustive — expo-router needs native navigation modules; only router.push is asserted.
jest.mock('expo-router', () => ({ router: { push: (...a: unknown[]) => mockPush(...a) } }));
jest.mock('../../../services/stamps.ts', () => ({ ...jest.requireActual('../../../services/stamps.ts'), getMyStampCollections: () => mockRead() }));
// NOTE: intentionally exhaustive — the real StampArtwork draws SVG; only the counts and names are under test.
jest.mock('../../StampArtwork.tsx', () => ({ StampArtwork: () => null }));

const item = (id: string, name: string, earned: boolean) => ({ id, name, earned, city: null, country: null, description: null, rarity: null });
const OPEN = { id: 'c1', slug: 'ports', name: 'Old ports', description: null, iconUrl: null, total: 2, earned: 1, complete: false, items: [item('a', 'Lisbon', true), item('b', 'Venice', false)] };
const FULL = { ...OPEN, id: 'c2', name: 'First steps', earned: 2, complete: true };

it('shows an open collection with its count and what is missing, and leads to all of them', async () => {
  mockRead.mockResolvedValue({ ok: true, data: [OPEN, FULL] });
  await render(<StampsToCollect />);
  const card = await screen.findByTestId('stamps-to-collect-c1');
  expect(card.props.accessibilityLabel).toBe('Old ports');
  expect(card.props.accessibilityValue).toEqual({ text: '1 of 2, Next up, Venice' });
  expect(screen.queryByText('First steps')).toBeNull();
  await fireEvent.press(card);
  expect(mockPush).toHaveBeenCalledWith('/stamp-collections');
});

it.each([
  ['switched off', { ok: false, disabled: true, message: 'off' }],
  ['not loaded', { ok: false, disabled: false, message: 'API 500' }],
  ['all full', { ok: true, data: [FULL] }],
])('is not there when collections are %s', async (_name, answer) => {
  mockRead.mockResolvedValue(answer);
  await render(<StampsToCollect />);
  await act(async () => {});
  expect(screen.queryByText('Still to collect')).toBeNull();
});
