/**
 * Passport screen — the owner's Travel Highlights strip is told when the
 * owner's own Highlights could not be read (lane highlights, 2026-10-03).
 *
 * `useHighlightRingState` reports a failed read as `unreadable`; the screen
 * used to drop that and hand the strip `[]`, which drew "Share travel moments
 * as highlights" over Highlights the owner had posted. This pins the WIRING:
 * the strip receives `unreadable`, and its retry asks the hook again
 * (a non-zero refreshKey busts the hook's cache).
 *
 * Run with: pnpm test:component
 */

import React from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { render, act, fireEvent, screen } from '@testing-library/react-native';
import PassportScreen from '../passport.tsx';
import { makePassportMock, MINIMAL_OWN_PROFILE } from '../../../src/components/__tests__/testUtils.ts';
import { coverablePage } from '../../../src/__fixtures__/coverablePage.tsx';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — requires native camera permissions modules.
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn().mockResolvedValue({ granted: false }),
  launchImageLibraryAsync:             jest.fn().mockResolvedValue({ canceled: true }),
  MediaTypeOptions:                    { Images: 'Images' },
}));

// NOTE: intentionally exhaustive — calls Supabase and the full network stack.
jest.mock('../../../src/hooks/usePassport', () => ({
  usePassport: jest.fn(),
  isProfileStaleSince: jest.fn(() => false),
  markProfileStale: jest.fn(),
}));

// NOTE: intentionally exhaustive — drives pointer-events on the compact bar.
jest.mock('../../../src/hooks/useCollapsingHeader', () => ({
  useCollapsingHeader: jest.fn(),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/posts', () => ({
  getPendingPosts: jest.fn().mockResolvedValue({ ok: true, data: [] }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/rentABuddy', () => ({
  getMyBuddyProfile: jest.fn().mockResolvedValue({ ok: false }),
}));
// NOTE: intentionally exhaustive — imports Supabase; requireActual OOMs.
jest.mock('../../../src/services/profile', () => ({
  uploadAvatar: jest.fn().mockResolvedValue({ ok: false }),
  uploadCover:  jest.fn().mockResolvedValue({ ok: false }),
}));
// NOTE: intentionally exhaustive — imports Supabase; requireActual OOMs.
jest.mock('../../../src/services/trips', () => ({
  listMyTrips: jest.fn().mockResolvedValue([]),
}));

// NOTE: intentionally exhaustive — accesses native scroll metrics.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => jest.fn(),
  NavBarFiller:           () => null,
}));
// NOTE: intentionally exhaustive — references network services.
jest.mock('../../../src/hooks/usePostcardActions', () => ({
  usePostcardActions: () => ({ onDelete: jest.fn(), onEdit: jest.fn() }),
}));
// NOTE: intentionally exhaustive — accesses native Share API.
jest.mock('../../../src/hooks/usePassportShare', () => ({
  usePassportShare: () => ({
    cardRef: { current: null },
    share:   jest.fn(),
    sharing: false,
  }),
}));
// NOTE: intentionally exhaustive — calls Supabase realtime subscriptions.
const mockRingState = jest.fn();
jest.mock('../../../src/hooks/useHighlightRingState', () => ({
  useHighlightRingState:    (...a: unknown[]) => mockRingState(...a),
  invalidateHighlightCache: jest.fn(),
}));
// NOTE: intentionally exhaustive — calls backend timing APIs.
jest.mock('../../../src/hooks/useScreenTiming', () => ({
  useScreenTiming: () => ({ markFirstContent: jest.fn(), epoch: 0 }),
}));

// NOTE: intentionally exhaustive — imports Supabase + native-incompatible modules.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: 'user-test-1', isAuthed: true, signOut: jest.fn() }),
}));

const mockRefreshAvailability = jest.fn().mockResolvedValue(undefined);

// NOTE: intentionally exhaustive — initialises Zustand at module level.
jest.mock('../../../src/context/AvailabilityStore', () => ({
  useAvailabilityStore: () => ({
    availability: { openToMeet: false, trips: [] },
    quickStatus:  null,
    refresh:      (...args: unknown[]) => mockRefreshAvailability(...args),
  }),
}));

// NOTE: intentionally exhaustive — re-exports from context files pulling Zustand.
jest.mock('../../../src/lib/availabilityChip', () => ({
  resolveAvailabilityChip: () => null,
}));

// NOTE: intentionally exhaustive — transitively imports RN components.
let mockSections = ['identity', 'highlights'];
jest.mock('../../../src/components/passport/passportSections', () => ({
  resolveSectionOrder:   () => mockSections,
  resolveHiddenSections: () => new Set(),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/passportTabs', () => ({
  ...jest.requireActual('../../../src/components/passport/passportTabs'),
  resolveTabOrder: () => ['postcards'],
  TAB_LABELS: { postcards: 'Postcards' },
}));

// NOTE: intentionally exhaustive — uses native Date operations.
jest.mock('../../../src/utils/destinationGrouping', () => ({
  groupByDestination: () => [],
}));

