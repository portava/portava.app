import { PassportDisclosure } from '../../src/components/passport/PassportDisclosure.tsx';
import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { View, Text, ScrollView, Pressable, ActivityIndicator, StyleSheet, Alert, RefreshControl, Platform, type FlatList } from 'react-native';
import Animated from 'react-native-reanimated';
import { useCollapsingHeader } from '../../src/hooks/useCollapsingHeader';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { useLayoverAwareBottomInset } from '../../src/hooks/useBottomInset';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowUpRight, Clock, CloudOff, Stamp as StampIcon, Users } from 'lucide-react-native';
import { PortavaShareIcon } from '../../src/components/icons/PortavaShareIcon';
import { getPendingPosts } from '../../src/services/posts'; import { canceledPostsLine, decisionNeeded, phoneCannotTellExit } from '../../src/lib/postsWaitingForAuthor';
import { FEED_FOCUS_TTL_MS } from '../../src/hooks/usePosts';
import { usePassport, isProfileStaleSince } from '../../src/hooks/usePassport';
import { usePostcardActions } from '../../src/hooks/usePostcardActions';
import { NotificationBell } from '../../src/components/NotificationBell';
import { usePassportShare } from '../../src/hooks/usePassportShare';
import { useHighlightRingState, invalidateHighlightCache } from '../../src/hooks/useHighlightRingState';
import { HighlightViewer } from '../../src/components/HighlightViewer';
import { HighlightComposer } from '../../src/components/HighlightComposer';
import { PostcardComposer } from '../../src/components/PostcardComposer';
import { MemoriesTab } from '../../src/components/MemoriesTab';
import { TripsTab } from '../../src/components/TripsTab';
import { SuggestedMemoryModal } from '../../src/components/SuggestedMemoryModal'; import { useOnScreen } from '../../src/hooks/useIsOnScreen';
import type { PassportMemory, PassportStats } from '../../src/services/passportStamps';
import { useSession } from '../../src/context/SessionContext'; import { readingAgain, type AskedAgain } from '../../src/services/ownPassportAsk.ts';
import { listMyTrips } from '../../src/services/trips';
import { PassportOwnerMenuSheet } from '../../src/components/passport/PassportOwnerMenuSheet';
import { CreateHubSheet } from '../../src/components/create/CreateHubSheet';
import { ProfileCompletionCard } from '../../src/components/ProfileCompletionCard';
import { PassportShareCard } from '../../src/components/PassportShareCard';
import { PostcardsTab } from '../../src/components/PostcardsTab';
import { StampsTab } from '../../src/components/StampsTab';
import type { OwnProfile, PassportPostcard } from '../../src/types/models';
import type { TripRow } from '../../src/services/trips';
import { avatar, color, dot } from '../../src/theme/tokens';
import { CompassStatusCard } from '../../src/components/compass/CompassStatusCard';
import { CompassPassportSuggestions } from '../../src/components/compass/CompassPassportSuggestions';
import { getMyBuddyProfile, type BuddyProfile } from '../../src/services/rentABuddy';
import type { VerificationLevelStatus } from '../../src/components/VerificationLevelsRail'; import { checkedIdentity } from '../../src/lib/verification.ts';
import { PassportScrollView } from '../../src/components/passport/PassportScrollView.tsx';
// ── New passport design components ──────────────────────────────────────────
import { PassportIdentityCard, PassportStatsRow } from '../../src/components/passport/PassportIdentityCard';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { PassportCover, PASSPORT_COVER as COVER, COVER_LAP } from '../../src/components/passport/PassportCover.tsx';
import { PassportWaitingPage } from '../../src/components/passport/PassportWaitingPage.tsx';
import { TicketShape } from '../../src/components/ui/Ticket.tsx'; import { DarkTop } from '../../src/components/ui/DarkPage.tsx';
import { PassportStampCollection } from '../../src/components/passport/PassportStampCollection';
import { PassportStory } from '../../src/components/passport/PassportStory.tsx'; import { PassportEmpty } from '../../src/components/passport/PassportEmpty.tsx';
import { PassportTravelerWords } from '../../src/components/passport/PassportTravelerWords.tsx';
import { buildTravelStory } from '../../src/components/passport/travelStory.ts';
import { useTripWindowClock } from '../../src/hooks/useTripWindowClock.ts';
import { PassportStampsFullView } from '../../src/components/passport/PassportStampsFullView';
import { PassportHighlightsStrip } from '../../src/components/passport/PassportHighlightsStrip';
import { PassportAboutSection } from '../../src/components/passport/PassportAboutSection';
import { PassportSafetySection } from '../../src/components/passport/PassportSafetySection';
import { PassportTravelInfoSection } from '../../src/components/passport/PassportTravelInfoSection';
import { PassportQuickLinks } from '../../src/components/passport/PassportQuickLinks.tsx';
import { PassportHomePreviews } from '../../src/components/passport/PassportHomePreviews.tsx';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { PassportSectionReorderSheet } from '../../src/components/passport/PassportSectionReorderSheet';
import { resolveSectionOrder, resolveHiddenSections, type PassportSectionKey } from '../../src/components/passport/passportSections';
import { PassportTabReorderSheet } from '../../src/components/passport/PassportTabReorderSheet';
import { TrustScoreInfoSheet } from '../../src/components/passport/TrustScoreInfoSheet';
import { CANONICAL_TAB_ORDER, resolveTabOrder, type PassportTabKey, TAB_LABELS } from '../../src/components/passport/passportTabs';
import { MapTab } from '../../src/components/MapTab';
import { DestinationsTab } from '../../src/components/passport/DestinationsTab';
import { groupByDestination } from '../../src/utils/destinationGrouping';
import { useAvailabilityStore } from '../../src/context/AvailabilityStore';
import { usePassportProjection } from '../../src/hooks/usePassportProjection.ts';
import { myWorldHref, openAvailabilityEditor } from '../../src/features/passport/passportNav.ts'; import { mayLogOut } from '../../src/features/trips/crew/ownShares.ts';
import { usePassportViewedTelemetry } from '../../src/features/passport/usePassportViewedTelemetry.ts';
import { closeThenRun } from '../../src/lib/deferredNavigate.ts';
import { useScreenTiming } from '../../src/hooks/useScreenTiming';

export default function PassportScreen() {
  // A retained tab must retire its open sheets, page callbacks and local
  // selection before the next account can render.
  const { userId } = useSession();
  return <ViewerPassport key={userId ?? 'signed-out'} />;
}

