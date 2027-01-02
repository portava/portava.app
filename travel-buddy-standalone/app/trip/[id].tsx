import { EventMenuScrollView } from '../../src/features/eventMenu/EventMenuScrollView.tsx'; import { showAlert } from '../../src/lib/showAlert.ts';
import React, { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary';
import { View, Text, ScrollView, Pressable, ActivityIndicator, StyleSheet, Alert, Platform, Share, RefreshControl, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { CachedImage } from '../../src/components/CachedImage';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'; import { clearPostAuthRedirect, getPostAuthRedirect, setPostAuthRedirect } from '../../src/lib/postAuthRedirect.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Bell, Check, ChevronLeft, Link2, MapPin, MessageCircle, Pencil, Radio, ShieldCheck, UserPlus, Users } from 'lucide-react-native';
import { PortavaShareIcon } from '../../src/components/icons/PortavaShareIcon';
import { useRentABuddyFlag } from '../../src/hooks/useRentABuddyFlag';
import { useScreenTiming } from '../../src/hooks/useScreenTiming';
import { useNextBestAction } from '../../src/hooks/useNextBestAction';
import { LayoverModeSheet } from '../../src/components/layover/LayoverModeSheet'; import { TripLayoverConnectionsCard } from '../../src/features/trips/layover/TripLayoverConnectionsCard.tsx'; import { TripRunningLayover } from '../../src/features/trips/layover/TripRunningLayover.tsx'; import { useTripLayovers } from '../../src/features/trips/layover/useTripLayovers.ts'; // census-layover L267 / L11: the trip's flights, its connections and their layover status
import type { ReadinessRead, ReadinessSummary } from '../../src/services/tripIntel';
import {
  TripHero, TodayNextUp, TripSavedPlacesSection,
  CompassTripBrief, CompassBriefErrorBoundary, TripPostsSection,
  TripCrewSection, TripMapPreview,
} from '../../src/components/TripPage';
import { ActiveSafeReturnCard } from '../../src/components/safeReturn/ActiveSafeReturnCard';
import { TripHeartbeatCard } from '../../src/components/compass/TripHeartbeatCard';
import { SafeReturnSetupSheet } from '../../src/components/safeReturn/SafeReturnSetupSheet';
import { SafeReturnFrame } from '../../src/components/safeReturn/SafeReturnFrame';
import { SafeReturnCheckingSign } from '../../src/components/safeReturn/SafeReturnCheckingSign';
import { endSafeReturnCheck, useSafeReturnSetup } from '../../src/components/safeReturn/useSafeReturnSetup';
import { useTimerReadOnReturn, useTripSafeReturn } from '../../src/features/trips/planning/useTripSafeReturn';
import { useTripPlanFocus } from '../../src/features/trips/planning/useTripPlanFocus';
import {TripContinuity} from '../../src/features/trips/planning/TripContinuity.tsx';
import { WholeTrailReviews } from '../../src/features/trips/planning/WholeTrailReviews';
import { TripPlanSection, type PlanAdd } from '../../src/features/trips/planning/TripPlanSection'; import { planCategoryOf } from '../../src/features/trips/planning/planCategory.ts';
import { NeighborhoodMatchSection } from '../../src/components/trip/NeighborhoodMatchSection';
import { TripAvailabilitySection } from '../../src/components/TripAvailabilitySection';
import { TripReservationsSection } from '../../src/components/trip/TripReservationsSection';
import { ReviewsSection } from '../../src/components/ReviewsSection';
import { TripBudgetSection } from '../../src/components/trip/TripBudgetSection';
import { DailyBriefCard } from '../../src/components/DailyBriefCard';
import { TripReadinessCard } from '../../src/components/trip/TripReadinessCard';
import { fetchTripPlan } from '../../src/features/trips/planning/tripPlan';
import { shareCardRead } from '../../src/features/trips/planning/shareCardRead';
import { fetchTripFeasibility } from '../../src/features/trips/planning/tripFeasibility';
import { fetchTripDecisions } from '../../src/features/trips/planning/tripDecisions';
import { TripFeasibilityCard } from '../../src/features/trips/planning/TripFeasibilityCard'; import { TripTransportPolicyCard } from '../../src/features/trips/planning/TripTransportPolicyCard.tsx'; import { TripBallotsCard } from '../../src/features/trips/planning/TripBallotsCard.tsx';
import { TripCrewPresenceCard } from '../../src/features/trips/crew/TripCrewPresenceCard'; import { OwnCrewShare } from '../../src/features/trips/crew/CrewMapSection.tsx'; import { TripGeofenceCard } from '../../src/features/trips/crew/TripGeofenceCard.tsx'; import { JoinRequestsList } from '../../src/features/trips/joinRequests/JoinRequestsList.tsx';
import { TripDecisionsCard } from '../../src/features/trips/planning/TripDecisionsCard'; import { TripDecisionComposer } from '../../src/features/trips/planning/TripDecisionComposer.tsx'; // census-trips TR85/TR86: the product writer for decision tasks and risks
import { TripStageSpineCard } from '../../src/components/trip/TripStageSpineCard'; import { TripStructureComposer } from '../../src/features/trips/planning/TripStructureComposer.tsx'; import { tripTimezoneOf } from '../../src/features/trips/planning/tripStructureEntries.ts'; import { TripPlanPrivacyCard } from '../../src/features/trips/planning/TripPlanPrivacyCard.tsx'; import { foundInSearch } from '../../src/features/trips/planning/tripPlanPrivacy.ts'; import { TripStageControls } from '../../src/features/trips/stages/TripStageControls.tsx'; import { TripPlanAttendanceCard } from '../../src/features/trips/plans/TripPlanAttendanceCard.tsx'; // census-trips TR78/TR79/TR81/TR84 writers; TR116 plan privacy; TR13/TR65 stage dates + lifecycle; TR149 attendance
import { TripMapLayersCard } from '../../src/features/trips/map/TripMapLayersCard'; import { PrivatePlacesCard } from '../../src/features/trips/anchors/PrivatePlacesCard.tsx';
import { TripTodayCard } from '../../src/features/trips/today/TripTodayCard.tsx';
import { TripTimelineConflictsCard } from '../../src/features/trips/timeline/TripTimelineConflictsCard.tsx';
import { TripFareFollowup } from '../../src/features/trips/planning/TrailFarePayments';
import { TripCloseoutCard } from '../../src/features/trips/closeout/TripCloseoutCard.tsx'; import { TripPostTripCard } from '../../src/features/trips/closeout/TripPostTripCard.tsx';
import { TripOfflineCard } from '../../src/features/trips/offline/TripOfflineCard.tsx'; import { TripSharedContentSection } from '../../src/features/trips/sharedContent/TripSharedContentSection.tsx';
import { TripRescueEntry } from '../../src/features/trips/disruption/TripRescueEntry.tsx'; import { TripRegroupCard } from '../../src/features/trips/crew/TripRegroupCard.tsx'; import { TripFreeTimeCard } from '../../src/features/trips/opportunities/TripFreeTimeCard.tsx'; import { TripReplanCard } from '../../src/features/trips/opportunities/TripReplanCard.tsx';
import { BeforeYouGoSection } from '../../src/components/trip/BeforeYouGoSection';
import { TripFsqPlacesSection } from '../../src/components/trip/TripFsqPlacesSection';
import { TripDestinationInfoCard } from '../../src/components/trip/TripDestinationInfoCard';
import { toFsqCityKey } from '../../src/utils/fsqCityKey';
import { ConciergeCommandBar, type ConciergeCommandBarHandle, type TelegraphStep } from '../../src/components/ConciergeCommandBar';
import { MeetupCreationSheet } from '../../src/components/MeetupCreationSheet';
import { tripWindowEnded } from '../../src/lib/tripCalendar.ts';
import { TripInviteSheet } from '../../src/components/TripInviteSheet';
import { TripInviteLinksSheet } from '../../src/components/TripInviteLinksSheet';
import type { TripDetail } from '../../src/types/models';
import { useSession } from '../../src/context/SessionContext';
import { useTrip, usePendingTripInvites } from '../../src/hooks/useBackend';
import { openTripChat } from '../../src/services/messaging';
import { TripMemorySection } from '../../src/features/memories/TripMemorySection.tsx';
import { getEventsNearTrip, type EventSummary } from '../../src/services/events';
import { createInviteLink, getTripMemberRole, fetchTripPrivatePreview } from '../../src/services/trips'; import { TripLifecycleCard } from '../../src/features/trips/lifecycle/TripLifecycleCard.tsx'; import { readTripPlace, runLifecycleAction } from '../../src/features/trips/lifecycle/tripLifecycle.ts'; import { forgetTripCopy } from '../../src/features/trips/offline/tripOffline.ts'; import { intentKey } from '../../src/features/trips/shared/tripApi.ts';
import { PrivateTripCard, type PrivateTripPreview } from '../../src/components/privacy/PrivateTripCard';
import { getCanonicalPlace } from '../../src/services/places';
import type { CanonicalPlace } from '../../src/types/canonicalPlace';
import { color, avatar } from '../../src/theme/tokens';
import { brand, corner, displayText, voice } from '../../src/theme/brand';
import { CityPhoto } from '../../src/components/ui/CityPhoto';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar';
import { PhotoShade } from '../../src/components/events/PhotoShade';
import { TripMembersSheet } from '../../src/components/TripMembersSheet';
import { ReadinessStrip } from '../../src/components/trip/TripFront.tsx';
import { TripLoading, TripNotice } from '../../src/components/trip/TripStates';
import { inTurn, InOrder, TODAY_NAME, TripBar, tripBarRoom, tripStage, useChapters, type ChapterKey, type TripBarHandle } from '../../src/components/trip/tripChapters'; import { useTodayIn } from '../../src/lib/tripDayCount.ts';
import { Chapter, PhotoChapter, SIDE, TripRow } from '../../src/features/trips/shared/tripLook.tsx';
import { CrewFaces } from '../../src/features/trips/crew/CrewFaces.tsx';
import { cityPhotoUri } from '../../src/lib/visuals/cityPhotos';
import { eventWhen } from '../../src/lib/eventDateTime.ts';
import { useStampToast } from '../../src/components/stamps/StampEarnedToast';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset';
import { useTripClock } from '../../src/features/trips/shared/useTripClock.ts'; import { settleThen } from '../../src/lib/settleThen.ts';
import { canonicalUrl } from '../../src/constants/canonicalUrl'; import { withLink } from '../../src/lib/shareLink.ts'; import { useFeatureFlags } from '../../src/context/FeatureFlagsContext.tsx';
import { TripRoamPanel } from '../../src/features/trips/TripRoamPanel'; import { InterruptedRoamActions } from '../../src/features/roam/InterruptedRoamActions.tsx'; // withdrawing stays possible while the panel is switched off
import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch';
import { useEventMenuRevision } from '../../src/services/eventMenuRevision.ts';
import { useVisibleEvent } from '../../src/features/eventMenu/useVisibleEvent';
import { EventSession } from '../../src/features/eventMenu/EventSession';
import { useScreenFocused } from '../../src/hooks/useScreenFocused'; import { errorCopy } from '../../src/lib/errorCopy.ts';
function TripDetailScreen() {
  const eventOwnerEpoch=useInputAccountEpoch();
  const [eventRevision, refreshEventMenu] = useState(0);
  // `focus` lets another route deep-link into a section of this screen rather
  // than the top of it: 'plan', used by app/plan/[id] — a trip's plan has no
  // route of its own, it is a section here — and 'invite' (see below).
  const { id, focus } = useLocalSearchParams<{ id: string; focus?: string }>();
  const insets = useSafeAreaInsets();
  const { configured, isAuthed, userId } = useSession();
  const { enabled: rentBuddyEnabled } = useRentABuddyFlag();
  const { markFirstContent, epoch } = useScreenTiming('TripDetail');
  const { checkForNewStamps } = useStampToast();
  const navBarScrollHandler = useNavBarScrollHandler();
  const bottomInset = usePlainBottomInset();
  const live = configured && isAuthed;
  // §17.2's mode as the Today card last read it; §17.3's entry mounts under it when not NORMAL.
  const [attentionMode, setAttentionMode] = useState<string | null>(null); const [canonicalTripPlace, setCanonicalTripPlace] = useState<CanonicalPlace | null>(null);
  const { data: realTrip, accessRevision, editBuffer, refreshDelayed, loading, error: tripError, reload: reloadTrip } = useTrip(live ? id : undefined); const { todayDate, windowEnded, displayStatus } = useTripClock(realTrip);
  const tripDay = useTodayIn(realTrip?.timezone); // todayDate is the day in UTC, which the daily brief and its dismissals are kept under
  const readFor = JSON.stringify([userId, eventOwnerEpoch, id, accessRevision]); const cardReads = React.useMemo(() => live && userId ? {
    feasibility: shareCardRead(fetchTripFeasibility, readFor),
    decisions: shareCardRead(fetchTripDecisions, readFor),
    plan: shareCardRead(fetchTripPlan, readFor),
  } : undefined, [live, userId, readFor]);
  // An invite can replace the only route. Keep prior history when it exists.
  const returnFromTrip = useCallback(() => {
    if (router.canGoBack()) router.back(); else router.replace('/(tabs)/trips' as any);
  }, []);
  // Next best action (Trip Brain wave) — fail-soft null when the server flag
  // is off or the request fails, so TodayNextUp keeps its empty state.
  const { action: nextBestAction } = useNextBestAction(live ? id : null); const [planEmpty, setPlanEmpty] = useState(false);

  // Perf timing: fire on every focus cycle when trip data is loaded.
  // epoch increments on each focus so warm opens fire even without data changes.
  const hasTrip = !!realTrip; useEffect(() => {
    if (hasTrip) markFirstContent();
  }, [epoch, hasTrip, markFirstContent]);
  /** Where signing in from a shared link comes back to. */
  const here = `/trip/${encodeURIComponent(id ?? '')}`; useEffect(() => { if (hasTrip && getPostAuthRedirect() === here) clearPostAuthRedirect(); }, [hasTrip, here]);

  // ── Canonical place linked to this trip's destination ─────────────────────
  // Loads the place name for the "See destination" link row.  Fail-soft: a
  // missing or erroring fetch leaves canonicalTripPlace as null and omits the
  // link — the rest of the trip screen is unaffected.
  useEffect(() => {
    // NOTE: the trip service exposes this as `destinationPlaceId` (from the
    // `destination_place_id` column) — `canonicalPlaceId` is not a field the
    // API ever returns, so reading it always left this CTA permanently dead.
    const placeId = (realTrip as any)?.destinationPlaceId as string | undefined;
    if (!placeId) { setCanonicalTripPlace(null); return; }
    let cancelled = false;
    getCanonicalPlace(placeId)
      .then((place) => { if (!cancelled) setCanonicalTripPlace(place); })
      .catch(() => { if (!cancelled) setCanonicalTripPlace(null); });
    return () => { cancelled = true; };
  }, [(realTrip as any)?.destinationPlaceId]);
  const { invites } = usePendingTripInvites();
  const isPendingInvite = live ? invites.some((inv) => inv.tripId === id) : false;
  const pageScrollRef    = useRef<ScrollView>(null);
  const commandBarRef    = useRef<ConciergeCommandBarHandle>(null);
  const commandBarY      = useRef<number>(0);
  // canonicalTripPlace (declared above its effect, or the compiler skips this
  // screen): the place linked to this trip's destination, loaded when
  // realTrip.destinationPlaceId is set.
  const [chatLoading, setChatLoading] = useState(false);
  const pendingChat = useRef<AbortController | null>(null);
  useFocusEffect(useCallback(() => {
    if (id) setChatLoading(false);
    return () => {
      pendingChat.current?.abort();
      pendingChat.current = null;
    };
  }, [id]));
  const [inviteTarget, setInviteTarget] = useState<string | null>(null);
  const inviteOwner = isAuthed && userId && realTrip && realTrip.id === id && realTrip.ownerId === userId
    && !windowEnded ? JSON.stringify([id, userId]) : null;
  useEffect(() => { setInviteTarget(null); }, [inviteOwner]);
  // `focus=invite` (Live Pulse's "Invite" on a trip you host) opens the same
  // Invite sheet as the Invite button above, once per arrival, after the trip
  // has loaded. A co-host or an ended trip gets no Invite button, so say why
  // rather than land on a page without the thing the card offered.
  const inviteArrival = useRef<string | null>(null);
  useEffect(() => {
    if (focus !== 'invite' || !id) { inviteArrival.current = null; return; }
    if (inviteArrival.current === id || !live || !userId || !realTrip || realTrip.id !== id) return;
    inviteArrival.current = id;
    if (inviteOwner) setInviteTarget(inviteOwner);
    else showAlert('Invite not available', tripWindowEnded(realTrip)
      ? 'This trip has ended, so it no longer takes new invites.'
      : 'Only the trip owner can invite people to this trip.');
  }, [focus, id, live, userId, realTrip, inviteOwner]);
  const [linksSheetOpen, setLinksSheetOpen] = useState(false); const [membersOpen, setMembersOpen] = useState(false);
  const [crewRefreshKey, setCrewRefreshKey] = useState(0); const [decisionsKey, setDecisionsKey] = useState(0); const [stagesKey, setStagesKey] = useState(0); // a decision task, risk or goal just added: re-read the board; a stage, leg or commitment: re-read the spine
  const [meetupDraft, setMeetupDraft] = useState<{ date?: string; title?: string; made?: () => void } | null>(null);
  const planAdd = useRef<PlanAdd | null>(null);
  const [layoverOpen, setLayoverOpen] = useState(false);
  const [gapDays, setGapDays] = useState<string[]>([]);
  const [gapDestination, setGapDestination] = useState('');
  const safeReturn = useTripSafeReturn(live ? userId ?? null : null, id);
  useTimerReadOnReturn(safeReturn.refresh);
  const activeSafeReturnSession = safeReturn.session && (safeReturn.session.tripId === id || safeReturn.session.tripId === null)
    ? safeReturn.session : null;
  const safeReturnSetup = useSafeReturnSetup(safeReturn.refresh);
  // iOS loses the setup form beside another sheet, for good. Opening one of this page's own calls the check off, as in the plan.
  const sheetOpen = layoverOpen || linksSheetOpen || membersOpen || meetupDraft !== null || (inviteTarget !== null && inviteTarget === inviteOwner);
  useLayoutEffect(() => { if (sheetOpen) endSafeReturnCheck(); }, [sheetOpen]);
  const [planSafeReturnSign, setPlanSafeReturnSign] = useState<string | null>(null);
  const [completingTrip, setCompletingTrip] = useState(false);
  const [shareLoading, setShareLoading] = useState(false);
  const [pageRefreshing, setPageRefreshing] = useState(false);
  // Each pull gets a distinct request, including pulls before the last reply.
  // Zero means no outstanding request, including on unrelated card remounts.
  const [readinessRefresh, setReadinessRefresh] = useState(0);
  // QA round 2, bug 2: single source of truth for BOTH progress gauges on this
  // page. Populated by TripReadinessCard via onSummary below.
  const [readinessRead, setReadinessRead] = useState<ReadinessRead | null>(null);
  // The summary only when there IS one. `readinessRead.state === 'unavailable'`
  // is deliberately NOT collapsed into this, because the progress ring below
  // treats a null summary as licence to fall back to `trips.progress` — and
  // that is how a readiness read that failed used to be painted as 0% ready.
  const readiness: ReadinessSummary | null =
    readinessRead?.state === 'ok' ? readinessRead.summary : null;
  const readinessUnavailable = readinessRead?.state === 'unavailable';
  const [roleRead, setRoleRead] = useState<{
    tripId: string; viewer: typeof userId; revision: typeof accessRevision; role: string | null; canLeave: boolean;
  } | null>(null);
  const memberRole = roleRead && roleRead.tripId === id && roleRead.viewer === userId &&
    roleRead.revision === accessRevision ? roleRead.role : null;
  /** Set when the trip is private and the API returns a minimal preview sentinel. */
  const [privateTrip, setPrivateTrip] = useState<PrivateTripPreview | null>(null); const [previewRead, setPreviewRead] = useState<'reading' | 'answered' | 'failed'>('reading');

  // useTrip withdraws the trip on reload. The header outlives the card and
  // must not show the old assessment while a replacement read is pending.
  useEffect(() => {
    if (!realTrip && readinessRead !== null) setReadinessRead(null);
  }, [realTrip, readinessRead]);

  const handleReadiness = useCallback((read: ReadinessRead) => {
    // An initial flag-off response leaves the header exactly as it was.
    if (read.state !== 'off' || readinessRead !== null) {
      setReadinessRead(read.state === 'off' ? null : read);
    }
    if (readinessRefresh) setReadinessRefresh(0);
  }, [readinessRead, readinessRefresh]);

  const handlePageRefresh = useCallback(async () => {
    setPageRefreshing(true);
    setReadinessRead(null);
    setReadinessRefresh(request => request + 1);
    // settleThen, not try/finally: the compiler skips a component containing
    // `finally`, and this whole screen then re-renders on every state change.
    await settleThen(reloadTrip, () => {
      setPageRefreshing(false);
    });
  }, [reloadTrip]);

  const handleGapDays = useCallback((days: string[], dest: string) => {
    setGapDays(days);
    setGapDestination(dest);
  }, []);

  // The bar over the page would cover the first lines of what is scrolled to.
  const barRoom = tripBarRoom(insets.top);
  const scrollUnderBar = useCallback((y: number) => {
    pageScrollRef.current?.scrollTo({ y: Math.max(0, y - barRoom), animated: true });
  }, [barRoom]);
  const handleGapDayChipPress = useCallback((day?: string) => {
    scrollUnderBar(commandBarY.current);
    if (day && commandBarRef.current?.ask(`Fill free time on ${formatGapLabel(day)}`, undefined, day)) return; // words the server knows (parseIntent)
    // Small delay lets the scroll animation start before the keyboard appears
    setTimeout(() => { commandBarRef.current?.focus(); }, 350);
  }, [scrollUnderBar]);

  // Its places already leave the room for the bar.
  const { measurePlan, scrollToPlan, planY } = useTripPlanFocus(
    realTrip?.id === id ? id : undefined, focus, pageScrollRef,
  );
  const planAt = useCallback((y: number) => {
    measurePlan({ nativeEvent: { layout: { x: 0, y: y - barRoom + 16, width: 0, height: 0 } } } as LayoutChangeEvent);
  }, [measurePlan, barRoom]);
  const onPlanLayout = useCallback((event: LayoutChangeEvent) => planAt(event.nativeEvent.layout.y), [planAt]);
  // A link to the plan arrives before the parts above it have loaded, and they push it down. The page follows for a
  // moment, unless somebody has begun to scroll.
  const followPlan = useRef<{ trip?: string; until: number }>({ until: 0 });
  useEffect(() => {
    if (focus !== 'plan' || planY == null) return;
    if (followPlan.current.trip !== id) followPlan.current = { trip: id, until: Date.now() + 6000 };
    if (Date.now() < followPlan.current.until) scrollToPlan();
  }, [focus, id, planY, scrollToPlan]);
  const stopFollowing = useCallback(() => { followPlan.current.until = 0; }, []);
  const sectionY = useRef<Record<string, number>>({});
  /** A button under an answer of Ask Telegraph: the page's own form or place for it. */
  const openTelegraphStep = (step: TelegraphStep): boolean => {
    if (step.kind === 'create_meetup') { setMeetupDraft({ title: step.title, date: step.day, made: step.made }); return true; }
    if (step.kind === 'open_poll') {
      if (sectionY.current.poll == null) return false;
      scrollUnderBar(sectionY.current.poll);
      return true;
    }
    if (step.kind !== 'add_to_plan') return false;
    if (step.action === 'reschedule') { if (planY == null) return false; scrollToPlan(); return true; }
    return planAdd.current?.({ title: step.title, category: planCategoryOf(step.category), day: step.day, made: step.made }) ?? false;
  };
  const stage = tripStage(displayStatus, realTrip?.startDate, tripDay);
  const urgent = !!attentionMode && attentionMode !== 'NORMAL'; const chapters = useChapters(stage, urgent);
  const { settle } = chapters;
  const spots = useRef<Record<string, View | null>>({});
  /** A browser says nothing about a part that is only pushed down (see `settle`), so there all places are read again. */
  const onPageLength = useCallback(() => {
    settle();
    if (Platform.OS !== 'web') return;
    for (const [name, view] of Object.entries(spots.current)) {
      const y = (view as unknown as HTMLElement | null)?.offsetTop;
      if (typeof y !== 'number') continue;
      if (name === 'plan') planAt(y); else if (name === 'command') commandBarY.current = y; else sectionY.current[name] = y;
    }
  }, [settle, planAt]);
  const barRef = useRef<TripBarHandle>(null);
  const heroEnd = useRef(0);
  const onPhotoLayout = useCallback((event: LayoutChangeEvent) => { heroEnd.current = event.nativeEvent.layout.height; }, []);
  const onPageScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    navBarScrollHandler(event);
    barRef.current?.scrolled(event.nativeEvent.contentOffset.y);
  }, [navBarScrollHandler]);
  const jumpTo = (key: ChapterKey) => {
    const start = chapters.startOf(key);
    stopFollowing();
    if (start !== undefined) pageScrollRef.current?.scrollTo({ y: Math.max(0, start - insets.top - 34), animated: true });
  };
  const { isEnabled: flagOn } = useFeatureFlags();
  const readinessFix = (category: string) => {
    if (['plan', 'stay', 'transport'].includes(category)) { scrollToPlan(); return; }
    const y = sectionY.current[category];
    if (y != null) scrollUnderBar(y);
  };

  const visibleTripId = live && realTrip?.id === id ? id : undefined; const layovers = useTripLayovers(visibleTripId, stagesKey); // one read for the running layover and the connections card, again when a leg was added
  useEffect(() => {
    if (!visibleTripId) { setRoleRead(null); return; }
    let current = true;
    getTripMemberRole(visibleTripId).then(async role => { const read = { tripId: visibleTripId, viewer: userId, revision: accessRevision };
      if (current) setRoleRead(prev => ({ ...read, role, canLeave: role !== null && role !== 'invited' && prev?.tripId === visibleTripId && prev.viewer === userId && prev.canLeave })); const place = current && role !== null && role !== 'invited' ? await readTripPlace(visibleTripId) : null; if (current && place?.state === 'ok') setRoleRead({ ...read, role: place.data.member ? role : null, canLeave: place.data.canLeave }); // the row of somebody who left keeps its role; only the server may read that it ended, and without its answer the role and the last answer stand
    }).catch(() => { if (current) setRoleRead(prev => prev?.tripId === visibleTripId && prev.viewer === userId ? { ...prev, role: null } : null); });
    return () => { current = false; };
  }, [visibleTripId, userId, accessRevision]);

  // No row for this viewer: the server says whether the trip is open to visitors,
  // private, or not there at all. Until it answered, and when it did not, none
  // of the three may be claimed.
  useEffect(() => {
    if (!live || loading || tripError || !!realTrip || !id) {
      setPrivateTrip(null); setPreviewRead('reading');
      return;
    }
    let cancelled = false;
    fetchTripPrivatePreview(id).then((preview) => {
      if (!cancelled) { setPrivateTrip(preview); setPreviewRead('answered'); }
    }).catch(() => { if (!cancelled) setPreviewRead('failed'); });
    return () => { cancelled = true; };
  }, [id, live, loading, realTrip, tripError]);

  async function handleOpenChat() {
    if (!id || chatLoading || pendingChat.current) return;
    const request = new AbortController();
    pendingChat.current = request;
    setChatLoading(true);
    const res = await waitForTripChat(openTripChat(id), request.signal);
    if (pendingChat.current !== request) return;
    pendingChat.current = null;
    setChatLoading(false);
    if (!res) return;
    if (res.ok && res.data) {
      const { threadId, title } = res.data;
      const params = new URLSearchParams({ title: title ?? realTrip?.title ?? 'Trip Chat', threadType: 'trip', contextId: id });
      router.push(`/messages/${threadId}?${params.toString()}`);
    } else {
      showAlert('Chat unavailable', errorCopy(res.message, 'Could not open the trip chat. Make sure you are an accepted trip member.'));
    }
  }

  async function handleMarkComplete() {
    if (!live || !id || completingTrip) return;
    Alert.alert(
      'Mark trip as complete?',
      'This will update the trip status to completed.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Mark complete',
          onPress: async () => {
            setCompletingTrip(true);
            const updated = (await runLifecycleAction(id, 'complete', intentKey(`trip-complete:${id}`))).state === 'done'; // WP-10: POST /complete runs COMPLETE_TRIP + the §20.2 closeout
            setCompletingTrip(false);
            if (updated) {
              checkForNewStamps(2000); void reloadTrip();
            } else {
              showAlert('There was a problem', 'Could not mark the trip as complete. Try again.');
            }
          },
        },
      ],
    );
  }

  async function handleShareTrip() {
    if (!live || !id || !realTrip || shareLoading) return;
    setShareLoading(true); const tripName = realTrip.title ?? realTrip.destinationCity ?? 'a trip'; const titleSuffix = realTrip.title ? `: ${realTrip.title}` : '';
    await settleThen(async () => { try {
      const link = await createInviteLink(id); // the button is the owner's; a failed link shares NOTHING (§79)
      if (!link) { showAlert('Could not create an invite link', 'Your invite link could not be created right now, so nothing was shared. Try again.'); return; }
      // It used to fall back to canonicalUrl(`/trips/${id}`), silently: a page a friend cannot join a private trip through. And the travelbuddy:// link it then sent is not tappable in most chat apps and opens nothing without the app; the web link opens the app (universal link) or a page with an Open in Portava button.
      const inviteUrl = canonicalUrl(`/invite/${encodeURIComponent(link.token)}`);
      await Share.share({
        // Names are built above: the compiler skips a component with `??` or `?:` inside a try.
        title: `Join my trip${titleSuffix}!`,
        // The link is in it once, on every platform.
        ...withLink(`I'm planning ${tripName} and I'd love for you to join!`, inviteUrl),
      });
    } catch {
      showAlert('Could not share', 'Sharing is not available right now. Try again.');
    } }, () => {
      setShareLoading(false);
    });
  }
  const endSafeReturn = (timerId: string) => { safeReturn.update(null, timerId); checkForNewStamps(2000); }; const withSafeReturn = (page: React.ReactElement, cardOnPage = false) => <SafeReturnFrame session={activeSafeReturnSession} cardOnPage={cardOnPage} asking={safeReturn.asking} onAskingClosed={safeReturn.dismiss} onUpdated={safeReturn.update} onEnded={endSafeReturn}>{page}</SafeReturnFrame>; // every answer below for somebody signed in goes through it: a missed check-in must not depend on the trip
  const reading = <TripLoading onBack={returnFromTrip} />;
  if (!configured) return reading;

  if (!isAuthed) {
    return (
      <TripNotice scene="wing" lead="Sign in to view" accent="trips" text="You need to be signed in to view trip details."
        action={{ label: 'Sign in', onPress: () => { setPostAuthRedirect(here); router.replace('/(auth)/sign-in'); } }} second={{ label: 'Go back', onPress: returnFromTrip }} />
    );
  }

  if (loading || (live && !!id && !realTrip && !tripError && previewRead === 'reading')) return withSafeReturn(reading);

  // Network/API failure is NOT "trip not found" — show an honest error with
  // retry instead of the misleading not-found copy (beta-audit fix).
  const ownShare = live && !!id && <OwnCrewShare tripId={id} />; if (!realTrip && (tripError || previewRead === 'failed')) { // a share of one's own can still be stopped
    return withSafeReturn(
      <TripNotice scene="road" lead="Couldn't load" accent="this trip" text="Check your connection and try again."
        action={{ label: 'Try again', onPress: reloadTrip }} second={{ label: 'Go back', onPress: returnFromTrip }}>{ownShare}</TripNotice>
    );
  }

  // Private trip: server returned a minimal preview sentinel instead of full detail.
  if (!realTrip && privateTrip) {
    return withSafeReturn(
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        <FrontStatusBar style="dark" />
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: bottomInset, width: '100%', maxWidth: 720, alignSelf: 'center' }}>
          <Pressable onPress={returnFromTrip} accessibilityRole="button" accessibilityLabel="Back" hitSlop={8} style={({ pressed }) => [styles.softBack, pressed && styles.pressed]}>
            <ChevronLeft size={24} strokeWidth={2.4} color={color.ink} />
          </Pressable>
          <PrivateTripCard trip={privateTrip} />{ownShare}
        </ScrollView>
      </View>
    );
  }

  if (!realTrip) {
    return withSafeReturn(
      <TripNotice scene="trail" lead="Trip not" accent="found" text="This trip may have been deleted or you may not have access to it."
        action={{ label: 'Go back', onPress: returnFromTrip }}>{ownShare}</TripNotice>
    );
  }

  const trip: TripDetail = {
    id: realTrip.id,
    title: realTrip.title,
    destinationCity: realTrip.destinationCity,
    destinationCountry: realTrip.destinationCountry ?? '',
    neighborhoods: realTrip.neighborhoods,
    startDate: realTrip.startDate ?? '',
    endDate: realTrip.endDate ?? '',
    nights: (realTrip.startDate && realTrip.endDate)
      ? Math.max(0, Math.round(
          (new Date(realTrip.endDate).getTime() - new Date(realTrip.startDate).getTime()) / 86_400_000,
        ))
      : 0,
    status: realTrip.status,
    visibility: realTrip.visibility,
    travelStyle: realTrip.travelStyle ?? '',
    openToMeet: realTrip.openToMeet,
    coverUrl: realTrip.coverUrl ?? '',
    coverMediaType: realTrip.coverMediaType ?? null,
    // QA round 2, bug 2: prefer the readiness score — it is the only number that
    // actually counts plan items, stay, transport, budget, entry, documents and
    // reservations (api-server/src/domain/trips/services/tripReadiness.ts). Falls back to the legacy
    // trips.progress column when the readiness flag is off, in which case the card
    // renders nothing and never reports a summary.
    // `null` when readiness could not be read: the ring must render an unknown
    // state rather than a number. `trips.progress` is only a legitimate
    // fallback when readiness is genuinely OFF — nothing writes that column,
    // so on a failed read it would have shown a confident 0%.
    progress: readiness ? readiness.score : (readinessUnavailable ? null : (realTrip.progress ?? 0)),
    // §8: the hero renders this sentence, not the number above.
    readinessHeadline: readiness?.explanation?.headline ?? null,
    // The hero's checklist was hard-coded to [] — it never rendered a single step.
    // Same order/labels as CATEGORIES in TripReadinessCard.tsx and
    // READINESS_CATEGORIES in api-server/src/domain/trips/services/tripReadiness.ts.
    progressSteps: readiness
      ? ([
          ['plan', 'Plan'], ['stay', 'Stay'], ['transport', 'Transport'],
          ['budget', 'Budget'], ['entry', 'Entry'], ['documents', 'Documents'],
          ['reservations', 'Reservations'],
        ] as ReadonlyArray<readonly [string, string]>).map(([key, label]) => ({
          label,
          done: readiness.categories?.[key] === 'ready',
        }))
      : [],
    timeline: [],
    savedIdeas: [],
    safetyStatus: 'unknown',
    tripNotes: realTrip.tripNotes ?? null,
  };

  // todayDate, tripDay, displayStatus and windowEnded come from the clock above.
  const owns = realTrip.ownerId === userId;
  const chapterNames: Record<ChapterKey, string> = {
    today: urgent ? 'Right now' : TODAY_NAME[stage], plan: 'Plan', place: trip.destinationCity || 'The place', crew: 'Crew',
    ready: 'Before you go', money: 'Money and bookings', memories: 'Memories', manage: 'This trip',
  };

  const thisMoment = (
    <React.Fragment key="moment">
      {/* ── §11 Today ────────────────────────────────────────────────────
          The five questions in §11.2's order, from GET /today, with §17.2's
          switch obeyed (a banner first, discovery withheld when the server
          says so) and §10.3's sampling interval stated. An unreadable Today
          renders as unavailable, never as a quiet day. */}
      {live && trip.id ? <TripTodayCard tripId={trip.id} onAttention={setAttentionMode} onHelp={() => { const y = sectionY.current.rescue; if (y != null) scrollUnderBar(y); }} /> : null}{live && trip.id ? <TripRunningLayover layovers={layovers} part="ahead" /> : null}{/* their layovers that have not begun; the one they are in stands under the head of the page */}

      {/* ── §17.3 rescue — only under a non-NORMAL switch ───────────────
          The traveller names the problem in the server's vocabulary and gets
          the server's plan; whether the disruption was declared is the
          server's word (with the kernel off it says "not declared"). */}
      {live && trip.id ? <View ref={(view) => { spots.current.rescue = view; }} onLayout={(e: LayoutChangeEvent) => { sectionY.current.rescue = e.nativeEvent.layout.y; }}><TripRescueEntry tripId={trip.id} attentionMode={attentionMode} onOpenChat={() => { void handleOpenChat(); }} onStartSafeReturn={activeSafeReturnSession ? undefined : safeReturnSetup.open} /></View> : null}
    </React.Fragment>
  );

  return withSafeReturn(
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <EventMenuScrollView automaticallyAdjustKeyboardInsets
        scrollRef={pageScrollRef}
        testID="trip-detail-scroll"
        contentContainerStyle={[styles.page, { paddingBottom: bottomInset + 24 }]}
        showsVerticalScrollIndicator={false}
        onScroll={onPageScroll}
        onContentSizeChange={onPageLength}
        onScrollBeginDrag={stopFollowing} onTouchStart={stopFollowing} {...(Platform.OS === 'web' ? { onWheel: stopFollowing, onKeyDown: stopFollowing } : null)}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl refreshing={pageRefreshing} onRefresh={handlePageRefresh} progressViewOffset={insets.top} />
        }
      >
        {/* Over the photograph: the way back, the chat and a reminder. An owner's other actions (Invite, Share Trip, Links,
            Edit Trip) stand in the chapters they belong to. They used to share one row of up to seven that ran off the screen. */}
        <View style={[styles.over, { top: insets.top + 8 }]}>
          <Pressable style={({ pressed }) => [styles.overBtn, styles.overBack, pressed && styles.pressed]} onPress={returnFromTrip} accessibilityRole="button" accessibilityLabel="Back">
            <ChevronLeft size={23} strokeWidth={2.4} color={color.ink} />
            <Text style={styles.overText} maxFontSizeMultiplier={1.3}>My Trip</Text>
          </Pressable>
          <View style={styles.overRest}>
            {isAuthed && (
              <Pressable
                accessibilityRole="button" accessibilityLabel="Chat" accessibilityState={{ busy: chatLoading }}
                style={({ pressed }) => [styles.overBtn, chatLoading && { opacity: 0.7 }, pressed && styles.pressed]}
                onPress={() => { void handleOpenChat(); }}
                disabled={chatLoading}
              >
                {chatLoading
                  ? <ActivityIndicator size="small" color={color.ink} />
                  : <MessageCircle size={20} strokeWidth={2.3} color={color.ink} />}
                <Text style={styles.overText} maxFontSizeMultiplier={1.3}>Chat</Text>
              </Pressable>
            )}
            {isAuthed && (
              <Pressable
                accessibilityRole="button" accessibilityLabel="Remind me" style={({ pressed }) => [styles.overRound, pressed && styles.pressed]}
                onPress={() => router.push(
                  `/reminders/new?targetType=trip&targetId=${encodeURIComponent(trip.id)}&targetLabel=${encodeURIComponent(trip.title ?? 'Trip')}` as any,
                )}
              >
                <Bell size={21} strokeWidth={2.3} color={color.ink} />
              </Pressable>
            )}
          </View>
        </View>
        <TripHero trip={trip} timezone={realTrip.timezone} shownStatus={stage === 'during' ? 'active' : displayStatus} underHead={live && trip.id ? <TripRunningLayover layovers={layovers} part="now" /> : null /* the layover the person is in: the trip hands over to it, so it comes first */}
          todayDate={tripDay} topRoom={insets.top}
          crew={live && trip.id ? <CrewFaces tripId={trip.id} refreshKey={crewRefreshKey} onOpen={() => setMembersOpen(true)} /> : null}
          onInvite={inviteOwner ? () => setInviteTarget(inviteOwner) : undefined}
          onRentBuddy={rentBuddyEnabled ? () => {
            // Buddy search reads city/category/bookingDate — pass what it consumes.
            const params = new URLSearchParams();
            if (realTrip?.id) params.set('tripId', realTrip.id);
            if (trip.destinationCity) params.set('city', trip.destinationCity);
            if (realTrip?.startDate) params.set('bookingDate', realTrip.startDate);
            router.push(`/(rent-a-buddy)/search?${params.toString()}` as any);
          } : undefined}
          readiness={false} past={stage === 'after'}
          onPhotoLayout={onPhotoLayout} />

        {/* ── Trip notes ── */}
        {trip.tripNotes ? (
          <View style={styles.notes}>
            <Text style={styles.notesText}>{trip.tripNotes}</Text>
          </View>
        ) : null}

        <InOrder chapters={chapters} parts={{
          today: { heading: <Chapter title={chapterNames.today} />, body: <>
            {/* On the way, and while the trip needs attention, what is happening now comes before the brief of the day. The two
                have keys, so a change of their order only moves them: built anew, the card would ask the server again. */}
            {inTurn(stage === 'during' || urgent, thisMoment, <React.Fragment key="brief">
            {/* ── Daily Brief (accepted members only; graceful fallback for others) ── */}
            {live && trip.id ? (
              <DailyBriefCard tripId={trip.id} date={todayDate} onGapDays={handleGapDays}
                onQuickAction={({ kind, params }) => {
                  if (kind === 'view_plan' || kind === 'add_to_plan') {
                    if (planY == null) return false;
                    scrollToPlan();
                  } else if (kind === 'ask_telegraph') {
                    if (!commandBarRef.current) return false;
                    if (!params?.prompt?.trim()) {
                      handleGapDayChipPress();
                    } else {
                      scrollUnderBar(commandBarY.current);
                      const { meetupId, meetupTime, meetupLocation } = params;
                      return commandBarRef.current.ask(params.prompt, meetupId ? { meetupId, meetupTime, meetupLocation } : undefined);
                    }
                  } else if (kind === 'create_meetup') {
                    setMeetupDraft({ date: tripDay });
                  } else if (kind === 'open_poll' && sectionY.current.poll != null) {
                    scrollUnderBar(sectionY.current.poll);
                  } else {
                    return false;
                  }
                  return true;
                }}
              />
            ) : null}
            </React.Fragment>
            )}

            {/* Planning prompts don't make sense once the trip has ended — derive
                from end date rather than the (possibly stale) stored status. */}
            {displayStatus !== 'completed' && (
              <TodayNextUp nextUp={null} planEmpty={planEmpty} tripId={trip.id} action={nextBestAction} onViewPlan={scrollToPlan} />
            )}

            {/* ── Gap-day nudge ── */}
            {live && gapDays.length > 0 && trip.status !== 'planning' && (
              <GapDayNudgeSection
                gapDays={gapDays}
                destination={gapDestination || trip.destinationCity || ''}
                tripId={trip.id}
                onChipPress={handleGapDayChipPress}
              />
            )}

            {/* ── Concierge Command Bar ── */}
            {live && trip.id ? (
              <View ref={(view) => { spots.current.command = view; }} onLayout={(e: LayoutChangeEvent) => { commandBarY.current = e.nativeEvent.layout.y; }}>
                <ConciergeCommandBar
                  ref={commandBarRef}
                  tripId={trip.id}
                  destination={trip.destinationCity}
                  onStep={openTelegraphStep}
                />
              </View>
            ) : null}
            {live && trip.id ? <TripFreeTimeCard tripId={trip.id} /> : null}{live && trip.id ? <TripReplanCard tripId={trip.id} /> : null}{/* TM-live TRIP-F21: free time, I'm bored, opportunities, replan, pulse */}
          </> },

          plan: { heading: <Chapter title={chapterNames.plan} />, body: <>
            {/* ── §7.3 conflicts on the timeline ───────────────────────────────
                A day that carries a temporal conflict is named above the plan,
                with the plans in it and the kind; a measured, clean timeline
                shows nothing here. TR130: a conflict is not silently rendered as
                a normal itinerary. */}
            {live && trip.id ? <TripTimelineConflictsCard tripId={trip.id} /> : null}
            <View key={trip.id} ref={(view) => { spots.current.plan = view; }} onLayout={onPlanLayout}>
              <TripPlanSection editBuffer={editBuffer} key={JSON.stringify([trip.id, userId])}
                safeReturn={safeReturn}
                loadPlans={cardReads?.plan}
                tripId={trip.id}
                currentUserId={userId ?? ''}
                isOwner={realTrip ? userId === realTrip.ownerId : false}
                isPendingInvite={isPendingInvite}
                tripStartDate={realTrip?.startDate ?? undefined}
                tripEndDate={realTrip?.endDate ?? undefined}
                timezone={realTrip?.timezone ?? null} pageScrollRef={pageScrollRef} topRoom={barRoom}
                onSafeReturnSign={setPlanSafeReturnSign} onKnownEmpty={setPlanEmpty}
                addRef={planAdd}
              />
              {live && !isPendingInvite && trip.destinationCity && <View style={{ marginHorizontal: SIDE, marginTop: 12 }}><EventSession
                scope={{surface:'trip_planning',tripId:trip.id,city:trip.destinationCity}} zone={realTrip.timezone}
                onPublished={()=>refreshEventMenu(n=>n+1)}/></View>}
              {live && userId && !isPendingInvite && <WholeTrailReviews key={trip.id + userId + eventOwnerEpoch} tripId={trip.id} zone={realTrip.timezone}/>}
            </View>{live && trip.id && userId ? <TripPlanAttendanceCard tripId={trip.id} currentUserId={userId} loadPlans={cardReads?.plan} /> : null}{/* census-trips TR149: §9.1 attendance */}{live && trip.id && userId ? <TripPlanPrivacyCard tripId={trip.id} currentUserId={userId} loadPlans={cardReads?.plan} foundInSearch={foundInSearch(realTrip, displayStatus)} /> : null}{/* census-trips TR116: §6.3 scope, read and set */}

            {/* What does not fit in the plan stands with the plan, and not among the memories. */}
            <CompassBriefErrorBoundary>
              <TripHeartbeatCard tripId={id} />
            </CompassBriefErrorBoundary>

            {/* ── §7 schedule feasibility ──────────────────────────────────────
                Readiness answers "have you arranged this trip", feasibility
                answers "can you physically do it".
                Only INFEASIBLE is a proof — the card draws the other verdicts as
                what they are, and renders itself rather than vanishing when the
                check could not run. */}
            {live && trip.id ? <TripFeasibilityCard tripId={trip.id} load={cardReads?.feasibility} /> : null}{live && trip.id ? <TripTransportPolicyCard tripId={trip.id} load={cardReads?.feasibility} isOwner={realTrip.ownerId === userId} /> : null}

            {/* ── §8 decisions and risks ───────────────────────────────────────
                The chain §8 describes — goal, decision task, proposals, §7
                feasibility, risk register, recommendation — reaching a screen for
                the first time. INSUFFICIENT_BASIS renders as itself; the card's
                whole discipline is not letting it look like approval. */}
            {live && trip.id ? <React.Fragment key={`decisions-${decisionsKey}`}><TripDecisionsCard tripId={trip.id} load={cardReads?.decisions} /></React.Fragment> : null}{live && trip.id ? <TripDecisionComposer tripId={trip.id} onAdded={() => setDecisionsKey((k) => k + 1)} /> : null}{live && trip.id ? <View ref={(view) => { spots.current.poll = view; }} onLayout={e => { sectionY.current.poll = e.nativeEvent.layout.y; }}><TripBallotsCard tripId={trip.id} load={cardReads?.decisions} isOwner={realTrip.ownerId === userId} /></View> : null}

            {/* ── §5.1 stage spine ─────────────────────────────────────────────
                Stages, legs and plan attendance reaching a screen for the first
                time. Orphaned references are DISPLAYED rather than tidied away:
                the FKs make them impossible, which is exactly why silence about
                one would be a dropped row. */}
            {live && trip.id ? <React.Fragment key={`stages-${stagesKey}`}><TripStageSpineCard tripId={trip.id} /></React.Fragment> : null}{live && trip.id ? <TripStructureComposer tripId={trip.id} loadDecisions={cardReads?.decisions} tripTimezone={tripTimezoneOf(realTrip)} onAdded={(kind) => (kind === 'goal' ? setDecisionsKey((k) => k + 1) : setStagesKey((k) => k + 1))} /> : null}{live && trip.id ? <TripStageControls tripId={trip.id} refreshKey={stagesKey} onChanged={() => setStagesKey((k) => k + 1)} /> : null}

            {live && trip.id ? <TripLayoverConnectionsCard tripId={trip.id} layovers={layovers} currentUserId={userId} isHost={realTrip.ownerId === userId || (roleRead?.role === 'co_host' && roleRead.tripId === id && roleRead.viewer === userId) /* not memberRole: see canLeave below */} /> : null}
            {/* Layover Mode entry */}
            <Pressable accessibilityRole="button" style={({ pressed }) => [styles.layover, pressed && styles.pressed]} onPress={() => setLayoverOpen(true)}>
              <CityPhoto scene="wing" shade="foot" width={900} height={460} style={styles.layoverPhoto}>
                <Text style={styles.layoverTitle}>Layover at this destination?</Text>
                <Text style={styles.layoverText}>Plan your time, transit tips, stay safe</Text>
              </CityPhoto>
            </Pressable>
          </> },

          place: { heading: trip.coverUrl && cityPhotoUri(trip.destinationCity)
            ? <PhotoChapter title={chapterNames.place} city={trip.destinationCity} />
            : <Chapter title={chapterNames.place} />, body: <>
            {/* The trip's place in Discovery */}
            <TripDestinationInfoCard trip={trip} />

            {/* "See destination" — shown when the trip's destination has been linked
                to a canonical place; taps through to the Living Destination Page. */}
            {canonicalTripPlace ? (
              <TripRow
                icon={MapPin} title={`See ${canonicalTripPlace.name}`} detail="What it is like, and what others say"
                onPress={() => router.push(`/place/${(realTrip as any).destinationPlaceId}` as any)}
                accessibilityRole="link"
                accessibilityLabel={`See ${canonicalTripPlace.name} destination page`}
              />
            ) : null}
            <TripMapPreview tripId={trip.id} />
            {/* A "Saved Ideas" section sat here, fed `ideas={[]}`: it always said
                "Save places from the Discovery Wall…" directly above the real Saved
                Places list below. Removed, as was a Trip Circle card hardwired to
                "0 buddies" (the Find Your Circle banner further down is the real
                entry) and a Trip Stamps card hardwired to "No stamps yet". */}
            <TripSavedPlacesSection tripId={trip.id} />
            {/* ── Events near this destination ── */}
            {live && trip.id ? (
              <EventsNearTripSection key={trip.id+eventOwnerEpoch} tripId={trip.id} revision={eventRevision} />
            ) : null}
            <CompassBriefErrorBoundary>
              <CompassTripBrief
                tripId={id}
                city={realTrip?.destinationCity ?? trip?.destinationCity ?? undefined}
                startDate={realTrip?.startDate ?? undefined}
                endDate={realTrip?.endDate ?? undefined}
              />
            </CompassBriefErrorBoundary>
            {/* ── FSQ places — renders nothing until city is ingested server-side ── */}
            {live ? (
              <TripFsqPlacesSection cityKey={toFsqCityKey(trip.destinationCity, trip.destinationCountry) ?? undefined} />
            ) : null}
            {live && trip.id ? (
              <NeighborhoodMatchSection tripId={trip.id} />
            ) : null}
            {/* ── §14.1 TripMapProjection ──────────────────────────────────────
                The projection's SHAPE, not its geometry: what this trip has to put
                on a map, and — the load-bearing part — which layers could not be
                read. A map missing its saved places looks exactly like a trip with
                none saved, and only this line tells them apart. */}
            {live && trip.id ? <TripMapLayersCard tripId={trip.id} /> : null}{live && trip.id && userId ? <PrivatePlacesCard tripId={trip.id} currentUserId={userId} /> : null}{/* TR256: own + granted private places */}
          </> },

          crew: { heading: <PhotoChapter title={chapterNames.crew} scene="friends">
            {inviteOwner || (isAuthed && owns) ? <>
              {inviteOwner && (
                <Pressable accessibilityRole="button" style={({ pressed }) => [styles.photoBtn, styles.photoMain, pressed && styles.pressed]} onPress={() => setInviteTarget(inviteOwner)}>
                  <UserPlus size={20} strokeWidth={2.3} color={color.ink} />
                  <Text style={styles.photoBtnText}>Invite</Text>
                </Pressable>
              )}
              {isAuthed && owns && (
                <Pressable
                  accessibilityRole="button" accessibilityLabel="Share Trip" accessibilityState={{ busy: shareLoading }}
                  style={({ pressed }) => [styles.photoBtn, shareLoading && { opacity: 0.7 }, pressed && styles.pressed]}
                  disabled={shareLoading}
                  onPress={handleShareTrip}
                >
                  {shareLoading
                    ? <ActivityIndicator size="small" color={color.ink} />
                    : <PortavaShareIcon size={19} color={color.ink} />}
                  <Text style={styles.photoBtnText}>Share Trip</Text>
                </Pressable>
              )}
              {isAuthed && owns && (
                <Pressable accessibilityRole="button" style={({ pressed }) => [styles.photoBtn, pressed && styles.pressed]} onPress={() => setLinksSheetOpen(true)}>
                  <Link2 size={20} strokeWidth={2.3} color={color.ink} />
                  <Text style={styles.photoBtnText}>Links</Text>
                </Pressable>
              )}
            </> : null}
          </PhotoChapter>, body: <>
            {activeSafeReturnSession ? (
              <View style={styles.besideCards}><ActiveSafeReturnCard
                session={activeSafeReturnSession}
                onSessionEnded={endSafeReturn}
                onSessionUpdated={safeReturn.update}
              /></View>
            ) : (
              <TripRow
                icon={ShieldCheck} title={safeReturnSetup.checking ? 'Checking…' : 'Set up Safe Return'} detail="Somebody you trust hears about it if you do not check in"
                accessibilityLabel={safeReturnSetup.checking ? 'Checking…' : 'Set up Safe Return'} accessibilityState={{ busy: safeReturnSetup.checking }}
                onPress={safeReturnSetup.open}
                disabled={safeReturnSetup.checking}
              >{safeReturnSetup.checking ? <ActivityIndicator size="small" color={color.ink} /> : null}</TripRow>
            )}
            {/* The missed check-in question is in withSafeReturn above, the same one whatever this page shows. */}

            {/* ── §10 crew presence ────────────────────────────────────────────
                The first reader §10 has ever had: five migrations built presence
                and nothing displayed it. Stale rows are shown rather than hidden —
                §10.4 needs last-known data to remain available — but never drawn
                like live ones. */}
            {live && trip.id ? <TripCrewPresenceCard tripId={trip.id} /> : null}{live && trip.id && (realTrip.ownerId === userId || memberRole === 'co_host') ? <JoinRequestsList tripId={trip.id} onOpenAll={() => router.push('/trip/join-requests' as any)} onApproved={() => setCrewRefreshKey((k) => k + 1)} /> : null}
            {live && trip.id ? (
              <TripCrewSection tripId={trip.id} refreshKey={crewRefreshKey} />
            ) : null}
            {live && trip.id ? <TripRegroupCard tripId={trip.id} timezone={realTrip?.timezone ?? null} /> : null}{/* TM-live TRIP-F19: regroup + meeting checkpoints */}
            {live && trip.id ? (
              <TripAvailabilitySection
                tripId={trip.id}
                currentUserId={userId ?? ''}
                startDate={realTrip?.startDate ?? undefined}
                endDate={realTrip?.endDate ?? undefined}
                onPlanMeetup={(date) => setMeetupDraft({ date })}
              />
            ) : null}
            {live && trip.id ? <TripGeofenceCard tripId={trip.id} isOwner={realTrip.ownerId === userId} isMember={realTrip.ownerId === userId || (!!memberRole && memberRole !== 'invited' && !isPendingInvite)} /> : null}
            {live && userId ? <View style={styles.besideCards}>{flagOn('roam_public_live_plans_enabled') && flagOn('shared_moments_enabled') ? <TripRoamPanel key={userId+trip.id} trip={trip.id} viewer={userId} /> : <InterruptedRoamActions />}</View> : null}
            {live && trip.id && (
              <TripRow
                icon={Radio} title="Find Your Circle"
                onPress={() =>
                  router.push({
                    pathname: '/circle-presence',
                    params: {
                      contextType: 'trip',
                      contextId: trip.id,
                      contextLabel: trip.destinationCity ?? 'Trip Circle',
                      ...(realTrip?.endDate ? { contextEndDate: realTrip.endDate } : {}),
                      ...(realTrip?.ownerId === userId ? { isHost: 'true' } : {}),
                    },
                  } as any)
                }
              />
            )}
            {live && trip.id && (
              <TripRow
                icon={Users} title="Circle sharing settings for this trip" last
                onPress={() => router.push({ pathname: '/circle-context-settings', params: { contextType: 'trip', contextId: trip.id, contextLabel: trip.destinationCity ?? 'this trip' } } as any)}
              />
            )}

            {/* Need someone local? — Rent a Buddy entry (flag-gated) */}
            {rentBuddyEnabled && (
              <NeedSomeoneLocalSection
                city={trip.destinationCity}
                tripId={trip.id}
                startDate={realTrip?.startDate ?? undefined}
                endDate={realTrip?.endDate ?? undefined}
                groupSize="1"
              />
            )}
          </> },

          ready: { heading: <Chapter title={chapterNames.ready} />, body: <>
            {/* The seven checks in short, until the card below can say the same in full. */}
            {!readiness ? <ReadinessStrip trip={trip} /> : null}
            {/* ── Trip Readiness — renders nothing when flag is off (null response) ── */}
            {live && trip.id ? (
              <TripReadinessCard tripId={trip.id} refresh={readinessRefresh} onSummary={handleReadiness} onFix={readinessFix} unavailable={{ ...(flagOn('reservation_import_enabled') ? {} : { reservations: 'Optional. Reservations cannot be added in the app yet.' }), ...(realTrip && (userId === realTrip.ownerId || memberRole === 'co_host') ? {} : { budget: 'Only the trip owner or a co-host can set the budget.' }) }} />
            ) : null}
            {/* ── Entry/visa + country essentials, always visible ── */}
            {live && trip.id ? (
              <View ref={(view) => { spots.current.entry = view; }} onLayout={(e: LayoutChangeEvent) => { sectionY.current.entry = e.nativeEvent.layout.y; }}><BeforeYouGoSection tripId={trip.id} /></View>
            ) : null}
            {live && trip.id ? <View ref={(view) => { spots.current.documents = view; }} onLayout={(e: LayoutChangeEvent) => { sectionY.current.documents = e.nativeEvent.layout.y; }}><TripSharedContentSection tripId={trip.id} isHost={realTrip.ownerId === userId || memberRole === 'co_host'} /></View> : null}
            {/* ── §18 offline copy and queue ─────────────────────────────────
                The signed bundle kept as issued, its age and version judged by the
                server's own rule and shown stale as stale; queued changes replayed
                on reconnect with the server's per-operation decision applied. */}
            {live && trip.id ? <TripOfflineCard tripId={trip.id} destination={{ lat: (realTrip as any)?.destinationLat, lng: (realTrip as any)?.destinationLng }} /> : null}
          </> },

          money: { heading: <Chapter title={chapterNames.money} />, body: <>
            {live && trip.id && (displayStatus === 'completed' || trip.status === 'completed' || realTrip.status === 'cancelled') ? <TripFareFollowup tripId={trip.id} /> : null}
            {live && trip.id ? (
              <View testID="trip-reservations-place" ref={(view) => { spots.current.reservations = view; }} onLayout={(e: LayoutChangeEvent) => { sectionY.current.reservations = e.nativeEvent.layout.y; }}><TripReservationsSection tripId={trip.id} zone={realTrip.timezone} isOwner={realTrip.ownerId === userId} /></View>
            ) : null}
            {live && trip.id ? (
              <View ref={(view) => { spots.current.budget = view; }} onLayout={(e: LayoutChangeEvent) => { sectionY.current.budget = e.nativeEvent.layout.y; }}><TripBudgetSection
                tripId={trip.id}
                isOwnerOrCohost={realTrip
                  ? userId === realTrip.ownerId || memberRole === 'co_host'
                  : false}
                isOwner={realTrip ? userId === realTrip.ownerId || memberRole === 'co_host' : false}
              /></View>
            ) : null}
          </> },

          memories: { heading: <Chapter title={chapterNames.memories} />, body: <>
            {live && trip.id ? (
              <TripMemorySection
                tripId={trip.id} ownerId={realTrip.ownerId}
                isOwner={realTrip ? userId === realTrip.ownerId : false}
                tripStatus={realTrip?.status}
              />
            ) : null}
            {/* ── §20.3 the closeout's questions ──────────────────────────────
                Asked once the trip is over or completed: "Did you make it to X?"
                with the two answers RECORD_OUTCOME takes. Recorded only on the
                server's word; refused by name without the kernel. */}
            {live && trip.id && (displayStatus === 'completed' || trip.status === 'completed') ? <>
              <TripCloseoutCard tripId={trip.id} />
              <TripPostTripCard tripId={trip.id} zone={realTrip?.timezone ?? null} />
            </> : null}
            {live && trip.id ? <TripPostsSection tripId={trip.id} /> : null}
            {live && trip.id ? (
              <View style={{ paddingHorizontal: SIDE, marginTop: 36 }}><ReviewsSection
                entityType="trip"
                entityId={trip.id}
                entityName={trip.destinationCity ?? 'this trip'}
                canReview={realTrip?.status === 'completed' && !!userId && userId !== realTrip?.ownerId}
              /></View>
            ) : null}
          </> },

          manage: { heading: <Chapter title={chapterNames.manage} />, body: <>
            {isAuthed && owns && (
              <TripRow icon={Pencil} title="Edit Trip" detail="Name, dates, cover and who can see it" onPress={() => router.push(`/trip/edit?id=${trip.id}` as any)} />
            )}
            {live && isAuthed && trip.id ? <View style={styles.besideCards}><TripContinuity tripId={trip.id} onChanged={()=>{setCrewRefreshKey(k=>k+1);void reloadTrip();}}/></View> : null}
            {/* Mark as complete — shown to trip owner when trip is not yet completed (WP-10: cancel/archive/delete live in TripLifecycleCard below) */}
            {live && isAuthed && realTrip?.ownerId === userId && realTrip?.status !== 'completed' && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Mark trip as complete"
                accessibilityState={{ busy: Boolean(completingTrip) }}
                style={({ pressed }) => [styles.complete, completingTrip && { opacity: 0.6 }, pressed && styles.pressed]}
                onPress={handleMarkComplete}
                disabled={completingTrip}
              >
                {completingTrip
                  ? <ActivityIndicator size="small" color={color.paper} />
                  : <><Check size={21} strokeWidth={2.5} color={color.paper} /><Text style={styles.completeText}>Mark trip as complete</Text></>}
              </Pressable>
            )}
            {live && isAuthed ? (
              <TripLifecycleCard
                tripId={trip.id}
                isOwner={realTrip.ownerId === userId} canLeave={!!roleRead?.canLeave && roleRead.tripId === id && roleRead.viewer === userId && !windowEnded /* not memberRole: it is unread for a moment on every refresh, and the button must not come and go */}
                storedStatus={realTrip.status}
                exclude={['complete']}
                onChanged={(action) => { // after leaving it does not go back: the screen before may be the trip's chat
                  if (action === 'leave') { void forgetTripCopy(trip.id).catch(() => {}); router.replace('/(tabs)/trips'); return; } if (action === 'delete' || action === 'archive') { returnFromTrip(); return; }
                  void reloadTrip();
                }}
              />
            ) : null}
          </> },
        }} />
        <SafeReturnSetupSheet {...safeReturnSetup.sheet} tripId={live ? trip.id : undefined} />
      </EventMenuScrollView>
      <TripBar ref={barRef} chapters={chapters} names={chapterNames} heroEnd={heroEnd} clock={insets.top}
        onBack={returnFromTrip} onJump={jumpTo} onChat={() => { void handleOpenChat(); }} chatBusy={chatLoading} />
      {refreshDelayed ? (
        <View style={[styles.delayed, { bottom: bottomInset + 12 }]} pointerEvents="none">
          <Text accessibilityRole="alert" style={styles.delayedText}>Could not refresh this trip. Retrying…</Text>
        </View>
      ) : null}
      <SafeReturnCheckingSign text={safeReturnSetup.sign ?? planSafeReturnSign} bottom={bottomInset} />

      {/* Layover Mode sheet */}
      <LayoverModeSheet
        visible={layoverOpen}
        onClose={() => setLayoverOpen(false)}
        initialCity={trip.destinationCity ?? undefined} tripId={trip.id} /* census-layover L267: started here = linked here */
      />

      {/* Meetup creation — triggered from availability grid "Plan meetup this day" */}
      {meetupDraft && (
        <MeetupCreationSheet
          tripId={trip.id}
          initialTitle={meetupDraft.title ?? 'Meetup'} initialDate={meetupDraft.date}
          onDismiss={() => setMeetupDraft(null)}
          onCreated={(_, closed) => { meetupDraft.made?.(); if (!closed) setMeetupDraft(null); }}
        />
      )}

      {/* Invite sheet — opened from the Invite button in the top bar (owner only) */}
      <TripInviteSheet
        tripId={trip.id}
        visible={!!inviteOwner && inviteTarget === inviteOwner}
        onDismiss={() => setInviteTarget(null)}
        onInviteSent={() => setCrewRefreshKey((k) => k + 1)}
      />

      {/* Who is on the trip — opened from the faces on the boarding pass */}
      {membersOpen ? <TripMembersSheet type="trip" id={trip.id} title={trip.title} onDismiss={() => { setMembersOpen(false); setCrewRefreshKey((k) => k + 1); }} /> : null}

      {/* Invite links management — view usage and revoke (owner only) */}
      <TripInviteLinksSheet
        tripId={trip.id}
        visible={linksSheetOpen}
        onDismiss={() => setLinksSheetOpen(false)}
      />
    </View>, true
  );
}