const Null = () => null;

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/NotificationBell', () => ({ NotificationBell: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/HighlightViewer', () => ({ HighlightViewer: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/HighlightComposer', () => ({ HighlightComposer: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PostcardComposer', () => ({ PostcardComposer: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/MemoriesTab', () => ({ MemoriesTab: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/TripsTab', () => ({ TripsTab: Null }));
// NOTE: intentional stub — records when the page asks for this sheet.
const mockSuggested = jest.fn();
jest.mock('../../../src/components/SuggestedMemoryModal', () => ({ SuggestedMemoryModal: (p: { visible: boolean }) => { mockSuggested(p.visible); return null; } }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ProfileCompletionCard', () => ({ ProfileCompletionCard: Null }));
// NOTE: intentional stub — what the page hands to the picture that is shared is recorded.
const mockShareCard = jest.fn();
jest.mock('../../../src/components/PassportShareCard', () => ({ PassportShareCard: (p: Record<string, unknown>) => { mockShareCard(p); return null; } }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PostcardsTab', () => ({ PostcardsTab: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/StampsTab', () => ({ StampsTab: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/MapTab', () => ({ MapTab: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/create/CreateHubSheet', () => ({ CreateHubSheet: Null }));
// NOTE: intentional stub — not under test here; real card pulls SVG + native image.
jest.mock('../../../src/components/passport/PassportIdentityCard', () => ({ PassportIdentityCard: Null, PassportStatsRow: Null }));
// NOTE: intentional stub — records what the page gives the owner's menu.
const mockMenu = jest.fn();
jest.mock('../../../src/components/passport/PassportOwnerMenuSheet', () => ({ PassportOwnerMenuSheet: (p: Record<string, unknown>) => { mockMenu(p); return null; } }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportDivider', () => ({ PassportDivider: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportStampCollection', () => ({ PassportStampCollection: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportStampsFullView', () => ({ PassportStampsFullView: Null }));
// NOTE: intentional stub — not under test here.
const mockStripProps = jest.fn();
jest.mock('../../../src/components/passport/PassportHighlightsStrip', () => ({
  PassportHighlightsStrip: (p: Record<string, unknown>) => { mockStripProps(p); return null; },
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportAboutSection', () => ({ PassportAboutSection: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportSectionReorderSheet', () => ({ PassportSectionReorderSheet: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportTabReorderSheet', () => ({ PassportTabReorderSheet: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/TrustScoreInfoSheet', () => ({ TrustScoreInfoSheet: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportTravelInfoSection', () => ({ PassportTravelInfoSection: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/compass/CompassStatusCard', () => ({ CompassStatusCard: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/compass/CompassPassportSuggestions', () => ({ CompassPassportSuggestions: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/DestinationsTab', () => ({ DestinationsTab: Null }));
// NOTE: intentional stub — not under test here; real AppHeader uses reanimated.
jest.mock('../../../src/components/ui/AppHeader', () => ({ AppHeader: Null }));

const { usePassport }         = require('../../../src/hooks/usePassport.ts');
const { useCollapsingHeader } = require('../../../src/hooks/useCollapsingHeader.ts');
const mockUsePassport         = usePassport as jest.Mock;
const mockUseCollapsingHeader = useCollapsingHeader as jest.Mock;

const mockLastLoadedAt: { current: number } = { current: 0 };

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Passport screen — own Highlights unreadable', () => {
  beforeEach(() => {
    jest.clearAllMocks(); mockSections = ['identity', 'highlights'];
    mockRefreshAvailability.mockResolvedValue(undefined);
    mockUsePassport.mockReturnValue(makePassportMock({ profile: MINIMAL_OWN_PROFILE, reload: jest.fn(), lastLoadedAt: mockLastLoadedAt }));
    mockUseCollapsingHeader.mockReturnValue({ largeHeaderStyle: {}, compactBarStyle: {}, compactBarInteractive: false });
  });
  afterEach(async () => { await act(async () => {}); });

  it('hands the strip `unreadable`, and its retry asks the ring hook again', async () => {
    mockRingState.mockReturnValue({ hasActive: false, allViewed: false, highlights: [], unreadable: true });
    await render(<PassportScreen />);
    await act(async () => {});
    const last = mockStripProps.mock.calls[mockStripProps.mock.calls.length - 1]?.[0] as any;
    expect(last).toBeTruthy();
    expect(last.unreadable).toBe(true);
    expect(typeof last.onRetry).toBe('function');
    const keysBefore = mockRingState.mock.calls.map((c) => c[1]);
    expect(Math.max(...keysBefore)).toBe(0);
    await act(async () => { last.onRetry(); });
    const keysAfter = mockRingState.mock.calls.map((c) => c[1]);
    expect(Math.max(...keysAfter)).toBe(1);
  });

  it('leaves the number of stamps out of the shared picture while it is not known, and says none only when that was read', async () => {
    mockRingState.mockReturnValue({ hasActive: false, allViewed: false, highlights: [], unreadable: false });
    const picture = async (over: Record<string, unknown>) => {
      mockUsePassport.mockReturnValue({ ...makePassportMock({ profile: MINIMAL_OWN_PROFILE, reload: jest.fn(), lastLoadedAt: mockLastLoadedAt }), ...over });
      const view = await render(<PassportScreen />);
      await act(async () => {});
      const { stampCount } = mockShareCard.mock.calls[mockShareCard.mock.calls.length - 1]?.[0] as { stampCount: number | null };
      await view.unmount();
      return stampCount;
    };
    const busy = { postcards: false, memories: false, stamps: true };
    const ready = { ...busy, stamps: false };
    expect(await picture({ stamps: [], sectionLoading: busy })).toBeNull();
    expect(await picture({ stamps: [], sectionLoading: ready, stampsError: 'initial' })).toBeNull();
    expect(await picture({ stamps: [], sectionLoading: ready, stampsError: null })).toBe(0);
    expect(await picture({ stamps: [{ id: 's1', locked: false }, { id: 's2', locked: true }], sectionLoading: busy })).toBe(1);
  });

  it('asks about a suggested memory only while the Passport is in front, and once', async () => {
    mockRingState.mockReturnValue({ hasActive: false, allViewed: false, highlights: [], unreadable: false });
    mockUsePassport.mockReturnValue({ ...makePassportMock({ profile: MINIMAL_OWN_PROFILE, reload: jest.fn(), lastLoadedAt: mockLastLoadedAt }), suggestions: [{ id: 'memory-1' }] });
    const { Page, front } = coverablePage(false);
    await render(<Page><PassportScreen /></Page>);
    await act(async () => {});
    const asked = () => mockSuggested.mock.calls[mockSuggested.mock.calls.length - 1]?.[0];
    expect(asked()).toBe(false);
    await act(async () => { front(true); });
    expect(asked()).toBe(true);
  });

  it('"Preview Public Profile" opens the profile, and says what is missing while there is no username', async () => {
    mockRingState.mockReturnValue({ hasActive: false, allViewed: false, highlights: [], unreadable: false });
    const push = jest.spyOn(router, 'push').mockImplementation(() => {});
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const preview = async (username: string | null) => {
      mockUsePassport.mockReturnValue(makePassportMock({ profile: { ...MINIMAL_OWN_PROFILE, username }, reload: jest.fn(), lastLoadedAt: mockLastLoadedAt }));
      const view = await render(<PassportScreen />);
      await act(async () => {});
      await act(async () => { mockMenu.mock.calls[mockMenu.mock.calls.length - 1]?.[0].onViewAsPublic(); });
      await view.unmount();
    };
    await preview('testuser');
    expect(push).toHaveBeenLastCalledWith('/u/testuser');
    expect(alert).not.toHaveBeenCalled();
    await preview(null);
    expect(push).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledTimes(1);
    const choose = alert.mock.calls[0][2]?.find((b) => b.text === 'Choose a username');
    choose?.onPress?.();
    expect(push).toHaveBeenLastCalledWith('/profile/edit/identity');
    push.mockRestore(); alert.mockRestore();
  });

  it('shows a finished identity check on the Passport, and says no more than what was checked', async () => {
    mockRingState.mockReturnValue({ hasActive: false, allViewed: false, highlights: [], unreadable: false });
    mockSections = ['dossier'];
    const rows = async (over: Record<string, unknown>) => {
      mockUsePassport.mockReturnValue(makePassportMock({ profile: { ...MINIMAL_OWN_PROFILE, ...over } as typeof MINIMAL_OWN_PROFILE, reload: jest.fn(), lastLoadedAt: mockLastLoadedAt }));
      const view = await render(<PassportScreen />);
      await act(async () => {});
      await fireEvent.press(screen.getByRole('button', { name: 'About & travel details' }));
      expect(screen.getByText('Basic Verified')).toBeTruthy();
      const said = { verified: screen.queryAllByText('Verified').length, both: !!screen.queryByText('ID & selfie verified'), id: !!screen.queryByText('ID verified') };
      await view.unmount();
      return said;
    };
    expect(await rows({ verificationLevel: 'id_verified' })).toEqual({ verified: 1, both: false, id: true });
    expect(await rows({ verificationLevel: 'id_selfie_verified' })).toEqual({ verified: 1, both: true, id: false });
    // These levels are given by hand. They do not say that an ID or a selfie was checked, unless the dates do.
    expect(await rows({ verificationLevel: 'basic_verified' })).toEqual({ verified: 1, both: false, id: false });
    expect(await rows({ verificationLevel: 'trusted_traveler', idVerifiedAt: '2026-01-01', selfieVerifiedAt: '2026-01-01' })).toEqual({ verified: 2, both: true, id: false });
    expect(await rows({ verificationLevel: 'none', idVerifiedAt: '2026-01-01' })).toEqual({ verified: 0, both: false, id: false }); // taken away: the date stays
  });

  it('a readable empty read is not unreadable', async () => {
    mockRingState.mockReturnValue({ hasActive: false, allViewed: false, highlights: [], unreadable: false });
    await render(<PassportScreen />);
    await act(async () => {});
    const last = mockStripProps.mock.calls[mockStripProps.mock.calls.length - 1]?.[0] as any;
    expect(last.unreadable).toBe(false);
  });
});
