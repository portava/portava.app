/**
 * HighlightComposer — bottom sheet for creating a Highlight.
 * Media picker (photo + video ≤10s), caption, location tag,
 * visibility selector, duration selector, then POST /api/highlights.
 *
 * Video picks are previewed with a native expo-av player (muted, looping).
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, Pressable, StyleSheet,
  Image, ActivityIndicator,
} from 'react-native'; import { Modal, DraftChoices, DraftDismiss } from './ui/Modal.tsx'; import { FormScrollView } from './ui/FormScrollView.tsx';
import { MentionInput, type MentionInputHandle } from './MentionInput.tsx';
import { MentionSuggestionList } from './MentionSuggestionList.tsx';
import type { AnyMentionSuggestion } from '../services/tagging.ts';
import type * as ImagePickerTypes from 'expo-image-picker';
import { Video, ResizeMode } from 'expo-av';
import { X, MapPin } from 'lucide-react-native';
import { useMediaComposer } from '../hooks/useMediaComposer.ts';
import { MediaPickerButton } from './ui/MediaPickerButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, avatar } from '../theme/tokens.ts';
import { brand, corner } from '../theme/brand.ts';
import { choice, DANGER, DANGER_GROUND, field, sheet } from './ui/formKit.tsx';
import { SettingsSwitch } from './settings/SettingsUI.tsx';
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { newPostDestinationOperation } from '../services/postDestinations.ts';
import { uploadMedia, validateMedia, type MediaUploadResult } from '../services/media.ts';
import { createHighlight, type HighlightVisibility, type HighlightLifetimeClass } from '../services/highlights.ts';
// §4 / §12 — the five HighlightLifetime classes. The list, the spec's own
// examples and what each class does all come from the server; see the
// component header for why none of it is typed here.
import { HighlightLifetimePicker } from '../features/highlights/HighlightLifetimePicker.tsx';
import { useSession } from '../context/SessionContext.tsx';
import { MediaFilterEditor, type FilterApplyResult } from './MediaFilterEditor.tsx';
import { GlobalPlacePicker } from './selectors/GlobalPlacePicker.tsx';
import { useDelayedPosting } from '../hooks/compass/useDelayedPosting.ts';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { VIDEO_MAX_DURATION_SECONDS } from '../constants/mediaLimits.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';

/** POST /highlights accepts up to 500 characters. */
const CAPTION_MAX = 500;

const DURATIONS: { hours: number; label: string }[] = [
  { hours: 3,  label: '3h' },
  { hours: 6,  label: '6h' },
  { hours: 12, label: '12h' },
  { hours: 24, label: '24h' },
  { hours: 48, label: '48h' },
];

const VISIBILITIES: { value: HighlightVisibility; label: string }[] = [
  { value: 'public',           label: 'Everyone' },
  { value: 'travelers_nearby', label: 'Nearby travelers' },
  { value: 'circle_only',      label: 'My circle' },
  { value: 'trip_only',        label: 'Trip members' },
  { value: 'private',          label: 'Only me' },
];

type LocState =
  | { source: 'none' }
  | { source: 'gps'; lat: number; lng: number; name: string | null; city: string | null; country: string | null }
  | { source: 'manual'; name: string; city: string | null; country: string | null };

