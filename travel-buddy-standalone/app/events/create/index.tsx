/**
 * Create Event wizard — /events/create
 *
 * Full-screen 9-step wizard with auto-save to draft after every step.
 * Pass ?draftId=<id> to resume an existing draft (restores last incomplete step).
 *
 * Steps:
 *   1. Basics        — title, description, category
 *   2. Date & Time   — start/end datetime pickers
 *   3. Location      — place picker + city/country
 *   4. Capacity      — max attendees, join mode (open/approval/invite-only)
 *   5. Age/Trust     — min age, max age, trust score, verified-only, safety notes
 *   6. Privacy       — visibility, circle/trip context
 *   7. Tickets       — free vs external link
 *   8. Invite people — pick travellers; the invites go out once the event is
 *                       published (a draft has no event id to invite against)
 *   9. Preview       — summary + Publish / Save as draft
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { WritingAssistControl } from '../../../src/platform/input-assistance/compass/WritingAssistControl.tsx';
import { AI_WRITING_FIELD_IDS } from '../../../src/platform/input-assistance/compass/compassFields.ts';
import {
  View, Text, TextInput, Pressable, StyleSheet,
  Switch, Alert, ActivityIndicator, Image, Platform,
} from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView'; import { ltrInput } from '../../../src/i18n/direction';
import { router, useLocalSearchParams } from 'expo-router';
import { useMediaPicker } from '../../../src/hooks/useMediaPicker.ts'; import { useLeaveQuestion } from '../../../src/hooks/useLeaveQuestion.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  CalendarClock, MapPin, Settings2, Eye, FileEdit,
  Users, Lock, Clock, Shield, Ticket, UserPlus, Camera, X, Sparkles,
} from 'lucide-react-native';
import { ArrowLeft, ChevronRight, ChevronLeft } from '../../../src/components/icons/directional';
import {
  createEvent, createDraft, updateDraft, publishDraft, getDraft, inviteUserToEvent,
  type EventVisibility, type EventRsvpStatus, type EventDraft,
} from '../../../src/services/events';
import { postCompassCreateSuggestions, type CompassCreateSuggestion } from '../../../src/services/compass';
import { getMyCircles, type CircleRow } from '../../../src/services/circles';
import { listMyTrips, type TripRow } from '../../../src/services/trips';
import { searchUsers, type TravelerSearchResult } from '../../../src/services/follows';
import { uploadMedia, validateMedia } from '../../../src/services/media';
import { formatEventLocation } from '../../../src/lib/location/formatEventLocation';
import { resolvePickedPlace } from '../../../src/lib/location/applyPickedPlace'; import { showClock } from '../../../src/lib/meetupTime.ts';
import { GlobalCalendarPicker } from '../../../src/components/selectors/GlobalCalendarPicker';
import { GlobalTimePicker } from '../../../src/components/selectors/GlobalTimePicker';
import {
  composeLocalDate, splitIso, defaultEndFor, validateEventTimes,
} from '../../../src/lib/eventDateTime';
import { GlobalPlacePicker } from '../../../src/components/selectors/GlobalPlacePicker';
import { GEO_FIELD_IDS } from '../../../src/platform/input-assistance/geographic/geoFields.ts';
import { useInputAccountEpoch } from '../../../src/platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { currentDiscoveryScope } from '../../../src/services/discoveryViewerScope.ts';
import { Avatar } from '../../../src/components/ui';
import { color, space, radius, type as t, shadow, aspect, dot} from '../../../src/theme/tokens';
// Global Input Intelligence — Phase 5 (Creation). Inline, NON-BLOCKING duplicate
// detection (§20/§55) + §23 validation on the event title. Degrades to nothing
// when the (parallel-PR) endpoint is absent; never blocks or changes submit.
import { useCreationAssistance } from '../../../src/hooks/useCreationAssistance.ts'; import { useFeatureFlags } from '../../../src/context/FeatureFlagsContext'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../src/lib/errorCopy.ts';
import {
  CreationAssist,
  CREATION_FIELD_IDS, reportServedTask, eventCreationServed,
  type DuplicateCandidate,
  StructuredValueChips,
  eventFormPatch,
  type StructuredValueChip,
} from '../../../src/platform/input-assistance'; import { codeText, countryName, formatDate, formatDecimal, formatDateTime, formatTime, ltrText, asTyped, placeWithCountry, withoutMarks, tr as trText, sentenceGap } from '../../../src/i18n/index.ts'; import { agesText, categoryToShow, categoryToStore, countryToStore, nameList, placeToShow } from '../../../src/lib/tripEventWords.ts'; import { ageAndTrustProblem, capacityProblem, eventLimits } from '../../../src/lib/eventLimits.ts'; import { lettersTyped } from '../../../src/lib/signNames.ts';

// ── Date/time display helpers ─────────────────────────────────────────────────

function formatDateLabel(dateStr: string): string {
  const d = composeLocalDate(dateStr, '12:00');
  return d ? formatDate(d, { weekday: 'short', month: 'short', day: 'numeric' }) : dateStr;
}

function formatTimeLabel(timeStr: string): string {
  // An hour without a day passes through none on the phone's clock: on an old day it could be shown as another hour.
  return composeLocalDate('2000-01-01', timeStr) ? showClock(timeStr) : timeStr;
}

function todayLocalDateStr(): string {
  return splitIso(new Date().toISOString()).dateStr;
}

type Step = 'basics' | 'datetime' | 'location' | 'capacity' | 'age_trust' | 'privacy' | 'tickets' | 'invite' | 'preview';
const STEPS: Step[] = ['basics', 'datetime', 'location', 'capacity', 'age_trust', 'privacy', 'tickets', 'invite', 'preview'];
const LOCATION_ASSIST_SESSION = { surface: 'event_create' };
const STEP_LABELS: Record<Step, string> = {
  basics:    trText('events.stepBasics'),
  datetime:  trText('events.dateTime'),
  location:  trText('events.location'),
  capacity:  trText('events.stepCapacity'),
  age_trust: trText('events.ageTrust'),
  privacy:   trText('events.stepPrivacy'),
  tickets:   trText('events.stepTickets'),
  invite:    trText('events.invitePeople'),
  preview:   trText('events.preview'),
};

const VISIBILITIES: { key: EventVisibility; label: string; desc: string; icon: any }[] = [
  { key: 'public',       label: trText('common.public'),         desc: trText('events.anyoneCanDiscoverRsvp'),                  icon: Eye },
  { key: 'friends_only', label: trText('events.friendsOnly'),    desc: trText('events.onlyFriendsCanSee'),                icon: Users },
  { key: 'invite_only',  label: trText('events.inviteOnly'),     desc: trText('events.requiresApprovalJoin'),              icon: Lock },
  // Not offered until the database can store them (artifacts/api-server/src/test/db/fixtures/eventAudienceProposal.sql); the server refuses both, and the pickers below wait for them:
  // { key: 'circle', label: 'Circle members', desc: 'Only members of a selected circle can see it', icon: Users }, { key: 'trip', label: 'Trip crew', desc: 'Only crew members of a selected trip', icon: MapPin },
]; /** An older draft can hold a choice that is not offered now. It is kept as it is, never made wider, until the host chooses again. */ const canChoose = (v: EventVisibility) => VISIBILITIES.some((o) => o.key === v); const CHOOSE_AGAIN = trText('events.anEventOnlyCircleTripNotPossible');

const RSVP_OPTION_KEYS: { key: EventRsvpStatus; label: string; desc: string }[] = [
  { key: 'going',      label: trText('events.going3'),     desc: trText('events.attendeeConfirmsAttendance') },
  { key: 'maybe',      label: trText('events.maybe2'),     desc: trText('events.attendeeInterestedButNotSure') },
  { key: 'interested', label: trText('events.interested'), desc: trText('events.attendeeWantsFollowUpdates') },
  { key: 'cant_go',    label: trText('events.cantGo'),  desc: trText('events.attendeeDeclinesButStaysConnected') },
];

// (JoinMode removed — the server has no join_mode; who may join is the Privacy step's visibility. See the Capacity step.)

type WizardParams = { draftId?: string; preLocation?: string; preCircleId?: string; preTripId?: string; preTitle?: string };

export default function CreateEventScreen() {
  const params = useLocalSearchParams<WizardParams>();
  const epoch = useInputAccountEpoch();
  return <EventWizard key={JSON.stringify([epoch, params.draftId])} params={params} locationAccountEpoch={epoch} />;
}

