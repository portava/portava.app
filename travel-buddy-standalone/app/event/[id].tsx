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
 *   attendeeActions.canRsvp → RSVP dropdown (open/started; not banned)
 */
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { recordCardEvidence } from '../../src/services/eventMenuEvidence'; import { forThisAccount } from '../../src/services/forThisAccount';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, ActivityIndicator,
  StyleSheet, Alert, Image, ActionSheetIOS, Platform, Linking,
  Animated, Modal,
} from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { useMenuFocusReturn } from '../../src/hooks/useMenuFocusReturn.ts';
import { CachedImage } from '../../src/components/CachedImage';
import { router, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { closeThenRun } from '../../src/lib/deferredNavigate';
import { openMapsNavigation } from '../../src/lib/maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  MapPin, CalendarClock, Users, Clock, Check,
  ChevronDown, MessageSquare, Shield, Star, Link, Settings,
  Bookmark, BookmarkCheck, MoreVertical, Flag,
  Bell, Briefcase, Compass, Map, Lock,
} from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import { PortavaShareIcon } from '../../src/components/icons/PortavaShareIcon.tsx';
import {
  getEvent,
  saveEvent, unsaveEvent, reportEvent, addEventToTrip,
  buildRentBuddyCtaUrl, shouldShowRentBuddyCta,
  getEventReminders, createEventReminder, deleteEventReminder,
  type EventDetail, type EventRsvpStatus, type EventReminder,
} from '../../src/services/events';
import { dropEventAlert, eventAlertHere, keepEventAlert } from '../../src/lib/eventReminderAlerts.ts'; import { reminderAhead } from '../../src/lib/eventReminderAhead.ts';
import { eventWhen } from '../../src/lib/eventDateTime.ts'; import { alertContent, claimEventAlerts, removeAlert, type EventAlert } from '../../src/lib/ownAlerts.ts'; import { placeComma, tr } from '../../src/i18n/index.ts';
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
import { UserAvatarButton } from '../../src/components/interaction/UserAvatarButton';
import { useSession } from '../../src/context/SessionContext';
import { color, space, radius, type as t, shadow, avatar } from '../../src/theme/tokens'; import { isRTL, ltrText, withoutMarks } from '../../src/i18n';
import { primaryIdentityText } from '../../src/lib/displayIdentity';
import { getWaitlistUiState } from '../../src/lib/waitlistState';
import { getAttendeeActionSet, effectiveEventState, type EventLifecycleState } from '../../src/lib/eventRoleActions';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { useStickyBarInset } from '../../src/hooks/useBottomInset';
import { FOCUS_REFETCH_TTL_MS } from '../../src/hooks/usePosts';
import { PrivateEventCard, type PrivateEventPreview } from '../../src/components/privacy/PrivateEventCard';
import { useVisualStatusChannel } from '../../src/hooks/useVisualStatusChannel.ts';
import { AiRepresentationLabel } from '../../src/components/visuals/AiRepresentationLabel.tsx';
import { resolveHeaderImage } from '../../src/lib/visuals/resolveHeaderImage';
import { fallbackUriFor } from '../../src/lib/visuals/fallbackAssets';
import { PlaceInfoSection } from '../../src/components/place/PlaceInfoSection';
import { getVenueInfoByCoords, clearVenueInfoCache, getCanonicalPlace, type VenueContactInfo } from '../../src/services/places';
import type { CanonicalPlace } from '../../src/types/canonicalPlace';
import { shareEventLink } from '../../src/lib/shareEventLink.ts';
import { readFeedSession } from '../../src/lib/feedAttribution.ts'; import { openableTicketLink } from '../../src/lib/ticketLink.ts'; import { errorCopy } from '../../src/lib/errorCopy.ts';
import { dayTime } from '../../src/lib/dateTime/dayTime.ts'; import { agesText, categoryLabel } from '../../src/lib/tripEventWords.ts'; import { formatTime, joinSentences, parseTypedInteger } from '../../src/i18n/index.ts';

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
  return `${name}${placeComma()}${c}`;
}

const STATE_BADGE: Record<string, { label: string; bg: string; fg: string }> = {
  draft:     { label: tr('events.draft'),          bg: color.haze, fg: color.mute },
  open:      { label: tr('events.open'),           bg: '#DCFCE7', fg: '#16A34A' },
  full:      { label: tr('events.full'),           bg: '#FEF3C7', fg: '#92400E' },
  waitlist:  { label: tr('events.waitlistOpen'),  bg: '#EFF6FF', fg: '#2563EB' },
  started:   { label: tr('events.happeningNow'),  bg: '#DCFCE7', fg: '#16A34A' },
  completed: { label: tr('events.completed'),      bg: color.haze, fg: color.mute },
  cancelled: { label: tr('events.cancelled'),      bg: '#FEE2E2', fg: '#DC2626' },
  archived:  { label: tr('events.archived'),       bg: color.haze, fg: color.faint },
};

const RSVP_OPTIONS: { key: EventRsvpStatus; label: string; emoji: string }[] = [
  { key: 'going',      label: tr('events.going3'),      emoji: '✅' },
  { key: 'maybe',      label: tr('events.maybe2'),      emoji: '🤔' },
  { key: 'interested', label: tr('events.interested'), emoji: '👀' },
  { key: 'cant_go',   label: tr('events.cantGo'),   emoji: '❌' },
];

const REPORT_REASONS = [
  'Unsafe or dangerous', // i18n-ignore: this list is not shown; ReportSheet has its own
  'Spam or scam', // i18n-ignore: not shown
  'Inappropriate content', // i18n-ignore: not shown
  'Misleading information', // i18n-ignore: not shown
  'Hateful or discriminatory', // i18n-ignore: not shown
  'Other', // i18n-ignore: not shown
];

/** Open the event location in the platform's native maps app (web falls back to Google Maps web URL). */
function openMap(locationName: string | null, lat: number | null, lng: number | null, city: string | null) {
  if (lat == null && lng == null && !locationName) return;
  openMapsNavigation({
    name: locationName ?? withoutMarks(tr('events.eventLocation')),
    city,
    lat,
    lng,
  });
}

/** It names the start: "starting soon" is not so a day before. */
const alertFor = (event: EventDetail) => (reminderId: string, at: Date) => alertContent({ of: 'event', eventId: event.id, ...ownAlertOf(event, reminderId, at.toISOString()) });
/** What the words of an alert are made of, also later in another language. */
const ownAlertOf = (event: EventDetail, reminderId: string, at: string): Omit<EventAlert, 'of' | 'eventId'> => ({
  reminderId, at, title: event.title, place: formatEventLocationLine(event.locationName, event.city), startsAt: event.startsAt, timezone: event.timezone,
});