interface Props {
  visible: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

export function HighlightComposer(props: Props) {
  const scope = usePrivateSurfaceKey();
  const { userId } = useSession();
  return <HighlightDraft key={`${scope}:${userId}`} {...props} userId={userId} />;
}

function HighlightDraft({ visible, onClose, onSuccess, userId }: Props & { userId?: string | null }) {
  const insets = useSafeAreaInsets();

  const [mediaUri, setMediaUri] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState<string>('image/jpeg');
  const [isVideo, setIsVideo] = useState(false);
  const [videoDuration, setVideoDuration] = useState<number | null>(null);
  const [fileSize, setFileSize] = useState<number | null>(null);
  const [caption, setCaption] = useState('');
  // @mention / #hashtag tokenization in the caption (§26) — parity with Pulse/
  // Comments, which the audit flagged this field lacked.
  const mentionRef = useRef<MentionInputHandle>(null);
  const [mentionSuggestions, setMentionSuggestions] = useState<AnyMentionSuggestion[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionVisible, setMentionVisible] = useState(false);
  const [vis, setVis] = useState<HighlightVisibility>('public');
  const [expiresInHours, setExpiresInHours] = useState(24);
  // NOT defaulted to a class. "No class" is a real state and the server
  // stores no class when none is named.
  const [lifetimeClass, setLifetimeClass] = useState<HighlightLifetimeClass | null>(null);
  const [loc, setLoc] = useState<LocState>({ source: 'none' });
  // A Highlight cannot wait until its author has left. With delayed posting on, or unread, it goes out without its place.
  const delayed = useDelayedPosting(visible);
  const [showPlaceNow, setShowPlaceNow] = useState(false);
  const placeHeld = loc.source !== 'none' && (delayed === 'on' || delayed === 'unread');
  const [placePickerOpen, setPlacePickerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [filterEditorOpen, setFilterEditorOpen] = useState(false);
  const [filterEditorAsset, setFilterEditorAsset] = useState<ImagePickerTypes.ImagePickerAsset | null>(null);
  const mediaComposer = useMediaComposer('highlight');
  const [filterId, setFilterId] = useState<string>('original');
  const [filterIntensity, setFilterIntensity] = useState<number>(100);

  const pending = useRef<AbortController | null>(null);
  const uploadReceipt = useRef<{ key: string; value: MediaUploadResult } | null>(null);
  const publishIntent = useRef<{ fingerprint: string; operationId: string } | null>(null);
  useEffect(() => () => {
    pending.current?.abort(); pending.current = null; submitLockRef.current = false;
  }, [visible]);
  const close = () => {
    pending.current?.abort(); pending.current = null; submitLockRef.current = false;
    onClose();
  };

  // Reset non-media form fields when the composer opens so the form is fresh
  // each time. Media state (mediaUri and related) is intentionally NOT reset
  // here — that would lose picked media when the user closes and reopens the
  // sheet without submitting (the "reopen-loses-media" bug).
  // Media is reset explicitly after a successful submit or via the × remove button.
  useEffect(() => {
    if (visible) {
      setSubmitting(false);
      setCaption('');
      setVis('public');
      setExpiresInHours(24);
      setLoc({ source: 'none' }); setShowPlaceNow(false);
      setPlacePickerOpen(false);
      setError(null);
      setFilterEditorOpen(false);
      setFilterEditorAsset(null);
      setFilterId('original');
      setFilterIntensity(100);
    }
  }, [visible]);

  function handlePickedAsset(a: ImagePickerTypes.ImagePickerAsset) {
    const mime = a.mimeType ?? (a.type === 'video' ? 'video/mp4' : 'image/jpeg');
    const asVideo = mime.startsWith('video/') || a.type === 'video';
    const durationSec = a.duration ? a.duration / 1000 : null;

    if (asVideo && durationSec != null && durationSec > VIDEO_MAX_DURATION_SECONDS.highlight) {
      setError(`Highlights can be up to ${VIDEO_MAX_DURATION_SECONDS.highlight}s. Your video is ${durationSec.toFixed(1)}s.`);
      return;
    }

    const picked = {
      uri: a.uri,
      mimeType: mime,
      fileName: a.fileName ?? null,
      fileSize: a.fileSize ?? null,
      width: a.width,
      height: a.height,
      type: a.type,
    };
    const v = validateMedia(picked, { surface: 'highlight' });
    if (!v.ok) { setError(v.message); return; }

    uploadReceipt.current = null; publishIntent.current = null;
    setMimeType(mime);
    setIsVideo(asVideo);
    setVideoDuration(durationSec);
    setFileSize(a.fileSize ?? null);
    if (asVideo) {
      // Videos skip the filter editor, as PulseCreate's always have. A video is only relabelled after the pick, so the
      // editor's full-screen Modal was presented in the same tick that the camera and the source sheet were dismissing,
      // and the phone froze on a just-recorded video (owner's iPhone, 2026-10-23). The editor's preview is also an
      // <Image>, which cannot show a video, and its video "filter" is metadata only.
      setMediaUri(a.uri);
      setFilterId('original');
      setFilterIntensity(100);
      return;
    }
    setFilterEditorAsset(a);
    setFilterEditorOpen(true);
  }

  const handleFilterApply = useCallback((result: FilterApplyResult) => {
    setFilterEditorOpen(false);
    setMediaUri(result.uri);
    setFilterId(result.filterId);
    setFilterIntensity(result.filterIntensity);
    setFilterEditorAsset(null);
  }, []);

  function applyPlace(p: import('../lib/location/placeTypes').Place) {
    if (p.source === 'gps' && p.lat != null && p.lng != null) {
      setLoc({ source: 'gps', lat: p.lat, lng: p.lng, name: p.name, city: p.city, country: p.country });
    } else {
      setLoc({ source: 'manual', name: p.name, city: p.city, country: p.country });
    }
    setPlacePickerOpen(false);
  }

  async function handleSubmit() {
    if (!visible || !mediaUri || submitLockRef.current) return;
    const owner = captureMessagingOwnerRequest();
    if (!owner?.isCurrent() || owner.ownerId !== userId) {
      owner?.invalidate(); setError('Sign in again before sharing this Highlight.'); return;
    }
    const request = new AbortController();
    pending.current = request; submitLockRef.current = true;
    const current = () => pending.current === request && !request.signal.aborted && owner.isCurrent();
    setSubmitting(true); setError(null);
    try {
      const key = JSON.stringify([owner.ownerId, owner.sessionId, mediaUri, mimeType]);
      let receipt = uploadReceipt.current?.key === key ? uploadReceipt.current.value : null;
      if (!receipt) {
        receipt = await uploadMedia({ uri: mediaUri, mimeType, fileSize, duration: videoDuration, type: isVideo ? 'video' : 'image' },
          { surface: 'highlight', signal: request.signal }, owner);
        if (!current()) return;
        if (!receipt.ok || !receipt.url) {
          setError(`Upload failed. ${errorCopy(receipt.message, 'Please try the upload again.')}`); return;
        }
        uploadReceipt.current = { key, value: receipt };
      }
      const duration = isVideo ? receipt.durationSeconds ?? videoDuration : null;
      if (isVideo && (duration == null || !Number.isFinite(duration) || duration <= 0 || duration > VIDEO_MAX_DURATION_SECONDS.highlight)) {
        setError(duration != null && duration > VIDEO_MAX_DURATION_SECONDS.highlight
          ? `This video is longer than ${VIDEO_MAX_DURATION_SECONDS.highlight}s. Choose a shorter clip.`
          : 'The duration of this video could not be verified. Choose another clip.');
        return;
      }
      const place = placeHeld && !showPlaceNow ? { source: 'none' as const } : loc;
      const intent = {
        mediaUrl: receipt.url!, mediaType: receipt.mediaType ?? mimeType,
        videoDurationSeconds: duration, mediaDurationSeconds: duration == null ? null : Math.ceil(duration),
        mediaThumbnailUrl: receipt.thumbnailUrl ?? null,
        caption: caption.trim() || null,
        locationName: place.source === 'none' ? null : place.source === 'manual' ? place.name : (place.name ?? place.city),
        locationCity: place.source === 'gps' ? place.city : null, locationCountry: place.source === 'gps' ? place.country : null,
        ...(placeHeld && showPlaceNow ? { showPlaceNow } : {}),
        visibility: vis, expiresInHours, filterId, filterIntensity, lifetimeClass,
      };
      const fingerprint = JSON.stringify(intent);
      if (publishIntent.current?.fingerprint !== fingerprint) publishIntent.current = { fingerprint, operationId: newPostDestinationOperation() };
      const result = await createHighlight({ ...intent, operationId: publishIntent.current.operationId }, owner, request.signal);
      if (!current()) return;
      if (!result.ok || !result.data) {
        setError(`Upload complete. Couldn’t publish the Highlight. ${errorCopy(result.message, 'Try again.', UNCONFIRMED_CHANGE)}`); return;
      }
      uploadReceipt.current = null; publishIntent.current = null;
      setMediaUri(null); setMimeType('image/jpeg'); setIsVideo(false); setVideoDuration(null); setFileSize(null);
      onSuccess?.(); onClose();
    } catch (error) {
      if (current()) setError(uploadReceipt.current ? 'Upload complete. Couldn’t confirm publication. Try again.' : 'Couldn’t upload the selected file. Try again.');
    } finally {
      owner.invalidate();
      if (pending.current === request) { pending.current = null; submitLockRef.current = false; setSubmitting(false); }
    }
  }

  const locLabel =
    loc.source === 'gps' ? `${loc.name ?? loc.city ?? 'Current location'} · GPS`
    : loc.source === 'manual' ? `${loc.name} · Manual`
    : null;

  const canSubmit = !!mediaUri && !submitting;

  return (
    <Modal dirty={submitting ? false /* closing stops the sharing, and must do so at once */ : Boolean(caption) || undefined} visible={visible} transparent animationType="slide" onRequestClose={close}>
      <DraftChoices now={[vis, expiresInHours, loc]} saved={['public', 24, { source: 'none' }]} />
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}>
        <DraftDismiss style={sheet.shade} onPress={close} accessible={false} importantForAccessibility="no" />
        <View style={[sheet.body, s.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View style={sheet.head}>
            <Text accessibilityRole="header" style={sheet.title}>New Highlight</Text>
            <DraftDismiss onPress={close} hitSlop={8} style={sheet.close} accessibilityRole="button" accessibilityLabel="Close new highlight">
              <X size={21} strokeWidth={2.3} color={brand.ink} />
            </DraftDismiss>
          </View>

          {/* Content-sized, shrinking only past the sheet's 90% cap. `flex: 1` (basis 0) inside this content-sized
              sheet laid out to 0pt on iOS: "New Highlight" opened as a title and a disabled Share button with no
              media picker, caption or place — no highlight could be created. */}
          <FormScrollView
            style={s.form}
            contentContainerStyle={s.scroll}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* Media picker */}
            <View style={s.field}>
              {mediaUri ? null : <Text style={field.label}>Media <Text style={{ color: DANGER }}>*</Text></Text>}
              {mediaUri ? (
                <View style={s.mediaPreviewWrap}>
                  {isVideo && !isLoadablePlaybackUri(mediaUri) ? null : isVideo ? (
                    <Video
                      source={{ uri: mediaUri }}
                      style={s.mediaPreview}
                      resizeMode={ResizeMode.COVER}
                      shouldPlay
                      isLooping
                      isMuted
                      useNativeControls={false}
                    />
                  ) : (
                    <Image source={{ uri: mediaUri }} style={s.mediaPreview} resizeMode="cover" />
                  )}
                  <Pressable style={({ pressed }) => [s.mediaRemove, pressed && choice.pressed]} disabled={submitting} onPress={() => { setMediaUri(null); uploadReceipt.current = null; publishIntent.current = null; }} hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove selected media">
                    <X size={21} strokeWidth={2.3} color={brand.paper} />
                  </Pressable>
                  {isVideo && videoDuration != null && (
                    <View style={s.durationBadge}>
                      <Text style={s.durationText}>{videoDuration.toFixed(1)}s</Text>
                    </View>
                  )}
                </View>
              ) : (
                <MediaPickerButton
                  variant="area" label="Add media"
                  composer={{ ...mediaComposer, onPickResult: handlePickedAsset }}
                  sheetTitle="Add Highlight Media"
                />
              )}
              <Text style={s.mediaHint}>Photos or videos up to {VIDEO_MAX_DURATION_SECONDS.highlight}s</Text>
            </View>

            {/* Caption */}
            <View style={s.field}>
              <Text style={field.label}>Caption</Text>
              <MentionSuggestionList
                suggestions={mentionSuggestions}
                loading={mentionLoading}
                visible={mentionVisible}
                onSelect={(sug) => mentionRef.current?.insertTag(sug)}
              />
              <MentionInput
                ref={mentionRef}
                style={[field.box, field.typed, field.many, s.caption]}
                placeholder="Add a caption…"
                placeholderTextColor={brand.secondary}
                multiline
                value={caption}
                onChangeText={setCaption}
                editable={!submitting}
                textAlignVertical="top"
                maxLength={CAPTION_MAX}
                surface="post"
                onSuggestionsChange={(items, isLoading, trigger) => {
                  setMentionSuggestions(items);
                  setMentionLoading(isLoading);
                  setMentionVisible(!!trigger && (items.length > 0 || isLoading));
                }}
              />
            </View>

            {/* Location */}
            <View style={s.field}>
              <Text style={field.label}>Location</Text>
              <View style={[s.locPickerBtn, loc.source !== 'none' && s.locPickerBtnActive]}>
                <Pressable style={[s.locChoose, loc.source !== 'none' && s.locChooseBesideClear]} onPress={() => setPlacePickerOpen(true)}
                  disabled={submitting}
                  accessibilityRole="button" accessibilityLabel={locLabel ? `Change location, ${locLabel}` : 'Add a location'}>
                  <MapPin size={22} strokeWidth={2.2} color={loc.source !== 'none' ? brand.accent : brand.ink} />
                  <Text style={[s.locPickerText, loc.source === 'none' && s.locPickerPlaceholder]} numberOfLines={1}>
                    {locLabel ?? 'Add a location…'}
                  </Text>
                </Pressable>
                {loc.source !== 'none' && (
                  <Pressable style={s.locClear} disabled={submitting} hitSlop={{ top: 8, right: 11, bottom: 8, left: 8 }} onPress={() => setLoc({ source: 'none' })} accessibilityRole="button" accessibilityLabel="Clear location">
                    <X size={19} strokeWidth={2.4} color={brand.paper} />
                  </Pressable>
                )}
              </View>
              {placeHeld ? (
                <View style={s.placeNow}>
                  <Text style={s.placeNowText}><Text style={s.placeNowName}>Show the place now{'\n'}</Text>
                    {showPlaceNow ? 'The place is shown as soon as you share this.'
                      : delayed === 'on' ? 'You use delayed posting. A Highlight cannot wait, so it is shared without the place.'
                      : 'Your setting for delayed posting could not be read, so this is shared without the place.'}
                  </Text>
                  <SettingsSwitch accessibilityLabel="Show the place now" value={showPlaceNow} onValueChange={setShowPlaceNow} disabled={submitting} />
                </View>
              ) : null}
            </View>

            {/* Visibility */}
            <View style={s.field}>
              <Text style={field.label}>Who can see this?</Text>
              <View style={choice.row}>
                {VISIBILITIES.map(({ value, label }) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(vis === value) }} {...webState({ selected: Boolean(vis === value) })}
                    key={value}
                    style={({ pressed }) => [choice.chip, vis === value && choice.on, pressed && choice.pressed]}
                    disabled={submitting} onPress={() => setVis(value)}
                  >
                    <Text style={[choice.text, vis === value && choice.textOn]}>{label}</Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <HighlightLifetimePicker value={lifetimeClass} onChange={setLifetimeClass} />

            {/* Duration */}
            <View style={s.field}>
              <Text style={field.label}>Expires in</Text>
              <View style={choice.row}>
                {DURATIONS.map(({ hours, label }) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(expiresInHours === hours) }} {...webState({ selected: Boolean(expiresInHours === hours) })}
                    key={hours}
                    style={({ pressed }) => [choice.chip, expiresInHours === hours && choice.on, pressed && choice.pressed]}
                    disabled={submitting} onPress={() => setExpiresInHours(hours)}
                  >
                    <Text style={[choice.text, expiresInHours === hours && choice.textOn]}>{label}</Text>
                  </Pressable>
                ))}
              </View>
            </View>

