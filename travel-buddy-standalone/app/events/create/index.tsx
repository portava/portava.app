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
import { codeWords } from '../../../src/lib/codeWords.ts';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { WritingAssistControl } from '../../../src/platform/input-assistance/compass/WritingAssistControl.tsx';
import { AI_WRITING_FIELD_IDS } from '../../../src/platform/input-assistance/compass/compassFields.ts';
import {
  View, Text, Pressable, StyleSheet,
  Alert, ActivityIndicator, Image, Platform,
} from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useMediaPicker } from '../../../src/hooks/useMediaPicker.ts'; import { useLeaveQuestion } from '../../../src/hooks/useLeaveQuestion.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft, ArrowRight, Check, Circle, CircleCheck, RotateCw,
  CalendarClock, MapPin, Eye, FileEdit,
  Users, Lock, Clock, Shield, Ticket, UserPlus, Camera, X, Sparkles, type LucideIcon,
} from 'lucide-react-native';
import {
  createEvent, createDraft, updateDraft, publishDraft, getDraft, inviteUserToEvent,
  type EventVisibility, type EventRsvpStatus, type EventDraft,
} from '../../../src/services/events';
import { confirmsChange } from '../../../src/lib/hostChange'; import { postCompassCreateSuggestions, type CompassCreateSuggestion } from '../../../src/services/compass';
import { getMyCircles, type CircleRow } from '../../../src/services/circles';
import { listMyTrips, type TripRow } from '../../../src/services/trips';
import { searchUsers, type TravelerSearchResult } from '../../../src/services/follows';
import { uploadMedia, validateMedia } from '../../../src/services/media';
import { formatEventLocation } from '../../../src/lib/location/formatEventLocation';
import { resolvePickedPlace } from '../../../src/lib/location/applyPickedPlace'; import { showClock, zoneWords } from '../../../src/lib/meetupTime.ts';
import { GlobalCalendarPicker } from '../../../src/components/selectors/GlobalCalendarPicker';
import { GlobalTimePicker } from '../../../src/components/selectors/GlobalTimePicker';
import {
  composeLocalDate, splitIso, defaultEndFor, endDayFor, eventWhen, validateEventTimes,
} from '../../../src/lib/eventDateTime';
import { GlobalPlacePicker } from '../../../src/components/selectors/GlobalPlacePicker';
import { GEO_FIELD_IDS } from '../../../src/platform/input-assistance/geographic/geoFields.ts';
import { useInputAccountEpoch } from '../../../src/platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { currentDiscoveryScope } from '../../../src/services/discoveryViewerScope.ts';
import { Avatar } from '../../../src/components/ui';
import { aspect, avatar } from '../../../src/theme/tokens';
import { brand, corner } from '../../../src/theme/brand.ts';
import { PAGE_EDGE, PillButton, RoundButton } from '../../../src/components/events/EventKit.tsx';
import { HangingName } from '../../../src/components/events/EventHero.tsx';
import { EventPhoto } from '../../../src/components/events/EventPhoto.tsx';
import { PhotoShade } from '../../../src/components/events/PhotoShade.tsx';
import { ageWords, untilWords } from '../../../src/components/events/eventWords.ts';
import { Choice, Choices, FieldGroup, FieldName, FieldNote } from '../../../src/components/events/FormKit.tsx';
import { CoverBusy, CoverEmpty, Fact, PlaceButton, Remark, StepFoot, StepProgress, StepQuestion, SwitchRow, WhenTile, remarkText } from '../../../src/components/events/StepKit.tsx';
import { FrontStatusBar } from '../../../src/components/ui/FrontStatusBar.tsx';
import { FieldInput, people } from '../../../src/components/ui/formKit.tsx';
import { TicketTear } from '../../../src/components/ui/Ticket.tsx';
// Global Input Intelligence — Phase 5 (Creation). Inline, NON-BLOCKING duplicate
// detection (§20/§55) + §23 validation on the event title. Degrades to nothing
// when the (parallel-PR) endpoint is absent; never blocks or changes submit.
import { useCreationAssistance } from '../../../src/hooks/useCreationAssistance.ts'; import { useFeatureFlags } from '../../../src/context/FeatureFlagsContext'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../src/lib/errorCopy.ts'; import { knownIdentityText } from '../../../src/lib/identityLine.ts';
import {
  CreationAssist,
  CREATION_FIELD_IDS, reportServedTask, eventCreationServed,
  type DuplicateCandidate,
  StructuredValueChips,
  eventFormPatch,
  type StructuredValueChip,
} from '../../../src/platform/input-assistance';

// ── Date/time display helpers ─────────────────────────────────────────────────

function formatDateLabel(dateStr: string): string {
  const d = composeLocalDate(dateStr, '12:00');
  return d ? d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : dateStr;
}

function formatTimeLabel(timeStr: string): string {
  // An hour without a day passes through none on the phone's clock: on an old day it could be shown as another hour.
  return composeLocalDate('2000-01-01', timeStr) ? showClock(timeStr) : timeStr;
}

/** Today, where the event is. */
function todayLocalDateStr(zone: string | null): string {
  return splitIso(new Date().toISOString(), zone).dateStr;
}

type Step = 'basics' | 'datetime' | 'location' | 'capacity' | 'age_trust' | 'privacy' | 'tickets' | 'invite' | 'preview';
const STEPS: Step[] = ['basics', 'datetime', 'location', 'capacity', 'age_trust', 'privacy', 'tickets', 'invite', 'preview'];
const LOCATION_ASSIST_SESSION = { surface: 'event_create' };
const STEP_LABELS: Record<Step, string> = {
  basics:    'Basics',
  datetime:  'Date & Time',
  location:  'Location',
  capacity:  'Capacity',
  age_trust: 'Age & Trust',
  privacy:   'Privacy',
  tickets:   'Tickets',
  invite:    'Invite People',
  preview:   'Preview',
};

/** The one question of each step. Its last word hangs. */
const QUESTIONS: Record<Exclude<Step, 'preview'>, { lead: string; accent: string; children?: string }> = {
  basics:    { lead: 'What are you', accent: 'planning?' },
  datetime:  { lead: 'When does it', accent: 'start?' },
  location:  { lead: 'Where do people', accent: 'meet?' },
  capacity:  { lead: 'How many can', accent: 'come?' },
  age_trust: { lead: 'Who is it', accent: 'for?' },
  privacy:   { lead: 'Who can see this', accent: 'event?' },
  tickets:   { lead: 'Is this event free or', accent: 'ticketed?' },
  invite:    { lead: 'Invite', accent: 'friends', children: 'Search by name or handle. Invites go out when you publish, and you can invite more from the event afterwards.' },
};