function EventWizard({ params, locationAccountEpoch }: { params: WizardParams; locationAccountEpoch: number }) {
  const { pickMedia } = useMediaPicker();
  const insets = useSafeAreaInsets();
  const { draftId: draftIdParam, preLocation, preCircleId, preTripId, preTitle } = params;

  const [step, setStep] = useState<Step>('basics');
  const [saving, setSaving] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const draftingRef = useRef(false); // a second press can land before `drafting` disables the button, and would create a second draft
  const [error, setError] = useState<string | null>(null);
  const draft = useRef({
    id: draftIdParam, active: true, publishing: false, version: 0, saved: '',
    ready: !draftIdParam, creationUnconfirmed: false, pending: null as Promise<string | null> | null,
  });
  const currentDraft = useCallback(() => draft.current.active && currentDiscoveryScope().epoch === locationAccountEpoch, [locationAccountEpoch]);
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null); const [draftBegun, setDraftBegun] = useState(!!draftIdParam); // a draft was opened, or one may have been created
  const [locationPickerVisible, setLocationPickerVisible] = useState(false);
  const locationLifetime = useRef({ generation: 0, open: false });
  const locationGeneration = locationLifetime.current.generation;
  const locationSelectionCurrent = () => locationLifetime.current.generation === locationGeneration
    && currentDiscoveryScope().epoch === locationAccountEpoch;
  useEffect(() => {
    locationLifetime.current.open = false;
    setLocationPickerVisible(false);
    return () => {
      locationLifetime.current.generation += 1;
      locationLifetime.current.open = false;
    };
  }, [draftIdParam, locationAccountEpoch, step]);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Step 1: Basics ──────────────────────────────────────────────────────────
  const [title, setTitle] = useState(preTitle ?? '');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState(''); const storedCategory = useRef<string | null>(null); // the field shows a known category in the reader's language
  const [vibe, setVibe] = useState('');

  // ── Compass create-suggestions (category hints) ──────────────────────────────
  const [compassSuggestions, setCompassSuggestions] = useState<CompassCreateSuggestion[]>([]);
  const [dismissedSuggestions, setDismissedSuggestions] = useState<Set<string>>(new Set());
  const compassSuggestTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Step 2: Date/Time ───────────────────────────────────────────────────────
  // Date and time are collected separately (shared calendar + clock pickers,
  // no manual text entry) and composed into local-timezone Date instants.
  const [startDateStr, setStartDateStr] = useState('');
  const [startTime, setStartTime]       = useState('');
  const [endDateStr, setEndDateStr]     = useState('');
  const [endTime, setEndTime]           = useState('');
  const [dtPicker, setDtPicker] = useState<null | 'startDate' | 'startTime' | 'endDate' | 'endTime'>(null);
  const startDate = composeLocalDate(startDateStr, startTime);
  const endDate   = composeLocalDate(endDateStr, endTime);

  // ── Step 3: Location ────────────────────────────────────────────────────────
  const [locationName, setLocationName] = useState(preLocation ?? '');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState(''); const storedCountry = useMemo(() => countryToStore(country), [country]); // the field shows the reader's name for a country
  const [locationLat, setLocationLat] = useState<number | undefined>();
  const [locationLng, setLocationLng] = useState<number | undefined>();
  // Destination timezone (from the selected place, e.g. Asia/Manila for
  // Cebu) — falls back to the device timezone only until a location has
  // been picked in Step 3, so Step 2's date/time display isn't misleading.
  const [locationTimezone, setLocationTimezone] = useState<string | null>(null); const outcomeServed = useRef({ location: false, title: false }); // §45 G320: which Input fields served this event

  // §20/§55 — as the event is titled, surface likely-existing Events/Places so
  // the user can confirm the intended entity instead of creating a duplicate, plus
  // any §23 validation. NON-BLOCKING: advisory + dismissible; submit is unchanged.
  const { isEnabled: isFlagOn } = useFeatureFlags(); // G46: the structured-value flag, read the way every client gate is
  const titleAssist = useCreationAssistance({
    context: 'event_title',
    fieldId: CREATION_FIELD_IDS.eventTitle,
    text: title,
    sessionContext: { surface: 'event_create' },
    draft: { city, country: storedCountry }, // §23 G149 — the pair the server's city-country check judges
    structuredValues: isFlagOn('input_structured_values_enabled'), // §7 G46 — a date, time, length or size typed in the title is offered as a tap; OFF: no zone is sent (V-IN F6)
  });
  // §7 G46 — apply a tapped structured value to the form's own fields (never the title).
  const applyStructuredValue = useCallback((c: StructuredValueChip) => {
    const patch = eventFormPatch(c.value, { startDateStr, startTime, endDateStr, endTime });
    if (!patch) return;
    if (patch.startDateStr !== undefined) setStartDateStr(patch.startDateStr);
    if (patch.startTime !== undefined) setStartTime(patch.startTime);
    if (patch.endDateStr !== undefined) setEndDateStr(patch.endDateStr);
    if (patch.endTime !== undefined) setEndTime(patch.endTime);
    if (patch.maxAttendees !== undefined) setMaxAttendees(patch.maxAttendees);
    outcomeServed.current.title = true; scheduleSave();
  }, [startDateStr, startTime, endDateStr, endTime]); // eslint-disable-line react-hooks/exhaustive-deps
  const handlePickExistingEvent = useCallback((c: DuplicateCandidate) => {
    // §55 "user confirms intended entity" — route to the existing record to
    // verify. The in-progress draft is preserved; this never blocks creation.
    if (c.route) router.push(c.route as any);
  }, []);

  // ── Step 4: Capacity ────────────────────────────────────────────────────────
  const [maxAttendees, setMaxAttendees] = useState('');
  // No join-mode state: POST/PATCH /events strip `joinMode`, and approval is enforced only for visibility 'invite_only' (events.ts RSVP gate).
  const [waitlistEnabled, setWaitlistEnabled] = useState(true);
  const [chatEnabled, setChatEnabled] = useState(true);
  const [rsvpOptions, setRsvpOptions] = useState<EventRsvpStatus[]>(['going', 'maybe', 'interested', 'cant_go']);

  // ── Step 5: Age/Trust ───────────────────────────────────────────────────────
  const [ageMin, setAgeMin] = useState('');
  const [ageMax, setAgeMax] = useState('');
  const [trustScoreMin, setTrustScoreMin] = useState('');
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [safetyNotes, setSafetyNotes] = useState('');

  // ── Step 6: Privacy ─────────────────────────────────────────────────────────
  const [visibility, setVisibility] = useState<EventVisibility>('public');
  const [circleId, setCircleId] = useState<string | undefined>(preCircleId);
  const [tripId, setTripId] = useState<string | undefined>(preTripId);
  const [circles, setCircles] = useState<CircleRow[]>([]);
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [circlesLoading, setCirclesLoading] = useState(false);
  const [tripsLoading, setTripsLoading] = useState(false); const [tripsUnread, setTripsUnread] = useState(false); const [tripsAsked, askTripsAgain] = useState(0);
  // Show cover to non-members — only relevant for non-public events.
  // Auto-set to true when visibility is public; user controls it for private.
  const [showHeaderPublicly, setShowHeaderPublicly] = useState(false);

  // ── Step 7: Tickets ─────────────────────────────────────────────────────────
  const [priceType, setPriceType] = useState<'free' | 'external'>('free');
  const [priceUrl, setPriceUrl] = useState('');

  // ── Cover photo ─────────────────────────────────────────────────────────────
  const [coverUri, setCoverUri] = useState<string | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [coverUploading, setCoverUploading] = useState(false);

  // ── Step 8: Invite ──────────────────────────────────────────────────────────
  const [inviteQuery, setInviteQuery] = useState('');
  const [inviteResults, setInviteResults] = useState<TravelerSearchResult[]>([]);
  const [inviteSearching, setInviteSearching] = useState(false); const [inviteOutcome, setInviteOutcome] = useState<'idle' | 'ok' | 'failed'>('idle'); const inviteSeqRef = useRef(0); // census-discovery §106 (tm-people): what the latest invite search came to; its generation
  // Travellers picked on this step. POST /events/:id/invite checks the caller
  // against `events`, and a wizard draft lives in `event_drafts`, so an invite
  // sent before publish always answered 403. They are sent after publish.
  const [invitees, setInvitees] = useState<TravelerSearchResult[]>([]);
  const invitedIds = new Set(invitees.map((u) => u.id));
  const inviteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stepIndex = STEPS.indexOf(step);
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === STEPS.length - 1;

  // ── Compass category hints — debounced on title change ───────────────────────
  useEffect(() => {
    if (compassSuggestTimer.current) clearTimeout(compassSuggestTimer.current);
    if (lettersTyped(title) < 3) { setCompassSuggestions([]); return; }
    compassSuggestTimer.current = setTimeout(() => {
      postCompassCreateSuggestions({ type: 'event', titleDraft: title.trim() })
        .then((res) => {
          if (res.ok && res.suggestions) {
            setCompassSuggestions(res.suggestions);
            setDismissedSuggestions(new Set());
          }
        })
        .catch(() => {});
    }, 600);
    return () => {
      if (compassSuggestTimer.current) clearTimeout(compassSuggestTimer.current);
    };
  }, [title]);

  const applyDraft = useCallback((d: EventDraft) => {
    draft.current.ready = true;
    if (d.title) setTitle(d.title);
    if (d.description) setDescription(d.description);
    if (d.category) { storedCategory.current = d.category; setCategory(categoryToShow(d.category)); }
    if (d.vibe) setVibe(d.vibe);
    if (d.startsAt) {
      const p = splitIso(d.startsAt);
      setStartDateStr(p.dateStr); setStartTime(p.timeStr);
    }
    if (d.endsAt) {
      const p = splitIso(d.endsAt);
      setEndDateStr(p.dateStr); setEndTime(p.timeStr);
    }
    if (d.locationName) setLocationName(d.locationName);
    if (d.locationLat != null) setLocationLat(d.locationLat);
    if (d.locationLng != null) setLocationLng(d.locationLng);
    if (d.timezone) setLocationTimezone(d.timezone);
    if (d.city) setCity(d.city);
    if (d.country) setCountry(countryName(d.country));
    if (d.maxAttendees != null) setMaxAttendees(String(d.maxAttendees));
    if (d.rsvpOptions?.length) setRsvpOptions(d.rsvpOptions);
    if (d.ageMin != null) setAgeMin(String(d.ageMin));
    if (d.ageMax != null) setAgeMax(String(d.ageMax));
    if (d.trustScoreMin != null) setTrustScoreMin(asTyped(d.trustScoreMin, 2));
    if (d.verifiedOnly != null) setVerifiedOnly(d.verifiedOnly);
    if (d.safetyNotes) setSafetyNotes(d.safetyNotes);
    if (d.visibility) setVisibility(d.visibility);
    if (d.circleId) setCircleId(d.circleId);
    if (d.tripId) setTripId(d.tripId);
    if (d.showHeaderPublicly != null) setShowHeaderPublicly(d.showHeaderPublicly);
    setChatEnabled(d.chatEnabled);
    setWaitlistEnabled(d.waitlistEnabled);
    if (d.priceType) setPriceType(d.priceType);
    if (d.priceUrl) setPriceUrl(d.priceUrl);
    if (d.coverUrl) { setCoverUrl(d.coverUrl); setCoverUri(d.coverUrl); }
    // Restore the last incomplete step across all 9 steps.
    // Walk forward through the step sequence and stop at the first gap.
    // Step 1 — basics: title is required
    if (!d.title) { setStep('basics'); return; }
    // Step 2 — datetime: start date required
    if (!d.startsAt) { setStep('datetime'); return; }
    // Step 3 — location: locationName required
    if (!d.locationName) { setStep('location'); return; }
    // Step 4 — capacity: maxAttendees required (joinMode has a default so skip)
    if (d.maxAttendees == null) { setStep('capacity'); return; }
    // Step 5 — age/trust: considered done even if all blank (all optional)
    //   However if the field was explicitly cleared (null vs undefined) we can't
    //   tell, so we treat step 5 as always visited once capacity is set.
    // Step 6 — privacy: visibility has a default ('public') so check if it
    //   was explicitly saved to the draft (non-null).
    if (!d.visibility || !canChoose(d.visibility)) { setStep('privacy'); return; }
    // Step 7 — tickets: priceType has a default ('free'); if missing, resume here.
    if (!d.priceType) { setStep('tickets'); return; }
    // Step 8 — invite: optional step; skip to preview if already reached tickets.
    // Step 9 — preview: default landing if all prior steps are satisfied.
    setStep('preview');
  }, []);

  // ── Load draft on mount ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!draftIdParam) return;
    let active = true;
    void getDraft(draftIdParam).then(res => {
      if (!active || !currentDraft()) return;
      if (res.ok && res.data?.id === draftIdParam) applyDraft(res.data);
      else setError(trText('events.couldNotLoadDraftReopenFromMy'));
    });
    return () => { active = false; };
  }, [draftIdParam, currentDraft, applyDraft]);

  // ── Autosave ────────────────────────────────────────────────────────────────
  const latestSave = useRef<() => void>(() => {});
  useEffect(() => { latestSave.current = saveDraftSilent; });
  const cancelTimer = useCallback(() => {
    if (autosaveTimer.current !== null) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = null;
  }, []);
  useEffect(() => {
    const state = draft.current;
    state.active = true;
    return () => { state.active = false; cancelTimer(); };
  }, [cancelTimer]);
  const scheduleSave = useCallback(() => {
    cancelTimer();
    draft.current.version++;
    setDraftSavedAt(null);
    autosaveTimer.current = setTimeout(() => latestSave.current(), 2500);
  }, [cancelTimer]);

  // ── Load circles + trips when entering the Privacy step ─────────────────────
  useEffect(() => {
    if (step !== 'privacy') return;
    if (canChoose('circle') && circles.length === 0 && !circlesLoading) {
      setCirclesLoading(true);
      getMyCircles().then((c) => { setCircles(c); setCirclesLoading(false); });
    }
    if (canChoose('trip') && trips.length === 0 && !tripsLoading) {
      setTripsLoading(true); setTripsUnread(false);
      listMyTrips().then(setTrips, () => setTripsUnread(true)).finally(() => setTripsLoading(false));
    }
  }, [step, tripsAsked]);

  // ── Cover photo picker ───────────────────────────────────────────────────────
  async function handlePickCoverPhoto() {
    const assets = await pickMedia({
      title: trText('events.addCoverPhoto'),
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [16, 9],
      quality: 0.85,
    });
    if (!assets?.[0]) return;
    const asset = assets[0];
    setCoverUri(asset.uri);
    setCoverUrl(null);
    setCoverUploading(true);
    const media = {
      uri: asset.uri,
      mimeType: asset.mimeType ?? 'image/jpeg',
      fileName: asset.fileName,
      fileSize: asset.fileSize,
      width: asset.width,
      height: asset.height,
      type: 'image' as const,
    };
    const validation = validateMedia(media);
    if (!validation.ok) {
      Alert.alert(trText('events.photoError'), validation.message);
      setCoverUri(null);
      setCoverUploading(false);
      return;
    }
    const up = await uploadMedia(media);
    setCoverUploading(false);
    if (!up.ok || !up.url) {
      const uploadMsg =
        up.errorKind === 'rate_limited' ? trText('events.tooManyUploadsPleaseWaitMomentTry') :
        up.errorKind === 'invalid_payload' ? trText('events.thisFileCouldntReadTryDifferentPhoto') :
        errorCopy(up.message, trText('events.couldNotUploadCoverPhoto'));
      Alert.alert(trText('events.uploadFailed'), uploadMsg);
      setCoverUri(null);
      return;
    }
    setCoverUrl(up.url);
    scheduleSave();
  }

  function handleRemoveCoverPhoto() {
    setCoverUri(null);
    setCoverUrl(null);
    scheduleSave();
  }

  // ── Visibility setter — clears orphaned circleId/tripId ─────────────────────
  function handleSetVisibility(v: EventVisibility) {
    if (v !== 'circle') setCircleId(undefined);
    if (v !== 'trip')   setTripId(undefined);
    setVisibility(v); setError(null);
    // Public events always show header publicly; private ones default to hidden.
    if (v === 'public') setShowHeaderPublicly(true);
    else setShowHeaderPublicly(false);
    scheduleSave();
  }

  // ── Invite search ───────────────────────────────────────────────────────────
  function handleInviteQueryChange(q: string) {
    setInviteQuery(q); const seq = ++inviteSeqRef.current; setInviteOutcome('idle'); // a new query: whatever is in flight answers a question no longer asked
    if (inviteTimer.current) clearTimeout(inviteTimer.current);
    if (!q.trim()) { setInviteResults([]); setInviteSearching(false); return; }
    inviteTimer.current = setTimeout(async () => {
      setInviteSearching(true);
      const res = await searchUsers(q.trim()); if (seq !== inviteSeqRef.current) return; // only the latest request writes the list
      if (res.ok && res.data) { setInviteResults(res.data); setInviteOutcome('ok'); } else { setInviteResults([]); setInviteOutcome('failed'); } // a failed read is not an empty list
      setInviteSearching(false);
    }, 400);
  }

  function handleToggleInvitee(user: TravelerSearchResult) {
    setInvitees((prev) => (prev.some((u) => u.id === user.id)
      ? prev.filter((u) => u.id !== user.id)
      : [...prev, user]));
  }

  /** Sends the picked invites against the published event; answers how many failed. */
  async function sendPendingInvites(eventId: string): Promise<number> {
    let failed = 0;
    for (const u of invitees) {
      const r = await inviteUserToEvent(eventId, u.id);
      if (!r.ok) failed += 1;
    }
    return failed;
  }

  const typedLimits = { maxAttendees, ageMin, ageMax, trustScoreMin }, limits = eventLimits(typedLimits), problems = { capacity: capacityProblem(typedLimits), age_trust: ageAndTrustProblem(typedLimits) }, unreadStep = problems.capacity ? 'capacity' : problems.age_trust ? 'age_trust' : null, problemHere = step === 'capacity' || step === 'age_trust' ? problems[step] : null; function buildPayload() {
    return {
      title: title.trim() || undefined,
      description: description.trim() || undefined,
      category: categoryToStore(category, storedCategory.current) || undefined,
      vibe: vibe.trim() || undefined,
      startsAt: startDate?.toISOString(),
      endsAt: endDate?.toISOString(),
      locationName: locationName.trim() || undefined,
      locationLat,
      locationLng,
      timezone: locationTimezone || undefined,
      city: city.trim() || undefined,
      country: storedCountry || undefined,
      maxAttendees: limits.maxAttendees,
      // joinMode is not sent — the server never stored it, so "Request to join" published an open event.
      rsvpOptions,
      ageMin: limits.ageMin,
      ageMax: limits.ageMax,
      trustScoreMin: limits.trustScoreMin,
      verifiedOnly: verifiedOnly || undefined,
      safetyNotes: safetyNotes.trim() || undefined,
      visibility,
      circleId: circleId || undefined,
      tripId: tripId || undefined,
      chatEnabled,
      waitlistEnabled,
      priceType,
      priceUrl: priceType === 'external' && priceUrl.trim() ? priceUrl.trim() : undefined,
      coverUrl: coverUrl || undefined,
      showHeaderPublicly: visibility === 'public' ? true : showHeaderPublicly,
    };
  }

  // Timer, Next and explicit Save share the first creation receipt. Snapshot the
  // form now, but select POST or PATCH only once the preceding write has settled.
  async function persistDraft() {
    cancelTimer(); if (unreadStep) return false; setDraftBegun(true); // a draft without the limit that somebody typed would be one without a limit; the step shows why
    const state = draft.current;
    const payload = buildPayload();
    const key = JSON.stringify(payload);
    const revision = state.version;
    const prior = state.pending;
    const unconfirmed = trText('events.couldNotConfirmDraftCheckMyEvents');
    const write = async (): Promise<string | null> => {
      const failure = prior && await prior;
      if (failure || !currentDraft() || !state.ready) return failure || unconfirmed;
      if (state.saved === key) return null;
      if (state.id) {
        const res = await updateDraft(state.id, payload);
        if (!res.ok) return errorCopy(res.message, trText('events.failedToSaveDraft'), unconfirmed);
        if (!res.data || (res.data.id !== undefined ? res.data.id !== state.id : res.data.ok !== true)) return unconfirmed;
      } else {
        state.creationUnconfirmed = true;
        const res = await createDraft(payload);
        if (!res.ok) return errorCopy(res.message, trText('events.failedToSaveDraft'), unconfirmed);
        if (typeof res.data?.id !== 'string' || !res.data.id.trim()) return unconfirmed;
        state.id = res.data.id;
        state.creationUnconfirmed = false;
      }
      state.saved = key;
      return null;
    };
    const pending = write().catch(() => unconfirmed);
    state.pending = pending;
    const failure = await pending;
    if (state.pending === pending) state.pending = null;
    if (!currentDraft() || state.version !== revision) return false;
    if (failure) { setError(failure); return false; }
    setDraftSavedAt(formatTime(new Date(), { hour: '2-digit', minute: '2-digit' }));
    return true;
  }

  function saveDraftSilent() {
    const state = draft.current;
    if (!title.trim() || !currentDraft() || state.publishing || !state.ready) return;
    // After a lost creation response, wait for an explicit retry instead of posting on every edit.
    if (!state.creationUnconfirmed || state.pending) void persistDraft();
  }

  // ── Navigation ──────────────────────────────────────────────────────────────
  function nextStep() { if (problemHere) return; // the message is under the fields
    if (step === 'basics' && !title.trim()) {
      setError(trText('events.titleIsRequired'));
      return;
    }
    if (step === 'datetime') {
      const err = validateEventTimes(
        { dateStr: startDateStr, timeStr: startTime },
        { dateStr: endDateStr, timeStr: endTime },
      );
      if (err) { setError(err.message); return; }
    } if (step === 'privacy' && !canChoose(visibility)) { setError(CHOOSE_AGAIN); return; }
    if (step === 'privacy' && visibility === 'circle' && !circleId) {
      setError(trText('events.selectCircleScopeEvent'));
      return;
    }
    if (step === 'privacy' && visibility === 'trip' && !tripId) {
      setError(trText('events.selectTripAttachEvent'));
      return;
    }
    if (step === 'tickets' && priceType === 'external' && priceUrl.trim() && !/^https:\/\//i.test(priceUrl.trim())) {
      setError(trText('events.enterValidUrlStartingHttps'));
      return;
    }
    setError(null);
    saveDraftSilent();
    const next = STEPS[stepIndex + 1];
    if (next) setStep(next);
  }

  function prevStep() {
    setError(null);
    const prev = STEPS[stepIndex - 1];
    if (prev) setStep(prev);
  }

  // ── Save as draft ───────────────────────────────────────────────────────────
  async function handleSaveDraft() {
    if (!title.trim() || draftingRef.current || draft.current.publishing || !currentDraft()) return;
    if (unreadStep) { setStep(unreadStep); return; } draftingRef.current = true;
    setDrafting(true);
    setError(null);
    const ok = await persistDraft();
    draftingRef.current = false;
    if (!currentDraft()) return;
    setDrafting(false);
    if (ok) {
      const howToResume = invitees.length > 0
        ? trText('events.resumeDraftPickInviteesAgain')
        : trText('events.youCanResumeDraftFromMyEvents');
      Alert.alert(trText('events.draftSaved'), howToResume, [
        { text: trText('common.ok'), onPress: () => { if (currentDraft()) { draft.current.active = !router.canGoBack(); router.back(); } } }, // saved: nothing to ask on the way back
      ]);
    }
  }

  // ── Publish ─────────────────────────────────────────────────────────────────
  async function handlePublish() {
    // Validate date/time before hitting the API so the error names the exact field.
    const dtErr = validateEventTimes(
      { dateStr: startDateStr, timeStr: startTime },
      { dateStr: endDateStr, timeStr: endTime },
    );
    if (dtErr) { setError(trText('events.dateTime2', { message: dtErr.message })); return; }

    // QA round 2, bug 5. PublishDraftSchema (api-server/src/routes/events.ts)
    // requires title, startsAt and locationName — but buildPayload() drops empty
    // strings with `|| undefined`, so the key never reaches the server and zod
    // answers with a bare "Required" that names no field. The user was left on
    // step 9 (Preview) with no idea that step 3 (Location) was the problem.
    // Validate here, name the field, and jump the wizard to the owning step.
    if (!title.trim()) {
      setError(trText('events.titleIsRequired2'));
      setStep('basics');
      return;
    }
    if (!startDate) {
      setError(trText('events.startDateTimeRequired'));
      setStep('datetime');
      return;
    }
    if (!locationName.trim()) {
      setError(trText('events.venueLocationRequiredPickPlaceLocation'));
      setStep('location');
      return;
    } if (!canChoose(visibility)) { setError(CHOOSE_AGAIN); setStep('privacy'); return; } if (unreadStep) { setStep(unreadStep); return; }

    const state = draft.current;
    if (!currentDraft() || state.publishing || draftingRef.current || !state.ready) return;
    cancelTimer();
    state.publishing = true;
    setSaving(true);
    setError(null);
    const payload = buildPayload();
    let eventId: string | undefined;
    const served = eventCreationServed({ locationPicked: outcomeServed.current.location, structuredValueApplied: outcomeServed.current.title }); // §45 G320
    const pendingError = state.pending && await state.pending;
    if (!currentDraft()) return;
    if (pendingError || state.creationUnconfirmed) {
      setError(pendingError ?? trText('events.checkMyEventsSaveDraftBeforePublishing'));
      state.publishing = false; setSaving(false);
      return;
    }
    const draftId = state.id;
    if (draftId) {
      const res = await publishDraft(draftId, { ...payload, publishNow: true });
      if (!currentDraft()) return;
      if (res.ok && typeof res.data?.id === 'string' && res.data.id.trim()) {
        eventId = res.data.id;
      } else if (res.code === 'not_found') {
        // Only fall back to direct creation when the draft itself is gone
        // — never for validation/business-rule
        // failures, which must surface to the user instead of being bypassed.
        const fallback = await createEvent({ ...payload, title: title.trim() || withoutMarks(trText('events.untitled')), publishNow: true });
        if (!fallback.ok || !fallback.data) { setError(errorCopy(fallback.message, trText('events.failedToPublish'), UNCONFIRMED_CHANGE)); reportServedTask(served, 'event_created', false); state.publishing = false; setSaving(false); return; }
        eventId = fallback.data.id;
      } else {
        setError(errorCopy(res.message, trText('events.failedToPublish'), UNCONFIRMED_CHANGE)); reportServedTask(served, 'event_created', false);
        state.publishing = false; setSaving(false);
        return;
      }
    } else {
      const res = await createEvent({ ...payload, title: title.trim() || withoutMarks(trText('events.untitled')), publishNow: true });
      if (!res.ok || !res.data) { setError(errorCopy(res.message, trText('events.failedToPublish'), UNCONFIRMED_CHANGE)); reportServedTask(served, 'event_created', false); state.publishing = false; setSaving(false); return; }
      eventId = res.data.id;
    }

    if (!currentDraft()) return;
    if (typeof eventId !== 'string' || !eventId.trim()) {
      state.publishing = false;
      setSaving(false);
      setError(trText('events.couldNotConfirmPublicationCheckMyEvents'));
      return;
    }
    const failedInvites = eventId && invitees.length > 0 ? await sendPendingInvites(eventId) : 0;
    if (!currentDraft()) return;
    setSaving(false);
    reportServedTask(served, 'event_created', true); state.active = false; router.replace(`/event/${eventId}` as any); // §45 G320: a no-op without outcome-learning consent
    if (failedInvites > 0) {
      Alert.alert(
        trText('events.someInvitesWereNotSent'),
        trText('events.ofInvitesCouldNotSentCanInvite', { count: invitees.length, failedInvites }),
      );
    }
  }

  /** `go`: the way the person was going, which is back for the arrow. */
  function handleDiscard(go: () => void = () => router.back()) {
    const state = draft.current;
    if (state.publishing || !currentDraft()) return;
    const scheduled = autosaveTimer.current !== null;
    cancelTimer();
    const leave = () => {
      if (!currentDraft()) return;
      state.active = false;
      cancelTimer();
      go();
    };
    const stay = () => { if (scheduled && currentDraft()) scheduleSave(); };
    if (!state.id && !state.pending && !state.creationUnconfirmed && !title.trim()) { leave(); return; }
    const msg = state.pending || state.creationUnconfirmed
      ? trText('events.aDraftMayHaveBeenSavedCheck')
      : state.id
        ? trText('events.yourUnsavedChangesWillLostSavedDraft')
        : trText('events.yourUnsavedChangesWillLostNoDraft');

    // Alert.alert is a no-op on web, which left this button dead there. Mirror
    // the window.confirm fallback already used in app/layover/[id].tsx.
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(trText('events.discardChanges', { msg }))) {
        leave();
      } else stay();
      return;
    }

    Alert.alert(trText('common.discardChanges'), msg, [
      { text: trText('common.cancel'), style: 'cancel', onPress: stay },
      { text: trText('common.discard'), style: 'destructive', onPress: leave },
    ]);
  }
  // The iPhone's swipe and Android's back button ask the same; not once this screen is done with its draft.
  useLeaveQuestion(!!title.trim() || draftBegun, go => { if (currentDraft()) handleDiscard(go); else go(); });

  return (
    <KeyboardSafeScrollView>
      <View style={[styles.container, { paddingTop: insets.top }]}>
        {/* Header */}
        <View style={styles.header}>
          <Pressable onPress={() => handleDiscard()} hitSlop={8} style={styles.headerBtn} accessibilityRole="button" accessibilityLabel={trText('events.leaveEventCreation')}>
            <ArrowLeft size={22} color={color.ink} />
          </Pressable>
          <View style={styles.headerMid}>
            <Text style={styles.headerTitle}>{trText('events.newEvent')}</Text>
            {draftSavedAt && <Text style={styles.headerSaved}>{trText('events.draftSaved2', { draftSavedAt })}</Text>}
          </View>
          <Pressable
            style={styles.headerBtn}
            onPress={handleSaveDraft}
            disabled={drafting || !title.trim()}
            accessibilityRole="button"
            accessibilityLabel={trText('events.saveDraft')}
            accessibilityState={{ disabled: drafting || !title.trim(), busy: drafting }}
          >
            {drafting
              ? <ActivityIndicator size="small" color={color.mute} />
              : <FileEdit size={16} color={title.trim() ? color.ink : color.faint} />}
          </Pressable>
        </View>

        {/* Progress bar */}
        <View style={styles.stepBar}>
          {STEPS.map((st, i) => (
            <View key={st} style={[styles.stepSeg, i <= stepIndex && styles.stepSegActive]} />
          ))}
        </View>
        <View style={styles.stepLabelRow}>
          <Text style={styles.stepCounter}>{trText('events.stepOf', { stepIndex: stepIndex + 1, count: STEPS.length })}</Text>
          <Text style={styles.stepLabel}>{STEP_LABELS[step]}</Text>
        </View>

        <FormScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
        >

          {/* ── Step 1: Basics ── */}
          {step === 'basics' && (
            <>
              {/* Cover photo picker — Remove sits beside the picker, not inside it: a press
                  target is one accessibility element, so a nested button is unreachable. */}
              <Text style={styles.label}>{trText('events.coverPhoto')}</Text>
              <View style={[styles.coverPicker, coverUri && styles.coverPickerFilled]}>
                <Pressable
                  style={styles.coverPickerAction}
                  onPress={coverUploading ? undefined : handlePickCoverPhoto}
                  disabled={coverUploading}
                  accessibilityRole="button"
                  accessibilityLabel={coverUri ? trText('events.replaceCoverPhoto') : trText('events.addCoverPhoto')}
                  accessibilityState={{ disabled: coverUploading, busy: coverUploading }}
                >
                  {coverUri ? (
                    <>
                      <Image source={{ uri: coverUri }} style={styles.coverPickerImage} resizeMode="cover" />
                      {coverUploading && (
                        <View style={styles.coverPickerOverlay}>
                          <ActivityIndicator color="#fff" />
                          <Text style={styles.coverUploadingText}>{trText('events.uploading')}</Text>
                        </View>
                      )}
                    </>
                  ) : (
                    <View style={styles.coverPickerEmpty}>
                      <Camera size={28} color={color.mute} />
                      <Text style={styles.coverPickerHint}>{trText('events.tapAddCoverPhoto')}</Text>
                      <Text style={styles.coverPickerSub}>{trText('events.n169RatioLooksBest')}</Text>
                    </View>
                  )}
                </Pressable>
                {coverUri && !coverUploading && (
                  <Pressable style={styles.coverRemoveBtn} onPress={handleRemoveCoverPhoto} hitSlop={10} accessibilityRole="button" accessibilityLabel={trText('events.removeCoverPhoto')}>
                    <X size={14} color="#fff" />
                  </Pressable>
                )}
              </View>
              {coverUrl && !coverUploading && (
                <View style={styles.coverUploadedRow}>
                  <Text style={styles.coverUploadedText}>{trText('events.coverPhotoUploaded')}</Text>
                </View>
              )}

              <Text style={styles.label}>{trText('events.eventTitle')}</Text>
              <TextInput
                style={styles.input}
                placeholder={trText('events.eGSunsetHikeMountBatang')}
                placeholderTextColor={color.faint}
                value={title}
                onChangeText={(v) => { setTitle(v); scheduleSave(); }}
                maxLength={200}
                autoFocus
              />

              <CreationAssist
                duplicates={titleAssist.duplicates}
                validation={titleAssist.validation}
                onPickExisting={handlePickExistingEvent}
              />
              <StructuredValueChips
                chips={titleAssist.structuredValues.filter((c) => eventFormPatch(c.value, { startDateStr, startTime, endDateStr, endTime }) !== null)}
                onApply={applyStructuredValue}
              />

              {/* ── Compass category hints ── */}
              {compassSuggestions.filter((s) => !dismissedSuggestions.has(s.category)).length > 0 && (
                <View style={styles.compassHintsRow}>
                  <View style={styles.compassHintsLabel}>
                    <Sparkles size={10} color={color.signal} />
                    <Text style={styles.compassHintsLabelText}>{trText('events.compassSuggests')}</Text>
                  </View>
                  <View style={styles.compassChips}>
                    {compassSuggestions
                      .filter((s) => !dismissedSuggestions.has(s.category))
                      .map((s) => (
                        <View key={s.category} style={styles.compassChip}>
                          <Pressable
                            style={styles.compassChipInner}
                            onPress={() => {
                              storedCategory.current = s.category; setCategory(categoryToShow(s.category));
                              if (s.vibe) setVibe(s.vibe);
                              setDismissedSuggestions((prev) => {
                                const next = new Set(prev);
                                next.add(s.category);
                                return next;
                              });
                              scheduleSave();
                            }}
                          >
                            <Text style={styles.compassChipText}>{s.category_text ?? s.category}</Text>
                          </Pressable>
                          <Pressable
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={trText('events.dismissSuggestion', { category: s.category_text ?? s.category })}
                            onPress={() => {
                              setDismissedSuggestions((prev) => {
                                const next = new Set(prev);
                                next.add(s.category);
                                return next;
                              });
                            }}
                          >
                            <X size={10} color={color.mute} />
                          </Pressable>
                        </View>
                      ))}
                  </View>
                </View>
              )}

              <Text style={styles.label}>{trText('common.description')}</Text>
              <TextInput
                style={[styles.input, styles.textarea]}
                placeholder={trText('events.tellPeopleWhatExpectWhatBringWhats')}
                placeholderTextColor={color.faint}
                value={description}
                onChangeText={(v) => { setDescription(v); scheduleSave(); }}
                maxLength={2000}
                multiline
                numberOfLines={5}
                textAlignVertical="top"
              />
              <WritingAssistControl context="event_description" fieldId={AI_WRITING_FIELD_IDS.eventDescription}
                text={description} disabled={saving} onInsert={value => { setDescription(value); scheduleSave(); }} />
              <Text style={styles.label}>{trText('events.category')}</Text>
              <TextInput
                style={styles.input}
                placeholder={trText('events.eGHikingFoodNightlifeMusic')}
                placeholderTextColor={color.faint}
                value={category}
                onChangeText={(v) => { setCategory(v); scheduleSave(); }}
                maxLength={60}
              />
            </>
          )}

          {/* ── Step 2: Date & Time ── */}
          {step === 'datetime' && (
            <>
              <Text style={styles.label}>{trText('events.startDateTime')}</Text>
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <Pressable
                  style={[styles.input, styles.locationRow, { flex: 1.4 }]}
                  onPress={() => setDtPicker('startDate')}
                  accessibilityRole="button"
                  accessibilityLabel={startDateStr ? trText('events.startDate2', { dateLabel: formatDateLabel(startDateStr) }) : trText('events.pickAStartDate')}
                >
                  <CalendarClock size={14} color={startDateStr ? color.signal : color.faint} />
                  <Text style={[styles.locationText, !startDateStr && styles.placeholder]} numberOfLines={1}>
                    {startDateStr ? formatDateLabel(startDateStr) : trText('events.pickDate')}
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.input, styles.locationRow, { flex: 1 }]}
                  onPress={() => setDtPicker('startTime')}
                  accessibilityRole="button"
                  accessibilityLabel={startTime ? trText('events.startTime2', { timeLabel: formatTimeLabel(startTime) }) : trText('events.pickAStartTime')}
                >
                  <Clock size={14} color={startTime ? color.signal : color.faint} />
                  <Text style={[styles.locationText, !startTime && styles.placeholder]} numberOfLines={1}>
                    {startTime ? formatTimeLabel(startTime) : trText('events.pickTime')}
                  </Text>
                </Pressable>
              </View>

              <Text style={styles.label}>{trText('events.endDateTimeOptional')}</Text>
              <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
                <Pressable
                  style={[styles.input, styles.locationRow, { flex: 1.4 }]}
                  onPress={() => setDtPicker('endDate')}
                  accessibilityRole="button"
                  accessibilityLabel={endDateStr ? trText('events.endDate2', { dateLabel: formatDateLabel(endDateStr) }) : trText('events.pickAnEndDate')}
                >
                  <CalendarClock size={14} color={endDateStr ? color.signal : color.faint} />
                  <Text style={[styles.locationText, !endDateStr && styles.placeholder]} numberOfLines={1}>
                    {endDateStr ? formatDateLabel(endDateStr) : trText('events.pickDate')}
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.input, styles.locationRow, { flex: 1 }]}
                  onPress={() => setDtPicker('endTime')}
                  accessibilityRole="button"
                  accessibilityLabel={endTime ? trText('events.endTime2', { timeLabel: formatTimeLabel(endTime) }) : trText('events.pickAnEndTime')}
                >
                  <Clock size={14} color={endTime ? color.signal : color.faint} />
                  <Text style={[styles.locationText, !endTime && styles.placeholder]} numberOfLines={1}>
                    {endTime ? formatTimeLabel(endTime) : trText('events.pickTime')}
                  </Text>
                </Pressable>
                {(endDateStr || endTime) ? (
                  <Pressable
                    hitSlop={8}
                    onPress={() => { setEndDateStr(''); setEndTime(''); scheduleSave(); }}
                    accessibilityRole="button"
                    accessibilityLabel={trText('events.clearEndDateTime')}
                  >
                    <X size={15} color={color.mute} />
                  </Pressable>
                ) : null}
              </View>

              {startDate && (
                <View style={styles.infoBox}>
                  <Clock size={14} color={color.mute} />
                  <Text style={styles.infoText}>
                    {formatDateTime(startDate, { weekday: 'long', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    {endDate ? ` – ${formatDateTime(endDate, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}
                    {` · ${locationTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone}`}
                    {!locationTimezone ? `${sentenceGap()}${trText('events.deviceTimePickLocationStep3Local')}` : ''}
                  </Text>
                </View>
              )}

              <GlobalCalendarPicker
                mode="single"
                visible={dtPicker === 'startDate'}
                title={trText('events.startDate')}
                value={startDateStr || null}
                minDate={todayLocalDateStr()}
                onConfirm={(v) => {
                  if (v) setStartDateStr(v);
                  setDtPicker(null);
                  scheduleSave();
                }}
                onCancel={() => setDtPicker(null)}
              />
              <GlobalTimePicker
                visible={dtPicker === 'startTime'}
                title={trText('events.startTime')}
                value={startTime || '18:00'}
                onChange={(v) => { if (v) setStartTime(v); scheduleSave(); }}
                onClose={() => setDtPicker(null)}
              />
              <GlobalCalendarPicker
                mode="single"
                visible={dtPicker === 'endDate'}
                title={trText('events.endDate')}
                value={endDateStr || startDateStr || null}
                minDate={startDateStr || todayLocalDateStr()}
                onConfirm={(v) => {
                  if (v) {
                    setEndDateStr(v);
                    // Default the end time to start + 2h so an equal start/end
                    // pair can never be produced by defaults.
                    if (!endTime && startDateStr && startTime) {
                      const def = defaultEndFor(startDateStr, startTime);
                      setEndTime(def.timeStr);
                      if (def.dateStr > v) setEndDateStr(def.dateStr);
                    }
                  }
                  setDtPicker(null);
                  scheduleSave();
                }}
                onCancel={() => setDtPicker(null)}
              />
              <GlobalTimePicker
                visible={dtPicker === 'endTime'}
                title={trText('events.endTime')}
                value={endTime || (startDateStr && startTime ? defaultEndFor(startDateStr, startTime).timeStr : '20:00')}
                onChange={(v) => {
                  if (!v) return;
                  setEndTime(v);
                  // If no end date chosen yet, default to the start date —
                  // rolling to the next day for overnight events.
                  if (!endDateStr && startDateStr) {
                    const cand = composeLocalDate(startDateStr, v);
                    const s = composeLocalDate(startDateStr, startTime || '00:00');
                    if (cand && s && cand.getTime() <= s.getTime()) {
                      const next = new Date(s); next.setDate(next.getDate() + 1);
                      const pad = (n: number) => String(n).padStart(2, '0');
                      setEndDateStr(`${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`);
                    } else {
                      setEndDateStr(startDateStr);
                    }
                  }
                  scheduleSave();
                }}
                onClose={() => setDtPicker(null)}
              />
            </>
          )}

          {/* ── Step 3: Location ── */}
          {step === 'location' && (
            <>
              {/* QA round 2, bug 5: the server requires this field; the form never said so. */}
              <Text style={styles.label}>{trText('events.venueOrLocation')}</Text>
              <Pressable
                style={[styles.input, styles.locationRow]}
                onPress={() => {
                  locationLifetime.current.generation += 1;
                  locationLifetime.current.open = true;
                  setLocationPickerVisible(true);
                }}
              >
                <MapPin size={14} color={color.mute} />
                <Text style={[styles.locationText, !locationName && styles.placeholder]} numberOfLines={1}>
                  {locationName || trText('events.searchVenueLandmarkAddress')}
                </Text>
                <ChevronRight size={14} color={color.mute} />
              </Pressable>
              <GlobalPlacePicker
                key={`${draftIdParam ?? 'new'}:${locationAccountEpoch}:${locationGeneration}`}
                visible={locationPickerVisible}
                title={trText('events.eventLocation')}
                placeholder={trText('events.cityVenueOrAddress')}
                allowGPS
                usedFor="event_location"
                assistContext="event_location"
                assistFieldId={GEO_FIELD_IDS.eventLocation}
                sessionContext={LOCATION_ASSIST_SESSION}
                onSelect={(place) => {
                  if (!locationLifetime.current.open || !locationSelectionCurrent()) return;
                  locationLifetime.current.open = false;
                  setLocationName(place.displayName);
                  // QA round 2, bug 6 — routed through the shared resolvePickedPlace
                  // rule (the same one gems/submit uses). Blank fields fill silently;
                  // a divergent typed spelling is reported as a CONFLICT the user is
                  // asked about, instead of being silently kept — which let divergent
                  // city/country spellings persist. Manual override is preserved.
                  const canonicalVenue = place.source === 'canonical' && place.type === 'place';
                  const details = canonicalVenue ? { ...place, name: place.city ?? '' } : place;
                  const { fill, conflict, hasConflict } = resolvePickedPlace(details, { city, country: storedCountry });
                  if (fill.city) { setCity(fill.city); }
                  if (fill.country) { setCountry(countryName(fill.country)); }
                  // Coordinates + timezone are §17 dependent fields, not free text,
                  // so they bind directly from the resolved place.
                  if (place.source === 'canonical') {
                    setLocationLat(place.lat ?? undefined);
                    setLocationLng(place.lng ?? undefined);
                    setLocationTimezone(place.timezone ?? null);
                  } else {
                    if (place.lat != null) setLocationLat(place.lat);
                    if (place.lng != null) setLocationLng(place.lng);
                    if (place.timezone) setLocationTimezone(place.timezone);
                  }
                  setLocationPickerVisible(false); outcomeServed.current.location = true; // §45 G320: event.location served this event
                  scheduleSave();
                  if (hasConflict) {
                    Alert.alert(
                      trText('events.replaceWhatYouTyped'),
                      trText('events.isLinkedReplaceLocationDetailsEntered', { displayName: placeToShow(place) }),
                      [
                        { text: trText('events.keepMine'), style: 'cancel' },
                        {
                          text: trText('events.useThisPlace'),
                          onPress: () => {
                            if (!locationSelectionCurrent()) return;
                            if (conflict.city) setCity(conflict.city);
                            if (conflict.country) setCountry(countryName(conflict.country));
                            scheduleSave();
                          },
                        },
                      ],
                    );
                  }
                }}
                onClose={() => {
                  if (!locationSelectionCurrent()) return;
                  if (locationLifetime.current.open) locationLifetime.current.generation += 1;
                  locationLifetime.current.open = false;
                  setLocationPickerVisible(false);
                }}
              />
              <Text style={styles.label}>{trText('events.cityOptionalAutoFilledFromLocation')}</Text>
              <TextInput
                style={styles.input}
                placeholder={trText('events.eGCebuCity')}
                placeholderTextColor={color.faint}
                value={city}
                onChangeText={(v) => { setCity(v); scheduleSave(); }}
                maxLength={100}
              />
              <Text style={styles.label}>{trText('events.countryOptional')}</Text>
              <TextInput
                style={styles.input}
                placeholder={trText('events.eGPhilippines')}
                placeholderTextColor={color.faint}
                value={country}
                onChangeText={(v) => { setCountry(v); scheduleSave(); }}
                maxLength={100}
              />
            </>
          )}

          {/* ── Step 4: Capacity ── */}
          {step === 'capacity' && (
            <>
              <Text style={styles.label}>{trText('events.maxAttendeesOptional')}</Text>
              <TextInput
                style={styles.input}
                placeholder={trText('events.leaveBlankForUnlimited')}
                placeholderTextColor={color.faint}
                value={maxAttendees}
                onChangeText={(v) => { setMaxAttendees(v); scheduleSave(); }}
                keyboardType="numeric"
                maxLength={6}
              />

              {/* The traveller was offered "How can people join?" (Open RSVP / Request to join / Invite only), but the
                  server has no join mode: it dropped the choice and published every event as open RSVP. The only
                  approval the server enforces is visibility 'invite_only' (events.ts RSVP gate), chosen in Privacy. */}
              <Text style={styles.optDesc} testID="event-create-approval-hint">
                {trText('events.wantApproveEachAttendeeChooseInvite')}
              </Text>

              <View style={styles.toggleRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.toggleLabel}>{trText('events.enableWaitlist')}</Text>
                  <Text style={styles.toggleSub}>{trText('events.allowPeopleQueueWhenCapacityFull')}</Text>
                </View>
                <Switch accessibilityLabel={trText('events.enableWaitlist')} value={waitlistEnabled} onValueChange={(v) => { setWaitlistEnabled(v); scheduleSave(); }} />
              </View>

              <View style={styles.toggleRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.toggleLabel}>{trText('events.enableGroupChat')}</Text>
                  <Text style={styles.toggleSub}>{trText('events.createsChatConfirmedAttendees')}</Text>
                </View>
                <Switch accessibilityLabel={trText('events.enableGroupChat')} value={chatEnabled} onValueChange={(v) => { setChatEnabled(v); scheduleSave(); }} />
              </View>

              <Text style={styles.label}>{trText('events.rsvpOptionsForAttendees')}</Text>
              {RSVP_OPTION_KEYS.map((opt) => {
                const active = rsvpOptions.includes(opt.key);
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(active) }}
                    key={opt.key}
                    style={[styles.rsvpOptRow, active && styles.rsvpOptRowActive]}
                    onPress={() => {
                      if (active && rsvpOptions.length > 1) {
                        setRsvpOptions((prev) => prev.filter((k) => k !== opt.key));
                        scheduleSave();
                      } else if (!active) {
                        setRsvpOptions((prev) => [...prev, opt.key]);
                        scheduleSave();
                      }
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.optLabel, active && styles.optLabelActive]}>{opt.label}</Text>
                      <Text style={styles.optDesc}>{opt.desc}</Text>
                    </View>
                    {active && <Text style={styles.checkMark}>✓</Text>}
                  </Pressable>
                );
              })}
            </>
          )}

          {/* ── Step 5: Age & Trust ── */}
          {step === 'age_trust' && (
            <>
              <Text style={styles.label}>{trText('events.ageRangeOptional')}</Text>
              <View style={styles.row}>
                <TextInput
                  style={[styles.input, { flex: 1 }]}
                  placeholder={trText('events.minAge')}
                  placeholderTextColor={color.faint}
                  value={ageMin}
                  onChangeText={(v) => { setAgeMin(v); scheduleSave(); }}
                  keyboardType="numeric"
                  maxLength={3}
                />
                <Text style={styles.rangeSep}>–</Text>
                <TextInput
                  style={[styles.input, { flex: 1 }]}
                  placeholder={trText('events.maxAge')}
                  placeholderTextColor={color.faint}
                  value={ageMax}
                  onChangeText={(v) => { setAgeMax(v); scheduleSave(); }}
                  keyboardType="numeric"
                  maxLength={3}
                />
              </View>
              {limits.ageMin ? (
                <View style={styles.gatePreview}>
                  <Shield size={13} color="#059669" />
                  <Text style={styles.gatePreviewText}>
                    {trText('events.shownEventCardAges', { ages: agesText(limits.ageMin, limits.ageMax ?? null) })}
                  </Text>
                </View>
              ) : null}

              <Text style={styles.label}>{trText('events.minimumTrustScore0100Optional')}</Text>
              <TextInput
                style={styles.input}
                placeholder={trText('events.eG60UsersBelowScoreCannot')}
                placeholderTextColor={color.faint}
                value={trustScoreMin}
                onChangeText={(v) => { setTrustScoreMin(v); scheduleSave(); }}
                keyboardType="numeric"
                maxLength={5}
              />

              <View style={styles.toggleRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.toggleLabel}>{trText('events.requireVerifiedIdentity')}</Text>
                  <Text style={styles.toggleSub}>{trText('events.onlyUsersWhoVerifiedTheirIdCan')}</Text>
                </View>
                <Switch accessibilityLabel={trText('events.requireVerifiedIdentity')} value={verifiedOnly} onValueChange={(v) => { setVerifiedOnly(v); scheduleSave(); }} />
              </View>

              <Text style={styles.label}>{trText('events.safetyNotesOptional')}</Text>
              <TextInput
                style={[styles.input, styles.textarea]}
                placeholder={trText('events.rulesSafetyExpectationsWhatBringEmergency')}
                placeholderTextColor={color.faint}
                value={safetyNotes}
                onChangeText={(v) => { setSafetyNotes(v); scheduleSave(); }}
                maxLength={1000}
                multiline
                numberOfLines={4}
                textAlignVertical="top"
              />
              {safetyNotes ? (
                <View style={styles.safetyPreview}>
                  <Shield size={13} color="#7C3AED" />
                  <Text style={styles.safetyPreviewText}>{trText('events.thisWillAppearSafetyNotesSectionEvent')}</Text>
                </View>
              ) : null}
            </>
          )}

          {/* ── Step 6: Privacy ── */}
          {step === 'privacy' && (
            <>
              <Text style={styles.label}>{trText('events.whoCanSeeEvent')}</Text>{!canChoose(visibility) && <View style={styles.infoBox}><Lock size={14} color={color.mute} /><Text style={styles.infoText}>{CHOOSE_AGAIN}</Text></View>}
              {VISIBILITIES.map((v) => {
                const Icon = v.icon;
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(visibility === v.key) }}
                    key={v.key}
                    style={[styles.optRow, visibility === v.key && styles.optRowActive]}
                    onPress={() => handleSetVisibility(v.key)}
                  >
                    <Icon size={16} color={visibility === v.key ? color.signal : color.mute} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.optLabel, visibility === v.key && styles.optLabelActive]}>{v.label}</Text>
                      <Text style={styles.optDesc}>{v.desc}</Text>
                    </View>
                    {visibility === v.key && <View style={styles.optDot} />}
                  </Pressable>
                );
              })}

              {/* Circle picker — shown when 'circle' visibility is selected */}
              {visibility === 'circle' && canChoose(visibility) && (
                <>
                  <Text style={styles.label}>{trText('events.whichCircle')}</Text>
                  {circlesLoading ? (
                    <ActivityIndicator size="small" color={color.signal} style={{ marginTop: space.sm }} />
                  ) : circles.length === 0 ? (
                    <View style={styles.infoBox}>
                      <Users size={14} color={color.mute} />
                      <Text style={styles.infoText}>{trText('events.youDontHaveAnyCirclesYetCreate')}</Text>
                    </View>
                  ) : (
                    circles.map((c) => (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: Boolean(circleId === c.id) }}
                        key={c.id}
                        style={[styles.optRow, circleId === c.id && styles.optRowActive]}
                        onPress={() => { setCircleId(c.id); scheduleSave(); }}
                      >
                        <Users size={16} color={circleId === c.id ? color.signal : color.mute} />
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.optLabel, circleId === c.id && styles.optLabelActive]}>{c.name}</Text>
                        </View>
                        {circleId === c.id && <View style={styles.optDot} />}
                      </Pressable>
                    ))
                  )}
                </>
              )}

              {/* Cover image privacy — only relevant for non-public events */}
              {visibility !== 'public' && (
                <View style={styles.toggleRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.toggleLabel}>{trText('events.showCoverImageNonMembers')}</Text>
                    <Text style={styles.toggleSub}>
                      {trText('events.whenOffNonMembersSeeGenericPlaceholder')}
                    </Text>
                  </View>
                  <Switch
                    value={showHeaderPublicly}
                    onValueChange={(v) => { setShowHeaderPublicly(v); scheduleSave(); }}
                    trackColor={{ true: color.signal, false: color.haze }}
                    thumbColor={color.paperRaised}
                    accessibilityLabel={trText('events.showCoverImageNonMembers')}
                  />
                </View>
              )}

              {/* Trip picker — shown when 'trip' visibility is selected */}
              {visibility === 'trip' && canChoose(visibility) && (
                <>
                  <Text style={styles.label}>{trText('events.whichTrip')}</Text>
                  {tripsLoading ? (
                    <ActivityIndicator size="small" color={color.signal} style={{ marginTop: space.sm }} />
                  ) : tripsUnread ? (
                    <Pressable accessibilityRole="button" style={styles.infoBox} onPress={() => askTripsAgain((n) => n + 1)}>
                      <MapPin size={14} color={color.mute} />
                      <Text style={styles.infoText}>{trText('events.yourTripsCouldNotLoadedTapTry')}</Text>
                    </Pressable>
                  ) : trips.length === 0 ? (
                    <View style={styles.infoBox}>
                      <MapPin size={14} color={color.mute} />
                      <Text style={styles.infoText}>{trText('events.youDontHaveAnyTripsYetCreate')}</Text>
                    </View>
                  ) : (
                    trips.map((trip) => (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: Boolean(tripId === trip.id) }}
                        key={trip.id}
                        style={[styles.optRow, tripId === trip.id && styles.optRowActive]}
                        onPress={() => { setTripId(trip.id); scheduleSave(); }}
                      >
                        <MapPin size={16} color={tripId === trip.id ? color.signal : color.mute} />
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.optLabel, tripId === trip.id && styles.optLabelActive]}>{trip.title}</Text>
                          <Text style={styles.optDesc}>{placeWithCountry(trip.destinationCity, trip.destinationCountry)}</Text>
                        </View>
                        {tripId === trip.id && <View style={styles.optDot} />}
                      </Pressable>
                    ))
                  )}
                </>
              )}
            </>
          )}

          {/* ── Step 7: Tickets ── */}
          {step === 'tickets' && (
            <>
              <Text style={styles.label}>{trText('events.isEventFreeTicketed')}</Text>
              <View style={styles.row}>
                {(['free', 'external'] as const).map((p) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(priceType === p) }}
                    key={p}
                    style={[styles.priceBtn, priceType === p && styles.priceBtnActive]}
                    onPress={() => { setPriceType(p); scheduleSave(); }}
                  >
                    <Ticket size={14} color={priceType === p ? color.onInk : color.mute} />
                    <Text style={[styles.priceBtnText, priceType === p && styles.priceBtnTextActive]}>
                      {p === 'free' ? trText('events.free') : trText('events.ticketedExternal')}
                    </Text>
                  </Pressable>
                ))}
              </View>

              {priceType === 'external' ? (
                <>
                  <Text style={styles.label}>{trText('events.ticketBookingLink')}</Text>
                  <TextInput
                    style={[styles.input, ltrInput()]}
                    placeholder="https://tickets.example.com/…"
                    placeholderTextColor={color.faint}
                    value={priceUrl}
                    onChangeText={(v) => { setPriceUrl(v); scheduleSave(); }}
                    keyboardType="url"
                    autoCapitalize="none"
                  />
                  <View style={styles.infoBox}>
                    <Ticket size={14} color={color.mute} />
                    <Text style={styles.infoText}>
                      {trText('events.portavaDoesNotProcessPaymentsAttendees')}
                    </Text>
                  </View>
                </>
              ) : (
                <View style={styles.infoBox}>
                  <Ticket size={14} color={color.success} />
                  <Text style={[styles.infoText, { color: color.success }]}>{trText('events.thisEventFreeNoTicketPaymentRequired')}</Text>
                </View>
              )}
            </>
          )}

          {/* ── Step 8: Invite People ── */}
          {step === 'invite' && (
            <View style={styles.inviteStep}>
              <Text style={styles.label}>{trText('events.inviteFriends')}</Text>
              <Text style={styles.hint}>{trText('events.searchNameHandleInvitesGoOutWhen')}</Text>
              <TextInput
                style={[styles.input, { marginTop: space.sm }]}
                placeholder={trText('events.searchTravellers')}
                placeholderTextColor={color.faint}
                value={inviteQuery}
                onChangeText={handleInviteQueryChange}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {inviteSearching && (
                <ActivityIndicator size="small" color={color.signal} style={{ marginTop: space.sm }} />
              )}{!inviteSearching && inviteOutcome === 'failed' && (<View style={styles.infoBox}><Text style={styles.infoText}>{trText('events.weCouldntSearchTravellersJustNow')}</Text><Pressable onPress={() => handleInviteQueryChange(inviteQuery)} accessibilityRole="button" accessibilityLabel={trText('common.retry')} hitSlop={8}><Text style={[styles.infoText, { color: color.signal, fontWeight: '700' }]}>{trText('common.tryAgain')}</Text></Pressable></View>)}{!inviteSearching && inviteOutcome === 'ok' && inviteResults.length === 0 && !!inviteQuery.trim() && (<Text style={styles.hint}>{trText('events.noTravellersFound')}</Text>)}
              {inviteResults.length > 0 && (
                <View style={styles.inviteResults}>
                  {inviteResults.map((u) => {
                    const picked = invitedIds.has(u.id);
                    return (
                      <View key={u.id} style={styles.inviteRow}>
                        <Avatar uri={u.avatarUrl ?? ''} size={36} />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.inviteName} numberOfLines={1}>
                            {u.displayName ?? u.username ?? ''}
                          </Text>
                          {u.username && u.displayName && (
                            <Text style={styles.inviteHandle}>@{u.username}</Text>
                          )}
                        </View>
                        <Pressable
                          style={[styles.inviteBtn, picked && styles.inviteBtnSent]}
                          onPress={() => handleToggleInvitee(u)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: picked }}
                          accessibilityLabel={picked ? trText('events.removeFromInvites', { displayName: u.displayName ?? u.username ?? trText('events.traveller') }) : trText('events.invite', { displayName: u.displayName ?? u.username ?? trText('events.traveller') })}
                        >
                          <Text style={[styles.inviteBtnText, picked && { color: color.ink }]}>{picked ? trText('events.added2') : trText('common.invite')}</Text>
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              )}
              {invitees.length > 0 && (
                <View style={styles.infoBox}>
                  <UserPlus size={14} color={color.success} />
                  <Text style={[styles.infoText, { color: color.success, flex: 1 }]}>
                    {trText('events.peopleWillInvitedWhenPublish', { count: invitees.length, invitees: nameList(invitees.map((u) => u.displayName ?? (u.username ? `@${u.username}` : trText('events.traveller')))) })
}
                  </Text>
                </View>
              )}
            </View>
          )}

          {/* ── Step 9: Preview ── */}
          {step === 'preview' && (
            <>
              <View style={styles.reviewCard}>
                {coverUri ? (
                  <Image source={{ uri: coverUri }} style={styles.reviewCover} resizeMode="cover" />
                ) : null}
                <Text style={styles.reviewTitle}>{title || trText('events.untitledEvent')}</Text>
                {description ? <Text style={styles.reviewDesc} numberOfLines={3}>{description}</Text> : null}

                {category ? (
                  <View style={styles.reviewRow}>
                    <Settings2 size={13} color={color.mute} />
                    <Text style={styles.reviewMeta}>{category}</Text>
                  </View>
                ) : null}

                <View style={styles.reviewRow}>
                  <CalendarClock size={13} color={color.mute} />
                  <Text style={styles.reviewMeta}>
                    {startDate
                      ? formatDateTime(startDate, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                      : trText('events.dateTbd')}
                    {endDate ? ` – ${formatDateTime(endDate, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}
                  </Text>
                </View>

                {locationName ? (
                  <View style={styles.reviewRow}>
                    <MapPin size={13} color={color.mute} />
                    <Text style={styles.reviewMeta}>{formatEventLocation(locationName, city)}</Text>
                  </View>
                ) : null}

                {limits.maxAttendees ? (
                  <View style={styles.reviewRow}>
                    <Users size={13} color={color.mute} />
                    <Text style={styles.reviewMeta}>{trText('events.upToAttendees', { count: limits.maxAttendees })}</Text>
                  </View>
                ) : null}

                <View style={styles.reviewRow}>
                  <Eye size={13} color={color.mute} />
                  <Text style={styles.reviewMeta}>
                    {VISIBILITIES.find((v) => v.key === visibility)?.label ?? codeText(visibility)}
                  </Text>
                </View>

                {visibility === 'circle' && circleId && (
                  <View style={styles.reviewRow}>
                    <Users size={13} color={color.mute} />
                    <Text style={styles.reviewMeta}>
                      {trText('events.circle', { name: circles.find((c) => c.id === circleId)?.name ?? circleId })}
                    </Text>
                  </View>
                )}
                {visibility === 'trip' && tripId && (
                  <View style={styles.reviewRow}>
                    <MapPin size={13} color={color.mute} />
                    <Text style={styles.reviewMeta}>
                      {trText('events.trip', { title: trips.find((tr) => tr.id === tripId)?.title ?? tripId })}
                    </Text>
                  </View>
                )}

                {priceType === 'external' ? (
                  <View style={styles.reviewRow}>
                    <Ticket size={13} color={color.mute} />
                    <Text style={styles.reviewMeta} numberOfLines={1}>{trText('events.ticketed', { priceUrl: ltrText(priceUrl) || trText('events.linkPending') })}</Text>
                  </View>
                ) : (
                  <View style={styles.reviewRow}>
                    <Ticket size={13} color={color.success} />
                    <Text style={[styles.reviewMeta, { color: color.success }]}>{trText('events.freeEvent')}</Text>
                  </View>
                )}

                {(limits.ageMin || verifiedOnly || limits.trustScoreMin) && (
                  <View style={styles.reviewRow}>
                    <Shield size={13} color="#7C3AED" />
                    <Text style={styles.reviewMeta}>
                      {[
                        limits.ageMin && trText('events.ageFrom', { min: limits.ageMin }),
                        limits.trustScoreMin && trText('events.trustFrom', { min: formatDecimal(limits.trustScoreMin) }),
                        verifiedOnly && trText('events.verifiedOnly'),
                      ].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                )}
              </View>

              {error ? <Text style={styles.errorText}>{error}</Text> : null}

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={trText('events.publishEvent')}
                accessibilityState={{ busy: Boolean(saving) }}
                style={[styles.publishBtn, saving && { opacity: 0.6 }]}
                onPress={handlePublish}
                disabled={saving}
              >
                {saving
                  ? <ActivityIndicator color={color.onInk} />
                  : <Text style={styles.publishBtnText}>{trText('events.publishEvent')}</Text>}
              </Pressable>

              <Pressable
                style={[styles.saveDraftBtn, drafting && { opacity: 0.6 }]}
                onPress={handleSaveDraft}
                disabled={drafting}
              >
                <Text style={styles.saveDraftBtnText}>{trText('events.saveAsDraft')}</Text>
              </Pressable>
            </>
          )}

          {step !== 'preview' && (problemHere ?? error) ? <Text accessibilityLiveRegion="polite" style={styles.errorText}>{problemHere ?? error}</Text> : null}
        </FormScrollView>

        {/* Navigation */}
        <View style={[styles.nav, { paddingBottom: insets.bottom + space.sm }]}>
          {!isFirst ? (
            <Pressable style={styles.navBack} onPress={prevStep}>
              <ChevronLeft size={18} color={color.mute} />
              <Text style={styles.navBackText}>{trText('common.back')}</Text>
            </Pressable>
          ) : <View style={styles.navBack} />}
          <View style={{ flex: 1 }} />
          {!isLast && (
            <Pressable style={styles.navNext} onPress={nextStep}>
              <Text style={styles.navNextText}>{step === 'invite' ? trText('events.skipToPreview') : trText('common.next')}</Text>
              <ChevronRight size={18} color={color.onInk} />
            </Pressable>
          )}
        </View>
      </View>
    </KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({
  container:         { flex: 1, backgroundColor: color.paper },
  header:            { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze, backgroundColor: color.paperRaised, gap: space.md },
  headerBtn:         { padding: 4 },
  headerMid:         { flex: 1 },
  headerTitle:       { ...t.title, color: color.ink, fontWeight: '800' },
  headerSaved:       { ...t.small, color: color.faint },
  stepBar:           { flexDirection: 'row', height: 4, backgroundColor: color.haze, gap: 1 },
  stepSeg:           { flex: 1, backgroundColor: color.haze },
  stepSegActive:     { backgroundColor: color.signal },
  stepLabelRow:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.lg, paddingTop: space.sm },
  stepCounter:       { ...t.small, color: color.faint },
  stepLabel:         { ...t.small, color: color.mute, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  body:              { padding: space.lg, gap: space.sm, paddingBottom: space.xxl },
  label:             { ...t.small, color: color.mute, fontWeight: '700', marginTop: space.sm },
  input:             { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.md, paddingVertical: 10, ...t.body, color: color.ink },
  textarea:          { height: 100 },
  locationRow:       { flexDirection: 'row', alignItems: 'center', gap: 8 },
  locationText:      { flex: 1, ...t.body, color: color.ink },
  placeholder:       { color: color.faint },
  row:               { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  rangeSep:          { ...t.body, color: color.mute },
  infoBox:           { flexDirection: 'row', alignItems: 'flex-start', gap: 8, backgroundColor: color.haze, borderRadius: radius.md, padding: space.md },
  infoText:          { ...t.small, color: color.mute, flex: 1, lineHeight: 18 },
  gatePreview:       { flexDirection: 'row', alignItems: 'center', gap: 6, padding: space.sm },
  gatePreviewText:   { ...t.small, color: '#059669', flex: 1 },
  safetyPreview:     { flexDirection: 'row', alignItems: 'flex-start', gap: 6, padding: space.sm },
  safetyPreviewText: { ...t.small, color: '#7C3AED', flex: 1, lineHeight: 18 },
  optRow:            { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised, marginBottom: space.xs },
  optRowActive:      { borderColor: color.signal },
  optLabel:          { ...t.body, color: color.mute, fontWeight: '600' },
  optLabelActive:    { color: color.ink },
  optDesc:           { ...t.small, color: color.faint },
  optDot:            { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: color.signal },
  toggleRow:         { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  toggleLabel:       { ...t.body, color: color.ink, fontWeight: '600' },
  toggleSub:         { ...t.small, color: color.mute },
  rsvpOptRow:        { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised, marginBottom: space.xs },
  rsvpOptRowActive:  { borderColor: color.signal },
  checkMark:         { ...t.body, color: color.signal },
  priceBtn:          { flex: 1, paddingHorizontal: space.xs, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 12, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  priceBtnActive:    { borderColor: color.signal, backgroundColor: color.signal },
  priceBtnText:      { ...t.small, color: color.mute, fontWeight: '600', flexShrink: 1 },
  priceBtnTextActive:{ color: color.onInk },
  comingSoon:        { alignItems: 'center', paddingVertical: space.xxl, gap: space.md },
  comingSoonTitle:   { ...t.title, color: color.ink, fontWeight: '800' },
  comingSoonText:    { ...t.body, color: color.mute, textAlign: 'center', maxWidth: 280 },
  hint:              { ...t.small, color: color.mute },
  inviteStep:        { gap: space.md },
  inviteResults:     { borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, overflow: 'hidden' },
  inviteRow:         { flexDirection: 'row', alignItems: 'center', padding: space.md, gap: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  inviteName:        { ...t.body, color: color.ink, fontWeight: '600' },
  inviteHandle:      { ...t.small, color: color.mute },
  inviteBtn:         { backgroundColor: color.signal, paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill },
  inviteBtnSent:     { backgroundColor: color.haze },
  inviteBtnText:     { ...t.small, color: color.onInk, fontWeight: '700' },
  coverPicker:          { width: '100%', aspectRatio: aspect.wide, borderRadius: radius.md, borderWidth: 1.5, borderColor: color.haze, borderStyle: 'dashed', overflow: 'hidden', backgroundColor: color.paperRaised },
  coverPickerFilled:    { borderStyle: 'solid', borderColor: color.haze },
  coverPickerAction:    { ...StyleSheet.absoluteFillObject },
  coverPickerImage:     { width: '100%', height: '100%' },
  coverPickerOverlay:   { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', gap: 8 },
  coverUploadingText:   { ...t.small, color: '#fff', fontWeight: '600' },
  coverRemoveBtn:       { position: 'absolute', top: 8, end: 8, backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 12, padding: 4 },
  coverPickerEmpty:     { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 },
  coverPickerHint:      { ...t.body, color: color.mute, fontWeight: '600' },
  coverPickerSub:       { ...t.small, color: color.faint },
  coverUploadedRow:     { flexDirection: 'row', alignItems: 'center', gap: 6 },
  coverUploadedText:    { ...t.small, color: color.success, fontWeight: '600' },
  compassHintsRow:      { gap: space.xs, marginTop: space.xs },
  compassHintsLabel:    { flexDirection: 'row', alignItems: 'center', gap: 4 },
  compassHintsLabelText:{ ...t.small, color: color.signal, fontSize: 11, fontWeight: '600' },
  compassChips:         { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  compassChip:          { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: color.signal + '12', borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 5 },
  compassChipInner:     { flexDirection: 'row', alignItems: 'center' },
  compassChipText:      { ...t.small, color: color.signal, fontSize: 12, fontWeight: '600' },
  reviewCover:          { width: '100%', aspectRatio: aspect.wide, borderRadius: radius.md, marginBottom: space.xs },
  reviewCard:           { backgroundColor: color.paperRaised, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: space.sm, marginBottom: space.md, overflow: 'hidden' },
  reviewTitle:       { ...t.title, color: color.ink, fontWeight: '800', fontSize: 18 },
  reviewDesc:        { ...t.body, color: color.mute },
  reviewRow:         { flexDirection: 'row', alignItems: 'center', gap: 6 },
  reviewMeta:        { ...t.small, color: color.mute, flex: 1 },
  errorText:         { ...t.small, color: '#DC2626', textAlign: 'center', marginTop: space.sm },
  publishBtn:        { backgroundColor: color.signal, borderRadius: radius.pill, paddingVertical: space.md, alignItems: 'center', marginBottom: space.sm, ...shadow.card },
  publishBtnText:    { ...t.body, color: color.onInk, fontWeight: '700' },
  saveDraftBtn:      { backgroundColor: color.paperRaised, borderRadius: radius.pill, paddingVertical: space.md, alignItems: 'center', borderWidth: 1, borderColor: color.haze },
  saveDraftBtnText:  { ...t.body, color: color.mute, fontWeight: '600' },
  nav:               { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingTop: space.md, borderTopWidth: 1, borderTopColor: color.haze, backgroundColor: color.paperRaised, gap: space.md },
  navBack:           { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: space.sm, minWidth: 70 },
  navBackText:       { ...t.body, color: color.mute, fontWeight: '600' },
  navNext:           { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: color.ink, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.pill },
  navNextText:       { ...t.body, color: color.onInk, fontWeight: '700', flexShrink: 1 },
});
