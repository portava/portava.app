/**
 * Event detail screen — /event/:id
 *
 * Shows cover photo, title, dates, location map pin, RSVP button, attendee strip,
 * waitlist position, host info, eligibility gates, safety notes, tags,
 * chat / reminders / add-to-trip entry points, save/share/report.
 * Host/co-host: tap Settings icon for HostDashboardPanel.
 *
 * RSVP state machine (action bar):
 *   completed → "This event has ended" (no actions)
 *   cancelled/archived → "This event was [state]" (no actions)
 *   eligibility blocked → blocked row
 *   rsvpClosed → "RSVPs closed" note
 *   already RSVP'd → change RSVP dropdown + chat button
 *   invite_only, no pending request → "Request to join"
 *   invite_only, pending request → "Request sent" (disabled)
 *   waitlist offer_pending → Accept / Leave
 *   waitlist offer_expired → "Offer expired" + Leave
 *   on waitlist, no offer → Leave waitlist
 *   event full + waitlist → Join waitlist
 *   event full + no waitlist → "Full — no waitlist"
 *   attendeeActions.canRsvp → RSVP dropdown (open; not banned)
 */
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { recordCardEvidence } from '../../src/services/eventMenuEvidence'; import { forThisAccount } from '../../src/services/forThisAccount';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, ActivityIndicator,
  StyleSheet, Alert, ActionSheetIOS, Platform, Linking,
  Animated,
} from 'react-native'; import { Modal } from '../../src/components/ui/Modal.tsx'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { useMenuFocusReturn } from '../../src/hooks/useMenuFocusReturn.ts';
import { router, useLocalSearchParams, useFocusEffect } from 'expo-router'; import { clearPostAuthRedirect, getPostAuthRedirect, setPostAuthRedirect } from '../../src/lib/postAuthRedirect.ts'; import { webState } from '../../src/lib/spokenOnWeb.ts';
import { closeThenRun } from '../../src/lib/deferredNavigate';
import { openMapsNavigation } from '../../src/lib/maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft, ArrowRight, MapPin, CalendarX2, Clock, Check, CircleHelp,
  ChevronDown, ChevronRight, EyeOff, MessageSquare, Navigation, Shield, Star, Settings,
  Bookmark, MoreHorizontal, Flag, SearchX, Ticket, TriangleAlert, UserCheck, UserRoundCheck, X,
  Bell, BellRing, Briefcase, Lock, type LucideIcon,
} from 'lucide-react-native';
import { PortavaShareIcon } from '../../src/components/icons/PortavaShareIcon.tsx';
import {
  getEvent,
  saveEvent, unsaveEvent, reportEvent, addEventToTrip,
  buildRentBuddyCtaUrl, shouldShowRentBuddyCta,
  getEventReminders, createEventReminder, deleteEventReminder,
  type EventDetail, type EventRsvpStatus, type EventReminder,
} from '../../src/services/events';
import { dropEventAlert, eventAlertHere, keepEventAlert } from '../../src/lib/eventReminderAlerts.ts'; import { reminderAhead } from '../../src/lib/eventReminderAhead.ts';
import { eventWhen } from '../../src/lib/eventDateTime.ts';
import { checkCityAvailable, getTopInCity, type BuddyProfile } from '../../src/services/rentABuddy';
import { BuddyCard, BuddyCardSkeleton } from '../../src/components/BuddyCard'; import { MenuFocusList, MenuFocusHost } from '../../src/components/interaction/MenuFocusScope';
import { useRentABuddyFlag } from '../../src/hooks/useRentABuddyFlag';
import { useScreenTiming } from '../../src/hooks/useScreenTiming';
import { useEventRsvp } from '../../src/hooks/useEventRsvp';
import { EventPassportShareCard } from '../../src/features/passport/EventPassportShareCard';
import { HostDashboardPanel } from '../../src/components/HostDashboardPanel';
import { EventComposerSheet } from '../../src/components/EventComposerSheet';
import { EventVoiceRoomCard } from '../../src/components/events/EventVoiceRoomCard.tsx'; import { EventCheckInCard } from '../../src/components/events/EventCheckInCard.tsx'; import { EventCommunitySection } from '../../src/components/events/EventCommunitySection.tsx'; import { EventMemoryCard } from '../../src/components/events/EventMemoryCard.tsx'; import { SharedEventLinkPreview } from '../../src/components/events/SharedEventLinkPreview.tsx'; import { isEventParticipant } from '../../src/lib/eventCommunity.ts';
import { StampButton } from '../../src/components/stamps/StampButton';
import { ReviewsSection } from '../../src/components/ReviewsSection';
import { ReportSheet } from '../../src/components/ReportSheet';
import { SharedVideoPlayer } from '../../src/components/ui/SharedVideoPlayer';
import { Avatar } from '../../src/components/ui';
import { useSession } from '../../src/context/SessionContext';
import { color, space, avatar } from '../../src/theme/tokens'; import { brand, corner, voice } from '../../src/theme/brand.ts';
import { useWordGrowth } from '../../src/theme/textRoom.ts';
import { primaryIdentityText } from '../../src/lib/displayIdentity';
import { getWaitlistUiState } from '../../src/lib/waitlistState';
import { getAttendeeActionSet, effectiveEventState, type EventLifecycleState } from '../../src/lib/eventRoleActions';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { useStickyBarInset } from '../../src/hooks/useBottomInset';
import { FOCUS_REFETCH_TTL_MS } from '../../src/hooks/usePosts';
import { PrivateEventCard, type PrivateEventPreview } from '../../src/components/privacy/PrivateEventCard';
import { useVisualStatusChannel } from '../../src/hooks/useVisualStatusChannel.ts';
import { AiRepresentationLabel } from '../../src/components/visuals/AiRepresentationLabel.tsx';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx'; import { PageClock } from '../../src/components/ui/DarkPage.tsx'; import { useHeroClock } from '../../src/components/trips/PageHero.tsx';
import { useOnScreen } from '../../src/hooks/useIsOnScreen.ts'; import { useMinuteClock } from '../../src/components/pulse/useMinuteClock.ts';
import { FootBar, FootNote, PAGE_EDGE, PillButton, RoundButton, Section } from '../../src/components/events/EventKit.tsx';
import { EventHero } from '../../src/components/events/EventHero.tsx'; import { EventStub, STUB } from '../../src/components/events/EventStub.tsx';
import { PhotoShade } from '../../src/components/events/PhotoShade.tsx'; import { ageWords, kindWords } from '../../src/components/events/eventWords.ts';
import { Demand, EventNotice, EventWaiting, Faces, PlacePanel, PlainPanel, Story, Tool, WayRow, noticeText, panelText } from '../../src/components/events/EventPageParts.tsx';
import { PlaceInfoSection } from '../../src/components/place/PlaceInfoSection';
import { getVenueInfoByCoords, clearVenueInfoCache, getCanonicalPlace, type VenueContactInfo } from '../../src/services/places';
import type { CanonicalPlace } from '../../src/types/canonicalPlace';
import { shareEventLink } from '../../src/lib/shareEventLink.ts';
import { readFeedSession } from '../../src/lib/feedAttribution.ts'; import { openableTicketLink } from '../../src/lib/ticketLink.ts'; import { errorCopy } from '../../src/lib/errorCopy.ts';
import { dayTime } from '../../src/lib/dateTime/dayTime.ts'; import { spokenValue } from '../../src/lib/spokenValue.ts';

/**
 * Composes the location subtitle line, avoiding a duplicated city when
 * `locationName` already ends with the city (e.g. locationName="Cebu,
 * Philippines" + city="Cebu" previously rendered "Cebu, Philippines, Cebu").
 */
function formatEventLocationLine(locationName?: string | null, city?: string | null): string {
  const name = locationName?.trim() ?? '';
  const c = city?.trim() ?? '';
  if (!name) return c;
  if (!c) return name;
  const normalizedName = name.toLowerCase();
  const normalizedCity = c.toLowerCase();
  if (normalizedName === normalizedCity || normalizedName.includes(normalizedCity)) return name;
  return `${name}, ${c}`;
}

/** The word on the ticket. Its ground stands out from the paper of the ticket: ink to come, orange while it is on, pale once it is over. */
const STATE_BADGE: Record<string, { label: string; bg: string; fg: string }> = {
  draft:     { label: 'Draft',          bg: brand.paper, fg: brand.ink },
  open:      { label: 'Open',           bg: brand.inkLine, fg: brand.paper },
  full:      { label: 'Full',           bg: brand.paper, fg: brand.ink },
  waitlist:  { label: 'Waitlist open',  bg: brand.paper, fg: brand.ink },
  started:   { label: 'Happening now',  bg: brand.ink, fg: brand.paper },
  completed: { label: 'Completed',      bg: brand.ink, fg: brand.paper },
  cancelled: { label: 'Cancelled',      bg: '#B3261E', fg: brand.paper },
  archived:  { label: 'Archived',       bg: color.haze, fg: color.muteStrong },
};

