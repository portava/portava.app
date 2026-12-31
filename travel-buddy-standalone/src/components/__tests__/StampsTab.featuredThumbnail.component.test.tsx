/**
 * StampsTab — the MOST RECENT card draws its 72 pt stamp from the 256 px
 * thumbnail when the server sent one.
 *
 * /api/stamps/me signs two renditions of a catalog stamp: the 1024 px
 * composited art (activeArtworkUrl) and a 256 px thumbnail (thumbnailUrl).
 * UniversalStampArtwork prefers the thumbnail below 120 pt, and every grid
 * card passes it, but the featured card passed only the full art, so a
 * 72 pt stamp loaded and decoded the 1024 px PNG. With no thumbnail the full
 * art is still used.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, render } from '@testing-library/react-native';
import { StampsTab } from '../StampsTab.tsx';

// NOTE: intentionally exhaustive — as in StampsTab.pagination: services pull
// in Supabase and the API token stack; native image/SVG/modal modules stay out.
jest.mock('../../services/passportStamps', () => ({
  getMyPassportStamps: jest.fn().mockResolvedValue({ ok: true, data: [], total: 0 }),
  getUserStampsByUsername: jest.fn().mockResolvedValue({ ok: true, data: [] }),
  getPassportStats: jest.fn().mockResolvedValue({ ok: true, data: { stampsEarned: 0, milestones: [] } }),
}));
// NOTE: intentionally exhaustive — the progress service reaches the API; only the featured card is under test.
jest.mock('../../services/stamps', () => ({ getMyProgress: jest.fn().mockResolvedValue({ ok: false }) }));
// NOTE: intentionally exhaustive — no blocked users in this fixture.
jest.mock('../../context/BlockedIdsContext', () => ({
  useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set() }),
}));
// NOTE: intentionally exhaustive — the filter row is not under test.
jest.mock('../passport/PassportPills', () => ({ PassportPills: () => null }));
// NOTE: intentionally exhaustive — the grid imports native image/SVG modules; grid cards are covered elsewhere.
jest.mock('../passport/PassportStampGrid', () => ({ PassportStampGrid: () => null }));
// NOTE: intentionally exhaustive — only toLegacy is used by StampsTab.
jest.mock('../stamps/StampCard', () => ({
  toLegacy: (s: any) => ({ id: s.id, label: s.definition?.name ?? s.id }),
}));
// NOTE: intentionally exhaustive — imports native Modal/share modules; not opened here.
jest.mock('../stamps/StampDetailModal', () => ({ StampDetailModal: () => null }));

// NOTE: artwork boundary spy — records the sources the featured card offers.
const mockArtworkProps: Array<{ size: number; activeArtworkUrl?: string | null; thumbnailUrl?: string | null }> = [];
jest.mock('../stamps/UniversalStampArtwork', () => ({
  UniversalStampArtwork: (props: any) => { mockArtworkProps.push(props); return null; },
}));

function stamp(id: string, earnedAt: string, thumbnailUrl: string | null) {
  return {
    id, stampType: 'location', city: 'Lisbon', country: 'Portugal', visibility: 'public', isRevoked: false,
    earnedAt,
    activeArtworkUrl: `https://storage.example.test/object/sign/stamp-artwork/catalog/${id}/v1.png?token=t`,
    thumbnailUrl,
    definition: { name: `Stamp ${id}`, category: 'location' },
  } as any;
}

async function featuredArtwork(data: any[]) {
  mockArtworkProps.length = 0;
  await render(<StampsTab stamps={[]} isOwner data={data} dataTotal={data.length} onLoadMore={() => {}} />);
  await act(async () => {});
  return mockArtworkProps.filter((p) => p.size === 128).pop(); // the most recent stamp; the grid draws at other sizes
}

describe('StampsTab — featured stamp artwork', () => {
  it('offers the 256 px thumbnail to the featured stamp', async () => {
    const thumb = 'https://storage.example.test/object/sign/stamp-artwork/catalog/b/v1_thumb.png?token=t';
    const art = await featuredArtwork([
      stamp('a', '2026-07-01T00:00:00Z', null),
      stamp('b', '2026-07-09T00:00:00Z', thumb),   // most recent → featured
    ]);
    expect(art).toBeDefined();
    expect(art!.thumbnailUrl).toBe(thumb);
    expect(art!.activeArtworkUrl).toContain('/catalog/b/v1.png');
  });

  it('still offers the full art when the stamp has no thumbnail', async () => {
    const art = await featuredArtwork([stamp('a', '2026-07-01T00:00:00Z', null)]);
    expect(art!.thumbnailUrl ?? null).toBeNull();
    expect(art!.activeArtworkUrl).toContain('/catalog/a/v1.png');
  });
});
