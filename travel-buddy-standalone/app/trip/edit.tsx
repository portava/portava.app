import React, { useState, useEffect, useCallback, useRef } from 'react'; import { showAlert } from '../../src/lib/showAlert.ts';
import { View, Text, Pressable, StyleSheet, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { useMediaPicker } from '../../src/hooks/useMediaPicker.ts';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { Check, Globe, Lock, Ticket, Users, type LucideIcon } from 'lucide-react-native';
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
import { EmptyState } from '../../src/components/ui/EmptyState';
import { ErrorState } from '../../src/components/ui/ErrorState';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox';
import { VideoThumbnail } from '../../src/components/ui/VideoThumbnail';
import {
  CoverChosen, CoverEmpty, DaysTicket, FormBlock, FormBody, FormFoot, MultiCityChoice, NameField, NotesField, PlaceAnswer, PlaceHero,
  PageClock,
} from '../../src/components/trip/TripFormParts.tsx';
import { SettingsDivider, SettingsNote, ToggleRow } from '../../src/components/settings/SettingsUI.tsx';
import { brand, corner } from '../../src/theme/brand.ts';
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
import type { TripVisibility } from '../../src/types/models';

const VISIBILITY_OPTIONS: { value: TripVisibility; label: string; icon: LucideIcon }[] = [
  { value: 'private', label: 'Private', icon: Lock },
  { value: 'buddies', label: 'Buddies only', icon: Users },
  { value: 'public', label: 'Public', icon: Globe },
]; // A fourth one, "invite", is chosen under Passport, Plans. A trip that opens with it shows it here, so that nobody has to guess who sees the trip.
const INVITE_ONLY: (typeof VISIBILITY_OPTIONS)[number] = { value: 'invite', label: 'Invite only', icon: Ticket };

const COULD_NOT_LOAD = 'Could not load trip.';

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
  const [loadError, setLoadError] = useState<string | null>(null); const [loadTry, setLoadTry] = useState(0);

  const [title, setTitle] = useState('');
  const [place, setPlace] = useState<Place | null>(null);
  // §17/§53 — canonical binding captured when the destination is re-picked.
  const [destBinding, setDestBinding] = useState<CanonicalPlaceBinding | null>(null); const storedHasPoint = useRef(false); // lib/tripDestinationGeo.ts
  const [startDate, setStartDate] = useState<string | null>(null);
  const [endDate, setEndDate] = useState<string | null>(null); const datesSent = useRef(false), allSent = useRef(false); // an unacknowledged save may have landed, so a retry states the dates again, and after a whole save everything
  const [visibility, setVisibility] = useState<TripVisibility>('private'); const [cameAsInvite, setCameAsInvite] = useState(false);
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
    if (!id) { setLoadError('Trip not found.'); setLoading(false); return; }
    getTrip(id).then(async (tr) => {
      if (!active.current) return;
      if (!tr || tr.id !== id) { setLoadError('Trip not found.'); setLoading(false); return; }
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
      setVisibility((tr.visibility as TripVisibility) ?? 'private'); setCameAsInvite(tr.visibility === 'invite');
      setTripNotes(tr.tripNotes ?? '');
      setCoverUrl(tr.coverUrl ?? null);
      setCoverMediaType(tr.coverMediaType ?? null);
      setShowHeaderPublicly(tr.showHeaderPublicly ?? false);
      setIsOwner(tr.ownerId === userId);
      setAllowJoinRequests(tr.allowJoinRequests);
      setShowInDiscovery(tr.showInDiscovery);
      setLoading(false);
    }).catch(() => { setLoadError(COULD_NOT_LOAD); setLoading(false); });
  }, [id, live, userId, loadTry]);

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
      setDestinationsError("Couldn't load this trip's stops. Editing them now could duplicate stops that are already saved.");
    });
  }, [multiCity, id, live, destinationsTry]);

  const pickCover = useCallback(async () => {
    const assets = await pickMedia({
      title: 'Add cover',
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
          upload.errorKind === 'rate_limited' ? 'Too many uploads. Please wait a moment and try again.' :
          upload.errorKind === 'invalid_payload' ? "This file couldn't be read. Try a different photo." :
          errorCopy(upload.message, 'Could not upload cover. Please try again.');
        showAlert('Upload failed', uploadMsg);
        return;
      }
      setCoverUrl(upload.url);
      setCoverMediaType(isVideo ? 'video' : 'image');
      setCoverImageDims({ width: upload.width ?? null, height: upload.height ?? null });
    } catch {
      if (active.current) showAlert('Upload failed', 'Could not upload cover. Please try again.');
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
    if (!title.trim()) { setError('Trip name is required.'); saveLock.current = false; return; }
    if (!place) { setError('Destination is required.'); saveLock.current = false; return; }
    if (!userId || !id) { setError('Sign in to edit trips.'); saveLock.current = false; return; }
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
      if (!original || original.viewer !== userId || trip?.id !== id) { setError('Reopen this trip to edit it.'); return; }
      const sendDates = datesSent.current || startDate !== (trip.startDate ?? null) || endDate !== (trip.endDate ?? null);
      const renameOnly = !allSent.current && title.trim() !== trip.title
        && place === original.destination && !destBinding
        && !sendDates && visibility === trip.visibility
        && tripNotes === (trip.tripNotes ?? '') && coverUrl === trip.coverUrl
        && coverMediaType === trip.coverMediaType && !coverImageDims
        && showHeaderPublicly === (trip.showHeaderPublicly ?? false)
        && allowJoinRequests === trip.allowJoinRequests && showInDiscovery === trip.showInDiscovery;
      const dest = !renameOnly && prepareTripDestinationForSave(place).needsResolution
        ? await resolveCanonicalPlace(place) : place;
      if (!active.current) return;
      if (sendDates) datesSent.current = true; const sendVisibility = allSent.current || visibility !== trip.visibility; if (!renameOnly) allSent.current = true;
      const updated = await updateTrip(id, renameOnly ? { title: title.trim() } : {
        title: title.trim(),
        // Prefer the canonical binding's spelling when the destination was
        // re-picked (§53), else the resolved place's fields.
        destinationCity: destBinding?.city ?? dest.city ?? dest.name,
        destinationCountry: destBinding?.country ?? dest.country ?? undefined,
        // A changed schedule goes as the pair on screen (null clears); an untouched one is left out, not overwritten.
        ...(sendDates ? { startDate, endDate } : {}),
        ...(sendVisibility ? { visibility } : {}), // nobody touched it: it stays as it is stored, also when it was changed on another phone meanwhile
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
      if (updated?.id !== id) { setError('Could not save changes. Try again.'); return; }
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
      setError(errorCopy(e, 'Something went wrong.', UNCONFIRMED_CHANGE));
    } finally {
      setBusy(false);
      saveLock.current = false;
    }
  }, [navigation, title, place, destBinding, userId, id, startDate, endDate, visibility, tripNotes, coverUrl, coverMediaType, coverImageDims, showHeaderPublicly, isOwner, allowJoinRequests, showInDiscovery]);

  // What is missing is marked, and the form goes there: the button that found it stands at the foot of a long page.
  const wrong = error === 'Trip name is required.' && !title.trim() ? 'name' : error === 'Destination is required.' && !place ? 'place' : null;
  const page = useRef<ScrollView>(null), nameAt = useRef(0), bodyAt = useRef(0); const [past, setPast] = useState(false);
  useEffect(() => {
    if (wrong) page.current?.scrollTo?.({ y: wrong === 'place' ? 0 : Math.max(0, bodyAt.current + nameAt.current - 24), animated: true });
  }, [wrong]);

  if (!live) return <EditorNotice onBack={leaveEditor} title="Sign in to edit trips." icon={Lock} />;

  if (loading) {
    return (
      <View style={styles.root}>
        <AppHeader variant="detail" title="Edit trip" onBack={leaveEditor} />
        <View style={styles.waiting} accessible accessibilityLabel="Loading trip">
          <ShimmerBox height={250} borderRadius={corner.card} />
          <ShimmerBox height={34} width={170} borderRadius={10} />
          <ShimmerBox height={140} borderRadius={corner.ticket} />
          <ShimmerBox height={34} width={140} borderRadius={10} />
          <ShimmerBox height={64} borderRadius={16} />
        </View>
      </View>
    );
  }

  if (notOwner) return <EditorNotice onBack={leaveEditor} title="Only the trip owner can edit this trip." icon={Lock} />;

  if (loadError) {
    return (
      <View style={styles.root}>
        <AppHeader variant="detail" title="Edit trip" onBack={leaveEditor} />
        <View style={styles.center}><ErrorState message={loadError} onRetry={loadError === COULD_NOT_LOAD ? () => { setLoadError(null); setLoading(true); setLoadTry((n) => n + 1); } : undefined} /></View>
      </View>
    );
  }

  const startD = startDate ? fromISODate(startDate) : null;
  const endD = endDate ? fromISODate(endDate) : null;
  const datesText = startD && endD ? `${formatDisplayDate(startD)} to ${formatDisplayDate(endD)}`
    : startD ? `From ${formatDisplayDate(startD)}`
    : endD ? `Until ${formatDisplayDate(endD)}`
    : 'Add start & end dates';

  const stops = destinations.filter((d) => !d.removed && d.city).map((d) => d.city);
  const cities = multiCity && stops.length > 0 ? stops : place ? [place.city ?? place.name ?? place.displayName] : [];

  return (
    <KeyboardSafeScrollView style={{ backgroundColor: brand.paper }}>
      <PageClock past={past} />
      <FormScrollView ref={page} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} scrollEventThrottle={32}
        onScroll={(e: NativeSyntheticEvent<NativeScrollEvent>) => setPast(bodyAt.current > 0 && e.nativeEvent.contentOffset.y > bodyAt.current - 40)}>
        <PlaceHero title="Edit trip" onBack={leaveEditor} cities={cities} scene="wing"
          onLayout={(e: LayoutChangeEvent) => { bodyAt.current = e.nativeEvent.layout.height; }}>
          {multiCity ? null : (
            <PlaceAnswer name={place ? place.displayName : null} wrong={wrong === 'place'}
              onOpen={() => setPlaceOpen(true)} onClear={() => { setPlace(null); setDestBinding(null); }} />
          )}
          <MultiCityChoice value={multiCity} onChange={setMultiCity} />
        </PlaceHero>

        <FormBody>
          {multiCity ? (
            <FormBlock title="Your stops" hint="Each change to a stop is saved right away.">
              {destinationsError ? (
                <View style={{ gap: 14 }}>
                  <SettingsNote tone="danger">{destinationsError}</SettingsNote>
                  <TryAgain onPress={() => setDestinationsTry((n) => n + 1)} />
                </View>
              ) : (
                <DestinationListEditor
                  tripId={id}
                  destinations={destinations}
                  onChange={setDestinations}
                />
              )}
            </FormBlock>
          ) : null}

          <FormBlock title="Trip dates" hint={startDate || endDate ? undefined : 'Optional.'}>
            <DaysTicket start={startDate} end={endDate} text={datesText} onOpen={() => setCalOpen(true)}
              onClear={() => { setStartDate(null); setEndDate(null); }} />
          </FormBlock>

          <FormBlock title="Trip name" onLayout={(e) => { nameAt.current = e.nativeEvent.layout.y; }}>
            <NameField placeholder="e.g. Visayas, June" accessibilityLabel="Trip name" value={title} onChangeText={setTitle} wrong={wrong === 'name'} />
          </FormBlock>

          <FormBlock title="Cover" hint={coverUrl ? undefined : 'Optional. A photo, or a video of up to 2 minutes.'}>
            {coverUrl ? (
              <CoverChosen uri={coverUrl} onChange={pickCover} onRemove={removeCover} busy={uploading} changeLabel="Change cover" removeLabel="Remove cover"
                video={coverMediaType === 'video'
                  ? <VideoThumbnail posterUri={coverUrl} accessibilityLabel="Cover video" style={StyleSheet.absoluteFill} />
                  : undefined} />
            ) : (
              <CoverEmpty city={cities[0]} scene="coast" words="Add photo or video" onPress={pickCover} busy={uploading}
                accessibilityLabel="Add cover photo or video" accessibilityHint="Up to 2 min" />
            )}
          </FormBlock>

          <FormBlock title="Notes" hint="Optional.">
            <NotesField placeholder="Add notes, reminders, or a description…" accessibilityLabel="Trip notes (optional)" value={tripNotes} onChangeText={setTripNotes} />
          </FormBlock>

          <FormBlock title="Who can see this trip">
            <View style={styles.visList}>
              {(cameAsInvite ? [INVITE_ONLY, ...VISIBILITY_OPTIONS] : VISIBILITY_OPTIONS).map(({ value, label, icon: Icon }) => {
                const on = visibility === value;
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }} aria-pressed={on}
                    key={value}
                    style={({ pressed }) => [styles.vis, on && styles.visOn, pressed && styles.pressed]}
                    onPress={() => setVisibility(value)}
                  >
                    <Icon size={21} strokeWidth={2.2} color={on ? brand.paper : brand.ink} />
                    <Text style={[styles.visText, on && styles.visTextOn]}>{label}</Text>
                    {on ? <Check size={20} strokeWidth={3} color={brand.accent} /> : null}
                  </Pressable>
                );
              })}
            </View>
            {visibility === 'public' && <Text style={styles.visNote}>{whoFindsIt(isOwner, showInDiscovery)}</Text>}
            {(visibility === 'invite' || visibility === 'private') && <Text style={styles.visNote}>{WHO_IS_ON_IT}</Text>}

            {visibility !== 'public' || isOwner ? (
              <View style={styles.switches}>
                {/* Cover image privacy — only relevant for non-public trips */}
                {visibility !== 'public' && (
                  <ToggleRow
                    title="Show cover image to non-members"
                    subtitle="When off, non-members see a generic placeholder instead of your cover photo"
                    value={showHeaderPublicly}
                    onValueChange={setShowHeaderPublicly}
                  />
                )}
                {isOwner && (
                  <>
                    {visibility !== 'public' ? <SettingsDivider /> : null}
                    <ToggleRow
                      title="Let people ask to join"
                      subtitle="Travelers who find this trip can send a join request. You approve or decline each one."
                      value={allowJoinRequests}
                      onValueChange={setAllowJoinRequests}
                    />
                    {/* Discovery lists public trips only (the server requires
                        visibility = public as well), so the switch is offered there. */}
                    {visibility === 'public' && (
                      <>
                        <SettingsDivider />
                        <ToggleRow
                          title="Show this trip in discovery"
                          subtitle="Lets other travelers come across this trip, and the names of its plans, when they browse and search."
                          value={showInDiscovery}
                          onValueChange={setShowInDiscovery}
                        />
                      </>
                    )}
                  </>
                )}
              </View>
            ) : null}
          </FormBlock>
        </FormBody>
      </FormScrollView>

      <FormFoot error={error} label="Save changes" busy={busy} onPress={save} />

      <GlobalCalendarPicker
        mode="range"
        visible={calOpen}
        value={{ start: startDate, end: endDate }}
        allowPast
        onConfirm={({ start, end }) => { setStartDate(start); setEndDate(end); setCalOpen(false); }}
        onCancel={() => setCalOpen(false)}
        title="Trip Dates"
      />
      <GlobalPlacePicker
        visible={placeOpen}
        title="Destination"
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

