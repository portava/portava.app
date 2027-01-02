/**
 * app/passport/[username].tsx
 * Somebody else's passport: the cover, the identity page and the travel story of the owner's own page, told from what
 * the server sends this viewer. Works without auth (read-only).
 */
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, Alert, Platform, type FlatList,
} from 'react-native'; import { Modal } from '../../src/components/ui/Modal.tsx';
import { Redirect, useLocalSearchParams, router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ban, Flag, MoreHorizontal, X } from 'lucide-react-native';
import { getPublicShowcase, type ShowcaseStamp } from '../../src/services/stampShowcase';
import { blockUser } from '../../src/services/blocks';
import { openDirectThread } from '../../src/services/messaging'; import { chatNotOpened } from '../../src/features/telegraph/sharing/chatNotOpened.ts';
import { submitReport, type ReportReason } from '../../src/services/reports'; import { useMenuFocusReturn } from '../../src/hooks/useMenuFocusReturn.ts';
import { useSession } from '../../src/context/SessionContext';
import { useFeatureFlags } from '../../src/context/FeatureFlagsContext';
import { useFollow } from '../../src/hooks/useFollow';
import { useHighlightRingState } from '../../src/hooks/useHighlightRingState';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { usePublicPassport } from '../../src/hooks/usePublicPassport';
import { usePassportProjection } from '../../src/hooks/usePassportProjection.ts'; import { readsPageAgain, type PassportNo } from '../../src/services/passportProjectionAsk.ts'; import { captureObservedOwnerSnapshot } from '../../src/services/observedOwnerSnapshot.ts'; import { useProjectionKeptFresh } from '../../src/hooks/useProjectionKeptFresh.ts';
import {
  MemoryDetail,
  PassportHomePreviews,
  PassportViewerMemoriesList,
  PassportViewerPlansList,
} from '../../src/components/passport/PassportHomePreviews.tsx';
import { HighlightViewer } from '../../src/components/HighlightViewer';
import { PostcardsTab } from '../../src/components/PostcardsTab';
import { StampsTab } from '../../src/components/StampsTab';
import { MapTab } from '../../src/components/MapTab'; import { MapSentinelView } from '../../src/components/passport/TravelMapParts.tsx';
import { resolveTabOrder, type PassportTabKey, TAB_LABELS } from '../../src/components/passport/passportTabs';
import { resolveDisplayName, formatHandle, truncateDisplayName } from '../../src/utils/identity';
import { avatar, dot } from '../../src/theme/tokens';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import type { PublicProfile } from '../../src/types/models';
import { resolveViewerActions } from '../../src/features/passport/viewerActions.ts';
import { usePassportViewedTelemetry } from '../../src/features/passport/usePassportViewedTelemetry.ts';
import {
  trackFollowFromPassport,
  trackMessageFromPassport,
  trackPassportQrScanned,
} from '../../src/features/passport/passportTelemetry.ts';
import { isQrScanEntry } from '../../src/features/passport/passportQrProjection.ts';
import { trustHref } from '../../src/features/passport/passportNav.ts';
import { TripInvitePickerSheet } from '../../src/features/passport/TripInvitePickerSheet.tsx';
import { useCurrentTravelerState } from '../../src/components/passport/TravelerStateChip.tsx';
import { PassportScrollView } from '../../src/components/passport/PassportScrollView.tsx';
// New passport design components
import { PassportStampShowcase } from '../../src/components/passport/PassportStampShowcase.tsx';
import { PassportIdentityCard, PassportStatsRow } from '../../src/components/passport/PassportIdentityCard';
import { COVER_LAP, PASSPORT_COVER, PassportCover } from '../../src/components/passport/PassportCover.tsx';
import { PassportWaitingPage } from '../../src/components/passport/PassportWaitingPage.tsx';
import { PassportClosedPage, PassportSealedPage, PassportViewerBar } from '../../src/components/passport/PassportViewerPages.tsx';
import { PassportTravelerWords } from '../../src/components/passport/PassportTravelerWords.tsx';
import { PassportStory } from '../../src/components/passport/PassportStory.tsx';
import { buildTravelStory } from '../../src/components/passport/travelStory.ts';
import { visitorStory } from '../../src/components/passport/visitorStory.ts';
import { useTripWindowClock } from '../../src/hooks/useTripWindowClock.ts';
import { CircleSection } from '../../src/components/profile/CircleSection';
import { UuidHandleRedirect, isUuidParam } from '../../src/components/profile/UuidHandleRedirect';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset'; import { errorCopy } from '../../src/lib/errorCopy.ts';

