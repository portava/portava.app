import React, { useState, useCallback, useRef, useEffect } from 'react'; import { showAlert } from '../../src/lib/showAlert.ts';
import { View, Text, StyleSheet, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Sparkles } from 'lucide-react-native';
import { useSession } from '../../src/context/SessionContext';
import { createTrip, updateTrip } from '../../src/services/trips'; import { tripDestinationGeo } from '../../src/lib/tripDestinationGeo.ts'; import { intentKey } from '../../src/features/trips/shared/tripApi.ts';
import { draftTripFromText } from '../../src/services/tripIntel';
import { GlobalCalendarPicker } from '../../src/components/selectors/GlobalCalendarPicker';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { DestinationListEditor, type DestinationEntry } from '../../src/components/trip/DestinationListEditor';
import { addDestination } from '../../src/services/tripDestinations';
import {
  CoverChosen, CoverEmpty, DaysTicket, FormBlock, FormBody, FormFoot, MultiCityChoice, NameField, NotesField, PlaceAnswer, PlaceHero,
  PageClock,
} from '../../src/components/trip/TripFormParts.tsx';
import { FieldHint, SettingsButton, TextField } from '../../src/components/settings/SettingsUI.tsx';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { formatDisplayDate, fromISODate } from '../../src/lib/dateTime/formatters';
import type { Place } from '../../src/lib/location/placeTypes';
// Global Input Intelligence — Phase 2 (Geographic Core). Pure helpers only
// (registry + trip-destination hydration + binding type); no RN/network here.
import { registerGeographicFields, GEO_FIELD_IDS } from '../../src/platform/input-assistance/geographic/geoFields.ts';
import { hydrateTripDestination } from '../../src/platform/input-assistance/geographic/tripDestination.ts';
import type { CanonicalPlaceBinding } from '../../src/platform/input-assistance/geographic/canonicalBinding.ts';
// Global Input Intelligence — Phase 5 (Creation). Inline, NON-BLOCKING §23
// validation on the trip title (e.g. date-conflict explanation). A trip is not a
// deduped entity kind, so this surfaces validation only. Degrades to nothing when
// the (parallel-PR) endpoint is absent; never blocks or changes submit.
import { useScreenFocused } from '../../src/hooks/useScreenFocused.ts';
import { useCreationAssistance } from '../../src/hooks/useCreationAssistance.ts';
import { CreationAssist, AiWritingAssist, CREATION_FIELD_IDS, reportServedTask, tripCreationServed } from '../../src/platform/input-assistance';
// Global Input Intelligence — Phase 7 (Compass + AI). OPT-IN, provenance-marked
// AI title suggestions (§22): nothing is requested until the traveler taps
// "Suggest with AI", nothing is auto-applied (tap-to-insert into the editable
// field), and the whole surface degrades to nothing when the AI flag is off.
import { useAiWritingAssist } from '../../src/hooks/useAiWritingAssist.ts';
import { useStampToast } from '../../src/components/stamps/StampEarnedToast'; import { useFeatureFlags } from '../../src/context/FeatureFlagsContext.tsx';
import { uploadMedia, type PickedMedia } from '../../src/services/media.ts';
import { useMediaPicker } from '../../src/hooks/useMediaPicker.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../src/lib/errorCopy.ts';

