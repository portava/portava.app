import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { FullscreenPhoto } from './ui/FullscreenPhoto.tsx';
import React, { useState, useCallback, useRef } from 'react'; import { useNewMemoryVisibility } from '../hooks/useNewMemoryVisibility.ts';
import {
  View, Text, StyleSheet, Pressable, Image, ScrollView,
  ActivityIndicator, TextInput, Alert,
} from 'react-native'; import { Modal, DraftChoices, DraftDismiss, DraftInput } from './ui/Modal.tsx'; import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { ClockRoom } from './ui/ClockRoom.tsx'; import { FormScrollView } from './ui/FormScrollView.tsx';
import { CachedImage } from './CachedImage.tsx';
import * as ImagePicker from 'expo-image-picker';
import { KeyboardSafeView } from './ui/KeyboardSafeView.tsx';
import { SharedVideoPlayer } from './ui/SharedVideoPlayer.tsx';
import { VideoThumbnail } from './ui/VideoThumbnail.tsx'; import { MemoryCover } from './ui/MemoryCover.tsx'; import { memoryCoverStill } from '../lib/media/memoryCover.ts';
import { MediaSourceSheet } from './ui/MediaSourceSheet.tsx';
import {
  BookOpen, Building2, CalendarDays, Camera, ChevronDown, ChevronUp, CircleCheck, CloudOff, Gem, Globe, Landmark, Lock, Eye, MapPin,
  Mountain, Pencil, Plus, ShieldCheck, Star, Users, Utensils, Video, X, type LucideIcon,
} from 'lucide-react-native';
import { VIDEO_MAX_DURATION_SECONDS } from '../constants/mediaLimits.ts';
import type { PassportMemory, MemoryVisibility } from '../services/passportStamps.ts';
import {
  createPassportMemory,
  updatePassportMemory,
} from '../services/passportStamps.ts';
import { uploadMedia } from '../services/media.ts';
import { SaveButton } from './SaveButton.tsx';
import { GlobalPlacePicker } from './selectors/GlobalPlacePicker.tsx';
import { resolvePickedPlace } from '../lib/location/applyPickedPlace.ts';
import type { Place } from '../lib/location/placeTypes.ts';
import { avatar, aspect } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { PhotoShade } from './events/PhotoShade.tsx';
import { InkFoot } from './passport/InkFoot.tsx';
import { ShimmerBox } from './ui/ShimmerBox.tsx';
import { PassportEmpty } from './passport/PassportEmpty.tsx';
import { groupMemoriesByTimeline } from '../lib/memoryTimeline.ts';
import type { TripRow } from '../services/trips.ts';
import { groupMemoriesByTrip, groupMemoriesByPlace } from './passport/memoryViews.ts';
import { MemoriesMapView } from './passport/MemoriesMapView';
import { OwnMemoryAlbums } from '../features/memories/social/OwnMemoryAlbums.tsx';
import { MemoryPeopleView } from './passport/MemoryPeopleView.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';

const CATEGORIES: { key: string; label: string; Icon: LucideIcon }[] = [
  { key: 'city', label: 'City', Icon: Building2 },
  { key: 'plan', label: 'Plan', Icon: CalendarDays },
  { key: 'food', label: 'Food', Icon: Utensils },
  { key: 'adventure', label: 'Adventure', Icon: Mountain },
  { key: 'culture', label: 'Culture', Icon: Landmark },
  { key: 'hidden_gem', label: 'Gem', Icon: Gem },
  { key: 'safe_return', label: 'Safe Return', Icon: ShieldCheck },
];

/** How it is known that the traveler was there. The words are those of the sheet that suggests a memory. */
const VERIFIED_BY: Record<string, { label: string; Icon: LucideIcon }> = {
  gps: { label: 'GPS verified', Icon: MapPin },
  checkin: { label: 'Check-in verified', Icon: CircleCheck },
  safe_return: { label: 'Safe Return verified', Icon: ShieldCheck },
  crew: { label: 'Trip Crew verified', Icon: Users },
  admin: { label: 'Admin verified', Icon: Star },
};

const AUDIENCE: Record<MemoryVisibility, LucideIcon> = { public: Globe, circle_only: Users, trip_crew: Eye, private: Lock };
function visibilityIcon(vis: MemoryVisibility, tint: string = brand.ink, size = 18) {
  const Icon = AUDIENCE[vis] ?? Lock;
  return <Icon size={size} strokeWidth={2.2} color={tint} />;
}

function visibilityLabel(vis: MemoryVisibility): string {
  if (vis === 'public') return 'Public';
  if (vis === 'circle_only') return 'Circle';
  if (vis === 'trip_crew') return 'Crew';
  return 'Private';
}

// ── Edit Memory Modal ─────────────────────────────────────────────────────────

interface EditMemoryPatch {
  title?: string | null;
  description?: string | null;
  city?: string | null;
  country?: string | null;
  photoUrl?: string | null; mediaType?: 'image' | null;
}

interface EditMemoryModalProps {
  visible: boolean;
  memory: PassportMemory;
  onClose: () => void;
  onSaved: (memoryId: string, patch: EditMemoryPatch) => void;
}

/**
 * usePlacePicker — the city/country picker wiring, shared by BOTH memory modals.
 *
 * This file renders the same city + country pair twice: once in
 * EditMemoryModal and once in CreateMemoryModal. They are separate components
 * over separate state, which is precisely why a fix applied to one of them
 * looks complete and comes back through the other. The wiring lives here so
 * there is one implementation and both call sites are visibly the same call.
 *
 * Both fields were free text with no autocomplete, persisted verbatim (patch at
 * the edit path, createPassportMemory at the create path), so the same city
 * arrived under as many spellings as people typed.
 *
 * Preferred, not required — a memory from a village no global place index
 * carries must still save — and a pick never overwrites typed text without
 * asking, which is the "QA round 2, bug 6" line drawn in
 * EventComposerSheet.tsx:604 and app/events/create/index.tsx:927.
 */
