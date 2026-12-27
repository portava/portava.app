import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StampPersonalizer } from '../StampPersonalizer.tsx';
import { UniversalStampArtwork } from '../UniversalStampArtwork.tsx';
import { StampShareCard } from '../../StampShareCard.tsx';
import { mapStamp, toLegacyStamp } from '../../../services/passportStampMappers.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import type { SavedFront, StampStyle } from '../../../lib/cityStamps/personal.ts';
import type { PassportStamp } from '../../../types/models.ts';

let mockAccount = 'u:traveler';
jest.mock('../../../hooks/useAccountKey.ts', () => ({ ...jest.requireActual('../../../hooks/useAccountKey.ts'), useAccountKey: () => mockAccount }));
jest.mock('../../../services/observedOwnerSnapshot.ts', () => ({ ...jest.requireActual('../../../services/observedOwnerSnapshot.ts'), currentAccountKey: () => mockAccount }));
jest.mock('expo-image', () => ({ ...jest.requireActual('expo-image'), Image: require('react-native').View }));

// NOTE: The real module starts the Supabase session observer. This test owns the session and changes it in flight.
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  captureMessagingOwnerRequest: () => {
    const initial = mockAccount;
    return { ownerId: initial.slice(2), isCurrent: () => initial === mockAccount };
  },
}));
jest.mock('../../../services/ownedApiRequest.ts', () => ({ ...jest.requireActual('../../../services/ownedApiRequest.ts'), fetchOwnedApi: jest.fn() }));

const remote = new Map<string, SavedFront>();
const first = 'u:traveler/11111111-1111-4111-a111-111111111111';
const shibuya: StampStyle = { light: 'day', activity: 'camera', district: 'Shibuya' };
let loseReceipt = false;

const stamp: PassportStamp = { id: '11111111-1111-4111-a111-111111111111', label: 'Explorer', kind: 'city', city: 'Tokyo', country: 'JP', earnedAt: '2026-12-27' };
const official = 'https://example.com/tokyo.png';
const open = async (name = 'Personalize stamp') => {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  await fireEvent.press(button);
};

beforeEach(async () => {
  mockAccount = 'u:traveler';
  await AsyncStorage.clear();
  loseReceipt = false;
  remote.clear();
  jest.mocked(fetchOwnedApi).mockReset().mockImplementation(async (path, options) => {
    const id = path.split('/')[3];
    const key = mockAccount + '/' + id;
    const front = remote.get(key) ?? { personalStyle: null, styleVersion: 0 };
    const response = (status: number, data: unknown) => ({ ok: status === 200, status, json: async () => data });
    if (options?.method !== 'PATCH') return response(200, {
      stamp: { ...stamp, ...front, id, userId: options?.owner?.ownerId, isRevoked: false },
    });
    const { personalStyle, expectedVersion } = options.body as { personalStyle: StampStyle | null; expectedVersion: number };
    if (expectedVersion !== front.styleVersion) return response(409, {});
    const saved = { styleVersion: expectedVersion + 1, personalStyle };
    remote.set(key, saved);
    if (loseReceipt) throw new Error('Connection dropped after commit');
    return response(200, { id, ...saved });
  });
});

it('saves an account design per award, updates the collection, and restores the catalog on reset', async () => {
  const view = (id: string, owner = true) => (
    <>
      <StampPersonalizer stamp={{ ...stamp, id }} size={180} isOwner={owner} />
      <UniversalStampArtwork stamp={{ ...stamp, id }} isOwner={owner} activeArtworkUrl={official} />
    </>
  );
  const tree = await render(view(stamp.id));
  await open();
  await fireEvent.press(screen.getByText('Sunset'));
  await fireEvent.press(screen.getByText('Café'));
  await fireEvent.press(screen.getByText('Asakusa'));
  expect(screen.getByText(/temple lantern/)).toBeTruthy();
  expect(screen.getByLabelText(/Asakusa, Sunset, Café/)).toBeTruthy();
  expect(screen.getByTestId('stamp-artwork-image')).toBeTruthy();
  await fireEvent.press(screen.getByText('Save style'));
  await screen.findByText('Edit stamp style');
  expect(remote.get(first)).toEqual({ personalStyle: { light: 'sunset', activity: 'cafe', district: 'Asakusa' }, styleVersion: 1 });
  expect(screen.queryByTestId('stamp-artwork-image')).toBeNull();
  expect(screen.getAllByTestId('city-stamp-artwork')).toHaveLength(2);
  await tree.rerender(view('22222222-2222-4222-a222-222222222222'));
  await open();
  expect(screen.getByLabelText('Neighborhood on stamp').props.value).toBe('');
  await tree.rerender(view(stamp.id, false));
  expect(screen.queryByText('Personalize stamp')).toBeNull();
  expect(screen.getByTestId('stamp-artwork-image')).toBeTruthy();
  mockAccount = 'u:other';
  await tree.rerender(view(stamp.id));
  await open();
  expect(screen.getByLabelText('Neighborhood on stamp').props.value).toBe('');
  mockAccount = 'u:traveler';
  await tree.rerender(view(stamp.id));
  await open('Edit stamp style');
  expect(screen.getByLabelText('Neighborhood on stamp').props.value).toBe('Asakusa');
  await fireEvent.press(screen.getByText('Restore original stamp'));
  await screen.findByText('Personalize stamp');
  expect(remote.get(first)).toEqual({ personalStyle: null, styleVersion: 2 });
  expect(screen.getByTestId('stamp-artwork-image')).toBeTruthy();
});

