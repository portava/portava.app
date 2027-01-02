/**
 * New Memory screen — /memory/new
 *
 * HM-F08. The Create hub's Memory entry lands here. A person gives the Memory a
 * title (or at least one photo), an optional caption, photos, a place with the
 * §10 location precision they allow, and who can see it — then Create.
 *
 * How a create happens (Highlights/Memories spec §17 and §19):
 *   1. ONE `createMemory` call — `POST /api/memories`, the CREATE_MEMORY command
 *      (`routes/memories.ts`), which the server runs through the Memory command
 *      kernel. The service sends an Idempotency-Key derived from the payload, so
 *      tapping Try again after a failure is the same operation, not a second
 *      Memory. Nothing here writes a table.
 *   2. Each picked photo is uploaded (`/api/media/upload`) and attached to the
 *      NEW Memory's id (`POST /api/memories/:id/items`, ADD_MEDIA), in order.
 *   3. The screen is replaced by `/memory/<new id>`.
 *
 * Failure honesty: a refused or unreachable create is an error with Try again
 * and never a navigation. A photo that fails AFTER the Memory exists does not
 * undo the Memory (§19: "a failed upload does not invalidate already-saved
 * Memory facts"); the person is told how many did not upload and still lands on
 * the Memory that was created.
 */
import React, { useState, useCallback, useRef } from 'react'; import { useNewMemoryVisibility } from '../../src/hooks/useNewMemoryVisibility.ts';
import {
  View, Text, Pressable, Image,
  StyleSheet, ActivityIndicator, Alert,
} from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { X, Globe, Users, UsersRound, Lock, ImagePlus, Play } from 'lucide-react-native';
import { brand } from '../../src/theme/brand';
import { avatar } from '../../src/theme/tokens';
import { FieldInput, choice, field } from '../../src/components/ui/formKit.tsx';
import { TicketShape } from '../../src/components/ui/Ticket.tsx';
import { AudienceTiles, FormPart, PlaceField, type Audience } from '../../src/features/memories/albumForm.tsx';
import { album } from '../../src/features/memories/albumLook.ts';
import { BOOK_PAD, BookPage } from '../../src/features/passport/book.tsx';
import {
  createMemory, addMemoryItem,
  type MemoryVisibility, type MemoryLocationPrecision,
} from '../../src/services/memories';
import { useMediaPicker } from '../../src/hooks/useMediaPicker.ts';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { placeToLocationFields } from '../../src/lib/location/locationPayload'; import { errorCopy } from '../../src/lib/errorCopy.ts';
import type { Place } from '../../src/lib/location/placeTypes'; import { MemoryTypePicker } from '../../src/features/memories/canonical/MemoryTypePicker.tsx'; import { occurrenceNameOfPick, type MemoryType } from '../../src/features/memories/canonical/memoryCanonical.ts'; // H40/H71; on this line so no cited line moves

const NOTHING_YET = 'Add a title or at least one photo.';

/** Same ceiling the detail screen's "add media" uses. */
const MAX_ITEMS = 10;

// ── Options ───────────────────────────────────────────────────────────────────

/**
 * Trip crew is not offered here: this screen links no trip, and the server's
 * canPublishMemory refuses a crew audience with no trip. Offering it would be
 * offering a refusal. Only me is the default (the spec's Memories are private-first)
 * unless the person chose a wider "Default memory visibility" on the privacy page.
 */
const DEFAULT_OFFERED = { public: 'public', circle_only: 'circle_only', private: 'only_me' } as const;
const VISIBILITY_OPTIONS: readonly Audience<MemoryVisibility>[] = [
  { value: 'only_me',      label: 'Only me', desc: 'Private',        icon: Lock },
  { value: 'friends_only', label: 'Friends', desc: 'Mutual follows', icon: Users },
  { value: 'circle_only',  label: 'Circle',  desc: 'Your circle',    icon: UsersRound },
  { value: 'public',       label: 'Public',  desc: 'Everyone',       icon: Globe },
];