function ViewerPassport() {
  const { profile, postcards, postcardsUnreadable, stamps, stampsNew, memories, memoriesUnreadable, suggestions, loading, sectionLoading, error, notRefreshed, reading, stampsTotal, loadingMoreStamps, stampsError, loadMoreStamps, updateStamp, reload, lastLoadedAt } = usePassport();
  const { markFirstContent, epoch } = useScreenTiming('Passport');
  const { userId: ownUserId, signOut } = useSession(); const [asked, setAsked] = useState<AskedAgain | null>(null); const readAgain = () => { setAsked({ profile, postcards, memories }); reload(); }; // "Try again" inside the open page
  // Deep links (e.g. the stamp-earned toast) can request a specific tab via
  // ?tab=stamps. Consume each request once, including on a mounted tab.
  // Legacy trips links refer to the existing plans section.
  const { tab: deepLinkTab, layoverPostcard: layoverPostcardRaw } = useLocalSearchParams<{ tab?: string; layoverPostcard?: string }>(); const [layoverPostcardId, setLayoverPostcardId] = useState<string | null>(null); useEffect(() => { const id = layoverPostcardParam(layoverPostcardRaw); if (id) setLayoverPostcardId(id); }, [layoverPostcardRaw]); // census-layover L275 / LP-2: the layover screen hands its COMPLETED layover's id here; Passport owns the composer
  const initialTab: PassportTabKey =
    CANONICAL_TAB_ORDER.find(key => key === (deepLinkTab === 'trips' ? 'plans' : deepLinkTab)) ?? 'postcards';
  const [tab, setTab] = useState<PassportTabKey>(initialTab);
  useEffect(() => {
    if (deepLinkTab == null) return;
    if (deepLinkTab === 'trips' || deepLinkTab === initialTab) setTab(initialTab);
    router.setParams({ tab: undefined });
  }, [deepLinkTab, initialTab]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [tripsLoaded, setTripsLoaded] = useState(false); const [tripsError, setTripsError] = useState(false);
  const [stampsViewOpen, setStampsViewOpen] = useState(false);
  const [reorderOpen, setReorderOpen] = useState(false);
  const [layoutOverride, setLayoutOverride] = useState<{
    source: typeof profile; order: PassportSectionKey[]; hidden: PassportSectionKey[];
  } | null>(null);
  useEffect(() => {
    setReorderOpen(false);
    setLayoutOverride(null);
  }, [ownUserId]);
  const [tabReorderOpen, setTabReorderOpen] = useState(false);
  const [tabOrderOverride, setTabOrderOverride] = useState<PassportTabKey[] | null>(null);
  const insets = useSafeAreaInsets();

  // Suggestion modal — show the first pending suggestion once per session, and only while this page is in front: it would come up over another one
  const [activeSuggestion, setActiveSuggestion] = useState<PassportMemory | null>(null);
  const suggestionShownRef = React.useRef(false); const inFront = useOnScreen();
  React.useEffect(() => {
    if (inFront && !suggestionShownRef.current && suggestions.length > 0) {
      suggestionShownRef.current = true;
      setActiveSuggestion(suggestions[0]);
    }
  }, [suggestions, inFront]);

  // Highlight ring state
  const [highlightRefreshKey, setHighlightRefreshKey] = useState(0);
  const ownRingState = useHighlightRingState(ownUserId, highlightRefreshKey);
  const hasOwnHighlights = ownRingState?.hasActive ?? false;
  const allOwnHighlightsViewed = ownRingState?.allViewed ?? false;
  const [highlightViewerOpen, setHighlightViewerOpen] = useState(false);
  const [highlightViewerIndex, setHighlightViewerIndex] = useState(0);
  const [highlightComposerOpen, setHighlightComposerOpen] = useState(false);
  const [postcardComposerOpen, setPostcardComposerOpen] = useState(false);
  const composerFromViewer = useRef(false);

  const handleOwnRingPress = useCallback(() => {
    if (hasOwnHighlights) { setHighlightViewerIndex(0); setHighlightViewerOpen(true); }
    else setHighlightComposerOpen(true);
  }, [hasOwnHighlights]);

  const openHighlightComposer = useCallback(() => {
    composerFromViewer.current = false;
    setHighlightComposerOpen(true);
  }, []);

  const handleAddHighlightFromViewer = useCallback(() => {
    composerFromViewer.current = true;
    closeThenRun(() => setHighlightViewerOpen(false), () => setHighlightComposerOpen(true));
  }, []);

  const handleHighlightSuccess = useCallback(() => {
    if (ownUserId) invalidateHighlightCache(ownUserId);
    setHighlightRefreshKey((k) => k + 1);
    // iOS shows no sheet that comes while another one leaves.
    closeThenRun(() => setHighlightComposerOpen(false), composerFromViewer.current ? () => setHighlightViewerOpen(true) : undefined);
    composerFromViewer.current = false;
  }, [ownUserId]);

  const handleHighlightDeleted = useCallback(() => {
    setHighlightRefreshKey((k) => k + 1);
  }, []);

  const [localPostcards, setLocalPostcards] = useState<PassportPostcard[]>([]);
  React.useEffect(() => { setLocalPostcards(postcards); }, [postcards]);

  // Trips load once on mount (per signed-in owner). They used to load only when
  // the Plans or Destinations tab opened, so "Before you go" in the dossier
  // stayed empty until then; and a failed read was swallowed into "No trips
  // shown yet". A failure is now `tripsError`, which the Plans tab shows.
  const loadTrips = useCallback(() => {
    setTripsError(false); setTripsLoaded(false);
    listMyTrips().then(setTrips).catch(() => setTripsError(true)).finally(() => setTripsLoaded(true));
  }, []);
  React.useEffect(() => { if (ownUserId) loadTrips(); }, [ownUserId, loadTrips]);

  const actions = usePostcardActions(setLocalPostcards);

  // Settings hub routes — the old PassportSettingsSheet sections map to hub sub-pages.
  const openSettings = useCallback((section: 'profile' | 'passport' | 'preferences' | 'safety' = 'profile') => {
    const route =
      section === 'passport' ? '/profile/edit/privacy'
      : section === 'preferences' ? '/profile/edit/about'
      : section === 'safety' ? '/profile/edit/safety'
      : '/profile/edit/identity';
    router.push(route as any);
  }, []);

  const handleEditProfile = useCallback(() => { router.push('/profile/edit' as any); }, []);
  const handleViewAsPublic = useCallback(() => {
    const username = profile?.username;
    if (username) router.push(`/u/${username}` as any); else Alert.alert('No public profile yet', 'Your public profile opens by your username. Choose one first.', [{ text: 'Not now', style: 'cancel' }, { text: 'Choose a username', onPress: () => openSettings('profile') }]);
  }, [profile, openSettings]);

  // ── MUST be called before any early return ───────────────────────────────
  // Hooks called after a conditional return violate React's Rules of Hooks:
  // on the first render (loading) the hook is skipped, on the second render it
  // runs — React throws "Rendered more hooks than during the previous render"
  // and the page goes blank. profile is null while loading; the hook accepts
  // a null username safely.
  // Perf timing: fire on every focus cycle when profile is loaded.
  // epoch increments on each focus so warm opens fire even without data changes.
  useEffect(() => {
    if (profile) markFirstContent();
  }, [epoch, !!profile]); // eslint-disable-line react-hooks/exhaustive-deps

  const { cardRef, prints, share, sharing, error: shareError } = usePassportShare(profile?.username ?? null);
  const sharePassport = () => {
    if (sharing) return;
    if (!profile?.username) return handleViewAsPublic();
    // The QR screen also offers copy link where the native share sheet isn't available.
    if (Platform.OS === 'web') router.push('/passport/share' as never);
    else void share();
  };
  useEffect(() => {
    if (shareError) Alert.alert('Could not share passport', shareError, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Show QR code', onPress: () => router.push('/passport/share' as never) },
    ]);
  }, [shareError]);

  if (loading) {
    return (
      <View style={s.root}>
        <PassportCover {...COVER} header={<AppHeader variant="primary" onPhoto title="Passport" />} overlap={COVER_LAP} />
        <PassportWaitingPage />
      </View>
    );
  }

  if (error || !profile) {
    return (
      <View style={s.root}><ScrollView
        style={s.root}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + 110 }}
      >
        <PassportCover {...COVER} header={<AppHeader variant="primary" onPhoto title="Passport" />} overlap={COVER_LAP} />
        <View style={[s.lapped, s.entry]}>
          <View style={s.entryMark}>
            <TicketShape width={86} height={64} tilted />
            <View style={s.entryIcon}>{error ? <CloudOff size={32} strokeWidth={2} color={brand.ink} /> : <StampIcon size={32} strokeWidth={2} color={brand.ink} />}</View>
          </View>
          <Text style={s.entryTitle} accessibilityRole="header">
            {error ? 'Could not load your passport' : 'Sign in to view your passport'}
          </Text>
          <Text style={s.entryBody}>
            {error ? 'Check your connection and try again.' : 'Find your stamps, postcards and travel memories in one place.'}
          </Text>
          <Pressable
            style={({ pressed }) => [s.entryButton, pressed && s.pressed]}
            onPress={error ? reload : () => router.push('/(auth)/sign-in')} disabled={!!error && !!reading}
            accessibilityLabel={error ? 'Retry' : 'Sign in'} accessibilityState={{ busy: !!error && !!reading, disabled: !!error && !!reading }} {...webState({ busy: !!error && !!reading })}
            accessibilityRole="button"
          >
            {error && reading ? <ActivityIndicator color={brand.ink} /> : <Text style={s.entryButtonText}>{error ? 'Retry' : 'Sign in'}</Text>}
          </Pressable>
        </View>
      </ScrollView><DarkTop /></View>
    );
  }

  const verifiedStamps = (stamps ?? []).filter((s) => !s.locked).length;

  // Compute verification levels for SafetySection
  const lvl = profile.verificationLevel ?? 'none';
  const verificationLevels: VerificationLevelStatus = {
    identity: checkedIdentity(profile), basicVerified: ['id_verified', 'id_selfie_verified', 'basic_verified', 'trusted_traveler', 'host_verified', 'buddy_verified'].includes(lvl),
    trustedTraveler:['trusted_traveler', 'host_verified', 'buddy_verified'].includes(lvl),
    hostVerified:   !!profile.hostVerifiedAt,
    buddyVerified:  !!profile.buddyVerifiedAt,
  };
  const noSafetyFlags = (profile.safetyFlagsCount ?? 0) === 0;

  // Hidden sections: derive the effective (visible) section order for the owner
  // by filtering out any sections the owner has toggled off. Position in the
  // ordering is preserved so sections reappear in the right place when un-hidden.
  // Use the acknowledged edit only until the profile refresh replaces its source.
  const layout = layoutOverride?.source === profile && profile.id === ownUserId ? layoutOverride : null;
  const _rawSectionOrder = layout?.order ?? resolveSectionOrder(profile.passportSectionOrder);
  const _hiddenSet = resolveHiddenSections(layout?.hidden ?? profile.passportHiddenSections);
  const effectiveSectionOrder = _hiddenSet.size > 0
    ? _rawSectionOrder.filter((k) => !_hiddenSet.has(k))
    : _rawSectionOrder;

  return (
    <View style={s.root}>
      <PassportContent
        profile={profile}
        postcards={localPostcards}
        sectionLoading={sectionLoading}
        stamps={stamps}
        stampsNew={stampsNew}
        onStampUpdated={updateStamp}
        memories={memories}
        memoriesUnreadable={memoriesUnreadable} postcardsUnreadable={postcardsUnreadable} notRefreshed={notRefreshed} reading={reading} postcardsAsked={readingAgain(asked, 'postcards', postcards, postcardsUnreadable)} memoriesAsked={readingAgain(asked, 'memories', memories, memoriesUnreadable)} onReadAgain={readAgain}
        trips={trips}
        tripsLoaded={tripsLoaded} tripsError={tripsError} onRetryTrips={loadTrips}
        tab={tab}
        setTab={setTab}
        menuOpen={menuOpen}
        setMenuOpen={setMenuOpen}
        openSettings={openSettings}
        actions={actions}
        handleEditProfile={handleEditProfile}
        handleViewAsPublic={handleViewAsPublic}
        reload={reload}
        stampsTotal={stampsTotal}
        loadingMoreStamps={loadingMoreStamps}
        stampsError={stampsError}
        loadMoreStamps={loadMoreStamps}
        lastLoadedAt={lastLoadedAt}
        insets={insets}
        hasHighlights={hasOwnHighlights}
        allHighlightsViewed={allOwnHighlightsViewed}
        highlights={ownRingState?.highlights ?? []} highlightsUnreadable={ownRingState?.unreadable === true} onRetryHighlights={() => setHighlightRefreshKey((k) => k + 1)}
        onHighlightRingPress={handleOwnRingPress}
        onDirectAddHighlight={openHighlightComposer}
        onHighlightBubblePress={(i) => { setHighlightViewerIndex(i); setHighlightViewerOpen(true); }}
        onAddPostcard={() => setPostcardComposerOpen(true)}
        stampsViewOpen={stampsViewOpen}
        setStampsViewOpen={setStampsViewOpen}
        verificationLevels={verificationLevels}
        noSafetyFlags={noSafetyFlags}
        cardRef={cardRef}
        prints={prints}
        share={sharePassport}
        sharing={sharing}
        sectionOrder={effectiveSectionOrder}
        onArrangeSections={() => setReorderOpen(true)}
        tabOrder={tabOrderOverride ?? resolveTabOrder(profile.passportTabOrder)}
        onArrangeTabs={() => setTabReorderOpen(true)}
        onSignOut={async () => {
          try {
            if (!(await mayLogOut())) return; await signOut();
            router.replace('/(auth)/sign-in');
          } catch {
            Alert.alert('Sign out failed', 'Could not sign you out. Please try again.');
          }
        }}
      />

      {/* ── Modals ── */}
      <HighlightViewer
        visible={highlightViewerOpen}
        highlights={ownRingState?.highlights ?? []}
        startIndex={highlightViewerIndex}
        currentUserId={ownUserId ?? undefined}
        onClose={() => setHighlightViewerOpen(false)}
        onAddHighlight={handleAddHighlightFromViewer}
        onDeleted={handleHighlightDeleted}
      />
      <HighlightComposer
        visible={highlightComposerOpen}
        onClose={() => setHighlightComposerOpen(false)}
        onSuccess={handleHighlightSuccess}
      />
      <PostcardComposer
        visible={postcardComposerOpen}
        onClose={() => setPostcardComposerOpen(false)}
        onSuccess={() => { setPostcardComposerOpen(false); reload(); }}
      />{layoverPostcardId ? <PostcardComposer key={layoverPostcardId} visible layover={{ sessionId: layoverPostcardId, city: null }} onClose={() => { setLayoverPostcardId(null); router.setParams?.({ layoverPostcard: undefined }); }} onSuccess={() => { setLayoverPostcardId(null); router.setParams?.({ layoverPostcard: undefined }); reload(); }} /> : null}{/* census-layover L275 / LP-2 — a postcard of the layover whose id the route carried; the server decides the place and refuses anyone else's or an unfinished layover */}
      <PassportSectionReorderSheet
        visible={reorderOpen && profile.id === ownUserId}
        initialOrder={_rawSectionOrder}
        initialHidden={layout?.hidden ?? profile.passportHiddenSections}
        onClose={() => setReorderOpen(false)}
        onSaved={(order, hidden) => {
          setLayoutOverride({ source: profile, order, hidden });
          reload();
        }}
      />
      <PassportTabReorderSheet
        visible={tabReorderOpen}
        initialOrder={tabOrderOverride ?? profile.passportTabOrder}
        onClose={() => setTabReorderOpen(false)}
        onSaved={(order) => { setTabOrderOverride(order); }}
      />
      <SuggestedMemoryModal
        suggestion={activeSuggestion}
        visible={activeSuggestion !== null}
        onClose={() => setActiveSuggestion(null)}
        onAccepted={(_id) => { setActiveSuggestion(null); reload(); }}
        onDismissed={(_id) => { setActiveSuggestion(null); }}
      />
    </View>
  );
}