it('discards drafts, handles a failed write, and never offers controls for hidden or locked awards', async () => {
  const tree = await render(<StampPersonalizer stamp={stamp} isOwner />);
  await open();
  await fireEvent.changeText(screen.getByLabelText('Neighborhood on stamp'), 'Koenji');
  await fireEvent.press(screen.getByText('Cancel'));
  await open();
  expect(screen.getByLabelText('Neighborhood on stamp').props.value).toBe('');
  await fireEvent.press(screen.getByText('Beach'));
  jest.mocked(fetchOwnedApi).mockRejectedValueOnce(new Error('connection lost'));
  await fireEvent.press(screen.getByText('Save style'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  await fireEvent.press(screen.getByText('Save style'));
  await screen.findByText('Edit stamp style');
  for (const item of [{ ...stamp, city: null }, { ...stamp, locked: true }]) {
    await tree.rerender(<StampPersonalizer stamp={item} isOwner />);
    expect(screen.queryByText('Edit stamp style')).toBeNull();
    expect(screen.queryByText('Personalize stamp')).toBeNull();
  }
});

it('restores a design on a fresh device, including public passport and share artwork over catalog art', async () => {
  remote.set(first, { personalStyle: shibuya, styleVersion: 3 });
  const tree = await render(<StampPersonalizer stamp={stamp} isOwner />);
  await open('Edit stamp style');
  expect(screen.getByLabelText('Neighborhood on stamp').props.value).toBe('Shibuya');
  const shared = toLegacyStamp(mapStamp({ ...stamp, personalStyle: shibuya }));
  await tree.rerender(<>
    <UniversalStampArtwork stamp={shared} isOwner={false} activeArtworkUrl={official} />
    <StampShareCard stamp={{ ...shared, universalArtworkUrl: official }} />
  </>);
  expect(screen.getAllByLabelText(/Shibuya, Daylight, Photo walk/)).toHaveLength(2);
  expect(screen.queryByTestId('stamp-artwork-image')).toBeNull();
  await tree.rerender(<StampShareCard stamp={shared} visibility="private" />);
  expect(screen.queryByTestId('city-stamp-artwork')).toBeNull();
  expect(mapStamp({ ...stamp, personalStyle: shibuya, isRevoked: true }).personalStyle).toBeUndefined();
});

it('never uploads or shares old device-only designs until Save, then resolves a lost response without repeating the write', async () => {
  await AsyncStorage.setItem('rumazi:stamp-style:v1:u%3Atraveler:11111111-1111-4111-a111-111111111111', JSON.stringify(shibuya));
  await render(<>
    <StampPersonalizer stamp={stamp} isOwner />
    <StampShareCard stamp={stamp} isOwner />
  </>);
  await screen.findByText(/Saved only on this device/);
  expect(screen.getAllByLabelText(/Shibuya, Daylight/)).toHaveLength(1);
  expect(remote.size).toBe(0);
  await open('Edit stamp style');
  loseReceipt = true;
  await fireEvent.press(screen.getByText('Save style'));
  await screen.findByText('Saved to your account.');
  expect(screen.getAllByLabelText(/Shibuya, Daylight/)).toHaveLength(2);
  expect(jest.mocked(fetchOwnedApi).mock.calls.filter(([, o]) => o?.method === 'PATCH')).toHaveLength(1);
});

it('refreshes on a version conflict and preserves the edit from the other device', async () => {
  await render(<StampPersonalizer stamp={stamp} isOwner />);
  await open();
  await fireEvent.press(screen.getByText('Sunset'));
  remote.set(first, { personalStyle: shibuya, styleVersion: 2 });
  await fireEvent.press(screen.getByText('Save style'));
  await screen.findByText(/changed on another device/);
  await open('Edit stamp style');
  expect(screen.getByLabelText('Neighborhood on stamp').props.value).toBe('Shibuya');
  expect(remote.get(first)?.styleVersion).toBe(2);
});

it('waits for catalog art again after restoring a personalized share card', async () => {
  const pending = jest.fn();
  const ready = jest.fn();
  const renderShare = (design: PassportStamp) =>
    <StampShareCard stamp={design} onArtworkPending={pending} onArtworkSettled={ready} />;
  const catalog = { ...stamp, universalArtworkUrl: official };
  const tree = await render(renderShare({ ...catalog, personalStyle: shibuya }));
  expect(ready).toHaveBeenCalledTimes(1);
  await tree.rerender(renderShare(catalog));
  expect(pending).toHaveBeenCalledTimes(2);
  expect(ready).toHaveBeenCalledTimes(1);
  await fireEvent(screen.getByLabelText(/stamp artwork/), 'load');
  expect(ready).toHaveBeenCalledTimes(2);
});