// Tab order is resolved from the owner's saved preference at render time.

export default function PassportDeepLinkScreen() {
  const scope = usePrivateSurfaceKey(); const [refused, setRefused] = useState<{ page: string; times: number; no: PassportNo } | null>(null); // the page begins again when the server says no to what stands on it
  const { username: rawUsername, stamp } = useLocalSearchParams<{ username: string; stamp?: string }>();
  if (typeof stamp === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(stamp)) {
    return <Redirect href={{pathname: '/stamp/[stampId]', params: {stampId: stamp}}} />;
  }
  // BETA: /passport/<uuid> links (e.g. traveler map cards falling back to the
  // raw id for handle-less accounts) resolve to the canonical
  // /passport/<handle> URL before the document screen fetches anything.
  if (isUuidParam(rawUsername)) {
    return <UuidHandleRedirect userId={rawUsername} pathPrefix="/passport" />;
  }
  const page = JSON.stringify([scope, rawUsername]), before = refused?.page === page ? refused : null;
  return <PassportDocumentScreenInner key={`${page}${before?.times ?? 0}`} answered={before?.no ?? null} onRefused={(no) => setRefused({ page, times: (before?.times ?? 0) + 1, no })} />;
}

function returnFromPassport() {
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)/' as any);
}

const NO_TRIPS: { endDate: string | null }[] = [];