const RSVP_OPTIONS: { key: EventRsvpStatus; label: string; icon: LucideIcon }[] = [
  { key: 'going',      label: 'Going',      icon: Check },
  { key: 'maybe',      label: 'Maybe',      icon: CircleHelp },
  { key: 'interested', label: 'Interested', icon: Star },
  { key: 'cant_go',   label: "Can't go",   icon: X },
];

const REPORT_REASONS = [
  'Unsafe or dangerous',
  'Spam or scam',
  'Inappropriate content',
  'Misleading information',
  'Hateful or discriminatory',
  'Other',
];

/** Open the event location in the platform's native maps app (web falls back to Google Maps web URL). */
function openMap(locationName: string | null, lat: number | null, lng: number | null, city: string | null) {
  if (lat == null && lng == null && !locationName) return;
  openMapsNavigation({
    name: locationName ?? 'Event location',
    city,
    lat,
    lng,
  });
}

/** It names the start: "starting soon" is not so a day before. */
const alertFor = (event: EventDetail) => ({
  title: event.title,
  body: [`Starts ${eventWhen(event.startsAt, event.timezone)}`, formatEventLocationLine(event.locationName, event.city)].filter(Boolean).join(' · '),
  data: { actionUrl: `/event/${event.id}`, url: `/event/${event.id}` },
});

/** Notifications are off, or it was set on another phone. */
const NO_ALERT_HERE = 'This phone does not ring for it. Allow notifications for this app in the phone\'s settings, then set the reminder again.';

export default function EventDetailScreen() {
  const scope = usePrivateSurfaceKey();
  const params = useLocalSearchParams<EventDetailParams>();
  // A warm screen may retain attendee-only content only for the original
  // viewer and the original route. Never pair it with a new menu receipt.
  const key = JSON.stringify([scope, params.id, params.tripId, params.sessionId, params.menuResponse, params.share]);
  const { userId, sessionRevision } = useSession();
  return (
    <MenuFocusHost key={JSON.stringify([userId, sessionRevision, params.id, params.tripId, params.sessionId, params.menuResponse, params.share])}>
      <EventDetail key={key} params={params} />
    </MenuFocusHost>
  );
}

type EventDetailParams = { id: string; tripId?: string; sessionId?: string; menuResponse?: string; share?: string };