function usePlacePicker(
  city: string,
  country: string,
  setCity: (v: string) => void,
  setCountry: (v: string) => void,
) {
  const [placePickerOpen, setPlacePickerOpen] = useState(false);

  const handlePlacePicked = useCallback((place: Place) => {
    setPlacePickerOpen(false);
    const { fill, conflict, hasConflict } = resolvePickedPlace(place, { city, country });
    if (fill.city) setCity(fill.city);
    if (fill.country) setCountry(fill.country);
    if (!hasConflict) return;
    Alert.alert(
      'Replace what you typed?',
      `${place.displayName} is linked. Replace the city and country you entered with its own?`,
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
  }, [city, country, setCity, setCountry]);

  return { placePickerOpen, setPlacePickerOpen, handlePlacePicked };
}

/**
 * The picker entry point rendered above each city/country pair. It rests while the memory is saved: the form
 * closes afterwards, and on iOS closing it under an open picker leaves the app without touches.
 */
function PickPlaceRow({ onPress, testID, disabled }: { onPress: () => void; testID: string; disabled: boolean }) {
  return (
    <Pressable accessibilityRole="button" testID={testID} style={({ pressed }) => [cm.pickPlaceBtn, pressed && cm.pressed]} onPress={onPress} disabled={disabled}>
      <MapPin size={19} strokeWidth={2.2} color={brand.ink} />
      <Text style={cm.pickPlaceText}>Search for a place</Text>
    </Pressable>
  );
}

export function EditMemoryModal({ visible, memory, onClose, onSaved }: EditMemoryModalProps) {
  const insets = useSafeAreaInsets(); const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const { placePickerOpen, setPlacePickerOpen, handlePlacePicked } =
    usePlacePicker(city, country, setCity, setCountry);

  // Photo state
  // photoUri: newly picked local URI; null means no new pick
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [photoMime, setPhotoMime] = useState<string>('image/jpeg');
  // removePhoto: user explicitly wants to delete the existing photo
  const [removePhoto, setRemovePhoto] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [photoSheetOpen, setPhotoSheetOpen] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Reset all fields whenever the modal opens for a (potentially different) memory.
  React.useEffect(() => {
    if (visible) {
      setTitle(memory.title ?? '');
      setDescription(memory.description ?? '');
      setCity(memory.city ?? '');
      setCountry(memory.country ?? '');
      setPhotoUri(null);
      setPhotoMime('image/jpeg');
      setRemovePhoto(false);
      setUploading(false);
      setSaving(false);
      setUploadError('');
      setError('');
      setPhotoSheetOpen(false);
    }
  }, [visible, memory]);

  function handleEditPhotoResult(asset: ImagePicker.ImagePickerAsset) {
    setUploadError('');
    setPhotoUri(asset.uri);
    setPhotoMime(asset.mimeType ?? 'image/jpeg');
    setRemovePhoto(false);
  }

  function handleRemovePhoto() {
    setPhotoUri(null);
    setRemovePhoto(true);
    setUploadError('');
  }

  function handleUndoRemovePhoto() {
    setRemovePhoto(false);
  }

  const isBusy = uploading || saving;

  // What photo preview to show:
  // 1. Newly picked local image  → photoUri
  // 2. User removed              → nothing (show picker)
  // 3. No change                 → memory.photoUrl
  const previewUri = photoUri ?? (removePhoto ? null : memory.photoUrl);

  async function handleSave() {
    const trimTitle = title.trim();
    if (!trimTitle) { setError('Title is required'); return; }

    setSaving(true);
    setError('');
    setUploadError('');

    // Build the patch — only include fields that actually changed.
    const patch: EditMemoryPatch = {};

    const newTitle = trimTitle !== (memory.title ?? '') ? trimTitle : undefined;
    if (newTitle !== undefined) patch.title = newTitle;

    const trimDesc = description.trim();
    const origDesc = memory.description ?? '';
    if (trimDesc !== origDesc) patch.description = trimDesc || null;

    const trimCity = city.trim();
    const origCity = memory.city ?? '';
    if (trimCity !== origCity) patch.city = trimCity || null;

    const trimCountry = country.trim();
    const origCountry = memory.country ?? '';
    if (trimCountry !== origCountry) patch.country = trimCountry || null;

    // Handle photo changes.
    if (photoUri) {
      setUploading(true);
      const up = await uploadMedia({ uri: photoUri, mimeType: photoMime, type: 'image' });
      setUploading(false);
      if (!up.ok || !up.url) {
        const uploadMsg =
          up.errorKind === 'rate_limited' ? 'Too many uploads. Please wait a moment and try again.' :
          up.errorKind === 'invalid_payload' ? "This file couldn't be read. Try a different photo." :
          errorCopy(up.message, 'Photo upload failed. You can save without a photo or try again.');
        setUploadError(uploadMsg);
        setSaving(false);
        return;
      }
      patch.photoUrl = up.url; patch.mediaType = 'image'; // this form picks photos only; without it a replaced video stays marked as one
    } else if (removePhoto) {
      patch.photoUrl = null; patch.mediaType = null;
    }

    // If nothing changed, close without a network call.
    if (Object.keys(patch).length === 0) {
      setSaving(false);
      onClose();
      return;
    }

    const res = await updatePassportMemory(memory.id, patch);
    setSaving(false);
    if (!res.ok) { setError(errorCopy(res.message, 'Your changes were not saved. Please try again.', UNCONFIRMED_CHANGE)); return; }
    onSaved(memory.id, patch);
    onClose();
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet /><DraftChoices now={[photoUri, removePhoto, city, country]} saved={[null, false, memory.city ?? '', memory.country ?? '']} />
      <KeyboardSafeView offset={insets.top}>
        <View style={cm.header}>
          <Text style={cm.title}>Edit Memory</Text>
          <DraftDismiss accessibilityRole="button" accessibilityLabel="Close memory editor" onPress={onClose} hitSlop={11} disabled={isBusy}>
            <X size={24} strokeWidth={2.2} color={brand.ink} />
          </DraftDismiss>
        </View>
        <FormScrollView style={{ flex: 1 }} contentContainerStyle={cm.body} keyboardShouldPersistTaps="handled">
          <Text style={cm.label}>Title (required)</Text>
          <DraftInput
            style={cm.input}
            value={title}
            onChangeText={setTitle}
            placeholder="A memorable moment…" accessibilityLabel="Title"
            placeholderTextColor={brand.secondary}
            maxLength={200}
            editable={!isBusy}
          />

          <Text style={cm.label}>Description</Text>
          <DraftInput
            style={[cm.input, cm.multiline]}
            value={description}
            onChangeText={setDescription}
            placeholder="Tell the story…" accessibilityLabel="Description"
            placeholderTextColor={brand.secondary}
            multiline
            maxLength={1000}
            textAlignVertical="top"
            editable={!isBusy}
          />

          <PickPlaceRow testID="memory-edit-pick-place" disabled={isBusy} onPress={() => setPlacePickerOpen(true)} />

          <View style={cm.row}>
            <View style={{ flex: 1 }}>
              <Text style={cm.label}>City</Text>
              <DraftInput
                style={cm.input}
                value={city}
                onChangeText={setCity}
                placeholder="City" accessibilityLabel="City"
                placeholderTextColor={brand.secondary}
                maxLength={100}
                editable={!isBusy}
              />
            </View>
            <View style={{ width: 12 }} />
            <View style={{ flex: 1 }}>
              <Text style={cm.label}>Country</Text>
              <DraftInput
                style={cm.input}
                value={country}
                onChangeText={setCountry}
                placeholder="Country" accessibilityLabel="Country"
                placeholderTextColor={brand.secondary}
                maxLength={100}
                editable={!isBusy}
              />
            </View>
          </View>

          <Text style={cm.label}>Photo</Text>
          {previewUri ? (
            <View style={cm.photoPreviewWrap}>
              {photoUri ? <Image source={{ uri: photoUri }} style={cm.photoPreview} resizeMode="cover" /> : <MemoryCover uri={previewUri} mediaType={memory.mediaType} style={cm.photoPreview}><CachedImage source={{ uri: previewUri }} style={cm.photoPreview} resizeMode="cover" /></MemoryCover>}
              {uploading && (
                <View style={cm.photoUploadingOverlay}>
                  <ActivityIndicator color="#fff" size="small" />
                  <Text style={cm.photoUploadingText}>Uploading…</Text>
                </View>
              )}
              {!uploading && (
                <Pressable accessibilityRole="button" accessibilityLabel="Remove memory photo" style={cm.photoRemoveBtn} onPress={handleRemovePhoto} hitSlop={8} disabled={isBusy}>
                  <X size={18} strokeWidth={2.4} color={brand.paper} />
                </Pressable>
              )}
              <Pressable accessibilityRole="button" style={cm.photoChangeBtn} onPress={() => setPhotoSheetOpen(true)} disabled={isBusy}>
                <Text style={cm.photoChangeBtnText}>Change</Text>
              </Pressable>
            </View>
          ) : removePhoto ? (
            <View style={ep.removedState}>
              <Text style={ep.removedText}>Photo will be removed</Text>
              <Pressable accessibilityRole="button" onPress={handleUndoRemovePhoto} hitSlop={8}>
                <Text style={ep.undoText}>Undo</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable accessibilityRole="button" style={cm.photoPickerBtn} onPress={() => setPhotoSheetOpen(true)} disabled={isBusy}>
              <Camera size={26} strokeWidth={2.1} color={brand.ink} />
              <Text style={cm.photoPickerText}>Add photo</Text>
            </Pressable>
          )}

          <MediaSourceSheet
            visible={photoSheetOpen}
            onClose={() => setPhotoSheetOpen(false)}
            onResult={handleEditPhotoResult}
            allowsVideo={false}
            title="Add memory photo"
          />

          {uploadError ? (
            <View style={cm.uploadErrorBox}>
              <Text style={cm.uploadErrorText}>{uploadError}</Text>
              <Pressable accessibilityRole="button" onPress={() => setUploadError('')} hitSlop={8}>
                <Text style={cm.uploadErrorDismiss}>Dismiss</Text>
              </Pressable>
            </View>
          ) : null}

          {error ? <Text style={cm.error}>{error}</Text> : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Save"
            accessibilityState={{ busy: Boolean(isBusy) }}
            style={[cm.saveBtn, isBusy && cm.saveBtnDisabled]} onPress={handleSave} disabled={isBusy}>
            {isBusy
              ? <ActivityIndicator color={brand.ink} size="small" />
              : <Text style={cm.saveBtnText}>Save</Text>}
          </Pressable>
        </FormScrollView>
      </KeyboardSafeView>

      {/* Mounted only while open: the picker reads safe-area insets and starts
          its own location work on mount, and neither is worth paying for while
          it is invisible. It also keeps this modal renderable without a
          SafeAreaProvider, which is how its existing tests render it. */}
      {placePickerOpen && (
      <GlobalPlacePicker
        visible={placePickerOpen}
        title="Where was this?"
        placeholder="City, area or country…"
        allowGPS
        usedFor="memory_edit_location"
        onSelect={handlePlacePicked}
        onClose={() => setPlacePickerOpen(false)}
      />
      )}
    </Modal>
  );
}

// ── Memory Card ───────────────────────────────────────────────────────────────

interface MemoryCardProps {
  memory: PassportMemory;
  onVisibilityChange: (id: string, v: MemoryVisibility, owner: MessagingOwnerRequest) => Promise<boolean>;
  onEdit: (memory: PassportMemory) => void;
  onViewVideo?: (memory: PassportMemory) => void;
}

function MemoryCard({ memory, onVisibilityChange, onEdit, onViewVideo }: MemoryCardProps) {
  const [menuOwner, setMenuOwner] = useState<MessagingOwnerRequest | null>(null);
  const [pending, setPending] = useState<MemoryVisibility | null>(null);
  const [failed, setFailed] = useState(false);
  const saving = React.useRef(false);
  function openMenu() {
    const owner = captureMessagingOwnerRequest();
    if (!owner) { Alert.alert('Sign in again', 'Sign in to change who can see this memory.'); return; }
    setFailed(false);
    setMenuOwner(owner);
  }
  function closeMenu() { setMenuOwner(null); }
  async function chooseAudience(value: MemoryVisibility) {
    if (!menuOwner?.isCurrent() || saving.current) return;
    saving.current = true;
    setPending(value);
    setFailed(false);
    try {
      const saved = await onVisibilityChange(memory.id, value, menuOwner);
      if (!menuOwner.isCurrent()) return;
      if (saved) closeMenu();
      else setFailed(true);
    } finally {
      saving.current = false;
      setPending(null);
    }
  }
  const verified = VERIFIED_BY[memory.verificationLevel];
  const cat = CATEGORIES.find((c) => c.key === memory.category);
  const { uri: posterUri, isVideo } = memoryCoverStill(memory.photoUrl, memory.mediaType);
  const place = [memory.city, memory.country].filter(Boolean).join(', ');
  const when = new Date(memory.earnedAt).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  const pictured = !!memory.photoUrl;

  return (
    <View style={[mc.card, !pictured && mc.cardPlain]}>
      {isVideo && memory.photoUrl ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Play memory video, ${memory.title || 'Untitled memory'}`}
          onPress={() => onViewVideo?.(memory)}>
          <VideoThumbnail posterUri={posterUri} style={mc.photo} />
          <View style={mc.videoBadge}>
            <Video size={14} strokeWidth={2.3} color={brand.paper} />
            <Text style={mc.videoBadgeText}>Video</Text>
          </View>
        </Pressable>
      ) : memory.photoUrl ? (
        <View>
          <Pressable onPress={() => onEdit(memory)} accessibilityRole="button" accessibilityLabel="Edit Memory photo">
            <CachedImage source={{ uri: memory.photoUrl }} style={mc.photo} resizeMode="cover" />
            <PhotoShade shade="foot" />
            <InkFoot />
            <View style={mc.photoEditBadge}>
              <Camera size={18} strokeWidth={2.2} color={brand.paper} />
            </View>
          </Pressable>
          <FullscreenPhoto uri={memory.photoUrl} style={mc.fullscreen}>{null}</FullscreenPhoto>
        </View>
      ) : null}
      {/* What it was, over the foot of its photo; large on tint where there is none */}
      <View style={pictured ? (isVideo ? mc.wordsBelow : mc.wordsOver) : mc.words} pointerEvents={pictured && !isVideo ? 'none' : 'auto'}>
        {cat || verified ? (
          <View style={mc.row}>
            {cat ? <View style={mc.fact}><cat.Icon size={16} strokeWidth={2.2} color={pictured ? brand.paper : brand.ink} /><Text style={[mc.factText, pictured && mc.onPhoto]}>{cat.label}</Text></View> : null}
            {verified ? <View style={mc.fact}><verified.Icon size={16} strokeWidth={2.2} color={pictured ? brand.paper : brand.ink} /><Text style={[mc.factText, pictured && mc.onPhoto]}>{verified.label}</Text></View> : null}
          </View>
        ) : null}
        <Text style={[mc.title, pictured && mc.onPhoto]} numberOfLines={3}>{memory.title ?? 'Untitled memory'}</Text>
        {place ? <Text style={[mc.where, pictured && mc.onPhoto]} numberOfLines={2}>{place}</Text> : null}
        <Text style={[mc.where, pictured && mc.onPhoto]}>{when}</Text>
      </View>
      {memory.description ? <Text style={[mc.desc, pictured && mc.descOnInk]} numberOfLines={5}>{memory.description}</Text> : null}
      <View style={mc.footer}>
        <Pressable style={({ pressed }) => [mc.visBadge, pressed && cm.pressed]} onPress={openMenu} disabled={pending !== null}
          accessibilityRole="button" accessibilityState={{busy:!!pending,disabled:!!pending}}
          accessibilityLabel={`Memory visibility, ${memory.title || 'Memory'}, ${visibilityLabel(memory.visibility)}`}>
          {visibilityIcon(memory.visibility)}
          <Text style={mc.visText}>{visibilityLabel(memory.visibility)}</Text>
        </Pressable>
        {!pictured ? (
          <Pressable accessibilityRole="button" style={({ pressed }) => [mc.visBadge, pressed && cm.pressed]} onPress={() => onEdit(memory)}>
            <Camera size={18} strokeWidth={2.2} color={brand.ink} />
            <Text style={mc.visText}>Add photo</Text>
          </Pressable>
        ) : null}
        <View style={mc.tools}>
          <SaveButton entityType="memory" entityId={memory.id} size={22} tint={pictured ? brand.paper : brand.ink} />
          <Pressable accessibilityRole="button" accessibilityLabel={`Edit memory, ${memory.title || 'Untitled memory'}`}
            onPress={() => onEdit(memory)} style={({ pressed }) => [mc.editBtn, pressed && cm.pressed]}>
            <Pencil size={20} strokeWidth={2.2} color={pictured ? brand.paper : brand.ink} />
          </Pressable>
        </View>
      </View>

      {/* Visibility picker */}
      <Modal visible={!!menuOwner} transparent animationType="fade" onRequestClose={closeMenu}>
        <Pressable accessible={false} style={mc.overlay} onPress={closeMenu}>
          <View style={mc.menuBox}>
            <Text style={mc.menuTitle}>Memory visibility</Text>
            {(['public', 'circle_only', 'trip_crew', 'private'] as MemoryVisibility[]).map((v) => (
              <Pressable
                key={v}
                style={[mc.menuItem, memory.visibility === v && mc.menuItemActive]}
                accessibilityRole="radio" accessibilityLabel={visibilityLabel(v)} disabled={pending !== null}
                accessibilityState={{checked:memory.visibility === v, busy:pending === v, disabled:!!pending}} aria-checked={memory.visibility === v}
                onPress={() => { void chooseAudience(v); }}
              >
                {visibilityIcon(v, memory.visibility === v ? brand.paper : brand.ink, 20)}
                <Text style={[mc.menuItemText, memory.visibility === v && mc.menuItemTextOn]}>{visibilityLabel(v)}</Text>
                {pending === v && <ActivityIndicator color={memory.visibility === v ? brand.paper : brand.ink} />}
              </Pressable>
            ))}
            {failed && <Text accessibilityRole="alert" style={mc.menuFailed}>Could not confirm visibility. Check the audience and try again.</Text>}
            <Pressable style={mc.menuCancel} accessibilityRole="button" onPress={closeMenu}>
              <Text style={mc.menuCancelText}>{pending ? 'Close' : 'Cancel visibility change'}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

// ── Create Memory Modal ───────────────────────────────────────────────────────

const AS_SAVED = { public: 'public', circle_only: 'circle_only', trip_crew: 'trip_crew', private: 'private' } as const;
interface CreateModalProps {
  visible: boolean;
  onClose: () => void;
  onCreated: (memory: PassportMemory) => void;
}

export function CreateMemoryModal({ visible, onClose, onCreated }: CreateModalProps) {
  const insets = useSafeAreaInsets(); const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const { placePickerOpen, setPlacePickerOpen, handlePlacePicked } =
    usePlacePicker(city, country, setCity, setCountry);
  const [category, setCategory] = useState('city');
  const { visibility, chosen: chosenVisibility, choose: setVisibility, keep: keepVisibility } = useNewMemoryVisibility<MemoryVisibility>(visible, AS_SAVED);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Media state
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [photoMime, setPhotoMime] = useState<string>('image/jpeg');
  const [mediaType, setMediaType] = useState<'image' | 'video' | null>(null);
  const [videoDuration, setVideoDuration] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [mediaSheetOpen, setMediaSheetOpen] = useState(false);
  // One key per form, and one upload per photo: a save after a lost answer is the same save.
  const formKey = useRef(''), uploaded = useRef<{ uri: string; url: string } | null>(null);
  function handleCreateMediaResult(asset: ImagePicker.ImagePickerAsset) {
    setUploadError('');
    const isVideo = asset.type === 'video' || (asset.mimeType ?? '').startsWith('video/');
    setPhotoUri(asset.uri);
    setPhotoMime(asset.mimeType ?? (isVideo ? 'video/mp4' : 'image/jpeg'));
    setMediaType(isVideo ? 'video' : 'image');
    setVideoDuration(isVideo && asset.duration ? Math.round(asset.duration / 1000) : null);
  }

  function removeMedia() {
    setPhotoUri(null);
    setMediaType(null);
    setVideoDuration(null);
    setUploadError('');
  }

  function resetForm() {
    formKey.current = ''; uploaded.current = null; setTitle('');
    setDescription('');
    setCity('');
    setCountry('');
    setCategory('city');
    setVisibility(null);
    setPhotoUri(null);
    setPhotoMime('image/jpeg');
    setMediaType(null);
    setVideoDuration(null);
    setUploadError('');
    setError('');
  }

  const handleSave = async () => {
    if (!title.trim()) { setError('Title is required'); return; }
    setSaving(true); keepVisibility();
    setError('');
    setUploadError('');

    let photoUrl: string | undefined;

    // Upload media first if one was selected
    if (photoUri && uploaded.current?.uri === photoUri) photoUrl = uploaded.current.url;
    else if (photoUri) {
      setUploading(true);
      const up = await uploadMedia(
        { uri: photoUri, mimeType: photoMime, type: mediaType === 'video' ? 'video' : 'image', duration: videoDuration ?? undefined },
        { surface: 'memory' },
      );
      setUploading(false);
      if (!up.ok || !up.url) {
        const uploadMsg =
          up.errorKind === 'rate_limited' ? 'Too many uploads. Please wait a moment and try again.' :
          up.errorKind === 'invalid_payload' ? "This file couldn't be read. Try a different photo." :
          errorCopy(up.message, 'Upload failed. You can save without media or try again.');
        setUploadError(uploadMsg);
        setSaving(false);
        return;
      }
      photoUrl = up.url; uploaded.current = { uri: photoUri, url: up.url };
    }
    formKey.current ||= `memory-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    const res = await createPassportMemory({ requestKey: formKey.current,
      title: title.trim(),
      description: description.trim() || undefined,
      city: city.trim() || undefined,
      country: country.trim() || undefined,
      category,
      visibility,
      photoUrl,
      mediaType: photoUrl ? (mediaType ?? 'image') : undefined,
    });
    setSaving(false);
    if (!res.ok) { setError(errorCopy(res.message, 'The memory was not saved. Please try again.', UNCONFIRMED_CHANGE)); return; }
    onCreated(res.data);
    resetForm();
    onClose();
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const isBusy = saving || uploading;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={handleClose}><ClockRoom sheet /><DraftChoices now={[category, chosenVisibility, photoUri, city, country]} saved={['city', null, null, '', '']} />
      <KeyboardSafeView offset={insets.top}>
        <View style={cm.header}>
          <Text style={cm.title}>New Memory</Text>
          <DraftDismiss accessibilityRole="button" accessibilityLabel="Close new memory" onPress={handleClose} hitSlop={11}><X size={24} strokeWidth={2.2} color={brand.ink} /></DraftDismiss>
        </View>
        <View style={cm.body}>
          <Text style={cm.label}>Title (required)</Text>
          <DraftInput style={cm.input} value={title} onChangeText={setTitle} accessibilityLabel="Title" placeholder="A memorable moment…" placeholderTextColor={brand.secondary} maxLength={200} editable={!isBusy} />

          <Text style={cm.label}>Description</Text>
          <DraftInput style={[cm.input, cm.multiline]} value={description} onChangeText={setDescription} accessibilityLabel="Description" placeholder="Tell the story…" placeholderTextColor={brand.secondary} multiline maxLength={1000} textAlignVertical="top" editable={!isBusy} />

          <PickPlaceRow testID="memory-create-pick-place" disabled={isBusy} onPress={() => setPlacePickerOpen(true)} />

          <View style={cm.row}>
            <View style={{ flex: 1 }}>
              <Text style={cm.label}>City</Text>
              <DraftInput style={cm.input} accessibilityLabel="City" value={city} onChangeText={setCity} placeholder="City" placeholderTextColor={brand.secondary} maxLength={100} editable={!isBusy} />
            </View>
            <View style={{ width: 12 }} />
            <View style={{ flex: 1 }}>
              <Text style={cm.label}>Country</Text>
              <DraftInput style={cm.input} value={country} onChangeText={setCountry} accessibilityLabel="Country" placeholder="Country" placeholderTextColor={brand.secondary} maxLength={100} editable={!isBusy} />
            </View>
          </View>

          <Text style={cm.label}>Category</Text>
          <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={cm.chips}>
            {CATEGORIES.map((c) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(category === c.key) }} aria-pressed={Boolean(category === c.key)}
                key={c.key}
                style={({ pressed }) => [cm.chip, category === c.key && cm.chipActive, pressed && cm.pressed]}
                onPress={() => setCategory(c.key)}
                disabled={isBusy}
              >
                <c.Icon size={17} strokeWidth={2.2} color={category === c.key ? brand.paper : brand.ink} />
                <Text style={[cm.chipText, category === c.key && cm.chipTextActive]}>{c.label}</Text>
              </Pressable>
            ))}
          </ScrollView>

          <Text style={cm.label}>Visibility</Text>
          <View style={cm.visRow}>
            {(['public', 'circle_only', 'trip_crew', 'private'] as MemoryVisibility[]).map((v) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(visibility === v) }} aria-pressed={Boolean(visibility === v)}
                key={v}
                style={({ pressed }) => [cm.chip, visibility === v && cm.chipActive, pressed && cm.pressed]}
                onPress={() => setVisibility(v)}
                disabled={isBusy}
              >
                {visibilityIcon(v, visibility === v ? brand.paper : brand.ink, 17)}
                <Text style={[cm.chipText, visibility === v && cm.chipTextActive]}>
                  {visibilityLabel(v)}
                </Text>
              </Pressable>
            ))}
          </View>

          {/* Media picker */}
          <Text style={cm.label}>Photo or Video</Text>
          {photoUri ? (
            <View style={cm.photoPreviewWrap}>
              {mediaType === 'video' ? (
                <SharedVideoPlayer uri={photoUri} autoplay muted loop style={cm.photoPreview} />
              ) : (
                <Image source={{ uri: photoUri }} style={cm.photoPreview} resizeMode="cover" />
              )}
              {mediaType === 'video' && videoDuration ? (
                <View style={cm.videoBadge} pointerEvents="none">
                  <Video size={14} strokeWidth={2.3} color={brand.paper} />
                  <Text style={cm.videoBadgeText}>Video · {Math.floor(videoDuration / 60)}:{String(videoDuration % 60).padStart(2, '0')}</Text>
                </View>
              ) : null}
              {uploading && (
                <View style={cm.photoUploadingOverlay}>
                  <ActivityIndicator color="#fff" size="small" />
                  <Text style={cm.photoUploadingText}>Uploading…</Text>
                </View>
              )}
              {!uploading && (
                <Pressable accessibilityRole="button" accessibilityLabel="Remove selected media" style={cm.photoRemoveBtn} onPress={removeMedia} hitSlop={8} disabled={isBusy}>
                  <X size={18} strokeWidth={2.4} color={brand.paper} />
                </Pressable>
              )}
              <Pressable accessibilityRole="button" style={cm.photoChangeBtn} onPress={() => setMediaSheetOpen(true)} disabled={isBusy}>
                <Text style={cm.photoChangeBtnText}>Change</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable accessibilityRole="button" style={cm.photoPickerBtn} onPress={() => setMediaSheetOpen(true)} disabled={isBusy}>
              <Camera size={26} strokeWidth={2.1} color={brand.ink} />
              <Text style={cm.photoPickerText}>Add photo or video</Text>
            </Pressable>
          )}

          <MediaSourceSheet
            visible={mediaSheetOpen}
            onClose={() => setMediaSheetOpen(false)}
            onResult={handleCreateMediaResult}
            allowsVideo
            videoMaxDuration={VIDEO_MAX_DURATION_SECONDS.memory}
            title="Add photo or video"
          />

          {uploadError ? (
            <View style={cm.uploadErrorBox}>
              <Text style={cm.uploadErrorText}>{uploadError}</Text>
              <Pressable accessibilityRole="button" onPress={() => setUploadError('')} hitSlop={8}>
                <Text style={cm.uploadErrorDismiss}>Dismiss</Text>
              </Pressable>
            </View>
          ) : null}

          {error ? <Text style={cm.error}>{error}</Text> : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Save Memory"
            accessibilityState={{ busy: Boolean(isBusy) }}
            style={[cm.saveBtn, isBusy && cm.saveBtnDisabled]} onPress={handleSave} disabled={isBusy}>
            {isBusy
              ? <ActivityIndicator color={brand.ink} size="small" />
              : <Text style={cm.saveBtnText}>Save Memory</Text>}
          </Pressable>
        </View>
      </KeyboardSafeView>

      {/* Mounted only while open: the picker reads safe-area insets and starts
          its own location work on mount, and neither is worth paying for while
          it is invisible. It also keeps this modal renderable without a
          SafeAreaProvider, which is how its existing tests render it. */}
      {placePickerOpen && (
      <GlobalPlacePicker
        visible={placePickerOpen}
        title="Where was this?"
        placeholder="City, area or country…"
        allowGPS
        usedFor="memory_create_location"
        onSelect={handlePlacePicked}
        onClose={() => setPlacePickerOpen(false)}
      />
      )}
    </Modal>
  );
}