/** §10 ladder, EXACT → HIDDEN, as the server accepts it. */
const PRECISION_OPTIONS: { value: MemoryLocationPrecision; label: string }[] = [
  { value: 'exact',        label: 'Exact spot' },
  { value: 'venue',        label: 'Venue' },
  { value: 'neighborhood', label: 'Neighborhood' },
  { value: 'city',         label: 'City only' },
  { value: 'country',      label: 'Country only' },
  { value: 'hidden',       label: 'Hidden' },
];

interface PickedMedia { uri: string; mimeType: string }

type Phase =
  | { kind: 'idle' }
  | { kind: 'creating' }
  | { kind: 'photos'; done: number; total: number };

// ── Screen ────────────────────────────────────────────────────────────────────

export default function NewMemoryScreen() {
  const { pickMedia } = useMediaPicker();

  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const { visibility, choose: setVisibility, keep: keepVisibility } = useNewMemoryVisibility<MemoryVisibility>(true, DEFAULT_OFFERED);
  const [place, setPlace] = useState<Place | null>(null);
  const [precision, setPrecision] = useState<MemoryLocationPrecision | null>(null);
  const [media, setMedia] = useState<PickedMedia[]>([]);
  const [placePickerOpen, setPlacePickerOpen] = useState(false); const [memoryType, setMemoryType] = useState<MemoryType | null>(null); // §4: null = not chosen (the server's default applies)

  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [error, setError] = useState('');
  const [failedOnce, setFailedOnce] = useState(false);

  // Synchronous double-tap guard: `phase` is async React state and a second tap
  // can land before it re-renders (same pattern as edit.tsx's saveLock).
  const createLock = useRef(false);
  const busy = phase.kind !== 'idle';

  // ── Photos ──────────────────────────────────────────────────────────────────

  const handleAddMedia = useCallback(async () => {
    if (busy || media.length >= MAX_ITEMS) return;
    const assets = await pickMedia({
      title: 'Add to memory',
      mediaTypes: ['images', 'videos'],
      allowsMultipleSelection: true,
      quality: 0.85,
      selectionLimit: Math.max(1, MAX_ITEMS - media.length),
    });
    if (!assets || assets.length === 0) return;
    const picked = assets.map((a) => ({
      uri: a.uri,
      mimeType: a.mimeType ?? (a.type === 'video' ? 'video/mp4' : 'image/jpeg'),
    }));
    setMedia((prev) => [...prev, ...picked].slice(0, MAX_ITEMS));
    setError('');
  }, [busy, media.length, pickMedia]);

  const removeMedia = useCallback((index: number) => {
    setMedia((prev) => prev.filter((_, i) => i !== index));
  }, []);

  // ── Create ──────────────────────────────────────────────────────────────────

  const handleCreate = useCallback(async () => {
    if (createLock.current) return;
    if (!title.trim() && media.length === 0) {
      setError(NOTHING_YET);
      return;
    }
    createLock.current = true; keepVisibility();
    setError('');
    setPhase({ kind: 'creating' });

    try {
      const result = await createMemory({
        title: title.trim() || null,
        caption: caption.trim() || null,
        visibility,
        state: 'published',
        ...placeToLocationFields(place),
        ...(place && precision ? { locationPrecision: precision } : {}), ...(memoryType ? { memoryType } : {}), ...(place ? { placeDisplayNameAtOccurrence: occurrenceNameOfPick(place) } : {}), // §4 the owner's type; §9 the place's name as picked
      });

      if (!result.ok || !result.memory?.id) {
        setFailedOnce(true);
        setError(
          !result.ok && result.kind === 'network_unreachable'
            ? "Couldn't reach Rumazi. Check your connection and try again."
            : !result.ok
              ? errorCopy(result.message, 'The Memory was not saved. Try again.')
              : 'The Memory could not be confirmed. Try again.',
        );
        return;
      }

      const memoryId = result.memory.id;
      let failed = 0;
      for (let i = 0; i < media.length; i++) {
        setPhase({ kind: 'photos', done: i, total: media.length });
        const item = await addMemoryItem(memoryId, media[i].uri, media[i].mimeType, null, i);
        if (!item.ok) failed += 1;
      }

      if (failed > 0) {
        Alert.alert(
          'Memory created',
          `${failed} of ${media.length} photos didn't upload. Add them again from the Memory.`,
        );
      }
      router.replace(`/memory/${memoryId}` as any);
    } finally {
      setPhase({ kind: 'idle' });
      createLock.current = false;
    }
  }, [title, caption, visibility, keepVisibility, place, precision, media, memoryType]);

  // ── Render ──────────────────────────────────────────────────────────────────

  const submitLabel =
    phase.kind === 'creating' ? 'Creating…'
      : phase.kind === 'photos' ? `Adding photos ${phase.done + 1} of ${phase.total}…`
        : failedOnce ? 'Try again' : 'Create memory';

  const nameMissing = error === NOTHING_YET;

  return (
    <>
      <BookPage
        form
        name="New Memory"
        lead="Make it" accent="last"
        onBack={() => returnToPreviousScreen('/(tabs)/passport')} backLabel="Close" closes backDisabled={busy}
        overlap={media.length ? 0 : 92}
        foot={
          <>
            {error ? <Text style={[field.error, s.error]} accessibilityLiveRegion="polite">{error}</Text> : null}
            <Pressable
              onPress={handleCreate}
              disabled={busy}
              style={({ pressed }) => [album.button, album.main, s.submit, pressed && album.pressed]}
              accessibilityRole="button"
              accessibilityLabel={submitLabel} accessibilityState={{ busy }}
              testID="memory-create-submit"
            >
              {busy ? <ActivityIndicator size="small" color={brand.ink} /> : null}
              <Text style={album.buttonText}>{submitLabel}</Text>
            </Pressable>
          </>
        }
      >
        {/* Photos come first: they are what the page of an album is made of. The first of them opens it. */}
        {media.length === 0 ? (
          <Pressable
            onPress={handleAddMedia}
            disabled={busy}
            style={({ pressed }) => [s.firstPhoto, pressed && album.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Add photos" accessibilityHint={`Up to ${MAX_ITEMS} photos and videos`}
            testID="memory-create-add-photos"
          >
            <View style={s.mark}>
              <View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} fill={brand.ink} tilted /></View>
              <View style={s.over}><ImagePlus size={30} color={brand.paper} strokeWidth={2.2} /></View>
            </View>
            <Text style={s.firstPhotoText}>Add photos</Text>
            <Text style={s.firstPhotoNote}>Up to {MAX_ITEMS} photos and videos</Text>
          </Pressable>
        ) : (
          <View style={s.photos}>
            {media.map((m, i) => (
              <View key={`${m.uri}-${i}`} style={i === 0 ? s.photoLarge : s.photoCell} testID={`memory-create-photo-${i}`}>
                {m.mimeType.startsWith('video/') ? <View style={[s.photo, s.video]}><Play size={28} color={brand.paper} fill={brand.paper} /></View> : <Image source={{ uri: m.uri }} style={s.photo} />}
                {!busy ? (
                  <Pressable
                    onPress={() => removeMedia(i)}
                    style={({ pressed }) => [s.photoRemove, pressed && album.pressed]}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove photo ${i + 1}`}
                    testID={`memory-create-photo-remove-${i}`}
                  >
                    <X size={19} color={brand.paper} strokeWidth={2.5} />
                  </Pressable>
                ) : null}
              </View>
            ))}
            {media.length < MAX_ITEMS ? (
              <Pressable
                onPress={handleAddMedia}
                disabled={busy}
                style={({ pressed }) => [s.photoCell, s.photoAdd, pressed && album.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Add photos"
                testID="memory-create-add-photos"
              >
                <ImagePlus size={26} color={brand.ink} strokeWidth={2.2} />
                <Text style={s.photoAddText}>Add</Text>
              </Pressable>
            ) : null}
          </View>
        )}

        <View style={s.form}>
          {/* Title */}
          <FormPart label="Title">
            <FieldInput
              testID="memory-create-title"
              placeholder="Give this memory a name…" accessibilityLabel="Title"
              value={title}
              onChangeText={(v) => { setTitle(v); if (error) setError(''); }}
              maxLength={300}
              returnKeyType="next"
              editable={!busy}
              wrong={nameMissing}
              style={s.title}
            />
          </FormPart>

          {/* Caption */}
          <FormPart label="Caption">
            <FieldInput
              placeholder="What made this moment special?" accessibilityLabel="Caption"
              value={caption}
              onChangeText={setCaption}
              maxLength={2000}
              multiline
              numberOfLines={4}
              textAlignVertical="top"
              editable={!busy}
            />
          </FormPart>

          {/* §4 MemoryType (census H40): shown only when the server accepts one */}
          <MemoryTypePicker value={memoryType} onChange={setMemoryType} disabled={busy} mode="create" />

          {/* Location */}
          <FormPart label="Location">
            <PlaceField name={place ? place.displayName : null} disabled={busy}
              onOpen={() => setPlacePickerOpen(true)} onClear={() => { setPlace(null); setPrecision(null); }}
              rowTestID="memory-create-location-row" clearTestID="memory-create-location-clear" />
            {place ? (
              <>
                <Text style={album.text}>How precisely others may see where this was</Text>
                <View style={choice.row}>
                  {PRECISION_OPTIONS.map((opt) => {
                    const active = precision === opt.value;
                    return (
                      <Pressable
                        key={opt.value}
                        onPress={() => setPrecision(active ? null : opt.value)}
                        disabled={busy}
                        style={({ pressed }) => [choice.chip, active && choice.on, busy && field.off, pressed && choice.pressed]}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: active }} aria-checked={active}
                        testID={`memory-create-precision-${opt.value}`}
                      >
                        <Text style={[choice.text, active && choice.textOn]}>{opt.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                {!precision ? (
                  <Text style={album.quiet}>Not chosen: the app's default precision applies.</Text>
                ) : null}
              </>
            ) : null}
          </FormPart>

          {/* Visibility */}
          <FormPart label="Who can see this?">
            <AudienceTiles options={VISIBILITY_OPTIONS} value={visibility} onChange={setVisibility} disabled={busy} testID={(value) => `memory-create-visibility-${value}`} />
          </FormPart>
        </View>
      </BookPage>

      <GlobalPlacePicker
        visible={placePickerOpen}
        onClose={() => setPlacePickerOpen(false)}
        onSelect={(p) => setPlace(p)}
        title="Tag a Location"
        mode="all"
        usedFor="memory"
      />
    </>
  );
}

const s = StyleSheet.create({
  firstPhoto: { marginHorizontal: 16, minHeight: 208, borderRadius: 28, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center', padding: 22, gap: 3 },
  mark: { width: 78, height: 56, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  over: { zIndex: 1 },
  firstPhotoText: { fontSize: 27, lineHeight: 31, fontWeight: '800', letterSpacing: -1.1, color: brand.ink },
  firstPhotoNote: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, textAlign: 'center' },

  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginHorizontal: 16, marginTop: 18 },
  photoLarge: { width: '100%', height: 260, borderRadius: 28, overflow: 'hidden' },
  photoCell: { flexBasis: '30%', flexGrow: 1, maxWidth: '49%', height: 124, borderRadius: 22, overflow: 'hidden' },
  photo: { width: '100%', height: '100%', backgroundColor: brand.soft },
  video: { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  photoRemove: {
    position: 'absolute', top: 8, right: 8, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    backgroundColor: 'rgba(20,20,22,0.74)', alignItems: 'center', justifyContent: 'center',
  },
  photoAdd: { backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center', gap: 4 },
  photoAddText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },

  form: { paddingHorizontal: BOOK_PAD, paddingTop: 30, gap: 32 },
  title: { minHeight: 62, fontSize: 19, fontWeight: '800', letterSpacing: -0.55 },
  error: { textAlign: 'center' },
  submit: { minHeight: 58, borderRadius: 29 },
});