function EventDetail({ params }: { params: EventDetailParams }) {
  const insets = useSafeAreaInsets(), growth = useWordGrowth();
  const { inset: barInset, onBarLayout } = useStickyBarInset();
  const { id, tripId: tripIdParam, sessionId: rawFeedSession, menuResponse, share: shareToken } = params;
  // Present only when this screen was opened from a feed card; null for deep
  // links, notifications and search. See src/lib/feedAttribution.ts.
  const evidence = typeof menuResponse === 'string' ? menuResponse : undefined;
  const feedSessionId = readFeedSession(rawFeedSession);
  const { userId, loading: sessionLoading } = useSession();
  /** Where signing in from a shared link comes back to. */
  const here = `/event/${encodeURIComponent(id ?? '')}${typeof shareToken === 'string' ? `?share=${encodeURIComponent(shareToken)}` : ''}`;
  const { enabled: rentBuddyEnabled } = useRentABuddyFlag();
  const navBarScrollHandler = useNavBarScrollHandler();
  const { onScroll, onHeroLayout, past } = useHeroClock(navBarScrollHandler, insets.top);
  const now = useMinuteClock(useOnScreen());
  const { markFirstContent, epoch } = useScreenTiming('EventDetail');

  const [event, setEvent] = useState<EventDetail | null>(null);
  /** Set when the API returns a private-event sentinel (isPrivate: true). */
  const [privateEvent, setPrivateEvent] = useState<PrivateEventPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showDashboard, setShowDashboard] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [showRsvpMenu, setShowRsvpMenu] = useState(false);
  const rsvpFocus = useMenuFocusReturn(showRsvpMenu);
  const dismissRsvpMenu = () => { rsvpFocus.request(); setShowRsvpMenu(false); };
  const [isSaved, setIsSaved] = useState<boolean | null>(null);
  const saving = useRef(false);
  const [hiding, setHiding] = useState(false);
  const shareAttempt = useRef<symbol | null>(null); const buddyCta = useRef<View>(null);
  const hideAttempt = useRef<symbol | null>(null);
  useFocusEffect(useCallback(() => {
    setHiding(false);
    return () => { hideAttempt.current = null; shareAttempt.current = null; };
  }, []));
  const [saveLoading, setSaveLoading] = useState(false);
  const [addingToTrip, setAddingToTrip] = useState(false);
  const [addedToTrip, setAddedToTrip] = useState(false);
  // null = loading/unknown; true = buddies available in this city; false = none/unavailable
  const [buddyCityAvailable, setBuddyCityAvailable] = useState<boolean | null>(null);
  // Top buddies shown inline below the CTA; null = not yet fetched
  const [previewBuddies, setPreviewBuddies] = useState<BuddyProfile[] | null>(null);
  const [buddyPreviewLoading, setBuddyPreviewLoading] = useState(false);
  // hasPendingRequest is seeded from backend on load; optimistically set true
  // when the viewer sends a request in this session.
  const [hasPendingRequest, setHasPendingRequest] = useState(false);
  const [reportSheetVisible, setReportSheetVisible] = useState(false);
  // Canonical place linked to this event — loaded when event.canonicalPlaceId is set.
  const [canonicalEventPlace, setCanonicalEventPlace] = useState<CanonicalPlace | null>(null);
  // Set when the API returns { locked: true } — the event exists but the viewer
  // is not authorized.  Renders a private-wall screen rather than an empty
  // full-detail layout with undefined fields.
  const [isLocked, setIsLocked] = useState(false);
  // Local AI cover override — applied when a realtime generated_visuals row
  // transitions to ready, so the hero crossfades in without a full reload.
  const [localAiCoverUrl, setLocalAiCoverUrl] = useState<string | null>(null);
  const aiCoverOpacity = useRef(new Animated.Value(0)).current;
  // Venue contact info enriched from FSQ via coordinates — null = loading/unavailable.
  const [venueInfo, setVenueInfo] = useState<VenueContactInfo | null>(null);
  // Reminders — the viewer's own upcoming (unsent) reminder for this event, if any.
  const [reminder, setReminder] = useState<EventReminder | null>(null);
  const [reminderBusy, setReminderBusy] = useState(false);
  const [reminderRings, setReminderRings] = useState(false); // whether this phone holds the alert

  const [seatUnconfirmed, setSeatUnconfirmed] = useState(false);
  const loadRevision = useRef(0);
  // When the newest read started, while it is in flight (null otherwise).
  const readStartedAt = useRef<number | null>(null);
  useEffect(() => () => { loadRevision.current++; }, []);
  const load = useCallback(async () => {
    if (!id) return;
    const revision = ++loadRevision.current;
    readStartedAt.current = Date.now();
    setLoading(true);
    setError(null);
    setIsLocked(false);
    setPrivateEvent(null);
    const res = await getEvent(id, evidence, { isCurrent: () => revision === loadRevision.current }).catch(() => null);
    if (revision !== loadRevision.current) return;
    readStartedAt.current = null;
    if (res?.ok && getPostAuthRedirect() === here) clearPostAuthRedirect(); // signed in and back on the event: the detour is finished
    const d = res?.data as (EventDetail & Partial<PrivateEventPreview> & {
      eventId?: string; locked?: boolean; coverImageUrl?: string;
    }) | undefined;
    const restricted = d?.locked === true || d?.isPrivate === true;
    const wrongEvent = (d?.id != null && d.id !== id) || (d?.eventId != null && d.eventId !== id);
    if (!res?.ok || !d || wrongEvent || restricted || !d.id) {
      // The action bar and sheets render outside the body. Retire the old
      // authority there too, even when the body only shows a preview or error.
      setEvent(null);
      setShowDashboard(false);
      setShowEditor(false);
      setShowRsvpMenu(false);
      setReportSheetVisible(false);
      hideAttempt.current = null;
      setHiding(false);
      if (!res?.ok || !d || wrongEvent || !restricted) {
        setError(errorCopy(res?.message, 'Failed to load event'));
      } else {
        // Full private-event sentinel: minimal preview fields available.
        setPrivateEvent({
          isPrivate: true,
          id: d.id ?? d.eventId ?? id,
          title: d.title ?? null,
          coverImageUrl: d.coverImageUrl ?? d.coverUrl ?? null,
          hostDisplayName: d.host?.displayName ?? d.hostDisplayName ?? null,
          hostHandle: d.host?.handle ?? d.hostHandle ?? null,
          hostId: d.host?.id ?? d.hostId ?? null,
          myJoinRequestStatus: d.myJoinRequestStatus === 'pending' ? 'pending' : null,
        });
      }
    } else {
      if (!d.isHost && d.myRole !== 'host' && d.myRole !== 'co_host') {
        setShowDashboard(false);
        setShowEditor(false);
      }
      // Only the latest complete event read can release the hold after a
      // lost admission response. Local edits and prior reads cannot do so.
      setSeatUnconfirmed(false);
      setEvent(d);
      setIsSaved(typeof d.isSaved === 'boolean' ? d.isSaved : null);
      setHasPendingRequest(d.myJoinRequestStatus === 'pending');
    }
    setLoading(false);
  }, [id, evidence, here]);

  // Tracks when the last load fired so focus-driven reloads are skipped within
  // the TTL window (60 s) — avoids redundant fetches on rapid back-navigation.
  const lastLoadAt = useRef(0);
  // Both granting and withdrawing an offer can change a queued guest's
  // next action during a short absence. Other events retain the detail TTL.
  const revalidateOnFocus = useRef(false);
  // Also runs when the app returns from the background with this screen in front.
  usePrivateFocusEffect(useCallback(() => {
    const now = Date.now();
    // A read already under way answers this return too (rapid focus changes),
    // unless it has been in flight longer than the cache window.
    const inFlight = readStartedAt.current;
    if (inFlight !== null && now - inFlight < FOCUS_REFETCH_TTL_MS) return keepRead;
    if (revalidateOnFocus.current || now - lastLoadAt.current >= FOCUS_REFETCH_TTL_MS) {
      lastLoadAt.current = now;
      load();
    } return keepRead;
  }, [load]));

  /** Pull-to-refresh / host dashboard refresh: bypass the TTL guard. */
  const refreshLoad = useCallback(() => {
    lastLoadAt.current = 0;
    load();
  }, [load]);

  // Perf timing: fire on every focus cycle when event data is loaded.
  // epoch increments on each focus so warm opens fire even without data changes.
  useEffect(() => {
    if (event) markFirstContent();
  }, [epoch, !!event]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Reset AI cover override when the viewer navigates to a different event ──
  useEffect(() => {
    setLocalAiCoverUrl(null);
    aiCoverOpacity.setValue(0);
  }, [event?.id, aiCoverOpacity]);

  // ── Realtime AI image updates — hero crossfade ────────────────────────────
  // coverSource ('user_upload' | 'ai_generated' | null) lets the priority guard
  // block AI images from overwriting a user-uploaded cover even when the AI job
  // finishes before updatedAt is updated.
  useVisualStatusChannel({
    entityType: 'event',
    entityId: event?.id ?? null,
    currentSource: event?.coverSource ?? null,
    currentImageUpdatedAt: event?.updatedAt ?? null,
    onReady: useCallback((payload) => {
      setLocalAiCoverUrl(payload.imageUrl);
      aiCoverOpacity.setValue(0);
      Animated.timing(aiCoverOpacity, {
        toValue: 1,
        duration: 250,
        useNativeDriver: true,
      }).start();
    }, [aiCoverOpacity]),
  });

  // ── RSVP state machine (centralised hook) ─────────────────────────────────
  const checkAdmission = useCallback(async () => {
    setSeatUnconfirmed(true);
    await load();
  }, [load]);
  const {
    busy: rsvpLoading,
    handleRsvp,
    handleLeave,
    handleJoinWaitlist,
    handleLeaveWaitlist,
    handleAcceptOffer,
    handleRequestJoin,
    handleJoinChat: rsvpJoinChat,
  } = useEventRsvp(event, load, (updater) => setEvent((e) => e ? updater(e) : e), { sessionId: feedSessionId, onUnconfirmed: checkAdmission });

  function handleRsvpWithMenu(status: EventRsvpStatus) {
    setShowRsvpMenu(false);
    handleRsvp(status);
  }

  function handleJoinChat() {
    rsvpJoinChat((threadId) => router.push(`/messages/${threadId}` as any));
  }

  async function handleSendRequest() {
    const ok = await handleRequestJoin();
    if (ok) setHasPendingRequest(true);
    // if !ok the hook already showed an Alert — do not set pending
  }

  // ── City buddy availability check for "Find a Travel Buddy" CTA ────────────
  useEffect(() => {
    if (!event?.city || !rentBuddyEnabled) { setBuddyCityAvailable(false); return; }
    let cancelled = false;
    checkCityAvailable(event.city).then((res) => {
      if (!cancelled) setBuddyCityAvailable(res.available);
    }).catch(() => { if (!cancelled) setBuddyCityAvailable(false); });
    return () => { cancelled = true; };
  }, [event?.city, rentBuddyEnabled]);

  // ── Inline buddy preview — fetch top 3 once city availability is confirmed ──
  useEffect(() => {
    if (!buddyCityAvailable || !event?.city) {
      setPreviewBuddies(null);
      return;
    }
    let cancelled = false;
    setBuddyPreviewLoading(true);
    getTopInCity(event.city)
      .then((res) => {
        if (cancelled) return;
        setPreviewBuddies(res.ok ? (res.data?.buddies?.slice(0, 3) ?? []) : []);
        setBuddyPreviewLoading(false);
      })
      .catch(() => {
        if (!cancelled) { setPreviewBuddies([]); setBuddyPreviewLoading(false); }
      });
    return () => { cancelled = true; };
  }, [buddyCityAvailable, event?.city]);

  // ── Venue contact info enrichment (FSQ nearby lookup) ─────────────────────
  // Tracks the coordinates used for the most-recent venue fetch so we can
  // invalidate that cache entry if the event's location changes.
  const prevVenueCoordsRef = useRef<{ lat: number; lng: number; name: string | null | undefined } | null>(null);

  useEffect(() => {
    const lat = event?.locationLat;
    const lng = event?.locationLng;
    const name = event?.locationName ?? undefined;
    if (lat == null || lng == null) {
      setVenueInfo(null);
      prevVenueCoordsRef.current = null;
      return;
    }
    // When the event's location changes, evict the stale cache entry so the
    // next fetch returns fresh contact info for the new coordinates.
    const prev = prevVenueCoordsRef.current;
    if (prev !== null && (prev.lat !== lat || prev.lng !== lng || prev.name !== name)) {
      clearVenueInfoCache(prev.lat, prev.lng, prev.name);
    }
    prevVenueCoordsRef.current = { lat, lng, name };
    let cancelled = false;
    getVenueInfoByCoords(lat, lng, name).then((info) => {
      if (!cancelled) setVenueInfo(info);
    }).catch(() => { /* non-fatal; PlaceInfoSection falls back to event description */ });
    return () => { cancelled = true; };
  }, [event?.locationLat, event?.locationLng, event?.locationName]);

  // ── Canonical place linked to this event ─────────────────────────────────
  // Loads the place name for the "See destination" link row.  Fail-soft: a
  // missing or erroring fetch simply leaves canonicalEventPlace as null and
  // the link is omitted — the rest of the screen is unaffected.
  useEffect(() => {
    const placeId = (event as any)?.canonicalPlaceId as string | undefined;
    if (!placeId) { setCanonicalEventPlace(null); return; }
    let cancelled = false;
    getCanonicalPlace(placeId)
      .then((place) => { if (!cancelled) setCanonicalEventPlace(place); })
      .catch(() => { if (!cancelled) setCanonicalEventPlace(null); });
    return () => { cancelled = true; };
  }, [(event as any)?.canonicalPlaceId]);

  // ── Add to itinerary (when arriving from Trip Detail with tripId param) ────
  async function handleAddToItinerary() {
    if (!event || !tripIdParam || addingToTrip || addedToTrip) return;
    setAddingToTrip(true);
    const res = await addEventToTrip(event.id, tripIdParam, evidence);
    setAddingToTrip(false);
    if (res.ok) {
      setAddedToTrip(true);
    } else if (res.data && (res.data as any).alreadyAdded) {
      setAddedToTrip(true);
    } else {
      Alert.alert('Could not add', errorCopy(res.message, 'Something went wrong adding this event to your trip.'));
    }
  }

  // ── Reminders ──────────────────────────────────────────────────────────────
  // Load the viewer's own upcoming reminder (if any) once the event is known,
  // so the button correctly shows "Reminder set" after navigating back in.
  useEffect(() => {
    if (!event) return;
    let cancelled = false;
    void getEventReminders(event.id).then(async (res) => {
      if (cancelled || !res.ok) return;
      const upcoming = await reminderAhead(event, res.data?.reminders ?? [], alertFor(event));
      const here = !!upcoming && await eventAlertHere(upcoming.id);
      if (!cancelled) { setReminder(upcoming); setReminderRings(here); }
    });
    return () => { cancelled = true; };
  }, [event?.id, event?.startsAt, event?.state]);

  const REMINDER_OFFSETS: Array<{ label: string; minutesBefore: number }> = [
    { label: '15 minutes before', minutesBefore: 15 },
    { label: '1 hour before', minutesBefore: 60 },
    { label: '1 day before', minutesBefore: 60 * 24 },
  ];

  async function scheduleReminder(minutesBefore: number) {
    if (!event?.startsAt) return;
    const remindAt = new Date(new Date(event.startsAt).getTime() - minutesBefore * 60_000);
    if (remindAt.getTime() <= Date.now()) {
      Alert.alert('Too late', 'That reminder time has already passed for this event.');
      return;
    }
    setReminderBusy(true);
    const res = await createEventReminder(event.id, remindAt.toISOString());
    setReminderBusy(false);
    if (!res.ok || !res.data) {
      Alert.alert('Could not set reminder', errorCopy(res.message, 'Something went wrong.'));
      return;
    }
    setReminder(res.data);
    const rings = await keepEventAlert(res.data.id, remindAt, alertFor(event), event.startsAt);
    setReminderRings(rings);
    if (!rings) Alert.alert('Saved, but it will not ring', NO_ALERT_HERE);
  }

  async function handleCancelReminder() {
    if (!event || !reminder) return;
    setReminderBusy(true);
    const res = await deleteEventReminder(event.id, reminder.id);
    setReminderBusy(false);
    if (!res.ok) {
      Alert.alert('Could not remove reminder', errorCopy(res.message, 'Something went wrong.'));
      return;
    }
    await dropEventAlert(reminder.id);
    setReminderRings(false);
    setReminder(null);
  }

  function handleReminderPress() {
    if (!event || reminderBusy) return; const schedule = forThisAccount(scheduleReminder);
    if (reminder && Date.parse(reminder.remindAt) > Date.now()) { // one that has rung is over, and a new one can be set
      // Alert.alert with a button array is a no-op on react-native-web — it
      // silently does nothing, which is what made this button look dead on
      // web. Use window.confirm there instead (same pattern as the "Add to
      // trip" web fallback).
      if (Platform.OS === 'web') {
        if (typeof window !== 'undefined' && window.confirm(
          `Reminder set for ${dayTime(reminder.remindAt)}. Remove it?`
        )) {
          handleCancelReminder();
        }
        return;
      }
      Alert.alert('Reminder set', reminderRings ? `We'll remind you at ${dayTime(reminder.remindAt)}.` : `It is saved for ${dayTime(reminder.remindAt)}. ${NO_ALERT_HERE}`, [
        { text: 'Keep it', style: 'cancel' },
        { text: 'Remove reminder', style: 'destructive', onPress: forThisAccount(handleCancelReminder) },
      ]);
      return;
    }
    if (!event.startsAt) {
      if (Platform.OS === 'web') {
        if (typeof window !== 'undefined') window.alert('This event does not have a start time yet.');
        return;
      }
      Alert.alert('No date set', 'This event does not have a start time yet.');
      return;
    }
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined') {
        const promptLabel = REMINDER_OFFSETS.map((o, i) => `${i + 1}) ${o.label}`).join('\n');
        const choice = window.prompt(`Remind me:\n${promptLabel}\n\nEnter a number, or cancel.`);
        const idx = choice ? parseInt(choice, 10) - 1 : -1;
        if (idx >= 0 && idx < REMINDER_OFFSETS.length) scheduleReminder(REMINDER_OFFSETS[idx].minutesBefore);
      }
      return;
    }
    const options = [...REMINDER_OFFSETS.map((o) => o.label), 'Cancel'];
    const cancelButtonIndex = options.length - 1;
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        { options, cancelButtonIndex },
        (index) => {
          if (index === cancelButtonIndex) return;
          schedule(REMINDER_OFFSETS[index].minutesBefore);
        },
      );
    } else {
      Alert.alert(
        'Remind me',
        undefined,
        [
          ...REMINDER_OFFSETS.map((o) => ({ text: o.label, onPress: () => schedule(o.minutesBefore) })),
          { text: 'Cancel', style: 'cancel' as const },
        ],
      );
    }
  }

  // ── Save ───────────────────────────────────────────────────────────────────
  const saveLabel = isSaved === null ? 'Retry saved status' : isSaved ? 'Remove from saved' : 'Save event';
  async function handleSaveToggle() {
    if (!event || saving.current || loading) return;
    if (isSaved === null) return load();
    const revision = loadRevision.current;
    saving.current = true;
    setSaveLoading(true);
    const optimistic = !isSaved;
    setIsSaved(optimistic);
    try {
      const res = await (optimistic ? saveEvent(event.id, evidence) : unsaveEvent(event.id)).catch(() => null);
      if (!res?.ok && revision === loadRevision.current) {
        // A lost acknowledgement might hide a committed write. Roll back the
        // optimistic display, then read the owner before offering another write.
        setIsSaved(isSaved); if (res) Alert.alert('Saved events', errorCopy(res.message, 'Could not confirm the change. Check whether this event is saved.'));
        await load();
      }
    } finally {
      saving.current = false;
      setSaveLoading(false);
    }
  }

  // ── Share ──────────────────────────────────────────────────────────────────
  async function handleShare() {
    if (!event || shareAttempt.current) return;
    const attempt = Symbol();
    shareAttempt.current = attempt;
    const revision = loadRevision.current;
    try {
      await shareEventLink(event.id, event.title,
        () => shareAttempt.current === attempt && revision === loadRevision.current);
    } finally {
      if (shareAttempt.current === attempt) shareAttempt.current = null;
    }
  }

  // ── Report ─────────────────────────────────────────────────────────────────
  function handleReport() {
    if (!event) return;
    setReportSheetVisible(true);
  }

  // ── Overflow menu ──────────────────────────────────────────────────────────
  function handleOverflow() {
    if (!event) return; const toggleSaved = forThisAccount(handleSaveToggle);
    const goToCirclePresence = () =>
      router.push({
        pathname: '/circle-presence',
        params: {
          contextType: 'event',
          contextId: event.id,
          contextLabel: event.title ?? 'Event Circle',
          ...(event.endsAt ? { contextEndDate: event.endsAt } : {}),
          ...(isHost ? { isHost: 'true' } : {}),
        },
      } as any);
    const goToCircleSettings = () =>
      router.push({
        pathname: '/circle-context-settings',
        params: { contextType: 'event', contextId: event.id, contextLabel: event.title ?? 'this event' },
      } as any);
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [
            saveLabel,
            'Share event',
            'Find Your Circle',
            'Circle sharing settings',
            'Report event',
            'Cancel',
          ],
          cancelButtonIndex: 5,
          destructiveButtonIndex: 4,
        },
        (idx) => {
          if (idx === 0) toggleSaved();
          else if (idx === 1) handleShare();
          else if (idx === 2) goToCirclePresence();
          else if (idx === 3) goToCircleSettings();
          else if (idx === 4) handleReport();
        },
      );
    } else {
      Alert.alert(event.title, undefined, [
        { text: saveLabel, onPress: toggleSaved },
        { text: 'Share event', onPress: handleShare },
        { text: 'Find Your Circle', onPress: goToCirclePresence },
        { text: 'Circle sharing settings', onPress: goToCircleSettings },
        { text: 'Report event', onPress: handleReport, style: 'destructive' },
        { text: 'Cancel', style: 'cancel' },
      ]);
    }
  }

  const isHost = event?.isHost || event?.myRole === 'host' || event?.myRole === 'co_host';
  const isBanned = event?.myRole === 'banned';

  const displayState: EventLifecycleState | null = event
    ? effectiveEventState(event.state as EventLifecycleState, event.startsAt, event.endsAt)
    : null;
  const waitlistUiState = event ? getWaitlistUiState({
    myWaitlistPosition: event.myWaitlistPosition ?? null,
    myWaitlistOfferExpiresAt: event.myWaitlistOfferExpiresAt ?? null,
    eventState: displayState === 'completed' ? 'completed' : event.state,
    myRsvp: event.myRsvp ?? null,
  }) : 'not_on_waitlist';
  // The offer's deadline, only while the state helper calls it pending (which
  // it does only for a readable expiry still ahead). At that instant the screen
  // re-renders once, so Accept and the expiry text leave without a tap.
  const pendingDeadline = event && !event.rsvpClosed && waitlistUiState === 'offer_pending'
    ? new Date(event.myWaitlistOfferExpiresAt ?? '').getTime()
    : NaN;
  const offerDeadline = Number.isFinite(pendingDeadline) ? pendingDeadline : null;
  const [deadlineTick, setDeadlineTick] = useState(0);
  useEffect(() => {
    if (offerDeadline === null) return undefined;
    const wait = Math.min(Math.max(offerDeadline - Date.now(), 0), 2_147_483_647);
    const timer = setTimeout(() => setDeadlineTick((n) => n + 1), wait);
    return () => clearTimeout(timer);
  }, [offerDeadline, deadlineTick]);
  revalidateOnFocus.current = seatUnconfirmed || (event?.myWaitlistPosition != null && waitlistUiState !== 'event_closed');

  const attendeeActions = event
    ? getAttendeeActionSet(event.myRole ?? null, (displayState === 'started' ? event.state : displayState) as EventLifecycleState) // the clock alone closes nothing: the server decides
    : { canRsvp: false, canLeave: false, canJoinWaitlist: false };
  const postponed = displayState === 'draft' && !isHost && ['going', 'maybe'].includes(event?.myRsvp ?? ''); // nobody can answer a draft that was never open
  const stateBadge = postponed ? { ...STATE_BADGE.draft, label: 'Postponed' } : event ? (STATE_BADGE[displayState as string] ?? STATE_BADGE.open) : null;
  // ── Eligibility gate ───────────────────────────────────────────────────────
  function getEligibilityBlock(): string | null {
    if (!event) return null;
    const viewerEligibility = (event as any).viewerEligibility;
    if (viewerEligibility?.eligible === false) {
      const reason = viewerEligibility.reason as string | undefined;
      const parts: string[] = reason ? [reason] : [];
      if (!parts.length) {
        if (event.verifiedOnly)    parts.push('verified identity required');
        if (event.trustScoreMin)   parts.push(`trust score ≥${event.trustScoreMin} required`);
        if (event.ageMin)          parts.push(`minimum age ${event.ageMin}`);
        if (event.ageMax)          parts.push(`maximum age ${event.ageMax}`);
      }
      return parts.length ? parts.join(' · ') : 'You do not meet this event\'s requirements';
    }
    return null;
  }
  const eligibilityBlock = getEligibilityBlock();

  // Does the event have a known location to show on map?
  const hasMapLocation = !!(event?.locationLat || event?.locationLng || event?.locationName);

  const leave = () => returnToPreviousScreen('/(tabs)/events');
  const paper = displayState === 'started' ? STUB.now : displayState === 'completed' ? STUB.past : STUB.ahead;
  const ages = event ? ageWords(event.ageMin, event.ageMax) : null;
  const answer = RSVP_OPTIONS.find((o) => o.key === event?.myRsvp) ?? RSVP_OPTIONS[0];
  const seeBuddies = () => {
    const url = event ? buildRentBuddyCtaUrl(event) : null;
    if (!url) return;
    router.push(url as any);
  };

  return (
    <View style={styles.container}>
      {loading && !event ? (
        <EventWaiting onBack={leave} />
      ) : isLocked ? (
        /* Private wall */
        <EventNotice name="Event" onBack={leave} icon={Lock} lead="This event is" accent="private">
          <Text style={noticeText}>You need an invitation to view the details.</Text>
          <PillButton label="Go back" tone="ink" onPress={leave} style={styles.noticeBtn} />
        </EventNotice>
      ) : error && !userId && !sessionLoading ? (
        /* The server shows an event to signed-in people only, so trying again would not help. */
        <EventNotice name="Event" onBack={leave} icon={Lock} lead="Sign in to" accent="see it">
          <Text style={noticeText}>You need a Rumazi account to view this event.</Text>
          <PillButton label="Sign in" onPress={() => { setPostAuthRedirect(here); router.replace('/(auth)/sign-in'); }} style={styles.noticeBtn} />
        </EventNotice>
      ) : error ? (
        (error.includes('404') || error.toLowerCase().includes('not found')) ? (
          <EventNotice name="Event" onBack={leave} icon={SearchX} lead="Nothing to see" accent="here">
            <Text style={noticeText}>This event is unavailable or your account may not meet its requirements.</Text>
            <PillButton label="Go back" tone="ink" onPress={leave} style={styles.noticeBtn} />
          </EventNotice>
        ) : seatUnconfirmed ? (
          /* An admission answer was lost and the read after it failed: the seat is
             unknown. Offer only another read, never a second Accept. */
          <EventNotice name="Event" onBack={leave} icon={CircleHelp} lead="Are you" accent="in?">
            <Text style={noticeText} accessibilityRole="alert" accessibilityLiveRegion="polite">
              We could not confirm your RSVP or waitlist status. Check again before trying to join.
            </Text>
            <PillButton label="Check again" accessibilityLabel="Check again" onPress={load} style={styles.noticeBtn} />
          </EventNotice>
        ) : (
          <EventNotice name="Event" onBack={leave} icon={TriangleAlert} lead="Something went" accent="wrong">
            <Text style={noticeText} accessibilityRole="alert" accessibilityLiveRegion="polite">{error}</Text>
            <PillButton label="Retry" accessibilityLabel="Retry" tone="ink" onPress={load} style={styles.noticeBtn} />
          </EventNotice>
        )
      ) : privateEvent ? (
        /* Private / invite-only event — show minimal wall, no address/times/attendees */
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: barInset }} showsVerticalScrollIndicator={false}>
          <FrontStatusBar style="dark" />
          <View style={[styles.bar, { paddingTop: insets.top + 10 }]}>
            <RoundButton label="Go back" icon={ArrowLeft} onPress={leave} />
            <Text style={styles.barName} numberOfLines={1}>
              {privateEvent.title ?? 'Private Event'}
            </Text>
          </View>
          {typeof shareToken === 'string' && shareToken.length >= 8 ? <SharedEventLinkPreview token={shareToken} /> : null}<PrivateEventCard
            event={privateEvent}
            onRequestSent={() => setHasPendingRequest(true)}
          />
        </ScrollView>
      ) : event && (event.state === 'cancelled' || event.state === 'archived') ? (
        <EventNotice name={event.title ?? 'Event'} onBack={leave} icon={CalendarX2} lead="This event is" accent="off" badge={STATE_BADGE[event.state]}>
          <Text style={noticeText}>This event is no longer available.</Text>
          <PillButton label="Go back" tone="ink" onPress={leave} style={styles.noticeBtn} />
        </EventNotice>
      ) : event ? (<>
        <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets style={Platform.OS === 'web' && ({ scrollPaddingBottom: barInset } as object) /* the keyboard stops above the bar */} contentContainerStyle={{ paddingBottom: barInset }} onScroll={onScroll} scrollEventThrottle={16} showsVerticalScrollIndicator={false}>
          <View onLayout={onHeroLayout}>
            {/* The photograph and its buttons scroll with the event */}
            <EventHero
              name={event.title}
              coverUrl={event.coverUrl}
              category={event.category}
              bar={<>
                <RoundButton label="Go back" icon={ArrowLeft} on="glass" onPress={leave} />
                <View style={styles.barRight}>
                  <View style={styles.stamp}>
                    <StampButton
                      entityType="event"
                      entityId={event.id}
                      // The page's own answer has no stamp state, so the button
                      // reads the count and the viewer's stamp itself.
                      iconSize={25}
                      tone="onDark"
                    />
                  </View>
                  {!isHost && (isSaved === null && !saveLoading ? (
                    <Pressable style={styles.glassPill} onPress={handleSaveToggle} disabled={loading} hitSlop={6}
                      accessibilityRole="button" accessibilityLabel={saveLabel} accessibilityState={{ busy: false }}>
                      <Text style={styles.glassText}>Retry</Text>
                    </Pressable>
                  ) : (
                    <RoundButton label={saveLabel} icon={Bookmark} on="glass" onPress={handleSaveToggle} disabled={saveLoading || loading} busy={saveLoading}
                      tint={isSaved ? brand.orange : brand.paper} fill={isSaved ? brand.orange : 'transparent'} />
                  ))}
                  <Pressable
                    style={({ pressed }) => [styles.glass, pressed && styles.pressed]}
                    onPress={handleShare}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="Share this event"
                  >
                    <PortavaShareIcon size={21} color={brand.paper} />
                  </Pressable>
                  {isHost
                    ? <RoundButton label="Open host dashboard" icon={Settings} on="glass" onPress={() => setShowDashboard(true)} />
                    : <RoundButton label="Event options" icon={MoreHorizontal} on="glass" onPress={handleOverflow} />}
                </View>
              </>}
              video={event.coverUrl && event.coverMediaType === 'video' ? (
                <SharedVideoPlayer
                  uri={event.coverUrl}
                  autoplay={false}
                  muted
                  style={[styles.video, { height: 300 + insets.top }]}
                />
              ) : undefined}
              layer={localAiCoverUrl ? (
                /* AI cover crossfade layer — fades in when generated_visuals row transitions to ready */
                <Animated.View style={[StyleSheet.absoluteFill, { opacity: aiCoverOpacity }]}>
                  <Animated.Image source={{ uri: localAiCoverUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" />
                  <PhotoShade shade="hero" />
                </Animated.View>
              ) : null}
            >
              {event.coverUrl && event.coverMediaType === 'video' ? (
                <View style={styles.promo}><Text style={styles.promoText}>Promotional video</Text></View>
              ) : localAiCoverUrl ? (
                /* AI-generated representation disclosure */
                <AiRepresentationLabel testID="event-detail-ai-label" />
              ) : null}
            </EventHero>

            <EventStub
              startsAt={event.startsAt}
              endsAt={event.endsAt}
              timezone={event.timezone}
              now={now}
              open={displayState !== 'completed' && displayState !== 'draft'}
              paper={paper}
              badge={stateBadge}
              kind={event.category ? kindWords(event.category) : null}
              note={postponed ? 'The host postponed this event. The date below may change.' : null}
              going={event.counts?.going ?? 0}
              most={event.maxAttendees}
              waiting={event.waitlistCount ?? 0}
              price={event.priceType === 'external' && event.priceUrl ? (
                <PillButton
                  small
                  accessibilityRole="link"
                  label="Get tickets"
                  icon={Ticket}
                  tone={paper === STUB.ahead ? 'light' : 'ink'}
                  onPress={async () => {
                    // REV-020: only an https link is handed to the OS. A stored link with any
                    // other scheme (javascript:, intent:, http:) is never opened.
                    const url = openableTicketLink(event.priceUrl);
                    if (!url) { Alert.alert('Ticket link', 'This ticket link cannot be opened. Ask the host for the link.'); return; }
                    const supported = await Linking.canOpenURL(url).catch(() => false);
                    if (supported) {
                      Linking.openURL(url).catch(() =>
                        Alert.alert('Could not open link', 'Copy the URL and open it in your browser.'),
                      );
                    } else {
                      Alert.alert('Ticket link', url);
                    }
                  }}
                />
              ) : (
                // The server names the ticket link only to those who come. Without the link the event is no less a ticketed one.
                <Text style={[styles.free, { color: paper.words }]}>{event.priceType === 'external' ? 'Ticketed event' : 'Free event'}</Text>
              )}
            >
              {/* The place opens the map */}
              {event.locationName && (
                <Pressable accessibilityRole="link"
                  style={({ pressed }) => [styles.where, pressed && styles.pressed]}
                  hitSlop={4}
                  onPress={() => openMap(event.locationName, event.locationLat, event.locationLng, event.city)}
                >
                  <MapPin size={22} color={paper.words} strokeWidth={2.2} />
                  <Text style={[styles.whereText, { color: paper.words }]}>
                    {formatEventLocationLine(event.locationName, event.city)}
                  </Text>
                  <ChevronRight size={20} color={paper.quiet} strokeWidth={2.2} />
                </Pressable>
              )}
            </EventStub>
          </View>

          <View style={styles.page}>
            {/* What stands between the viewer and a place comes first */}
            {eligibilityBlock || event.myWaitlistPosition != null ? (
              <View style={styles.notices}>
                {/* Eligibility gate notice */}
                {eligibilityBlock && <PlainPanel tone="tint" icon={Shield} title="You can't join this event">{eligibilityBlock}</PlainPanel>}
                {/* Waitlist position banner */}
                {event.myWaitlistPosition != null && (
                  <PlainPanel tone="tint" icon={Clock}>
                    <Text style={styles.queue}>
                      Waitlisted, #{event.myWaitlistPosition} in queue
                      {offerDeadline !== null
                        ? ` · Offer expires ${new Date(offerDeadline).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
                        : ''}
                    </Text>
                  </PlainPanel>
                )}
              </View>
            ) : null}

            {/* Live voice room entry (visible only inside the event context) */}
            <EventVoiceRoomCard eventId={event.id} viewerId={userId} /><EventCheckInCard event={event} viewerId={userId} onCheckedIn={refreshLoad} />

            {event.description ? <Section><Story>{event.description}</Story></Section> : null}

            {/* Entry points: Chat · Reminders · Add to trip */}
            <View style={styles.tools}>
              {event.chatEnabled && <Tool label="Event chat" icon={MessageSquare} tone="ink" onPress={handleJoinChat} />}
              {/* Reminders */}
              <Tool
                label={reminder ? 'Reminder set' : 'Reminders'}
                icon={reminder ? BellRing : Bell}
                tone={reminder ? 'on' : 'soft'}
                accessibilityLabel={reminder ? 'Reminder set' : 'Reminders'}
                accessibilityState={{ busy: reminderBusy }}
                onPress={handleReminderPress}
                disabled={reminderBusy}
                busy={reminderBusy ? <ActivityIndicator size="small" color={brand.ink} /> : undefined}
              />
              {/* Add to trip / Add to Itinerary */}
              {tripIdParam ? (
                <Tool
                  label={addedToTrip ? 'Added!' : 'Add to Itinerary'}
                  icon={addedToTrip ? Check : Briefcase}
                  tone={addedToTrip ? 'on' : 'soft'}
                  accessibilityLabel={addedToTrip ? 'Added!' : 'Add to Itinerary'}
                  accessibilityState={{ busy: addingToTrip }}
                  onPress={handleAddToItinerary}
                  disabled={addingToTrip || addedToTrip}
                  busy={addingToTrip ? <ActivityIndicator size="small" color={brand.ink} /> : undefined}
                />
              ) : (
                <Tool
                  label="Add to trip"
                  icon={Briefcase}
                  onPress={() => router.push({ pathname: '/trips', params: { addEventId: event.id, ...(evidence ? { menuResponse: evidence } : {}) } } as any)}
                />
              )}
            </View>

            {/* Who is there: the host, then the people who go */}
            {event.host || (event.goingAttendees?.length ?? 0) > 0 ? (
              <Section>
                {event.host && (
                  <Pressable accessibilityRole={event.host?.handle ? "button" : "text"} disabled={!event.host?.handle}
                    accessibilityLabel={`Hosted by ${primaryIdentityText({ displayName: event.host.displayName, handle: event.host.handle })}`}
                    style={({ pressed }) => [styles.host, pressed && styles.pressed]}
                    onPress={event.host!.handle ? () => router.push(`/u/${encodeURIComponent(event.host!.handle!)}` as any) : undefined}
                  >
                    <Avatar uri={event.host.avatarUrl ?? ''} user={event.host} size={68} />
                    <View style={styles.hostWords}>
                      <Text style={styles.hostLabel}>Hosted by</Text>
                      <Text style={styles.hostName} maxFontSizeMultiplier={growth(primaryIdentityText({ displayName: event.host.displayName, handle: event.host.handle }), 25, 180)}>{primaryIdentityText({ displayName: event.host.displayName, handle: event.host.handle })}</Text>
                    </View>
                    {event.host.handle ? <ChevronRight size={24} color={brand.ink} strokeWidth={2.2} /> : null}
                  </Pressable>
                )}
                {(event.goingAttendees?.length ?? 0) > 0 && (
                  <View style={styles.people}>
                    <Text accessibilityRole="header" style={styles.peopleTitle}>{displayState === 'completed' ? 'Who said yes' : 'Who is going'}</Text>
                    <Faces people={event.goingAttendees ?? []} going={event.counts?.going ?? 0} />
                  </View>
                )}
              </Section>
            ) : null}

            {/* Where: the panel opens the maps of the phone, natively or on the web */}
            {hasMapLocation ? (
              <Section title="Getting there">
                <PlacePanel
                  name={event.locationName ?? `${event.locationLat?.toFixed(4)}, ${event.locationLng?.toFixed(4)}`}
                  city={event.city}
                  held={!event.showExactLocation && !event.isHost && event.myRsvp !== 'going'}
                  spoken={spokenValue([event.locationName ?? `${event.locationLat?.toFixed(4)}, ${event.locationLng?.toFixed(4)}`, event.city, !event.showExactLocation && !event.isHost && event.myRsvp !== 'going' && 'Exact location shown after RSVP'].filter(Boolean).join(', '))}
                  onOpen={() => openMap(event.locationName, event.locationLat, event.locationLng, event.city)}
                >
                  <PillButton small accessibilityRole="link" tone="light" label="Directions" icon={Navigation}
                    onPress={() => openMap(event.locationName, event.locationLat, event.locationLng, event.city)} />
                </PlacePanel>
                {/* Venue contact, FSQ-enriched, when coordinates are available. The description stands above. */}
                <PlaceInfoSection
                  phone={venueInfo?.phone}
                  website={venueInfo?.website}
                  openingHours={venueInfo?.openingHours}
                />
              </Section>
            ) : null}

            {/* "See destination": shown when the event is linked to a canonical
                place; taps through to the Living Destination Page. */}
            {canonicalEventPlace ? (
              <View style={styles.way}>
                <WayRow
                  title={canonicalEventPlace.name}
                  note="See destination"
                  onPress={() => router.push(`/place/${(event as any).canonicalPlaceId}` as any)}
                  accessibilityRole="link"
                  accessibilityLabel={`See ${canonicalEventPlace.name} destination page`}
                />
              </View>
            ) : null}

            {/* Eligibility requirements */}
            {(event.trustScoreMin || ages || event.verifiedOnly || event.priceType === 'external') && (
              <Section title="Requirements">
                {event.verifiedOnly && <Demand icon={UserCheck}>Verified identity required</Demand>}
                {event.trustScoreMin ? <Demand icon={Star}>Trust score {event.trustScoreMin} or higher</Demand> : null}
                {ages && <Demand icon={UserRoundCheck}>{ages}</Demand>}
                {event.priceType === 'external' && <Demand icon={Ticket}>External ticketing required</Demand>}
              </Section>
            )}

            {/* Safety notes */}
            {(event as any).safetyNotes ? (
              <Section>
                <PlainPanel icon={Shield} title="Safety notes"><Text style={panelText}>{(event as any).safetyNotes}</Text></PlainPanel>
              </Section>
            ) : null}

            {/* Find a Travel Buddy: inline preview section */}
            {shouldShowRentBuddyCta(event, rentBuddyEnabled, buddyCityAvailable) && (
              <Section>
                {/* Header: tapping navigates to the full search screen */}
                <Pressable
                  ref={buddyCta} accessibilityRole="button" testID="find-buddy-cta"
                  style={({ pressed }) => [styles.buddyCta, pressed && styles.pressed]}
                  onPress={seeBuddies}
                >
                  <View style={styles.buddyWords}>
                    <Text style={styles.buddyTitle}>Find a Buddy</Text>
                    <Text style={styles.buddySub}>Connect with a local buddy in {event.city}</Text>
                  </View>
                  <View style={styles.buddyGo}><ArrowRight size={22} color={brand.ink} strokeWidth={2.4} /></View>
                </Pressable>

                {/* Buddy preview cards */}
                <MenuFocusList order={previewBuddies?.map(buddy => buddy.id) ?? []} fallback={buddyCta}>
                  {buddyPreviewLoading ? (
                    <>
                      <BuddyCardSkeleton />
                      <BuddyCardSkeleton />
                    </>
                  ) : previewBuddies && previewBuddies.length > 0 ? (
                    <>
                      {previewBuddies.map((buddy) => (
                        <BuddyCard key={buddy.id} buddy={buddy} compact />
                      ))}
                      {/* See all: navigates to the full search screen */}
                      <PillButton tone="soft" testID="see-all-buddies" label={`See all buddies in ${event.city}`} trailing={ArrowRight} onPress={seeBuddies} />
                    </>
                  ) : null}
                </MenuFocusList>
              </Section>
            )}

            {/* Posts, photos and comments (PLAT-F30) — participants only: the scope the three GET routes apply */}
            {isEventParticipant(event) && (
              <EventCommunitySection event={event} />
            )}
            {/* Save as memory (PLAT-F30) — the card renders only for a completed event
                and the host, co-hosts or Going attendees (lib/eventCommunity.ts) */}
            <EventMemoryCard event={event} />

            {/* Temporary event Passport (spec §25/§31, Phase 8). Offered only to
                someone who is actually attending; the card itself renders
                nothing when the capability is off, when the server refuses, or
                once the event is over, so this condition is the affordance's
                floor, never its authority. */}
            {(event.myRsvp === 'going' || event.myRsvp === 'interested' || isHost) && (
              <View style={styles.edge}><EventPassportShareCard eventId={event.id} /></View>
            )}

            {/* Reviews — shown once event is completed (including past events whose
                stored state hasn't been swept to 'completed' server-side yet) */}
            {displayState === 'completed' && (
              <View style={styles.edge}>
                <ReviewsSection
                  entityType="event"
                  entityId={event.id}
                  entityName={event.title}
                  canReview={!!userId && event.myRsvp === 'going'}
                />
              </View>
            )}

            {/* The two things a person rarely needs */}
            {evidence || !isHost ? (
              <View style={styles.quiet}>
                {evidence && (
                  <Pressable
                    style={({ pressed }) => [styles.quietBtn, pressed && styles.pressed]}
                    accessibilityRole="button"
                    disabled={hiding}
                    accessibilityLabel={hiding ? 'Hiding suggestion…' : 'Hide from my suggestions'} accessibilityState={{ busy: hiding, disabled: hiding }}
                    onPress={async () => {
                      if (hideAttempt.current) return;
                      const attempt = Symbol();
                      hideAttempt.current = attempt;
                      setHiding(true);
                      const hidden = await recordCardEvidence(event.id, evidence, 'hide').catch(() => false);
                      if (hideAttempt.current !== attempt) return;
                      hideAttempt.current = null;
                      setHiding(false);
                      if (hidden) returnToPreviousScreen('/(tabs)/events');
                      else Alert.alert('Could not hide event', 'Refresh the event list and try again.');
                    }}
                  >
                    <EyeOff size={19} color={brand.secondary} strokeWidth={2.2} />
                    <Text style={styles.quietText}>{hiding ? 'Hiding suggestion…' : 'Hide from my suggestions'}</Text>
                  </Pressable>
                )}
                {!isHost && (
                  <Pressable accessibilityRole="button" style={({ pressed }) => [styles.quietBtn, pressed && styles.pressed]} onPress={handleReport}>
                    <Flag size={19} color={brand.secondary} strokeWidth={2.2} />
                    <Text style={styles.quietText}>Report this event</Text>
                  </Pressable>
                )}
              </View>
            ) : null}
          </View>
        </FormScrollView>
        <PageClock past={past} /></>
      ) : null}

      {/* RSVP / action bar */}
      {event && !isBanned && !loading && (
        <FootBar bottom={insets.bottom} onLayout={onBarLayout}>
          <View style={styles.footIn}>
          {displayState === 'completed' ? (
            /* ① Ended — show no actions; reviews are shown in the scroll body */
            <FootNote>This event has ended</FootNote>
          ) : event.state === 'cancelled' || event.state === 'archived' ? (
            /* ② Cancelled / archived */
            <FootNote>This event was {event.state}</FootNote>
          ) : seatUnconfirmed ? (
            /* No seat action until a fresh read decides. */
            <FootNote alert>Checking your RSVP and waitlist status…</FootNote>
          ) : eligibilityBlock ? (
            /* ③ Eligibility gate */
            <FootNote icon={Shield}>{eligibilityBlock}</FootNote>
          ) : isHost ? (
            /* ③b Owner — RSVP is meaningless for the host; open the same
               Host Dashboard the Settings icon opens, instead of showing RSVP. */
            <PillButton label="Manage Event" icon={Settings} onPress={() => setShowDashboard(true)} />
          ) : event.rsvpClosed && !event.myRsvp ? (
            /* ④ RSVPs closed — already RSVP'd viewers still see their status above */
            <FootNote>RSVPs are closed for this event</FootNote>
          ) : event.myRsvp ? (
            /* ⑤ Already RSVP'd — show current status + change dropdown */
            <View style={styles.footRow}>
              <Pressable
                style={({ pressed }) => [styles.answer, pressed && styles.pressed]}
                ref={rsvpFocus.opener}
                accessibilityRole="button"
                accessibilityLabel={`Change RSVP, ${answer.label}`}
                accessibilityState={{ expanded: showRsvpMenu, busy: rsvpLoading }} {...webState({ expanded: showRsvpMenu, busy: rsvpLoading })}
                onPress={() => setShowRsvpMenu(true)}
                disabled={rsvpLoading}
              >
                <answer.icon size={22} color={brand.accent} strokeWidth={2.8} />
                <Text style={styles.answerText}>{answer.label}</Text>
                <ChevronDown size={20} color={brand.onInk} strokeWidth={2.4} />
              </Pressable>
              {event.chatThreadId && event.chatEnabled && (
                <Pressable style={({ pressed }) => [styles.chat, pressed && styles.pressed]} accessibilityRole="button" accessibilityLabel="Open event chat" onPress={handleJoinChat}>
                  <MessageSquare size={23} color={brand.ink} strokeWidth={2.3} />
                </Pressable>
              )}
            </View>
          ) : event.visibility === 'invite_only' && hasPendingRequest ? (
            /* ⑤ Invite-only — request sent, waiting */
            <FootNote icon={Check}>Request sent, waiting for host approval</FootNote>
          ) : event.visibility === 'invite_only' && event.state !== 'started' ? (
            /* ⑥ Invite-only — no request yet */
            <PillButton label="Request to join" accessibilityLabel="Request to join" busy={Boolean(rsvpLoading)} onPress={handleSendRequest} disabled={rsvpLoading} />
          ) : waitlistUiState === 'offer_pending' ? (
            /* ⑦ Waitlist offer active — user must accept before expiry */
            <View style={styles.footStack}>
              <PillButton label="Accept spot offer" accessibilityLabel="Accept spot offer" busy={rsvpLoading} onPress={handleAcceptOffer} disabled={rsvpLoading} />
              <PillButton label="Leave waitlist" accessibilityLabel="Leave waitlist" tone="light" accessibilityState={{ disabled: rsvpLoading }} onPress={handleLeaveWaitlist} disabled={rsvpLoading} style={styles.footSecond} />
            </View>
          ) : waitlistUiState === 'offer_expired' ? (
            /* ⑧ Offer window passed — stay on waitlist or leave */
            <View style={styles.footStack}>
              <FootNote icon={Clock}>Your spot offer expired</FootNote>
              <PillButton label="Leave waitlist" accessibilityLabel="Leave waitlist" tone="soft" accessibilityState={{ disabled: rsvpLoading }} onPress={handleLeaveWaitlist} disabled={rsvpLoading} />
            </View>
          ) : waitlistUiState === 'on_waitlist' ? (
            /* ⑨ On waitlist, no offer yet */
            <PillButton label="Leave waitlist" accessibilityLabel="Leave waitlist" tone="soft" accessibilityState={{ disabled: rsvpLoading }} onPress={handleLeaveWaitlist} disabled={rsvpLoading} />
          ) : attendeeActions.canJoinWaitlist && event.waitlistEnabled ? (
            /* ⑩ Full + waitlist enabled — join waitlist */
            <PillButton label="Join waitlist" accessibilityLabel="Join waitlist" busy={Boolean(rsvpLoading)} onPress={handleJoinWaitlist} disabled={rsvpLoading} />
          ) : ['full', 'waitlist'].includes(event.state) && !event.waitlistEnabled ? (
            /* ⑪ Full, no waitlist */
            <FootNote>This event is full, no waitlist available</FootNote>
          ) : attendeeActions.canRsvp ? (
            /* ⑫ Open and not banned — RSVP picker */
            <PillButton
              ref={rsvpFocus.opener}
              label="RSVP" accessibilityLabel="RSVP"
              accessibilityState={{ expanded: showRsvpMenu }}
              busy={rsvpLoading}
              onPress={() => setShowRsvpMenu(true)}
              disabled={rsvpLoading}
            />
          ) : event.state === 'started' ? (
            <FootNote>This event has already started</FootNote>
          ) : null}
          </View>
        </FootBar>
      )}

      {/* RSVP dropdown menu */}
      <Modal visible={showRsvpMenu && !!event} transparent animationType="none"
        onRequestClose={dismissRsvpMenu} onDismiss={rsvpFocus.onDismiss}>
        <View style={styles.menuOver} accessibilityViewIsModal onAccessibilityEscape={dismissRsvpMenu}>
          <Pressable style={styles.menuScrim} accessibilityRole="button"
            accessibilityLabel="Close RSVP menu" onPress={dismissRsvpMenu} onAccessibilityTap={dismissRsvpMenu} />
          {event && <View style={[styles.menu, { marginBottom: insets.bottom + 12 }]}>
            <Text accessibilityRole="header" style={styles.menuTitle}>Your answer</Text>
            {RSVP_OPTIONS.filter((o) => !postponed && (event.state !== 'started' || o.key === event.myRsvp || o.key === 'cant_go') && (event.rsvpOptions ?? []).includes(o.key)).map((o) => {
              const chosen = event.myRsvp === o.key;
              return (
                <Pressable
                  key={o.key}
                  style={({ pressed }) => [styles.menuItem, chosen && styles.menuItemOn, pressed && styles.pressed]}
                  accessibilityRole="button" accessibilityLabel={o.label}
                  accessibilityState={{ selected: chosen }} {...webState({ selected: chosen })}
                  disabled={rsvpLoading}
                  onPress={() => handleRsvpWithMenu(o.key)}
                >
                  <o.icon size={24} color={chosen ? brand.accent : brand.ink} strokeWidth={2.4} />
                  <Text style={[styles.menuItemText, chosen && styles.menuItemTextOn]}>{o.label}</Text>
                </Pressable>
              );
            })}
            {event.myRsvp && (
              <Pressable style={({ pressed }) => [styles.menuLeave, pressed && styles.pressed]} accessibilityRole="button" disabled={rsvpLoading} onPress={() => { setShowRsvpMenu(false); handleLeave(); }}>
                <Text style={styles.menuLeaveText}>Remove RSVP</Text>
              </Pressable>
            )}
          </View>}
        </View>
      </Modal>

      {/* Host Dashboard */}
      {showDashboard && event && (
        <HostDashboardPanel
          event={event}
          onDismiss={() => setShowDashboard(false)}
          onRefresh={refreshLoad}
          onEdit={() => closeThenRun(() => setShowDashboard(false), () => setShowEditor(true))} // iOS shows no sheet that comes while another one leaves
        />
      )}

      {/* Event editor (host) — the composer in edit mode */}
      {showEditor && event && (
        <EventComposerSheet
          initialEvent={event}
          onDismiss={() => setShowEditor(false)}
          onCreated={() => setShowEditor(false)}
          onUpdated={() => { setShowEditor(false); refreshLoad(); }}
        />
      )}

      {/* Report event sheet */}
      {event && (
        <ReportSheet
          visible={reportSheetVisible}
          onClose={() => setReportSheetVisible(false)}
          subjectType="event"
          subjectId={event.id}
          subjectUserId={(event as any).hostId ?? (event as any).creatorId ?? undefined}
        />
      )}
    </View>
  );
}

const GLASS = 'rgba(20,20,22,0.62)';
const styles = StyleSheet.create({
  container:    { flex: 1, backgroundColor: brand.paper },
  pressed:      { transform: [{ scale: 0.975 }], opacity: 0.88 },
  noticeBtn:    { marginTop: 12, alignSelf: 'flex-start', paddingHorizontal: 30 },
  bar:          { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 },
  barName:      { ...voice.card, flex: 1, color: brand.ink },
  barRight:     { flexDirection: 'row', alignItems: 'center', gap: 8 },
  glass:        { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: GLASS },
  stamp:        { minWidth: 44, height: 44, borderRadius: 22, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.82)' /* its orange mark needs more than the glass gives over a white picture */ },
  glassPill:    { height: 44, borderRadius: 22, paddingHorizontal: 14, justifyContent: 'center', backgroundColor: GLASS },
  glassText:    { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  video:        { width: '100%' },
  promo:        { alignSelf: 'flex-start', borderRadius: 15, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: brand.inkLine },
  promoText:    { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: brand.paper },
  free:         { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4 },
  where:        { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, marginBottom: -8 },
  whereText:    { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35 },
  page:         { width: '100%', maxWidth: 720, alignSelf: 'center', paddingBottom: 16 },
  notices:      { paddingHorizontal: 16, paddingTop: 16, gap: 10 },
  queue:        { fontSize: 17, lineHeight: 23, fontWeight: '800', letterSpacing: -0.35, color: brand.ink, fontVariant: ['tabular-nums'] },
  tools:        { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 16, marginTop: 34 },
  host:         { flexDirection: 'row', alignItems: 'center', gap: 16 },
  hostWords:    { flex: 1 },
  hostLabel:    { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary },
  hostName:     { ...voice.section, fontSize: 25, lineHeight: 29, color: brand.ink },
  people:       { gap: 12, marginTop: 14 },
  peopleTitle:  { ...voice.card, color: brand.ink },
  way:          { paddingHorizontal: PAGE_EDGE, marginTop: 18 },
  edge:         { paddingHorizontal: 16, marginTop: 36 },
  buddyCta:     { flexDirection: 'row', alignItems: 'center', gap: 16, borderRadius: corner.card, padding: 22, backgroundColor: brand.ink },
  buddyWords:   { flex: 1, gap: 4 },
  buddyTitle:   { ...voice.section, color: brand.paper },
  buddySub:     { fontSize: 16, lineHeight: 22, letterSpacing: -0.25, color: brand.onInk },
  buddyGo:      { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  quiet:        { alignItems: 'center', marginTop: 44, gap: space.xs },
  quietBtn:     { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 16 },
  quietText:    { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary },
  footIn:       { width: '100%', maxWidth: 688, alignSelf: 'center' },
  footRow:      { flexDirection: 'row', gap: 10 },
  footStack:    { gap: 6 },
  footSecond:   { minHeight: 44, paddingVertical: 8 },
  answer:       { flex: 1, minHeight: 56, borderRadius: 28, paddingHorizontal: 22, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: brand.ink },
  answerText:   { ...voice.button, fontSize: 17, lineHeight: 21, fontWeight: '800', color: brand.paper },
  chat:         { width: avatar.s56, height: avatar.s56, borderRadius: avatar.s56 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  menuOver:     { flex: 1, justifyContent: 'flex-end', paddingHorizontal: 12 },
  menuScrim:    { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.5)' },
  menu:         { width: '100%', maxWidth: 480, alignSelf: 'center', padding: 12, borderRadius: corner.card + 4, gap: 4, backgroundColor: brand.paper },
  menuTitle:    { ...voice.section, color: brand.ink, paddingHorizontal: 12, paddingTop: 12, paddingBottom: 8 },
  menuItem:     { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, borderRadius: 30, paddingHorizontal: 20 },
  menuItemOn:   { backgroundColor: brand.ink },
  menuItemText: { ...voice.card, flex: 1, color: brand.ink },
  menuItemTextOn: { color: brand.paper },
  menuLeave:    { minHeight: 52, justifyContent: 'center', paddingHorizontal: 20 },
  menuLeaveText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: '#B3261E' },
});

/** Leaving does not end a read: the in-flight rule reuses its answer. */
function keepRead() {}