// ── Main MemoriesTab ──────────────────────────────────────────────────────────

/**
 * The Memories views this surface offers.
 *
 * 'all' is the ungrouped grid. The rest are §15's five views. People reads its
 * private owner-chosen source associations fresh, outside the Passport cache.
 */
export type MemoriesViewMode = 'all' | 'trips' | 'places' | 'people' | 'timeline' | 'map';

/** Tab order: the grid first, then §15's views in the order §15 names them. */
const MEMORY_VIEW_TABS: ReadonlyArray<readonly [MemoriesViewMode, string]> = [
  ['all', 'All'],
  ['trips', 'Trips'],
  ['places', 'Places'],
  ['people', 'People'],
  ['timeline', 'Timeline'],
  ['map', 'Map'],
] as const;

interface MemoriesTabProps {
  memories: PassportMemory[];
  loading?: boolean;
  onReload: () => void;
  /** When true, renders as a collapsible section (for embedding inside another tab). */
  collapsed?: boolean;
  /**
   * The viewer's trips, used only to TITLE the §15 "Trips" view and to supply a
   * precise destination coordinate to the "Map" view. Optional: every view still
   * forms without it, with neutral labels and centroid coordinates.
   */
  trips?: TripRow[];
  /**
   * §28.11. TRUE when the Memories READ FAILED, so `memories` being empty is
   * "we could not find out", not "you have none".
   *
   * Without this the tab shows its onboarding empty state — "No memories yet",
   * "Add first memory" — to somebody whose history simply did not load. That
   * is a factual claim about their life made from a lookup that never
   * happened, and it is the exact shape §28.11 exists to forbid.
   */
  unreadable?: boolean;
}