/** Notifications are off, or it was set on another phone. */
const NO_ALERT_HERE = tr('events.phoneDoesNotRingForIt');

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
  const insets = useSafeAreaInsets();
  const { inset: barInset, onBarLayout } = useStickyBarInset();
  const { id, tripId: tripIdParam, sessionId: rawFeedSession, menuResponse, share: shareToken } = params;
  // Present only when this screen was opened from a feed card; null for deep
  // links, notifications and search. See src/lib/feedAttribution.ts.
  const evidence = typeof menuResponse === 'string' ? menuResponse : undefined;
  const feedSessionId = readFeedSession(rawFeedSession);
  const { userId } = useSession();
  const { enabled: rentBuddyEnabled } = useRentABuddyFlag();
  const navBarScrollHandler = useNavBarScrollHandler();
  const { markFirstContent, epoch } = useScreenTiming('EventDetail');

  const [event, setEvent] = useState<EventDetail | null>(null);
  /** Set when the API returns a private-event sentinel (isPrivate: true). */
  const [privateEvent, setPrivateEvent] = useState<PrivateEventPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null); const [gone, setGone] = useState(false); // `gone`: the server has no such event (any more)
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
        setError(errorCopy(res?.message, tr('events.failedToLoadEvent'))); setGone(res?.status === 404 && res.code !== 'feature_disabled');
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
  }, [id, evidence]);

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
      Alert.alert(tr('events.couldNotAdd'), errorCopy(res.message, tr('events.somethingWentWrongAddingEventTrip')));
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
      const rows = res.data?.reminders ?? [], upcoming = await reminderAhead(event, rows, alertFor(event));
      if (upcoming) await claimEventAlerts(event.id, rows.filter((r) => !r.sent).map((r) => ownAlertOf(event, r.id, r.id === upcoming.id ? upcoming.remindAt : r.remindAt))); const here = !!upcoming && await eventAlertHere(upcoming.id);
      if (!cancelled) { setReminder(upcoming); setReminderRings(here); }
    });
    return () => { cancelled = true; };
  }, [event?.id, event?.startsAt, event?.state]);

  const REMINDER_OFFSETS: Array<{ label: string; minutesBefore: number }> = [
    { label: tr('events.n15MinutesBefore'), minutesBefore: 15 },
    { label: tr('events.n1HourBefore'), minutesBefore: 60 },
    { label: tr('events.n1DayBefore'), minutesBefore: 60 * 24 },
  ];

  async function scheduleReminder(minutesBefore: number) {
    if (!event?.startsAt) return;
    const remindAt = new Date(new Date(event.startsAt).getTime() - minutesBefore * 60_000);
    if (remindAt.getTime() <= Date.now()) {
      Alert.alert(tr('events.tooLate'), tr('events.thatReminderTimeHasAlreadyPassedEvent'));
      return;
    }
    setReminderBusy(true);
    const res = await createEventReminder(event.id, remindAt.toISOString());
    setReminderBusy(false);
    if (!res.ok || !res.data) {
      Alert.alert(tr('events.couldNotSetReminder'), errorCopy(res.message, tr('common.somethingWentWrong2')));
      return;
    }
    setReminder(res.data);
    const rings = await keepEventAlert(res.data.id, remindAt, alertFor(event), event.startsAt);
    setReminderRings(rings);
    if (!rings) Alert.alert(tr('events.savedButWillNotRing'), NO_ALERT_HERE);
  }

  async function handleCancelReminder() {
    if (!event || !reminder) return;
    setReminderBusy(true);
    const res = await deleteEventReminder(event.id, reminder.id);
    setReminderBusy(false);
    if (!res.ok) {
      Alert.alert(tr('events.couldNotRemoveReminder'), errorCopy(res.message, tr('common.somethingWentWrong2')));
      return;
    }
    await dropEventAlert(reminder.id); await removeAlert({ of: 'event', eventId: event.id, reminderId: reminder.id }); // the run of the app that set the alert may be long over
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
          tr('events.reminderSetRemove', { dateTime: dayTime(reminder.remindAt) })
        )) {
          handleCancelReminder();
        }
        return;
      }
      Alert.alert(tr('events.reminderSet'), reminderRings ? tr('events.wellRemindYouAt', { dateTime: dayTime(reminder.remindAt) }) : joinSentences(tr('events.reminderSavedFor', { dateTime: dayTime(reminder.remindAt) }), NO_ALERT_HERE), [
        { text: tr('events.keepIt'), style: 'cancel' },
        { text: tr('events.removeReminder'), style: 'destructive', onPress: forThisAccount(handleCancelReminder) },
      ]);
      return;
    }
    if (!event.startsAt) {
      if (Platform.OS === 'web') {
        if (typeof window !== 'undefined') window.alert(tr('events.thisEventDoesNotHaveStartTime'));
        return;
      }
      Alert.alert(tr('events.noDateSet'), tr('events.thisEventDoesNotHaveStartTime'));
      return;
    }
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined') {
        const promptLabel = REMINDER_OFFSETS.map((o, i) => `${i + 1}) ${o.label}`).join('\n');
        const choice = window.prompt(tr('events.remindMeEnterNumberCancel', { promptLabel }));
        const idx = (parseTypedInteger(choice) ?? 0) - 1;
        if (idx >= 0 && idx < REMINDER_OFFSETS.length) scheduleReminder(REMINDER_OFFSETS[idx].minutesBefore);
      }
      return;
    }
    const options = [...REMINDER_OFFSETS.map((o) => o.label), tr('common.cancel')];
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
        tr('events.remindMe'),
        undefined,
        [
          ...REMINDER_OFFSETS.map((o) => ({ text: o.label, onPress: () => schedule(o.minutesBefore) })),
          { text: tr('common.cancel'), style: 'cancel' as const },
        ],
      );
    }
  }

  // ── Save ───────────────────────────────────────────────────────────────────
  const saveLabel = isSaved === null ? tr('events.retrySavedStatus') : isSaved ? tr('events.removeFromSaved') : tr('events.saveEvent');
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
        setIsSaved(isSaved); if (res) Alert.alert(tr('events.savedEvents'), errorCopy(res.message, tr('events.couldNotConfirmChangeCheckWhetherEvent')));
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
          contextLabel: event.title ?? tr('events.eventCircle'),
          ...(event.endsAt ? { contextEndDate: event.endsAt } : {}),
          ...(isHost ? { isHost: 'true' } : {}),
        },
      } as any);
    const goToCircleSettings = () =>
      router.push({
        pathname: '/circle-context-settings',
        params: { contextType: 'event', contextId: event.id, contextLabel: event.title ?? tr('events.thisEvent') },
      } as any);
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [
            saveLabel,
            tr('events.shareEvent'),
            tr('events.findYourCircle'),
            tr('events.circleSharingSettings'),
            tr('events.reportEvent'),
            tr('common.cancel'),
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
        { text: tr('events.shareEvent'), onPress: handleShare },
        { text: tr('events.findYourCircle'), onPress: goToCirclePresence },
        { text: tr('events.circleSharingSettings'), onPress: goToCircleSettings },
        { text: tr('events.reportEvent'), onPress: handleReport, style: 'destructive' },
        { text: tr('common.cancel'), style: 'cancel' },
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
    ? getAttendeeActionSet(event.myRole ?? null, displayState as EventLifecycleState)
    : { canRsvp: false, canLeave: false, canJoinWaitlist: false };
  const postponed = displayState === 'draft' && !isHost && ['going', 'maybe'].includes(event?.myRsvp ?? ''); // nobody can answer a draft that was never open
  const stateBadge = postponed ? { ...STATE_BADGE.draft, label: tr('events.postponed') } : event ? (STATE_BADGE[displayState as string] ?? STATE_BADGE.open) : null;
  // ── Eligibility gate ───────────────────────────────────────────────────────
  function getEligibilityBlock(): string | null {
    if (!event) return null;
    const viewerEligibility = (event as any).viewerEligibility;
    if (viewerEligibility?.eligible === false) {
      const reason = viewerEligibility.reason as string | undefined;
      const parts: string[] = reason ? [reason] : [];
      if (!parts.length) {
        if (event.verifiedOnly)    parts.push(tr('events.gateVerified'));
        if (event.trustScoreMin)   parts.push(tr('events.gateTrust', { min: event.trustScoreMin }));
        if (event.ageMin)          parts.push(tr('events.gateAgeMin', { min: event.ageMin }));
        if (event.ageMax)          parts.push(tr('events.gateAgeMax', { max: event.ageMax }));
      }
      return parts.length ? parts.join(' · ') : tr('events.youDoNotMeetEventsRequirements');
    }
    return null;
  }
  const eligibilityBlock = getEligibilityBlock();

  // Does the event have a known location to show on map?
  const hasMapLocation = !!(event?.locationLat || event?.locationLng || event?.locationName);

  return (
    <View style={styles.container}>
      {loading && !event ? (
        <>
          {/* Minimal back header for loading state */}
          <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
            <Pressable style={styles.headerBtn} onPress={() => returnToPreviousScreen('/(tabs)/events')} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('common.goBack')}>
              <ArrowLeft size={22} color={color.ink} />
            </Pressable>
            <Text style={styles.headerTitle} numberOfLines={1}>{tr('events.event2')}</Text>
            <View style={styles.headerRight} />
          </View>
          <View style={styles.center}><ActivityIndicator color={color.signal} /></View>
        </>
      ) : isLocked ? (
        <>
          {/* Private-wall header */}
          <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
            <Pressable style={styles.headerBtn} onPress={() => returnToPreviousScreen('/(tabs)/events')} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('common.goBack')}>
              <ArrowLeft size={22} color={color.ink} />
            </Pressable>
            <Text style={styles.headerTitle} numberOfLines={1}>{tr('events.event2')}</Text>
            <View style={styles.headerRight} />
          </View>
          <View style={styles.center}>
            <Lock size={36} color={color.mute} style={{ marginBottom: space.md }} />
            <Text style={styles.errorText}>{tr('events.thisEventIsPrivate')}</Text>
            <Text style={[styles.errorText, { color: color.faint, marginTop: space.xs, fontSize: 13 }]}>
              {tr('events.youNeedInvitationViewDetails')}
            </Text>
            <Pressable onPress={() => returnToPreviousScreen('/(tabs)/events')} style={[styles.retryBtn, { marginTop: space.lg }]}>
              <Text style={styles.retryText}>{tr('common.goBack')}</Text>
            </Pressable>
          </View>
        </>
      ) : error ? (
        <>
          {/* Minimal back header for error state */}
          <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
            <Pressable style={styles.headerBtn} onPress={() => returnToPreviousScreen('/(tabs)/events')} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('common.goBack')}>
              <ArrowLeft size={22} color={color.ink} />
            </Pressable>
            <Text style={styles.headerTitle} numberOfLines={1}>{tr('events.event2')}</Text>
            <View style={styles.headerRight} />
          </View>
          {gone ? (
            <View style={styles.center}>
              <Text style={styles.errorText}>{tr('events.thisEventNoLongerAvailable')}</Text>
              <Pressable onPress={() => returnToPreviousScreen('/(tabs)/events')} style={styles.retryBtn}>
                <Text style={styles.retryText}>{tr('common.goBack')}</Text>
              </Pressable>
            </View>
          ) : seatUnconfirmed ? (
            /* An admission answer was lost and the read after it failed: the seat is
               unknown. Offer only another read — never a second Accept. */
            <View style={styles.center}>
              <Text style={styles.errorText} accessibilityRole="alert" accessibilityLiveRegion="polite">
                {tr('events.weCouldNotConfirmRsvpWaitlistStatus')}
              </Text>
              <Pressable onPress={load} style={styles.retryBtn} accessibilityRole="button" accessibilityLabel={tr('events.checkAgain')}>
                <Text style={styles.retryText}>{tr('events.checkAgain')}</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.center}>
              <Text style={styles.errorText} accessibilityRole="alert" accessibilityLiveRegion="polite">{error}</Text>
              <Pressable onPress={load} style={styles.retryBtn} accessibilityRole="button" accessibilityLabel={tr('common.retry')}><Text style={styles.retryText}>{tr('common.retry')}</Text></Pressable>
            </View>
          )}
        </>
      ) : privateEvent ? (
        /* Private / invite-only event — show minimal wall, no address/times/attendees */
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: barInset }} showsVerticalScrollIndicator={false}>
          <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
            <Pressable style={styles.headerBtn} onPress={() => returnToPreviousScreen('/(tabs)/events')} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('common.goBack')}>
              <ArrowLeft size={22} color={color.ink} />
            </Pressable>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {privateEvent.title ?? tr('events.privateEvent')}
            </Text>
            <View style={styles.headerRight} />
          </View>
          {typeof shareToken === 'string' && shareToken.length >= 8 ? <SharedEventLinkPreview token={shareToken} /> : null}<PrivateEventCard
            event={privateEvent}
            onRequestSent={() => setHasPendingRequest(true)}
          />
        </ScrollView>
      ) : event && (event.state === 'cancelled' || event.state === 'archived') ? (
        <>
          <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
            <Pressable style={styles.headerBtn} onPress={() => returnToPreviousScreen('/(tabs)/events')} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('common.goBack')}>
              <ArrowLeft size={22} color={color.ink} />
            </Pressable>
            <Text style={styles.headerTitle} numberOfLines={1}>{event.title ?? tr('events.event2')}</Text>
            <View style={styles.headerRight} />
          </View>
          <View style={styles.center}>
            <Text style={styles.errorText}>{tr('events.thisEventNoLongerAvailable')}</Text>
            <Pressable onPress={() => returnToPreviousScreen('/(tabs)/events')} style={styles.retryBtn}>
              <Text style={styles.retryText}>{tr('common.goBack')}</Text>
            </Pressable>
          </View>
        </>
      ) : event ? (
        <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingBottom: barInset }} onScroll={navBarScrollHandler} scrollEventThrottle={16}>
          {/* Header scrolls with event content */}
          <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
            <Pressable style={styles.headerBtn} onPress={() => returnToPreviousScreen('/(tabs)/events')} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('common.goBack')}>
              <ArrowLeft size={22} color={color.ink} />
            </Pressable>
            <Text style={styles.headerTitle} numberOfLines={1}>{event?.title ?? tr('events.event2')}</Text>
            <View style={styles.headerRight}>
              {event && (
                <StampButton
                  entityType="event"
                  entityId={event.id}
                  initialCount={0}
                  initialIsStamped={false}
                  iconSize={20}
                />
              )}
              {event && !isHost && (
                <Pressable style={styles.headerBtn} onPress={handleSaveToggle} disabled={saveLoading || loading} hitSlop={8}
                  accessibilityRole="button" accessibilityLabel={saveLabel} accessibilityState={{ busy: saveLoading }}>
                  {saveLoading
                    ? <ActivityIndicator size="small" color={color.mute} />
                    : isSaved === null
                      ? <Text style={styles.entryBtnText}>{tr('common.retry')}</Text>
                    : isSaved
                      ? <BookmarkCheck size={20} color={color.signal} />
                      : <Bookmark size={20} color={color.mute} />}
                </Pressable>
              )}
              {event && (
                <Pressable
                  style={styles.headerBtn}
                  onPress={handleShare}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={tr('events.shareThisEvent')}
                >
                  <PortavaShareIcon size={20} color={color.mute} />
                </Pressable>
              )}
              {isHost ? (
                <Pressable style={styles.headerBtn} accessibilityRole="button" accessibilityLabel={tr('events.openHostDashboard')} onPress={() => setShowDashboard(true)} hitSlop={8}>
                  <Settings size={20} color={color.ink} />
                </Pressable>
              ) : event ? (
                <Pressable style={styles.headerBtn} accessibilityRole="button" accessibilityLabel={tr('events.eventOptions')} onPress={handleOverflow} hitSlop={8}>
                  <MoreVertical size={20} color={color.mute} />
                </Pressable>
              ) : null}
            </View>
          </View>
          {/* Cover photo / video */}
          {event.coverUrl && event.coverMediaType === 'video' ? (
            <>
              <SharedVideoPlayer
                uri={event.coverUrl}
                autoplay={false}
                muted
                style={styles.cover}
              />
              <View style={styles.promoVideoBadge}>
                <Text style={styles.promoVideoText}>{tr('events.promotionalVideo')}</Text>
              </View>
            </>
          ) : (
            <View style={styles.cover}>
              {/* Base layer: original cover or placeholder */}
              {event.coverUrl ? (
                <CachedImage source={{ uri: event.coverUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" />
              ) : (
                (() => {
                  // Category-keyed fallback so the hero is never blank grey.
                  const resolved = resolveHeaderImage([], {
                    entityType: 'event',
                    category: event.category ?? undefined,
                    fallbackUrlFor: fallbackUriFor,
                  });
                  return resolved?.url ? (
                    <>
                      <Image source={{ uri: resolved.url }} style={StyleSheet.absoluteFill} resizeMode="cover" />
                      <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(17,17,15,0.3)' }]} />
                    </>
                  ) : (
                    <View style={[StyleSheet.absoluteFill, styles.coverPlaceholder]}>
                      <CalendarClock size={48} color={color.faint} />
                    </View>
                  );
                })()
              )}
              {/* AI cover crossfade layer — fades in when generated_visuals row transitions to ready */}
              {localAiCoverUrl && (
                <Animated.Image
                  source={{ uri: localAiCoverUrl }}
                  style={[StyleSheet.absoluteFill, { opacity: aiCoverOpacity }]}
                  resizeMode="cover"
                />
              )}
              {/* AI-generated representation disclosure */}
              {localAiCoverUrl && (
                <AiRepresentationLabel style={styles.aiCoverLabel} testID="event-detail-ai-label" />
              )}
            </View>
          )}

          <View style={styles.body}>
            {/* State badge */}
            {stateBadge && (
              <View style={[styles.stateBadge, { backgroundColor: stateBadge.bg }]}>
                <Text style={[styles.stateBadgeText, { color: stateBadge.fg }]}>{stateBadge.label}</Text>
              </View>
            )}
            {postponed && <Text style={styles.meta}>{tr('events.theHostPostponedEventDateBelowMay')}</Text>}

            {/* Title */}
            <Text style={styles.title}>{event.title}</Text>

            {/* Category */}
            {event.category ? (
              <View style={styles.metaRow}>
                <Star size={14} color={color.mute} />
                <Text style={styles.meta}>{categoryLabel(event.category)}</Text>
              </View>
            ) : null}

            {/* Dates */}
            <View style={styles.metaRow}>
              <CalendarClock size={14} color={color.mute} />
              <Text style={styles.meta}>{eventWhen(event.startsAt, event.timezone)}</Text>
            </View>
            {event.endsAt && (
              <View style={styles.metaRow}>
                <Clock size={14} color={color.mute} />
                <Text style={styles.meta}>{tr('events.ends2', { relDateTime: eventWhen(event.endsAt, event.timezone, false) })}</Text>
              </View>
            )}

            {/* Location row — tappable to open map */}
            {event.locationName && (
              <Pressable
                style={styles.metaRow}
                onPress={() => openMap(event.locationName, event.locationLat, event.locationLng, event.city)}
              >
                <MapPin size={14} color={color.signal} />
                <Text style={[styles.meta, { color: color.signal }]}>
                  {formatEventLocationLine(event.locationName, event.city)}
                </Text>
              </Pressable>
            )}

            {/* Map tile — native deep link with platform fallback */}
            {hasMapLocation && (
              <Pressable
                style={styles.mapTile}
                onPress={() => openMap(event.locationName, event.locationLat, event.locationLng, event.city)}
                accessibilityRole="button"
                accessibilityLabel={tr('events.openLocationInMaps')}
              >
                <View style={styles.mapTileInner}>
                  <Map size={22} color={color.signal} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.mapTileTitle}>
                      {event.locationName ?? ltrText(`${event.locationLat?.toFixed(4)}, ${event.locationLng?.toFixed(4)}`)}
                    </Text>
                    {event.city && <Text style={styles.mapTileCity}>{event.city}</Text>}
                  </View>
                  <Compass size={16} color={color.mute} />
                </View>
                {!event.showExactLocation && !event.isHost && event.myRsvp !== 'going' && (
                  <View style={styles.mapTilePrivate}>
                    <Lock size={11} color={color.mute} />
                    <Text style={styles.mapTilePrivateText}>{tr('events.exactLocationShownAfterRsvp')}</Text>
                  </View>
                )}
              </Pressable>
            )}

            {/* Capacity */}
            <View style={styles.metaRow}>
              <Users size={14} color={color.mute} />
              <Text style={styles.meta}>
                {[tr('events.goingCount', { count: event.counts?.going ?? 0 }), event.maxAttendees ? tr('events.maxCount', { max: event.maxAttendees }) : '', (event.waitlistCount ?? 0) > 0 ? tr('events.waitlistedCount', { count: event.waitlistCount }) : ''].filter(Boolean).join(' · ')
}
              </Text>
            </View>

            {/* Eligibility gate notice */}
            {eligibilityBlock && (
              <View style={styles.eligibilityBlock}>
                <Shield size={15} color="#B45309" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.eligibilityTitle}>{tr('events.youCantJoinEvent')}</Text>
                  <Text style={styles.eligibilityDesc}>{eligibilityBlock}</Text>
                </View>
              </View>
            )}

            {/* Eligibility requirements box */}
            {(event.trustScoreMin || event.ageMin || event.ageMax || event.verifiedOnly || (event.priceType === 'external' && event.priceUrl)) && (
              <View style={styles.gateBox}>
                <Text style={styles.gateBoxTitle}>{tr('events.requirements')}</Text>
                {event.verifiedOnly && (
                  <View style={styles.gateRow}>
                    <Shield size={13} color="#7C3AED" />
                    <Text style={styles.gateText}>{tr('events.verifiedIdentityRequired')}</Text>
                  </View>
                )}
                {event.trustScoreMin ? (
                  <View style={styles.gateRow}>
                    <Star size={13} color="#D97706" />
                    <Text style={styles.gateText}>{tr('events.trustScore', { trustScoreMin: event.trustScoreMin })}</Text>
                  </View>
                ) : null}
                {(event.ageMin || event.ageMax) && (
                  <View style={styles.gateRow}>
                    <Check size={13} color="#059669" />
                    <Text style={styles.gateText}>
                      {agesText(event.ageMin, event.ageMax)

}
                    </Text>
                  </View>
                )}
                {event.priceType === 'external' && event.priceUrl && (
                  <View style={styles.gateRow}>
                    <Link size={13} color="#2563EB" />
                    <Text style={[styles.gateText, { color: '#2563EB' }]}>{tr('events.externalTicketingRequired')}</Text>
                  </View>
                )}
              </View>
            )}

            {/* Live voice room entry (visible only inside the event context) */}
            <EventVoiceRoomCard eventId={event.id} viewerId={userId} /><EventCheckInCard event={event} viewerId={userId} onCheckedIn={refreshLoad} />

            {/* Host */}
            {event.host && (
              <Pressable accessibilityRole={event.host?.handle ? "button" : "text"} disabled={!event.host?.handle}
                style={styles.hostRow}
                onPress={event.host!.handle ? () => router.push(`/u/${encodeURIComponent(event.host!.handle!)}` as any) : undefined}
              >
                <Avatar uri={event.host.avatarUrl ?? ''} user={event.host} size={36} />
                <View>
                  <Text style={styles.hostLabel}>{tr('events.hostedBy2')}</Text>
                  <Text style={styles.hostName}>{primaryIdentityText({ displayName: event.host.displayName, handle: event.host.handle })}</Text>
                </View>
              </Pressable>
            )}

            {/* Attendee strip */}
            {(event.goingAttendees?.length ?? 0) > 0 && (
              <View style={styles.attendeeRow}>
                {(event.goingAttendees ?? []).slice(0, 5).map((a) => (
                  <View key={a.id} style={styles.avatarOverlap}>
                    <UserAvatarButton userId={a.id} handle={a.handle} avatarUrl={a.avatarUrl} size={32} />
                  </View>
                ))}
                {(event.counts?.going ?? 0) > 5 && (
                  <View style={[styles.avatarOverlap, styles.avatarMore]}>
                    <Text style={styles.avatarMoreText}>{ltrText(`+${(event.counts?.going ?? 0) - 5}`)}</Text>
                  </View>
                )}
              </View>
            )}

            {/* Waitlist position banner */}
            {event.myWaitlistPosition != null && (
              <View style={styles.waitlistBanner}>
                <Clock size={14} color="#2563EB" />
                <Text style={styles.waitlistText}>
                  {offerDeadline !== null ? tr('events.waitlistedQueueOfferExpires', { myWaitlistPosition: event.myWaitlistPosition, time: formatTime(offerDeadline, { hour: '2-digit', minute: '2-digit' }) }) : tr('events.waitlistedInQueue', { myWaitlistPosition: event.myWaitlistPosition })


}
                </Text>
              </View>
            )}

            {/* Venue info — FSQ-enriched phone/website/hours when coordinates
                available; falls back to event description text only. */}
            <PlaceInfoSection
              description={event.description}
              phone={venueInfo?.phone}
              website={venueInfo?.website}
              openingHours={venueInfo?.openingHours}
            />

            {/* "See destination" — shown when the event is linked to a canonical
                place; taps through to the Living Destination Page. */}
            {canonicalEventPlace ? (
              <Pressable
                style={styles.seeDestinationRow}
                onPress={() => router.push(`/place/${(event as any).canonicalPlaceId}` as any)}
                accessibilityRole="link"
                accessibilityLabel={tr('events.seeDestinationPage', { name: canonicalEventPlace.name })}
              >
                <MapPin size={14} color={color.signal} />
                <Text style={styles.seeDestinationText}>
                  {tr('events.seeDestination', { name: canonicalEventPlace.name })}
                </Text>
              </Pressable>
            ) : null}

            {/* Safety notes */}
            {(event as any).safetyNotes ? (
              <View style={styles.safetyBox}>
                <View style={styles.safetyHeader}>
                  <Shield size={14} color="#7C3AED" />
                  <Text style={styles.safetyTitle}>{tr('events.safetyNotes')}</Text>
                </View>
                <Text style={styles.safetyText}>{(event as any).safetyNotes}</Text>
              </View>
            ) : null}

            {/* Ticket link */}
            {event.priceType === 'external' && event.priceUrl ? (
              <Pressable
                style={styles.ticketBtn}
                onPress={async () => {
                  // REV-020: only an https link is handed to the OS. A stored link with any
                  // other scheme (javascript:, intent:, http:) is never opened.
                  const url = openableTicketLink(event.priceUrl);
                  if (!url) { Alert.alert(tr('events.ticketLink'), tr('events.thisTicketLinkCannotOpenedAskHost')); return; }
                  const supported = await Linking.canOpenURL(url).catch(() => false);
                  if (supported) {
                    Linking.openURL(url).catch(() =>
                      Alert.alert(tr('events.couldNotOpenLink'), tr('events.copyUrlOpenBrowser')),
                    );
                  } else {
                    Alert.alert(tr('events.ticketLink'), url);
                  }
                }}
              >
                <Link size={14} color="#2563EB" />
                <Text style={styles.ticketBtnText}>{tr('events.getTickets')}</Text>
              </Pressable>
            ) : (
              <View style={styles.freeTag}>
                <Check size={12} color="#16A34A" />
                <Text style={styles.freeTagText}>{tr('events.freeEvent')}</Text>
              </View>
            )}

            {/* Entry points row: Chat · Reminders · Add to trip · Map */}
            <View style={styles.entryRow}>
              {event.chatEnabled && (
                <Pressable style={styles.entryBtn} onPress={handleJoinChat}>
                  <MessageSquare size={16} color={color.signal} />
                  <Text style={[styles.entryBtnText, { flexShrink: 1 }]}>{tr('events.eventChat')}</Text>
                </Pressable>
              )}
              {/* Reminders */}
              <Pressable
                style={[styles.entryBtn, reminder && { borderColor: '#16A34A' }]}
                onPress={handleReminderPress}
                disabled={reminderBusy}
              >
                {reminderBusy
                  ? <ActivityIndicator size="small" color={color.signal} />
                  : <Bell size={16} color={reminder ? '#16A34A' : color.signal} />}
                <Text style={[styles.entryBtnText, reminder && { color: '#16A34A' }, { flexShrink: 1 }]}>
                  {reminder ? tr('events.reminderSet') : tr('events.reminders')}
                </Text>
              </Pressable>
              {/* Add to trip / Add to Itinerary */}
              {tripIdParam ? (
                <Pressable
                  style={[styles.entryBtn, addedToTrip && { borderColor: '#16A34A' }]}
                  onPress={handleAddToItinerary}
                  disabled={addingToTrip || addedToTrip}
                >
                  {addingToTrip
                    ? <ActivityIndicator size="small" color={color.signal} />
                    : addedToTrip
                      ? <Check size={16} color="#16A34A" />
                      : <Briefcase size={16} color={color.signal} />}
                  <Text style={[styles.entryBtnText, addedToTrip && { color: '#16A34A' }, { flexShrink: 1 }]}>
                    {addedToTrip ? tr('events.added') : tr('events.addToItinerary')}
                  </Text>
                </Pressable>
              ) : (
                <Pressable
                  style={styles.entryBtn}
                  onPress={() => router.push({ pathname: '/trips', params: { addEventId: event.id, ...(evidence ? { menuResponse: evidence } : {}) } } as any)}
                >
                  <Briefcase size={16} color={color.signal} />
                  <Text style={[styles.entryBtnText, { flexShrink: 1 }]}>{tr('events.addToTrip')}</Text>
                </Pressable>
              )}
              {evidence && (
                <Pressable
                  style={styles.entryBtn}
                  accessibilityRole="button"
                  disabled={hiding}
                  accessibilityState={{ busy: hiding, disabled: hiding }}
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
                    else Alert.alert(tr('events.couldNotHideEvent'), tr('events.refreshEventListTryAgain'));
                  }}
                >
                  <Text style={styles.entryBtnText}>{hiding ? tr('events.hidingSuggestion') : tr('events.hideFromMySuggestions')}</Text>
                </Pressable>
              )}
              {/* Map — open native maps */}
              {hasMapLocation && (
                <Pressable
                  style={styles.entryBtn}
                  onPress={() => openMap(event.locationName, event.locationLat, event.locationLng, event.city)}
                >
                  <Compass size={16} color={color.signal} />
                  <Text style={styles.entryBtnText}>{tr('events.directions')}</Text>
                </Pressable>
              )}
            </View>

            {/* Find a Travel Buddy — inline preview section */}
            {shouldShowRentBuddyCta(event, rentBuddyEnabled, buddyCityAvailable) && (
              <View style={styles.findBuddySection}>
                {/* Header — tapping navigates to the full search screen */}
                <Pressable
                  ref={buddyCta} accessibilityRole="button" testID="find-buddy-cta"
                  style={({ pressed }) => [styles.findBuddyCta, pressed && { opacity: 0.8 }]}
                  onPress={() => {
                    const url = buildRentBuddyCtaUrl(event);
                    if (!url) return;
                    router.push(url as any);
                  }}
                >
                  <View style={styles.findBuddyIcon}>
                    <Users size={18} color="#0369A1" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.findBuddyTitle}>{tr('events.findABuddy')}</Text>
                    <Text style={styles.findBuddySub}>{tr('events.connectLocalBuddy', { city: event.city ?? '' })}</Text>
                  </View>
                  <ChevronDown size={14} color="#0369A1" style={{ transform: [{ rotate: isRTL() ? '90deg' : '-90deg' }] }} />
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
                      {/* See all — navigates to full search screen */}
                      <Pressable
                        testID="see-all-buddies"
                        style={({ pressed }) => [styles.seeAllBuddies, pressed && { opacity: 0.7 }]}
                        onPress={() => {
                          const url = buildRentBuddyCtaUrl(event);
                          if (!url) return;
                          router.push(url as any);
                        }}
                      >
                        <Text style={styles.seeAllBuddiesText}>{tr('events.seeAllBuddiesIn', { city: event.city ?? '' })}</Text>
                        <ChevronDown size={13} color="#0369A1" style={{ transform: [{ rotate: isRTL() ? '90deg' : '-90deg' }] }} />
                      </Pressable>
                    </>
                  ) : null}
                </MenuFocusList>
              </View>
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
              <EventPassportShareCard eventId={event.id} />
            )}

            {/* Report link */}
            {!isHost && (
              <Pressable style={styles.reportLink} onPress={handleReport}>
                <Flag size={13} color={color.faint} />
                <Text style={styles.reportLinkText}>{tr('events.reportThisEvent')}</Text>
              </Pressable>
            )}

            {/* Reviews — shown once event is completed (including past events whose
                stored state hasn't been swept to 'completed' server-side yet) */}
            {displayState === 'completed' && (
              <ReviewsSection
                entityType="event"
                entityId={event.id}
                entityName={event.title}
                canReview={!!userId && event.myRsvp === 'going'}
              />
            )}
          </View>
        </FormScrollView>
      ) : null}

      {/* RSVP / action bar */}
      {event && !isBanned && !loading && (
        <View style={[styles.actionBar, { paddingBottom: insets.bottom + space.md }]} onLayout={onBarLayout}>
          {displayState === 'completed' ? (
            /* ① Ended — show no actions; reviews are shown in the scroll body */
            <View style={styles.cancelledNote}>
              <Text style={styles.cancelledText}>{tr('events.thisEventHasEnded')}</Text>
            </View>
          ) : event.state === 'cancelled' || event.state === 'archived' ? (
            /* ② Cancelled / archived */
            <View style={styles.cancelledNote}>
              <Text style={styles.cancelledText}>{event.state === 'cancelled' ? tr('events.thisEventWasCancelled') : tr('events.thisEventWasArchived')}</Text>
            </View>
          ) : seatUnconfirmed ? (
            /* No seat action until a fresh read decides. */
            <View style={styles.cancelledNote}>
              <Text style={styles.cancelledText} accessibilityRole="alert" accessibilityLiveRegion="polite">{tr('events.checkingRsvpWaitlistStatus')}</Text>
            </View>
          ) : eligibilityBlock ? (
            /* ③ Eligibility gate */
            <View style={styles.blockedRow}>
              <Shield size={15} color="#B45309" />
              <Text style={styles.blockedText} numberOfLines={2}>{eligibilityBlock}</Text>
            </View>
          ) : isHost ? (
            /* ③b Owner — RSVP is meaningless for the host; open the same
               Host Dashboard the Settings icon opens, instead of showing RSVP. */
            <Pressable style={styles.rsvpBtn} onPress={() => setShowDashboard(true)}>
              <Text style={styles.rsvpBtnText}>{tr('events.manageEvent')}</Text>
            </Pressable>
          ) : event.rsvpClosed && !event.myRsvp ? (
            /* ④ RSVPs closed — already RSVP'd viewers still see their status above */
            <View style={styles.cancelledNote}>
              <Text style={styles.cancelledText}>{tr('events.rsvpsClosedEvent')}</Text>
            </View>
          ) : event.myRsvp ? (
            /* ⑤ Already RSVP'd — show current status + change dropdown */
            <View style={styles.rsvpRow}>
              <Pressable
                style={styles.rsvpCurrentBtn}
                ref={rsvpFocus.opener}
                accessibilityRole="button"
                accessibilityLabel={tr('events.changeRsvp', { label: RSVP_OPTIONS.find(o => o.key === event.myRsvp)?.label ?? tr('events.going3') })}
                accessibilityState={{ expanded: showRsvpMenu, busy: rsvpLoading }}
                onPress={() => setShowRsvpMenu(true)}
                disabled={rsvpLoading}
              >
                <Text style={styles.rsvpCurrentText}>
                  {RSVP_OPTIONS.find((o) => o.key === event.myRsvp)?.label ?? tr('events.going3')}{' '}
                  {RSVP_OPTIONS.find((o) => o.key === event.myRsvp)?.emoji}
                </Text>
                <ChevronDown size={14} color={color.ink} />
              </Pressable>
              {event.chatThreadId && event.chatEnabled && (
                <Pressable style={styles.chatBtn} accessibilityRole="button" accessibilityLabel={tr('events.openEventChat')} onPress={handleJoinChat}>
                  <MessageSquare size={18} color={color.ink} />
                </Pressable>
              )}
            </View>
          ) : event.visibility === 'invite_only' && hasPendingRequest ? (
            /* ⑤ Invite-only — request sent, waiting */
            <View style={styles.requestSentRow}>
              <Check size={15} color="#059669" />
              <Text style={styles.requestSentText}>{tr('events.requestSentWaitingHostApproval')}</Text>
            </View>
          ) : event.visibility === 'invite_only' ? (
            /* ⑥ Invite-only — no request yet */
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr('events.requestToJoin2')}
              accessibilityState={{ busy: Boolean(rsvpLoading) }}
              style={styles.rsvpBtn} onPress={handleSendRequest} disabled={rsvpLoading}>
              {rsvpLoading
                ? <ActivityIndicator color={color.onInk} />
                : <Text style={styles.rsvpBtnText}>{tr('events.requestToJoin2')}</Text>}
            </Pressable>
          ) : waitlistUiState === 'offer_pending' ? (
            /* ⑦ Waitlist offer active — user must accept before expiry */
            <View style={styles.offerRow}>
              <Pressable style={styles.rsvpBtn} onPress={handleAcceptOffer} disabled={rsvpLoading}
                accessibilityRole="button" accessibilityLabel={tr('events.acceptSpotOffer')} accessibilityState={{ disabled: rsvpLoading, busy: rsvpLoading }}>
                {rsvpLoading
                  ? <ActivityIndicator color={color.onInk} />
                  : <Text style={styles.rsvpBtnText}>{tr('events.acceptSpotOffer')}</Text>}
              </Pressable>
              <Pressable style={styles.leaveWaitlistBtn} onPress={handleLeaveWaitlist} disabled={rsvpLoading}
                accessibilityRole="button" accessibilityLabel={tr('events.leaveWaitlist')} accessibilityState={{ disabled: rsvpLoading }}>
                <Text style={styles.leaveWaitlistText}>{tr('events.leaveWaitlist')}</Text>
              </Pressable>
            </View>
          ) : waitlistUiState === 'offer_expired' ? (
            /* ⑧ Offer window passed — stay on waitlist or leave */
            <View style={styles.offerRow}>
              <View style={[styles.cancelledNote, { flex: 1 }]}>
                <Text style={styles.cancelledText}>{tr('events.yourSpotOfferExpired')}</Text>
              </View>
              <Pressable style={styles.leaveWaitlistBtn} onPress={handleLeaveWaitlist} disabled={rsvpLoading}
                accessibilityRole="button" accessibilityLabel={tr('events.leaveWaitlist')} accessibilityState={{ disabled: rsvpLoading }}>
                <Text style={styles.leaveWaitlistText}>{tr('events.leaveWaitlist')}</Text>
              </Pressable>
            </View>
          ) : waitlistUiState === 'on_waitlist' ? (
            /* ⑨ On waitlist, no offer yet */
            <Pressable style={styles.leaveWaitlistBtn} onPress={handleLeaveWaitlist} disabled={rsvpLoading}
              accessibilityRole="button" accessibilityLabel={tr('events.leaveWaitlist')} accessibilityState={{ disabled: rsvpLoading }}>
              <Text style={styles.leaveWaitlistText}>{tr('events.leaveWaitlist')}</Text>
            </Pressable>
          ) : attendeeActions.canJoinWaitlist && event.waitlistEnabled ? (
            /* ⑩ Full + waitlist enabled — join waitlist */
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr('events.joinWaitlist')}
              accessibilityState={{ busy: Boolean(rsvpLoading) }}
              style={styles.waitlistBtn} onPress={handleJoinWaitlist} disabled={rsvpLoading}>
              {rsvpLoading
                ? <ActivityIndicator color="#fff" />
                : <Text style={styles.waitlistBtnText}>{tr('events.joinWaitlist')}</Text>}
            </Pressable>
          ) : ['full', 'waitlist'].includes(event.state) && !event.waitlistEnabled ? (
            /* ⑪ Full, no waitlist */
            <View style={styles.cancelledNote}>
              <Text style={styles.cancelledText}>{tr('events.thisEventFullNoWaitlistAvailable')}</Text>
            </View>
          ) : attendeeActions.canRsvp ? (
            /* ⑫ Open/started and not banned — RSVP picker */
            <Pressable
              style={styles.rsvpBtn}
              ref={rsvpFocus.opener}
              accessibilityRole="button" accessibilityLabel={tr('events.rsvp')}
              accessibilityState={{ expanded: showRsvpMenu, busy: rsvpLoading }}
              onPress={() => setShowRsvpMenu(true)}
              disabled={rsvpLoading}
            >
              {rsvpLoading
                ? <ActivityIndicator color={color.onInk} />
                : <Text style={styles.rsvpBtnText}>{tr('events.rsvp')}</Text>}
            </Pressable>
          ) : null}
        </View>
      )}

      {/* RSVP dropdown menu */}
      <Modal visible={showRsvpMenu && !!event} transparent animationType="none"
        onRequestClose={dismissRsvpMenu} onDismiss={rsvpFocus.onDismiss}>
        <View style={styles.rsvpMenuOverlay} accessibilityViewIsModal onAccessibilityEscape={dismissRsvpMenu}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button"
            accessibilityLabel={tr('events.closeRsvpMenu')} onPress={dismissRsvpMenu} />
          {event && <View style={[styles.rsvpMenu, { bottom: insets.bottom + 80 }]}>
            {RSVP_OPTIONS.filter((o) => !postponed && (event.rsvpOptions ?? []).includes(o.key)).map((o) => (
              <Pressable
                key={o.key}
                style={[styles.rsvpMenuItem, event.myRsvp === o.key && styles.rsvpMenuItemActive]}
                accessibilityRole="button" accessibilityLabel={o.label}
                accessibilityState={{ selected: event.myRsvp === o.key }}
                disabled={rsvpLoading}
                onPress={() => handleRsvpWithMenu(o.key)}
              >
                <Text style={styles.rsvpMenuItemText}>{o.emoji} {o.label}</Text>
              </Pressable>
            ))}
            {event.myRsvp && (
              <Pressable style={styles.rsvpMenuLeave} accessibilityRole="button" disabled={rsvpLoading} onPress={() => { setShowRsvpMenu(false); handleLeave(); }}>
                <Text style={styles.rsvpMenuLeaveText}>{tr('events.removeRsvp')}</Text>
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

const styles = StyleSheet.create({
  container:          { flex: 1, backgroundColor: color.paper },
  header:             { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze, backgroundColor: color.paperRaised, gap: space.sm },
  headerBtn:          { padding: 4 },
  headerTitle:        { ...t.title, color: color.ink, fontWeight: '800', flex: 1 },
  headerRight:        { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  center:             { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xxl, gap: space.md },
  errorText:          { ...t.body, color: color.mute, textAlign: 'center' },
  retryBtn:           { paddingHorizontal: space.lg, paddingVertical: space.sm, backgroundColor: color.signal, borderRadius: radius.pill },
  retryText:          { ...t.small, color: color.onInk, fontWeight: '700' },
  cover:              { width: '100%', height: 220 },
  coverPlaceholder:   { backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center' },
  aiCoverLabel:       { position: 'absolute', bottom: 8, start: 8 },
  promoVideoBadge:    { backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: space.md, paddingVertical: 4, alignSelf: 'flex-start', marginStart: space.lg, marginTop: -28, borderRadius: radius.pill, zIndex: 1 },
  promoVideoText:     { color: '#fff', fontSize: 11, fontWeight: '700' },
  body:               { padding: space.lg, gap: space.md },
  stateBadge:         { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill },
  stateBadgeText:     { fontSize: 12, fontWeight: '700' },
  title:              { ...t.title, color: color.ink, fontWeight: '800', fontSize: 22 },
  metaRow:            { flexDirection: 'row', alignItems: 'center', gap: 6 },
  meta:               { ...t.body, color: color.mute },

  seeDestinationRow:  { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: color.paperRaised, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm, borderWidth: 1, borderColor: color.haze },
  seeDestinationText: { ...t.small, color: color.signal, fontWeight: '600', flex: 1 },

  mapTile:            { borderRadius: radius.lg, overflow: 'hidden', borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  mapTileInner:       { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md },
  mapTileTitle:       { ...t.body, color: color.ink, fontWeight: '600' },
  mapTileCity:        { ...t.small, color: color.mute, marginTop: 1 },
  mapTilePrivate:     { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.md, paddingBottom: space.sm },
  mapTilePrivateText: { ...t.stamp, color: color.mute, flexShrink: 1 },

  eligibilityBlock:   { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: '#FEF3C7', borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: '#F59E0B' },
  eligibilityTitle:   { ...t.body, color: '#92400E', fontWeight: '700' },
  eligibilityDesc:    { ...t.small, color: '#92400E', marginTop: 2 },
  gateBox:            { backgroundColor: color.haze, borderRadius: radius.md, padding: space.md, gap: 6 },
  gateBoxTitle:       { ...t.small, color: color.mute, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 },
  gateRow:            { flexDirection: 'row', alignItems: 'center', gap: 6 },
  gateText:           { ...t.small, color: color.mute, fontWeight: '600', flexShrink: 1 },
  hostRow:            { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze },
  hostLabel:          { ...t.small, color: color.mute },
  hostName:           { ...t.body, color: color.ink, fontWeight: '700' },
  attendeeRow:        { flexDirection: 'row', alignItems: 'center', marginStart: 4 },
  avatarOverlap:      { marginEnd: -8 },
  avatarMore:         { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center' },
  avatarMoreText:     { ...t.stamp, color: color.mute, fontSize: 11 },
  waitlistBanner:     { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#EFF6FF', borderRadius: radius.md, padding: space.md },
  waitlistText:       { ...t.small, color: '#2563EB', flex: 1 },
  descBox:            { backgroundColor: color.paperRaised, borderRadius: radius.md, padding: space.md },
  descText:           { ...t.body, color: color.ink, lineHeight: 22 },
  safetyBox:          { backgroundColor: '#F5F3FF', borderRadius: radius.md, padding: space.md, gap: 6, borderWidth: 1, borderColor: '#DDD6FE' },
  safetyHeader:       { flexDirection: 'row', alignItems: 'center', gap: 6 },
  safetyTitle:        { ...t.body, color: '#7C3AED', fontWeight: '700' },
  safetyText:         { ...t.body, color: '#4C1D95', lineHeight: 20 },
  ticketBtn:          { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, padding: space.md, backgroundColor: '#EFF6FF', borderRadius: radius.md, borderWidth: 1, borderColor: '#BFDBFE' },
  ticketBtnText:      { ...t.body, color: '#2563EB', fontWeight: '700', flexShrink: 1 },
  freeTag:            { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  freeTagText:        { ...t.small, color: '#16A34A', fontWeight: '600' },
  reportLink:         { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'center', paddingVertical: space.sm },
  reportLinkText:     { ...t.small, color: color.faint, flexShrink: 1 },

  entryRow:           { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  entryBtn:           { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: space.md, paddingVertical: 8, backgroundColor: color.paperRaised, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  entryBtnText:       { ...t.small, color: color.signal, fontWeight: '600' },
  entryBtnDisabled:   { opacity: 0.45 },
  entryBtnTextDisabled: { color: color.faint },

  commentsRow:        { flexDirection: 'row', alignItems: 'center', gap: 8, padding: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze },
  commentsText:       { ...t.body, color: color.mute, flex: 1 },
  commentsRowDisabled: { opacity: 0.45 },
  commentsTextDisabled: { color: color.faint },

  findBuddySection:   { gap: space.sm },
  findBuddyCta:       { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#F0F9FF', borderRadius: radius.md, borderWidth: 1, borderColor: '#BAE6FD', paddingHorizontal: space.md, paddingVertical: 12 },
  findBuddyIcon:      { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, backgroundColor: '#E0F2FE', alignItems: 'center', justifyContent: 'center' },
  findBuddyTitle:     { ...t.bodyStrong, color: '#0C4A6E', fontSize: 14 },
  findBuddySub:       { ...t.small, color: '#0369A1', marginTop: 1 },
  seeAllBuddies:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: space.sm },
  seeAllBuddiesText:  { ...t.small, color: '#0369A1', fontWeight: '600', flexShrink: 1 },

  actionBar:          { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: color.paperRaised, borderTopWidth: 1, borderTopColor: color.haze, padding: space.lg, ...shadow.card },
  blockedRow:         { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#FEF3C7', borderRadius: radius.md, padding: space.md },
  blockedText:        { ...t.small, color: '#92400E', flex: 1, fontWeight: '600' },
  rsvpRow:            { flexDirection: 'row', gap: space.sm },
  rsvpBtn:            { flex: 1, paddingHorizontal: space.xs, backgroundColor: color.signal, borderRadius: radius.pill, paddingVertical: space.md, alignItems: 'center' },
  rsvpBtnText:        { ...t.body, textAlign: 'center', color: color.onInk, fontWeight: '700' },
  rsvpCurrentBtn:     { flex: 1, flexDirection: 'row', paddingHorizontal: space.xs, alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: color.paperRaised, borderRadius: radius.pill, paddingVertical: space.md, borderWidth: 1, borderColor: color.haze },
  rsvpCurrentText:    { ...t.body, color: color.ink, fontWeight: '700' },
  chatBtn:            { backgroundColor: color.haze, borderRadius: radius.pill, width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  waitlistBtn:        { flex: 1, paddingHorizontal: space.xs, backgroundColor: '#2563EB', borderRadius: radius.pill, paddingVertical: space.md, alignItems: 'center' },
  waitlistBtnText:    { ...t.body, textAlign: 'center', color: '#fff', fontWeight: '700' },
  offerRow:           { flex: 1, gap: space.sm },
  leaveWaitlistBtn:   { flex: 1, paddingHorizontal: space.xs, backgroundColor: color.paperRaised, borderRadius: radius.pill, paddingVertical: space.md, alignItems: 'center', borderWidth: 1, borderColor: color.haze },
  leaveWaitlistText:  { ...t.body, textAlign: 'center', color: color.mute, fontWeight: '600' },
  cancelledNote:      { flex: 1, alignItems: 'center', paddingVertical: space.sm },
  cancelledText:      { ...t.body, color: color.mute },
  requestSentRow:     { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#F0FDF4', borderRadius: radius.md, padding: space.md },
  requestSentText:    { ...t.small, color: '#16A34A', flex: 1, fontWeight: '600' },
  rsvpMenuOverlay:    { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 49 },
  rsvpMenu:           { position: 'absolute', left: space.lg, right: space.lg, backgroundColor: color.paperRaised, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, ...shadow.card, overflow: 'hidden', zIndex: 50 },
  rsvpMenuItem:       { padding: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  rsvpMenuItemActive: { backgroundColor: '#F0FDF4' },
  rsvpMenuItemText:   { ...t.body, color: color.ink },
  rsvpMenuLeave:      { padding: space.md },
  rsvpMenuLeaveText:  { ...t.body, color: '#DC2626', fontWeight: '600' },
});

/** Leaving does not end a read: the in-flight rule reuses its answer. */
function keepRead() {}
