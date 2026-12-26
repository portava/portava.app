import React, { useState, useEffect, useCallback, useRef } from 'react'; import { showAlert } from '../../src/lib/showAlert.ts';
import {
  View, Text, TextInput, Pressable, ActivityIndicator,
  StyleSheet, Image, Switch,
} from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { useMediaPicker } from '../../src/hooks/useMediaPicker.ts';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { CalendarDays, MapPin, X, ImagePlus, Film } from 'lucide-react-native';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { useSession } from '../../src/context/SessionContext';
import { getTrip, updateTrip, getTripMemberRole, type TripRow } from '../../src/services/trips';
import { uploadMedia, type PickedMedia } from '../../src/services/media'; import { readTripPlace } from '../../src/features/trips/lifecycle/tripLifecycle.ts';
import { VIDEO_MAX_DURATION_SECONDS } from '../../src/constants/mediaLimits';
import { GlobalCalendarPicker } from '../../src/components/selectors/GlobalCalendarPicker';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { DestinationListEditor, type DestinationEntry } from '../../src/components/trip/DestinationListEditor';
import { listDestinations } from '../../src/services/tripDestinations';
import { TryAgain } from '../../src/components/ui/TryAgain';
import { VideoThumbnail } from '../../src/components/ui/VideoThumbnail';
import { color, space, radius, type as t } from '../../src/theme/tokens';
import { formatDisplayDate, fromISODate } from '../../src/lib/dateTime/formatters';
import type { Place } from '../../src/lib/location/placeTypes';
import { resolveCanonicalPlace } from '../../src/lib/location/resolveCanonical'; import { tripDestinationGeoForEdit } from '../../src/lib/tripDestinationGeo.ts';
// Global Input Intelligence — Phase 2 (Geographic Core).
import { registerGeographicFields, GEO_FIELD_IDS } from '../../src/platform/input-assistance/geographic/geoFields.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../src/lib/errorCopy.ts';
import {
  hydrateTripDestination,
  prepareTripDestinationForSave,
} from '../../src/platform/input-assistance/geographic/tripDestination.ts';
import type { CanonicalPlaceBinding } from '../../src/platform/input-assistance/geographic/canonicalBinding.ts';
import type { TripVisibility } from '../../src/types/models'; import { tr as trText } from '../../src/i18n/index.ts'; import { placeToShow } from '../../src/lib/tripEventWords.ts';

const VISIBILITY_OPTIONS: { value: TripVisibility; label: string }[] = [
  { value: 'private', label: trText('common.private') },
  { value: 'buddies', label: trText('trips.buddiesOnly') },
  { value: 'public', label: trText('common.public') },
];

export default function EditTrip() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { configured, isAuthed, userId, sessionRevision } = useSession();
  const viewer = configured && isAuthed ? userId : null;
  return <TripEditor key={JSON.stringify([id, viewer, sessionRevision])} id={id} userId={viewer} />;
}

