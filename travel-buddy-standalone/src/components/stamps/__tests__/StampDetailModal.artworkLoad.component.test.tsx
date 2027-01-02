/**
 * StampDetailModal — opening the sheet loads the stamp's artwork once, through
 * the cache that draws it.
 *
 * The hero StampArtwork and the off-screen StampShareCard both draw
 * definition.universalArtworkUrl with expo-image (memory-disk), so opening the
 * sheet already warms the cache the share capture reads. The sheet also
 * called React Native's Image.prefetch on that URL on every open, which fills
 * React Native's own image cache — read by neither surface — so each open
 * fetched the full art a second time.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Image } from 'react-native';
import { cleanup, render } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — as in StampDetailModal.links.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../StampAdmireBlock.tsx', () => ({ StampAdmireBlock: () => null }));
jest.mock('../../../hooks/useStampShare.ts', () => ({
  useStampShare: () => ({ cardRef: { current: null }, share: jest.fn(), sharing: false, error: null, onArtworkSettled: jest.fn() }),
}));
// NOTE: artwork boundary spies — record the URL each surface draws.
const mockDrawn: Array<[string, string | undefined]> = [];
jest.mock('../../StampArtwork.tsx', () => ({
  StampArtwork: ({ stamp }: any) => { mockDrawn.push(['hero', stamp?.universalArtworkUrl]); return null; },
}));
// NOTE: artwork boundary spy — the off-screen share card's artwork URL.
jest.mock('../../StampShareCard.tsx', () => ({
  StampShareCard: ({ stamp }: any) => { mockDrawn.push(['share', stamp?.universalArtworkUrl]); return null; },
}));

import { StampDetailModal } from '../StampDetailModal.tsx';
import type { PassportStampNew } from '../../../services/passportStamps.ts';

const ART = 'https://cdn.example.test/stamp-definitions/def-1.png';
const STAMP = {
  id: 'us-1', stampDefinitionId: 'def-1',
  definition: { name: 'Da Nang', category: 'location', universalArtworkUrl: ART },
  stampType: 'city', country: 'Vietnam', city: 'Da Nang', neighborhood: null, titleOverride: 'Da Nang',
  placeId: null, planId: null, tripId: null, sourceType: 'trip', verificationLevel: 'verified',
  visibility: 'public', displayOnPassport: true, isRevoked: false,
  earnedAt: '2026-09-01T00:00:00Z', createdAt: '2026-09-01T00:00:00Z',
  catalogId: null, activeArtworkUrl: null, thumbnailUrl: null,
} as unknown as PassportStampNew;

afterEach(() => cleanup());

it('does not prefetch the art into React Native\'s image cache on open, close or reopen', async () => {
  const prefetch = jest.spyOn(Image, 'prefetch').mockResolvedValue(true);
  const sheet = (visible: boolean) => <StampDetailModal stamp={STAMP} isOwner={false} visible={visible} onClose={jest.fn()} username="mai" />;
  const ui = await render(sheet(true));
  await ui.rerender(sheet(false));
  await ui.rerender(sheet(true));
  expect(prefetch).not.toHaveBeenCalled();
  prefetch.mockRestore();
});

it('draws the same artwork URL in the hero and the share card, so one load serves both', async () => {
  mockDrawn.length = 0;
  await render(<StampDetailModal stamp={STAMP} isOwner={false} visible onClose={jest.fn()} username="mai" />);
  expect(mockDrawn.some(([s, u]) => s === 'hero' && u === ART)).toBe(true);
  expect(mockDrawn.some(([s, u]) => s === 'share' && u === ART)).toBe(true);
});
