import { EventMenuScrollView } from '../../src/features/eventMenu/EventMenuScrollView.tsx'; import { showAlert } from '../../src/lib/showAlert.ts';
import React, { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary';
import { View, Text, ScrollView, Pressable, ActivityIndicator, StyleSheet, Alert, Share, RefreshControl, type LayoutChangeEvent } from 'react-native';
import { CachedImage } from '../../src/components/CachedImage';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, Pencil, MessageCircle, Calendar, Plane, Users, BookImage, CalendarClock, MapPin, ShieldCheck, Radio, Link2, Bell } from 'lucide-react-native';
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
import { color, space, radius, type as t, avatar, dot } from '../../src/theme/tokens';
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
  const { action: nextBestAction } = useNextBestAction(live ? id : null);

  // Perf timing: fire on every focus cycle when trip data is loaded.
  // epoch increments on each focus so warm opens fire even without data changes.
  const hasTrip = !!realTrip; useEffect(() => {
    if (hasTrip) markFirstContent();
  }, [epoch, hasTrip, markFirstContent]);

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
  const [linksSheetOpen, setLinksSheetOpen] = useState(false);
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
  const sheetOpen = layoverOpen || linksSheetOpen || meetupDraft !== null || (inviteTarget !== null && inviteTarget === inviteOwner);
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

  const handleGapDayChipPress = useCallback((day?: string) => {
    pageScrollRef.current?.scrollTo({ y: commandBarY.current, animated: true });
    if (day && commandBarRef.current?.ask(`Fill free time on ${formatGapLabel(day)}`, undefined, day)) return; // words the server knows (parseIntent)
    // Small delay lets the scroll animation start before the keyboard appears
    setTimeout(() => { commandBarRef.current?.focus(); }, 350);
  }, []);

  const { measurePlan, scrollToPlan, planY } = useTripPlanFocus(
    realTrip?.id === id ? id : undefined, focus, pageScrollRef,
  );
  const sectionY = useRef<Record<string, number>>({});
  /** A button under an answer of Ask Telegraph: the page's own form or place for it. */
  const openTelegraphStep = (step: TelegraphStep): boolean => {
    if (step.kind === 'create_meetup') { setMeetupDraft({ title: step.title, date: step.day, made: step.made }); return true; }
    if (step.kind === 'open_poll') {
      if (sectionY.current.poll == null) return false;
      pageScrollRef.current?.scrollTo({ y: sectionY.current.poll, animated: true });
      return true;
    }
    if (step.kind !== 'add_to_plan') return false;
    if (step.action === 'reschedule') { if (planY == null) return false; scrollToPlan(); return true; }
    return planAdd.current?.({ title: step.title, category: planCategoryOf(step.category), day: step.day, made: step.made }) ?? false;
  };
  const { isEnabled: flagOn } = useFeatureFlags();
  const readinessFix = (category: string) => {
    const y = ['plan', 'stay', 'transport'].includes(category) ? planY : sectionY.current[category];
    if (y != null) pageScrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true });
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
              showAlert('Error', 'Could not mark the trip as complete. Try again.');
            }
          },
        },
      ],
    );
  }

  async function handleShareTrip() {
    if (!live || !id || !realTrip || shareLoading) return;
    setShareLoading(true); const tripName = realTrip.title ?? realTrip.destinationCity ?? 'a trip'; const titleSuffix = realTrip.title ? ` — ${realTrip.title}` : '';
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
  const backRow = (
    <View style={{ paddingTop: insets.top + space.sm, paddingHorizontal: space.md, paddingBottom: space.sm }}>
      <Pressable onPress={returnFromTrip} accessibilityRole="button" accessibilityLabel="Back" hitSlop={8} style={{ padding: 4 }}>
        <ChevronLeft size={22} color={color.ink} />
      </Pressable>
    </View>
  );
  const reading = <View style={{ flex: 1, backgroundColor: color.paper }}>{backRow}<ActivityIndicator style={{ flex: 1 }} color={color.signal} /></View>;
  if (!configured) return reading;

  if (!isAuthed) {
    return (
      <View style={{ flex: 1, backgroundColor: color.paper, alignItems: 'center', justifyContent: 'center', padding: space.xl }}>
        <Text style={{ ...t.bodyStrong, color: color.ink, marginBottom: space.sm }}>Sign in to view trips</Text>
        <Text style={{ ...t.small, color: color.mute, textAlign: 'center', marginBottom: space.lg }}>
          You need to be signed in to view trip details.
        </Text>
        <Pressable
          style={{ paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.pill, backgroundColor: color.signal }}
          onPress={returnFromTrip} accessibilityRole="button"
        >
          <Text style={{ color: '#fff', fontWeight: '700' }}>Go back</Text>
        </Pressable>
      </View>
    );
  }

  if (loading || (live && !!id && !realTrip && !tripError && previewRead === 'reading')) return withSafeReturn(reading);

  // Network/API failure is NOT "trip not found" — show an honest error with
  // retry instead of the misleading not-found copy (beta-audit fix).
  const ownShare = live && !!id && <OwnCrewShare tripId={id} />; if (!realTrip && (tripError || previewRead === 'failed')) { // a share of one's own can still be stopped
    return withSafeReturn(
      <View style={{ flex: 1, backgroundColor: color.paper, alignItems: 'center', justifyContent: 'center', padding: space.xl }}>
        <Text style={{ ...t.bodyStrong, color: color.ink, marginBottom: space.sm }}>Couldn't load this trip</Text>
        <Text style={{ ...t.small, color: color.mute, textAlign: 'center' }}>Check your connection and try again.</Text>
        <Pressable
          style={{ marginTop: space.lg, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.pill, backgroundColor: color.signal }}
          onPress={reloadTrip} accessibilityRole="button"
        >
          <Text style={{ color: '#fff', fontWeight: '700' }}>Try again</Text>
        </Pressable>
        <Pressable style={{ marginTop: space.sm, padding: space.sm }} onPress={returnFromTrip} accessibilityRole="button">
          <Text style={{ ...t.small, color: color.mute }}>Go back</Text>
        </Pressable>{ownShare}
      </View>
    );
  }

  // Private trip: server returned a minimal preview sentinel instead of full detail.
  if (!realTrip && privateTrip) {
    return withSafeReturn(
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        {backRow}
        <ScrollView keyboardShouldPersistTaps="handled">
          <PrivateTripCard trip={privateTrip} />{ownShare}
        </ScrollView>
      </View>
    );
  }

  if (!realTrip) {
    return withSafeReturn(
      <View style={{ flex: 1, backgroundColor: color.paper, alignItems: 'center', justifyContent: 'center', padding: space.xl }}>
        <Text style={{ ...t.bodyStrong, color: color.ink, marginBottom: space.sm }}>Trip not found</Text>
        <Text style={{ ...t.small, color: color.mute, textAlign: 'center' }}>This trip may have been deleted or you may not have access to it.</Text>
        <Pressable
          style={{ marginTop: space.lg, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.pill, backgroundColor: color.signal }}
          onPress={returnFromTrip} accessibilityRole="button"
        >
          <Text style={{ color: '#fff', fontWeight: '700' }}>Go back</Text>
        </Pressable>{ownShare}
      </View>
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

  // todayDate, displayStatus and windowEnded come from useTripClock above.

  return withSafeReturn(
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <EventMenuScrollView automaticallyAdjustKeyboardInsets
        scrollRef={pageScrollRef}
        testID="trip-detail-scroll"
        contentContainerStyle={{ paddingBottom: bottomInset }}
        showsVerticalScrollIndicator={false}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl refreshing={pageRefreshing} onRefresh={handlePageRefresh} />
        }
      >
        {refreshDelayed ? <Text accessibilityRole="alert" style={{ ...t.bodyStrong, color: color.ink }}>Could not refresh this trip. Retrying…</Text> : null}
        <View style={[styles.topBar, { paddingTop: insets.top + space.sm }]}>
          <Pressable style={styles.backBtn} onPress={returnFromTrip} accessibilityRole="button" accessibilityLabel="Back" hitSlop={8}>
            <ChevronLeft size={22} color={color.signal} />
            <Text style={styles.backText}>My Trip</Text>
          </Pressable>
          {/* An owner gets up to seven actions here (Chat, Invite, Share Trip,
              Links, Edit Trip, Remind me, and Rent a Buddy when it is on): about
              720pt in one row on a ~390pt phone, so Links and Remind me were off
              the screen. They scroll sideways now, right-aligned when they fit. */}
          <ScrollView keyboardShouldPersistTaps="handled"
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ flex: 1 }}
            contentContainerStyle={styles.topActions}
          >
          {isAuthed && (
            <Pressable
              accessibilityRole="button" accessibilityLabel="Chat" accessibilityState={{ busy: chatLoading }} style={[styles.topBtn, chatLoading && { opacity: 0.5 }]}
              onPress={() => { void handleOpenChat(); }}
              disabled={chatLoading}
              hitSlop={6}
            >
              {chatLoading
                ? <ActivityIndicator size="small" color={color.signal} />
                : (
                  <MessageCircle size={15} color={color.signal} />
                )
              }
              <Text style={[styles.topBtnText, { color: color.signal }]}>Chat</Text>
            </Pressable>
          )}
          {inviteOwner && (
            <Pressable
              accessibilityRole="button" style={styles.topBtn}
              onPress={() => setInviteTarget(inviteOwner)}
              hitSlop={6}
            >
              <Users size={15} color={color.signal} />
              <Text style={[styles.topBtnText, { color: color.signal }]}>Invite</Text>
            </Pressable>
          )}
          {rentBuddyEnabled && (
            <Pressable
              accessibilityRole="button" style={styles.topBtn}
              hitSlop={6}
              onPress={() => {
                // Buddy search reads city/category/bookingDate — pass what it consumes.
                const params = new URLSearchParams();
                if (realTrip?.id) params.set('tripId', realTrip.id);
                if (trip.destinationCity) params.set('city', trip.destinationCity);
                if (realTrip?.startDate) params.set('bookingDate', realTrip.startDate);
                router.push(`/(rent-a-buddy)/search?${params.toString()}` as any);
              }}
            >
              <Users size={15} color={color.ink} /><Text style={styles.topBtnText}>Rent a Buddy</Text>
            </Pressable>
          )}
          {isAuthed && realTrip?.ownerId === userId && (
            <Pressable
              accessibilityRole="button" accessibilityLabel="Share Trip" accessibilityState={{ busy: shareLoading }} style={[styles.topBtn, shareLoading && { opacity: 0.5 }]}
              hitSlop={6}
              disabled={shareLoading}
              onPress={handleShareTrip}
            >
              {shareLoading
                ? <ActivityIndicator size={14} color={color.ink} />
                : <PortavaShareIcon size={15} color={color.ink} />}
              <Text style={styles.topBtnText}>Share Trip</Text>
            </Pressable>
          )}
          {isAuthed && realTrip?.ownerId === userId && (
            <Pressable
              accessibilityRole="button" style={styles.topBtn}
              hitSlop={6}
              onPress={() => setLinksSheetOpen(true)}
            >
              <Link2 size={15} color={color.ink} />
              <Text style={styles.topBtnText}>Links</Text>
            </Pressable>
          )}
          {isAuthed && realTrip?.ownerId === userId && (
            <Pressable
              accessibilityRole="button" style={styles.topBtn}
              hitSlop={6}
              onPress={() => router.push(`/trip/edit?id=${trip.id}` as any)}
            >
              <Pencil size={15} color={color.ink} /><Text style={styles.topBtnText}>Edit Trip</Text>
            </Pressable>
          )}
          {isAuthed && (
            <Pressable
              accessibilityRole="button" style={styles.topBtn}
              hitSlop={6}
              onPress={() => router.push(
                `/reminders/new?targetType=trip&targetId=${encodeURIComponent(trip.id)}&targetLabel=${encodeURIComponent(trip.title ?? 'Trip')}` as any,
              )}
            >
              <Bell size={15} color={color.ink} /><Text style={styles.topBtnText}>Remind me</Text>
            </Pressable>
          )}
          </ScrollView>
        </View>
        <TripHero trip={trip} timezone={realTrip.timezone} shownStatus={displayStatus} underHead={live && trip.id ? <TripRunningLayover layovers={layovers} part="now" /> : null} />{/* the layover the person is in: the trip hands over to it, so it comes first */}

        {/* Destination city overview card — shows city/country heading + any
            trip notes as a city description; tappable to open in maps */}
        <TripDestinationInfoCard trip={trip} />

        {/* "See destination" — shown when the trip's destination has been linked
            to a canonical place; taps through to the Living Destination Page. */}
        {canonicalTripPlace ? (
          <Pressable
            style={styles.seeDestinationRow}
            onPress={() => router.push(`/place/${(realTrip as any).destinationPlaceId}` as any)}
            accessibilityRole="link"
            accessibilityLabel={`See ${canonicalTripPlace.name} destination page`}
          >
            <MapPin size={16} color={color.signal} />
            <Text style={styles.seeDestinationText}>
              📍 {canonicalTripPlace.name} — See destination →
            </Text>
          </Pressable>
        ) : null}

        {/* ── Before you go — entry/visa + country essentials, always visible ── */}
        {live && trip.id ? (
          <View onLayout={(e: LayoutChangeEvent) => { sectionY.current.entry = e.nativeEvent.layout.y; }}><BeforeYouGoSection tripId={trip.id} /></View>
        ) : null}

        {/* ── Trip notes ── */}
        {trip.tripNotes ? (
          <View style={styles.tripNotesCard}>
            <Text style={styles.tripNotesText}>{trip.tripNotes}</Text>
          </View>
        ) : null}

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
                  pageScrollRef.current?.scrollTo({ y: commandBarY.current, animated: true });
                  const { meetupId, meetupTime, meetupLocation } = params;
                  return commandBarRef.current.ask(params.prompt, meetupId ? { meetupId, meetupTime, meetupLocation } : undefined);
                }
              } else if (kind === 'create_meetup') {
                setMeetupDraft({ date: todayDate });
              } else if (kind === 'open_poll' && sectionY.current.poll != null) {
                pageScrollRef.current?.scrollTo({ y: sectionY.current.poll, animated: true });
              } else {
                return false;
              }
              return true;
            }}
          />
        ) : null}

        {/* ── §11 Today ────────────────────────────────────────────────────
            The five questions in §11.2's order, from GET /today, with §17.2's
            switch obeyed (a banner first, discovery withheld when the server
            says so) and §10.3's sampling interval stated. An unreadable Today
            renders as unavailable, never as a quiet day. */}
        {live && trip.id ? <TripTodayCard tripId={trip.id} onAttention={setAttentionMode} /> : null}{live && trip.id ? <TripRunningLayover layovers={layovers} part="ahead" /> : null}{/* their layovers that have not begun; the one they are in stands under the head of the page */}

        {/* ── §17.3 rescue — only under a non-NORMAL switch ───────────────
            The traveller names the problem in the server's vocabulary and gets
            the server's plan; whether the disruption was declared is the
            server's word (with the kernel off it says "not declared"). */}
        {live && trip.id ? <TripRescueEntry tripId={trip.id} attentionMode={attentionMode} onOpenChat={() => { void handleOpenChat(); }} onStartSafeReturn={activeSafeReturnSession ? undefined : safeReturnSetup.open} /> : null}{live && trip.id ? <TripFreeTimeCard tripId={trip.id} /> : null}{live && trip.id ? <TripReplanCard tripId={trip.id} /> : null}{/* TM-live TRIP-F21: free time, I'm bored, opportunities, replan, pulse */}

        {/* ── §18 offline copy and queue ─────────────────────────────────
            The signed bundle kept as issued, its age and version judged by the
            server's own rule and shown stale as stale; queued changes replayed
            on reconnect with the server's per-operation decision applied. */}
        {live && trip.id ? <TripOfflineCard tripId={trip.id} destination={{ lat: (realTrip as any)?.destinationLat, lng: (realTrip as any)?.destinationLng }} /> : null}

        {/* ── §7.3 conflicts on the timeline ───────────────────────────────
            A day that carries a temporal conflict is named above the plan,
            with the plans in it and the kind; a measured, clean timeline
            shows nothing here. TR130: a conflict is not silently rendered as
            a normal itinerary. */}
        {live && trip.id ? <TripTimelineConflictsCard tripId={trip.id} /> : null}

        {/* ── §20.3 the closeout's questions ──────────────────────────────
            Asked once the trip is over or completed: "Did you make it to X?"
            with the two answers RECORD_OUTCOME takes. Recorded only on the
            server's word; refused by name without the kernel. */}
        {live && trip.id && (displayStatus === 'completed' || trip.status === 'completed') ? <>
          <TripCloseoutCard tripId={trip.id} />
          <TripFareFollowup tripId={trip.id} />
          <TripPostTripCard tripId={trip.id} />
        </> : live && trip.id && realTrip.status === 'cancelled' ? <TripFareFollowup tripId={trip.id} /> : null}

        {/* ── Trip Readiness — renders nothing when flag is off (null response) ── */}
        {live && trip.id ? (
          <TripReadinessCard tripId={trip.id} refresh={readinessRefresh} onSummary={handleReadiness} onFix={readinessFix} unavailable={{ ...(flagOn('reservation_import_enabled') ? {} : { reservations: 'Optional — reservations cannot be added in the app yet.' }), ...(realTrip && (userId === realTrip.ownerId || memberRole === 'co_host') ? {} : { budget: 'Only the trip owner or a co-host can set the budget.' }) }} />
        ) : null}

        {/* ── §7 schedule feasibility ──────────────────────────────────────
            Mounted next to readiness deliberately: readiness answers "have you
            arranged this trip", feasibility answers "can you physically do it".
            Only INFEASIBLE is a proof — the card draws the other verdicts as
            what they are, and renders itself rather than vanishing when the
            check could not run. */}
        {live && trip.id ? <TripFeasibilityCard tripId={trip.id} load={cardReads?.feasibility} /> : null}{live && trip.id ? <TripTransportPolicyCard tripId={trip.id} load={cardReads?.feasibility} isOwner={realTrip.ownerId === userId} /> : null}

        {/* ── §10 crew presence ────────────────────────────────────────────
            The first reader §10 has ever had: five migrations built presence
            and nothing displayed it. Stale rows are shown rather than hidden —
            §10.4 needs last-known data to remain available — but never drawn
            like live ones. */}
        {live && trip.id ? <TripCrewPresenceCard tripId={trip.id} /> : null}{live && trip.id && (realTrip.ownerId === userId || memberRole === 'co_host') ? <JoinRequestsList tripId={trip.id} onOpenAll={() => router.push('/trip/join-requests' as any)} onApproved={() => setCrewRefreshKey((k) => k + 1)} /> : null}{live && trip.id ? <TripRegroupCard tripId={trip.id} timezone={realTrip?.timezone ?? null} /> : null}{/* TM-live TRIP-F19: regroup + meeting checkpoints */}

        {/* ── §8 decisions and risks ───────────────────────────────────────
            The chain §8 describes — goal, decision task, proposals, §7
            feasibility, risk register, recommendation — reaching a screen for
            the first time. INSUFFICIENT_BASIS renders as itself; the card's
            whole discipline is not letting it look like approval. */}
        {live && trip.id ? <React.Fragment key={`decisions-${decisionsKey}`}><TripDecisionsCard tripId={trip.id} load={cardReads?.decisions} /></React.Fragment> : null}{live && trip.id ? <TripDecisionComposer tripId={trip.id} onAdded={() => setDecisionsKey((k) => k + 1)} /> : null}{live && trip.id ? <View onLayout={e => { sectionY.current.poll = e.nativeEvent.layout.y; }}><TripBallotsCard tripId={trip.id} load={cardReads?.decisions} isOwner={realTrip.ownerId === userId} /></View> : null}

        {/* ── §5.1 stage spine ─────────────────────────────────────────────
            Stages, legs and plan attendance reaching a screen for the first
            time. Orphaned references are DISPLAYED rather than tidied away:
            the FKs make them impossible, which is exactly why silence about
            one would be a dropped row. */}
        {live && trip.id ? <React.Fragment key={`stages-${stagesKey}`}><TripStageSpineCard tripId={trip.id} /></React.Fragment> : null}{live && trip.id ? <TripStructureComposer tripId={trip.id} loadDecisions={cardReads?.decisions} tripTimezone={tripTimezoneOf(realTrip)} onAdded={(kind) => (kind === 'goal' ? setDecisionsKey((k) => k + 1) : setStagesKey((k) => k + 1))} /> : null}{live && trip.id ? <TripStageControls tripId={trip.id} refreshKey={stagesKey} onChanged={() => setStagesKey((k) => k + 1)} /> : null}

        {/* ── §14.1 TripMapProjection ──────────────────────────────────────
            The projection's SHAPE, not its geometry: what this trip has to put
            on a map, and — the load-bearing part — which layers could not be
            read. A map missing its saved places looks exactly like a trip with
            none saved, and only this line tells them apart. */}
        {live && trip.id ? <TripMapLayersCard tripId={trip.id} /> : null}{live && trip.id && userId ? <PrivatePlacesCard tripId={trip.id} currentUserId={userId} /> : null}{/* TR256: own + granted private places */}

        {/* ── FSQ places — renders nothing until city is ingested server-side ── */}
        {live ? (
          <TripFsqPlacesSection cityKey={toFsqCityKey(trip.destinationCity, trip.destinationCountry) ?? undefined} />
        ) : null}

        {/* Planning prompts don't make sense once the trip has ended — derive
            from end date rather than the (possibly stale) stored status. */}
        {displayStatus !== 'completed' && (
          <TodayNextUp nextUp={null} tripId={trip.id} action={nextBestAction} onViewPlan={scrollToPlan} />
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
          <View onLayout={(e: LayoutChangeEvent) => { commandBarY.current = e.nativeEvent.layout.y; }}>
            <ConciergeCommandBar
              ref={commandBarRef}
              tripId={trip.id}
              destination={trip.destinationCity}
              onStep={openTelegraphStep}
            />
          </View>
        ) : null}

        <View key={trip.id} onLayout={measurePlan}>
          {live && !isPendingInvite && trip.destinationCity && <View style={{ marginHorizontal: space.lg, marginTop: space.md }}><EventSession
            scope={{surface:'trip_planning',tripId:trip.id,city:trip.destinationCity}} zone={realTrip.timezone}
            onPublished={()=>refreshEventMenu(n=>n+1)}/></View>}
          {live && userId && !isPendingInvite && <WholeTrailReviews key={trip.id + userId + eventOwnerEpoch} tripId={trip.id} zone={realTrip.timezone}/>}
          <TripPlanSection editBuffer={editBuffer} key={JSON.stringify([trip.id, userId])}
            safeReturn={safeReturn}
            loadPlans={cardReads?.plan}
            tripId={trip.id}
            currentUserId={userId ?? ''}
            isOwner={realTrip ? userId === realTrip.ownerId : false}
            isPendingInvite={isPendingInvite}
            tripStartDate={realTrip?.startDate ?? undefined}
            tripEndDate={realTrip?.endDate ?? undefined}
            pageScrollRef={pageScrollRef}
            onSafeReturnSign={setPlanSafeReturnSign}
            addRef={planAdd}
          />
        </View>{live && trip.id && userId ? <TripPlanPrivacyCard tripId={trip.id} currentUserId={userId} loadPlans={cardReads?.plan} foundInSearch={foundInSearch(realTrip, displayStatus)} /> : null}{/* census-trips TR116: §6.3 scope, read and set */}{live && trip.id && userId ? <TripPlanAttendanceCard tripId={trip.id} currentUserId={userId} loadPlans={cardReads?.plan} /> : null}{/* census-trips TR149: §9.1 attendance */}
        {live && trip.id ? (
          <><View testID="trip-reservations-place" onLayout={(e: LayoutChangeEvent) => { sectionY.current.reservations = e.nativeEvent.layout.y; }}><TripReservationsSection tripId={trip.id} zone={realTrip.timezone} isOwner={realTrip.ownerId === userId} /></View><TripGeofenceCard tripId={trip.id} isOwner={realTrip.ownerId === userId} isMember={realTrip.ownerId === userId || (!!memberRole && memberRole !== 'invited' && !isPendingInvite)} /></>
        ) : null}
        {live && trip.id ? (
          <TripAvailabilitySection
            tripId={trip.id}
            currentUserId={userId ?? ''}
            startDate={realTrip?.startDate ?? undefined}
            endDate={realTrip?.endDate ?? undefined}
            onPlanMeetup={(date) => setMeetupDraft({ date })}
          />
        ) : null}
        {/* ── Events near this destination ── */}
        {live && trip.id ? (
          <EventsNearTripSection key={trip.id+eventOwnerEpoch} tripId={trip.id} revision={eventRevision} />
        ) : null}

        {/* A "Saved Ideas" section sat here, fed `ideas={[]}`: it always said
            "Save places from the Discovery Wall…" directly above the real Saved
            Places list below. Removed, as was a Trip Circle card hardwired to
            "0 buddies" (the Find Your Circle banner further down is the real
            entry) and a Trip Stamps card hardwired to "No stamps yet". */}
        {live && userId ? <View style={styles.besideCards}>{flagOn('roam_public_live_plans_enabled') && flagOn('shared_moments_enabled') ? <TripRoamPanel key={userId+trip.id} trip={trip.id} viewer={userId} /> : <InterruptedRoamActions />}</View> : null}
        <TripSavedPlacesSection tripId={trip.id} />{live && trip.id ? <View onLayout={(e: LayoutChangeEvent) => { sectionY.current.documents = e.nativeEvent.layout.y; }}><TripSharedContentSection tripId={trip.id} isHost={realTrip.ownerId === userId || memberRole === 'co_host'} /></View> : null}

        {live && trip.id ? (
          <NeighborhoodMatchSection tripId={trip.id} />
        ) : null}

        {live && trip.id && (
          <Pressable
            accessibilityRole="button" style={styles.circleFindBanner}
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
          >
            <Radio size={16} color="#2E7D32" />
            <Text style={styles.circleFindBannerText}>Find Your Circle →</Text>
          </Pressable>
        )}

        {live && trip.id && (
          <Pressable
            accessibilityRole="button" style={styles.circleShareBanner}
            onPress={() => router.push({ pathname: '/circle-context-settings', params: { contextType: 'trip', contextId: trip.id, contextLabel: trip.destinationCity ?? 'this trip' } } as any)}
          >
            <Users size={16} color={color.deep} />
            <Text style={styles.circleShareBannerText}>Circle sharing settings for this trip →</Text>
          </Pressable>
        )}

        {/* Layover Mode entry — shown between the circle banners and CompassTripBrief */}{live && trip.id ? <TripLayoverConnectionsCard tripId={trip.id} layovers={layovers} currentUserId={userId} isHost={realTrip.ownerId === userId || (roleRead?.role === 'co_host' && roleRead.tripId === id && roleRead.viewer === userId) /* not memberRole: see canLeave below */} /> : null}
        <Pressable accessibilityRole="button" style={styles.layoverBanner} onPress={() => setLayoverOpen(true)}>
          <View style={styles.layoverBannerIcon}>
            <Plane size={18} color="#1565C0" />
          </View>
          <View style={styles.layoverBannerBody}>
            <Text style={styles.layoverBannerTitle}>Layover at this destination?</Text>
            <Text style={styles.layoverBannerSub}>Plan your time, transit tips, stay safe →</Text>
          </View>
        </Pressable>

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

        <CompassBriefErrorBoundary>
          <CompassTripBrief
            tripId={id}
            city={realTrip?.destinationCity ?? trip?.destinationCity ?? undefined}
            startDate={realTrip?.startDate ?? undefined}
            endDate={realTrip?.endDate ?? undefined}
          />
        </CompassBriefErrorBoundary>
        <CompassBriefErrorBoundary>
          <TripHeartbeatCard tripId={id} />
        </CompassBriefErrorBoundary>
        <TripMapPreview tripId={trip.id} />
        {live && trip.id ? (
          <TripCrewSection tripId={trip.id} refreshKey={crewRefreshKey} />
        ) : null}
        {activeSafeReturnSession ? (
          <ActiveSafeReturnCard
            session={activeSafeReturnSession}
            onSessionEnded={endSafeReturn}
            onSessionUpdated={safeReturn.update}
          />
        ) : (
          <Pressable
            style={[styles.safeSetupBtn, safeReturnSetup.checking && { opacity: 0.7 }]}
            accessibilityRole="button" accessibilityLabel={safeReturnSetup.checking ? 'Checking…' : 'Set up Safe Return'} accessibilityState={{ busy: safeReturnSetup.checking }} onPress={safeReturnSetup.open}
            disabled={safeReturnSetup.checking}
          >
            {safeReturnSetup.checking
              ? <ActivityIndicator size="small" color={color.deep} />
              : <ShieldCheck size={16} color={color.deep} />}
            <Text style={styles.safeSetupBtnText}>
              {safeReturnSetup.checking ? 'Checking…' : 'Set up Safe Return'}
            </Text>
          </Pressable>
        )}
        {/* The missed check-in question is in withSafeReturn above, the same one whatever this page shows. */}
        {live && isAuthed && trip.id ? <View style={styles.besideCards}><TripContinuity tripId={trip.id} onChanged={()=>{setCrewRefreshKey(k=>k+1);void reloadTrip();}}/></View> : null}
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
        {/* Mark as complete — shown to trip owner when trip is not yet completed (WP-10: cancel/archive/delete live in TripLifecycleCard above) */}
        {live && isAuthed && realTrip?.ownerId === userId && realTrip?.status !== 'completed' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Mark trip as complete"
            accessibilityState={{ busy: Boolean(completingTrip) }}
            style={[styles.markCompleteBtn, completingTrip && { opacity: 0.6 }]}
            onPress={handleMarkComplete}
            disabled={completingTrip}
          >
            {completingTrip
              ? <ActivityIndicator size="small" color={color.success} />
              : <Text style={styles.markCompleteBtnText}>Mark trip as complete</Text>}
          </Pressable>
        )}
        <SafeReturnSetupSheet {...safeReturnSetup.sheet} tripId={live ? trip.id : undefined} />
        {live && trip.id ? <TripPostsSection tripId={trip.id} /> : null}
        {live && trip.id ? (
          <TripMemorySection
            tripId={trip.id} ownerId={realTrip.ownerId}
            isOwner={realTrip ? userId === realTrip.ownerId : false}
            tripStatus={realTrip?.status}
          />
        ) : null}
        {live && trip.id ? (
          <View onLayout={(e: LayoutChangeEvent) => { sectionY.current.budget = e.nativeEvent.layout.y; }}><TripBudgetSection
            tripId={trip.id}
            isOwnerOrCohost={realTrip
              ? userId === realTrip.ownerId || memberRole === 'co_host'
              : false}
            isOwner={realTrip ? userId === realTrip.ownerId || memberRole === 'co_host' : false}
          /></View>
        ) : null}
        {live && trip.id ? (
          <View style={{ paddingHorizontal: space.lg }}><ReviewsSection
            entityType="trip"
            entityId={trip.id}
            entityName={trip.destinationCity ?? 'this trip'}
            canReview={realTrip?.status === 'completed' && !!userId && userId !== realTrip?.ownerId}
          /></View>
        ) : null}
      </EventMenuScrollView>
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
      <View style={nl.head}>
        <View style={nl.stamp}><Text style={nl.stampText}>RENT A BUDDY</Text></View>
        <Text style={nl.title}>Need someone local?</Text>
        <Text style={nl.sub}>{city ? `Find a buddy in ${city}` : 'Find a local buddy for your trip'}</Text>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={nl.chips}>
        {CATEGORIES.map((c) => (
          <Pressable accessibilityRole="button" key={c.key} style={nl.chip} onPress={() => handleCategoryPress(c.key)}>
            <Users size={12} color={color.signal} />
            <Text style={nl.chipText}>{c.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const nl = StyleSheet.create({
  wrap: { marginHorizontal: space.lg, marginTop: space.xl, backgroundColor: '#FFF5F5', borderRadius: 14, borderWidth: 1, borderColor: color.signal + '30', padding: space.md, gap: space.sm },
  head: { gap: 4 },
  stamp: { alignSelf: 'flex-start', backgroundColor: color.signal, paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: 4, transform: [{ rotate: '-1deg' }], marginBottom: space.xs },
  stampText: { fontFamily: 'Courier', fontSize: 9, fontWeight: '700', color: '#fff', letterSpacing: 1.5 },
  title: { ...t.bodyStrong, color: color.ink, fontSize: 16 },
  sub: { ...t.small, color: color.mute },
  chips: { gap: space.sm, paddingVertical: space.xs },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1.5, borderColor: color.signal, borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 7, backgroundColor: '#fff' },
  chipText: { ...t.small, fontWeight: '700', color: color.signal, fontSize: 12 },
});

const styles = StyleSheet.create({
  /** Panels shared with the Roam pages bring no margin of their own. */
  besideCards: { paddingHorizontal: space.lg },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.sm, backgroundColor: color.paper, borderBottomWidth: 1, borderBottomColor: color.haze },
  topActions: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: space.sm },
  backBtn: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  backText: { ...t.bodyStrong, color: color.signal },
  topBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  topBtnText: { ...t.small, fontWeight: '700', color: color.ink },
  topIcon: { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, borderWidth: 1, borderColor: color.haze, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paperRaised },
  unreadDot: { position: 'absolute', top: -3, right: -3, width: dot.s7, height: dot.s7, borderRadius: dot.s7 / 2, backgroundColor: color.signal },
  layoverBanner: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: space.lg, marginTop: space.lg, backgroundColor: '#E3F2FD', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, borderWidth: 1, borderColor: '#BBDEFB' },
  layoverBannerIcon: { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#BBDEFB' },
  layoverBannerBody: { flex: 1, gap: 1 },
  layoverBannerTitle: { fontSize: 14, fontWeight: '700', color: '#0D47A1' },
  layoverBannerSub: { fontSize: 12, fontWeight: '400', color: '#1565C0', opacity: 0.85 },
  circleFindBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: space.lg, marginTop: space.md, backgroundColor: '#E8F5E9', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10 },
  circleFindBannerText: { flex: 1, fontSize: 13, fontWeight: '600', color: '#2E7D32' },
  circleShareBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: space.lg, marginTop: space.md, backgroundColor: '#EAF2F4', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10 },
  circleShareBannerText: { flex: 1, fontSize: 13, fontWeight: '500', color: color.deep },
  safeSetupBtn: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginHorizontal: space.lg, marginTop: space.md, padding: space.md, borderRadius: radius.md, backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze },
  safeSetupBtnText: { ...t.body, color: color.deep, fontWeight: '600' },
  markCompleteBtn: { marginHorizontal: space.lg, marginTop: space.md, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.success, backgroundColor: '#F0FDF4', alignItems: 'center' },
  markCompleteBtnText: { ...t.body, color: color.success, fontWeight: '700' },
  tripNotesCard: { marginHorizontal: space.lg, marginBottom: space.lg, backgroundColor: color.paperRaised, borderRadius: radius.md, padding: space.lg, borderWidth: 1, borderColor: color.haze },
  tripNotesText: { ...t.small, color: color.ink, lineHeight: 20 },
  seeDestinationRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginHorizontal: space.lg, marginTop: space.sm, marginBottom: space.xs, backgroundColor: color.paperRaised, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, borderWidth: 1, borderColor: color.haze },
  seeDestinationText: { ...t.small, color: color.signal, fontWeight: '600', flex: 1 },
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
      <Text style={gn.label}>UNPLANNED DAYS</Text>
      <Text style={gn.hint}>Tap a day to ask Telegraph for ideas</Text>
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={gn.row}>
        {gapDays.map((d) => {
          const label = formatGapLabel(d);
          return (
            <Pressable
              key={d}
              accessibilityRole="button"
              style={gn.chip}
              onPress={() => onChipPress(d)}
            >
              <Calendar size={11} color={color.signal} />
              <Text style={gn.chipText}>{label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const gn = StyleSheet.create({
  wrap: { paddingHorizontal: space.lg, marginTop: space.lg, gap: 4 },
  label: { ...t.stamp, fontFamily: 'Courier', color: color.mute, fontSize: 10, letterSpacing: 0.8 },
  hint: { ...t.small, color: color.mute, fontSize: 11, marginBottom: 4 },
  row: { gap: space.sm, paddingVertical: 2 },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: space.md, paddingVertical: 7,
    borderRadius: radius.pill, borderWidth: 1,
    borderColor: color.signal, backgroundColor: '#FFF5F5',
  },
  chipText: { ...t.small, color: color.signal, fontWeight: '700', fontSize: 12 },
});

// ── EventsNearTripSection ─────────────────────────────────────────────────────

function EventCoverImage({ uri, style, emptyStyle }: { uri: string; style: any; emptyStyle: any }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <View style={[style, emptyStyle]}>
        <CalendarClock size={18} color={color.faint} />
      </View>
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
      <View style={ev.head}>
        <CalendarClock size={15} color={color.signal} />
        <Text style={ev.title}>Events here</Text>
      </View>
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
              <EventCoverImage uri={e.coverUrl} style={ev.cover} emptyStyle={ev.coverEmpty} />
            ) : (
              <View style={[ev.cover, ev.coverEmpty]}>
                <CalendarClock size={18} color={color.faint} />
              </View>
            )}
            <View style={ev.cardBody}>
              <Text style={ev.cardTitle} numberOfLines={2}>{e.title}</Text>
              {e.startsAt ? (
                <Text style={ev.cardMeta}>{eventWhen(e.startsAt, e.timezone)}</Text>
              ) : null}
              {e.locationName ? (
                <View style={ev.cardLocRow}>
                  <MapPin size={10} color={color.mute} />
                  <Text style={ev.cardMeta} numberOfLines={1}>{e.locationName}</Text>
                </View>
              ) : null}
            </View>
          </Pressable>
  );
}

const ev = StyleSheet.create({
  wrap:        { paddingHorizontal: space.lg, marginTop: space.xl, gap: space.sm },
  head:        { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title:       { ...t.bodyStrong, color: color.ink, fontSize: 16 },
  row:         { gap: space.md, paddingVertical: space.xs, paddingRight: space.lg },
  card:        { width: 160, backgroundColor: color.paperRaised, borderRadius: 12, borderWidth: 1, borderColor: color.haze, overflow: 'hidden' },
  cover:       { width: '100%', height: 90 },
  coverEmpty:  { backgroundColor: '#E8F0F2', alignItems: 'center', justifyContent: 'center' },
  cardBody:    { padding: space.sm, gap: 3 },
  cardTitle:   { ...t.small, fontWeight: '700', color: color.ink, fontSize: 12, lineHeight: 16 },
  cardMeta:    { ...t.small, color: color.mute, fontSize: 10, flex: 1 },
  cardLocRow:  { flexDirection: 'row', alignItems: 'center', gap: 3 },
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