function NeedSomeoneLocalSection({
  city, tripId, startDate, endDate, groupSize, travelerLanguage,
}: {
  city?: string | null;
  tripId: string;
  startDate?: string;
  endDate?: string;
  groupSize?: string;
  travelerLanguage?: string;
}) {
  const CATEGORIES = [
    { key: 'arrival', label: 'Arrival Buddy' },
    { key: 'city', label: 'City Buddy' },
    { key: 'nightlife', label: 'Nightlife Buddy' },
    { key: 'language', label: 'Language Buddy' },
    { key: 'content', label: 'Content Buddy' },
  ] as const;

  function handleCategoryPress(category: string) {
    // Buddy search consumes city / category / bookingDate — map the trip's
    // start date onto bookingDate so results match the trip window.
    const params = new URLSearchParams({ city: city ?? '', category, tripId });
    if (startDate) params.set('bookingDate', startDate);
    router.push(`/(rent-a-buddy)/search?${params.toString()}` as any);
  }

  return (
    <View style={nl.wrap}>
      <Text accessibilityRole="header" style={nl.title}>Need someone local?</Text>
      <Text style={nl.sub}>{city ? `Find a buddy in ${city}` : 'Find a local buddy for your trip'}</Text>
      <View style={nl.chips}>
        {CATEGORIES.map((c) => (
          <Pressable accessibilityRole="button" key={c.key} style={({ pressed }) => [nl.chip, pressed && styles.pressed]} onPress={() => handleCategoryPress(c.key)}>
            <Text style={nl.chipText}>{c.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const nl = StyleSheet.create({
  wrap: { marginHorizontal: 12, marginTop: 28, backgroundColor: brand.tint, borderRadius: corner.card, padding: 22 },
  title: { ...displayText(32), color: brand.ink },
  sub: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.ink, marginTop: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 18 },
  chip: { minHeight: 44, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 10, justifyContent: 'center', backgroundColor: brand.paper },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
});

const styles = StyleSheet.create({
  page: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  /** Panels shared with the Roam pages bring no margin of their own. */
  besideCards: { paddingHorizontal: SIDE },
  pressed: { opacity: 0.9, transform: [{ scale: 0.975 }] },
  over: { position: 'absolute', left: 12, right: 12, zIndex: 2, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 },
  overRest: { flexDirection: 'row', gap: 8 },
  overBtn: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 46, borderRadius: 23, paddingHorizontal: 16, backgroundColor: color.paper },
  overBack: { paddingLeft: 10, gap: 3 },
  overText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.35, color: color.ink },
  overRound: { width: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paper },
  softBack: { width: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft, marginLeft: 16, marginBottom: 12 },
  notes: { marginHorizontal: SIDE, marginTop: 34 },
  notesText: { fontSize: 22, lineHeight: 30, fontWeight: '600', letterSpacing: -0.55, color: color.ink },
  photoBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, borderRadius: 24, paddingHorizontal: 18, paddingVertical: 12, backgroundColor: color.paper },
  photoMain: { backgroundColor: brand.orange },
  photoBtnText: { ...voice.button, color: color.ink },
  layover: { marginHorizontal: 12, marginTop: 28 },
  layoverPhoto: { borderRadius: corner.card, minHeight: 196, justifyContent: 'flex-end', paddingHorizontal: 20, paddingTop: 80, paddingBottom: 20 },
  layoverTitle: { ...voice.section, color: color.paper },
  layoverText: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: color.paper, marginTop: 4 },
  complete: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 56, borderRadius: 28, paddingHorizontal: 22, paddingVertical: 14, marginHorizontal: SIDE, marginTop: 20, backgroundColor: color.ink },
  completeText: { ...voice.button, color: color.paper },
  delayed: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
  delayedText: { overflow: 'hidden', borderRadius: 24, paddingHorizontal: 20, paddingVertical: 13, backgroundColor: color.ink, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: color.paper, textAlign: 'center' },
});

