/**
 * HighlightComposer — bottom sheet for creating a Highlight.
 * Media picker (photo + video ≤10s), caption, location tag,
 * visibility selector, duration selector, then POST /api/highlights.
 *
 * Video picks are previewed with a native expo-av player (muted, looping).
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, Pressable, Modal, StyleSheet, Switch,
  Image, ActivityIndicator,
} from 'react-native'; import { FormScrollView } from './ui/FormScrollView.tsx';
import { MentionInput, type MentionInputHandle } from './MentionInput.tsx';
import { MentionSuggestionList } from './MentionSuggestionList.tsx';
import type { AnyMentionSuggestion } from '../services/tagging.ts';
import type * as ImagePickerTypes from 'expo-image-picker';
import { Video, ResizeMode } from 'expo-av';
import { X, Video as VideoIcon, MapPin } from 'lucide-react-native';
import { useMediaComposer } from '../hooks/useMediaComposer.ts';
import { MediaPickerButton } from './ui/MediaPickerButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, radius, type as t, shadow, avatar } from '../theme/tokens.ts';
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
  { hours: 3,  label: formatSpan(3, 'hour') },
  { hours: 6,  label: formatSpan(6, 'hour') },
  { hours: 12, label: formatSpan(12, 'hour') },
  { hours: 24, label: formatSpan(24, 'hour') },
  { hours: 48, label: formatSpan(48, 'hour') },
];

const VISIBILITIES: { value: HighlightVisibility; label: string }[] = [
  { value: 'public',           label: tr('stories.everyone') },
  { value: 'travelers_nearby', label: tr('stories.nearbyTravelers') },
  { value: 'circle_only',      label: tr('stories.myCircle') },
  { value: 'trip_only',        label: tr('stories.tripMembers') },
  { value: 'private',          label: tr('stories.onlyMe') },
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
      setError(tr('stories.highlightsCanUpVideo', { span: formatSpan(VIDEO_MAX_DURATION_SECONDS.highlight, 'second'), span2: formatSpan(durationSec.toFixed(1), 'second') }));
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
      owner?.invalidate(); setError(tr('stories.signAgainBeforeSharingHighlight')); return;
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
          setError(tr('stories.uploadFailed', { message: errorCopy(receipt.message, tr('stories.pleaseTryUploadAgain')) })); return;
        }
        uploadReceipt.current = { key, value: receipt };
      }
      const duration = isVideo ? receipt.durationSeconds ?? videoDuration : null;
      if (isVideo && (duration == null || !Number.isFinite(duration) || duration <= 0 || duration > VIDEO_MAX_DURATION_SECONDS.highlight)) {
        setError(duration != null && duration > VIDEO_MAX_DURATION_SECONDS.highlight
          ? tr('stories.thisVideoLongerThanChooseShorterClip', { span: formatSpan(VIDEO_MAX_DURATION_SECONDS.highlight, 'second') })
          : tr('stories.theDurationVideoCouldNotVerifiedChoose'));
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
        setError(tr('stories.uploadCompleteCouldntPublishHighlight', { message: errorCopy(result.message, tr('stories.tryAgain'), UNCONFIRMED_CHANGE) })); return;
      }
      uploadReceipt.current = null; publishIntent.current = null;
      setMediaUri(null); setMimeType('image/jpeg'); setIsVideo(false); setVideoDuration(null); setFileSize(null);
      onSuccess?.(); onClose();
    } catch (error) {
      if (current()) setError(uploadReceipt.current ? tr('stories.uploadCompleteCouldntConfirmPublication') : tr('stories.couldntUploadSelectedFileTryAgain'));
    } finally {
      owner.invalidate();
      if (pending.current === request) { pending.current = null; submitLockRef.current = false; setSubmitting(false); }
    }
  }

  const locLabel =
    loc.source === 'gps' ? tr('stories.gps', { name: loc.name ?? loc.city ?? tr('stories.currentLocation') })
    : loc.source === 'manual' ? tr('stories.manual', { name: loc.name })
    : null;

  const canSubmit = !!mediaUri && !submitting;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessible={false} importantForAccessibility="no" />
        <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View style={s.grab} />
          <View style={s.head}>
            <Text style={s.headTitle}>{tr('stories.newHighlight')}</Text>
            <Pressable onPress={close} hitSlop={8} style={s.closeBtn} accessibilityRole="button" accessibilityLabel={tr('stories.closeNewHighlight')}>
              <X size={18} color={color.ink} />
            </Pressable>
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
              <Text style={s.fieldLabel}>{trx('stories.media', { text: <Text style={{ color: color.signal }}>*</Text> })}</Text>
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
                  <Pressable style={s.mediaRemove} disabled={submitting} onPress={() => { setMediaUri(null); uploadReceipt.current = null; publishIntent.current = null; }} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('stories.removeSelectedMedia')}>
                    <X size={14} color="#fff" />
                  </Pressable>
                  {isVideo && videoDuration != null && (
                    <View style={s.durationBadge}>
                      <Text style={s.durationText}>{formatSpan(videoDuration.toFixed(1), 'second')}</Text>
                    </View>
                  )}
                </View>
              ) : (
                <MediaPickerButton
                  composer={{ ...mediaComposer, onPickResult: handlePickedAsset }}
                  sheetTitle={tr('stories.addHighlightMedia')}
                />
              )}
              <Text style={s.mediaHint}>{tr('stories.photosVideosUp', { span: formatSpan(VIDEO_MAX_DURATION_SECONDS.highlight, 'second') })}</Text>
            </View>

            {/* Caption */}
            <View style={s.field}>
              <Text style={s.fieldLabel}>{tr('stories.caption')}</Text>
              <MentionSuggestionList
                suggestions={mentionSuggestions}
                loading={mentionLoading}
                visible={mentionVisible}
                onSelect={(sug) => mentionRef.current?.insertTag(sug)}
              />
              <MentionInput
                ref={mentionRef}
                style={[s.input, s.multiline]}
                placeholder={tr('stories.addACaption')}
                placeholderTextColor={color.faint}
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
              <Text style={s.fieldLabel}>{tr('stories.location')}</Text>
              <View style={[s.locPickerBtn, loc.source !== 'none' && s.locPickerBtnActive]}>
                <Pressable style={[s.locChoose, loc.source !== 'none' && s.locChooseBesideClear]} onPress={() => setPlacePickerOpen(true)}
                  disabled={submitting}
                  accessibilityRole="button" accessibilityLabel={locLabel ? tr('stories.changeLocation', { locLabel }) : tr('stories.addALocation')}>
                  <MapPin size={14} color={loc.source !== 'none' ? color.signal : color.mute} />
                  <Text style={[s.locPickerText, loc.source === 'none' && s.locPickerPlaceholder]} numberOfLines={1}>
                    {locLabel ?? tr('stories.addALocation2')}
                  </Text>
                </Pressable>
                {loc.source !== 'none' && (
                  <Pressable style={s.locClear} disabled={submitting} hitSlop={8} onPress={() => setLoc({ source: 'none' })} accessibilityRole="button" accessibilityLabel={tr('stories.clearLocation')}>
                    <X size={13} color={color.mute} />
                  </Pressable>
                )}
              </View>
              {placeHeld ? (
                <View style={s.placeNow}>
                  <Text style={s.placeNowText}><Text style={{ color: color.ink, fontWeight: '700' }}>{tr('stories.showPlaceNow')}{'\n'}</Text>
                    {showPlaceNow ? tr('stories.placeShownAtOnce')
                      : delayed === 'on' ? tr('stories.delayedSharedWithoutPlace')
                      : tr('stories.delayedUnknownSharedWithoutPlace')}
                  </Text>
                  <Switch accessibilityLabel={tr('stories.showPlaceNow')} value={showPlaceNow} onValueChange={setShowPlaceNow} disabled={submitting}
                    trackColor={{ false: color.haze, true: color.signal + '88' }} />
                </View>
              ) : null}
            </View>

            {/* Visibility */}
            <View style={s.field}>
              <Text style={s.fieldLabel}>{tr('stories.whoCanSeeThis')}</Text>
              <View style={s.chipRow}>
                {VISIBILITIES.map(({ value, label }) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(vis === value) }}
                    key={value}
                    style={[s.chip, vis === value && s.chipOn]}
                    disabled={submitting} onPress={() => setVis(value)}
                  >
                    <Text style={[s.chipText, vis === value && s.chipTextOn]}>{label}</Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <HighlightLifetimePicker value={lifetimeClass} onChange={setLifetimeClass} />

            {/* Duration */}
            <View style={s.field}>
              <Text style={s.fieldLabel}>{tr('stories.expiresIn')}</Text>
              <View style={s.chipRow}>
                {DURATIONS.map(({ hours, label }) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(expiresInHours === hours) }}
                    key={hours}
                    style={[s.chip, expiresInHours === hours && s.chipOn]}
                    disabled={submitting} onPress={() => setExpiresInHours(hours)}
                  >
                    <Text style={[s.chipText, expiresInHours === hours && s.chipTextOn]}>{label}</Text>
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
              accessibilityLabel={tr('stories.shareHighlight')}
              accessibilityState={{ busy: Boolean(submitting) }}
              style={[s.submitBtn, !canSubmit && s.submitDisabled]}
              onPress={handleSubmit}
              disabled={!canSubmit}
            >
              {submitting
                ? <ActivityIndicator size="small" color={color.onInk} />
                : <Text style={s.submitText}>{tr('stories.shareHighlight')}</Text>}
            </Pressable>
          </View>
        </View>
      </KeyboardSafeScrollView>

      {/* Place picker */}
      <GlobalPlacePicker
        visible={placePickerOpen}
        title={tr('stories.tagALocation')}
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
  backdrop: { flex: 1, backgroundColor: 'rgba(17,17,15,0.45)' },
  sheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '90%',
    ...shadow.float,
  },
  grab: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: color.haze, marginTop: 10, marginBottom: 4 },
  head: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: 10 },
  headTitle: { ...t.heading, color: color.ink, flex: 1 },
  closeBtn: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze },
  form: { flexGrow: 0, flexShrink: 1 },
  scroll: { paddingHorizontal: space.lg, paddingBottom: space.lg, gap: space.md },
  field: { gap: 6 },
  fieldLabel: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.mute, letterSpacing: 0.8, textTransform: 'uppercase' },
  mediaBtns: { flexDirection: 'row', gap: space.md },
  mediaBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: color.paperRaised, borderWidth: 1.5, borderColor: color.haze, borderRadius: radius.md, paddingVertical: space.md },
  mediaBtnText: { ...t.small, fontWeight: '700', color: color.ink },
  mediaHint: { ...t.small, color: color.faint, fontSize: 11 },
  mediaPreviewWrap: { position: 'relative' },
  mediaPreview: { width: '100%', height: 220, borderRadius: radius.md, backgroundColor: color.haze },
  videoPlayOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md },
  mediaRemove: { position: 'absolute', top: 8, end: 8, width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, backgroundColor: 'rgba(17,17,15,0.6)', alignItems: 'center', justifyContent: 'center' },
  durationBadge: { position: 'absolute', bottom: 8, start: 8, backgroundColor: 'rgba(17,17,15,0.6)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.sm },
  durationText: { fontFamily: 'Courier', fontSize: 11, color: '#fff', fontWeight: '700' },
  input: { ...t.body, color: color.ink, backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 10 },
  multiline: { height: 80, paddingTop: 10 },
  locLabel: { ...t.small, color: color.success, fontWeight: '600' },
  locPickerBtn: { flexDirection: 'row', borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, backgroundColor: color.paperRaised },
  // The row's padding lives in its two actions, so the whole field stays pressable and nothing in it moves.
  locChoose: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: space.md, paddingVertical: 12 },
  locChooseBesideClear: { paddingEnd: 8 },
  placeNow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  placeNowText: { ...t.small, color: color.mute, flex: 1 },
  locClear: { justifyContent: 'center', paddingEnd: space.md },
  locPickerBtnActive: { borderColor: color.signal },
  locPickerText: { flex: 1, ...t.body, color: color.ink },
  locPickerPlaceholder: { color: color.faint },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  chipOn: { backgroundColor: color.signal, borderColor: color.signal },
  chipText: { ...t.small, fontWeight: '700', color: color.ink, fontSize: 12 },
  chipTextOn: { color: color.onInk },
  errorBox: { backgroundColor: '#FEF2F2', borderRadius: radius.md, padding: space.md },
  errorText: { ...t.small, color: color.signal, fontWeight: '600' },
  footer: { paddingHorizontal: space.lg, paddingTop: space.md },
  submitBtn: { backgroundColor: color.ink, borderRadius: radius.md, paddingVertical: 14, alignItems: 'center' },
  submitDisabled: { opacity: 0.4 },
  submitText: { ...t.bodyStrong, color: color.onInk },
});
import { isLoadablePlaybackUri } from '../services/playbackUri.ts'; import { formatSpan, tr } from '../i18n/index.ts'; import { trx } from '../i18n/rich.ts'; // 2026-10-24 video playback: the one playback rule