// ─── PassportContent ──────────────────────────────────────────────────────────

function PassportContent({
  profile, postcards, postcardsUnreadable, notRefreshed, reading, postcardsAsked, memoriesAsked, onReadAgain, stamps, stampsNew, onStampUpdated, memories, memoriesUnreadable, sectionLoading, trips, tripsLoaded, tripsError, onRetryTrips, tab, setTab,
  menuOpen, setMenuOpen,
  openSettings, actions, handleEditProfile, handleViewAsPublic,
  reload, stampsTotal, loadingMoreStamps, stampsError, loadMoreStamps,
  lastLoadedAt, insets, hasHighlights, allHighlightsViewed, highlights, highlightsUnreadable, onRetryHighlights,
  onHighlightRingPress, onDirectAddHighlight, onHighlightBubblePress, onAddPostcard,
  stampsViewOpen, setStampsViewOpen, verificationLevels, noSafetyFlags, cardRef, prints, share, sharing,
  sectionOrder, onArrangeSections, tabOrder, onArrangeTabs,
  onSignOut,
}: {
  profile: OwnProfile;
  postcards: PassportPostcard[];
  stamps: import('../../src/types/models').PassportStamp[];
  /** v2 stamps from the single usePassport pipeline — feeds the Stamps grid. */
  stampsNew: import('../../src/services/passportStamps').PassportStampNew[];
  /** Propagates stamp edits (visibility) back into the shared pipeline. */
  onStampUpdated: (updated: import('../../src/services/passportStamps').PassportStampNew) => void;
  memories: PassportMemory[];
  /** §28.11 — true when the Memories READ FAILED, so `memories` being empty is
   *  "we could not find out" rather than "you have none". See MemoriesTab. */
  memoriesUnreadable: boolean; postcardsUnreadable: boolean; /** What is open could not be read again: it stays, and a line says so. */ notRefreshed?: boolean; reading?: boolean; postcardsAsked: boolean; memoriesAsked: boolean; onReadAgain: () => void; // the postcards read failed: PostcardsTab and MapTab say "didn't load" and offer to read them again; asked for, and not answered yet. Every "Try again" in the open page uses onReadAgain, so that a missing connection does not take the page
  sectionLoading?: { postcards: boolean; stamps: boolean; memories: boolean };
  trips: TripRow[];
  /** True once the initial trips fetch (for the Plans tab) has resolved. */
  tripsLoaded: boolean; /** True when the trips read FAILED — not "you have no trips". */ tripsError: boolean; onRetryTrips: () => void;
  tab: PassportTabKey;
  setTab: (t: PassportTabKey) => void;
  menuOpen: boolean; setMenuOpen: (v: boolean) => void;
  openSettings: (s?: 'profile' | 'passport' | 'preferences' | 'safety') => void;
  actions: ReturnType<typeof usePostcardActions>;
  handleEditProfile: () => void;
  handleViewAsPublic: () => void;
  reload: () => void;
  /** Server-reported total stamp count (pagination sentinel). */
  stampsTotal: number;
  /** True while a next stamps page is being fetched. */
  loadingMoreStamps: boolean;
  stampsError?: 'initial' | 'more' | null;
  /** Fetch the next page of stamps (no-op when all loaded). */
  loadMoreStamps: () => void;
  /** Ref from usePassport stamped only on successful fetch — used for focus TTL. */
  lastLoadedAt: React.MutableRefObject<number>;
  insets: { top: number; bottom: number };
  hasHighlights?: boolean;
  allHighlightsViewed?: boolean;
  highlights: any[]; /** §28.11: the owner's own read FAILED, not 'no highlights'. */ highlightsUnreadable?: boolean; onRetryHighlights?: () => void;
  onHighlightRingPress?: () => void;
  /** Direct path to the highlight composer — used by the highlights strip "+" button. */
  onDirectAddHighlight?: () => void;
  onHighlightBubblePress?: (index: number) => void;
  onAddPostcard?: () => void;
  stampsViewOpen: boolean;
  setStampsViewOpen: (v: boolean) => void;
  verificationLevels: VerificationLevelStatus;
  noSafetyFlags: boolean;
  cardRef: any;
  prints: ReturnType<typeof usePassportShare>['prints'];
  share: () => void;
  sharing: boolean;
  sectionOrder: PassportSectionKey[];
  onArrangeSections: () => void;
  tabOrder: PassportTabKey[];
  onArrangeTabs: () => void;
  /** Sign the current user out (confirmation prompt handled by the sheet). */
  onSignOut?: () => Promise<void>;
}) {
  const verifiedStamps = (stamps ?? []).filter((st) => !st.locked).length;
  const destinationCount = useMemo(
    () => groupByDestination(memories, stamps, postcards, trips).length,
    [memories, stamps, postcards, trips],
  );
  // The journey, read from what this page has loaded. "In 19 days" and "here now" follow the clock of the phone.
  const now = useTripWindowClock(trips);
  const today = new Date(now).toDateString();
  const story = useMemo(
    () => buildTravelStory({
      stamps, postcards, memories, trips,
      currentCity: profile.currentCity, currentCountry: profile.currentCity === profile.homeCity ? profile.homeCountry : null,
      joinedAt: profile.createdAt,
    }, now),
    // A new day, not a new millisecond.
    [stamps, postcards, memories, trips, profile, today], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [pendingCount, setPendingCount] = useState(0); const [undecidedCount, setUndecidedCount] = useState(0); const [canceledCount, setCanceledCount] = useState(0);
  const [buddyProfile, setBuddyProfile] = useState<BuddyProfile | null | undefined>(undefined);
  const [trustSheetOpen, setTrustSheetOpen] = useState(false);
  // Owner passport stats reported up from PassportStatsRow (single fetch) —
  // powers the World Traveler stamp on the identity card.
  const [passportStats, setPassportStats] = useState<PassportStats | null>(null);
  const [createHubOpen, setCreateHubOpen] = useState(false);

  // The availability store still backs the editor; keep it fresh on focus so
  // the editor opens on the latest saved state. The header CHIP no longer reads
  // it — it renders the SERVER-projected §5 traveler state below.
  const { refresh: refreshAvailability } = useAvailabilityStore();

  // §29 aggregate for the owner's own Passport Home — ONE fetch shared by the
  // §5 traveler-state chip and the §3 previews band (hookOverride below). The
  // chip used to be re-derived on the client from the AvailabilityStore, which
  // duplicated policy the server owns (§4/§30); it now renders
  // `projection.travelerState` verbatim, with §31 expiry enforced in the chip.
  const projection = usePassportProjection(profile.id);

  // §32 passport_viewed — the owner opening their own Passport ('self').
  usePassportViewedTelemetry(profile.id, projection.data?.viewerContext ?? 'self', true);

  // Both photo shortcuts use the editor that processes the selected photo,
  // uploads it and saves the resulting storage reference on the profile.
  const changeAvatar = () => router.push('/profile/edit/photos?pick=avatar' as never);
  const changeCover = () => router.push('/profile/edit/photos?pick=cover' as never);

  useFocusEffect(useCallback(() => {
    // Only re-fetch passport data when it's older than the feed TTL — avoids
    // scroll-position resets caused by unconditional reloads on every tab re-entry.
    // lastLoadedAt is stamped inside usePassport only on a successful fetch, so a
    // failed reload never silences the next focus retry.
    // QA round 2, bug 8: the TTL alone kept a just-saved bio invisible for up to
    // five minutes. isProfileStaleSince lets a profile write force the next
    // focus refetch without weakening the guard for ordinary tab re-entry.
    if (Date.now() - lastLoadedAt.current >= FEED_FOCUS_TTL_MS
        || isProfileStaleSince(lastLoadedAt.current)) {
      reload();
    }
    // These three fetches are lightweight and don't affect scroll position, so
    // they stay unconditional.
    // Refresh availability (editor state) and the projection (the §5 chip +
    // §3 previews) so the header reflects what the user just saved on the
    // availability screen. The projection hook serves its cache first (§31)
    // and revalidates, so this never blanks the chip.
    refreshAvailability().catch(() => {});
    projection.reload();
    Promise.all([getPendingPosts(), phoneCannotTellExit()]).then(([r, blind]) => {
      if (r.ok && r.data) { setPendingCount(r.data.length); setUndecidedCount(r.data.filter((p) => decisionNeeded(p, blind)).length); setCanceledCount(r.canceled?.length ?? 0); }
    }).catch(() => {});
    getMyBuddyProfile().then(res => {
      setBuddyProfile(res.ok ? (res.data.profile ?? null) : null);
    }).catch(() => setBuddyProfile(null));
  }, [reload, refreshAvailability, projection.reload]));

  const navScrollHandler = useNavBarScrollHandler();
  const bottomInset = useLayoverAwareBottomInset();
  const { largeHeaderStyle, compactBarStyle, compactBarInteractive } = useCollapsingHeader();

  // Pull-to-refresh: re-fetches the passport (bypassing the focus TTL), plus
  // the lightweight availability chip so both stay in sync with the backend.
  const [refreshing, setRefreshing] = useState(false);
  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    reload();
    refreshAvailability().catch(() => {});
    projection.reload();
  }, [reload, refreshAvailability, projection.reload]);
  // usePassport's `loading` isn't exposed here, so clear the spinner once the
  // shared pipeline stamps a fresh lastLoadedAt (successful reload landed).
  const refreshStartedAt = React.useRef(0); const menuButtonRef = React.useRef<View>(null);
  React.useEffect(() => {
    if (!refreshing) return;
    refreshStartedAt.current = Date.now();
    const id = setInterval(() => {
      if (lastLoadedAt.current >= refreshStartedAt.current || Date.now() - refreshStartedAt.current > 8000) {
        setRefreshing(false);
        clearInterval(id);
      }
    }, 150);
    return () => clearInterval(id);
  }, [refreshing]); // eslint-disable-line react-hooks/exhaustive-deps
  // A read that failed stamps nothing: the spinner goes when the asking is over.
  const askedWhilePulled = useRef(false);
  React.useEffect(() => {
    if (refreshing && reading) askedWhilePulled.current = true;
    else if (askedWhilePulled.current) { askedWhilePulled.current = false; setRefreshing(false); }
  }, [refreshing, reading]);
  // Filled by StampsTab with its load-more function (paginated grid data).
  const stampsLoadMoreRef = React.useRef<(() => void) | null>(null);
  const handleScroll = useCallback((e: any) => {
    navScrollHandler(e);
    // Infinite scroll for passport stamps: when the stamps tab is active and
    // the user nears the bottom, fetch the next page. StampsTab binds the ref
    // to the SINGLE shared pipeline (usePassport.loadMoreStamps), which guards
    // itself (in-flight + stamps.length === total sentinel), so calling it on
    // every near-bottom scroll event is safe and issues exactly one paged
    // request per page.
    if (tab === 'stamps') {
      const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
      if (contentOffset.y + layoutMeasurement.height >= contentSize.height - 400) {
        stampsLoadMoreRef.current?.();
      }
    }
  }, [navScrollHandler, tab]);

  const stampPage = {
    data: stampsNew,
    dataTotal: stampsTotal,
    dataLoading: sectionLoading?.stamps,
    dataLoadingMore: loadingMoreStamps,
    dataError: stampsError,
    onLoadMore: loadMoreStamps,
    onStampUpdated,
    onRetry: onReadAgain,
  }; const readPartsAgain = () => { onReadAgain(); if (tripsError) onRetryTrips(); };
  const staleNote = notRefreshed ? <PassportStaleNote busy={!!reading} onRetry={readPartsAgain} /> : null;
  // Destinations are gathered from these three. A part that was not read is a part that is missing, never a smaller number or "none yet".
  const placesUnread = postcardsUnreadable || memoriesUnreadable || tripsError, placesCounted = placesUnread ? 0 : destinationCount;

  // Selecting a shortcut should visibly reveal its content, including when
  // the owner has moved or hidden the rail. Leave the saved layout untouched.
  const pageRef = useRef<FlatList<{ key: string }>>(null);
  const tabsY = useRef(0);
  const [revealTabs, setRevealTabs] = useState(false);
  const scrollAfterReveal = useRef(false);
  useFocusEffect(useCallback(() => () => {
    scrollAfterReveal.current = false;
    setRevealTabs(false);
  }, []));
  const scrollToTabs = () => pageRef.current?.scrollToOffset({
    offset: Math.max(0, tabsY.current - insets.top - 52),
    animated: true,
  });
  const openContentTab = (key: PassportTabKey) => {
    setTab(key);
    if (!sectionOrder.includes('tabs') && !revealTabs) {
      scrollAfterReveal.current = true;
      setRevealTabs(true);
    } else requestAnimationFrame(scrollToTabs);
  };

  const renderTabsSection = () => (
    <View onLayout={({ nativeEvent }) => {
      tabsY.current = nativeEvent.layout.y;
      if (scrollAfterReveal.current) {
        scrollAfterReveal.current = false;
        requestAnimationFrame(scrollToTabs);
      }
    }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={s.tabBar}
        contentContainerStyle={s.tabBarContent}
      >
        {tabOrder.map((key) => (
          <Pressable
            key={key}
            style={({ pressed }) => [s.tabItem, tab === key && s.tabItemActive, pressed && s.pressed]}
            onPress={() => setTab(key)}
            accessibilityLabel={TAB_LABELS[key]} accessibilityValue={spokenValue(key === 'destinations' && placesCounted > 0 ? String(placesCounted) : key === 'plans' && trips.length > 0 && String(trips.length))}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === key }} aria-selected={tab === key}
          >
            <Text style={[s.tabText, tab === key && s.tabTextActive]}>
              {key === 'destinations' && placesCounted > 0
                ? `${TAB_LABELS[key]} · ${placesCounted}`
                : key === 'plans' && trips.length > 0
                ? `${TAB_LABELS[key]} · ${trips.length}`
                : TAB_LABELS[key]}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      {/* ── Tab content ── */}
      <View style={s.tabContent}>
        {((tab === 'postcards' || tab === 'map') && (sectionLoading?.postcards || postcardsAsked)
          || tab === 'memories' && (sectionLoading?.memories || memoriesAsked)
          || tab === 'stamps' && sectionLoading?.stamps
          || tab === 'destinations' && (sectionLoading?.postcards || sectionLoading?.memories || sectionLoading?.stamps || !tripsLoaded || postcardsAsked || memoriesAsked)) ? (
          <ActivityIndicator accessible color={brand.ink} style={s.tabWaiting} accessibilityLabel="Loading passport section" />
        ) : <>
        {tab === 'postcards' && (
          <PostcardsTab
            postcards={postcards}
            isOwner sentinel={postcardsUnreadable ? 'load_failed' : undefined} onRetry={postcardsUnreadable ? onReadAgain : undefined}
            actions={actions}
            onAddPostcard={onAddPostcard}
          />
        )}
        {tab === 'memories' && (
          <MemoriesTab memories={memories} onReload={onReadAgain} trips={trips} unreadable={memoriesUnreadable} />
        )}
        {tab === 'plans' && (
          <TripsTab trips={trips} isOwner loading={!tripsLoaded} error={tripsError} onRetry={onRetryTrips} />
        )}
        {tab === 'stamps' && (
          <StampsTab
            stamps={[]}
            // Owner mode: no viewingUsername so StampsTab stays on the
            // paginated /stamps/me pipeline (a truthy username forces the
            // public-profile fetch and disables load-more). Data is owned by
            // usePassport (single fetch pipeline) and passed in via `data`;
            // loadMoreRef is bound by StampsTab to that same pipeline.
            isOwner
            viewingUserId={profile.id}
            loadMoreRef={stampsLoadMoreRef}
            {...stampPage}
          />
        )}
        {tab === 'map' && (
          <MapTab postcards={postcards} sentinel={postcardsUnreadable ? 'load_failed' : undefined} onRetry={postcardsUnreadable ? onReadAgain : undefined} />
        )}
        {tab === 'destinations' && placesUnread && (
          <View style={s.unreadAbove}><PassportEmpty testID="destinations-unread" icon={CloudOff} title={destinationCount > 0 ? 'Some destinations may be missing' : 'Destinations didn’t load'}
            body="We could not read all of your postcards, memories and trips. Check your connection and try again." action={{ label: 'Try again', onPress: readPartsAgain }} /></View>
        )}
        {tab === 'destinations' && (destinationCount > 0 || !placesUnread) && (
          <DestinationsTab
            memories={memories}
            stamps={stamps}
            postcards={postcards}
            trips={trips}
          />
        )}
        </>}
      </View>
    </View>
  );

  const renderDossierSection = () => (
    <PassportDisclosure key={profile.id} title="About & travel details" summary="Your bio, verification and travel information" testID="passport-about-details">
      <PassportAboutSection
        profile={profile}
        isOwner
        onEdit={handleEditProfile}
      />
      <View style={{ height: 24 }} />
      <PassportSafetySection
        levels={verificationLevels}
        trustScore={profile.trustScore}
        trustLabel={profile.trustLabel}
        noSafetyFlags={noSafetyFlags}
        isOwner
        onPrivacySettings={() => {
          // QA round 2, minor A: 'safety' routes to /profile/edit/safety
          // ("Safety & Verification"). This link is labelled PRIVACY SETTINGS,
          // which is 'passport' -> /profile/edit/privacy ("Privacy & Visibility").
          openSettings('passport');
        }}
      />
      <PassportTravelInfoSection trips={trips} />
      <View style={{ height: 24 }} />
    </PassportDisclosure>
  );

  return (
    <View style={s.root}>
      {/* The clock is white, so there is always ink under it, whatever the page has scrolled to. */}
      <View style={[s.clockStrip, { height: insets.top }]} pointerEvents="none" />
      {/* Compact sticky bar — fades in as the large AppHeader scrolls away.
          Replaces the always-visible absolute share/bell buttons. */}
      <Animated.View
        style={[s.compactBar, { paddingTop: insets.top }, compactBarStyle, { pointerEvents: compactBarInteractive ? 'auto' : 'none' }, !compactBarInteractive && s.compactBarAway]}
      >
        <View style={s.compactBarInner}>
          <Text style={s.compactBarTitle}>Passport</Text>
          <View style={s.compactBarActions}>
            <Pressable accessibilityRole="button" accessibilityState={{ busy: sharing }}
              style={({ pressed }) => [s.compactBarBtn, pressed && s.pressed]}
              onPress={share}
              disabled={sharing}
              accessibilityLabel="Share Passport"
              hitSlop={8}
            >
              {sharing
                ? <ActivityIndicator size="small" color={brand.paper} />
                : <PortavaShareIcon size={21} color={brand.paper} />}
            </Pressable>
            <NotificationBell style={s.compactBarBell} tint={brand.paper} />
          </View>
        </View>
      </Animated.View>
      <PassportScrollView
        scrollRef={pageRef}
        testID="main-scroll"
        style={[{ flex: 1 }, Platform.OS === 'web' && ({ scrollPaddingTop: insets.top + 64, scrollPaddingBottom: bottomInset } as object) /* the keyboard stops clear of both bars */]}
        contentContainerStyle={{ paddingBottom: bottomInset }}
        showsVerticalScrollIndicator={false}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={color.signal} colors={[color.signal]} progressViewOffset={insets.top} />
        }
      >
        <PassportCover
          {...COVER}
          overlap={sectionOrder[0] === 'identity' ? COVER_LAP : 0}
          header={(
            <AppHeader
              variant="primary"
              title="Passport"
              onPhoto
              animatedStyle={largeHeaderStyle}
              rightActions={[
                { icon: <PortavaShareIcon size={22} color={brand.paper} />, onPress: share, accessibilityLabel: 'Share passport' },
              ]}
            />
          )}
        />
        {sectionOrder[0] !== 'identity' && staleNote}
        {sectionOrder.map((sectionKey, at) => (
          <React.Fragment key={sectionKey}>
            {sectionKey === 'identity' && (
              <>
        {/* ── Identity Document Card ── the owner can move it down the page; only as the first one does it lie on the cover. */}
        <View style={at === 0 && s.lapped}>
        {at === 0 && staleNote}
        <PassportIdentityCard
          profile={profile}
          isOwner
          onMenuPress={() => setMenuOpen(true)} menuButtonRef={menuButtonRef}
          onAvatarPress={() => router.push('/profile/edit/photos' as never)}
          onChangeAvatar={changeAvatar}
          hasHighlights={hasHighlights}
          allHighlightsViewed={allHighlightsViewed}
          onHighlightRingPress={onHighlightRingPress}
          trustScore={profile.trustScore ?? undefined}
          trustLabel={profile.trustLabel ?? undefined}
          onTrustInfo={() => setTrustSheetOpen(true)}
          onEditBio={() => openSettings('profile')}
          onSavedPress={() => router.push('/saved' as any)}
          countriesVisited={passportStats?.countries ?? null}
          // §5: the server-projected current state (never the AvailabilityStore).
          travelerState={projection.data?.travelerState ?? null}
          // F6: the chip and the Quick Links row open the SAME editor.
          onTravelerStatePress={openAvailabilityEditor}
        />
        </View>
        <PassportStatsRow
          profile={profile}
          isOwner
          onStatsLoaded={setPassportStats}
          onStatPress={(label) => {
            if (label === 'Trips') openContentTab('plans');
            else if (label === 'Stamps') setStampsViewOpen(true);
            else if (label === 'Countries' || label === 'Cities') router.push(myWorldHref() as never);
            else if (label === 'Followers') router.push('/followers' as any);
            else if (label === 'Following') router.push('/following' as any);
          }}
        />

        {/* ── Pending posts ── */}
        {(pendingCount > 0 || canceledCount > 0) && (
          <Pressable
            style={({ pressed }) => [s.pendingRow, pressed && s.pressed]}
            onPress={() => router.push('/pending-posts' as any)}
            accessibilityLabel={pendingCount === 0 ? canceledPostsLine(canceledCount) : `${pendingCount} pending post${pendingCount === 1 ? '' : 's'}${undecidedCount > 0 ? `, ${undecidedCount} waiting for you` : ''}`}
            accessibilityRole="button"
          >
            <View style={s.pendingIcon}>
              <Clock size={24} strokeWidth={2.2} color={brand.orange} />
            </View>
            <View style={s.rowText}>
              <Text style={s.pendingTitle}>Pending posts</Text>
              <Text style={s.pendingSub}>{undecidedCount > 0 ? `${undecidedCount === 1 ? '1 post is' : `${undecidedCount} posts are`} waiting for you: post now or cancel` : pendingCount > 0 ? 'Posts waiting to be shared' : canceledPostsLine(canceledCount)}</Text>
            </View>
            {pendingCount > 0 && <Text style={s.pendingCount} maxFontSizeMultiplier={1.4}>{pendingCount}</Text>}
          </Pressable>
        )}

        <PassportTravelerWords profile={profile} onEdit={handleEditProfile} />

        {/* ── The story so far ── the page itself, right after who it is about. */}
        <PassportStory
          story={story}
          now={now}
          name={null}
          loading={!!(sectionLoading?.postcards || sectionLoading?.stamps || sectionLoading?.memories || !tripsLoaded || story.blank && (postcardsAsked || memoriesAsked))}
          unreadable={postcardsUnreadable || memoriesUnreadable || tripsError || stampsError === 'initial'}
          onRetry={readPartsAgain}
          hasMore={stampsNew.length > 0 && stampsNew.length < stampsTotal}
          loadingMore={loadingMoreStamps}
          onLoadMore={loadMoreStamps}
          onOpenStamp={() => setStampsViewOpen(true)}
          onOpenMemory={() => openContentTab('memories')}
          onOpenPostcards={() => openContentTab('postcards')}
          onOpenTrips={() => openContentTab('plans')}
          onAddPostcard={onAddPostcard}
          onPlanTrip={() => router.push('/trip/new' as never)}
        />

        <PassportDisclosure key={profile.id} title="Profile tools" onEditProfile={handleEditProfile} summary="Travel overview, availability and Compass" testID="passport-profile-tools">
        <PassportHomePreviews userId={profile.id} isOwner hookOverride={projection} />
        {/* ── Owner utility cards ── */}
        <ProfileCompletionCard profile={profile} onOpenSettings={handleEditProfile} />
        <CompassStatusCard />
        <CompassPassportSuggestions isOwner ownerId={profile.id} />

        {/* ── Passport detail-surface entry points (§3 / §28) ──
             Navigation into the standalone Passport surfaces (My World, Trust,
             Travel Identity, Journeys, Plans, Availability) + the Share/QR
             sheet, which are route-registered but were previously unreachable
             from this tab. */}
        <PassportQuickLinks onShare={profile.username ? () => router.push('/passport/share' as never) : handleViewAsPublic} />

        {/* ── Buddy Profile card ── */}
        {buddyProfile != null && buddyProfile.status !== 'rejected' && (
          <Pressable
            style={({ pressed }) => [s.bpCard, pressed && s.pressed]}
            onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/' as any)}
            accessibilityLabel={
              buddyProfile.status === 'active' ? 'Your Buddy Profile'
              : buddyProfile.status === 'paused' ? 'Buddy Profile (Paused)'
              : 'Buddy Application'
            } accessibilityValue={{ text: buddyProfile.status === 'active' ? `Active, ${buddyProfile.city}, ${buddyProfile.reviewCount} review${buddyProfile.reviewCount !== 1 ? 's' : ''}` : buddyProfile.status === 'paused' ? 'Your profile is currently hidden from search' : "In Review, we'll notify you soon" }}
            accessibilityRole="button"
          >
            <View style={s.bpIcon}>
              <View style={StyleSheet.absoluteFill}><TicketShape width={58} height={42} tilted /></View>
              <View style={s.overTicket}><Users size={23} strokeWidth={2.2} color={brand.ink} /></View>
            </View>
            <View style={s.rowText}>
              <View style={s.bpState}>
                <View style={[s.bpDot, buddyProfile.status === 'active' ? s.bpDotActive : buddyProfile.status !== 'paused' && s.bpDotReview]} />
                <Text style={s.bpStateText}>
                  {buddyProfile.status === 'active' ? 'Active'
                    : buddyProfile.status === 'paused' ? 'Paused' : 'In Review'}
                </Text>
              </View>
              <Text style={s.bpTitle}>
                {buddyProfile.status === 'active' ? 'Your Buddy Profile'
                  : buddyProfile.status === 'paused' ? 'Buddy Profile (Paused)' : 'Buddy Application'}
              </Text>
              <Text style={s.bpSub}>
                {buddyProfile.status === 'active'
                  ? `${buddyProfile.city} · ${buddyProfile.reviewCount} review${buddyProfile.reviewCount !== 1 ? 's' : ''}`
                  : buddyProfile.status === 'paused'
                    ? 'Your profile is currently hidden from search'
                    : 'Application under review. We’ll notify you soon'}
              </Text>
            </View>
            <ArrowUpRight size={22} strokeWidth={2.2} color={brand.onInk} />
          </Pressable>
        )}
        </PassportDisclosure>
              </>
            )}

            {sectionKey === 'stamps' && tab !== 'stamps' && (
              <>
        {/* ── Stamps section ── */}
        <PassportDisclosure key={profile.id} open title="Stamp collection" summary="Your earned travel stamps" testID="passport-stamp-collection">
        <PassportStampCollection
          stamps={stamps}
          isOwner loading={sectionLoading?.stamps} unreadable={stampsError === 'initial'} onRetry={onReadAgain}
          onViewAll={() => setStampsViewOpen(true)}
          onStampPress={() => setStampsViewOpen(true)}
        />
        </PassportDisclosure>
              </>
            )}

            {sectionKey === 'highlights' && (
              <>
        {/* ── Highlights ── */}
        <PassportHighlightsStrip
          highlights={highlights} unreadable={highlightsUnreadable} onRetry={onRetryHighlights}
          hasActive={hasHighlights ?? false}
          allViewed={allHighlightsViewed ?? false}
          isOwner
          onHighlightPress={onHighlightBubblePress}
          onAddHighlight={onDirectAddHighlight}
        />
              </>
            )}

            {sectionKey === 'tabs' && renderTabsSection()}
            {sectionKey === 'dossier' && renderDossierSection()}
          </React.Fragment>
        ))}

        {revealTabs && !sectionOrder.includes('tabs') && renderTabsSection()}

        {/* Full stamps modal */}
        <PassportStampsFullView
          visible={stampsViewOpen}
          onClose={() => setStampsViewOpen(false)}
          stamps={stamps}
          isOwner
          viewingUserId={profile.id}
          page={stampPage}
          totalCount={verifiedStamps}
        />

        <View style={{ height: 24 }} />
      </PassportScrollView>

      {/* Share + bell are now in the compact sticky bar above — no duplicate floaters */}

      {/* Off-screen share card */}
      <View style={s.offScreen} pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <PassportShareCard
          ref={cardRef}
          prints={prints}
          displayName={profile.displayName ?? profile.name ?? null}
          username={profile.username ?? null}
          avatarUrl={profile.avatarUrl ?? null}
          // trips[] may still be loading (or have failed) — without the
          // profile count a shared card could say 0 trips.
          tripCount={profile.tripCount ?? trips.length}
          stampCount={verifiedStamps === 0 && (sectionLoading?.stamps || stampsError === 'initial') ? null : verifiedStamps}
          tagline={profile.bio ?? null}
        />
      </View>

      {/* Owner action menu — five-section scrollable sheet */}
      <PassportOwnerMenuSheet
        visible={menuOpen}
        onClose={() => setMenuOpen(false)} returnFocusRef={menuButtonRef}
        username={profile.username}
        onEditProfile={handleEditProfile}
        onChangeAvatar={changeAvatar}
        onChangeCover={changeCover}
        onArrangeTabs={onArrangeTabs}
        onManageHighlights={onHighlightRingPress}
        onViewAsPublic={handleViewAsPublic}
        onViewMyStamps={() => setStampsViewOpen(true)}
        onArrangeSections={onArrangeSections}
        onSwitchTab={openContentTab}
        onCreatePress={() => setCreateHubOpen(true)}
        onSignOut={onSignOut}
      />

      {/* Create hub sheet — opened from the owner action menu's Create entry */}
      <CreateHubSheet
        visible={createHubOpen}
        onClose={() => setCreateHubOpen(false)}
      />

      {/* Trust Score info sheet — itemized breakdown for the owner */}
      <TrustScoreInfoSheet
        visible={trustSheetOpen}
        onClose={() => setTrustSheetOpen(false)}
        score={profile.trustScore ?? null}
        label={profile.trustLabel ?? null}
        breakdown={profile.trustScoreBreakdown ?? null}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  rowText: { flex: 1, gap: 2 },

  // The first page of the passport, over the lower edge of the cover. The page has a top margin of its own.
  lapped: { marginTop: -COVER_LAP },

  // Signed out, or the read failed
  entry: { marginHorizontal: 16, padding: 24, paddingTop: 30, borderRadius: corner.card, backgroundColor: brand.tint, alignItems: 'flex-start', gap: 10 },
  entryMark: { width: 86, height: 64, marginBottom: 16 },
  entryIcon: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  entryTitle: { fontSize: 36, lineHeight: 38, letterSpacing: -1.5, fontWeight: '900', color: brand.ink },
  entryBody: { fontSize: 17, lineHeight: 24, letterSpacing: -0.3, color: brand.ink, maxWidth: 340 },
  entryButton: {
    alignSelf: 'stretch', minHeight: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center',
    backgroundColor: brand.orange, paddingHorizontal: 24, paddingVertical: 14, marginTop: 14,
  },
  entryButtonText: { ...voice.button, fontSize: 18, lineHeight: 22, color: brand.ink },

  // ── Compact sticky bar ────────────────────────────────────────────────────
  clockStrip: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 9, backgroundColor: brand.ink },
  compactBar: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10, backgroundColor: brand.ink },
  // In a browser a transparent button can still be reached with the Tab key and is still read aloud.
  compactBarAway: Platform.select({ web: { visibility: 'hidden' } as object, default: {} }),
  compactBarInner: { minHeight: 52, flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 12 },
  compactBarTitle: { ...voice.card, color: brand.paper, flex: 1 },
  compactBarActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  compactBarBtn: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
  compactBarBell: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' } as any,

  // Pending posts row
  pendingRow: {
    flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 78, marginHorizontal: 16, marginTop: 14,
    backgroundColor: brand.ink, borderRadius: corner.tile, paddingHorizontal: 20, paddingVertical: 16,
  },
  pendingIcon: { width: 26, alignItems: 'center' },
  pendingTitle: { ...voice.card, fontSize: 19, lineHeight: 23, color: brand.paper },
  pendingSub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.onInk },
  pendingCount: { ...voice.code, color: brand.orange, fontVariant: ['tabular-nums'] },

  // Buddy profile card
  bpCard: {
    flexDirection: 'row', alignItems: 'center', gap: 18, marginTop: 12, marginHorizontal: 16,
    backgroundColor: brand.ink, borderRadius: corner.card, padding: 22,
  },
  bpIcon: { width: 58, height: 42, alignItems: 'center', justifyContent: 'center' },
  overTicket: { zIndex: 1 },
  bpState: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bpDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: brand.onInk },
  bpDotActive: { backgroundColor: '#22C55E' },
  bpDotReview: { backgroundColor: '#F2B84B' },
  bpStateText: { ...voice.print, fontSize: 13, color: brand.paper },
  bpTitle: { ...voice.card, color: brand.paper },
  bpSub: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.onInk },

  // Content tabs
  tabBar: { marginTop: 36, marginBottom: 18 },
  tabBarContent: { flexDirection: 'row', paddingHorizontal: 16, gap: 6 },
  tabItem: { minHeight: 46, justifyContent: 'center', paddingHorizontal: 17, borderRadius: 23, backgroundColor: brand.soft },
  tabItemActive: { backgroundColor: brand.ink },
  tabText: { ...voice.button, color: brand.ink },
  tabTextActive: { color: brand.paper },
  unreadAbove: { marginBottom: 26 }, tabWaiting: { marginVertical: 48 },
  tabContent: { marginTop: 0 },

  offScreen: { position: 'absolute', left: -9999, top: -9999, opacity: 0 },
});

// census-layover L275 / LP-2 — imported at the TAIL so no cited line moves; ESM hoists imports.
import { layoverPostcardParam } from '../../src/components/layover/layoverPostcard'; import { spokenValue } from '../../src/lib/spokenValue.ts'; import { webState } from '../../src/lib/spokenOnWeb.ts'; import { PassportStaleNote } from '../../src/components/passport/PassportStaleNote.tsx';
