/**
 * StampsTab — infinite-scroll pagination
 *
 * Confirms the owner stamps grid pages through all stamps:
 *  - initial load fetches page 1 and reads the server-reported total
 *  - loadMore (exposed via loadMoreRef for the parent scroll view) fetches
 *    the next page with the correct offset and appends the results
 *  - once stamps.length === total, further loadMore calls are no-ops
 *  - a loading indicator renders while a page fetch is in flight
 *  - the owner Passport tab wiring in (tabs)/passport.tsx keeps StampsTab in
 *    owner mode (a truthy viewingUsername would force the unpaginated
 *    public-profile fetch path and short-circuit loadMore)
 *
 * Run with: pnpm test:component
 */

import React from 'react';
import fs from 'fs';
import path from 'path';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StampsTab } from '../StampsTab.tsx';
import { PassportStampsFullView } from '../passport/PassportStampsFullView.tsx';

// ── Service mocks ─────────────────────────────────────────────────────────────

const mockGetMyPassportStamps = jest.fn();
const mockGetUserStampsByUsername = jest.fn();

// NOTE: intentionally exhaustive — services/passportStamps imports Supabase and
// the API token stack; requireActual would pull in the live network graph.
jest.mock('../../services/passportStamps', () => ({
  getMyPassportStamps: (...args: unknown[]) => mockGetMyPassportStamps(...args),
  getUserStampsByUsername: (...args: unknown[]) => mockGetUserStampsByUsername(...args),
  getPassportStats: jest.fn().mockResolvedValue({ ok: true, data: { stampsEarned: 0, milestones: [] } }),
}));