export function MemoriesTab(props: MemoriesTabProps) {
  return <MemoryList key={usePrivateSurfaceKey()} {...props} />;
}

function MemoryList({ memories, loading, onReload, collapsed, trips, unreadable = false }: MemoriesTabProps) {
  const [localMemories, setLocalMemories] = useState<PassportMemory[]>(memories);
  const [createOpen, setCreateOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false); // the collapsible section starts with the first five
  const [editMemory, setEditMemory] = useState<PassportMemory | null>(null);
  const [viewVideoMemory, setViewVideoMemory] = useState<PassportMemory | null>(null);
  // People never infers participants from a trip or a matching UUID. Its own
  // live reader uses explicit associations and the canonical consent policy.
  const [viewMode, setViewMode] = useState<MemoriesViewMode>('all');

  React.useEffect(() => {
    setLocalMemories(memories);
  }, [memories]);

  const timelineSections = React.useMemo(
    () => groupMemoriesByTimeline(localMemories),
    [localMemories],
  );
  const tripSections = React.useMemo(
    () => groupMemoriesByTrip(localMemories, trips ?? []),
    [localMemories, trips],
  );
  const placeSections = React.useMemo(
    () => groupMemoriesByPlace(localMemories),
    [localMemories],
  );

  const handleVisibilityChange = useCallback(async (id: string, vis: MemoryVisibility, owner: MessagingOwnerRequest) => {
    const result = await updatePassportMemory(id, {visibility:vis}, {owner});
    if (!owner.isCurrent()) return false;
    if (result.ok) {
      setLocalMemories(prev => prev.map(m => m.id === id ? {...m, visibility:vis} : m));
    }
    // A missing acknowledgement may still represent a committed change.
    // Ask the existing Passport owner for a fresh read, never replay a write.
    onReload();
    return result.ok;
  }, [onReload]);

  const handleCreated = useCallback((memory: PassportMemory) => {
    setLocalMemories((prev) => [memory, ...prev]);
    onReload();
  }, [onReload]);

  const handleEdit = useCallback((memory: PassportMemory) => {
    setEditMemory(memory);
  }, []);

  const handleViewVideo = useCallback((memory: PassportMemory) => {
    setViewVideoMemory(memory);
  }, []);

  const handleEditSaved = useCallback((memoryId: string, patch: EditMemoryPatch) => {
    setLocalMemories((prev) =>
      prev.map((m) => {
        if (m.id !== memoryId) return m;
        return {
          ...m,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          ...(patch.city !== undefined ? { city: patch.city } : {}),
          ...(patch.country !== undefined ? { country: patch.country } : {}),
          ...(patch.photoUrl !== undefined ? { photoUrl: patch.photoUrl, mediaType: patch.mediaType ?? null } : {}),
        };
      }),
    );
  }, []);

  if (loading && !collapsed) {
    return (
      <View style={mt.waiting} accessible accessibilityLabel="Loading memories" accessibilityState={{ busy: true }}>
        <ShimmerBox width="100%" height={420} borderRadius={corner.card} />
      </View>
    );
  }

  if (collapsed) {
    return (
      <View style={mt.collapsedWrap}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Memories${localMemories.length > 0 ? ` (${localMemories.length})` : ''}`} accessibilityState={{ expanded }} aria-expanded={expanded} style={mt.collapsedHeader} onPress={() => setExpanded((v) => !v)}>
          <Text style={mt.collapsedTitle}>Memories{localMemories.length > 0 ? ` (${localMemories.length})` : ''}</Text>
          {expanded ? <ChevronUp size={22} strokeWidth={2.3} color={brand.ink} /> : <ChevronDown size={22} strokeWidth={2.3} color={brand.ink} />}
        </Pressable>
        {expanded && (
          <>
            <OwnMemoryAlbums />
            {localMemories.length === 0 && unreadable ? (
              // §28.11 — same rule as the expanded branch below.
              <View style={mt.collapsedEmpty} testID="memories-unreadable-collapsed">
                <Text style={mt.emptySub}>We could not load your memories. This is a read problem, not an empty passport.</Text>
                <Pressable accessibilityRole="button" style={({ pressed }) => [mt.addBtn, pressed && cm.pressed]} onPress={onReload} testID="memories-unreadable-collapsed-retry">
                  <Text style={mt.addBtnText}>Try again</Text>
                </Pressable>
              </View>
            ) : localMemories.length === 0 ? (
              <View style={mt.collapsedEmpty}>
                <Text style={mt.emptySub}>No travel memories yet. Memories are added when you check in or complete a Safe Return.</Text>
                <Pressable accessibilityRole="button" style={({ pressed }) => [mt.addBtn, pressed && cm.pressed]} onPress={() => setCreateOpen(true)}>
                  <Plus size={19} strokeWidth={2.5} color={brand.ink} />
                  <Text style={mt.addBtnText}>Add memory</Text>
                </Pressable>
              </View>
            ) : (
              <View style={mt.list}>
                {(showAll ? localMemories : localMemories.slice(0, 5)).map((m) => (
                  <MemoryCard key={m.id} memory={m} onVisibilityChange={handleVisibilityChange} onEdit={handleEdit} onViewVideo={handleViewVideo} />
                ))}
                {!showAll && localMemories.length > 5 && (
                  <Pressable accessibilityRole="button" style={({ pressed }) => [mt.addBtnLarge, pressed && cm.pressed]} onPress={() => setShowAll(true)}>
                    <Text style={mt.addBtnLargeText}>+{localMemories.length - 5} more memories</Text>
                  </Pressable>
                )}
                <Pressable accessibilityRole="button" style={({ pressed }) => [mt.addBtn, pressed && cm.pressed]} onPress={() => setCreateOpen(true)}>
                  <Plus size={19} strokeWidth={2.5} color={brand.ink} />
                  <Text style={mt.addBtnText}>Add memory</Text>
                </Pressable>
              </View>
            )}
            <CreateMemoryModal
              visible={createOpen}
              onClose={() => setCreateOpen(false)}
              onCreated={handleCreated}
            />
            {editMemory && (
              <EditMemoryModal
                visible={true}
                memory={editMemory}
                onClose={() => setEditMemory(null)}
                onSaved={handleEditSaved}
              />
            )}
            {viewVideoMemory?.photoUrl && (
              <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setViewVideoMemory(null)}><ClockRoom sheet ground="#000" />
                <View style={vv.container}>
                  <View style={vv.header}>
                    <Text style={vv.title} numberOfLines={1}>{viewVideoMemory.title ?? 'Memory'}</Text>
                    <Pressable accessibilityRole="button" accessibilityLabel="Close memory video" onPress={() => setViewVideoMemory(null)} hitSlop={11}>
                      <X size={24} strokeWidth={2.2} color={brand.ink} />
                    </Pressable>
                  </View>
                  <SharedVideoPlayer uri={viewVideoMemory.photoUrl} autoplay muted={false} loop={false} style={vv.player} />
                </View>
              </Modal>
            )}
          </>
        )}
      </View>
    );
  }

  return (
    <View style={mt.wrap}>
      {/* The albums bring the margin of the page with them. */}
      <View style={mt.bleed}><OwnMemoryAlbums /></View>
      <View style={mt.headerRow}>
        <Text style={mt.heading} accessibilityRole="header">Travel memories</Text>
        <Pressable accessibilityRole="button" style={({ pressed }) => [mt.addBtn, pressed && cm.pressed]} onPress={() => setCreateOpen(true)}>
          <Plus size={19} strokeWidth={2.5} color={brand.ink} />
          <Text style={mt.addBtnText}>Add</Text>
        </Pressable>
      </View>

      {localMemories.length === 0 && unreadable ? (
        // §28.11. The read failed. Say so, and offer the retry — do NOT render
        // the onboarding empty state, which asserts something we did not read.
        <View style={mt.bleed}>
          <PassportEmpty testID="memories-unreadable" icon={CloudOff} title="We could not load your memories"
            body="This is a problem reading them, not an empty passport. Nothing has been lost."
            action={{ label: 'Try again', onPress: onReload, testID: 'memories-unreadable-retry' }} />
        </View>
      ) : localMemories.length === 0 ? (
        <View style={mt.bleed}>
          <PassportEmpty icon={BookOpen} scene="dinner" title="No travel memories yet"
            body="Memories are created when you check in, complete a Safe Return, or visit a new city. You can also add them manually."
            action={{ label: 'Add first memory', icon: Plus, onPress: () => setCreateOpen(true) }} />
        </View>
      ) : (
        <>
          {/* §15 view switcher — the grid plus all five named views. */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={mt.viewSwitchScroll}
            contentContainerStyle={mt.viewSwitch}
            accessibilityRole="tablist"
          >
            {MEMORY_VIEW_TABS.map(([mode, label]) => {
              const active = viewMode === mode;
              return (
                <Pressable
                  key={mode}
                  style={({ pressed }) => [mt.viewSwitchBtn, active && mt.viewSwitchBtnActive, pressed && cm.pressed]}
                  onPress={() => setViewMode(mode)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }} aria-selected={active}
                  testID={`memories-view-${mode}`}
                >
                  <Text style={[mt.viewSwitchText, active && mt.viewSwitchTextActive]}>{label}</Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {viewMode === 'all' && (
            <View style={mt.list} testID="memories-view-all-list">
              {localMemories.map((m) => (
                <MemoryCard key={m.id} memory={m} onVisibilityChange={handleVisibilityChange} onEdit={handleEdit} onViewVideo={handleViewVideo} />
              ))}
            </View>
          )}

          {viewMode === 'people' && <MemoryPeopleView />}

          {viewMode === 'timeline' && (
            <View style={mt.list} testID="memories-view-timeline-list">
              {timelineSections.map((section) => (
                <View key={section.key} style={mt.timelineSection}>
                  <Text style={mt.timelineHeader} testID={`memories-timeline-header-${section.key}`}>
                    {section.label}
                  </Text>
                  {section.memories.map((m) => (
                    <MemoryCard key={m.id} memory={m} onVisibilityChange={handleVisibilityChange} onEdit={handleEdit} onViewVideo={handleViewVideo} />
                  ))}
                </View>
              ))}
            </View>
          )}

          {viewMode === 'trips' && (
            <View style={mt.list} testID="memories-view-trips-list">
              {tripSections.map((section) => (
                <View key={section.key} style={mt.timelineSection}>
                  <Text style={mt.timelineHeader} testID={`memories-trips-header-${section.key}`}>
                    {section.label}
                  </Text>
                  {section.sublabel && <Text style={mt.sectionSub}>{section.sublabel}</Text>}
                  {section.memories.map((m) => (
                    <MemoryCard key={m.id} memory={m} onVisibilityChange={handleVisibilityChange} onEdit={handleEdit} onViewVideo={handleViewVideo} />
                  ))}
                </View>
              ))}
            </View>
          )}

          {viewMode === 'places' && (
            <View style={mt.list} testID="memories-view-places-list">
              {placeSections.map((section) => (
                <View key={section.key} style={mt.timelineSection}>
                  <Text style={mt.timelineHeader} testID={`memories-places-header-${section.key}`}>
                    {section.label}
                  </Text>
                  {section.sublabel && <Text style={mt.sectionSub}>{section.sublabel}</Text>}
                  {section.memories.map((m) => (
                    <MemoryCard key={m.id} memory={m} onVisibilityChange={handleVisibilityChange} onEdit={handleEdit} onViewVideo={handleViewVideo} />
                  ))}
                </View>
              ))}
            </View>
          )}

          {viewMode === 'map' && (
            <View style={mt.list} testID="memories-view-map-list">
              <MemoriesMapView memories={localMemories} trips={trips ?? []} />
            </View>
          )}
        </>
      )}

      <CreateMemoryModal
        visible={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleCreated}
      />
      {editMemory && (
        <EditMemoryModal
          visible={true}
          memory={editMemory}
          onClose={() => setEditMemory(null)}
          onSaved={handleEditSaved}
        />
      )}
      {viewVideoMemory?.photoUrl && (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setViewVideoMemory(null)}><ClockRoom sheet ground="#000" />
          <View style={vv.container}>
            <View style={vv.header}>
              <Text style={vv.title} numberOfLines={1}>{viewVideoMemory.title ?? 'Memory'}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close memory video" onPress={() => setViewVideoMemory(null)} hitSlop={11}>
                <X size={24} strokeWidth={2.2} color={brand.ink} />
              </Pressable>
            </View>
            <SharedVideoPlayer uri={viewVideoMemory.photoUrl} autoplay muted={false} loop={false} style={vv.player} />
          </View>
        </Modal>
      )}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

/** Words of an error, on paper and on the pale ground of its box. */
const WRONG = '#B3261E';

const mc = StyleSheet.create({
  card: { backgroundColor: brand.ink, borderRadius: corner.card, overflow: 'hidden', marginBottom: 16 },
  cardPlain: { backgroundColor: brand.tint },
  photo: { width: '100%', aspectRatio: aspect.portrait, backgroundColor: brand.dark, borderRadius: 0 },
  photoEditBadge: {
    position: 'absolute', top: 12, right: 12,
    width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2,
    backgroundColor: 'rgba(20,20,22,0.72)',
    alignItems: 'center', justifyContent: 'center',
  },
  fullscreen: { position: 'absolute', top: 0, left: 0, width: 64, height: 64 },
  words: { paddingHorizontal: 20, paddingTop: 22, gap: 2 },
  wordsBelow: { paddingHorizontal: 20, paddingTop: 18, gap: 2 },
  // The words lie on the photo, above the row of buttons that follows it
  wordsOver: { paddingHorizontal: 20, paddingTop: 0, gap: 2, marginTop: -148, minHeight: 148, justifyContent: 'flex-end' },
  onPhoto: { color: brand.paper },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 4, marginBottom: 6 },
  fact: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  factText: { fontSize: 14.5, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  title: { ...voice.section, fontSize: 29, lineHeight: 33, color: brand.ink, marginBottom: 3 },
  where: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  desc: { fontSize: 17, lineHeight: 24, letterSpacing: -0.3, color: brand.ink, paddingHorizontal: 20, paddingTop: 12 },
  descOnInk: { color: '#E4E4E8' },
  footer: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 16, paddingBottom: 14 },
  visBadge: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, backgroundColor: brand.paper, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 8 },
  visText: { ...voice.button, fontSize: 15, color: brand.ink },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 'auto' },
  editBtn: { width: avatar.s44, height: avatar.s44, alignItems: 'center', justifyContent: 'center' },
  overlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)', justifyContent: 'flex-end', alignItems: 'center', padding: 16, paddingBottom: 28 },
  menuBox: { width: '100%', maxWidth: 520, backgroundColor: brand.paper, borderRadius: corner.card, padding: 20, gap: 8 },
  menuTitle: { ...voice.section, color: brand.ink, marginBottom: 6 },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 54, paddingHorizontal: 18, borderRadius: 27, backgroundColor: brand.soft },
  menuItemActive: { backgroundColor: brand.ink },
  menuItemText: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.ink, flex: 1 },
  menuItemTextOn: { color: brand.paper },
  menuFailed: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', color: WRONG },
  menuCancel: { minHeight: 50, alignItems: 'center', justifyContent: 'center' },
  menuCancelText: { ...voice.button, color: brand.ink },
  videoBadge: {
    position: 'absolute', bottom: 12, left: 12, minHeight: 28,
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: 'rgba(20,20,22,0.82)', paddingHorizontal: 11, borderRadius: 14,
  },
  videoBadgeText: { ...voice.print, fontWeight: '700', color: brand.paper },
});

const cm = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  pickPlaceBtn: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 9, minHeight: 48, marginTop: 20, paddingHorizontal: 20, borderRadius: 24, backgroundColor: brand.tint },
  pickPlaceText: { ...voice.button, color: brand.ink },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 8 },
  title: { ...voice.section, fontSize: 32, lineHeight: 36, letterSpacing: -1.2, fontWeight: '900', color: brand.ink, flexShrink: 1 },
  body: { paddingHorizontal: 20, paddingBottom: 48 },
  label: { ...voice.button, color: brand.ink, marginBottom: 8, marginTop: 20 },
  input: { borderRadius: 18, paddingHorizontal: 18, paddingVertical: 14, fontSize: 17, letterSpacing: -0.3, minHeight: 56, color: brand.ink, backgroundColor: brand.soft },
  multiline: { height: 112, textAlignVertical: 'top' },
  row: { flexDirection: 'row' },
  chips: { gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 46, paddingHorizontal: 16, borderRadius: 23, backgroundColor: brand.soft },
  chipActive: { backgroundColor: brand.ink },
  chipText: { ...voice.button, fontSize: 15, color: brand.ink },
  chipTextActive: { color: brand.paper },
  visRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  // Photo picker
  photoPickerBtn: { alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 132, padding: 18, borderRadius: corner.tile, backgroundColor: brand.tint },
  photoPickerText: { ...voice.button, color: brand.ink },
  photoPreviewWrap: { position: 'relative', borderRadius: corner.tile, overflow: 'hidden' },
  photoPreview: { width: '100%', height: 220, backgroundColor: brand.ink },
  photoUploadingOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.68)', alignItems: 'center', justifyContent: 'center', gap: 8 },
  photoUploadingText: { ...voice.button, color: brand.paper },
  photoRemoveBtn: { position: 'absolute', top: 12, left: 12, width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: 'rgba(20,20,22,0.82)', alignItems: 'center', justifyContent: 'center' },
  photoChangeBtn: { position: 'absolute', bottom: 12, right: 12, minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 18, backgroundColor: brand.paper },
  photoChangeBtnText: { ...voice.button, fontSize: 15, color: brand.ink },
  uploadErrorBox: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#FDECEA', borderRadius: 18, padding: 16, marginTop: 14, gap: 12 },
  uploadErrorText: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: WRONG, flex: 1 },
  uploadErrorDismiss: { ...voice.button, fontSize: 15, color: brand.ink, textDecorationLine: 'underline' },
  error: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: WRONG, marginTop: 14 },
  saveBtn: { minHeight: 58, justifyContent: 'center', backgroundColor: brand.orange, borderRadius: 29, paddingHorizontal: 24, alignItems: 'center', marginTop: 28 },
  saveBtnDisabled: { opacity: 0.5 },
  saveBtnText: { ...voice.button, fontSize: 18, lineHeight: 23, color: brand.ink },
  videoBadge: {
    position: 'absolute', bottom: 12, left: 12, minHeight: 28,
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: 'rgba(20,20,22,0.82)', paddingHorizontal: 11, borderRadius: 14,
  },
  videoBadgeText: { ...voice.print, fontWeight: '700', color: brand.paper },
});

const ep = StyleSheet.create({
  removedState: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12,
    borderRadius: corner.tile, minHeight: 72, paddingHorizontal: 20, backgroundColor: brand.soft,
  },
  removedText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  undoText: { ...voice.button, color: brand.ink, textDecorationLine: 'underline' },
});

const mt = StyleSheet.create({
  wrap: { paddingHorizontal: 16 },
  waiting: { paddingHorizontal: 16 },
  headerRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 28, marginBottom: 16, marginLeft: 4 },
  heading: { ...voice.section, color: brand.ink, flexShrink: 1 },
  addBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 48, backgroundColor: brand.orange, borderRadius: 24, paddingHorizontal: 20 },
  addBtnText: { ...voice.button, color: brand.ink },
  // An empty page has its own margin
  bleed: { marginHorizontal: -16 },
  emptySub: { fontSize: 16.5, lineHeight: 23, letterSpacing: -0.3, color: brand.ink },
  addBtnLarge: { minHeight: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 26, paddingHorizontal: 24, marginBottom: 14, backgroundColor: brand.ink },
  addBtnLargeText: { ...voice.button, fontSize: 17, color: brand.paper },
  list: { paddingBottom: 32 },
  // The switcher scrolls horizontally so every view still reaches at phone width
  // without the row growing vertically. It runs to both edges of the page.
  viewSwitchScroll: { flexGrow: 0, marginBottom: 18, marginHorizontal: -16 },
  viewSwitch: { flexDirection: 'row', gap: 8, paddingHorizontal: 16 },
  viewSwitchBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 22, backgroundColor: brand.soft },
  viewSwitchBtnActive: { backgroundColor: brand.ink },
  viewSwitchText: { ...voice.button, fontSize: 15, color: brand.ink },
  viewSwitchTextActive: { color: brand.paper },
  timelineSection: { marginBottom: 18 },
  timelineHeader: { ...voice.section, color: brand.ink, marginLeft: 4, marginBottom: 12 },
  /** Secondary section line — a trip's destination, a place's country. */
  sectionSub: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.secondary, marginTop: -8, marginBottom: 12, marginLeft: 4 },
  collapsedWrap: { marginHorizontal: 16, marginTop: 14, borderRadius: corner.tile, backgroundColor: brand.soft, overflow: 'hidden', paddingHorizontal: 14 },
  collapsedHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 60, paddingHorizontal: 6 },
  collapsedTitle: { ...voice.card, color: brand.ink, flexShrink: 1 },
  collapsedEmpty: { paddingHorizontal: 6, paddingBottom: 18, gap: 16 },
});

const vv = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingTop: 20, paddingBottom: 16, backgroundColor: brand.paper,
  },
  title: { ...voice.card, color: brand.ink, flex: 1, marginRight: 16 },
  player: { flex: 1 },
});