/** In place of the form, for someone who may not use it. */
function EditorNotice({ title, icon, onBack }: { title: string; icon: LucideIcon; onBack: () => void }) {
  return (
    <View style={styles.root}>
      <AppHeader variant="detail" title="Edit trip" onBack={onBack} />
      <View style={styles.center}><EmptyState icon={icon} title={title} /></View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  center: { flex: 1, justifyContent: 'center' },
  waiting: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 12, gap: 20 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  visList: { gap: 8 },
  vis: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, borderRadius: corner.ticket, backgroundColor: brand.soft, paddingHorizontal: 20, paddingVertical: 14 },
  visOn: { backgroundColor: brand.ink },
  visText: { flex: 1, fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  visTextOn: { color: brand.paper },
  visNote: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  switches: { backgroundColor: brand.soft, borderRadius: corner.tile, overflow: 'hidden' },
});

/** For "Private" and "Invite only": the server opens both for the same people, and an invitation shows this much before it is answered. */
const WHO_IS_ON_IT = 'Only people who are on this trip can open it. Somebody with an invitation sees its name, place, dates and cover first, and can open it after accepting.';

/** Said beside the choice "Public", before anything is saved. The second and third are the owner's switch as it stands. */
function whoFindsIt(isOwner: boolean, showInDiscovery: boolean): string {
  if (!isOwner) return 'Anyone can open this trip.';
  return showInDiscovery
    ? 'Anyone can open this trip. Other travelers can find it, and the names of its plans, in Discover and search.'
    : 'Anyone can open this trip. Discover and search do not show it.';
}