const VISIBILITIES: { key: EventVisibility; label: string; desc: string; icon: LucideIcon }[] = [
  { key: 'public',       label: 'Public',         desc: 'Anyone can discover & RSVP',                  icon: Eye },
  { key: 'friends_only', label: 'Friends only',    desc: 'Only your friends can see it',                icon: Users },
  { key: 'invite_only',  label: 'Invite only',     desc: 'Requires your approval to join',              icon: Lock },
  // Not offered until the database can store them (artifacts/api-server/src/test/db/fixtures/eventAudienceProposal.sql); the server refuses both, and the pickers below wait for them:
  // { key: 'circle', label: 'Circle members', desc: 'Only members of a selected circle can see it', icon: Users }, { key: 'trip', label: 'Trip crew', desc: 'Only crew members of a selected trip', icon: MapPin },
]; /** An older draft can hold a choice that is not offered now. It is kept as it is, never made wider, until the host chooses again. */ const canChoose = (v: EventVisibility) => VISIBILITIES.some((o) => o.key === v); const CHOOSE_AGAIN = 'An event only for a circle or a trip is not possible yet. Please choose who can see this event.';

const RSVP_OPTION_KEYS: { key: EventRsvpStatus; label: string; desc: string }[] = [
  { key: 'going',      label: 'Going',     desc: 'Attendee confirms attendance' },
  { key: 'maybe',      label: 'Maybe',     desc: 'Attendee is interested but not sure' },
  { key: 'interested', label: 'Interested', desc: 'Attendee wants to follow updates' },
  { key: 'cant_go',    label: "Can't go",  desc: 'Attendee declines but stays connected' },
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
  const [category, setCategory] = useState('');
  const [vibe, setVibe] = useState('');

  // ── Compass create-suggestions (category hints) ──────────────────────────────
  const [compassSuggestions, setCompassSuggestions] = useState<CompassCreateSuggestion[]>([]);
  const [dismissedSuggestions, setDismissedSuggestions] = useState<Set<string>>(new Set());
  const compassSuggestTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Step 2: Date/Time ───────────────────────────────────────────────────────
  // Date and time are collected separately (shared calendar + clock pickers,
  // no manual text entry): the hour on the clock of the event's place.
  const [startDateStr, setStartDateStr] = useState('');
  const [startTime, setStartTime]       = useState('');
  const [endDateStr, setEndDateStr]     = useState('');
  const [endTime, setEndTime]           = useState('');
  const [dtPicker, setDtPicker] = useState<null | 'startDate' | 'startTime' | 'endDate' | 'endTime'>(null);

  // ── Step 3: Location ────────────────────────────────────────────────────────
  const [locationName, setLocationName] = useState(preLocation ?? '');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const [locationLat, setLocationLat] = useState<number | undefined>();
  const [locationLng, setLocationLng] = useState<number | undefined>();
  // Destination timezone (from the selected place, e.g. Asia/Manila for
  // Cebu) — falls back to the device timezone only until a location has
  // been picked in Step 3, so Step 2's date/time display isn't misleading.
  const [locationTimezone, setLocationTimezone] = useState<string | null>(null);
  const startDate = composeLocalDate(startDateStr, startTime, locationTimezone);
  const endDate   = composeLocalDate(endDateStr, endTime, locationTimezone);
  const outcomeServed = useRef({ location: false, title: false }); // §45 G320: which Input fields served this event

  // §20/§55 — as the event is titled, surface likely-existing Events/Places so
  // the user can confirm the intended entity instead of creating a duplicate, plus
  // any §23 validation. NON-BLOCKING: advisory + dismissible; submit is unchanged.
  const { isEnabled: isFlagOn } = useFeatureFlags(); // G46: the structured-value flag, read the way every client gate is
  const titleAssist = useCreationAssistance({
    context: 'event_title',
    fieldId: CREATION_FIELD_IDS.eventTitle,
    text: title,
    sessionContext: { surface: 'event_create' },
    draft: { city, country }, // §23 G149 — the pair the server's city-country check judges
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

  const [previewWidth, setPreviewWidth] = useState(300);

  const stepIndex = STEPS.indexOf(step);
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === STEPS.length - 1;

  // ── Compass category hints — debounced on title change ───────────────────────
  useEffect(() => {
    if (compassSuggestTimer.current) clearTimeout(compassSuggestTimer.current);
    if (title.trim().length < 3) { setCompassSuggestions([]); return; }
    let current = true; compassSuggestTimer.current = setTimeout(() => { // an answer to an earlier title is dropped
      postCompassCreateSuggestions({ type: 'event', titleDraft: title.trim() })
        .then((res) => {
          if (current && res.ok && res.suggestions) {
            setCompassSuggestions(res.suggestions);
            setDismissedSuggestions(new Set());
          }
        })
        .catch(() => {});
    }, 600);
    return () => {
      current = false; if (compassSuggestTimer.current) clearTimeout(compassSuggestTimer.current);
    };
  }, [title]);

  const applyDraft = useCallback((d: EventDraft) => {
    draft.current.ready = true;
    if (d.title) setTitle(d.title);
    if (d.description) setDescription(d.description);
    if (d.category) setCategory(d.category);
    if (d.vibe) setVibe(d.vibe);
    if (d.startsAt) {
      const p = splitIso(d.startsAt, d.timezone);
      setStartDateStr(p.dateStr); setStartTime(p.timeStr);
    }
    if (d.endsAt) {
      const p = splitIso(d.endsAt, d.timezone);
      setEndDateStr(p.dateStr); setEndTime(p.timeStr);
    }
    if (d.locationName) setLocationName(d.locationName);
    if (d.locationLat != null) setLocationLat(d.locationLat);
    if (d.locationLng != null) setLocationLng(d.locationLng);
    if (d.timezone) setLocationTimezone(d.timezone);
    if (d.city) setCity(d.city);
    if (d.country) setCountry(d.country);
    if (d.maxAttendees != null) setMaxAttendees(String(d.maxAttendees));
    if (d.rsvpOptions?.length) setRsvpOptions(d.rsvpOptions);
    if (d.ageMin != null) setAgeMin(String(d.ageMin));
    if (d.ageMax != null) setAgeMax(String(d.ageMax));
    if (d.trustScoreMin != null) setTrustScoreMin(String(d.trustScoreMin));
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
      else setError('Could not load this draft. Reopen it from My Events.');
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
      title: 'Add cover photo',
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
      Alert.alert('Photo error', validation.message);
      setCoverUri(null);
      setCoverUploading(false);
      return;
    }
    const up = await uploadMedia(media);
    setCoverUploading(false);
    if (!up.ok || !up.url) {
      const uploadMsg =
        up.errorKind === 'rate_limited' ? 'Too many uploads. Please wait a moment and try again.' :
        up.errorKind === 'invalid_payload' ? "This file couldn't be read. Try a different photo." :
        errorCopy(up.message, 'Could not upload cover photo');
      Alert.alert('Upload failed', uploadMsg);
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
      if (!confirmsChange(r, { eventId, userId: u.id })) failed += 1;
    }
    return failed;
  }

  function buildPayload() {
    return {
      title: title.trim() || undefined,
      description: description.trim() || undefined,
      category: category.trim() || undefined,
      vibe: vibe.trim() || undefined,
      startsAt: startDate?.toISOString(),
      endsAt: endDate?.toISOString(),
      locationName: locationName.trim() || undefined,
      locationLat,
      locationLng,
      timezone: locationTimezone || undefined,
      city: city.trim() || undefined,
      country: country.trim() || undefined,
      maxAttendees: maxAttendees ? parseInt(maxAttendees) : undefined,
      // joinMode is not sent — the server never stored it, so "Request to join" published an open event.
      rsvpOptions,
      ageMin: ageMin ? parseInt(ageMin) : undefined,
      ageMax: ageMax ? parseInt(ageMax) : undefined,
      trustScoreMin: trustScoreMin ? parseFloat(trustScoreMin) : undefined,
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
    cancelTimer(); setDraftBegun(true);
    const state = draft.current;
    const payload = buildPayload();
    const key = JSON.stringify(payload);
    const revision = state.version;
    const prior = state.pending;
    const unconfirmed = 'Could not confirm the draft. Check My Events before retrying.';
    const write = async (): Promise<string | null> => {
      const failure = prior && await prior;
      if (failure || !currentDraft() || !state.ready) return failure || unconfirmed;
      if (state.saved === key) return null;
      if (state.id) {
        const res = await updateDraft(state.id, payload);
        if (!res.ok) return errorCopy(res.message, 'Failed to save draft', unconfirmed);
        if (!res.data || (res.data.id !== undefined ? res.data.id !== state.id : res.data.ok !== true)) return unconfirmed;
      } else {
        state.creationUnconfirmed = true;
        const res = await createDraft(payload);
        if (!res.ok) return errorCopy(res.message, 'Failed to save draft', unconfirmed);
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
    setDraftSavedAt(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    return true;
  }

  function saveDraftSilent() {
    const state = draft.current;
    if (!title.trim() || !currentDraft() || state.publishing || !state.ready) return;
    // After a lost creation response, wait for an explicit retry instead of posting on every edit.
    if (!state.creationUnconfirmed || state.pending) void persistDraft();
  }

  // ── Navigation ──────────────────────────────────────────────────────────────
  function nextStep() {
    if (step === 'basics' && !title.trim()) {
      setError('Title is required');
      return;
    }
    if (step === 'datetime') {
      const err = validateEventTimes(
        { dateStr: startDateStr, timeStr: startTime },
        { dateStr: endDateStr, timeStr: endTime },
      locationTimezone,
      );
      if (err) { setError(err.message); return; }
    } if (step === 'privacy' && !canChoose(visibility)) { setError(CHOOSE_AGAIN); return; }
    if (step === 'privacy' && visibility === 'circle' && !circleId) {
      setError('Select a circle to scope this event to');
      return;
    }
    if (step === 'privacy' && visibility === 'trip' && !tripId) {
      setError('Select a trip to attach this event to');
      return;
    }
    if (step === 'tickets' && priceType === 'external' && priceUrl.trim() && !/^https:\/\//i.test(priceUrl.trim())) {
      setError('Enter a valid URL starting with https://');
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
    draftingRef.current = true;
    setDrafting(true);
    setError(null);
    const ok = await persistDraft();
    draftingRef.current = false;
    if (!currentDraft()) return;
    setDrafting(false);
    if (ok) {
      const inviteNote = invitees.length > 0
        ? ' The people you picked to invite are not kept with the draft, so pick them again before you publish.'
        : '';
      Alert.alert('Draft saved', `You can resume this draft from My Events in your Passport menu.${inviteNote}`, [
        { text: 'OK', onPress: () => { if (currentDraft()) { draft.current.active = false; returnToPreviousScreen('/(tabs)/events'); } } }, // saved: nothing to ask on the way back
      ]);
    }
  }

  // ── Publish ─────────────────────────────────────────────────────────────────
  async function handlePublish() {
    // Validate date/time before hitting the API so the error names the exact field.
    const dtErr = validateEventTimes(
      { dateStr: startDateStr, timeStr: startTime },
      { dateStr: endDateStr, timeStr: endTime },
      locationTimezone,
    );
    if (dtErr) { setError(`Date & Time: ${dtErr.message}`); return; }

    // QA round 2, bug 5. PublishDraftSchema (api-server/src/routes/events.ts)
    // requires title, startsAt and locationName — but buildPayload() drops empty
    // strings with `|| undefined`, so the key never reaches the server and zod
    // answers with a bare "Required" that names no field. The user was left on
    // step 9 (Preview) with no idea that step 3 (Location) was the problem.
    // Validate here, name the field, and jump the wizard to the owning step.
    if (!title.trim()) {
      setError('Title is required.');
      setStep('basics');
      return;
    }
    if (!startDate) {
      setError('Start date & time are required.');
      setStep('datetime');
      return;
    }
    if (!locationName.trim()) {
      setError('Venue or location is required. Pick a place on the Location step.');
      setStep('location');
      return;
    } if (!canChoose(visibility)) { setError(CHOOSE_AGAIN); setStep('privacy'); return; }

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
      setError(pendingError ?? 'Check My Events and save the draft before publishing.');
      state.publishing = false; setSaving(false);
      return;
    }
    const draftId = state.id;
    if (draftId) {
      const res = await publishDraft(draftId, { ...payload, publishNow: true });
      if (!currentDraft()) return;
      if (res.ok && typeof res.data?.id === 'string' && res.data.id.trim()) {
        eventId = res.data.id;
      } else if (/not.?found|no longer|unavailable|does not exist/i.test(res.message ?? '')) {
        // Only fall back to direct creation when the draft itself is gone or the
        // drafts backend is unavailable — never for validation/business-rule
        // failures, which must surface to the user instead of being bypassed.
        const fallback = await createEvent({ ...payload, title: title.trim() || 'Untitled', publishNow: true });
        if (!fallback.ok || !fallback.data) { setError(errorCopy(fallback.message, 'Failed to publish', UNCONFIRMED_CHANGE)); reportServedTask(served, 'event_created', false); state.publishing = false; setSaving(false); return; }
        eventId = fallback.data.id;
      } else {
        setError(errorCopy(res.message, 'Failed to publish', UNCONFIRMED_CHANGE)); reportServedTask(served, 'event_created', false);
        state.publishing = false; setSaving(false);
        return;
      }
    } else {
      const res = await createEvent({ ...payload, title: title.trim() || 'Untitled', publishNow: true });
      if (!res.ok || !res.data) { setError(errorCopy(res.message, 'Failed to publish', UNCONFIRMED_CHANGE)); reportServedTask(served, 'event_created', false); state.publishing = false; setSaving(false); return; }
      eventId = res.data.id;
    }

    if (!currentDraft()) return;
    if (typeof eventId !== 'string' || !eventId.trim()) {
      state.publishing = false;
      setSaving(false);
      setError('Could not confirm publication. Check My Events.');
      return;
    }
    const failedInvites = eventId && invitees.length > 0 ? await sendPendingInvites(eventId) : 0;
    if (!currentDraft()) return;
    setSaving(false);
    reportServedTask(served, 'event_created', true); state.active = false; router.replace(`/event/${eventId}` as any); // §45 G320: a no-op without outcome-learning consent
    if (failedInvites > 0) {
      Alert.alert(
        'Some invites were not sent',
        `${failedInvites} of ${invitees.length} invite${invitees.length !== 1 ? 's' : ''} could not be sent. You can invite people again from the event's host controls.`,
      );
    }
  }

  /** `go`: the way the person was going, which is back for the arrow. */
  function handleDiscard(go: () => void = () => returnToPreviousScreen('/(tabs)/events')) {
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
      ? 'A draft may have been saved. Check My Events before starting another.'
      : state.id
        ? 'Your unsaved changes will be lost. The saved draft will remain in your drafts.'
        : 'Your unsaved changes will be lost. No draft will be created.';

    // Alert.alert is a no-op on web, which left this button dead there. Mirror
    // the window.confirm fallback already used in app/layover/[id].tsx.
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(`Discard changes?\n\n${msg}`)) {
        leave();
      } else stay();
      return;
    }

    Alert.alert('Discard changes?', msg, [
      { text: 'Cancel', style: 'cancel', onPress: stay },
      { text: 'Discard', style: 'destructive', onPress: leave },
    ]);
  }
  // The iPhone's swipe and Android's back button ask the same; not once this screen is done with its draft.
  useLeaveQuestion(!!title.trim() || draftBegun, go => { if (currentDraft()) handleDiscard(go); else go(); });

  /** What is missing here is ringed as well as said at the foot. */
  const missing = (words: RegExp) => !!error && words.test(error);

  return (
    <KeyboardSafeScrollView>
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <FrontStatusBar style="dark" />
        {/* Header */}
        <View style={styles.header}>
          <RoundButton icon={ArrowLeft} label="Leave event creation" onPress={() => handleDiscard()} />
          <View style={styles.headerMid}>
            <Text style={styles.headerTitle}>New Event</Text>
            {draftSavedAt && <Text style={styles.headerSaved}>Draft saved {draftSavedAt}</Text>}
          </View>
          <RoundButton
            icon={FileEdit} label="Save draft" busy={drafting}
            tint={title.trim() ? brand.ink : '#8A8A92'}
            onPress={handleSaveDraft}
            disabled={drafting || !title.trim()}
          />
        </View>
        <StepProgress at={stepIndex} of={STEPS.length} name={STEP_LABELS[step]} />

        <FormScrollView
          key={step}
          style={{ flex: 1 }}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
        >
          {step === 'preview' ? null : <StepQuestion {...QUESTIONS[step]} />}

          {/* ── Step 1: Basics ── */}
          {step === 'basics' && (
            <>
              <FieldGroup>
                <FieldName>Event title *</FieldName>
                <FieldInput
                  style={[styles.title, !title && styles.titleAsk]} wrong={missing(/^Title is required/)}
                  placeholder="e.g. Sunset hike at Mount Batang" accessibilityLabel="Event title"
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
              </FieldGroup>

              {/* Cover photo picker. Remove sits beside the picker, not inside it: a press
                  target is one accessibility element, so a nested button is unreachable. */}
              <FieldGroup>
                <FieldName>Cover photo</FieldName>
                <View style={styles.cover}>
                  <Pressable
                    style={({ pressed }) => [styles.coverPress, pressed && styles.pressed]}
                    onPress={coverUploading ? undefined : handlePickCoverPhoto}
                    disabled={coverUploading}
                    accessibilityRole="button"
                    accessibilityLabel={coverUri ? 'Replace cover photo' : 'Add cover photo'} accessibilityHint={coverUri ? undefined : '16:9 ratio looks best'}
                    accessibilityState={{ disabled: coverUploading, busy: coverUploading }}
                  >
                    {coverUri ? (
                      <>
                        <Image source={{ uri: coverUri }} style={styles.coverImage} resizeMode="cover" />
                        {coverUploading ? <CoverBusy /> : (
                          <View style={styles.coverReplace}>
                            <Camera size={18} color={brand.ink} strokeWidth={2.4} />
                            <Text style={styles.coverReplaceText}>Replace</Text>
                          </View>
                        )}
                      </>
                    ) : (
                      <CoverEmpty category={category} text="Tap to add a cover photo" note="16:9 ratio looks best" />
                    )}
                  </Pressable>
                  {coverUri && !coverUploading && (
                    <RoundButton icon={X} on="glass" label="Remove cover photo" onPress={handleRemoveCoverPhoto} style={styles.coverRemove} />
                  )}
                </View>
                {coverUrl && !coverUploading && (
                  <View style={styles.coverDone}>
                    <Check size={18} color={brand.ink} strokeWidth={2.6} />
                    <Text style={styles.coverDoneText}>Cover photo uploaded</Text>
                  </View>
                )}
              </FieldGroup>

              <FieldGroup>
                <FieldName>Description</FieldName>
                <FieldInput
                  placeholder="Tell people what to expect, what to bring, what's included…" accessibilityLabel="Description"
                  value={description}
                  onChangeText={(v) => { setDescription(v); scheduleSave(); }}
                  maxLength={2000}
                  multiline
                  numberOfLines={5}
                  textAlignVertical="top"
                />
                <WritingAssistControl context="event_description" fieldId={AI_WRITING_FIELD_IDS.eventDescription}
                  text={description} disabled={saving} onInsert={value => { setDescription(value); scheduleSave(); }} />
              </FieldGroup>

              <FieldGroup>
                <FieldName>Category</FieldName>
                <FieldInput
                  placeholder="e.g. Hiking, Food, Nightlife, Music…" accessibilityLabel="Category"
                  value={category}
                  onChangeText={(v) => { setCategory(v); scheduleSave(); }}
                  maxLength={60}
                />
                {/* ── Compass category hints ── */}
                {compassSuggestions.filter((s) => !dismissedSuggestions.has(s.category)).length > 0 && (
                  <View style={styles.hints}>
                    <View style={styles.hintsName}>
                      <Sparkles size={18} color={brand.ink} strokeWidth={2.2} />
                      <Text style={styles.hintsText}>Compass suggests:</Text>
                    </View>
                    <View style={styles.hintChips}>
                      {compassSuggestions
                        .filter((s) => !dismissedSuggestions.has(s.category))
                        .map((s) => (
                          <View key={s.category} style={styles.hintChip}>
                            <Pressable accessibilityRole="button"
                              style={styles.hintTake}
                              onPress={() => {
                                setCategory(s.category);
                                if (s.vibe) setVibe(s.vibe);
                                setDismissedSuggestions((prev) => {
                                  const next = new Set(prev);
                                  next.add(s.category);
                                  return next;
                                });
                                scheduleSave();
                              }}
                            >
                              <Text style={styles.hintChipText}>{codeWords(s.category)}</Text>
                            </Pressable>
                            <Pressable
                              style={styles.hintDrop}
                              accessibilityRole="button"
                              accessibilityLabel={`Dismiss ${s.category} suggestion`}
                              onPress={() => {
                                setDismissedSuggestions((prev) => {
                                  const next = new Set(prev);
                                  next.add(s.category);
                                  return next;
                                });
                              }}
                            >
                              <X size={16} color={brand.ink} strokeWidth={2.4} />
                            </Pressable>
                          </View>
                        ))}
                    </View>
                  </View>
                )}
              </FieldGroup>
            </>
          )}

          {/* ── Step 2: Date & Time ── */}
          {step === 'datetime' && (
            <>
              <FieldGroup>
                <FieldName>Start date & time</FieldName>
                <View style={styles.pair}>
                  <WhenTile icon={CalendarClock} empty="Pick date" value={startDateStr ? formatDateLabel(startDateStr) : null} wrong={!!error && !startDateStr}
                    onPress={() => setDtPicker('startDate')}
                    label={startDateStr ? `Start date: ${formatDateLabel(startDateStr)}` : 'Pick a start date'} />
                  <WhenTile icon={Clock} empty="Pick time" value={startTime ? formatTimeLabel(startTime) : null} wrong={!!error && !startTime}
                    onPress={() => setDtPicker('startTime')}
                    label={startTime ? `Start time: ${formatTimeLabel(startTime)}` : 'Pick a start time'} />
                </View>
              </FieldGroup>

              <FieldGroup>
                <FieldName right={(endDateStr || endTime) ? (
                  <Pressable
                    style={styles.clear}
                    onPress={() => { setEndDateStr(''); setEndTime(''); scheduleSave(); }}
                    accessibilityRole="button"
                    accessibilityLabel="Clear end date and time"
                  >
                    <Text style={styles.clearText}>Clear</Text>
                  </Pressable>
                ) : null}>End date & time (optional)</FieldName>
                <View style={styles.pair}>
                  <WhenTile icon={CalendarClock} empty="Pick date" value={endDateStr ? formatDateLabel(endDateStr) : null}
                    onPress={() => setDtPicker('endDate')}
                    label={endDateStr ? `End date: ${formatDateLabel(endDateStr)}` : 'Pick an end date'} />
                  <WhenTile icon={Clock} empty="Pick time" value={endTime ? formatTimeLabel(endTime) : null}
                    onPress={() => setDtPicker('endTime')}
                    label={endTime ? `End time: ${formatTimeLabel(endTime)}` : 'Pick an end time'} />
                </View>
              </FieldGroup>

              {startDate && (
                <Remark icon={Clock}>
                  <Text style={remarkText}>
                    {eventWhen(startDate.toISOString(), locationTimezone, false)}
                    {endDate ? ` to ${eventWhen(endDate.toISOString(), locationTimezone, false)}` : ''}
                    {` · ${zoneWords(locationTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone)}`}
                    {!locationTimezone ? ' (device time, pick a location in Step 3 for local time)' : ''}
                  </Text>
                </Remark>
              )}

              <GlobalCalendarPicker
                mode="single"
                visible={dtPicker === 'startDate'}
                title="Start date"
                value={startDateStr || null}
                minDate={todayLocalDateStr(locationTimezone)}
                onConfirm={(v) => {
                  if (v) setStartDateStr(v);
                  setDtPicker(null);
                  scheduleSave();
                }}
                onCancel={() => setDtPicker(null)}
              />
              <GlobalTimePicker
                visible={dtPicker === 'startTime'}
                title="Start time"
                value={startTime || '18:00'}
                onChange={(v) => { if (v) setStartTime(v); scheduleSave(); }}
                onClose={() => setDtPicker(null)}
              />
              <GlobalCalendarPicker
                mode="single"
                visible={dtPicker === 'endDate'}
                title="End date"
                value={endDateStr || startDateStr || null}
                minDate={startDateStr || todayLocalDateStr(locationTimezone)}
                onConfirm={(v) => {
                  if (v) {
                    setEndDateStr(v);
                    // Default the end time to start + 2h so an equal start/end
                    // pair can never be produced by defaults.
                    if (!endTime && startDateStr && startTime) {
                      const def = defaultEndFor(startDateStr, startTime, locationTimezone);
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
                title="End time"
                value={endTime || (startDateStr && startTime ? defaultEndFor(startDateStr, startTime, locationTimezone).timeStr : '20:00')}
                onChange={(v) => {
                  if (!v) return;
                  setEndTime(v);
                  // If no end date chosen yet, default to the start date —
                  // rolling to the next day for overnight events.
                  if (!endDateStr && startDateStr) setEndDateStr(endDayFor(startDateStr, startTime, v, locationTimezone));
                  scheduleSave();
                }}
                onClose={() => setDtPicker(null)}
              />
            </>
          )}

          {/* ── Step 3: Location ── */}
          {step === 'location' && (
            <>
              <FieldGroup>
                {/* QA round 2, bug 5: the server requires this field; the form never said so. */}
                <FieldName>Venue or location *</FieldName>
                <PlaceButton
                  name={locationName} city={city} empty="Search for a venue, landmark, or address…" wrong={missing(/^Venue or location/)}
                  onPress={() => {
                    locationLifetime.current.generation += 1;
                    locationLifetime.current.open = true;
                    setLocationPickerVisible(true);
                  }}
                />
              </FieldGroup>
              <GlobalPlacePicker
                key={`${draftIdParam ?? 'new'}:${locationAccountEpoch}:${locationGeneration}`}
                visible={locationPickerVisible}
                title="Event location"
                placeholder="City, venue or address…"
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
                  const { fill, conflict, hasConflict } = resolvePickedPlace(details, { city, country });
                  if (fill.city) { setCity(fill.city); }
                  if (fill.country) { setCountry(fill.country); }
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
                      'Replace what you typed?',
                      `${place.displayName} is linked. Replace the location details you entered with its own?`,
                      [
                        { text: 'Keep mine', style: 'cancel' },
                        {
                          text: 'Use this place',
                          onPress: () => {
                            if (!locationSelectionCurrent()) return;
                            if (conflict.city) setCity(conflict.city);
                            if (conflict.country) setCountry(conflict.country);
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
              <View style={styles.pair}>
                <FieldGroup half>
                  <FieldName>City (optional)</FieldName>
                  <FieldInput
                    placeholder="e.g. Cebu City" accessibilityLabel="City (optional)"
                    value={city}
                    onChangeText={(v) => { setCity(v); scheduleSave(); }}
                    maxLength={100}
                  />
                </FieldGroup>
                <FieldGroup half>
                  <FieldName>Country (optional)</FieldName>
                  <FieldInput
                    placeholder="e.g. Philippines" accessibilityLabel="Country (optional)"
                    value={country}
                    onChangeText={(v) => { setCountry(v); scheduleSave(); }}
                    maxLength={100}
                  />
                </FieldGroup>
              </View>
              <FieldNote>City and country are filled in from the location you pick.</FieldNote>
            </>
          )}

          {/* ── Step 4: Capacity ── */}
          {step === 'capacity' && (
            <>
              <FieldGroup>
                <FieldName>Max attendees (optional)</FieldName>
                <FieldInput
                  style={maxAttendees ? styles.number : null}
                  placeholder="Leave blank for unlimited" accessibilityLabel="Max attendees (optional)"
                  value={maxAttendees}
                  onChangeText={(v) => { setMaxAttendees(v); scheduleSave(); }}
                  keyboardType="numeric"
                  maxLength={6}
                />
                {/* The traveller was offered "How can people join?" (Open RSVP / Request to join / Invite only), but the
                    server has no join mode: it dropped the choice and published every event as open RSVP. The only
                    approval the server enforces is visibility 'invite_only' (events.ts RSVP gate), chosen in Privacy. */}
                <FieldNote testID="event-create-approval-hint">
                  Want to approve each attendee? Choose "Invite only" in the Privacy step.
                </FieldNote>
              </FieldGroup>

              <Choices stack>
                <SwitchRow title="Enable waitlist" note="Allow people to queue when capacity is full" value={waitlistEnabled} onChange={(v) => { setWaitlistEnabled(v); scheduleSave(); }} />
                <SwitchRow title="Enable group chat" note="Creates a chat for confirmed attendees" value={chatEnabled} onChange={(v) => { setChatEnabled(v); scheduleSave(); }} />
              </Choices>

              <FieldGroup>
                <FieldName>RSVP options for attendees</FieldName>
                <Choices stack>
                  {RSVP_OPTION_KEYS.map((opt) => {
                    const active = rsvpOptions.includes(opt.key);
                    return (
                      <Choice
                        key={opt.key} label={opt.label} note={opt.desc} icon={active ? CircleCheck : Circle} chosen={active}
                        onPress={() => {
                          if (active && rsvpOptions.length > 1) {
                            setRsvpOptions((prev) => prev.filter((k) => k !== opt.key));
                            scheduleSave();
                          } else if (!active) {
                            setRsvpOptions((prev) => [...prev, opt.key]);
                            scheduleSave();
                          }
                        }}
                      />
                    );
                  })}
                </Choices>
              </FieldGroup>
            </>
          )}

          {/* ── Step 5: Age & Trust ── */}
          {step === 'age_trust' && (
            <>
              <FieldGroup>
                <FieldName>Age range (optional)</FieldName>
                <View style={styles.pair}>
                  <View style={styles.half}>
                    <FieldInput
                      placeholder="Min age" accessibilityLabel="Min age (optional)"
                      value={ageMin}
                      onChangeText={(v) => { setAgeMin(v); scheduleSave(); }}
                      keyboardType="numeric"
                      maxLength={3}
                    />
                  </View>
                  <Text style={styles.to}>to</Text>
                  <View style={styles.half}>
                    <FieldInput
                      placeholder="Max age" accessibilityLabel="Max age (optional)"
                      value={ageMax}
                      onChangeText={(v) => { setAgeMax(v); scheduleSave(); }}
                      keyboardType="numeric"
                      maxLength={3}
                    />
                  </View>
                </View>
                {ageMin ? <Remark icon={Shield}>{`Shown on event card: "${ageWords(parseInt(ageMin), ageMax ? parseInt(ageMax) : null) ?? ''}"`}</Remark> : null}
              </FieldGroup>

              <FieldGroup>
                <FieldName>Minimum trust score (0 to 100, optional)</FieldName>
                <FieldInput
                  placeholder="e.g. 60" accessibilityLabel="Minimum trust score (0 to 100, optional)"
                  value={trustScoreMin}
                  onChangeText={(v) => { setTrustScoreMin(v); scheduleSave(); }}
                  keyboardType="numeric"
                  maxLength={5}
                />
                <FieldNote>Users below this score cannot join.</FieldNote>
              </FieldGroup>

              <SwitchRow title="Require verified identity" note="Only users who verified their ID can join" value={verifiedOnly} onChange={(v) => { setVerifiedOnly(v); scheduleSave(); }} />

              <FieldGroup>
                <FieldName>Safety notes (optional)</FieldName>
                <FieldInput
                  placeholder="Rules, safety expectations, what to bring, emergency contact…" accessibilityLabel="Safety notes (optional)"
                  value={safetyNotes}
                  onChangeText={(v) => { setSafetyNotes(v); scheduleSave(); }}
                  maxLength={1000}
                  multiline
                  numberOfLines={4}
                  textAlignVertical="top"
                />
                {safetyNotes ? <Remark icon={Shield}>This will appear as a "Safety notes" section on the event detail page.</Remark> : null}
              </FieldGroup>
            </>
          )}

          {/* ── Step 6: Privacy ── */}
          {step === 'privacy' && (
            <>
              {!canChoose(visibility) && <Remark icon={Lock}>{CHOOSE_AGAIN}</Remark>}
              <Choices stack>
                {VISIBILITIES.map((v) => (
                  <Choice key={v.key} label={v.label} note={v.desc} icon={v.icon} chosen={visibility === v.key} onPress={() => handleSetVisibility(v.key)} />
                ))}
              </Choices>

              {/* Circle picker, shown when 'circle' visibility is selected */}
              {visibility === 'circle' && canChoose(visibility) && (
                <FieldGroup>
                  <FieldName>Which circle?</FieldName>
                  {circlesLoading ? (
                    <ActivityIndicator size="small" color={brand.ink} style={styles.wheel} />
                  ) : circles.length === 0 ? (
                    <Remark icon={Users}>You don't have any circles yet. Create one from your profile.</Remark>
                  ) : (
                    <Choices stack>
                      {circles.map((c) => (
                        <Choice key={c.id} label={c.name} icon={Users} chosen={circleId === c.id} style={styles.wide} onPress={() => { setCircleId(c.id); scheduleSave(); }} />
                      ))}
                    </Choices>
                  )}
                </FieldGroup>
              )}

              {/* Cover image privacy, only relevant for non-public events */}
              {visibility !== 'public' && (
                <SwitchRow
                  title="Show cover image to non-members"
                  note="When off, non-members see a generic placeholder instead of your cover photo"
                  value={showHeaderPublicly}
                  onChange={(v) => { setShowHeaderPublicly(v); scheduleSave(); }}
                />
              )}

              {/* Trip picker, shown when 'trip' visibility is selected */}
              {visibility === 'trip' && canChoose(visibility) && (
                <FieldGroup>
                  <FieldName>Which trip?</FieldName>
                  {tripsLoading ? (
                    <ActivityIndicator size="small" color={brand.ink} style={styles.wheel} />
                  ) : tripsUnread ? (
                    <Pressable accessibilityRole="button" onPress={() => askTripsAgain((n) => n + 1)}>
                      <Remark icon={MapPin}>Your trips could not be loaded. Tap to try again.</Remark>
                    </Pressable>
                  ) : trips.length === 0 ? (
                    <Remark icon={MapPin}>You don't have any trips yet. Create one from the Trips tab.</Remark>
                  ) : (
                    <Choices stack>
                      {trips.map((trip) => (
                        <Choice key={trip.id} label={trip.title} note={`${trip.destinationCity}${trip.destinationCountry ? `, ${trip.destinationCountry}` : ''}`}
                          icon={MapPin} chosen={tripId === trip.id} onPress={() => { setTripId(trip.id); scheduleSave(); }} />
                      ))}
                    </Choices>
                  )}
                </FieldGroup>
              )}
            </>
          )}

          {/* ── Step 7: Tickets ── */}
          {step === 'tickets' && (
            <>
              <Choices>
                {(['free', 'external'] as const).map((p) => (
                  <Choice key={p} label={p === 'free' ? 'Free' : 'Ticketed (external)'} icon={p === 'free' ? Check : Ticket} chosen={priceType === p} style={styles.price}
                    onPress={() => { setPriceType(p); scheduleSave(); }} />
                ))}
              </Choices>

              {priceType === 'external' ? (
                <>
                  <FieldGroup>
                    <FieldName>Ticket / booking link</FieldName>
                    <FieldInput
                      wrong={missing(/^Enter a valid URL/)}
                      placeholder="https://tickets.example.com/…" accessibilityLabel="Ticket / booking link"
                      value={priceUrl}
                      onChangeText={(v) => { setPriceUrl(v); scheduleSave(); }}
                      keyboardType="url"
                      autoCapitalize="none"
                    />
                  </FieldGroup>
                  <Remark icon={Ticket}>Rumazi does not process payments. Attendees will be directed to your external link for ticket purchase.</Remark>
                </>
              ) : (
                <Remark icon={Ticket}>This event is free. No ticket or payment required.</Remark>
              )}
            </>
          )}

          {/* ── Step 8: Invite People ── */}
          {step === 'invite' && (
            <>
              <FieldInput
                placeholder="Search travelers…" accessibilityLabel="Search travelers"
                value={inviteQuery}
                onChangeText={handleInviteQueryChange}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {inviteSearching && <ActivityIndicator size="small" color={brand.ink} style={styles.wheel} />}
              {!inviteSearching && inviteOutcome === 'failed' && (
                <Remark icon={RotateCw}>
                  <Text style={remarkText}>We couldn't search travelers just now.</Text>
                  <PillButton small tone="ink" label="Try again" accessibilityLabel="Retry" onPress={() => handleInviteQueryChange(inviteQuery)} />
                </Remark>
              )}
              {!inviteSearching && inviteOutcome === 'ok' && inviteResults.length === 0 && !!inviteQuery.trim() && (<Text style={styles.none}>No travelers found</Text>)}
              {inviteResults.length > 0 && (
                <View>
                  {inviteResults.map((u) => {
                    const picked = invitedIds.has(u.id);
                    return (
                      <View key={u.id} style={people.row}>
                        <Avatar uri={u.avatarUrl ?? ''} user={u} size={avatar.s48} />
                        <View style={people.words}>
                          <Text style={people.name} numberOfLines={1}>
                            {knownIdentityText(u) ?? ''}
                          </Text>
                          {u.username && u.displayName && (
                            <Text style={people.more} numberOfLines={1}>@{u.username}</Text>
                          )}
                        </View>
                        <PillButton
                          small tone={picked ? 'soft' : 'ink'} icon={picked ? Check : undefined} label={picked ? 'Added' : 'Invite'}
                          onPress={() => handleToggleInvitee(u)}
                          accessibilityState={{ selected: picked }}
                          accessibilityLabel={picked ? `Remove ${knownIdentityText(u) ?? 'traveler'} from invites` : `Invite ${knownIdentityText(u) ?? 'traveler'}`}
                          style={styles.inviteButton}
                        />
                      </View>
                    );
                  })}
                </View>
              )}
              {invitees.length > 0 && (
                <Remark icon={UserPlus}>
                  <Text style={remarkText}>
                    {invitees.length} {invitees.length !== 1 ? 'people' : 'person'} will be invited when you publish:{' '}
                    {invitees.map((u) => knownIdentityText(u) ?? 'traveler').join(', ')}
                  </Text>
                </Remark>
              )}
            </>
          )}

          {/* ── Step 9: Preview ── */}
          {step === 'preview' && (
            <>
              {/* The event as it is going to look: its picture, its name, and what decides below the tear line. */}
              <View style={styles.preview} onLayout={(e) => setPreviewWidth(e.nativeEvent.layout.width)}>
                <View style={styles.previewTop}>
                  {coverUri
                    ? <Image source={{ uri: coverUri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
                    : <EventPhoto category={category} shade="none" width={600} style={StyleSheet.absoluteFill} />}
                  <PhotoShade shade="hero" />
                  <HangingName name={title || 'Untitled event'} room={previewWidth - 44} most={46} />
                  {category ? <Text style={styles.previewKind}>{category}</Text> : null}
                </View>
                <TicketTear ground={brand.paper} line="#5A5A62" />
                <View style={styles.previewWhen}>
                  <Text style={styles.previewDate}>
                    {startDate
                      ? eventWhen(startDate.toISOString(), locationTimezone)
                      : 'Date TBD'}
                  </Text>
                  {startDate && endDate ? <Text style={styles.previewUntil}>{untilWords(startDate.toISOString(), endDate.toISOString(), locationTimezone)}</Text> : null}
                  {locationName ? (
                    <View style={styles.previewPlace}>
                      <MapPin size={20} color={brand.paper} strokeWidth={2.2} />
                      <Text style={styles.previewPlaceText}>{formatEventLocation(locationName, city)}</Text>
                    </View>
                  ) : null}
                </View>
              </View>
              {description ? <Text style={styles.previewText} numberOfLines={3}>{description}</Text> : null}

              <View>
                {maxAttendees ? <Fact icon={Users}>Up to {maxAttendees} attendees</Fact> : null}
                <Fact icon={Eye}>{VISIBILITIES.find((v) => v.key === visibility)?.label ?? visibility}</Fact>
                {visibility === 'circle' && circleId && <Fact icon={Users}>Circle: {circles.find((c) => c.id === circleId)?.name ?? circleId}</Fact>}
                {visibility === 'trip' && tripId && <Fact icon={MapPin}>Trip: {trips.find((tr) => tr.id === tripId)?.title ?? tripId}</Fact>}
                {priceType === 'external'
                  ? <Fact icon={Ticket} lines={1}>Ticketed · {priceUrl || 'link pending'}</Fact>
                  : <Fact icon={Ticket}>Free event</Fact>}
                {(ageMin || verifiedOnly || trustScoreMin) && (
                  <Fact icon={Shield}>
                    {[
                      ageMin && `Age ${ageMin}+`,
                      trustScoreMin && `Trust ≥${trustScoreMin}`,
                      verifiedOnly && 'Verified only',
                    ].filter(Boolean).join(' · ')}
                  </Fact>
                )}
              </View>

              <PillButton label="Save as draft" accessibilityLabel="Save as draft" tone="soft" busy={drafting} onPress={handleSaveDraft} disabled={drafting} />
            </>
          )}
        </FormScrollView>

        {/* Navigation */}
        <StepFoot bottom={insets.bottom} error={error}>
          {!isFirst ? <PillButton tone="soft" label="Back" onPress={prevStep} style={styles.back} /> : null}
          {!isLast
            ? <PillButton label={step === 'invite' ? 'Skip to preview' : 'Next'} trailing={ArrowRight} onPress={nextStep} style={styles.next} />
            : <PillButton label="Publish event" accessibilityLabel="Publish event" busy={saving} onPress={handlePublish} disabled={saving} style={styles.next} />}
        </StepFoot>
      </View>
    </KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({
  container:       { flex: 1, backgroundColor: brand.paper },
  pressed:         { transform: [{ scale: 0.985 }], opacity: 0.88 },
  header:          { width: '100%', maxWidth: 720, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 6 },
  headerMid:       { flex: 1, alignItems: 'center' },
  headerTitle:     { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.35, color: brand.ink },
  headerSaved:     { fontSize: 14, lineHeight: 18, letterSpacing: -0.1, color: brand.secondary, fontVariant: ['tabular-nums'] },
  body:            { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: PAGE_EDGE, paddingTop: 24, paddingBottom: 40, gap: 28 },
  title:           { minHeight: 64, fontSize: 21, fontWeight: '700', letterSpacing: -0.6 },
  titleAsk: { fontSize: 17, fontWeight: '600', letterSpacing: -0.35 },
  number:          { minHeight: 84, fontSize: 46, fontWeight: '900', letterSpacing: -2, fontVariant: ['tabular-nums'] },
  pair:            { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  half:            { flexGrow: 1, flexBasis: 110 },
  to:              { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.secondary },
  wide:            { justifyContent: 'flex-start' },
  wheel:           { alignSelf: 'flex-start', marginVertical: 8 },
  clear:           { minHeight: 44, minWidth: 44, marginVertical: -10, alignItems: 'flex-end', justifyContent: 'center' },
  clearText:       { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.25, color: brand.ink, textDecorationLine: 'underline' },

  cover:           { borderRadius: corner.tile, overflow: 'hidden', aspectRatio: aspect.wide },
  coverPress:      { flex: 1 },
  coverImage:      { width: '100%', height: '100%' },
  coverReplace:    { position: 'absolute', left: 12, bottom: 12, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 22, backgroundColor: brand.paper, paddingHorizontal: 16, paddingVertical: 11 },
  coverReplaceText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },
  coverRemove:     { position: 'absolute', top: 12, right: 12 },
  coverDone:       { flexDirection: 'row', alignItems: 'center', gap: 8 },
  coverDoneText:   { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },

  hints:           { gap: 10, marginTop: 4 },
  hintsName:       { flexDirection: 'row', alignItems: 'center', gap: 8 },
  hintsText:       { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  hintChips:       { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  hintChip:        { flexDirection: 'row', alignItems: 'center', borderRadius: 23, backgroundColor: brand.tint },
  hintTake:        { minHeight: 46, justifyContent: 'center', paddingLeft: 18, paddingRight: 4 },
  hintChipText:    { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  hintDrop:        { width: 44, height: 46, alignItems: 'center', justifyContent: 'center' },


  price:           { flexGrow: 1, minHeight: 64 },
  none:            { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.secondary },
  inviteButton:    { alignSelf: 'center' },

  preview:         { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  previewTop:      { minHeight: 320, justifyContent: 'flex-end', paddingHorizontal: 22, paddingTop: 90, paddingBottom: 14, gap: 8 },
  previewKind:     { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  previewWhen:     { paddingHorizontal: 22, paddingTop: 4, paddingBottom: 24, gap: 12 },
  previewDate:     { fontSize: 22, lineHeight: 28, fontWeight: '800', letterSpacing: -0.6, color: brand.paper, fontVariant: ['tabular-nums'] },
  previewUntil:    { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.3, color: brand.onInk, marginTop: -8, fontVariant: ['tabular-nums'] },
  previewPlace:    { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  previewPlaceText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.3, color: brand.paper },
  previewText:     { fontSize: 18, lineHeight: 26, letterSpacing: -0.35, color: brand.ink },

  back:            { paddingHorizontal: 26 },
  next:            { flex: 1 },
});