function formatGapLabel(dateStr: string): string {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en', {
    weekday: 'short', month: 'short', day: 'numeric',
  });
}

function GapDayNudgeSection({
  gapDays, destination: _destination, tripId: _tripId, onChipPress,
}: {
  gapDays: string[];
  destination: string;
  tripId: string;
  onChipPress: (day: string) => void;
}) {
  return (
    <View style={gn.wrap}>
      <Text style={gn.label} accessibilityRole="header">Unplanned days</Text>
      <Text style={gn.hint}>Tap a day to ask Telegraph for ideas</Text>
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={gn.rail} contentContainerStyle={gn.row}>
        {gapDays.map((d) => {
          const label = formatGapLabel(d);
          const [weekday, date] = label.split(', ');
          const [month, day] = (date ?? '').split(' ');
          return (
            <Pressable
              key={d}
              accessibilityRole="button" accessibilityLabel={label}
              style={({ pressed }) => [gn.day, pressed && styles.pressed]}
              onPress={() => onChipPress(d)}
            >
              {day ? <View aria-hidden style={gn.date}><Text style={gn.small}>{weekday}</Text><Text style={gn.number}>{day}</Text><Text style={gn.small}>{month}</Text></View> : <Text style={gn.small}>{label}</Text>}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const gn = StyleSheet.create({
  wrap: { marginTop: 32 },
  label: { ...voice.section, color: color.ink, paddingHorizontal: SIDE },
  hint: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary, paddingHorizontal: SIDE, marginTop: 2 },
  rail: { marginTop: 14 },
  row: { gap: 8, paddingHorizontal: SIDE },
  date: { alignItems: 'center' },
  day: { minWidth: 84, borderRadius: corner.tile, paddingHorizontal: 16, paddingVertical: 14, alignItems: 'center', backgroundColor: brand.tint },
  small: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: color.ink },
  number: { ...voice.code, color: color.ink },
});

// ── EventsNearTripSection ─────────────────────────────────────────────────────

function EventCoverImage({ uri, style, emptyStyle }: { uri: string; style: any; emptyStyle: any }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <CityPhoto scene="crowd" shade="none" width={520} height={620} style={[style, emptyStyle]} />
    );
  }
  return <CachedImage source={{ uri }} style={style} onError={() => setFailed(true)} />;
}

function EventsNearTripSection({ tripId, revision }: { tripId: string; revision: number }) {
  const focused = useScreenFocused();
  const menuRevision = useEventMenuRevision();
  const [batch, setBatch] = useState<{ revision: number; menuRevision: number; events: EventSummary[] }>();
  const events = focused && batch?.revision === revision && batch.menuRevision === menuRevision ? batch.events : [];

  useEffect(() => {
    if (!focused) { setBatch(undefined); return; }
    let cancelled = false;
    getEventsNearTrip(tripId).then((res) => {
      if (cancelled) return;
      setBatch({ revision, menuRevision, events: res.ok && res.data ? res.data.events.slice(0,10) : [] });
    }).catch(() => {
      if (!cancelled) setBatch(undefined);
    });
    return () => { cancelled = true; };
  }, [tripId, revision, focused, menuRevision]);

  if (!events.length) return null;

  return (
    <View style={ev.wrap}>
      <Text style={ev.title} accessibilityRole="header">Events here</Text>
      <EventMenuScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={ev.row}
      >
        {events.map(e=><TripEventCard key={e.id} e={e} tripId={tripId}/>)}
      </EventMenuScrollView>
    </View>
  );
}

function TripEventCard({e,tripId}:{e:EventSummary;tripId:string}) {
  const visibleRef=useVisibleEvent(e.id,e.evidenceResponse);
  return (
          <Pressable
            ref={visibleRef} collapsable={false}
            accessibilityRole="button" style={ev.card}
            onPress={() => router.push(`/event/${e.id}?tripId=${tripId}${e.evidenceResponse?'&menuResponse='+encodeURIComponent(e.evidenceResponse):''}` as any)}
          >
            {e.coverUrl ? (
              <EventCoverImage uri={e.coverUrl} style={StyleSheet.absoluteFill} emptyStyle={null} />
            ) : (
              <CityPhoto scene="crowd" shade="none" width={520} height={620} style={StyleSheet.absoluteFill} />
            )}
            <PhotoShade shade="foot" />
            <Text style={ev.cardTitle} numberOfLines={3}>{e.title}</Text>
            {e.startsAt ? (
              <Text style={ev.cardMeta}>{eventWhen(e.startsAt, e.timezone)}</Text>
            ) : null}
            {e.locationName ? (
              <Text style={ev.cardMeta} numberOfLines={1}>{e.locationName}</Text>
            ) : null}
          </Pressable>
  );
}

const ev = StyleSheet.create({
  wrap:        { marginTop: 36, gap: 14 },
  title:       { ...voice.section, color: color.ink, paddingHorizontal: SIDE },
  row:         { gap: 8, paddingHorizontal: SIDE },
  card:        { width: 220, minHeight: 268, borderRadius: corner.tile, overflow: 'hidden', backgroundColor: color.ink, justifyContent: 'flex-end', padding: 16, paddingTop: 100 },
  cardTitle:   { ...voice.card, color: color.paper, marginBottom: 4 },
  cardMeta:    { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.15, color: color.paper },
});

export default function TripDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { configured, isAuthed, userId, sessionRevision } = useSession();
  const viewer = configured && isAuthed ? userId : null;
  return (
    <ScreenErrorBoundary>
      <TripDetailScreen key={JSON.stringify([id, viewer, sessionRevision])} />
    </ScreenErrorBoundary>
  );
}

const TRIP_CHAT_LIMIT_MS = 15_000;

/** Stop waiting when the screen loses focus. The transport can still finish in the background. */
async function waitForTripChat(reply: ReturnType<typeof openTripChat>, signal: AbortSignal) {
  type Result = Awaited<ReturnType<typeof openTripChat>>;
  let stopWaiting!: () => void;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Result | null>((resolve) => {
    stopWaiting = () => resolve(null);
    signal.addEventListener('abort', stopWaiting, { once: true });
    timer = setTimeout(() => resolve({
      ok: false, data: null, errorKind: 'network_unreachable',
      message: 'The trip chat is taking too long to open. Check your connection and try again.',
    }), TRIP_CHAT_LIMIT_MS);
  });
  try {
    return await Promise.race([reply, deadline]);
  } catch {
    return { ok: false, data: null, errorKind: 'network_unreachable', message: 'Could not open the trip chat. Try again.' } as const;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stopWaiting);
  }
}
