import React, { useState, useCallback, useRef, useEffect } from 'react'; import { showAlert } from '../../src/lib/showAlert.ts';
import { View, Text, TextInput, Pressable, ActivityIndicator, StyleSheet, Switch, Image } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { router } from 'expo-router';
import { CalendarDays, MapPin, X, Sparkles, ImagePlus } from 'lucide-react-native';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { useSession } from '../../src/context/SessionContext';
import { createTrip, updateTrip } from '../../src/services/trips'; import { tripDestinationGeo } from '../../src/lib/tripDestinationGeo.ts';
import { draftTripFromText } from '../../src/services/tripIntel';
import { GlobalCalendarPicker } from '../../src/components/selectors/GlobalCalendarPicker';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { DestinationListEditor, type DestinationEntry } from '../../src/components/trip/DestinationListEditor';
import { addDestination } from '../../src/services/tripDestinations';
import { color, space, radius, type as t } from '../../src/theme/tokens';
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
import { useMediaPicker } from '../../src/hooks/useMediaPicker.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../src/lib/errorCopy.ts'; import { tr } from '../../src/i18n/index.ts'; import { nameList, placeToShow } from '../../src/lib/tripEventWords.ts';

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

  // Synchronous guard: prevents re-entry on a rapid double-tap before the
  // setBusy(true) state update has caused a re-render and updated the
  // Pressable's `disabled` prop. Unlike the React state flag, a ref update
  // is immediate and visible within the same JS turn.
  const saveLock = useRef(false);

  // ── Cover photo picker ────────────────────────────────────────────────────
  const pickCover = useCallback(async () => {
    const assets = await pickMedia({ title: tr('trips.addCoverPhoto'), mediaTypes: ['images'], quality: 0.9 });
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
        showAlert(tr('trips.uploadFailed'), errorCopy(upload.message, tr('trips.couldNotUploadPhotoTryAgain')));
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
        setNlError(tr('trips.preFillNotAvailableRightNowFill'));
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
          ? tr('trips.couldNotGenerateDraftFillFormManually')
          : tr('trips.preFillUnavailableRightNowFillForm'),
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
    if (!title.trim()) { setError(tr('trips.addATripName')); saveLock.current = false; return; }

    if (multiCity) {
      const activeDestinations = destinations.filter((d) => !d.removed && d.city);
      if (activeDestinations.length === 0) {
        setError(tr('trips.addLeastOneDestination'));
        saveLock.current = false;
        return;
      }
    } else if (!place) {
      setError(tr('trips.addADestination'));
      saveLock.current = false;
      return;
    }

    if (!live) { setError(tr('trips.signCreateTrip')); saveLock.current = false; return; }
    setBusy(true);
    const served = tripCreationServed({ multiCity, binding: destBinding, acceptedAiTitle: aiTitleInserted.current, title }); let outcomeReported = false; // §45 G320: the fields that served this trip
    try {
      // Use first multi-city destination as the primary, or the single place
      const primaryCity = multiCity
        ? destinations.filter((d) => !d.removed && d.city)[0]
        : null;

      const trip = await createTrip({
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
      });
      if (!trip) { setError(tr('trips.couldNotCreateTripTryAgain')); outcomeReported = true; reportServedTask(served, 'trip_created', false); return; }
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
          tr('trips.someStopsWereNotSaved'),
          tr('trips.yourTripCreatedButCouldNotAdded', { count: unsavedStops.length, unsavedStops: nameList(unsavedStops) }),
        );
      } else if (!geoSaved) {
        showAlert(
          tr('trips.mapPinNotSaved'),
          tr('trips.yourTripCreatedButPlaceMapNot'),
        );
      }
    } catch (e: any) {
      setError(errorCopy(e, tr('common.somethingWentWrong2'), UNCONFIRMED_CHANGE)); if (!outcomeReported) reportServedTask(served, 'trip_created', false);
    } finally {
      setBusy(false);
      saveLock.current = false;
    }
  }, [title, place, destBinding, live, startDate, endDate, tripNotes, checkForNewStamps, multiCity, destinations, coverUrl]);

  const startD = startDate ? fromISODate(startDate) : null;
  const endD = endDate ? fromISODate(endDate) : null; const datesText = startD && endD ? `${formatDisplayDate(startD)} – ${formatDisplayDate(endD)}` : startD ? tr('trips.from', { displayDate: formatDisplayDate(startD) }) : endD ? tr('trips.until', { displayDate: formatDisplayDate(endD) }) : tr('trips.addStartEndDates');

  return (
    <KeyboardSafeScrollView style={{ backgroundColor: color.paper }}>
      <AppHeader variant="detail" title={tr('trips.newTrip')} onBack={router.back} />

      <FormScrollView
        contentContainerStyle={{ padding: space.lg, gap: space.lg }}
        keyboardShouldPersistTaps="handled"
      >
        {/* NL draft box — hidden when draftTripFromText is unavailable (service
            returns null on 404 feature_disabled). Because draftTripFromText is
            async, we always render the box and let handleNLDraft be a no-op
            when the service is off; the box is hidden only when the feature
            flag explicitly makes the function return null (tested by mocking). */}
        <View style={styles.nlBox}>
          <Text style={styles.label}>{tr('trips.describeYourTripOptional')}</Text>
          <TextInput
            style={[styles.input, styles.nlInput]}
            placeholder={tr('trips.eGTwoWeeksJapanOctoberMix')}
            placeholderTextColor={color.faint}
            value={nlText}
            onChangeText={setNlText}
            multiline
            numberOfLines={3}
            textAlignVertical="top"
            testID="nl-input"
          />
          {nlError ? <Text style={styles.error}>{nlError}</Text> : null}
          <Pressable
            style={[styles.nlBtn, (!nlText.trim() || nlBusy) && { opacity: 0.5 }]}
            onPress={handleNLDraft}
            disabled={!nlText.trim() || nlBusy}
            testID="nl-submit"
            accessibilityLabel={tr('trips.generateTripDraftFromDescription')}
          >
            {nlBusy
              ? <ActivityIndicator size="small" color={color.onInk} />
              : <><Sparkles size={13} color={color.onInk} /><Text style={styles.nlBtnText}>{tr('trips.preFillForm')}</Text></>}
          </Pressable>
        </View>

        {/* Trip name */}
        <Field label={tr('trips.tripName')} placeholder={tr('trips.visayasJune')} value={title} onChange={setTitle} />
        <CreationAssist duplicates={titleAssist.duplicates} validation={titleAssist.validation} />
        {/* §22 — opt-in, tap-to-insert AI title suggestions (secondary to the
            §23 validation above; nothing auto-applied, degrades to nothing when off). */}
        {title.trim().length >= 1 && aiWritingOn ? (
          titleAiOptIn ? (
            <>
            <AiWritingAssist
              proposals={titleAi.proposals}
              loading={titleAi.loading}
              heading={tr('trips.aiTitleIdeas')}
              onInsert={(p) => { aiTitleInserted.current = p.insertText; setTitle(p.insertText); }}
            />
            {/* As the Compass tab does: an empty answer says so instead of the control silently vanishing. */}
            {!titleAi.loading && titleAi.proposals.length === 0 ? <Text style={styles.aiTitleNote}>{tr('trips.noAiSuggestionRightNow')}</Text> : null}
            </>
          ) : (
            <Pressable
              onPress={() => setTitleAiOptIn(true)}
              style={styles.aiTitleBtn}
              accessibilityRole="button"
              accessibilityLabel={tr('trips.suggestTripTitleAi')}
            >
              <Sparkles size={13} color={color.signal} />
              <Text style={styles.aiTitleBtnText}>{tr('trips.suggestWithAi')}</Text>
            </Pressable>
          )
        ) : null}

        {/* Destination — single or multi-city */}
        <View>
          <View style={styles.destinationHeader}>
            <Text style={styles.label}>{tr('trips.destination')}</Text>
            <View style={styles.multiCityRow}>
              <Text style={styles.multiCityLabel}>{tr('trips.multiCity')}</Text>
              <Switch
                value={multiCity}
                onValueChange={setMultiCity}
                trackColor={{ true: color.signal, false: color.haze }}
                thumbColor={color.paperRaised}
                accessibilityLabel={tr('trips.toggleMultiCityMode')}
                testID="multi-city-toggle"
              />
            </View>
          </View>

          {multiCity ? (
            <DestinationListEditor
              destinations={destinations}
              onChange={setDestinations}
            />
          ) : (
            <View style={styles.pickerField}>
              <Pressable style={styles.pickerOpen} onPress={() => setPlaceOpen(true)} accessibilityRole="button" accessibilityLabel={tr('trips.destination2', { displayName: place ? placeToShow(place) : tr('trips.chooseACity') })}>
                <MapPin size={15} color={place ? color.signal : color.faint} />
                <Text style={[styles.pickerText, !place && styles.pickerPlaceholder]} numberOfLines={1}>
                  {place ? placeToShow(place) : tr('trips.chooseACity')}
                </Text>
              </Pressable>
              {place && <Pressable style={styles.pickerClear} onPress={() => { setPlace(null); setDestBinding(null); }} accessibilityRole="button" accessibilityLabel={tr('trips.clearDestination')}>
                <X size={14} color={color.mute} />
              </Pressable>}
            </View>
          )}
        </View>

        {/* Cover photo */}
        <View>
          <Text style={styles.label}>{tr('trips.coverPhotoOptional')}</Text>
          {coverUrl ? (
            <View style={styles.coverPreview}>
              <Image source={{ uri: coverUrl }} style={styles.coverImg} resizeMode="cover" />
              <View style={styles.coverActions}>
                <Pressable
                  style={styles.coverBtn}
                  onPress={pickCover}
                  disabled={coverUploading}
                  accessibilityLabel={tr('trips.changeCoverPhoto')}
                >
                  {coverUploading
                    ? <ActivityIndicator size="small" color={color.signal} />
                    : <Text style={styles.coverBtnText}>{tr('common.change')}</Text>}
                </Pressable>
                <Pressable
                  style={[styles.coverBtn, styles.coverBtnRemove]}
                  onPress={() => setCoverUrl(null)}
                  disabled={coverUploading}
                  accessibilityLabel={tr('trips.removeCoverPhoto')}
                >
                  <Text style={[styles.coverBtnText, { color: color.mute }]}>{tr('common.remove')}</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable
              style={styles.coverPicker}
              onPress={pickCover}
              disabled={coverUploading}
              accessibilityLabel={tr('trips.addCoverPhoto')}
              testID="cover-photo-picker"
            >
              {coverUploading
                ? <ActivityIndicator size="small" color={color.signal} />
                : (
                  <>
                    <ImagePlus size={18} color={color.mute} />
                    <Text style={styles.coverPickerText}>{tr('trips.addACoverPhoto')}</Text>
                  </>
                )}
            </Pressable>
          )}
        </View>

        {/* Trip notes */}
        <View>
          <Text style={styles.label}>{tr('trips.notesOptional')}</Text>
          <TextInput
            style={[styles.input, styles.notesInput]}
            placeholder={tr('trips.addNotesRemindersDescription')}
            placeholderTextColor={color.faint}
            value={tripNotes}
            onChangeText={setTripNotes}
            multiline
            numberOfLines={4}
            textAlignVertical="top"
          />
        </View>

        {/* Dates */}
        <View>
          <Text style={styles.label}>{tr('trips.tripDatesOptional2')}</Text>
          <View style={styles.pickerField}>
            <Pressable style={styles.pickerOpen} onPress={() => setCalOpen(true)} accessibilityRole="button" accessibilityLabel={tr('trips.tripDates', { datesText })}>
              <CalendarDays size={15} color={(startDate || endDate) ? color.signal : color.faint} />
              <Text style={[styles.pickerText, !(startDate || endDate) && styles.pickerPlaceholder]}>{datesText}</Text>
            </Pressable>
            {(startDate || endDate) && <Pressable style={styles.pickerClear} onPress={() => { setStartDate(null); setEndDate(null); }} accessibilityRole="button" accessibilityLabel={tr('trips.clearTripDates')}>
              <X size={14} color={color.mute} />
            </Pressable>}
          </View>
        </View>

        {error ? <Text style={styles.error}>{error}</Text> : null}
        {!live ? <Text style={styles.hint}>{tr('trips.signSaveTripsAccount')}</Text> : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr('trips.createTrip')}
          accessibilityState={{ busy: Boolean(busy) }}
          style={[styles.create, busy && { opacity: 0.7 }]} onPress={create} disabled={busy}>
          {busy ? <ActivityIndicator color={color.onInk} /> : <Text style={styles.createText}>{tr('trips.createTrip')}</Text>}
        </Pressable>
      </FormScrollView>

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
        title={tr('trips.tripDates2')}
      />

      {/* Place picker — single-destination mode only.
          §53 flagship: sources canonical suggestions from the P1 gateway
          (assistContext) and captures the canonical binding on select. */}
      <GlobalPlacePicker
        visible={placeOpen}
        title={tr('trips.destination')}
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

function Field({
  label, placeholder, value, onChange,
}: { label: string; placeholder: string; value: string; onChange: (v: string) => void }) {
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={styles.input}
        placeholder={placeholder}
        placeholderTextColor={color.faint}
        value={value}
        onChangeText={onChange}
        autoCapitalize="words"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  label: { ...t.stamp, fontFamily: 'Courier', color: color.mute, marginBottom: space.sm },
  input: {
    ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink,
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
    borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  nlBox: { gap: space.sm },
  nlInput: { height: 80, paddingTop: space.md },
  nlBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
    backgroundColor: color.ink, paddingVertical: space.sm, borderRadius: radius.md,
  },
  nlBtnText: { ...t.small, fontWeight: '700', color: color.onInk, flexShrink: 1 },
  aiTitleBtn: {
    flexDirection: 'row', alignSelf: 'flex-start', alignItems: 'center', gap: 5,
    paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth, borderColor: color.haze, backgroundColor: color.paperRaised,
    marginTop: space.xs,
  },
  aiTitleBtnText: { ...t.small, fontWeight: '700', color: color.signal },
  aiTitleNote: { ...t.small, color: color.mute, marginTop: space.xs },
  destinationHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.sm },
  multiCityRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  multiCityLabel: { ...t.small, color: color.mute, fontWeight: '600' },
  pickerField: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
    borderRadius: radius.md, minHeight: 50,
  },
  // Open and clear are siblings: each is its own 48pt target, and clearing never opens the picker.
  pickerOpen: {
    flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm,
    paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: 48,
  },
  pickerClear: { width: 48, minHeight: 48, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  pickerText: { flex: 1, ...t.body, color: color.ink },
  pickerPlaceholder: { color: color.faint },
  notesInput: { height: 100, paddingTop: space.md },
  coverPreview: { borderRadius: radius.md, overflow: 'hidden' },
  coverImg: { width: '100%', height: 160 },
  coverActions: { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
  coverBtn: {
    flex: 1, paddingHorizontal: space.xs, paddingVertical: space.sm, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, alignItems: 'center',
    backgroundColor: color.paperRaised,
  },
  coverBtnRemove: {},
  coverBtnText: { ...t.small, textAlign: 'center', color: color.ink, fontWeight: '600' },
  coverPicker: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: space.sm, borderWidth: 1, borderColor: color.haze, borderStyle: 'dashed',
    borderRadius: radius.md, paddingVertical: space.lg,
    backgroundColor: color.paperRaised,
  },
  coverPickerText: { ...t.small, color: color.mute, flexShrink: 1 },
  error: { ...t.small, color: color.signal, fontWeight: '600' },
  hint: { ...t.small, color: color.mute },
  create: {
    backgroundColor: color.ink, paddingVertical: space.md,
    borderRadius: radius.pill, alignItems: 'center', marginTop: space.sm,
  },
  createText: { ...t.body, fontWeight: '700', color: color.onInk },
});
