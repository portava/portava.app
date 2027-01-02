/**
 * EventComposerSheet — multi-step bottom sheet for creating or editing an Event.
 *
 * Steps:
 *   1. Basics   — title, description, dates, cover media
 *   2. Location — location name / place picker
 *   3. Settings — capacity, age, trust score, verified-only, visibility,
 *                 chat toggle, price field
 *   4. Review   — summary before publish/save-as-draft
 */
import React, { useContext, useState } from 'react';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { View, Text, Pressable, StyleSheet, Image, Alert } from 'react-native'; import { FormScrollView } from './ui/FormScrollView.tsx';
import { X, ArrowRight, CalendarClock, Check, Eye, Clock, Lock, Ticket, Users, Video as VideoIcon, RefreshCw, type LucideIcon } from 'lucide-react-native';
import * as ImagePicker from 'expo-image-picker';
import { MediaSourceSheet } from './ui/MediaSourceSheet.tsx';
import { createEvent, updateEvent, type CreateEventInput, type UpdateEventInput, type EventSummary, type EventVisibility } from '../services/events.ts';
import { uploadMedia } from '../services/media.ts';
import { GeneratedHeaderPicker } from './visuals/GeneratedHeaderPicker.tsx';
import { useFeatureFlags } from '../context/FeatureFlagsContext.tsx';
import { VIDEO_MAX_DURATION_SECONDS } from '../constants/mediaLimits.ts';
import { VideoThumbnail } from './ui/VideoThumbnail.tsx';
import { GlobalCalendarPicker } from './selectors/GlobalCalendarPicker.tsx';
import { GlobalTimePicker } from './selectors/GlobalTimePicker.tsx';
import { GlobalPlacePicker } from './selectors/GlobalPlacePicker.tsx';
import { aspect } from '../theme/tokens.ts';
import { brand, corner } from '../theme/brand.ts';
import { FAULT, PAGE_EDGE, PillButton, RoundButton } from './events/EventKit.tsx';
import { HangingName } from './events/EventHero.tsx';
import { EventPhoto } from './events/EventPhoto.tsx';
import { PhotoShade } from './events/PhotoShade.tsx';
import { Choice, Choices, FieldGroup, FieldName, FieldNote } from './events/FormKit.tsx';
import { CoverBusy, CoverEmpty, Fact, PlaceButton, StepProgress, SwitchRow, WhenTile } from './events/StepKit.tsx';
import { FieldInput, SheetHead } from './ui/formKit.tsx';
import { TicketTear } from './ui/Ticket.tsx';
import { formatEventLocation } from '../lib/location/formatEventLocation.ts';
import { resolvePickedPlace } from '../lib/location/applyPickedPlace.ts';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { isTicketLinkRefusal, ticketLinkForSave } from '../lib/ticketLink.ts';
import { composeIso, eventWhen, splitIso } from '../lib/eventDateTime.ts';
import { zoneWords } from '../lib/meetupTime.ts';
import { changedFields } from '../lib/eventEditDiff.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';
interface Props {
  onDismiss: () => void;
  onCreated: (ev: EventSummary) => void;
  /** When set, the sheet is in edit mode — all fields are pre-populated. */
  initialEvent?: EventSummary;
  /** Called after a successful edit save. */
  onUpdated?: (ev: EventSummary) => void;
}

type Step = 'basics' | 'location' | 'settings' | 'review';

const STEPS: Step[] = ['basics', 'location', 'settings', 'review'];
const STEP_LABELS: Record<Step, string> = {
  basics: 'Basics',
  location: 'Location',
  settings: 'Settings',
  review: 'Review',
};

const VISIBILITIES: { key: EventVisibility; label: string; desc: string; icon: LucideIcon }[] = [
  { key: 'public',      label: 'Public',      desc: 'Anyone can discover & RSVP', icon: Eye },
  { key: 'friends_only',label: 'Friends only', desc: 'Only your friends can see it', icon: Users },
  { key: 'invite_only', label: 'Invite only',  desc: 'Requires your approval to join', icon: Lock },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

/** The instant of the chosen day and hour on the clock of the event's place (lib/eventDateTime.ts). */
function buildISODateTime(dateISO: string | null, timeHHmm: string | null, zone: string | null): string | undefined {
  return dateISO ? composeIso(dateISO, timeHHmm ?? '00:00', zone) : undefined;
}

function formatDateDisplay(dateISO: string): string {
  return new Date(dateISO + 'T12:00:00').toLocaleDateString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
  });
}