// NOTE: intentionally exhaustive — services/stamps imports Supabase;
// requireActual would cause OOM. Only getMyProgress is used by StampsTab.
jest.mock('../../services/stamps', () => ({
  getMyProgress: jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentionally exhaustive — BlockedIdsContext pulls Supabase realtime;
// only the hook return value is needed here.
const mockBlocked = new Set<string>();
const mockBlockers = new Set<string>();
jest.mock('../../context/BlockedIdsContext', () => ({
  useBlockedIds: () => ({ blockedIds: mockBlocked, blockerIds: mockBlockers }),
}));

// ── Heavy sub-component stubs (null renders, no native side-effects) ──────────

// NOTE: intentionally exhaustive — imports native scroll/SVG modules that
// crash under jest-expo; the filter UI is irrelevant to pagination.
jest.mock('../passport/PassportPills', () => ({
  PassportPills: () => null,
}));
// NOTE: intentionally exhaustive — the real grid imports native image/SVG
// modules. Simulate the final row entering or leaving the rendered window.
let mockLastRowMeasured = true;
jest.mock('../passport/PassportStampGrid', () => ({
  PassportStampGrid: ({ stamps, endMeasured }: { stamps: unknown[]; endMeasured?: React.MutableRefObject<boolean> }) => {
    require('react').useLayoutEffect(() => {
      if (!endMeasured) return;
      endMeasured.current = mockLastRowMeasured;
      return () => { endMeasured.current = false; };
    });
    const { Text } = require('react-native');
    return <Text testID="grid-count">{stamps.length}</Text>;
  },
}));
// NOTE: intentionally exhaustive — StampCard imports native SVG; only the pure
// toLegacy converter is used by StampsTab.
jest.mock('../stamps/StampCard', () => ({
  toLegacy: (s: any) => ({ id: s.id, label: s.definition?.name ?? s.id }),
}));
// NOTE: intentionally exhaustive — imports native SVG/image modules.
jest.mock('../stamps/UniversalStampArtwork', () => ({
  UniversalStampArtwork: () => null,
}));
// NOTE: intentionally exhaustive — imports native Modal/share modules.
jest.mock('../stamps/StampDetailModal', () => ({
  StampDetailModal: ({ stamp, visible }: { stamp: { id: string; city: string } | null; visible: boolean }) => {
    const { Text } = require('react-native');
    return visible && stamp ? <Text testID="detail">{stamp.id + ' ' + stamp.city}</Text> : null;
  },
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makeStamp(id: string) {
  return {
    id,
    stampType: 'location',
    city: 'Lisbon',
    country: 'Portugal',
    visibility: 'public',
    isRevoked: false,
    earnedAt: '2026-07-01T00:00:00Z',
    activeArtworkUrl: null,
    definition: { name: `Stamp ${id}`, category: 'location' },
  };
}

const PAGE_1 = [makeStamp('a'), makeStamp('b')];
const PAGE_2 = [makeStamp('c')];
const TOTAL = 3;

/** The exact owner-mode props (tabs)/passport.tsx passes — no viewingUsername. */
function renderOwnerTab(loadMoreRef: React.MutableRefObject<(() => void) | null>) {
  return render(
    <StampsTab stamps={[]} isOwner viewingUserId="user-test-1" loadMoreRef={loadMoreRef} />,
  );
}

describe('StampsTab — the lifetime total is not the page size', () => {
  it('shows the profile total, separate earned and received counts, and the next attainable stamp', async () => {
    const { getPassportStats } = require('../../services/passportStamps.ts');
    const { getMyProgress } = require('../../services/stamps.ts');
    getPassportStats.mockResolvedValueOnce({ ok: true, data: { stampsEarned: 10, passportAwards: 3, postStampsReceived: 7 } });
    getMyProgress.mockResolvedValueOnce({ ok: true, data: {
      nextStamp: { name: 'Road Warrior', count: 3, target: 5, progressPct: 60, description: 'Check in on five trips.' },
    } });
    await render(<StampsTab isOwner data={PAGE_1 as any} dataTotal={3} />);
    expect(await screen.findByText('3 in your Passport · 7 received on posts')).toBeTruthy();
    expect(screen.getByTestId('stamps-earned-total')).toHaveTextContent('10');
    expect(screen.getByText('3 stamps')).toBeTruthy();
    expect(screen.getByText('3 of 5 · 2 to go')).toBeTruthy();
    expect(screen.getByRole('progressbar').props.accessibilityValue).toEqual({ min: 0, max: 5, now: 3 });
  });

  it('never substitutes the collection size for an unavailable lifetime count', async () => {
    require('../../services/passportStamps.ts').getPassportStats.mockResolvedValueOnce({
      ok: true, data: { stampsEarned: 0, stampsEarnedUnavailable: true },
    });
    await render(<StampsTab isOwner data={PAGE_1 as any} dataTotal={3} />);
    expect(await screen.findByText('Your lifetime total is unavailable.')).toBeTruthy();
    expect(screen.getByTestId('stamps-earned-total')).toHaveTextContent('Not known');
  });
});

describe('StampsTab — current collection and detail', () => {
  const profile = (name: string) => <StampsTab viewingUserId={name} viewingUsername={name} />;
  const open = () => fireEvent.press(screen.getByLabelText('Most recent stamp: Stamp a'));
  beforeEach(() => {
    mockGetUserStampsByUsername.mockReset();
    mockBlocked.clear();
    mockBlockers.clear();
  });

  it.each(['blocked', 'blocker'])('discards the old collection and detail across a %s change', async direction => {
    const ids = direction === 'blocked' ? mockBlocked : mockBlockers;
    let resolve!: (result: unknown) => void;
    mockGetUserStampsByUsername.mockResolvedValueOnce({ ok: true, data: PAGE_1 })
      .mockReturnValueOnce(new Promise(done => { resolve = done; }));
    await render(profile('traveler'));
    await open();
    expect(screen.getByTestId('detail').props.children).toBe('a Lisbon');
    ids.add('traveler');
    await screen.rerender(profile('traveler'));
    expect(screen.queryByTestId('detail')).toBeNull();
    expect(screen.queryByTestId('grid-count')).toBeNull();
    ids.clear();
    await screen.rerender(profile('traveler'));
    expect(screen.queryByTestId('detail')).toBeNull();
    expect(screen.queryByLabelText('Most recent stamp: Stamp a')).toBeNull();
    await act(async () => resolve({ ok: true, data: PAGE_2 }));
    expect(screen.getByLabelText('Most recent stamp: Stamp c')).toBeTruthy();
    expect(screen.queryByTestId('detail')).toBeNull();
    expect(mockGetUserStampsByUsername.mock.calls).toEqual([['traveler'], ['traveler']]);
  });

  it('ignores an earlier response even after returning to the same profile', async () => {
    let resolve!: (result: unknown) => void;
    mockGetUserStampsByUsername.mockReturnValueOnce(new Promise(done => { resolve = done; }))
      .mockResolvedValueOnce({ ok: true, data: PAGE_1 })
      .mockResolvedValueOnce({ ok: true, data: PAGE_2 });
    await render(profile('first'));
    await screen.rerender(profile('second'));
    await open();
    await screen.rerender(profile('first'));
    await act(async () => resolve({ ok: true, data: PAGE_1 }));
    expect(screen.getByLabelText('Most recent stamp: Stamp c')).toBeTruthy();
    expect(screen.queryByTestId('detail')).toBeNull();
  });

  it.each([{ visibility: 'private' }, { isRevoked: true }])('closes a public detail immediately on %j', async change => {
    const page = (data: typeof PAGE_1) => <StampsTab viewingUsername="traveler" data={data as any} />;
    await render(page(PAGE_1));
    await open();
    expect(screen.getByTestId('detail')).toBeTruthy();
    await screen.rerender(page([{ ...PAGE_1[0], ...change }, PAGE_1[1]]));
    expect(screen.queryByTestId('detail')).toBeNull();
    expect(screen.getByText('1 stamp')).toBeTruthy();
    await screen.rerender(page(PAGE_1));
    expect(screen.queryByTestId('detail')).toBeNull();
  });

  it('tracks owner edits and closes a removed detail without reopening when the stamp returns', async () => {
    const page = (data: typeof PAGE_1) => <StampsTab isOwner data={data as any} />;
    await render(page(PAGE_1));
    await open();
    await screen.rerender(page([{ ...PAGE_1[0], city: 'Porto', visibility: 'private' }]));
    expect(screen.getByTestId('detail').props.children).toBe('a Porto');
    await screen.rerender(page(PAGE_2));
    expect(screen.queryByTestId('detail')).toBeNull();
    await screen.rerender(page(PAGE_1));
    expect(screen.queryByTestId('detail')).toBeNull();
    await open();
    expect(screen.getByTestId('detail').props.children).toBe('a Lisbon');
  });
});

describe('StampsTab — pagination (owner mode, as wired by passport.tsx)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('loads page 1, appends page 2 at the right offset, then stops at total', async () => {
    mockGetMyPassportStamps
      .mockResolvedValueOnce({ ok: true, data: PAGE_1, total: TOTAL })
      .mockResolvedValueOnce({ ok: true, data: PAGE_2, total: TOTAL });

    const loadMoreRef: React.MutableRefObject<(() => void) | null> = { current: null };

    await renderOwnerTab(loadMoreRef);
    await act(async () => {});

    // Owner mode hits the paginated /stamps/me path, not the public one.
    expect(mockGetMyPassportStamps).toHaveBeenCalledTimes(1);
    expect(mockGetUserStampsByUsername).not.toHaveBeenCalled();
    // Page 1 loaded (featured stamp is pulled out of the grid: 2 - 1 = 1).
    expect(screen.getByTestId('grid-count').props.children).toBe(1);
    // Header count uses the server total, not just the loaded page.
    expect(screen.getByText(`${TOTAL} stamps`)).toBeTruthy();

    // Parent scroll view triggers load-more → fetches with offset = loaded count.
    await act(async () => { loadMoreRef.current?.(); });

    expect(mockGetMyPassportStamps).toHaveBeenCalledTimes(2);
    expect(mockGetMyPassportStamps).toHaveBeenLastCalledWith({ offset: PAGE_1.length });
    // All 3 stamps present (3 - 1 featured = 2 in the grid).
    expect(screen.getByTestId('grid-count').props.children).toBe(2);

    // stamps.length === total → further calls are no-ops (sentinel, not heuristics).
    await act(async () => { loadMoreRef.current?.(); });
    expect(mockGetMyPassportStamps).toHaveBeenCalledTimes(2);
  });

  it('shows a loading indicator while a page fetch is in flight', async () => {
    let resolvePage2: (v: unknown) => void = () => {};
    mockGetMyPassportStamps
      .mockResolvedValueOnce({ ok: true, data: PAGE_1, total: TOTAL })
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePage2 = resolve; }));

    const loadMoreRef: React.MutableRefObject<(() => void) | null> = { current: null };

    await renderOwnerTab(loadMoreRef);
    await act(async () => {});

    expect(screen.queryByTestId('stamps-loading-more')).toBeNull();

    await act(async () => { loadMoreRef.current?.(); });
    expect(screen.getByTestId('stamps-loading-more')).toBeTruthy();

    // A second trigger while in flight does not double-fetch.
    await act(async () => { loadMoreRef.current?.(); });
    expect(mockGetMyPassportStamps).toHaveBeenCalledTimes(2);

    await act(async () => { resolvePage2({ ok: true, data: PAGE_2, total: TOTAL }); });
    expect(screen.queryByTestId('stamps-loading-more')).toBeNull();
  });

  it('public-profile mode (viewingUsername) never calls the paginated owner path', async () => {
    mockGetUserStampsByUsername.mockResolvedValue({ ok: true, data: PAGE_1 });

    const loadMoreRef: React.MutableRefObject<(() => void) | null> = { current: null };
    await render(<StampsTab viewingUsername="someone" loadMoreRef={loadMoreRef} />);
    await act(async () => {});

    expect(mockGetUserStampsByUsername).toHaveBeenCalledTimes(1);
    // loadMore is a documented no-op on the public path.
    await act(async () => { loadMoreRef.current?.(); });
    expect(mockGetMyPassportStamps).not.toHaveBeenCalled();
  });
});