function PassportDocumentScreenInner({ answered, onRefused }: { answered: PassportNo | null; onRefused: (no: PassportNo) => void }) {
  'use no memo'; // The story is told from today, and today is not a dependency that a compiler can see.
  const { username: rawUsername, via } = useLocalSearchParams<{ username: string; via?: string }>();
  const username = (rawUsername ?? '').replace(/^@/, '');

  // §32 passport_qr_scanned — the QR image encodes the passport deep link with
  // a `via=qr` marker (passportQrProjection.buildQrPayload), so arriving here
  // through that link IS the scan. Emitted once per screen mount, before any
  // fetch: the scan happened whether or not the passport then loads. The
  // marker never changes what is shown — the projection is re-fetched under
  // normal privacy policy (§25 "Scanning a QR never bypasses privacy policy").
  const qrEmittedRef = React.useRef(answered !== null);
  useEffect(() => {
    if (qrEmittedRef.current) return;
    if (!isQrScanEntry(via)) return;
    qrEmittedRef.current = true;
    trackPassportQrScanned();
  }, [via]);

  const {
    profile, postcards, postcardsLoading, loading, error, isPrivate, isFriend, friendRequestPending,
    previewProfile, privateProfileId, notFound, isBlocked, postcardSentinel, reload,
  } = usePublicPassport(username);
  const { isAuthed, userId: viewerUserId } = useSession();
  const { isEnabled: isFlagEnabled } = useFeatureFlags();
  const isOwner = !!profile && !!viewerUserId && profile.id === viewerUserId;
  const follow = useFollow(profile?.id ?? privateProfileId ?? null);
  const ringState = useHighlightRingState(profile?.id ?? null);
  const [showcaseItems, setShowcaseItems] = useState<ShowcaseStamp[] | null>(null);
  const [highlightViewerOpen, setHighlightViewerOpen] = useState(false);
  const [tab, setTab] = useState<PassportTabKey>('postcards');
  const [availStatusSheetOpen, setAvailStatusSheetOpen] = useState(false);
  // Tracks a request sent this session so the header badge can flip to "Pending"
  // without a full data reload. Must live here — above all early returns.
  const [requestSent, setRequestSent] = useState(false);
  const [messageStarting, setMessageStarting] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [reportPickerOpen, setReportPickerOpen] = useState(false);
  const afterMenuDismiss = React.useRef<(() => void) | null>(null); const mounted = React.useRef(false); React.useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []); // A block can clear the profile and retire menuOwner, so leaving follows the mounted screen.
  const menuOwner = React.useMemo(() => ({ active: false }), [profile?.id, viewerUserId, isAuthed]);
  React.useLayoutEffect(() => {
    menuOwner.active = true;
    setMoreMenuOpen(false);
    setReportPickerOpen(false);
    return () => { menuOwner.active = false; afterMenuDismiss.current = null; };
  }, [menuOwner]); const menuFocus = useMenuFocusReturn(moreMenuOpen); const dismissMenu = () => { menuFocus.request(); setMoreMenuOpen(false); setReportPickerOpen(false); };
  const presentAfterMenu = (next: () => void) => {
    if (!menuOwner.active || afterMenuDismiss.current) return;
    if (Platform.OS === 'ios') afterMenuDismiss.current = next;
    setMoreMenuOpen(false);
    setReportPickerOpen(false);
    if (Platform.OS !== 'ios') next();
  };
  const insets = useSafeAreaInsets();
  const navBarScrollHandler = useNavBarScrollHandler();
  const bottomInset = usePlainBottomInset();

  // §29 aggregate for THIS viewer — powers the §3 Home previews, the §17 "YOU
  // TWO" Shared-Context entry / §18 Make-a-Plan, and the permitted Memories /
  // Plans the tabs render (F3). All privacy filtering is server-side; a
  // null/own id makes it a no-op. Called before any early return (Rules of Hooks).
  const projection = usePassportProjection(profile?.id ?? null); useProjectionKeptFresh(projection, isAuthed && !!profile && !isOwner);
  // The server said no to this Passport after its name, photo and postcards had come: none of it stays. The page is read again from the
  // beginning, before the next picture is drawn, and shows what the server says now. A block or a report chosen before still goes through.
  const readSince = React.useRef(false), begunAgain = React.useRef<ReturnType<typeof captureObservedOwnerSnapshot>>(null);
  React.useLayoutEffect(() => {
    if (projection.data) readSince.current = true;
    const no = projection.refused ?? null;
    if (!no || !readsPageAgain({ no, answered, readSince: readSince.current })) return;
    begunAgain.current = captureObservedOwnerSnapshot({ loginOnly: true });
    onRefused(no);
  }, [projection.data, projection.refused]); // eslint-disable-line react-hooks/exhaustive-deps
  const stillTheirs = () => menuOwner.active || begunAgain.current?.isCurrent() === true;

  // F7 / §30: which viewer actions this Passport may OFFER comes from the
  // server projection's capabilities.actions — never from `isAuthed`. Fail
  // closed: no projection (anonymous, loading, failed) offers nothing.
  const viewerActions = resolveViewerActions(projection.data, { isOwner });

  // §5 / §31: the §5 state as the SERVER projected it for this viewer, with
  // expiry-on-read — the read-only status sheet must never show a lapsed
  // state as current either. (The card's chip runs the same hook.)
  const currentTravelerState = useCurrentTravelerState(projection.data?.travelerState ?? null);

  // §32 passport_viewed — once the projection is in, so the event carries the
  // server-decided viewerContext. Owners viewing themselves via this route are
  // counted by the owner tab, not here.
  usePassportViewedTelemetry(
    profile?.id ?? null,
    projection.data?.viewerContext ?? null,
    !isOwner && !!profile && !!projection.data,
  );

  const [inviteSheetOpen, setInviteSheetOpen] = useState(false);

  // The travel story, from what this viewer was sent: the public postcards and the projection. Never more.
  const here = currentTravelerState?.city ?? null;
  const told = useMemo(() => (profile ? visitorStory(profile, postcards, projection.data, here) : null), [profile, postcards, projection.data, here]);
  const now = useTripWindowClock(told?.input.trips ?? NO_TRIPS);
  const today = new Date(now).toDateString();
  // A new day, not a new millisecond.
  const story = useMemo(() => (told ? buildTravelStory(told.input, now) : null), [told, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const [openMemoryId, setOpenMemoryId] = useState<string | null>(null);
  // Read from the projection each time: a memory that is no longer shared with this viewer closes.
  const openMemory = openMemoryId ? projection.data?.memories?.find(memory => memory.id === openMemoryId) ?? null : null;
  useEffect(() => { if (openMemoryId && !openMemory) setOpenMemoryId(null); }, [openMemoryId, openMemory]); // and it stays closed when it can be read again
  const pageRef = React.useRef<FlatList<{ key: string }>>(null);
  const tabsY = React.useRef(0);
  const openTab = (key: PassportTabKey) => {
    setTab(key);
    requestAnimationFrame(() => pageRef.current?.scrollToOffset({ offset: Math.max(0, tabsY.current - 12), animated: true }));
  };

  // Fetch the public showcase after profile is resolved.
  // Reset to null immediately so switching between users never shows stale stamps.
  useEffect(() => {
    if (!profile || !username) return;
    let alive = true;
    setShowcaseItems(null);
    getPublicShowcase(username).then((items) => {
      if (alive) setShowcaseItems(items);
    }).catch(() => {
      if (alive) setShowcaseItems(null);
    });
    return () => { alive = false; };
  }, [profile, username]);

  // §32 follow_from_passport — a follow (not an unfollow) initiated here.
  const handleFollowPress = useCallback(async () => {
    if (!profile) return false;
    const wasFollowing = follow.isFollowing;
    const ok = await follow.toggle();
    if (ok && !wasFollowing) trackFollowFromPassport(profile.id);
    return ok;
  }, [profile, follow]);

  const handleMessagePress = useCallback(async () => {
    if (!profile || messageStarting) return;
    setMessageStarting(true);
    try {
      const res = await openDirectThread(profile.id);
      if (res.ok && res.data) {
        // §32 message_from_passport — the thread opened; the message was initiated here.
        trackMessageFromPassport(profile.id);
        const displayName = truncateDisplayName(resolveDisplayName(profile));
        const params = new URLSearchParams({
          threadType: 'direct',
          title: displayName,
          otherUserId: profile.id,
        });
        router.push(`/messages/${res.data.threadId}?${params.toString()}` as any);
      } else {
        Alert.alert("Couldn't start conversation", chatNotOpened(res)); if (res.errorKind === 'forbidden') projection.reload(); // the server said no: what this page may offer is asked again at once
      }
    } finally {
      setMessageStarting(false);
    }
  }, [profile, messageStarting, projection.reload]);

  const handleMorePress = useCallback(() => {
    if (!profile) return;
    afterMenuDismiss.current = null;
    setMoreMenuOpen(true);
  }, [profile]);

  const handleReportPress = useCallback(() => {
    setReportPickerOpen(true);
  }, []);

  const handleBlockPress = useCallback(() => {
    if (!profile) return;
    const displayName = truncateDisplayName(resolveDisplayName(profile));
    let confirmed = false;
    Alert.alert(`Block ${displayName}?`,
      "They won't be able to message you, follow you, or see your profile.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block', style: 'destructive',
          onPress: async () => {
            if (confirmed || !stillTheirs()) return;
            confirmed = true;
            const res = await blockUser(profile.id).catch(() => ({ ok: false, error: undefined }));
            if (res.ok) {
              if (mounted.current) router.canGoBack() ? router.back() : router.replace('/(tabs)/' as any);
            } else {
              Alert.alert('There was a problem', errorCopy(res.error, 'Could not block user'));
            }
          },
        },
      ],
    );
  }, [profile, menuOwner]);

  async function doReport(reason: ReportReason) {
    if (!profile) return;
    const res = await submitReport({ targetUserId: profile.id, reason }).catch(() => ({ ok: false, error: undefined }));
    if (!stillTheirs()) return;
    if (res.ok) Alert.alert('Report submitted', 'Thank you for helping keep the community safe.');
    else Alert.alert('Could not submit report', errorCopy(res.error, 'Please try again.'));
  }

  // ── Render states ──────────────────────────────────────────────────────────

  if (loading) {
    return (
      <View style={vs.container}>
        <PassportViewerBar title={formatHandle(username) ?? 'Passport'} onBack={returnFromPassport} />
        <PassportCover {...PASSPORT_COVER} overlap={COVER_LAP} />
        <PassportWaitingPage />
      </View>
    );
  }

  if (notFound) {
    return (
      <PassportClosedPage
        title="Not found"
        onBack={returnFromPassport}
        scene="road"
        lead="No one"
        accent="here"
        body={`@${username} doesn't exist.`}
        action={{ label: 'Go home', onPress: () => router.replace('/(tabs)/' as any) }}
      />
    );
  }

  if (isPrivate && !isFriend) {
    // The passport header (avatar, name, @handle) is always public.
    // Build a minimal PublicProfile so PassportIdentityCard can render it;
    // null bio/location/interests simply won't render in the card.
    const wallPreviewId = previewProfile?.id ?? privateProfileId ?? '';
    const wallPreviewHandle = previewProfile?.handle ?? username ?? null;
    const minProfile: PublicProfile = {
      id: wallPreviewId,
      username: wallPreviewHandle,
      displayName: previewProfile?.displayName ?? null,
      bio: null,
      avatarUrl: previewProfile?.avatarUrl ?? null,
      homeCity: null,
      homeCountry: null,
      travelStyle: null,
      interests: [],
      verified: false,
      verificationStatus: 'unverified',
      verifiedAt: null,
      passportVisibility: 'private',
      createdAt: null,
    };
    return (
      <View style={vs.container}>
        <PassportViewerBar title={formatHandle(username) ?? 'Passport'} onBack={returnFromPassport} />
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: bottomInset + 32 }}>
          <PassportCover {...PASSPORT_COVER} overlap={COVER_LAP} />
          {/* Header always visible — private only gates the content below */}
          <View style={vs.lapped}>
            <PassportIdentityCard
              profile={minProfile}
              isOwner={false}
            />
          </View>
          {/* Lock message + Add Friend CTA */}
          <PassportSealedPage
            userId={wallPreviewId}
            pending={friendRequestPending || requestSent}
            isOwnProfile={isOwner}
            onRequestSent={() => setRequestSent(true)}
          />
        </ScrollView>
      </View>
    );
  }

  if (isBlocked) {
    return (
      <PassportClosedPage
        title={formatHandle(username) ?? 'Passport'}
        onBack={returnFromPassport}
        lead="Passport"
        accent="unavailable"
        body="This profile isn't available to you."
      />
    );
  }

  if (error || !profile || !story || !told) {
    return (
      <PassportClosedPage
        title="Passport"
        onBack={returnFromPassport}
        lead="Couldn't load"
        accent="Passport"
        body="Check your connection."
        action={{ label: 'Try again', onPress: reload }}
      />
    );
  }

  // ── Visitor stats ──────────────────────────────────────────────────────────
  // Countries/cities must not be derived from postcards alone (BZ): most
  // postcards never carry a tagged location, so a user with real earned
  // stamps but zero geotagged postcards showed 0/0 here while the owner's
  // own passport view (backed by /me/passport/stats, which counts from
  // stamps) correctly showed 1+. Union in the public stamp showcase's
  // city/country fields so both views count from the same underlying facts.
  const countries = new Set([
    ...postcards.map((c) => c.locationCountry).filter(Boolean),
    ...(showcaseItems ?? []).map((s) => s.country).filter(Boolean),
  ]).size;
  const cities = new Set([
    ...postcards.map((c) => c.locationCity).filter(Boolean),
    ...(showcaseItems ?? []).map((s) => s.city).filter(Boolean),
  ]).size;

  // A wall that did not load, or that this visitor may not see, was not counted: a 0 would say there is nothing.
  const uncounted = postcardSentinel !== null || postcardsLoading; const readAgain = postcardSentinel === 'load_failed' ? reload : undefined;
  const visitorStats = [
    { n: uncounted ? '—' : postcards.length, label: 'Postcards' },
    { n: uncounted && !countries ? '—' : countries, label: 'Countries' },
    { n: uncounted && !cities ? '—' : cities, label: 'Cities' },
    { n: follow.followersCount ?? '—', label: 'Followers', onPress: isAuthed ? () => router.push(`/followers?userId=${profile.id}&title=${encodeURIComponent(name)}` as any) : undefined },
  ];

  const name = truncateDisplayName(resolveDisplayName(profile));

  return (
    <View style={vs.container}>
      <PassportViewerBar
        title={name}
        onBack={returnFromPassport}
        right={isAuthed && !isOwner ? (
          <Pressable ref={menuFocus.opener} accessibilityRole="button" accessibilityState={{ expanded: moreMenuOpen }} aria-expanded={moreMenuOpen} style={({ pressed }) => [vs.moreBtn, pressed && vs.pressed]} onPress={handleMorePress} hitSlop={8} accessibilityLabel="More options">
            <MoreHorizontal size={25} strokeWidth={2.3} color={brand.paper} />
          </Pressable>
        ) : undefined}
      />

      {/* Overflow menu — Modal-based (not Alert.alert, which doesn't render
          multi-button dialogs reliably on web) */}
      <Modal
        testID="passport-actions"
        visible={moreMenuOpen}
        transparent
        animationType="fade"
        onRequestClose={dismissMenu}
        onDismiss={() => {
          const next = afterMenuDismiss.current;
          afterMenuDismiss.current = null;
          menuFocus.onDismiss(); next?.();
        }}
      >
        <View testID="passport-actions-content" style={[vs.menuOverlay, { paddingTop: insets.top + 54 }]} accessibilityViewIsModal onAccessibilityEscape={dismissMenu}>
          <Pressable style={StyleSheet.absoluteFill} accessible={false}
            onPress={dismissMenu} />
          <View style={vs.menuColumn} pointerEvents="box-none">
            <View style={vs.menuCard}>
              {reportPickerOpen ? (
                (['spam', 'harassment', 'fake_account', 'other'] as ReportReason[]).map((reason) => (
                  <Pressable
                    key={reason}
                    accessibilityRole="button"
                    style={({ pressed }) => [vs.menuItem, pressed && vs.menuItemPressed]}
                    onPress={() => presentAfterMenu(() => void doReport(reason))}
                  >
                    <Text style={vs.menuItemText}>
                      {reason === 'spam' ? 'Spam'
                        : reason === 'harassment' ? 'Harassment'
                        : reason === 'fake_account' ? 'Fake account'
                        : 'Other'}
                    </Text>
                  </Pressable>
                ))
              ) : (
                <>
                  <Pressable accessibilityRole="button" style={({ pressed }) => [vs.menuItem, pressed && vs.menuItemPressed]} onPress={handleReportPress}>
                    <Flag size={20} strokeWidth={2.2} color={brand.ink} />
                    <Text style={vs.menuItemText}>Report</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" style={({ pressed }) => [vs.menuItem, pressed && vs.menuItemPressed]}
                    onPress={() => presentAfterMenu(handleBlockPress)}>
                    <Ban size={20} strokeWidth={2.2} color="#B91C1C" />
                    <Text style={[vs.menuItemText, { color: '#B91C1C' }]}>Block</Text>
                  </Pressable>
                </>
              )}
              <Pressable accessibilityRole="button" style={({ pressed }) => [vs.menuItem, pressed && vs.menuItemPressed]}
                onPress={dismissMenu}>
                {reportPickerOpen ? null : <X size={20} strokeWidth={2.2} color={brand.ink} />}
                <Text style={vs.menuItemText}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <PassportScrollView
        scrollRef={pageRef}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: bottomInset + 24 }}
        showsVerticalScrollIndicator={false}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
      >
        <PassportCover {...PASSPORT_COVER} overlap={COVER_LAP} />

        {/* ── Passport Identity Card ── */}
        <View style={vs.lapped}>
        <PassportIdentityCard
          profile={profile}
          isOwner={false}
          hasHighlights={ringState?.hasActive}
          allHighlightsViewed={ringState?.allViewed}
          onHighlightRingPress={ringState?.hasActive ? () => setHighlightViewerOpen(true) : undefined}
          // F7 / §30: every viewer action is gated on the SERVER projection's
          // capabilities.actions (resolveViewerActions), never on isAuthed.
          isFollowing={viewerActions.canFollow ? follow.isFollowing : undefined}
          followLoading={viewerActions.canFollow ? (follow.loading || follow.toggling) : undefined}
          onFollowPress={viewerActions.canFollow ? handleFollowPress : undefined}
          onMessagePress={viewerActions.canMessage ? handleMessagePress : undefined}
          onInviteTripPress={viewerActions.canInviteTrip ? () => setInviteSheetOpen(true) : undefined}
          // §3 / §9: the trust summary the server projected FOR THIS VIEWER —
          // the number only where the server exposed it, else the label; the
          // drill-down opens Trust & Credentials for this traveler (§2 viewer nav).
          trustScore={projection.data?.trust?.score ?? undefined}
          trustLabel={projection.data?.trust?.label ?? undefined}
          onTrustInfo={
            viewerActions.canViewTrust && projection.data?.trust
              ? () => router.push(trustHref(profile.id) as never)
              : undefined
          }
          countriesVisited={countries}
          // §5: the server-projected current state (never client-derived).
          travelerState={projection.data?.travelerState ?? null}
          onTravelerStatePress={currentTravelerState ? () => setAvailStatusSheetOpen(true) : undefined}
        />
        </View>
        <PassportStatsRow
          profile={profile}
          isOwner={false}
          overrideStats={visitorStats}
        />

        {/* ── Who they are, in the words of their profile ── */}
        <PassportTravelerWords profile={profile} />

        {/* ── Circle — mutual connections (visitor only) ── */}
        {!isOwner && <View style={vs.circle}><CircleSection targetUserId={profile.id} /></View>}

        {/* ── The story so far ──
             The recent stamps, the next trip and the memories of the projection are told here, with the postcards.
             Its stamps have no page of their own to open: the projection sends no ids for them. Without an account
             nothing but the postcards may be read, so an empty story would say more than we know: it is left out. */}
        {isAuthed || !story.blank || postcardSentinel === 'load_failed' ? (
          <PassportStory
            story={story}
            now={now}
            name={name}
            loading={(projection.loading || postcardsLoading) && story.blank}
            unreadable={(isAuthed && !!projection.error) || postcardSentinel === 'load_failed'}
            onRetry={() => { projection.reload(); if (postcardSentinel === 'load_failed') reload(); }}
            olderStamps={told.olderStamps}
            onOpenMemory={(memory) => setOpenMemoryId(memory.id)}
            onOpenPostcards={() => openTab('postcards')}
            onOpenTrips={() => openTab('plans')}
          />
        ) : null}

        {/* ── §3 Passport Home previews + §17/§18 viewer affordances ──
             The Featured Journey, plus (for a non-owner viewer) the "YOU TWO"
             Shared-Context entry and the capability-gated Make-a-Plan action. The
             recent stamps, the next trip and the memories are in the story above.
             Reads the shared projection
             fetched above; fails soft to nothing when the aggregate is
             unavailable. This is what makes SharedContextScreen reachable (F1). */}
        <PassportHomePreviews
          userId={profile.id}
          isOwner={isOwner}
          otherName={name}
          hookOverride={projection}
          besideStory
        />

        {/* ── Featured stamps showcase (public, read-only) ── */}
        {isFlagEnabled('stamp_showcase_enabled') && showcaseItems && showcaseItems.length > 0 && (
          <PassportStampShowcase
            visitor
            items={showcaseItems}
            onPress={(item) => {
              router.push(`/stamp/${item.userStampId}` as any);
            }}
          />
        )}

        {/* ── Document-style tab bar — order from owner's saved preference ── */}
        {(() => {
          // The travel map is read for the person who looks (GET /me/passport/map). On somebody else's passport it
          // would show the viewer's own countries and cities under that person's name, so only its owner gets it.
          const tabOrder = resolveTabOrder(profile.passportTabOrder).filter(key => key !== 'destinations' && (isOwner || key !== 'map'));
          return (
            <View onLayout={({ nativeEvent }) => { tabsY.current = nativeEvent.layout.y; }}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={vs.tabBar}
                contentContainerStyle={vs.tabBarContent}
              >
                {tabOrder.map((key) => (
                  <Pressable
                    accessibilityRole="tab"
                    accessibilityState={{ selected: Boolean(tab === key) }} aria-selected={tab === key}
                    key={key} style={({ pressed }) => [vs.tabItem, tab === key && vs.tabItemActive, pressed && vs.pressed]} onPress={() => setTab(key)}>
                    <Text style={[vs.tabText, tab === key && vs.tabTextActive]}>{TAB_LABELS[key]}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              <View>
                {tab === 'postcards' && <PostcardsTab postcards={postcards} isOwner={false} sentinel={postcardSentinel ?? undefined} loading={postcardsLoading} onRetry={readAgain} />}
                {tab === 'stamps'    && <StampsTab stamps={[]} viewingUsername={username} viewingUserId={profile?.id} />}
                {tab === 'map' && isOwner && (postcardSentinel ? <MapSentinelView kind={postcardSentinel} onRetry={readAgain} /> : <MapTab postcards={postcards} />)}
                {/* F3: render the memories/plans THIS viewer is permitted to
                    see from the server-filtered projection (not a hardcoded []).
                    The projection returns nothing when the owner hasn't shared
                    any with this viewer, so an unpermitted viewer still sees a
                    clear empty state — read-only, never the owner's edit tab. */}
                {tab === 'memories'  && (<>
                  <PassportViewerMemoriesList
                    memories={projection.data?.memories ?? []}
                    loading={projection.loading} onRetry={isAuthed && projection.error ? projection.reload : undefined}
                  />
                  <ProfileMemoryAlbums userId={profile.id} /></>)}
                {tab === 'plans'     && (
                  <PassportViewerPlansList
                    plans={projection.data?.upcomingPlans ?? []}
                    loading={projection.loading} onRetry={isAuthed && projection.error ? projection.reload : undefined}
                  />
                )}
              </View>
            </View>
          );
        })()}
      </PassportScrollView>

      {openMemory ? <MemoryDetail memory={openMemory} onClose={() => setOpenMemoryId(null)} /> : null}

      <HighlightViewer
        visible={highlightViewerOpen}
        highlights={ringState?.highlights ?? []}
        onClose={() => setHighlightViewerOpen(false)}
      />

      {/* ── §3 viewer action: Invite to trip (mounted only when the server
           projection said can_invite_trip — see onInviteTripPress above) ── */}
      {viewerActions.canInviteTrip ? (
        <TripInvitePickerSheet
          visible={inviteSheetOpen}
          onClose={() => setInviteSheetOpen(false)}
          subjectId={profile.id}
          subjectName={name}
          viewerUserId={viewerUserId ?? null}
        />
      ) : null}

      {/* ── Read-only §5 traveler-state sheet (public view) — the SERVER-projected
           state, expiry-on-read; never a client-derived status. ── */}
      <Modal
        visible={availStatusSheetOpen && !!currentTravelerState}
        transparent
        animationType="fade"
        onRequestClose={() => setAvailStatusSheetOpen(false)}
      >
        <View style={[vs.sheetBackdrop, { paddingBottom: insets.bottom + 16 }]}>
          <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={() => setAvailStatusSheetOpen(false)} />
          <View style={vs.sheetCard} testID="traveler-state-sheet">
            <View style={vs.sheetDot} />
            <View style={vs.sheetText}>
              <Text style={vs.sheetPrimary}>
                {currentTravelerState?.label ?? ''}
              </Text>
              {currentTravelerState?.city ? (
                <Text style={vs.sheetSecondary}>{currentTravelerState.city}</Text>
              ) : null}
              {projection.data?.availability?.openToPlans ? (
                <Text style={vs.sheetSecondary}>Open to plans</Text>
              ) : null}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close traveler status" onPress={() => setAvailStatusSheetOpen(false)} hitSlop={8} style={({ pressed }) => [vs.sheetClose, pressed && vs.pressed]}>
              <X size={24} strokeWidth={2.3} color={brand.ink} />
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const vs = StyleSheet.create({
  // One column on a wide window, as wide as the traveler's own page beside the sidebar.
  container: { flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center', backgroundColor: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  // The first page of the passport, over the lower edge of the cover. The page has a top margin of its own.
  lapped: { marginTop: -COVER_LAP },
  circle: { marginTop: 14 },
  moreBtn: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },

  menuOverlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.5)' },
  menuColumn: { width: '100%', maxWidth: 720, alignSelf: 'center', alignItems: 'flex-end', paddingRight: 12 },
  menuCard: { backgroundColor: brand.paper, borderRadius: corner.tile, minWidth: 230, maxWidth: 340, paddingVertical: 8, overflow: 'hidden' },
  menuItem: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 12, paddingHorizontal: 20 },
  menuItemPressed: { backgroundColor: brand.soft },
  menuItemText: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.ink, flexShrink: 1 },

  tabBar: { marginTop: 40, marginBottom: 18 },
  tabBarContent: { flexDirection: 'row', paddingHorizontal: 16, gap: 6 },
  tabItem: { minHeight: 46, justifyContent: 'center', paddingHorizontal: 17, borderRadius: 23, backgroundColor: brand.soft },
  tabItemActive: { backgroundColor: brand.ink },
  tabText: { ...voice.button, color: brand.ink },
  tabTextActive: { color: brand.paper },

  /* Read-only traveler status sheet */
  sheetBackdrop: { flex: 1, backgroundColor: 'rgba(20,20,22,0.5)', justifyContent: 'flex-end', alignItems: 'center', paddingHorizontal: 12 },
  sheetCard: { width: '100%', maxWidth: 560, flexDirection: 'row', alignItems: 'flex-start', gap: 14, backgroundColor: brand.paper, borderRadius: corner.card, paddingLeft: 22, paddingRight: 12, paddingTop: 18, paddingBottom: 24 },
  // Green is the state itself: it is live.
  sheetDot: { width: dot.s12, height: dot.s12, borderRadius: dot.s12 / 2, backgroundColor: '#22C55E', marginTop: 16 },
  sheetText: { flex: 1, paddingTop: 6, gap: 4 },
  sheetPrimary: { ...voice.section, color: brand.ink },
  sheetSecondary: { fontSize: 17, lineHeight: 23, fontWeight: '500', color: brand.secondary },
  sheetClose: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
});

// Testing mode WP-06 (HM-F14): the `memories` albums this viewer may see, under the
// passport entries on the Memories tab. Imported at the TAIL so no line above moves.
import { ProfileMemoryAlbums } from '../../src/features/memories/social/ProfileMemoryAlbums.tsx';