function TripEditor({ id, userId }: { id: string; userId: string | null }) {
  const navigation = useNavigation();
  const { pickMedia } = useMediaPicker();
  const leaveEditor = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/trips' as any);
  };
  const live = !!userId;
  // Retire deferred work before the next account or trip can interact with this form.
  const active = useRef(false);
  React.useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const [loading, setLoading] = useState(true);
  const [notOwner, setNotOwner] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [place, setPlace] = useState<Place | null>(null);
  // §17/§53 — canonical binding captured when the destination is re-picked.
  const [destBinding, setDestBinding] = useState<CanonicalPlaceBinding | null>(null); const storedHasPoint = useRef(false); // lib/tripDestinationGeo.ts
  const [startDate, setStartDate] = useState<string | null>(null);
  const [endDate, setEndDate] = useState<string | null>(null); const datesSent = useRef(false); // an unacknowledged save may have landed, so a retry states the dates again
  const [visibility, setVisibility] = useState<TripVisibility>('private');
  const [tripNotes, setTripNotes] = useState('');
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [coverMediaType, setCoverMediaType] = useState<'image' | 'video' | null>(null);
  const [coverImageDims, setCoverImageDims] = useState<{ width: number | null; height: number | null } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [calOpen, setCalOpen] = useState(false);
  const [placeOpen, setPlaceOpen] = useState(false);
  // Whether non-members can see the cover image (only meaningful for private/buddies trips).
  const [showHeaderPublicly, setShowHeaderPublicly] = useState(false);
  // Owner-only: nothing in the app could switch the first one on, so every
  // "Request to join" was refused. The second is on when a trip is created.
  const [isOwner, setIsOwner] = useState(false);
  const [allowJoinRequests, setAllowJoinRequests] = useState(false);
  const [showInDiscovery, setShowInDiscovery] = useState(false);

  // ── Multi-city ────────────────────────────────────────────────────────────
  const [multiCity, setMultiCity] = useState(false);
  const [destinations, setDestinations] = useState<DestinationEntry[]>([]);
  // An unreadable destinations list used to render as an EMPTY multi-city
  // editor — the trip's existing stops invisible, and the user free to re-add
  // them as duplicates against rows that are still there. Empty and unread are
  // now different, and the editor is not shown for the second.
  const [destinationsError, setDestinationsError] = useState<string | null>(null);
  const [destinationsTry, setDestinationsTry] = useState(0);

  // Synchronous guard: prevents re-entry on a rapid double-tap before the
  // setBusy(true) state update has caused a re-render and updated the
  // Pressable's `disabled` prop. Unlike the React state flag, a ref update
  // is immediate and visible within the same JS turn.
  const saveLock = useRef(false);
  const opened = useRef<{ trip: TripRow; destination: Place | null; viewer: typeof userId } | null>(null);

  // Register the geographic field policies once (§5/§52 — idempotent).
  useEffect(() => { registerGeographicFields(); }, []);

  useEffect(() => {
    if (!live) { setLoading(false); return; }
    if (!id) { setLoadError(trText('trips.tripNotFound2')); setLoading(false); return; }
    getTrip(id).then(async (tr) => {
      if (!active.current) return;
      if (!tr || tr.id !== id) { setLoadError(trText('trips.tripNotFound2')); setLoading(false); return; }
      if (tr.ownerId !== userId) {
        // Co-hosts can manage trip settings too (same permission model as
        // trip/[id].tsx's isOwnerOrCohost checks) — only block true outsiders.
        const role = await getTripMemberRole(id); // an unreadable role is 'Could not load', not 'not the owner' (§79)
        const place = role === 'co_host' ? await readTripPlace(id) : null; if (!active.current) return; // a co-host who left keeps the role on their row; only the server may read that the place ended
        if (role !== 'co_host' || (place?.state === 'ok' && !place.data.member)) { setNotOwner(true); setLoading(false); return; }
      }
      setTitle(tr.title ?? '');
      // Build a well-formed Place (real id + fields) from the stored destination
      // instead of the old `{…} as Place` with null id/lat/lng. That placeholder
      // carried no canonicalId, so saving without re-picking persisted a
      // non-canonical destination (audit bug). The value is now canonically
      // resolved on save (see `save` below).
      const destination = hydrateTripDestination(tr.destinationCity, tr.destinationCountry);
      opened.current = { trip: tr, destination, viewer: userId };
      setPlace(destination);
      setDestBinding(null); storedHasPoint.current = tr.destinationLat != null && tr.destinationLng != null;
      setStartDate(tr.startDate ?? null);
      setEndDate(tr.endDate ?? null);
      setVisibility((tr.visibility as TripVisibility) ?? 'private');
      setTripNotes(tr.tripNotes ?? '');
      setCoverUrl(tr.coverUrl ?? null);
      setCoverMediaType(tr.coverMediaType ?? null);
      setShowHeaderPublicly(tr.showHeaderPublicly ?? false);
      setIsOwner(tr.ownerId === userId);
      setAllowJoinRequests(tr.allowJoinRequests);
      setShowInDiscovery(tr.showInDiscovery);
      setLoading(false);
    }).catch(() => { setLoadError(trText('trips.couldNotLoadTrip')); setLoading(false); });
  }, [id, live, userId]);

  // Load existing destinations when multi-city is toggled on
  useEffect(() => {
    if (!multiCity || !id || !live) return;
    setDestinationsError(null);
    listDestinations(id).then((rows) => {
      if (rows.length > 0) {
        setDestinations(rows.map((r) => ({
          key: `loaded-${r.id}`,
          id: r.id,
          city: r.city,
          country: r.country,
          lat: r.lat,
          lng: r.lng,
          placeId: r.place_id,
          arrivalDate: r.arrival_date,
          departureDate: r.departure_date,
        })));
      }
    }).catch(() => {
      setDestinations([]);
      setDestinationsError(trText('trips.couldntLoadTripsStopsEditingThemNow'));
    });
  }, [multiCity, id, live, destinationsTry]);

  const pickCover = useCallback(async () => {
    const assets = await pickMedia({
      title: trText('trips.addCover'),
      mediaTypes: ['images', 'videos'],
      quality: 0.9,
      videoMaxDuration: VIDEO_MAX_DURATION_SECONDS.trip,
    });
    if (!active.current || !assets || assets.length === 0) return;
    const asset = assets[0];
    const isVideo = asset.type === 'video';
    const picked: PickedMedia = {
      uri: asset.uri,
      type: isVideo ? 'video' : 'image',
      fileName: asset.fileName ?? `cover_${Date.now()}.${isVideo ? 'mp4' : 'jpg'}`,
      mimeType: asset.mimeType ?? (isVideo ? 'video/mp4' : 'image/jpeg'),
      fileSize: asset.fileSize ?? null,
      width: asset.width ?? null,
      height: asset.height ?? null,
      duration: isVideo && asset.duration ? asset.duration / 1000 : null,
    };
    setUploading(true);
    try {
      const upload = await uploadMedia(picked, { surface: 'trip' });
      if (!active.current) return;
      if (!upload.ok || !upload.url) {
        const uploadMsg =
          upload.errorKind === 'rate_limited' ? trText('trips.tooManyUploadsPleaseWaitMomentTry') :
          upload.errorKind === 'invalid_payload' ? trText('trips.thisFileCouldntReadTryDifferentPhoto') :
          errorCopy(upload.message, trText('trips.couldNotUploadCoverPleaseTryAgain'));
        showAlert(trText('trips.uploadFailed'), uploadMsg);
        return;
      }
      setCoverUrl(upload.url);
      setCoverMediaType(isVideo ? 'video' : 'image');
      setCoverImageDims({ width: upload.width ?? null, height: upload.height ?? null });
    } catch {
      if (active.current) showAlert(trText('trips.uploadFailed'), trText('trips.couldNotUploadCoverPleaseTryAgain'));
    } finally {
      setUploading(false);
    }
  }, [pickMedia]);

  const removeCover = useCallback(() => {
    setCoverUrl(null);
    setCoverMediaType(null);
    setCoverImageDims(null);
  }, []);

  const save = useCallback(async () => {
    // Synchronous guard — checked before any async work or React state update.
    // setBusy(true) below is async (deferred until next render), so a rapid
    // double-tap could bypass the `disabled={busy}` check and re-enter this
    // handler before the button has re-rendered as disabled.
    if (!active.current || saveLock.current) return;
    saveLock.current = true;

    setError(null);
    if (!title.trim()) { setError(trText('trips.tripNameIsRequired')); saveLock.current = false; return; }
    if (!place) { setError(trText('trips.destinationIsRequired')); saveLock.current = false; return; }
    if (!userId || !id) { setError(trText('trips.signEditTrips')); saveLock.current = false; return; }
    setBusy(true);
    try {
      // Canonical-resolution fix (audit bug): a destination that was hydrated
      // from stored strings (or otherwise never picked) carries no canonicalId.
      // Resolve it through the universal location registry before persisting so
      // the saved destination is canonical — not the raw text. resolveCanonical
      // is capped (~1.3s) and returns the input unchanged on any failure, so the
      // save never blocks (§38).
      // Resubmitting unrelated fields on a rename can overwrite newer settings
      // and makes the Trip Kernel record a change to the reviewed itinerary.
      const original = opened.current;
      const trip = original?.trip;
      if (!original || original.viewer !== userId || trip?.id !== id) { setError(trText('trips.reopenTripEdit')); return; }
      const sendDates = datesSent.current || startDate !== (trip.startDate ?? null) || endDate !== (trip.endDate ?? null);
      const renameOnly = title.trim() !== trip.title
        && place === original.destination && !destBinding
        && !sendDates && visibility === trip.visibility
        && tripNotes === (trip.tripNotes ?? '') && coverUrl === trip.coverUrl
        && coverMediaType === trip.coverMediaType && !coverImageDims
        && showHeaderPublicly === (trip.showHeaderPublicly ?? false)
        && allowJoinRequests === trip.allowJoinRequests && showInDiscovery === trip.showInDiscovery;
      const dest = !renameOnly && prepareTripDestinationForSave(place).needsResolution
        ? await resolveCanonicalPlace(place) : place;
      if (!active.current) return;
      if (sendDates) datesSent.current = true;
      const updated = await updateTrip(id, renameOnly ? { title: title.trim() } : {
        title: title.trim(),
        // Prefer the canonical binding's spelling when the destination was
        // re-picked (§53), else the resolved place's fields.
        destinationCity: destBinding?.city ?? dest.city ?? dest.name,
        destinationCountry: destBinding?.country ?? dest.country ?? undefined,
        // A changed schedule goes as the pair on screen (null clears); an untouched one is left out, not overwritten.
        ...(sendDates ? { startDate, endDate } : {}),
        visibility,
        tripNotes: tripNotes.trim() || null,
        // Pass null explicitly when cover was removed so the API clears cover_url.
        // Coercing to undefined would silently omit the field and leave the old cover.
        coverUrl: coverUrl,
        coverMediaType: coverMediaType,
        coverImageWidth:  coverImageDims?.width  ?? null,
        coverImageHeight: coverImageDims?.height ?? null,
        // Public trips always show header; private/buddies respect the toggle.
        showHeaderPublicly: visibility === 'public' ? true : showHeaderPublicly,
        // Sent only by the owner — they are the owner's switches (a co-host
        // reaching this screen does not see them).
        ...(isOwner ? { allowJoinRequests, showInDiscovery } : {}),
        // The destination's point, canonical id and zone (lib/tripDestinationGeo.ts):
        // the new pick's when it was picked again, else a missing point filled in.
        ...tripDestinationGeoForEdit({ repicked: destBinding !== null || place.source !== 'legacy', storedHasPoint: storedHasPoint.current }, destBinding, dest),
      }, { viewerId: userId, isCurrent: () => active.current });
      if (!active.current) return;
      if (updated?.id !== id) { setError(trText('trips.couldNotSaveChangesTryAgain')); return; }
      if (!navigation.isFocused()) return;
      // Search and direct links can open the editor without a matching detail below it.
      const stack = navigation.getState();
      const previous = stack?.routes[stack.index - 1];
      if (previous?.name === 'trip/[id]' && (previous.params as { id?: string } | undefined)?.id === id) {
        router.back();
      } else {
        router.replace(`/trip/${encodeURIComponent(id)}` as any);
      }
    } catch (e: any) {
      setError(errorCopy(e, trText('common.somethingWentWrong2'), UNCONFIRMED_CHANGE));
    } finally {
      setBusy(false);
      saveLock.current = false;
    }
  }, [navigation, title, place, destBinding, userId, id, startDate, endDate, visibility, tripNotes, coverUrl, coverMediaType, coverImageDims, showHeaderPublicly, isOwner, allowJoinRequests, showInDiscovery]);

  if (!live) {
    return (
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        <AppHeader variant="detail" title={trText('trips.editTrip2')} onBack={leaveEditor} />
        <View style={styles.center}>
          <Text style={styles.errorText}>{trText('trips.signEditTrips')}</Text>
        </View>
      </View>
    );
  }

  if (loading) {
    return (
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        <AppHeader variant="detail" title={trText('trips.editTrip2')} onBack={leaveEditor} />
        <View style={styles.center}><ActivityIndicator color={color.signal} /></View>
      </View>
    );
  }

  if (notOwner) {
    return (
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        <AppHeader variant="detail" title={trText('trips.editTrip2')} onBack={leaveEditor} />
        <View style={styles.center}>
          <Text style={styles.errorText}>{trText('trips.onlyTripOwnerCanEditTrip')}</Text>
        </View>
      </View>
    );
  }

  if (loadError) {
    return (
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        <AppHeader variant="detail" title={trText('trips.editTrip2')} onBack={leaveEditor} />
        <View style={styles.center}>
          <Text style={styles.errorText}>{loadError}</Text>
        </View>
      </View>
    );
  }

  const startD = startDate ? fromISODate(startDate) : null;
  const endD = endDate ? fromISODate(endDate) : null;
  const datesText = startD && endD ? `${formatDisplayDate(startD)} – ${formatDisplayDate(endD)}`
    : startD ? trText('trips.from', { displayDate: formatDisplayDate(startD) })
    : endD ? trText('trips.until', { displayDate: formatDisplayDate(endD) })
    : trText('trips.addStartEndDates');

  return (
    <KeyboardSafeScrollView style={{ backgroundColor: color.paper }}>
      <AppHeader variant="detail" title={trText('trips.editTrip2')} onBack={leaveEditor} />
      <FormScrollView
        contentContainerStyle={{ padding: space.lg, gap: space.lg }}
        keyboardShouldPersistTaps="handled"
      >
        <View>
          <Text style={styles.label}>{trText('trips.tripName')}</Text>
          <TextInput
            style={styles.input}
            placeholder={trText('trips.eGVisayasJune')}
            placeholderTextColor={color.faint}
            value={title}
            onChangeText={setTitle}
            autoCapitalize="words"
          />
        </View>

        <View>
          <View style={styles.destinationHeader}>
            <Text style={styles.label}>{trText('trips.destination')}</Text>
            <View style={styles.multiCityRow}>
              <Text style={styles.multiCityLabel}>{trText('trips.multiCity')}</Text>
              <Switch
                value={multiCity}
                onValueChange={setMultiCity}
                trackColor={{ true: color.signal, false: color.haze }}
                thumbColor={color.paperRaised}
                accessibilityLabel={trText('trips.toggleMultiCityMode')}
              />
            </View>
          </View>

          {multiCity ? (
            destinationsError ? (
              <View style={{ gap: space.md }}>
                <Text style={styles.errorText}>{destinationsError}</Text>
                <TryAgain onPress={() => setDestinationsTry((n) => n + 1)} />
              </View>
            ) : (
              <DestinationListEditor
                tripId={id}
                destinations={destinations}
                onChange={setDestinations}
              />
            )
          ) : (
            <View style={styles.pickerField}>
              <Pressable style={styles.pickerOpen} onPress={() => setPlaceOpen(true)} accessibilityRole="button" accessibilityLabel={trText('trips.destination2', { displayName: place ? placeToShow(place) : trText('trips.chooseACity') })}>
                <MapPin size={15} color={place ? color.signal : color.faint} />
                <Text style={[styles.pickerText, !place && styles.pickerPlaceholder]} numberOfLines={1}>
                  {place ? placeToShow(place) : trText('trips.chooseACity')}
                </Text>
              </Pressable>
              {place && <Pressable style={styles.pickerClear} onPress={() => { setPlace(null); setDestBinding(null); }} accessibilityRole="button" accessibilityLabel={trText('trips.clearDestination')}>
                <X size={14} color={color.mute} />
              </Pressable>}
            </View>
          )}
        </View>

        <View>
          <Text style={styles.label}>{trText('trips.tripDatesOptional')}</Text>
          <View style={styles.pickerField}>
            <Pressable style={styles.pickerOpen} onPress={() => setCalOpen(true)} accessibilityRole="button" accessibilityLabel={trText('trips.tripDates', { datesText })}>
              <CalendarDays size={15} color={(startDate || endDate) ? color.signal : color.faint} />
              <Text style={[styles.pickerText, !(startDate || endDate) && styles.pickerPlaceholder]}>{datesText}</Text>
            </Pressable>
            {(startDate || endDate) && <Pressable style={styles.pickerClear} onPress={() => { setStartDate(null); setEndDate(null); }} accessibilityRole="button" accessibilityLabel={trText('trips.clearTripDates')}>
              <X size={14} color={color.mute} />
            </Pressable>}
          </View>
        </View>

        <View>
          <Text style={styles.label}>{trText('trips.coverPhotoVideoOptional')}</Text>
          {coverUrl ? (
            <View style={styles.coverPreview}>
              {coverMediaType === 'video' ? (
                <VideoThumbnail posterUri={coverUrl} style={styles.coverImg} />
              ) : (
                <Image source={{ uri: coverUrl }} style={styles.coverImg} resizeMode="cover" />
              )}
              <View style={styles.coverActions}>
                <Pressable
                  style={styles.coverBtn}
                  onPress={pickCover}
                  disabled={uploading}
                  accessibilityLabel={trText('trips.changeCover')}
                >
                  {uploading
                    ? <ActivityIndicator size="small" color={color.signal} />
                    : <Text style={styles.coverBtnText}>{trText('common.change')}</Text>
                  }
                </Pressable>
                <Pressable
                  style={[styles.coverBtn, styles.coverBtnRemove]}
                  onPress={removeCover}
                  disabled={uploading}
                  accessibilityLabel={trText('trips.removeCover')}
                >
                  <Text style={[styles.coverBtnText, { color: color.mute }]}>{trText('common.remove')}</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable
              style={styles.coverPicker}
              onPress={pickCover}
              disabled={uploading}
              accessibilityRole="button"
              accessibilityLabel={trText('trips.addCoverPhotoVideo')}
            >
              {uploading ? (
                <ActivityIndicator size="small" color={color.signal} />
              ) : (
                <>
                  <View style={styles.coverPickerIcons}>
                    <ImagePlus size={18} color={color.mute} />
                    <Film size={18} color={color.mute} />
                  </View>
                  <Text style={styles.coverPickerText}>{trText('trips.addPhotoVideoUp2Min')}</Text>
                </>
              )}
            </Pressable>
          )}
        </View>

        <View>
          <Text style={styles.label}>{trText('trips.tripNotesOptional')}</Text>
          <TextInput
            style={[styles.input, styles.notesInput]}
            placeholder={trText('trips.addNotesRemindersDescription')}
            placeholderTextColor={color.faint}
            value={tripNotes}
            onChangeText={setTripNotes}
            multiline
            numberOfLines={4}
            textAlignVertical="top"
          />
        </View>

        <View>
          <Text style={styles.label}>{trText('trips.whoCanSeeTrip')}</Text>
          <View style={styles.visRow}>
            {VISIBILITY_OPTIONS.map((opt) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(visibility === opt.value) }}
                key={opt.value}
                style={[styles.visBtn, visibility === opt.value && styles.visBtnActive]}
                onPress={() => setVisibility(opt.value)}
              >
                <Text style={[styles.visBtnText, visibility === opt.value && styles.visBtnTextActive]}>
                  {opt.label}
                </Text>
              </Pressable>
            ))}
          </View>{visibility === 'public' && <Text style={styles.toggleSub}>{whoFindsIt(isOwner, showInDiscovery)}</Text>}
        </View>

        {/* Cover image privacy — only relevant for non-public trips */}
        {visibility !== 'public' && (
          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleLabel}>{trText('trips.showCoverImageNonMembers')}</Text>
              <Text style={styles.toggleSub}>
                {trText('trips.whenOffNonMembersSeeGenericPlaceholder')}
              </Text>
            </View>
            <Switch
              value={showHeaderPublicly}
              onValueChange={setShowHeaderPublicly}
              trackColor={{ true: color.signal, false: color.haze }}
              thumbColor={color.paperRaised}
              accessibilityLabel={trText('trips.showCoverImageNonMembers')}
            />
          </View>
        )}

        {isOwner && (
          <>
            <View style={styles.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.toggleLabel}>{trText('trips.letPeopleAskJoin')}</Text>
                <Text style={styles.toggleSub}>
                  {trText('trips.travelersWhoFindTripCanSendJoin')}
                </Text>
              </View>
              <Switch
                value={allowJoinRequests}
                onValueChange={setAllowJoinRequests}
                trackColor={{ true: color.signal, false: color.haze }}
                thumbColor={color.paperRaised}
                accessibilityLabel={trText('trips.letPeopleAskJoin')}
              />
            </View>
            {/* Discovery lists public trips only (the server requires
                visibility = public as well), so the switch is offered there. */}
            {visibility === 'public' && (
              <View style={styles.toggleRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.toggleLabel}>{trText('trips.showTripDiscovery')}</Text>
                  <Text style={styles.toggleSub}>
                    {trText('trips.letsOthersComeAcrossTripAndPlans')}
                  </Text>
                </View>
                <Switch
                  value={showInDiscovery}
                  onValueChange={setShowInDiscovery}
                  trackColor={{ true: color.signal, false: color.haze }}
                  thumbColor={color.paperRaised}
                  accessibilityLabel={trText('trips.showTripDiscovery')}
                />
              </View>
            )}
          </>
        )}

        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={trText('trips.saveChanges')}
          accessibilityState={{ busy: Boolean(busy) }}
          style={[styles.saveBtn, busy && { opacity: 0.7 }]} onPress={save} disabled={busy}>
          {busy
            ? <ActivityIndicator color={color.onInk} />
            : <Text style={styles.saveBtnText}>{trText('trips.saveChanges')}</Text>}
        </Pressable>
      </FormScrollView>

      <GlobalCalendarPicker
        mode="range"
        visible={calOpen}
        value={{ start: startDate, end: endDate }}
        allowPast
        onConfirm={({ start, end }) => { setStartDate(start); setEndDate(end); setCalOpen(false); }}
        onCancel={() => setCalOpen(false)}
        title={trText('trips.tripDates2')}
      />
      <GlobalPlacePicker
        visible={placeOpen}
        title={trText('trips.destination')}
        allowGPS={false}
        usedFor="trip_destination"
        assistContext="trip_destination"
        assistFieldId={GEO_FIELD_IDS.tripDestination}
        sessionContext={{ tripId: id, surface: 'trip_edit' }}
        onCanonicalBinding={setDestBinding}
        onSelect={(p) => setPlace(p)}
        onClose={() => setPlaceOpen(false)}
      />
    </KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.lg },
  toggleRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
    borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  toggleLabel: { ...t.body, color: color.ink, marginBottom: 2 },
  toggleSub: { ...t.small, color: color.mute },
  label: { ...t.stamp, fontFamily: 'Courier', color: color.mute, marginBottom: space.sm },
  input: {
    ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink,
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
    borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md,
  },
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
  visRow: { flexDirection: 'row', gap: space.sm },
  visBtn: {
    flex: 1, paddingHorizontal: space.xs, paddingVertical: space.sm, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, alignItems: 'center',
    backgroundColor: color.paperRaised,
  },
  visBtnActive: { borderColor: color.signal, backgroundColor: `${color.signal}10` },
  visBtnText: { ...t.small, textAlign: 'center', color: color.mute, fontWeight: '600' },
  visBtnTextActive: { color: color.signal },
  coverPicker: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
    borderStyle: 'dashed', borderRadius: radius.md, paddingVertical: space.xl,
    minHeight: 80,
  },
  coverPickerIcons: { flexDirection: 'row', gap: space.sm },
  coverPickerText: { ...t.body, color: color.mute, flexShrink: 1 },
  coverPreview: { gap: space.sm },
  coverImg: { width: '100%', height: 160, borderRadius: radius.md, overflow: 'hidden' },
  coverActions: { flexDirection: 'row', gap: space.sm },
  coverBtn: {
    flex: 1, paddingHorizontal: space.xs, paddingVertical: space.sm, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, alignItems: 'center',
    backgroundColor: color.paperRaised,
  },
  coverBtnRemove: { borderColor: color.haze },
  coverBtnText: { ...t.small, textAlign: 'center', color: color.signal, fontWeight: '600' },
  destinationHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.sm },
  multiCityRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  multiCityLabel: { ...t.small, color: color.mute, fontWeight: '600' },
  errorText: { ...t.small, color: color.signal, fontWeight: '600' },
  saveBtn: {
    backgroundColor: color.ink, paddingVertical: space.md,
    borderRadius: radius.pill, alignItems: 'center', marginTop: space.sm,
  },
  saveBtnText: { ...t.body, fontWeight: '700', color: color.onInk },
});

/** Said beside the choice "Public", before anything is saved. The second and third are the owner's switch as it stands. */
function whoFindsIt(isOwner: boolean, showInDiscovery: boolean): string {
  if (!isOwner) return trText('trips.anyoneCanOpenTrip');
  return showInDiscovery
    ? trText('trips.anyoneCanOpenTripFound')
    : trText('trips.anyoneCanOpenTripNotFound');
}