describe('passport.tsx wiring — owner Stamps tab stays on the paginated path', () => {
  it('mounts StampsTab in owner mode (isOwner + loadMoreRef, no viewingUsername)', () => {
    // Regression tripwire: a truthy viewingUsername on the owner tab silently
    // reroutes StampsTab to the unpaginated public endpoint and disables
    // infinite scroll. Assert the owner wiring at the source level.
    const src = fs.readFileSync(
      path.join(__dirname, '../../../app/(tabs)/passport.tsx'),
      'utf8',
    );
    const stampsTabJsx = src.match(/<StampsTab[\s\S]*?\/>/g) ?? [];
    expect(stampsTabJsx.length).toBeGreaterThan(0);
    for (const block of stampsTabJsx) {
      expect(block).not.toContain('viewingUsername=');
      expect(block).toContain('isOwner');
      expect(block).toContain('loadMoreRef={stampsLoadMoreRef}');
    }
  });
});

describe('shared stamp page in full view', () => {
  const more = jest.fn();
  const props = {
    visible: true, isOwner: true, stamps: [], onClose: jest.fn(), viewingUserId: 'owner-1',
    page: { data: PAGE_1 as any, dataTotal: TOTAL, onLoadMore: more },
  };
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetMyPassportStamps.mockResolvedValue({ ok: true, data: [], total: 0 });
  });
  const scroll = async (y: number) => {
    await fireEvent.scroll(screen.getByTestId('passport-full-stamps-scroll'), {
      nativeEvent: { contentOffset: { x: 0, y }, layoutMeasurement: { width: 360, height: 500 },
        contentSize: { width: 360, height: 1500 } },
    });
  };
  it('ignores a short measured tail until the last loaded stamp is measured', async () => {
    mockLastRowMeasured = false;
    try {
      await render(<PassportStampsFullView {...props} />);
      await scroll(900);
      expect(more).not.toHaveBeenCalled();
      mockLastRowMeasured = true;
      await screen.rerender(<PassportStampsFullView {...props} page={{ ...props.page }} />);
      await scroll(600);
      expect(more).toHaveBeenCalledTimes(1);
      mockLastRowMeasured = false;
      await screen.rerender(<PassportStampsFullView {...props} page={{ ...props.page }} />);
      await scroll(900);
      expect(more).toHaveBeenCalledTimes(1);
    } finally {
      mockLastRowMeasured = true;
    }
  });
  it('uses the existing page, pages near the end and retains the expanded list across reopen', async () => {
    await render(<PassportStampsFullView {...props} />);
    expect(mockGetMyPassportStamps).not.toHaveBeenCalled();
    expect(screen.getByTestId('grid-count')).toHaveTextContent('1');
    await scroll(599);
    expect(more).not.toHaveBeenCalled();
    await scroll(600);
    expect(more).toHaveBeenCalledTimes(1);
    const page = { ...props.page, data: [...PAGE_1, ...PAGE_2] as any };
    await screen.rerender(<PassportStampsFullView {...props} visible={false} />);
    expect(screen.queryByTestId('grid-count')).toBeNull();
    await screen.rerender(<PassportStampsFullView {...props} page={page} />);
    expect(screen.getByTestId('grid-count')).toHaveTextContent('2');
    expect(screen.queryByRole('button', { name: 'Load more stamps' })).toBeNull();
    await scroll(700);
    expect(more).toHaveBeenCalledTimes(1);
    expect(mockGetMyPassportStamps).not.toHaveBeenCalled();
  });
  it('offers manual continuation for short lists and explicit retry after a failure', async () => {
    await render(<PassportStampsFullView {...props} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Load more stamps' }));
    expect(more).toHaveBeenCalledTimes(1);
    await screen.rerender(<PassportStampsFullView {...props} page={{ ...props.page, dataLoadingMore: true }} />);
    expect(screen.getByTestId('stamps-loading-more')).toBeTruthy();
    await screen.rerender(<PassportStampsFullView {...props} page={{ ...props.page, dataError: 'more' }} />);
    await scroll(700);
    expect(more).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Retry loading more stamps' }));
    expect(more).toHaveBeenCalledTimes(2);
  });
  it('never passes the owner page to a public profile', async () => {
    mockGetUserStampsByUsername.mockResolvedValueOnce({ ok: true, data: [] });
    await render(<PassportStampsFullView {...props} isOwner={false} viewingUsername="guest" />);
    await scroll(700);
    expect(mockGetUserStampsByUsername).toHaveBeenCalledWith('guest');
    expect(screen.getByTestId('grid-count')).toHaveTextContent('0');
    expect(more).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Load more stamps' })).toBeNull();
  });
});