function formatTimeDisplay(hhMm: string): string {
  const [h, m] = hhMm.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function formatDateTimeReview(dateISO: string | null, timeHHmm: string | null, zone: string | null): string {
  if (!dateISO) return 'Date TBD';
  return timeHHmm ? eventWhen(buildISODateTime(dateISO, timeHHmm, zone), zone) : formatDateDisplay(dateISO);
}

/** What to say when the answer to an update is about another event, or still has the cover that was removed; null when it fits. */
function unconfirmedUpdate(eventId: string, sent: UpdateEventInput, answer: EventSummary): string | null {
  const coverRemoved = sent.coverUrl === null;
  if (answer.id === eventId && !(coverRemoved && (answer.coverUrl !== null || answer.coverMediaType !== null))) return null;
  return `Could not confirm ${coverRemoved ? 'removal of the cover' : 'the event update'}. Refresh the event or try again.`;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function EventComposerSheet({ onDismiss, onCreated, initialEvent, onUpdated }: Props) {
  const { isEnabled } = useFeatureFlags();
  const bottom = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const isEditMode = !!initialEvent;

  const [step, setStep] = useState<Step>('basics');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [locationPickerVisible, setLocationPickerVisible] = useState(false);

  // Basics — dates use ISO strings; times use HH:mm
  const [title, setTitle]           = useState(initialEvent?.title ?? '');
  const [description, setDescription] = useState(initialEvent?.description ?? '');
  // The chosen hours are those of the event's place. When another place is picked they stay as typed.
  const [zone, setZone] = useState<string | null>(initialEvent?.timezone ?? null);
  const initialStart = splitIso(initialEvent?.startsAt ?? '', initialEvent?.timezone);
  const initialEnd   = splitIso(initialEvent?.endsAt ?? '', initialEvent?.timezone);
  const [startDateStr, setStartDateStr] = useState<string | null>(initialStart.dateStr || null);
  const [startTime, setStartTime] = useState<string | null>(initialStart.timeStr || null);
  const [endDateStr, setEndDateStr] = useState<string | null>(initialEnd.dateStr || null);
  const [endTime, setEndTime] = useState<string | null>(initialEnd.timeStr || null);
  const [category, setCategory] = useState(initialEvent?.category ?? '');

  // Cover media
  const [coverUrl, setCoverUrl] = useState<string | null>(initialEvent?.coverUrl ?? null);
  const [coverMediaType, setCoverMediaType] = useState<'image' | 'video' | null>(
    initialEvent?.coverMediaType ?? null,
  );
  const [pendingCover, setPendingCover] = useState<{ uri: string; type: 'image' | 'video' } | null>(null);
  const coverRun = React.useRef(0);
  const [coverImageWidth, setCoverImageWidth] = useState<number | null>(null);
  const [coverImageHeight, setCoverImageHeight] = useState<number | null>(null);
  const uploadingCover = pendingCover !== null;
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [coverSheetOpen, setCoverSheetOpen] = useState(false);
  /** The event's cover on the server, as far as this form knows. A new event's draft has none until a generation fills it. */
  const serverCover = React.useRef<string | null>(initialEvent?.coverUrl ?? null);

  // Picker visibility
  const [calPickerFor,  setCalPickerFor]  = useState<'start' | 'end' | null>(null);
  const [timePickerFor, setTimePickerFor] = useState<'start' | 'end' | null>(null);

  // Location
  const [locationName, setLocationName] = useState(initialEvent?.locationName ?? '');
  const [point, setPoint] = useState({ lat: initialEvent?.locationLat ?? undefined, lng: initialEvent?.locationLng ?? undefined });
  const [city, setCity] = useState(initialEvent?.city ?? '');
  const [country, setCountry] = useState(initialEvent?.country ?? '');

  // Settings
  const [maxAttendees, setMaxAttendees] = useState(
    initialEvent?.maxAttendees != null ? String(initialEvent.maxAttendees) : '',
  );
  const [ageMin, setAgeMin] = useState(
    initialEvent?.ageMin != null ? String(initialEvent.ageMin) : '',
  );
  const [ageMax, setAgeMax] = useState(
    initialEvent?.ageMax != null ? String(initialEvent.ageMax) : '',
  );
  const [trustScoreMin, setTrustScoreMin] = useState(
    initialEvent?.trustScoreMin != null ? String(initialEvent.trustScoreMin) : '',
  );
  const [verifiedOnly, setVerifiedOnly]   = useState(initialEvent?.verifiedOnly ?? false);
  const [visibility, setVisibility]       = useState<EventVisibility>(initialEvent?.visibility ?? 'public');
  const [chatEnabled, setChatEnabled]     = useState(initialEvent?.chatEnabled ?? true);
  const [waitlistEnabled, setWaitlistEnabled] = useState(initialEvent?.waitlistEnabled ?? true);
  const [priceType, setPriceType] = useState<'free' | 'external'>(
    (initialEvent?.priceType as 'free' | 'external') ?? 'free',
  );
  const [priceUrl, setPriceUrl] = useState(initialEvent?.priceUrl ?? '');

  // ── AI header state (create-mode draft + edit-mode banner) ─────────────────
  /** Event ID for AI generation: real ID in edit mode, or draft ID in create mode. */
  const [draftEventId, setDraftEventId] = useState<string | null>(initialEvent?.id ?? null);
  /** Dismissed state for the "details changed" banner in edit mode. */
  const [headerUpdateDismissed, setHeaderUpdateDismissed] = useState(false);
  /** Increment to externally trigger regeneration from the banner. */
  const [regenerateTriggerKey, setRegenerateTriggerKey] = useState(0);
  /** Prevent auto-suggest from firing more than once per session. */
  const autoSuggestFiredRef = React.useRef(false);

  const [reviewWidth, setReviewWidth] = useState(300);

  const stepIndex = STEPS.indexOf(step);
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === STEPS.length - 1;

  // ── Cover media picker ──────────────────────────────────────────────────────
  async function handleCoverResult(asset: ImagePicker.ImagePickerAsset) {
    setUploadError(null);
    const isVideo = asset.type === 'video' || (asset.mimeType ?? '').startsWith('video/');
    const pickedMediaType: 'image' | 'video' = isVideo ? 'video' : 'image';

    // A local preview must never replace the saved cover until its upload succeeds.
    const run = ++coverRun.current;
    setPendingCover({ uri: asset.uri, type: pickedMediaType });
    const uploadResult = await uploadMedia(
      {
        uri: asset.uri,
        mimeType: asset.mimeType ?? (isVideo ? 'video/mp4' : 'image/jpeg'),
        fileName: asset.fileName ?? undefined,
        fileSize: asset.fileSize ?? undefined,
        type: pickedMediaType,
        duration: asset.duration != null ? asset.duration / 1000 : null,
      },
      { surface: 'event' },
    ).catch(() => null);
    if (run !== coverRun.current) return;
    setPendingCover(null);
    if (!uploadResult) {
      setUploadError('Upload failed. Try again.');
      return;
    }

    // HEIC fail-soft guard: the server stored the raw bytes but could not decode
    // the image (libvips without HEIF support). processed=false on a successful
    // image upload means the media is unrenderable — treat it as a hard error.
    // Videos always return processed=false (no server transcode), so scope to images.
    if (uploadResult.ok && uploadResult.processed === false && pickedMediaType === 'image') {
      setUploadError("This photo format isn't supported. Please re-upload as JPEG or PNG.");
      return;
    }

    if (!uploadResult.ok || !uploadResult.url) {
      const uploadMsg =
        uploadResult.errorKind === 'rate_limited' ? 'Too many uploads. Please wait a moment and try again.' :
        uploadResult.errorKind === 'invalid_payload' ? "This file couldn't be read. Try a different photo." :
        errorCopy(uploadResult.message, 'Upload failed. Try again.');
      setUploadError(uploadMsg);
      return;
    }
    setCoverUrl(uploadResult.url);
    setCoverMediaType(pickedMediaType);
    setCoverImageWidth(uploadResult.width ?? null);
    setCoverImageHeight(uploadResult.height ?? null);
  }

  function handleRemoveCover() {
    setCoverUrl(null);
    setCoverMediaType(null);
    ++coverRun.current;
    setPendingCover(null);
    setCoverImageWidth(null);
    setCoverImageHeight(null);
    setUploadError(null);
  }

  // ── AI header: what the server put on the event ───────────────────────────

  /** From here on a save compares with this cover, so it neither sends it again nor misses its removal. */
  function rememberServerCover(url: string | null) {
    serverCover.current = url;
    if (initialSharedRef.current) {
      initialSharedRef.current = {
        ...initialSharedRef.current, coverUrl: url ?? undefined, coverMediaType: url ? 'image' : undefined,
        coverImageWidth: undefined, coverImageHeight: undefined,
      };
    }
  }

  /** The picture is on the event already, in place of any earlier upload, finished or not. */
  function handleHeaderAccepted(url: string | null) {
    rememberServerCover(url);
    handleRemoveCover();
    setCoverUrl(url);
    setCoverMediaType(url ? 'image' : null);
  }

  /** A generation filled the empty cover. Told again when the picker is mounted again; a cover chosen here stays. */
  function handleHeaderFound(url: string) {
    if (url === serverCover.current) return;
    if (coverUrl || pendingCover) rememberServerCover(url);
    else handleHeaderAccepted(url);
  }

  /** serverCover stays as it was: the save then says once more that there is no cover. */
  function handleHeaderRemoved(url: string) {
    if (coverUrl === url && !pendingCover) handleRemoveCover();
    else if (coverUrl === url) setCoverUrl(null);
  }

  // ── AI header: draft creation + auto-suggest ──────────────────────────────

  /**
   * In create mode, creates a minimal draft event the first time we need an
   * entity ID (for AI generation). Returns the existing draftEventId when
   * already created. In edit mode, returns the existing event ID directly.
   */
  async function createDraftIfNeeded(): Promise<string | null> {
    if (draftEventId) return draftEventId;
    const res = await createEvent({
      title: title.trim() || 'Draft',
      publishNow: false,
    });
    if (!res.ok || !res.data) return null;
    setDraftEventId(res.data.id);
    return res.data.id;
  }

  // Auto-suggest: fires once when title + start date are both set, the flag is
  // ON, and the user has not uploaded a cover. Creates a silent draft first to
  // obtain an entity ID, then triggers the picker via the draftEventId state.
  React.useEffect(() => {
    if (isEditMode) return;                          // edit mode has its own flow
    if (autoSuggestFiredRef.current) return;
    if (!isEnabled('ai_event_auto_suggest_enabled')) return;
    if (!title.trim() || !startDateStr) return;
    if (coverUrl || pendingCover) return;           // user already uploaded

    autoSuggestFiredRef.current = true;

    // Debounce 1.5 s so rapid edits don't spam draft creation.
    const timer = setTimeout(async () => {
      const eid = await createDraftIfNeeded();
      if (eid) {
        // Increment the trigger so GeneratedHeaderPicker fires requestGeneration
        // now that an entity ID exists. The ref-based guard in the picker ensures
        // this is ignored on mount (lastTriggerRef starts at the initial value),
        // so this increment always represents a real post-mount intent to generate.
        setRegenerateTriggerKey((k) => k + 1);
      }
    }, 1500);

    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, startDateStr, coverUrl, pendingCover]);

  // ── Edit-mode change detection for the "update header?" banner ────────────

  const hasChangedMajorFields = isEditMode && (
    title       !== (initialEvent?.title ?? '')           ||
    description !== (initialEvent?.description ?? '')     ||
    locationName!== (initialEvent?.locationName ?? '')    ||
    startDateStr!== (initialStart.dateStr || null)
  );
  const showHeaderUpdateBanner =
    isEditMode && hasChangedMajorFields && !headerUpdateDismissed;

  function nextStep() {
    if (step === 'basics') {
      if (!title.trim()) { setError('Title is required'); return; }
      if (uploadingCover) { setError('Please wait for the cover upload to finish'); return; }
      if (startDateStr && endDateStr) {
        const startISO = buildISODateTime(startDateStr, startTime, zone);
        const endISO   = buildISODateTime(endDateStr,   endTime, zone);
        if (startISO && endISO && endISO <= startISO) {
          setError(endTime ? 'End date must be after start date' : 'Pick an end time too, or a later end date.');
          return;
        }
      }
    }
    setError(null);
    const next = STEPS[stepIndex + 1];
    if (next) setStep(next);
  }

  function prevStep() {
    setError(null);
    const prev = STEPS[stepIndex - 1];
    if (prev) setStep(prev);
  }

  function buildSharedFields() {
    return {
      title:        title.trim(),
      description:  description.trim() || undefined,
      locationName: locationName.trim() || undefined,
      city:         city.trim() || undefined,
      country:      country.trim() || undefined,
      locationLat:  point.lat,
      locationLng:  point.lng,
      startsAt:     buildISODateTime(startDateStr, startTime, zone),
      endsAt:       buildISODateTime(endDateStr,   endTime, zone),
      coverUrl:     coverUrl ?? undefined,
      coverMediaType: coverMediaType ?? undefined,
      coverImageWidth:  coverImageWidth ?? undefined,
      coverImageHeight: coverImageHeight ?? undefined,
      category:     category.trim() || undefined,
      maxAttendees: maxAttendees ? parseInt(maxAttendees) : undefined,
      ageMin:       ageMin ? parseInt(ageMin) : undefined,
      ageMax:       ageMax ? parseInt(ageMax) : undefined,
      trustScoreMin:trustScoreMin ? parseFloat(trustScoreMin) : undefined,
      verifiedOnly: verifiedOnly || undefined,
      visibility,
      chatEnabled,
      waitlistEnabled,
      priceType,
      priceUrl:     ticketLinkForSave(priceType, priceUrl), // null, never undefined: Free or an emptied field REMOVES the stored link (REV-020)
    };
  }

  // Edit mode: the fields as they were when the sheet opened, so a save sends
  // only what the host changed. PATCH /events/:id pushes "Event updated" to
  // everyone going whenever a time or place field is in the body, and refuses
  // a co-host any body that carries state or visibility.
  const initialSharedRef = React.useRef<Record<string, unknown> | null>(null);
  if (isEditMode && initialSharedRef.current === null) initialSharedRef.current = buildSharedFields();

  async function handleSave(publishNow: boolean) {
    if (uploadingCover) {
      setError('Please wait for the cover upload to finish');
      return;
    }
    setSaving(true);
    setError(null);

    const sharedFields = buildSharedFields();

    // ── Edit mode ───────────────────────────────────────────────────────────
    if (isEditMode && initialEvent) {
      // The event keeps its state: publishing, postponing and cancelling are
      // the Host Dashboard's controls, not an edit.
      const updateInput = changedFields(sharedFields, initialSharedRef.current ?? {}) as UpdateEventInput;
      if (Object.keys(updateInput).length === 0) {
        setSaving(false);
        onUpdated?.(initialEvent);
        return;
      }
      const res = await updateEvent(initialEvent.id, updateInput);
      setSaving(false);
      if (!res.ok || !res.data) {
        setError(errorCopy(res.message, 'Failed to save event', UNCONFIRMED_CHANGE)); if (isTicketLinkRefusal(res.message)) setStep('settings'); // shown at the link field
        return;
      }
      const doubt = unconfirmedUpdate(initialEvent.id, updateInput, res.data);
      if (doubt) { setError(doubt); return; }
      onUpdated?.(res.data);
      return;
    }

    // ── Create mode: if a draft was created for AI generation, update it ───
    if (draftEventId) {
      const updateInput: UpdateEventInput = {
        ...sharedFields,
        ...(serverCover.current && !coverUrl ? { coverUrl: null, coverMediaType: null, coverImageWidth: null, coverImageHeight: null } : {}),
        state: publishNow ? 'open' : 'draft',
      };
      const res = await updateEvent(draftEventId, updateInput);
      setSaving(false);
      if (!res.ok || !res.data) {
        setError(errorCopy(res.message, 'Failed to create event', UNCONFIRMED_CHANGE)); if (isTicketLinkRefusal(res.message)) setStep('settings');
        return;
      }
      const doubt = unconfirmedUpdate(draftEventId, updateInput, res.data);
      if (doubt) { setError(doubt); return; }
      onCreated(res.data);
      return;
    }

    // ── Create mode: no draft yet, create fresh ────────────────────────────
    const createInput: CreateEventInput = { ...sharedFields, publishNow };
    const res = await createEvent(createInput);
    setSaving(false);
    if (!res.ok || !res.data) {
      setError(errorCopy(res.message, 'Failed to create event', UNCONFIRMED_CHANGE)); if (isTicketLinkRefusal(res.message)) setStep('settings');
      return;
    }
    onCreated(res.data);
  }

  // ── Picker: today's ISO date as the minimum ────────────────────────────────
  const todayISO = splitIso(new Date().toISOString(), zone).dateStr;

  // Resolved local URI for preview (before upload completes, use local; after, use remote)
  const previewUri = pendingCover?.uri ?? coverUrl;

  const mainWords = saving ? (isEditMode ? 'Saving…' : 'Publishing…') : (isEditMode ? 'Save changes' : 'Publish event');

  return (
    <KeyboardSafeScrollView style={s.kav}>
      <View style={s.backdrop}>
        <View style={[s.sheet, { paddingBottom: bottom }]}>
          <SheetHead title={isEditMode ? 'Edit Event' : 'New Event'} onClose={onDismiss} closeLabel={isEditMode ? 'Close event editor' : 'Close new event'} />
          <StepProgress at={stepIndex} of={STEPS.length} name={STEP_LABELS[step]} />

          <FormScrollView key={step} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">

            {/* ── Step: Basics ── */}
            {step === 'basics' && (
              <>
                <FieldGroup>
                  <FieldName>Title *</FieldName>
                  <FieldInput
                    style={[s.titleInput, !title && s.titleAsk]} wrong={error === 'Title is required'}
                    accessibilityLabel="Title" placeholder="e.g. Sunset hike at Mount Batang"
                    value={title}
                    onChangeText={value => {
                      setTitle(value);
                      if (value.trim() && error === 'Title is required') setError(null);
                    }}
                    maxLength={200}
                    autoFocus
                  />
                </FieldGroup>

                <FieldGroup>
                  <FieldName>Start (time optional)</FieldName>
                  <View style={s.tiles}>
                    <WhenTile icon={CalendarClock} empty="Pick a start date" value={startDateStr ? formatDateDisplay(startDateStr) : null}
                      label={startDateStr ? `Start date: ${formatDateDisplay(startDateStr)}` : 'Pick a start date'} onPress={() => setCalPickerFor('start')} />
                    <WhenTile icon={Clock} empty="Pick a start time" value={startTime ? formatTimeDisplay(startTime) : null}
                      label={startTime ? `Start time: ${formatTimeDisplay(startTime)}` : 'Pick a start time'} onPress={() => setTimePickerFor('start')} />
                  </View>
                  <FieldNote testID="event-sheet-clock">
                    {zone ? `Times are ${zoneWords(zone)}.` : "Times are on the clock of the event's place."}
                  </FieldNote>
                </FieldGroup>

                <FieldGroup>
                  <FieldName>End (optional)</FieldName>
                  <View style={s.tiles}>
                    <WhenTile icon={CalendarClock} empty="Pick an end date" value={endDateStr ? formatDateDisplay(endDateStr) : null}
                      label={endDateStr ? `End date: ${formatDateDisplay(endDateStr)}` : 'Pick an end date'} onPress={() => setCalPickerFor('end')} />
                    <WhenTile icon={Clock} empty="Pick an end time" value={endTime ? formatTimeDisplay(endTime) : null}
                      label={endTime ? `End time: ${formatTimeDisplay(endTime)}` : 'Pick an end time'} onPress={() => setTimePickerFor('end')} />
                  </View>
                </FieldGroup>

                <FieldGroup>
                  <FieldName>Description</FieldName>
                  <FieldInput
                    accessibilityLabel="Description" placeholder="Tell people what to expect…"
                    value={description}
                    onChangeText={setDescription}
                    maxLength={2000}
                    multiline
                    numberOfLines={4}
                    textAlignVertical="top"
                  />
                </FieldGroup>

                <FieldGroup>
                  <FieldName>Category</FieldName>
                  <FieldInput
                    accessibilityLabel="Category" placeholder="e.g. Hiking, Food, Nightlife…"
                    value={category}
                    onChangeText={setCategory}
                    maxLength={60}
                  />
                </FieldGroup>

                {/* ── Cover media picker ── */}
                <FieldGroup>
                  <FieldName>Cover image or video (optional)</FieldName>
                  {previewUri ? (
                    <View style={s.cover}>
                      {(pendingCover?.type ?? coverMediaType) === 'video' ? (
                        <VideoThumbnail
                          posterUri={previewUri} accessibilityLabel="Cover video"
                          style={s.coverPicture}
                        />
                      ) : (
                        <Image source={{ uri: previewUri }} style={s.coverPicture} resizeMode="cover" />
                      )}
                      {uploadingCover && <CoverBusy />}
                      {!uploadingCover && (
                        <RoundButton icon={X} on="glass" onPress={handleRemoveCover} style={s.coverRemove} label={coverMediaType === 'video' ? 'Remove cover video' : 'Remove cover image'} />
                      )}
                      {/* Media type badge */}
                      {coverMediaType === 'video' && !uploadingCover && (
                        <View style={s.coverBadge}>
                          <VideoIcon size={18} color={brand.ink} strokeWidth={2.3} />
                          <Text style={s.coverBadgeText}>Video</Text>
                        </View>
                      )}
                    </View>
                  ) : (
                    <Pressable accessibilityRole="button"
                      style={({ pressed }) => [s.cover, pressed && s.pressed]}
                      onPress={() => setCoverSheetOpen(true)}
                      disabled={uploadingCover}
                    >
                      <CoverEmpty category={category} text="Camera or Photo Library" />
                    </Pressable>
                  )}
                  <MediaSourceSheet
                    visible={coverSheetOpen}
                    onClose={() => setCoverSheetOpen(false)}
                    onResult={handleCoverResult}
                    allowsVideo
                    videoMaxDuration={VIDEO_MAX_DURATION_SECONDS.event}
                    title="Event cover"
                  />
                  {uploadError ? <FieldNote fault>{uploadError}</FieldNote> : null}
                </FieldGroup>

                {/* ── AI header picker ── */}
                <FieldGroup>
                  <FieldName>AI header image (optional)</FieldName>

                  {/* Edit-mode banner: major fields changed → offer to update header */}
                  {showHeaderUpdateBanner && (
                    <View style={s.changed}>
                      <RefreshCw size={20} color={brand.ink} strokeWidth={2.2} />
                      <Text style={s.changedText}>Your details changed. Update header?</Text>
                      <PillButton small tone="ink" label="Update"
                        onPress={() => {
                          setRegenerateTriggerKey((k) => k + 1);
                          setHeaderUpdateDismissed(true);
                        }}
                      />
                      <Pressable
                        style={s.changedClose}
                        onPress={() => setHeaderUpdateDismissed(true)}
                        accessibilityRole="button"
                        accessibilityLabel="Dismiss header update suggestion"
                      >
                        <X size={20} color={brand.ink} strokeWidth={2.3} />
                      </Pressable>
                    </View>
                  )}

                  <GeneratedHeaderPicker
                    entityType="event"
                    entityId={draftEventId}
                    purpose="event_header"
                    currentImageUri={previewUri}
                    onUpload={() => setCoverSheetOpen(true)}
                    onRequestEntityId={createDraftIfNeeded}
                    regenerateTrigger={regenerateTriggerKey}
                    onAccepted={handleHeaderAccepted}
                    onCoverFound={handleHeaderFound}
                    onRemoved={handleHeaderRemoved}
                  />
                </FieldGroup>
              </>
            )}

            {/* ── Step: Location ── */}
            {step === 'location' && (
              <>
                <FieldGroup>
                  <FieldName>Location</FieldName>
                  <PlaceButton name={locationName} city={city} empty="Pick a location…" onPress={() => setLocationPickerVisible(true)} />
                </FieldGroup>
                <GlobalPlacePicker
                  visible={locationPickerVisible}
                  title="Event location"
                  placeholder="City, venue or address…"
                  allowGPS
                  usedFor="event_location"
                  onSelect={(place) => {
                    setLocationName(place.displayName);
                    // The point belongs to the place: an unknown one is no reason to keep the pin of the last.
                    setPoint({ lat: place.lat ?? undefined, lng: place.lng ?? undefined });
                    if (place.timezone) setZone(place.timezone);
                    // QA round 2, bug 6 — routed through the shared resolvePickedPlace
                    // rule (the same one gems/submit uses). Blank fields fill silently;
                    // a divergent typed spelling is reported as a CONFLICT the user is
                    // asked about, instead of being silently kept — which is how
                    // divergent city/country spellings used to persist. Manual override
                    // is preserved: typed text is never overwritten without a prompt.
                    const { fill, conflict, hasConflict } = resolvePickedPlace(place, { city, country });
                    if (fill.city) setCity(fill.city);
                    if (fill.country) setCountry(fill.country);
                    setLocationPickerVisible(false);
                    if (hasConflict) {
                      Alert.alert(
                        'Replace what you typed?',
                        `${place.displayName} is linked. Replace the location details you entered with its own?`,
                        [
                          { text: 'Keep mine', style: 'cancel' },
                          {
                            text: 'Use this place',
                            onPress: () => {
                              if (conflict.city) setCity(conflict.city);
                              if (conflict.country) setCountry(conflict.country);
                            },
                          },
                        ],
                      );
                    }
                  }}
                  onClose={() => setLocationPickerVisible(false)}
                />

                <FieldGroup>
                  <FieldName>City (optional)</FieldName>
                  <FieldInput
                    accessibilityLabel="City (optional)" placeholder="e.g. Cebu City"
                    value={city}
                    onChangeText={setCity}
                    maxLength={100}
                  />
                </FieldGroup>

                <FieldGroup>
                  <FieldName>Country (optional)</FieldName>
                  <FieldInput
                    accessibilityLabel="Country (optional)" placeholder="e.g. Philippines"
                    value={country}
                    onChangeText={setCountry}
                    maxLength={100}
                  />
                </FieldGroup>
              </>
            )}

            {/* ── Step: Settings ── */}
            {step === 'settings' && (
              <>
                <FieldGroup>
                  <FieldName>Max attendees (optional)</FieldName>
                  <FieldInput
                    accessibilityLabel="Max attendees (optional)" placeholder="Leave blank for unlimited"
                    value={maxAttendees}
                    onChangeText={setMaxAttendees}
                    keyboardType="numeric"
                    maxLength={6}
                  />
                </FieldGroup>

                <FieldGroup>
                  <FieldName>Age range (optional)</FieldName>
                  <View style={s.pair}>
                    <View style={s.half}>
                      <FieldInput
                        accessibilityLabel="Min age (optional)" placeholder="Min age"
                        value={ageMin}
                        onChangeText={setAgeMin}
                        keyboardType="numeric"
                        maxLength={3}
                      />
                    </View>
                    <Text style={s.to}>to</Text>
                    <View style={s.half}>
                      <FieldInput
                        accessibilityLabel="Max age (optional)" placeholder="Max age"
                        value={ageMax}
                        onChangeText={setAgeMax}
                        keyboardType="numeric"
                        maxLength={3}
                      />
                    </View>
                  </View>
                </FieldGroup>

                <FieldGroup>
                  <FieldName>Minimum trust score (0 to 100, optional)</FieldName>
                  <FieldInput
                    accessibilityLabel="Minimum trust score, 0 to 100 (optional)" placeholder="e.g. 60"
                    value={trustScoreMin}
                    onChangeText={setTrustScoreMin}
                    keyboardType="numeric"
                    maxLength={5}
                  />
                </FieldGroup>

                <Choices stack>
                  <SwitchRow title="Verified users only" note="Only users with verified identity can join" value={verifiedOnly} onChange={setVerifiedOnly} />
                  <SwitchRow title="Enable chat" note="Creates a group chat for attendees" value={chatEnabled} onChange={setChatEnabled} />
                  <SwitchRow title="Enable waitlist" note="Allow people to queue when full" value={waitlistEnabled} onChange={setWaitlistEnabled} />
                </Choices>

                <FieldGroup>
                  <FieldName>Visibility</FieldName>
                  <Choices stack>
                    {VISIBILITIES.map((v) => (
                      <Choice key={v.key} label={v.label} note={v.desc} icon={v.icon} chosen={visibility === v.key} onPress={() => setVisibility(v.key)} />
                    ))}
                  </Choices>
                </FieldGroup>

                <FieldGroup>
                  <FieldName>Price</FieldName>
                  <Choices>
                    {(['free', 'external'] as const).map((p) => (
                      <Choice key={p} label={p === 'free' ? 'Free' : 'External link'} icon={p === 'free' ? Check : Ticket} chosen={priceType === p} style={s.price}
                        onPress={() => { setPriceType(p); if (isTicketLinkRefusal(error)) setError(null); }} />
                    ))}
                  </Choices>
                  {priceType === 'external' && (
                    <FieldInput
                      wrong={isTicketLinkRefusal(error)}
                      accessibilityLabel="Ticket link" placeholder="https://tickets.example.com/…"
                      value={priceUrl}
                      onChangeText={(v) => { setPriceUrl(v); if (isTicketLinkRefusal(error)) setError(null); }}
                      keyboardType="url"
                      autoCapitalize="none"
                    />
                  )}
                  {/* REV-020: the server's refusal of the ticket link, at the field it is about,
                      with the two ways out: type another link above, or take the link off. */}
                  {isTicketLinkRefusal(error) && (
                    <View style={s.linkRefusal} testID="event-ticket-link-refusal">
                      <Text style={s.linkRefusalText}>{error}</Text>
                      <PillButton
                        small tone="ink"
                        label="Remove link"
                        accessibilityLabel="Remove the ticket link"
                        testID="event-ticket-link-remove"
                        onPress={() => { setPriceUrl(''); setPriceType('free'); setError(null); }}
                      />
                    </View>
                  )}
                </FieldGroup>
              </>
            )}

            {/* ── Step: Review ── */}
            {step === 'review' && (
              <>
                <View style={s.review} onLayout={(e) => setReviewWidth(e.nativeEvent.layout.width)}>
                  <View style={s.reviewTop}>
                    {previewUri && coverMediaType === 'video'
                      ? <VideoThumbnail posterUri={previewUri} accessibilityLabel="Cover video" style={s.reviewPicture} />
                      : previewUri && coverMediaType === 'image'
                        ? <Image source={{ uri: previewUri }} style={s.reviewPicture} resizeMode="cover" />
                        : <EventPhoto category={category} shade="none" width={600} style={s.reviewPicture} />}
                    <PhotoShade shade="hero" />
                    <HangingName name={title} room={reviewWidth - 44} most={42} />
                  </View>
                  <TicketTear ground={brand.paper} line="#5A5A62" />
                  <View style={s.reviewWhen}>
                    <Text style={s.reviewDate}>{formatDateTimeReview(startDateStr, startTime, zone)}</Text>
                    {endDateStr ? <Text style={s.reviewEnd}>{'Ends: ' + formatDateTimeReview(endDateStr, endTime, zone)}</Text> : null}
                    {locationName ? <Text style={s.reviewPlace}>{formatEventLocation(locationName, city)}</Text> : null}
                  </View>
                </View>
                {description ? <Text style={s.reviewText}>{description}</Text> : null}
                <View>
                  <Fact icon={Eye}>{VISIBILITIES.find((v) => v.key === visibility)?.label}</Fact>
                  {maxAttendees ? <Fact icon={Users}>Max {maxAttendees} attendees</Fact> : null}
                </View>

                {!isEditMode && (
                  <PillButton label="Save as draft" accessibilityLabel="Save as draft" tone="soft" accessibilityState={{ busy: saving }}
                    onPress={() => handleSave(false)}
                    disabled={saving || uploadingCover}
                  />
                )}
              </>
            )}

          </FormScrollView>

          {/* Keep validation visible beside the action, even with the keyboard up. */}
          {error && !isTicketLinkRefusal(error) ? (
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.errorText}>{error}</Text>
          ) : null}
          {/* Navigation */}
          <View style={s.nav}>
            {!isFirst && <PillButton tone="soft" label="Back" onPress={prevStep} style={s.back} />}
            {isLast ? (
              <PillButton label={mainWords} accessibilityLabel={mainWords} accessibilityState={{ busy: saving }}
                onPress={() => handleSave(true)}
                disabled={saving || uploadingCover}
                style={s.main}
              />
            ) : (
              <PillButton label="Next" accessibilityLabel="Next" trailing={ArrowRight} busy={uploadingCover}
                onPress={nextStep}
                disabled={uploadingCover}
                style={s.main}
              />
            )}
          </View>
        </View>
      </View>

      {/* ── Date pickers (rendered outside ScrollView to avoid clipping) ── */}
      <GlobalCalendarPicker
        visible={calPickerFor === 'start'}
        mode="single"
        title="Start date"
        value={startDateStr ?? undefined}
        minDate={todayISO}
        allowPast={false}
        onConfirm={(iso) => { setStartDateStr(iso as string); setCalPickerFor(null); }}
        onCancel={() => setCalPickerFor(null)}
      />
      <GlobalCalendarPicker
        visible={calPickerFor === 'end'}
        mode="single"
        title="End date"
        value={endDateStr ?? undefined}
        minDate={startDateStr ?? todayISO}
        allowPast={false}
        onConfirm={(iso) => { setEndDateStr(iso as string); setCalPickerFor(null); }}
        onCancel={() => setCalPickerFor(null)}
      />
      <GlobalTimePicker
        visible={timePickerFor === 'start'}
        title="Start time"
        value={startTime}
        allowClear
        onChange={(v) => { setStartTime(v); }}
        onClose={() => setTimePickerFor(null)}
      />
      <GlobalTimePicker
        visible={timePickerFor === 'end'}
        title="End time"
        value={endTime}
        allowClear
        onChange={(v) => { setEndTime(v); }}
        onClose={() => setTimePickerFor(null)}
      />
    </KeyboardSafeScrollView>
  );
}

const s = StyleSheet.create({
  kav:        { position: 'absolute', inset: 0, zIndex: 100 },
  backdrop:   { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)', justifyContent: 'flex-end' },
  sheet:      { width: '100%', maxWidth: 620, alignSelf: 'center', backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingTop: 20, maxHeight: '92%' },
  body:       { paddingHorizontal: PAGE_EDGE, paddingTop: 18, paddingBottom: 32, gap: 28 },
  pressed:    { transform: [{ scale: 0.985 }], opacity: 0.88 },
  titleInput: { minHeight: 64, fontSize: 21, fontWeight: '700', letterSpacing: -0.6 },
  titleAsk:   { fontSize: 17, fontWeight: '600', letterSpacing: -0.35 },
  pair:       { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  tiles:      { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  half:       { flexGrow: 1, flexBasis: 110 },
  to:         { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.secondary },
  price:      { flexGrow: 1, minHeight: 60 },

  cover:        { borderRadius: corner.tile, overflow: 'hidden', aspectRatio: aspect.wide },
  coverPicture: { width: '100%', height: '100%' },
  coverRemove:  { position: 'absolute', top: 12, right: 12 },
  coverBadge:   { position: 'absolute', bottom: 12, left: 12, flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 18, backgroundColor: brand.paper, paddingHorizontal: 13, paddingVertical: 8 },
  coverBadgeText: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.2, color: brand.ink },
  changed:      { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, borderRadius: 20, backgroundColor: brand.tint, paddingLeft: 18, paddingRight: 6, paddingVertical: 10 },
  changedText:  { flexGrow: 1, flexShrink: 1, flexBasis: 120, fontSize: 15, lineHeight: 21, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  changedClose: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },

  linkRefusal:     { gap: 10 },
  linkRefusalText: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: FAULT },

  review:       { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  reviewTop:    { minHeight: 270, justifyContent: 'flex-end', paddingHorizontal: 22, paddingTop: 80, paddingBottom: 14 },
  reviewPicture: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, width: undefined, height: undefined },
  reviewWhen:   { paddingHorizontal: 22, paddingTop: 4, paddingBottom: 24, gap: 8 },
  reviewDate:   { fontSize: 21, lineHeight: 27, fontWeight: '800', letterSpacing: -0.6, color: brand.paper, fontVariant: ['tabular-nums'] },
  reviewEnd:    { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.3, color: brand.onInk, fontVariant: ['tabular-nums'] },
  reviewPlace:  { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.3, color: brand.paper },
  reviewText:   { fontSize: 17, lineHeight: 25, letterSpacing: -0.3, color: brand.ink },

  errorText:  { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: FAULT, paddingHorizontal: PAGE_EDGE, paddingTop: 12 },
  nav:        { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 14 },
  back:       { paddingHorizontal: 26 },
  main:       { flex: 1 },
});