            {error && (
              <View style={s.errorBox}>
                <Text style={s.errorText}>{error}</Text>
              </View>
            )}
          </FormScrollView>

          <View style={s.footer}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Share Highlight"
              accessibilityState={{ busy: Boolean(submitting) }}
              style={({ pressed }) => [sheet.main, !canSubmit && !submitting && sheet.mainOff, pressed && choice.pressed]}
              onPress={handleSubmit}
              disabled={!canSubmit}
            >
              {submitting
                ? <ActivityIndicator size="small" color={brand.ink} />
                : <Text style={[sheet.mainText, !canSubmit && sheet.mainTextOff]}>Share Highlight</Text>}
            </Pressable>
          </View>
        </View>
      </KeyboardSafeScrollView>

      {/* Place picker */}
      <GlobalPlacePicker
        visible={placePickerOpen}
        title="Tag a Location"
        usedFor="highlight_location"
        onSelect={applyPlace}
        onClose={() => setPlacePickerOpen(false)}
      />

      {/* Filter editor — opens after media pick, before storing */}
      {filterEditorOpen && filterEditorAsset && (
        <MediaFilterEditor
          file={{
            uri: filterEditorAsset.uri,
            mimeType: filterEditorAsset.mimeType ?? (filterEditorAsset.type === 'video' ? 'video/mp4' : 'image/jpeg'),
            width: filterEditorAsset.width ?? null,
            height: filterEditorAsset.height ?? null,
          }}
          mediaType={filterEditorAsset.type === 'video' || (filterEditorAsset.mimeType ?? '').startsWith('video/') ? 'video' : 'image'}
          onApply={handleFilterApply}
          onCancel={() => {
            setFilterEditorOpen(false);
            setFilterEditorAsset(null);
          }}
        />
      )}
    </Modal>
  );
}

