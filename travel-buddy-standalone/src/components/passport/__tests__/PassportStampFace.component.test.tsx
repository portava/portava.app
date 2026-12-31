/** A stamp with neither artwork nor a city of its own gets the struck plate of the travel story; every other stamp keeps the shared artwork. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { PassportStampFace } from '../PassportStampFace.tsx';
import type { PassportStamp } from '../../../types/models.ts';

// NOTE: artwork boundary spy. The artwork itself is covered by UniversalStampArtwork's own test.
const mockArtwork = jest.fn();
jest.mock('../../stamps/UniversalStampArtwork', () => ({ UniversalStampArtwork: (props: unknown) => { mockArtwork(props); return null; } }));

const plan: PassportStamp = { id: 's1', kind: 'plan', label: 'First Summit', sublabel: 'Japan · 2026', earnedAt: '2026-12-26T10:00:00Z' } as PassportStamp;
beforeEach(() => mockArtwork.mockClear());

it('strikes the whole name into a stamp that has no artwork', async () => {
  await render(<PassportStampFace stamp={plan} size={128} />);
  expect(screen.getByText('First Summit')).toBeTruthy();
  expect(screen.getByText('Japan · 2026')).toBeTruthy();
  expect(mockArtwork).not.toHaveBeenCalled();
});

it.each([
  ['its own artwork', { activeArtworkUrl: 'https://storage.example.test/a.png' }, plan],
  ['a thumbnail only', { thumbnailUrl: 'https://storage.example.test/t.png' }, plan],
  ['the artwork of its kind', {}, { ...plan, universalArtworkUrl: 'https://storage.example.test/u.png' }],
  ['the print of its city', {}, { ...plan, kind: 'city', label: 'Tokyo', city: 'Tokyo', country: 'Japan' }],
  ['been taken back', {}, { ...plan, locked: true }],
] as const)('leaves a stamp to the shared artwork that has %s', async (_, urls, stamp) => {
  await render(<PassportStampFace stamp={stamp as PassportStamp} size={128} isOwner {...urls} />);
  expect(mockArtwork).toHaveBeenCalledWith(expect.objectContaining({ stamp, size: 128, isOwner: true, showPendingLabel: false, ...urls }));
});