export default function NewTrip() {
  const { pickMedia } = useMediaPicker();
  const { configured, isAuthed } = useSession();
  const live = configured && isAuthed;
  const focused = useScreenFocused();
  const { checkForNewStamps } = useStampToast();

  // ── NL draft box ──────────────────────────────────────────────────────────
  const [nlText, setNlText] = useState('');
  const [nlBusy, setNlBusy] = useState(false);
  const [nlError, setNlError] = useState<string | null>(null);

  // Register the geographic field policies once (§5/§52 — idempotent).
  useEffect(() => { registerGeographicFields(); }, []);

  // ── Single-destination form fields ────────────────────────────────────────
  const [title, setTitle] = useState('');
  const [place, setPlace] = useState<Place | null>(null);
  // §17/§53 — canonical binding captured when the destination is picked
  // (city id + country + timezone + coordinates). Dependent fields can inherit it.
  const [destBinding, setDestBinding] = useState<CanonicalPlaceBinding | null>(null);
  const [startDate, setStartDate] = useState<string | null>(null);
  const [endDate, setEndDate] = useState<string | null>(null);
  const [tripNotes, setTripNotes] = useState('');

  // §23 — inline, NON-BLOCKING validation on the trip title. A trip is not a
  // deduped entity kind (allowedKinds: [] → no duplicate rows), so this surfaces
  // validation only — e.g. a date conflict with the viewer's existing trips, using
  // the candidate window below. Degrades to nothing when the endpoint is absent.
  const titleAssist = useCreationAssistance({
    context: 'trip_title',
    fieldId: CREATION_FIELD_IDS.tripTitle,
    // This field's deterministic rule compares dates. Title wording is used
    // only by the separately opted-in writing action below.
    text: '',
    enabled: focused && live && !!(startDate || endDate),
    allowedKinds: [],
    sessionContext: {
      surface: 'trip_create',
      startDate: startDate ?? undefined,
      endDate: endDate ?? undefined,
    },
  });

  // §22 — OPT-IN AI title suggestions. Off until the traveler taps the button;
  // the coarse (city-level) draft feeds the model, never coordinates (§29).
  const [titleAiOptIn, setTitleAiOptIn] = useState(false); const aiTitleInserted = useRef<string | null>(null); const aiWritingOn = useFeatureFlags().isEnabled('compass_ai_writing_enabled'); // §45 G320: the AI proposal accepted into the title; the AI title button exists only while the server's AI-writing flag is on (off in production 2026-10-22: tapping it drafted nothing and the control vanished)
  const titleAi = useAiWritingAssist({
    context: 'trip_title',
    fieldId: CREATION_FIELD_IDS.tripTitle,
    text: title,
    optedIn: titleAiOptIn && aiWritingOn,
    enabled: focused && live,
    city: destBinding?.city ?? null,
    draft: {
      city: destBinding?.city ?? undefined,
      country: destBinding?.country ?? undefined,
      startDate: startDate ?? undefined,
      endDate: endDate ?? undefined,
    },
    sessionContext: { surface: 'trip_create' },
  });

  // ── Multi-city ────────────────────────────────────────────────────────────
  const [multiCity, setMultiCity] = useState(false);
  const [destinations, setDestinations] = useState<DestinationEntry[]>([]);

  // ── Cover photo ───────────────────────────────────────────────────────────
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [coverImageDims, setCoverImageDims] = useState<{ width: number | null; height: number | null } | null>(null);
  const [coverUploading, setCoverUploading] = useState(false);

  // ── Save state ────────────────────────────────────────────────────────────
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [calOpen, setCalOpen] = useState(false);
  const [placeOpen, setPlaceOpen] = useState(false);

  const page = useRef<ScrollView>(null);

  // Synchronous guard: prevents re-entry on a rapid double-tap before the
  // setBusy(true) state update has caused a re-render and updated the
  // Pressable's `disabled` prop. Unlike the React state flag, a ref update
  // is immediate and visible within the same JS turn.
  const saveLock = useRef(false); const tap = useRef({ key: '', content: '' }); // the key of the last try and what it sent: the same form tried again is the same trip, a changed one is another

  // ── Cover photo picker ────────────────────────────────────────────────────
  const pickCover = useCallback(async () => {
    const assets = await pickMedia({ title: 'Add cover photo', mediaTypes: ['images'], quality: 0.9 });
    if (!assets || assets.length === 0) return;
    const asset = assets[0];
    const picked: PickedMedia = {
      uri: asset.uri,
      type: 'image',
      fileName: asset.fileName ?? `cover_${Date.now()}.jpg`,
      mimeType: asset.mimeType ?? 'image/jpeg',
      fileSize: asset.fileSize ?? null,
      width: asset.width ?? null,
      height: asset.height ?? null,
      duration: null,
    };
    setCoverUploading(true);
    try {
      const upload = await uploadMedia(picked, { surface: 'trip' });
      if (!upload.ok || !upload.url) {
        showAlert('Upload failed', errorCopy(upload.message, 'Could not upload the photo. Try again.'));
        return;
      }
      setCoverUrl(upload.url);
      setCoverImageDims({ width: upload.width ?? null, height: upload.height ?? null });
    } finally {
      setCoverUploading(false);
    }
  }, [pickMedia]);

  // ── NL draft handler ──────────────────────────────────────────────────────
  const handleNLDraft = useCallback(async () => {
    const text = nlText.trim();
    if (!text) return;
    setNlBusy(true);
    setNlError(null);
    try {
      const result = await draftTripFromText(text);
      if (!result) {
        setNlError('Pre-fill is not available right now. Fill the form manually or try again.');
        return;
      }
      const draft = result.draft as Record<string, unknown>;
      if (typeof draft.title === 'string' && draft.title) setTitle(draft.title);

      // ── Destination pre-fill: multi-city takes priority over single ──────────
      const rawDestinations = Array.isArray(draft.destinations) ? draft.destinations : null;
      const validDestinations = rawDestinations
        ? (rawDestinations as Array<Record<string, unknown>>)
            .filter((d) => typeof d.city === 'string' && d.city)
        : null;

      if (validDestinations && validDestinations.length > 1) {
        // Multi-city: switch toggle on and populate DestinationListEditor
        setMultiCity(true);
        setDestinations(
          validDestinations.map((d) => ({
            key: `dest-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            city: d.city as string,
            country: typeof d.country === 'string' && d.country ? d.country : undefined,
            arrivalDate: typeof d.arrivalDate === 'string' && d.arrivalDate ? d.arrivalDate : undefined,
            departureDate: typeof d.departureDate === 'string' && d.departureDate ? d.departureDate : undefined,
          })),
        );
      } else if (validDestinations && validDestinations.length === 1) {
        // Single destination from the array — stay in single mode.
        // hydrateTripDestination builds a well-formed Place (real id + fields)
        // instead of the old `{…} as Place` with null id/lat/lng, so the value
        // can be canonically resolved on save rather than persisted raw.
        const d = validDestinations[0];
        const city = d.city as string;
        const country = typeof d.country === 'string' && d.country ? d.country : undefined;
        setPlace(hydrateTripDestination(city, country));
        setDestBinding(null);
      } else if (typeof draft.destinationCity === 'string' && draft.destinationCity) {
        // Existing single-destination fallback path.
        const city = draft.destinationCity as string;
        const country = typeof draft.destinationCountry === 'string' ? draft.destinationCountry : undefined;
        setPlace(hydrateTripDestination(city, country));
        setDestBinding(null);
      }

      if (typeof draft.startDate === 'string') setStartDate(draft.startDate);
      if (typeof draft.endDate === 'string') setEndDate(draft.endDate);
      if (typeof draft.notes === 'string') setTripNotes(draft.notes);
      if (typeof draft.tripNotes === 'string') setTripNotes(draft.tripNotes);
      page.current?.scrollTo?.({ y: 0, animated: true }); // what was filled in stands above the box that filled it
    } catch (err) {
      // AN OUTAGE IS NOT A VERDICT ON THE USER'S SENTENCE.
      // This catch used to set one message for everything, so a missing API
      // key, a 429, a provider 500 or a dropped connection all rendered as
      // "Could not generate a draft" — telling someone their words were
      // unusable when the extractor never ran.
      //
      // `draftTripFromText` throws an Error whose message IS the server's
      // error code, and exactly one of those codes means "we read your text
      // and could not make a draft from it": `invalid_payload`. Every other
      // code — degraded_unavailable (503, retryable), server_not_configured,
      // upstream_error, rate_limited — and every transport failure that never
      // reached the server at all mean the draft service did not run. The
      // default therefore points at the service, not at the traveller: being
      // wrong in that direction costs a needless retry, while being wrong in
      // the other direction tells a user something false about themselves.
      const code = err instanceof Error ? err.message : '';
      setNlError(
        code === 'invalid_payload'
          ? 'Could not generate a draft. Fill the form manually.'
          : 'Pre-fill is unavailable right now. Fill the form manually or try again.',
      );
    } finally {
      setNlBusy(false);
    }
  }, [nlText]);

  // ── Create trip ───────────────────────────────────────────────────────────
  const create = useCallback(async () => {
    // Synchronous guard — checked before any async work or React state update.
    // setBusy(true) below is async (deferred until next render), so a rapid
    // double-tap could bypass the `disabled={busy}` check and re-enter this
    // handler before the button has re-rendered as disabled.
    if (saveLock.current) return;
    saveLock.current = true;

    setError(null);
    if (!title.trim()) { setError('Add a trip name.'); saveLock.current = false; return; }

    if (multiCity) {
      const activeDestinations = destinations.filter((d) => !d.removed && d.city);
      if (activeDestinations.length === 0) {
        setError('Add at least one destination.');
        saveLock.current = false;
        return;
      }
    } else if (!place) {
      setError('Add a destination.');
      saveLock.current = false;
      return;
    }

    if (!live) { setError('Sign in to create a trip.'); saveLock.current = false; return; }
    setBusy(true);
    const served = tripCreationServed({ multiCity, binding: destBinding, acceptedAiTitle: aiTitleInserted.current, title }); let outcomeReported = false; // §45 G320: the fields that served this trip
    try {
      // Use first multi-city destination as the primary, or the single place
      const primaryCity = multiCity
        ? destinations.filter((d) => !d.removed && d.city)[0]
        : null;

      const wanted: Parameters<typeof createTrip>[0] = {
        title: title.trim(),
        // Prefer the canonical binding's spelling when the destination was picked
        // (§53), else the place fields, else the multi-city primary.
        destinationCity: primaryCity?.city ?? (destBinding?.city ?? place?.city ?? place?.name ?? ''),
        destinationCountry: primaryCity?.country ?? (destBinding?.country ?? place?.country ?? undefined),
        startDate: startDate ?? undefined,
        endDate: endDate ?? undefined,
        status: 'planning',
        visibility: 'private',
        tripNotes: tripNotes.trim() || null,
        coverUrl: coverUrl ?? undefined,
        coverImageWidth:  coverImageDims?.width  ?? undefined,
        coverImageHeight: coverImageDims?.height ?? undefined,
      }; const content = JSON.stringify(wanted); if (tap.current.content !== content) tap.current = { key: intentKey('trip-create'), content }; const trip = await createTrip(wanted, tap.current.key);
      if (!trip) { setError('Could not create the trip. Try again.'); outcomeReported = true; reportServedTask(served, 'trip_created', false); return; }
      outcomeReported = true; reportServedTask(served, 'trip_created', true); // §45 G320: the trip exists from here on (a no-op without outcome-learning consent)
      // Persist ALL multi-city destinations to trip_destinations (including stop 0).
      // The primary trip fields (destination_city/country) hold a copy for legacy
      // single-destination display; the canonical ordered list lives in trip_destinations
      // so edit-screen hydration via listDestinations() returns all stops.
      //
      // The trip EXISTS from here on (census-trips §79). A stop that did not
      // save — refused (null) or thrown — is named once the trip is open; it
      // must never reach the catch below, which would call a created trip a
      // failure and invite a second tap (a duplicate trip).
      const unsavedStops: string[] = [];
      if (multiCity) {
        const active = destinations.filter((d) => !d.removed && d.city);
        for (let i = 0; i < active.length; i++) {
          const d = active[i];
          let saved = false;
          try {
            saved = (await addDestination(trip.id, {
              city: d.city,
              country: d.country,
              lat: d.lat,
              lng: d.lng,
              placeId: d.placeId,
              arrivalDate: d.arrivalDate,
              departureDate: d.departureDate,
              position: i + 1,
            })) !== null;
          } catch { saved = false; }
          if (!saved) unsavedStops.push(d.city);
        }
      }

      // The create route stores only the city and country, so the destination's
      // point, canonical id and zone go in a follow-up PATCH; without it the trip
      // is never on the map (lib/tripDestinationGeo.ts). The trip exists either
      // way, so a failure here is said once the trip is open, like a lost stop.
      const geo = primaryCity
        ? tripDestinationGeo({ lat: primaryCity.lat, lng: primaryCity.lng, canonicalId: primaryCity.placeId })
        : tripDestinationGeo(destBinding, place);
      let geoSaved = true;
      if (geo) {
        try { geoSaved = (await updateTrip(trip.id, geo)) !== null; } catch { geoSaved = false; }
      }

      checkForNewStamps(2000);
      router.replace(`/trip/${trip.id}`);
      if (unsavedStops.length > 0) {
        showAlert(
          'Some stops were not saved',
          `Your trip was created, but ${unsavedStops.join(', ')} could not be added. Add ${unsavedStops.length === 1 ? 'it' : 'them'} from Edit trip.`,
        );
      } else if (!geoSaved) {
        showAlert(
          'Map pin not saved',
          'Your trip was created, but its place on the map was not saved. Pick the destination again in Edit trip.',
        );
      }
    } catch (e: any) {
      setError(errorCopy(e, 'Something went wrong.', UNCONFIRMED_CHANGE)); if (!outcomeReported) reportServedTask(served, 'trip_created', false);
    } finally {
      setBusy(false);
      saveLock.current = false;
    }
  }, [title, place, destBinding, live, startDate, endDate, tripNotes, checkForNewStamps, multiCity, destinations, coverUrl]);

  const startD = startDate ? fromISODate(startDate) : null;
  const endD = endDate ? fromISODate(endDate) : null; const datesText = startD && endD ? `${formatDisplayDate(startD)} to ${formatDisplayDate(endD)}` : startD ? `From ${formatDisplayDate(startD)}` : endD ? `Until ${formatDisplayDate(endD)}` : 'Add start & end dates';

  // What is missing is marked, and the form goes there: the button that found it stands at the foot of a long page.
  const wrong = error === 'Add a trip name.' && !title.trim() ? 'name'
    : (error === 'Add a destination.' && !place) || (error === 'Add at least one destination.' && !destinations.some((d) => !d.removed && d.city)) ? 'place' : null;
  const nameAt = useRef(0), bodyAt = useRef(0); const [past, setPast] = useState(false);
  useEffect(() => {
    if (wrong) page.current?.scrollTo?.({ y: wrong === 'place' ? 0 : Math.max(0, bodyAt.current + nameAt.current - 24), animated: true });
  }, [wrong]);
  const stops = destinations.filter((d) => !d.removed && d.city).map((d) => d.city);
  const cities = multiCity ? stops : place ? [place.city ?? place.name ?? place.displayName] : [];

  return (
    <KeyboardSafeScrollView style={{ backgroundColor: brand.paper }}>
      <PageClock past={past} />
      <FormScrollView ref={page} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} scrollEventThrottle={32}
        onScroll={(e: NativeSyntheticEvent<NativeScrollEvent>) => setPast(bodyAt.current > 0 && e.nativeEvent.contentOffset.y > bodyAt.current - 40)}>
        {/* Destination: the one question a trip begins with. Single or multi-city. */}
        <PlaceHero title="New trip" onBack={() => returnToPreviousScreen('/(tabs)/trips')} cities={cities} scene="wing"
          onLayout={(e: LayoutChangeEvent) => { bodyAt.current = e.nativeEvent.layout.height; }}>
          {multiCity ? null : (
            <PlaceAnswer name={place ? place.displayName : null} wrong={wrong === 'place'}
              onOpen={() => setPlaceOpen(true)} onClear={() => { setPlace(null); setDestBinding(null); }} />
          )}
          <MultiCityChoice value={multiCity} onChange={setMultiCity} testID="multi-city-toggle" />
        </PlaceHero>

        <FormBody>
          {multiCity ? (
            <FormBlock title="Your stops" hint="In the order you travel.">
              <DestinationListEditor
                destinations={destinations}
                onChange={setDestinations}
              />
            </FormBlock>
          ) : null}

          <FormBlock title="Trip dates" hint={startDate || endDate ? undefined : 'Optional. You can pick them later.'}>
            <DaysTicket start={startDate} end={endDate} text={datesText} onOpen={() => setCalOpen(true)}
              onClear={() => { setStartDate(null); setEndDate(null); }} />
          </FormBlock>

          <FormBlock title="Trip name" onLayout={(e) => { nameAt.current = e.nativeEvent.layout.y; }}>
            <NameField placeholder="Visayas, June" accessibilityLabel="Trip name" value={title} onChangeText={setTitle} wrong={wrong === 'name'} />
            <CreationAssist duplicates={titleAssist.duplicates} validation={titleAssist.validation} />
            {/* §22 — opt-in, tap-to-insert AI title suggestions (secondary to the
                §23 validation above; nothing auto-applied, degrades to nothing when off). */}
            {title.trim().length >= 1 && aiWritingOn ? (
              titleAiOptIn ? (
                <>
                <AiWritingAssist
                  proposals={titleAi.proposals}
                  loading={titleAi.loading}
                  heading="AI title ideas"
                  onInsert={(p) => { aiTitleInserted.current = p.insertText; setTitle(p.insertText); }}
                />
                {/* As the Compass tab does: an empty answer says so instead of the control silently vanishing. */}
                {!titleAi.loading && titleAi.proposals.length === 0 ? <FieldHint>No AI suggestion right now.</FieldHint> : null}
                </>
              ) : (
                <SettingsButton small tone="quiet" icon={Sparkles} label="Suggest with AI" accessibilityLabel="Suggest a trip title with AI" onPress={() => setTitleAiOptIn(true)} />
              )
            ) : null}
          </FormBlock>

          {/* NL draft box — hidden when draftTripFromText is unavailable (service
              returns null on 404 feature_disabled). Because draftTripFromText is
              async, we always render the box and let handleNLDraft be a no-op
              when the service is off; the box is hidden only when the feature
              flag explicitly makes the function return null (tested by mocking). */}
          <View style={styles.nlBox}>
            <Text style={styles.nlTitle}>Describe your trip (optional)</Text>
            <Text style={styles.nlText}>Write it in your own words and the fields above are filled in for you to check.</Text>
            <TextField
              style={styles.nlInput}
              placeholder="e.g. Two weeks in Japan in October, mix of Tokyo and Kyoto…" accessibilityLabel="Describe your trip (optional)"
              value={nlText}
              onChangeText={setNlText}
              multiline
              numberOfLines={3}
              textAlignVertical="top"
              testID="nl-input"
            />
            {nlError ? <FieldHint tone="error">{nlError}</FieldHint> : null}
            <SettingsButton tone="ink" icon={Sparkles} label="Pre-fill form" accessibilityLabel="Generate trip draft from description"
              onPress={handleNLDraft} busy={nlBusy} disabled={!nlText.trim() || nlBusy} testID="nl-submit" />
          </View>

          <FormBlock title="Cover photo" hint="Optional.">
            {coverUrl ? (
              <CoverChosen uri={coverUrl} onChange={pickCover} onRemove={() => setCoverUrl(null)} busy={coverUploading}
                changeLabel="Change cover photo" removeLabel="Remove cover photo" />
            ) : (
              <CoverEmpty city={cities[0]} scene="coast" words="Add a cover photo" onPress={pickCover} busy={coverUploading}
                accessibilityLabel="Add cover photo" testID="cover-photo-picker" />
            )}
          </FormBlock>

          <FormBlock title="Notes" hint="Optional.">
            <NotesField placeholder="Add notes, reminders, or a description…" accessibilityLabel="Notes (optional)" value={tripNotes} onChangeText={setTripNotes} />
          </FormBlock>
        </FormBody>
      </FormScrollView>

      <FormFoot error={error} hint={live ? null : 'Sign in to save trips to your account.'} label="Create trip" busy={busy} onPress={create} />

      {/* Calendar picker — range mode */}
      <GlobalCalendarPicker
        mode="range"
        visible={calOpen}
        value={{ start: startDate, end: endDate }}
        allowPast
        onConfirm={({ start, end }) => {
          setStartDate(start);
          setEndDate(end);
          setCalOpen(false);
        }}
        onCancel={() => setCalOpen(false)}
        title="Trip Dates"
      />

      {/* Place picker — single-destination mode only.
          §53 flagship: sources canonical suggestions from the P1 gateway
          (assistContext) and captures the canonical binding on select. */}
      <GlobalPlacePicker
        visible={placeOpen}
        title="Destination"
        allowGPS={false}
        usedFor="trip_destination"
        assistContext="trip_destination"
        assistFieldId={GEO_FIELD_IDS.tripDestination}
        sessionContext={{ surface: 'trip_new' }}
        onCanonicalBinding={setDestBinding}
        onSelect={(p) => setPlace(p)}
        onClose={() => setPlaceOpen(false)}
      />
    </KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({
  nlBox: { gap: 14, backgroundColor: brand.soft, borderRadius: corner.card, padding: 20 },
  nlTitle: { ...voice.card, color: brand.ink },
  nlText: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, marginTop: -8 },
  nlInput: { minHeight: 96, paddingTop: 14 },
});
