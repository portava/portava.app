import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StampPersonalizer } from '../StampPersonalizer.tsx';
import { UniversalStampArtwork } from '../UniversalStampArtwork.tsx';
import type { PassportStamp } from '../../../types/models.ts';

let mockAccount = 'u:traveler';
jest.mock('../../../hooks/useAccountKey.ts', () => ({ useAccountKey: () => mockAccount }));
jest.mock('../../../services/observedOwnerSnapshot.ts', () => ({ currentAccountKey: () => mockAccount }));
jest.mock('expo-image', () => ({ Image: require('react-native').View }));

const stamp: PassportStamp = { id: 'visit-1', label: 'Explorer', kind: 'city', city: 'Tokyo', country: 'JP', earnedAt: '2026-12-27' };
const official = 'https://example.com/tokyo.png';
const open = async (name = 'Personalize stamp') => {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  await fireEvent.press(button);
};

beforeEach(async () => {
  mockAccount = 'u:traveler';
  await AsyncStorage.clear();
});

it('saves a local front per award, updates the collection, and restores the catalog on reset', async () => {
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
  expect(screen.queryByTestId('stamp-artwork-image')).toBeNull();
  expect(screen.getAllByTestId('city-stamp-artwork')).toHaveLength(2);
  await tree.rerender(view('visit-2'));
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
  jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('storage unavailable'));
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