const s = StyleSheet.create({
  // The surface of the sheet, in the colour of the page; its shape is formKit's.
  sheet: {
    backgroundColor: color.paper,
    maxHeight: '92%',
  },
  form: { flexGrow: 0, flexShrink: 1 },
  scroll: { paddingHorizontal: 20, paddingBottom: space.xl, gap: 22 },
  field: { gap: 10 },
  mediaHint: { ...field.hint },
  mediaPreviewWrap: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  mediaPreview: { width: '100%', height: 380, backgroundColor: brand.ink },
  mediaRemove: { position: 'absolute', top: 12, right: 12, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: 'rgba(20,20,22,0.72)', alignItems: 'center', justifyContent: 'center' },
  durationBadge: { position: 'absolute', bottom: 14, left: 14, backgroundColor: 'rgba(20,20,22,0.72)', paddingHorizontal: 13, paddingVertical: 7, borderRadius: 16 },
  durationText: { fontVariant: ['tabular-nums'], fontSize: 15, lineHeight: 19, color: brand.paper, fontWeight: '700', letterSpacing: -0.2 },
  caption: { minHeight: 104, fontSize: 18, lineHeight: 24, fontWeight: '600' },
  locPickerBtn: { flexDirection: 'row', borderRadius: 18, backgroundColor: brand.soft },
  // The row's padding lives in its two actions, so the whole field stays pressable and nothing in it moves.
  locChoose: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 58, paddingHorizontal: 18, paddingVertical: 14 },
  locChooseBesideClear: { paddingRight: 8 },
  placeNow: { flexDirection: 'row', alignItems: 'center', gap: space.lg, borderRadius: 20, backgroundColor: brand.soft, padding: 18 },
  placeNowName: { fontSize: 17, lineHeight: 23, color: brand.ink, fontWeight: '700', letterSpacing: -0.35 },
  placeNowText: { ...field.hint, flex: 1 },
  locClear: { justifyContent: 'center', minHeight: 44, paddingLeft: 8, paddingRight: 18 },
  locPickerBtnActive: { backgroundColor: brand.ink },
  locPickerText: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.paper },
  locPickerPlaceholder: { color: brand.ink },
  errorBox: { backgroundColor: DANGER_GROUND, borderRadius: 20, padding: 16 },
  errorText: { ...field.error, fontSize: 15, lineHeight: 21 },
  footer: { paddingHorizontal: 20, paddingTop: 12 },
});
import { isLoadablePlaybackUri } from '../services/playbackUri.ts'; import { webState } from '../lib/spokenOnWeb.ts'; // 2026-10-24 video playback: the one playback rule
