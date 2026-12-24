import { useLocalComposerDraft } from '../hooks/useLocalComposerDraft.ts';
import { useComposerOutcome } from '../hooks/useComposerOutcome.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { preserveDraftAsset, discardDraftAsset, restoreDraftAsset, releaseDraftPreview } from '../services/composerDraftAsset.ts';
import { retryComposerUploadCleanup } from '../services/composerUploadCleanup.ts';
import { newClientEventId } from '../services/clientEventId.ts';
import { isPostComposerDraft, postComposerNonempty, type PostComposerDraft } from '../services/postComposerDraft.ts';
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { useRecordingStampDraft } from '../features/capture-stamps/useRecordingStampDraft.ts';
import { WritingAssistControl } from '../platform/input-assistance/compass/WritingAssistControl.tsx';
import { AI_WRITING_FIELD_IDS } from '../platform/input-assistance/compass/compassFields.ts';
import { RecordingStampOption } from '../features/capture-stamps/RecordingStamp.tsx';
import { beginCaptureSession, bindCameraRecording } from '../features/capture-stamps/recordingStamp.ts';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, Pressable, Modal, ScrollView, StyleSheet, TextInput,
  Image, ActivityIndicator, Switch, Platform, Alert,
} from 'react-native'; import { FormScrollView } from './ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
// (KeyboardSafeScrollView is the bare KAV wrapper — the composer page brings
// its own single ScrollView so the submit footer can sit below it, inside the
// KAV, and rise above the keyboard.)
import { postEntityMentions } from './mentionPositions.ts';
import { MentionInput, type MentionInputHandle } from './MentionInput.tsx';
import { MentionSuggestionList } from './MentionSuggestionList.tsx';
import type { AnyMentionSuggestion, TagSpan } from '../services/tagging.ts';
import { router } from 'expo-router';
import * as ImagePicker from 'expo-image-picker'; import { phonePicker } from '../lib/media/phonePicker.ts';
import {
  X, Check, PenLine, Gem, Camera, Mail, UtensilsCrossed,
  MapPin, SlidersHorizontal, Video as VideoIcon, ImageIcon,
} from 'lucide-react-native'; import { HelpCircle } from './icons/directional.tsx';
import { GlobalPlacePicker } from './selectors/GlobalPlacePicker.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PULSE_FILTERS } from '../types/models.ts';
import type { PulseFilter, PostCategory } from '../types/models.ts';
import { color, space, radius, type as t, shadow, layout, avatar, icon } from '../theme/tokens.ts';
import { usePostActions } from '../hooks/usePosts.ts';
import type { PostVisibility, LocationPrivacyMode } from '../services/posts.ts';
import { CAPTURE_QUALITY } from '../constants/mediaLimits.ts'; import { normalizeForUpload } from '../lib/media/normalizeUpload.ts';
import { uploadMedia, validateMedia, type PickedMedia } from '../services/media.ts';
import { useSession } from '../context/SessionContext.tsx';
import type { Place } from '../lib/location/placeTypes.ts';
import { HighlightComposer } from './HighlightComposer.tsx';
import { MediaFilterEditor, type FilterApplyResult } from './MediaFilterEditor.tsx';
import { useMediaPicker } from '../hooks/useMediaPicker.ts';
import { DatePickerField } from './DateTimePickerField';
import { createComposerDismissHandlers, createSubmitLock, createOnceGuard, handleSubmitResult, handleUploadResult, handleFilterApplyResult, TYPE_CATEGORY, CATEGORY_OPTIONS, resolveDefaultCategory, handleCategoryChipPress, resolveCreateCategory, validateCategoryGate } from './PulseCreate.machine';
import { createFilterDismissHandlers } from './PulseFilterSheet.machine';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { loadLastCategory, saveLastCategory, clearLastCategory } from './pulseCreateCategoryStorage.ts';
// §33/§34: what each location choice actually does comes from the client privacy module, not from copy here.
import { locationChoices, NEIGHBORHOOD_ONLY_MODE_FLAG, locationPrivacyHint, locationRequestFields, nextTimeAt } from '../services/media/mediaPrivacy.ts'; import { useFeatureFlags } from '../context/FeatureFlagsContext.tsx'; import { errorCopy } from '../lib/errorCopy.ts'; import { formatSpan, tr } from '../i18n/index.ts';

/* ── Types ── */

const POST_TYPES = [
  { id: 'post_update',     label: tr('posts.postUpdate'),    sub: tr('posts.shareWhatsHappening'),         icon: PenLine,        iconColor: color.signal },
  { id: 'ask_question',    label: tr('posts.askQuestion'),   sub: tr('posts.askTravelersNearby'),            icon: HelpCircle,     iconColor: '#8B5CF6' },
  { id: 'share_moment',    label: tr('posts.shareAMoment'), sub: tr('posts.captureATravelMoment'),         icon: Camera,         iconColor: color.warn },
  { id: 'share_postcard',  label: tr('posts.sharePostcard'), sub: tr('posts.aPhotoFromTrip'),          icon: Mail,           iconColor: color.deep },
  { id: 'share_hidden_gem',label: tr('posts.hiddenGem'),     sub: tr('posts.recommendAPlace'),               icon: Gem,            iconColor: color.success },
  { id: 'share_food_spot', label: tr('posts.foodSpot'),      sub: tr('posts.localFoodRecommendation'),       icon: UtensilsCrossed,iconColor: '#F97316' },
  { id: 'share_highlight', label: tr('posts.highlight'),      sub: tr('posts.photoVideoUp10s'),        icon: VideoIcon,      iconColor: '#E91E8C' },
] as const;
type PostTypeId = typeof POST_TYPES[number]['id'];

// TYPE_CATEGORY and CATEGORY_OPTIONS are imported from PulseCreate.machine
// (single source of truth — the machine tests exercise the same objects).

const SUBMIT_LABEL: Record<PostTypeId, string> = {
  post_update: tr('posts.postUpdate'),
  ask_question: tr('posts.askQuestion'),
  share_moment: tr('posts.shareMoment'),
  share_postcard: tr('posts.sharePostcard'),
  share_hidden_gem: tr('posts.shareHiddenGem'),
  share_food_spot: tr('posts.shareFoodSpot'),
  share_highlight: tr('posts.shareHighlight'),
};

/** Types that bypass the standard post form and open a dedicated composer. */
const DEDICATED_COMPOSERS: Partial<Record<PostTypeId, true>> = {
  share_highlight: true,
};

function needsPlace(t: PostTypeId)  { return t === 'share_hidden_gem' || t === 'share_food_spot'; }
function requiresMedia(t: PostTypeId) { return t === 'share_postcard'; }
function requiresPhoto(t: PostTypeId) { return t === 'share_postcard'; }
function photoLabel(t: PostTypeId) {
  if (requiresMedia(t)) return tr('posts.photoOrVideoRequired');
  if (t === 'share_moment') return tr('posts.photoOrVideoRecommended');
  return tr('posts.photoOrVideoOptional');
}

function validate(
  type: PostTypeId,
  text: string,
  placeName: string,
  media: PickedMedia | null,
  selectedCategory: PostCategory | null,
): string | null {
  // Defense-in-depth: if the post type maps to a default category but none was
  // selected (e.g. due to a state bug), block submit before the API is called.
  if (TYPE_CATEGORY[type] && !selectedCategory) {
    return tr('posts.pickCategoryBeforePosting');
  }
  // Catch new post types that ship without a TYPE_CATEGORY mapping — the chip
  // picker is hidden for those types, so selectedCategory stays null and would
  // silently produce a category-less post without this guard.
  const gate = validateCategoryGate(type, selectedCategory);
  if (!gate.ok) {
    return tr('posts.pickCategoryBeforePosting');
  }
  switch (type) {
    case 'post_update':     return (!text.trim() && !media) ? tr('posts.addTextPhoto') : null;
    case 'ask_question':    return !text.trim() ? tr('posts.typeYourQuestion') : null;
    case 'share_moment':    return (!text.trim() && !media) ? tr('posts.addTextPhoto') : null;
    case 'share_postcard':  return !media ? tr('posts.addPhotoVideoPostcard') : null;
    case 'share_hidden_gem': {
      if (!placeName.trim()) return tr('posts.enterAPlaceName');
      if (!text.trim()) return tr('posts.addADescription');
      return null;
    }
    case 'share_food_spot': {
      if (!placeName.trim()) return tr('posts.enterNameSpot');
      if (!text.trim()) return tr('posts.addARecommendation');
      return null;
    }
    case 'share_highlight':
      // Handled by dedicated HighlightComposer — always "valid" here
      return null;
  }
}

/* ── Filter bottom sheet ── */
export function PulseFilterSheet({
  visible, active, onToggle, onClear, onClose,
}: {
  visible: boolean;
  active: PulseFilter[];
  onToggle: (f: PulseFilter) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const dismiss = createFilterDismissHandlers(onClose);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={dismiss.onRequestClose}>
      <Pressable accessible={false} testID="filter-sheet-backdrop" style={fs.backdrop} onPress={dismiss.onBackdropPress} />
      <View style={fs.sheet}>
        <View style={fs.grab} />
        <View style={fs.head}>
          <Text style={fs.title}>{tr('posts.filterPulse')}</Text>
          <View style={{ flex: 1 }} />
          {active.length > 0 && (
            <Pressable onPress={onClear} hitSlop={layout.hitSlop}><Text style={fs.clear}>{tr('posts.clear', { count: active.length })}</Text></Pressable>
          )}
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} testID="filter-sheet-close-btn" onPress={dismiss.onCloseButtonPress} hitSlop={layout.hitSlop} style={fs.x}><X size={18} color={color.ink} /></Pressable>
        </View>
        <ScrollView contentContainerStyle={fs.chips}>
          {PULSE_FILTERS.map((f) => {
            const on = active.includes(f);
            const label = FILTER_LABELS[f];
            return (
              <Pressable key={f} style={[fs.chip, on && fs.chipOn]} onPress={() => onToggle(f)}>
                {on ? <Check size={14} color={color.onInk} /> : null}
                <Text style={[fs.chipText, on && fs.chipTextOn]}>{label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <Pressable testID="filter-sheet-apply" style={fs.apply} onPress={dismiss.onApplyPress}>
          <Text style={fs.applyText}>{tr('posts.showResults')}</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

/* ── Unified post composer ── */
type UnifiedPostComposerProps = {
  onClose: () => void;
  onSuccess?: () => void;
  /** When true, the camera launches immediately on mount (native only). */
  openCameraOnMount?: boolean;
  /** Pre-selected place (e.g. when opened from a place page CTA). */
  initialPlace?: Place | null;
  /** A link shared from another post; editable and unpublished until submit. */
  initialText?: string;
  /** Bucket hint passed from a place-page bucket CTA (e.g. 'night'). */
  initialBucket?: string | null; /** Post TO this trip (the trip page's Add Post): sent as `tripId`, so the post lands in the trip's own list. The server keeps trip posts out of the public feeds, and the composer says so. */ tripId?: string | null;
};
export function UnifiedPostComposer(props: UnifiedPostComposerProps) {
  const scope = usePrivateSurfaceKey(); const cameraOpenedRef = useRef(false); // here and not in the draft, which starts again with every change of the viewer
  const { userId } = useSession();
  return <PostDraft cameraOpenedRef={cameraOpenedRef} key={`${scope}:${userId ?? ''}:${props.tripId ?? ''}:${props.initialPlace?.id ?? ''}:${props.initialBucket ?? ''}`} {...props} />;
}
function PostDraft({
  onClose,
  onSuccess,
  openCameraOnMount = false,
  initialPlace = null,
  initialText = '',
  initialBucket = null, tripId = null, cameraOpenedRef,
}: UnifiedPostComposerProps & { cameraOpenedRef: React.MutableRefObject<boolean> }) {
  const insets = useSafeAreaInsets();
  const { create, submitting } = usePostActions();
  const { signOut, userId } = useSession();
  const [owner] = useState(captureMessagingOwnerRequest);
  const record = useComposerOutcome('post');
  const closed = useRef(false);
  const publishing = useRef(false);
  const [initial] = useState<PostComposerDraft>(() => ({ selectedType: initialText ? 'post_update' : null,
    selectedCategory: initialText ? resolveDefaultCategory('post_update') : null, text: initialText, placeName: '',
    media: null, vis: 'public', selectedPlace: initialPlace, addToPassport: false, filterId: 'original', filterIntensity: 100,
    locationPrivacyMode: 'none', scheduledTime: null }));
  const draft = useLocalComposerDraft({ accountId: owner?.ownerId === userId ? userId : null, composer: `post:${tripId ?? ''}:${initialPlace?.id ?? ''}:${initialBucket ?? ''}`,
    initial, validate: isPostComposerDraft, nonempty: postComposerNonempty, onLeave: () => record('left_with_unsent') });
  const { selectedCategory, text, placeName, media, vis, selectedPlace, addToPassport, filterId, filterIntensity, locationPrivacyMode } = draft.value;
  const selectedType = draft.value.selectedType as PostTypeId | null;
  const scheduledTime = draft.value.scheduledTime ? new Date(draft.value.scheduledTime) : null;
  const field = useCallback(<K extends keyof PostComposerDraft,>(key: K, value: PostComposerDraft[K]) => draft.setValue(previous => {
    if (Object.is(previous[key], value)) return previous;
    const operationField = key === 'uploadOperation' || key === 'publicationOperation' || key === 'uploadCompleted' || key === 'uploadedMedia';
    if (!operationField && previous.uploadOperation && owner) void retryComposerUploadCleanup(owner, previous.uploadOperation).catch(() => {});
    return { ...previous, ...(!operationField ? { uploadOperation: undefined, uploadCompleted: undefined, uploadedMedia: undefined, publicationOperation: undefined } : {}), [key]: value };
  }), [draft.setValue, owner]);
  const setSelectedType = (v: PostTypeId | null) => field('selectedType', v);
  const setSelectedCategory = useCallback((v: PostCategory | null) => field('selectedCategory', v), [field]);
  const setText = (v: string) => field('text', v);
  const setPlaceName = (v: string) => field('placeName', v);
  const [mediaRecoveryBusy, setMediaRecoveryBusy] = useState(false);
  const setMedia = (v: PickedMedia | null) => {
    if (closed.current || !owner?.isCurrent()) return;
    const previous = draft.value.media as (PickedMedia & { recoveryUri?: string }) | null;
    field('media', v);
    const cleanupPrevious = async (replacement?: string) => {
      const old = previous?.recoveryUri ?? previous?.uri;
      if (owner && old && old !== replacement && await draft.persist()) await discardDraftAsset(old, owner.ownerId);
    };
    if (v && owner?.isCurrent()) { setMediaRecoveryBusy(true); void preserveDraftAsset(v.uri, owner).then(async uri => {
      if (!owner.isCurrent()) return;
      // Keep the camera's live recording proof bound to its original URI; save
      // a durable recovery copy only. Reopening does not restore that proof.
      let accepted = false;
      draft.setValue(previous => {
        if (closed.current || previous.media?.uri !== v.uri) return previous;
        accepted = true;
        return { ...previous, media: { ...previous.media, recoveryUri: uri } as PickedMedia };
      });
      if (!accepted) { await discardDraftAsset(uri, owner.ownerId); return; }
      await cleanupPrevious(uri);
    }).catch(() => setError(tr('posts.mediaCouldNotSavedRecoveryKeepScreen'))).finally(() => setMediaRecoveryBusy(false)); }
    else void cleanupPrevious().catch(() => setError(tr('posts.thePreviousDraftMediaCouldNotRemoved')));
  };
  const setVis = (v: PostVisibility) => field('vis', v);
  const setSelectedPlace = (v: Place | null) => field('selectedPlace', v);
  const setAddToPassport = (v: boolean) => field('addToPassport', v);
  const setFilterId = (v: string) => field('filterId', v);
  const setFilterIntensity = (v: number) => field('filterIntensity', v);
  const setLocationPrivacyMode = (v: LocationPrivacyMode) => field('locationPrivacyMode', v);
  const setScheduledTime = (v: Date | null) => field('scheduledTime', v?.toISOString() ?? null);
  const restoredPreview = useRef<string | null>(null);
  const assetRecoveryActive = useRef(true);
  useEffect(() => { assetRecoveryActive.current = true; return () => { assetRecoveryActive.current = false; releaseDraftPreview(restoredPreview.current); }; }, []);
  const savedMediaRestored = useRef(false);
  useEffect(() => {
    if (!draft.ready || savedMediaRestored.current) return;
    savedMediaRestored.current = true;
    const recovered = draft.value.media as (PickedMedia & { recoveryUri?: string }) | null;
    if (recovered?.recoveryUri && userId) void restoreDraftAsset(recovered.recoveryUri, userId).then(uri => { if (!assetRecoveryActive.current || !owner?.isCurrent()) { releaseDraftPreview(uri); return; } restoredPreview.current = uri; draft.setValue(previous => previous.media === recovered ? { ...previous, media: { ...recovered, uri } } : previous); }).catch(() => setError(tr('posts.savedMediaCouldNotRestoredTextKept')));
  }, [draft.ready, draft.setValue, draft.value.media]);
  useEffect(() => { if (owner) void retryComposerUploadCleanup(owner).catch(() => {}); return () => { closed.current = true; }; }, [owner]);

  // True from the moment the submit lock is acquired until the finally block
  // releases it. Covers the upload phase where `submitting` (from usePostActions)
  // is still false, ensuring the button is visually disabled for the full
  // upload → create lifecycle, not just the create phase.
  const [inFlight, setInFlight] = useState(false);





  const mentionRef = useRef<MentionInputHandle>(null);
  // Shared lock across concurrent handleSubmit() calls — prevents double-close
  // on the upload unauthenticated path where `submitting` is still false.
  const submitLock = useRef(createSubmitLock());
  const [mentionSuggestions, setMentionSuggestions] = useState<AnyMentionSuggestion[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionVisible, setMentionVisible] = useState(false);
  const postTags = (draft.value.entityMentions ?? []).map(m => ({
    ...m, displayText: text.slice(m.startChar, m.endChar),
  }));
  const setPostTags = (tags: TagSpan[]) => {
    const refs = tags.flatMap(({ type, id, startChar, endChar }) =>
      type === 'event' || type === 'place' ? [{ type: type as 'event' | 'place', id, startChar, endChar }] : []);
    field('entityMentions', refs.length ? refs.sort((a, b) => a.startChar - b.startChar) : undefined);
  };
  const [captionRevision, setCaptionRevision] = useState(0);
  const replaceCaption = (next: string) => {
    if (text === next) return;
    setPostTags([]);
    setText(next);
    setCaptionRevision(previous => previous + 1);
    setMentionVisible(false);
  };



  const [locationPickerOpen, setLocationPickerOpen] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [highlightComposerOpen, setHighlightComposerOpen] = useState(false);
  const [filterEditorOpen, setFilterEditorOpen] = useState(false);
  const [filterEditorPending, setFilterEditorPending] = useState<PickedMedia | null>(null);


 const { isEnabled } = useFeatureFlags(); const LOCATION_CHOICES = locationChoices({ neighborhoodOnly: isEnabled(NEIGHBORHOOD_ONLY_MODE_FLAG) }); // §34 "Show neighborhood only" is offered only while the server accepts it (census-media §36); with the flag off this is the same list as before


  // Restore the last-used category for the selected post type, falling back to
  // the type default when no preference has been saved yet.
  // The cancellation flag prevents a slow earlier load from overwriting the
  // result of a later load when the user switches types quickly.
  useEffect(() => {
    if (!draft.ready || !selectedType || selectedCategory) return;
    let cancelled = false;
    loadLastCategory(AsyncStorage, selectedType).then((saved) => {
      if (cancelled) return;
      setSelectedCategory(saved ?? resolveDefaultCategory(selectedType));
    });
    return () => { cancelled = true; };
  }, [selectedType, draft.ready, selectedCategory, setSelectedCategory]);

  // Auto-select delayed_until_exit when the user attaches a location
  useEffect(() => {
    if (!draft.ready) return;
    if (!selectedPlace) {
      setLocationPrivacyMode('none');
    } else if (locationPrivacyMode === 'none') {
      setLocationPrivacyMode('delayed_until_exit');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPlace, draft.ready]);

  // Pre-fill scheduledTime when switching to "At a time" so the submit always has a value even if the user never
  // touches the hour. A draft kept from yesterday holds an hour that has passed: it means the next one, not "at once".
  useEffect(() => {
    if (!draft.ready) return;
    if (locationPrivacyMode === 'delayed_until_time' && (scheduledTime === null || scheduledTime.getTime() <= Date.now())) {
      setScheduledTime(scheduledTime ? nextTimeAt(scheduledTime) : new Date(Date.now() + 60 * 60 * 1_000));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationPrivacyMode, draft.ready]);

  // No reset-on-open effect: the composer is a full-screen /create page, so
  // every navigation mounts a fresh instance whose useState initializers
  // already provide clean state.

  const { pickMedia } = useMediaPicker();
  const stamp = useRecordingStampDraft();
  const choicesLocked = submitting || inFlight || !!stamp.pending;

  // Auto-open camera on mount (native only). Fires exactly once for each visit to the page.
  // If the user captures something, 'share_moment' is auto-selected and the
  // asset is fed into the filter-editor pipeline. Cancelling simply shows the
  // regular composer so the user can pick a type and add media manually.
  // A draft that starts again must not open a second one: after a sign-out it came while the page went away, and an iPhone then took no touch any more.
  useEffect(() => {
    if (!openCameraOnMount || cameraOpenedRef.current || Platform.OS === 'web') return;
    let mounted = true;
    (async () => {
      try {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!mounted || !perm.granted) return;
        const capture = await beginCaptureSession();
        if (!mounted) { capture?.owner.invalidate(); return; }
        cameraOpenedRef.current = true; // not before: a draft that starts again until here, such as when the login is read late, still opens it
        const result = await phonePicker(ImagePicker.launchCameraAsync({ exif: true,
          mediaTypes: ['images', 'videos'],
          quality: CAPTURE_QUALITY,
          videoMaxDuration: 60,
        }));
        if (!mounted || result.canceled || !result.assets?.[0]) { capture?.owner.invalidate(); return; }
        const asset = await normalizeForUpload(result.assets[0]); // HEIC → JPEG, oversize photos fitted, the camera's .mov labelled QuickTime
        bindCameraRecording(capture, result.assets[0], asset);
        stamp.select(asset);
        const mime = asset.mimeType ?? (asset.type === 'video' ? 'video/mp4' : 'image/jpeg');
        const picked: PickedMedia = {
          uri: asset.uri,
          photoCapturedAt: asset.photoCapturedAt,
          mimeType: mime,
          fileName: asset.fileName ?? null,
          fileSize: asset.fileSize ?? null,
          width: asset.width,
          height: asset.height,
          type: asset.type as 'image' | 'video',
          duration: asset.duration != null ? asset.duration / 1000 : null,
        };
        const v = validateMedia(picked, { maxVideoDurationSeconds: 60 });
        if (!v.ok) { setError(v.message); return; }
        // Auto-select 'share_moment' so the form is immediately usable
        setSelectedType('share_moment');
        setAddToPassport(true);
        if (picked.type === 'video') {
          // Videos skip the filter editor
          setMedia(picked);
        } else {
          setFilterEditorPending(picked);
          setFilterEditorOpen(true);
        }
      } catch { /* silently show regular composer */ }
    })();
    return () => { mounted = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // intentionally no deps — runs once on mount

  function openPickerSheet() {
    setError(null);
    const maxDuration = selectedType === 'share_highlight' ? 10 : 60;
    pickMedia({
      title: tr('posts.addMedia'), recordingStamp: true,
      mediaTypes: ['images', 'videos'],
      videoMaxDuration: maxDuration,
    }).then((assets) => {
      if (assets?.[0] && !closed.current && assetRecoveryActive.current && owner?.isCurrent()) handlePickResult(assets[0]);
    });
  }

  function handlePickResult(asset: ImagePicker.ImagePickerAsset) {
    stamp.select(asset);
    const mime = asset.mimeType ?? (asset.type === 'video' ? 'video/mp4' : 'image/jpeg');
    const durationSec = asset.duration != null ? asset.duration / 1000 : null;
    const picked: PickedMedia = {
      uri: asset.uri, mimeType: mime,
      photoCapturedAt: (asset as ImagePicker.ImagePickerAsset & { photoCapturedAt?: string | null }).photoCapturedAt,
      fileName: asset.fileName, fileSize: asset.fileSize ?? null,
      width: asset.width, height: asset.height,
      type: asset.type as 'image' | 'video',
      duration: durationSec,
    };
    // Allow video for all post types. Highlights get a shorter limit (10s);
    // everything else gets up to 60s.
    const maxDuration = selectedType === 'share_highlight' ? 10 : 60;
    const v = validateMedia(picked, { maxVideoDurationSeconds: maxDuration });
    if (!v.ok) { setError(v.message); return; }
    if (selectedType === 'share_postcard' || selectedType === 'share_moment') setAddToPassport(true);
    if (picked.type === 'video') {
      // Videos skip the filter editor — store directly.
      setMedia(picked);
    } else {
      setFilterEditorPending(picked);
      setFilterEditorOpen(true);
    }
  }

  const handleFilterApply = useCallback((result: FilterApplyResult) => {
    if (!filterEditorPending) {
      setFilterEditorOpen(false);
      return;
    }
    handleFilterApplyResult(
      {
        ok: true,
        filteredMedia: { ...filterEditorPending, uri: result.uri },
        filterId: result.filterId,
        filterIntensity: result.filterIntensity,
      },
      {
        setMedia: (m) => setMedia(m as PickedMedia),
        setFilterId,
        setFilterIntensity,
        setFilterEditorPending: () => setFilterEditorPending(null),
        setFilterEditorOpen,
        setError,
      },
    );
  }, [filterEditorPending]);

  const locLabel = selectedPlace
    ? `${selectedPlace.displayName}${selectedPlace.source === 'gps' ? ' · GPS' : ''}`
    : null;

  async function handleSubmit() {
    if (!selectedType || submitting || inFlight || !draft.ready || mediaRecoveryBusy || !owner?.isCurrent() || owner.ownerId !== userId || closed.current) return;
    const submitted = draft.value;
    const publicationOperation = submitted.publicationOperation ?? newClientEventId();
    let operation: string | undefined = submitted.uploadOperation;
    if (stamp.pending) return;
    // Acquire the shared submit lock before any async work.
    // The `submitting` flag from usePostActions only flips true inside create(),
    // AFTER the upload phase — so without this lock a rapid double-tap could
    // re-enter here while upload is in flight and call onClose() twice on an
    // unauthenticated upload failure.
    if (!submitLock.current.acquire()) return;
    // Flip inFlight immediately (synchronously after lock acquisition) so the
    // button is visually disabled for the whole upload → create cycle, not only
    // the create phase.
    setInFlight(true);
    setError(null);
    const vErr = validate(selectedType, text, placeName, media, selectedCategory);
    if (vErr) { submitLock.current.release(); setInFlight(false); setError(vErr); return; }

    // Defense-in-depth: even within a single submit invocation wrap onClose so
    // it can only fire once (covers hypothetical paths where both upload and
    // submit legs try to close).
    const closeOnce = createOnceGuard(onClose);

    try {
      field('publicationOperation', publicationOperation);
      if (!await draft.persist()) { setError(tr('posts.yourDraftCouldNotSavedFreeDevice')); return; }
      let uploadedMedia = submitted.uploadedMedia;
      let mediaUrl: string | null = null; let mediaThumbnailUrl: string | null = null;
      let mediaType: string | undefined = undefined;
      if (media && submitted.uploadCompleted && operation && submitted.uploadedMedia) {
        mediaUrl = submitted.uploadedMedia.url; mediaThumbnailUrl = submitted.uploadedMedia.thumbnailUrl ?? null; mediaType = submitted.uploadedMedia.mediaType;
      } else if (media) {
        const stamped = stamp.selected;
        if (stamp.enabled && (!stamped || stamped.uri !== media.uri)) { setError(tr('posts.recordingStampUnavailableTurnOffPost')); return; }
        operation = operation ?? newClientEventId();
        field('uploadOperation', operation);
        if (!await draft.persist()) { setError(tr('posts.yourUploadCouldNotSavedRecoveryFree')); return; }
        const up = await uploadMedia(media, { ...(stamped ? { recording: stamped } : {}), maxVideoDurationSeconds: 60, composerOperationId: operation }, stamped?.session.owner ?? owner);
        if (closed.current || !owner.isCurrent()) { void retryComposerUploadCleanup(owner, operation).catch(() => {}); return; }
        if (!up.ok) record('upload_failed', up.errorKind === 'invalid_type' || up.errorKind === 'too_large' ? 'unsupported_media' : up.errorKind === 'read_failed' ? 'storage' : up.errorKind === 'unauthenticated' ? 'rejected' : 'network');
        if (stamped && (!up.captureAccepted || !stamped.session.owner.isCurrent())) {
          setError(errorCopy(up.message, tr('posts.recordingStampUploadNotAcceptedTryAgain'))); return;
        }
        const outcome = await handleUploadResult(up, {
          onClose: closeOnce,
          signOut,
          navigate: router.replace as (path: string) => void,
          setError,
        });
        if (!outcome.continue) return;
        field('uploadCompleted', true);
        uploadedMedia = { url: outcome.url!, thumbnailUrl: outcome.thumbnailUrl ?? null, mediaType: outcome.mediaType ?? undefined };
        field('uploadedMedia', uploadedMedia);
        if (!await draft.persist()) { setError(tr('posts.yourUploadPrivateButDeviceCouldNot')); return; }
        mediaUrl = outcome.url; mediaThumbnailUrl = outcome.thumbnailUrl;
        mediaType = outcome.mediaType ?? undefined;
      }

      const placePrefix = needsPlace(selectedType) && placeName.trim() ? `📍 ${placeName.trim()}\n` : '';
      const content = `${placePrefix}${text.trim()}`.trim();
      const entityMentions = postEntityMentions(postTags, text, placePrefix);

      let locationFields: Record<string, unknown> = { locationSource: 'none' };
      if (selectedPlace) {
        const isGps = selectedPlace.source === 'gps';
        locationFields = {
          locationSource: isGps ? 'gps' : 'manual',
          locationName: selectedPlace.displayName,
          locationCity: selectedPlace.city,
          locationCountry: selectedPlace.country,
          locationLat: selectedPlace.lat,
          locationLng: selectedPlace.lng,
          ...(isGps ? { userGpsLat: selectedPlace.lat, userGpsLng: selectedPlace.lng } : {}),
        };
      }

      const autoPassport = selectedType === 'share_postcard';
      if (closed.current || !owner.isCurrent()) { if (operation) void retryComposerUploadCleanup(owner, operation).catch(() => {}); return; }
      publishing.current = true;
      const res = await create({
        composerUploadOperationId: operation,
        composerPublicationOperationId: publicationOperation,
        content,
        ...(entityMentions.length ? { entityMentions } : {}),
        visibility: vis,
        mediaUrls: mediaUrl ? [mediaUrl] : [], ...(mediaThumbnailUrl ? { mediaThumbnailUrl } : {}), ...(tripId ? { tripId } : {}), // the video's poster, so the post has a still to show; the trip it was posted to (members only — the server refuses anyone else)
        ...(mediaType ? { mediaType } : {}),
        addToPassport: autoPassport || addToPassport,
        ...locationFields,
        filterId,
        filterIntensity,
        ...locationRequestFields(locationPrivacyMode, scheduledTime),
        category: resolveCreateCategory(selectedCategory),
      }, stamp.selected?.session.owner ?? owner);

      if (res.ok) {
        record('published', undefined, publicationOperation);
        const cleared = await draft.clear(initial, { ...submitted, publicationOperation, ...(operation ? { uploadOperation: operation, uploadCompleted: true, uploadedMedia } : {}) });
        if (cleared && submitted.media) void discardDraftAsset((submitted.media as PickedMedia & { recoveryUri?: string }).recoveryUri ?? submitted.media.uri, owner.ownerId);
      }
      if (res.ok && entityMentions.length && res.data?.entityMentionsSaved !== true) {
        Alert.alert(tr('posts.postSaved'), tr('posts.yourCaptionSavedButEventPlaceLinks'));
      }
      if (res.ok && res.data?.id && stamp.selected) {
        if (!(await stamp.finish({ recording: stamp.selected, type: 'post', id: res.data.id }))) return;
      }
      await handleSubmitResult(res, {
        onSuccess,
        onClose: closeOnce, onHeld: notifyHeldPost, // a post with a live location is held until you leave, and the sheet just closed: on the owner's iPhone camera posts "never showed" (2026-10-23)
        signOut,
        navigate: router.replace as (path: string) => void,
        setError,
      });
    } finally {
      publishing.current = false;
      submitLock.current.release();
      setInFlight(false);
    }
  }

  // Highlight type: open dedicated composer immediately on type select
  function handleTypeSelect(id: PostTypeId) {
    setSelectedType(id); setSelectedCategory(null);
    setError(null);
    if (DEDICATED_COMPOSERS[id]) {
      setHighlightComposerOpen(true);
    }
  }

  // inFlight covers the upload phase; submitting covers the create() call.
  // Both must be false for the button to be interactive.
  const canSubmit = draft.ready && !mediaRecoveryBusy && !!selectedType && !submitting && !inFlight &&
    !DEDICATED_COMPOSERS[selectedType as PostTypeId] &&
    validate(selectedType, text, placeName, media, selectedCategory) === null;

  const leaveComposer = () => {
    if (publishing.current) { setError(tr('posts.yourPostBeingPublishedPleaseWaitConfirmation')); return; }
    if (mediaRecoveryBusy) { setError(tr('posts.yourMediaBeingSavedDevicePleaseWait')); return; }
    closed.current = true;
    if (inFlight) { record('upload_cancelled'); if (draft.value.uploadOperation && owner) void retryComposerUploadCleanup(owner, draft.value.uploadOperation).catch(() => {}); field('uploadOperation', undefined); }
    void draft.persist().then(saved => { if (saved) { draft.leave(); onClose(); } else closed.current = false; });
  };
  const discarding = useRef(false);
  const discardLocalDraft = async () => {
    if (publishing.current || discarding.current) return; discarding.current = true;
    try {
    const discarded = draft.value;
    closed.current = true;
    const cleanup = discarded.uploadOperation && owner ? await retryComposerUploadCleanup(owner, discarded.uploadOperation) : null;
    if (discarded.uploadOperation && cleanup?.pending.includes(discarded.uploadOperation)) {
      closed.current = false;
      setError(tr('posts.couldNotConfirmWhetherUploadPublished'));
      return;
    }
    if (!await draft.clear(initial, discarded)) { closed.current = false; return; }
    if (discarded.uploadOperation && cleanup?.published.includes(discarded.uploadOperation)) {
      record('published', undefined, discarded.publicationOperation);
      Alert.alert(tr('posts.postAlreadyPublished'), tr('posts.theServerConfirmedPostPublishedLocal'));
      onSuccess?.();
    } else record(discarded.uploadCompleted ? 'post_discarded_after_upload' : 'discarded_draft');
    if (discarded.media && owner) await discardDraftAsset((discarded.media as PickedMedia & { recoveryUri?: string }).recoveryUri ?? discarded.media.uri, owner.ownerId).catch(() => {});
    onClose();
    } catch { closed.current = false; setError(tr('posts.draftCouldNotDiscardedSavedCopyKept')); }
    finally { discarding.current = false; }
  };
  const dismiss = createComposerDismissHandlers(leaveComposer);

  // Publishing clears the submitted draft, including its type and attachment.
  // Keep the receipt reachable even when the composer started empty.
  if (stamp.pending) {
    const receipt = stamp.pending;
    const busy = submitting || inFlight;
    const current = () => !closed.current && owner?.ownerId === userId && owner?.isCurrent()
      && receipt.recording.session.owner.isCurrent();
    const done = () => {
      if (!current()) return;
      closed.current = true;
      onSuccess?.();
      onClose();
    };
    const retry = async () => {
      if (busy || !current() || !submitLock.current.acquire()) return;
      setInFlight(true);
      try {
        if (await stamp.finish(receipt)) done();
      } finally {
        submitLock.current.release();
        setInFlight(false);
      }
    };
    return (
      <View style={uc.page}>
        <ScrollView contentContainerStyle={[uc.scroll, { paddingTop: insets.top + space.lg, paddingBottom: insets.bottom + space.lg }]}>
          <Text accessibilityRole="header" style={uc.headTitle}>{tr('posts.recordingStamp')}</Text>
          {busy ? (
            <ActivityIndicator accessibilityLabel={tr('posts.confirmingRecordingStamp')} color={color.signal} />
          ) : (
            <>
              <Text accessibilityRole="alert" style={uc.fieldLabel}>{stamp.stampError}</Text>
              <Pressable accessibilityRole="button" style={uc.submitBtn} onPress={retry}>
                <Text style={uc.submitText}>{tr('posts.retryRecordingStamp')}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={uc.locBtn} onPress={done}>
                <Text style={uc.locBtnText}>{tr('common.done')}</Text>
              </Pressable>
            </>
          )}
        </ScrollView>
      </View>
    );
  }


  return (
    <View style={uc.page}>
      {/* Full-screen page header — safe-area aware. Dismiss = X button
          (Android hardware back pops the /create route via the router). */}
      <View style={[uc.head, { paddingTop: Math.max(insets.top + 8, 60) }]}>
        <Text style={uc.headTitle}>{tr('posts.whatAreYouSharing')}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('posts.closePostComposer')} testID="post-composer-close-btn" onPress={dismiss.onCloseButtonPress} hitSlop={8} style={uc.closeBtn}>
          <X size={18} color={color.ink} />
        </Pressable>
      </View>
      {/* Under the header: above it the clock would lie over the words. "Discard draft" is at the end of the form. */}
      {draft.error ? <View style={[uc.errorBox, uc.draftError]}><Text accessibilityRole="alert" style={uc.errorText}>{draft.error}</Text></View> : null}

      {/* Scrollable body — bare KAV + a single ScrollView, with the sticky
          submit footer as a sibling inside the KAV so it rises above the
          keyboard. (The old bottom-sheet presentation capped height at 88%
          without a scroll container, which clipped the form.) */}
      <KeyboardSafeScrollView style={uc.body}>
        <View style={uc.bodyInner}>
          <FormScrollView
            style={uc.bodyScroll}
            contentContainerStyle={uc.scroll}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {tripId ? <View style={uc.tripNote} testID="post-composer-trip-note"><Text style={uc.tripNoteTitle}>{tr('posts.postingToThisTrip')}</Text><Text style={uc.tripNoteSub}>{tr('posts.itShowsTripsTripPostsNotPublic')}</Text></View> : null}
            {/* When a type is selected show a compact chip; otherwise show the full 2-col grid.
                This keeps the form fields visible even when the keyboard is open. */}
            {selectedType ? (
              (() => {
                const pt = POST_TYPES.find(p => p.id === selectedType)!;
                const Icon = pt.icon;
                return (
                  <Pressable
                    style={uc.typeChip}
                    accessibilityRole="button"
                    accessibilityLabel={tr('posts.changePostType', { label: pt.label })}
                    disabled={choicesLocked}
                    onPress={() => { setSelectedType(null); setError(null); }}
                  >
                    <View style={[uc.typeChipIcon, { backgroundColor: pt.iconColor + '20' }]}>
                      <Icon size={14} color={pt.iconColor} />
                    </View>
                    <Text style={uc.typeChipLabel}>{pt.label}</Text>
                    <View style={{ flex: 1 }} />
                    <X size={14} color={color.mute} />
                  </Pressable>
                );
              })()
            ) : (
              <View style={uc.grid}>
                {POST_TYPES.filter(({ id }) => !tripId || !DEDICATED_COMPOSERS[id]).map(({ id, label, sub, icon: Icon, iconColor }) => ( // a Highlight has its own composer, which cannot post to a trip
                  <Pressable
                    key={id}
                    style={uc.typeCard}
                    accessibilityRole="button"
                    onPress={() => handleTypeSelect(id)}
                  >
                    <View style={uc.typeIcon}>
                      <Icon size={16} color={color.mute} />
                    </View>
                    <Text style={uc.typeLabel}>{label}</Text>
                    <Text style={uc.typeSub} numberOfLines={2}>{sub}</Text>
                  </Pressable>
                ))}
              </View>
            )}

            {/* form fields — appear once type is selected */}
            {selectedType && (
              <View style={uc.form}>
                {/* category chip picker */}
                {!DEDICATED_COMPOSERS[selectedType] && !!TYPE_CATEGORY[selectedType] && (
                  <View style={uc.field}>
                    <View style={uc.fieldLabelRow}>
                      <Text style={uc.fieldLabel}>{tr('posts.category')}</Text>
                      {selectedCategory !== resolveDefaultCategory(selectedType) && (
                        <Pressable
                          onPress={() => {
                            clearLastCategory(AsyncStorage, selectedType);
                            setSelectedCategory(resolveDefaultCategory(selectedType));
                          }}
                          disabled={choicesLocked}
                          accessibilityRole="button"
                        >
                          <Text style={uc.resetLink}>{tr('posts.resetToDefault')}</Text>
                        </Pressable>
                      )}
                    </View>
                    <View style={uc.chipRowWrap}>
                      {CATEGORY_OPTIONS.map(({ value, label }) => (
                        <Pressable
                          key={value}
                          style={[uc.visChip, selectedCategory === value && uc.visChipOn]}
                          onPress={() => {
                            const cat = handleCategoryChipPress(value);
                            setSelectedCategory(cat);
                            saveLastCategory(AsyncStorage, selectedType, cat);
                          }}
                          disabled={choicesLocked}
                          accessibilityRole="button"
                          accessibilityLabel={tr('posts.category2', { label })}
                          accessibilityState={{ selected: selectedCategory === value, disabled: choicesLocked }}
                        >
                          <Text style={[uc.visChipText, selectedCategory === value && uc.visChipTextOn]}>
                            {label}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                )}

                {/* place name — hidden gem / food spot only */}
                {needsPlace(selectedType) && (
                  <View style={uc.field}>
                    <Text style={uc.fieldLabel}>
                      {selectedType === 'share_food_spot' ? tr('posts.nameOfSpot') : tr('posts.placeName')}{' '}
                      <Text style={{ color: color.signal }}>*</Text>
                    </Text>
                    <TextInput
                      style={uc.input}
                      placeholder={selectedType === 'share_food_spot' ? tr('posts.eGLarsianBbq') : tr('posts.eGTopsLookout')}
                      placeholderTextColor={color.faint}
                      value={placeName}
                      onChangeText={setPlaceName}
                      editable={!submitting}
                    />
                  </View>
                )}

                {/* text / description */}
                <View style={uc.field}>
                  <Text style={uc.fieldLabel}>
                    {selectedType === 'ask_question' ? tr('posts.yourQuestion') :
                     selectedType === 'share_hidden_gem' || selectedType === 'share_food_spot' ? tr('common.description') :
                     selectedType === 'share_postcard' ? tr('posts.captionOptional') :
                     tr('posts.whatsOnYourMind')}
                  </Text>
                  <MentionSuggestionList
                    suggestions={mentionSuggestions}
                    loading={mentionLoading}
                    visible={mentionVisible}
                    onSelect={(s) => mentionRef.current?.insertTag(s)}
                  />
                  <MentionInput
                    key={JSON.stringify([userId, draft.ready, captionRevision])}
                    ref={mentionRef}
                    style={[uc.input, uc.multiline]}
                    placeholder={
                      selectedType === 'ask_question' ? tr('posts.whatDoWantKnow') :
                      selectedType === 'share_hidden_gem' ? tr('posts.whyShouldTravelersCheckOut') :
                      selectedType === 'share_food_spot' ? tr('posts.whatMakesWorthTrying') :
                      selectedType === 'share_postcard' ? tr('posts.addACaption') :
                      tr('posts.shareTipStoryUpdate')
                    }
                    placeholderTextColor={color.faint}
                    multiline
                    value={text}
                    onChangeText={setText}
                    editable={!submitting}
                    textAlignVertical="top"
                    surface="post"
                    initialTags={postTags}
                    onTagsChange={setPostTags}
                    onSuggestionsChange={(items, isLoading, trigger) => {
                      setMentionSuggestions(items);
                      setMentionLoading(isLoading);
                      setMentionVisible(!!trigger && (items.length > 0 || isLoading));
                    }}
                  />
                  {(selectedType === 'share_postcard' || selectedType === 'share_moment' || selectedType === 'post_update') && (
                    <WritingAssistControl context="caption" fieldId={AI_WRITING_FIELD_IDS.caption}
                      text={text} onInsert={replaceCaption} disabled={submitting || inFlight} />
                  )}
                </View>

                {/* photo picker */}
                <View style={uc.field}>
                  <Pressable accessibilityRole="button" disabled={submitting || inFlight || !!stamp.pending} onPress={() => router.push('/create-ai')} style={{ minHeight: 44, justifyContent: 'center' }}>
                    <Text style={uc.fieldLabel}>{tr('posts.createAiImageVideo')}</Text>
                  </Pressable>
                  <Text style={uc.fieldLabel}>{photoLabel(selectedType)}</Text>
                  <View style={uc.mediaPicker}>
                    <Pressable
                      style={uc.mediaPreviewWrap}
                      accessibilityRole="button"
                      accessibilityLabel={!media ? tr('posts.addPhotoOrVideo') : media.type === 'video' ? tr('posts.replaceAttachedVideo') : tr('posts.replaceAttachedPhoto')}
                      onPress={openPickerSheet}
                      disabled={choicesLocked}
                    >
                      {media ? (
                        media.type === 'video' ? (
                          <View style={[uc.mediaPreview, uc.videoPreview]} accessibilityLabel={tr('posts.videoAttached')}>
                            <VideoIcon size={28} color="#fff" />
                            <Text style={uc.videoPreviewText}>{media.duration ? tr('posts.video', { span: formatSpan(Math.round(media.duration), 'second') }) : tr('posts.video2')}</Text>
                          </View>
                        ) : <Image source={{ uri: media.uri }} style={uc.mediaPreview} resizeMode="cover" />
                      ) : (
                        <View style={uc.mediaEmpty}>
                          <View style={uc.mediaEmptyIcons}>
                            <Camera size={20} color={color.mute} />
                            <ImageIcon size={20} color={color.mute} />
                          </View>
                          <Text style={uc.mediaEmptyText}>
                            {selectedType === 'share_highlight' ? tr('posts.photoVideoUp10s2') : tr('posts.photoOrVideo')}
                          </Text>
                          <Text style={uc.mediaEmptySub}>{tr('posts.cameraLibrary')}</Text>
                        </View>
                      )}
                    </Pressable>
                    {media && (
                      <Pressable
                        style={uc.mediaRemove}
                        accessibilityRole="button"
                        accessibilityLabel={media.type === 'video' ? tr('posts.removeVideo') : tr('posts.removePhoto')}
                        disabled={choicesLocked}
                        onPress={() => { if (!stamp.pending) { stamp.select(null); setMedia(null); } }}
                        hitSlop={10}
                      >
                        <X size={14} color="#fff" />
                      </Pressable>
                    )}
                  </View>
                  {media?.type === 'video' && stamp.recording?.uri === media.uri && <RecordingStampOption selected={stamp.enabled}
                    disabled={inFlight || !!stamp.pending} onChange={stamp.setEnabled} />}
                </View>

                {/* add to passport toggle — for types that make sense */}
                {selectedType !== 'share_postcard' && (
                  <View style={uc.toggleRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={uc.toggleTitle}>{tr('posts.addToPassport')}</Text>
                      <Text style={uc.toggleSub}>{tr('posts.createsPostcardTravelPassport')}</Text>
                    </View>
                    <Switch
                      accessibilityState={{ checked: addToPassport, disabled: !media || submitting }}
                      accessibilityLabel={tr('posts.addToPassport')}
                      value={addToPassport}
                      onValueChange={setAddToPassport}
                      disabled={!media || submitting}
                      trackColor={{ false: color.haze, true: color.signal }}
                    />
                  </View>
                )}

                {/* location */}
                <View style={uc.field}>
                  <Text style={uc.fieldLabel}>{tr('posts.locationOptional')}</Text>
                  {selectedPlace ? (
                    <View style={uc.locChip}>
                      <MapPin size={13} color={color.signal} />
                      <Text style={uc.locChipText} numberOfLines={1}>{locLabel}</Text>
                      <Pressable
                        onPress={() => setSelectedPlace(null)}
                        accessibilityRole="button"
                        accessibilityLabel={tr('posts.removeLocation')}
                        disabled={choicesLocked}
                        hitSlop={8}
                        style={uc.locChipRemove}
                      >
                        <X size={13} color={color.mute} />
                      </Pressable>
                    </View>
                  ) : (
                    <Pressable
                      style={uc.locBtn}
                      onPress={() => setLocationPickerOpen(true)}
                      accessibilityRole="button"
                      disabled={choicesLocked}
                    >
                      <MapPin size={14} color={color.deep} />
                      <Text style={uc.locBtnText}>{tr('posts.addLocation')}</Text>
                    </Pressable>
                  )}
                </View>

                {/* location privacy — only shown when a location is attached */}
                {selectedPlace !== null && (
                  <View style={uc.field}>
                    <Text style={uc.fieldLabel}>{tr('posts.shareLocation')}</Text>
                    <View style={uc.chipRowWrap}>
                      {LOCATION_CHOICES.map(({ mode, label }) => (
                        <Pressable
                          key={mode}
                          style={[uc.visChip, locationPrivacyMode === mode && uc.visChipOn]}
                          onPress={() => setLocationPrivacyMode(mode)}
                          accessibilityRole="button"
                          accessibilityLabel={tr('posts.location', { label })}
                          accessibilityState={{ selected: locationPrivacyMode === mode, disabled: choicesLocked }}
                          disabled={choicesLocked}
                        >
                          <Text style={[uc.visChipText, locationPrivacyMode === mode && uc.visChipTextOn]}>
                            {label}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    <Text style={uc.privacyHint}>
                      {locationPrivacyHint(locationPrivacyMode, { hasPlace: true, scheduledTime })}
                    </Text>
                    {locationPrivacyMode === 'delayed_until_time' && (
                      <>
                        {/* The field, not the bare wheel: on Android the wheel is a dialog, and it came up again
                            with every letter typed into the text. */}
                        <DatePickerField
                          mode="time"
                          value={scheduledTime}
                          placeholder={tr('posts.chooseTheHour')}
                          onChange={(hour) => setScheduledTime(nextTimeAt(hour))}
                        />
                      </>
                    )}
                  </View>
                )}

                {/* visibility */}
                <View style={uc.field}>
                  <Text style={uc.fieldLabel}>{tr('posts.visibility')}</Text>
                  <View style={uc.chipRow}>
                    {(['public', 'private'] as PostVisibility[]).map((v) => (
                      <Pressable
                        key={v}
                        style={[uc.visChip, vis === v && uc.visChipOn]}
                        onPress={() => setVis(v)}
                        accessibilityRole="button"
                        accessibilityLabel={v === 'public' ? tr('posts.visibilityPublic') : tr('posts.visibilityPrivate')}
                        accessibilityState={{ selected: vis === v, disabled: choicesLocked }}
                        disabled={choicesLocked}
                      >
                        <Text style={[uc.visChipText, vis === v && uc.visChipTextOn]}>
                          {v === 'public' ? tr('common.public') : tr('common.private')}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                {error && (
                  <View style={uc.errorBox}>
                    <Text accessibilityRole="alert" style={uc.errorText}>{error}</Text>
                  </View>
                )}
              </View>
            )}

            {!selectedType && error && (
              <View style={[uc.errorBox, { marginTop: space.md }]}>
                <Text accessibilityRole="alert" style={uc.errorText}>{error}</Text>
              </View>
            )}

            {draft.ready && postComposerNonempty(draft.value) ? (
              <Pressable accessibilityRole="button" accessibilityLabel={tr('posts.discardPostDraft')} accessibilityState={{ disabled: submitting }} style={uc.discard} disabled={submitting} onPress={() => void discardLocalDraft()}>
                <Text style={uc.discardText}>{tr('posts.discardDraft')}</Text>
              </Pressable>
            ) : null}
          </FormScrollView>

          {/* sticky submit — hidden for dedicated composers; sibling of the
              ScrollView inside the KAV so it stays above the keyboard */}
          {selectedType && !DEDICATED_COMPOSERS[selectedType] && (
            <View style={[uc.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
              <Pressable
                accessibilityLabel={SUBMIT_LABEL[selectedType]}
                style={[uc.submitBtn, !canSubmit && uc.submitBtnDisabled]}
                onPress={handleSubmit}
                accessibilityRole="button"
                accessibilityState={{ disabled: !canSubmit, busy: submitting || inFlight }}
                disabled={!canSubmit}
              >
                {(submitting || inFlight)
                  ? <ActivityIndicator size="small" color={color.onInk} />
                  : <Text style={uc.submitText}>{SUBMIT_LABEL[selectedType]}</Text>}
              </Pressable>
            </View>
          )}
        </View>
      </KeyboardSafeScrollView>

      {/* Location picker */}
      <GlobalPlacePicker
        visible={locationPickerOpen}
        title={tr('posts.addLocation')}
        onSelect={(place) => {
          setSelectedPlace(place);
          setLocationPickerOpen(false);
        }}
        onClose={() => setLocationPickerOpen(false)}
        usedFor="pulse_location"
      />

      {/* Dedicated Highlight Composer — slides in over the type-picker */}
      <HighlightComposer
        visible={highlightComposerOpen}
        onClose={() => {
          setHighlightComposerOpen(false);
          setSelectedType(null);
        }}
        onSuccess={() => {
          setHighlightComposerOpen(false);
          onSuccess?.();
          onClose();
        }}
      />

      {/* Filter editor — opens after media pick, before storing */}
      {filterEditorOpen && filterEditorPending && (
        <MediaFilterEditor
          file={{
            uri: filterEditorPending.uri,
            mimeType: filterEditorPending.mimeType ?? 'image/jpeg',
            width: filterEditorPending.width ?? null,
            height: filterEditorPending.height ?? null,
          }}
          mediaType={(filterEditorPending.mimeType ?? '').startsWith('video/') ? 'video' : 'image'}
          onApply={handleFilterApply}
          onCancel={() => {
            setFilterEditorOpen(false);
            setFilterEditorPending(null);
          }}
        />
      )}

    </View>
  );
}

/* ── styles ── */

const fs = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(17,17,15,0.4)' },
  sheet: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: color.paper, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.lg, paddingBottom: space.xxl, gap: space.md, ...shadow.float },
  grab: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: color.haze },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: { ...t.title, color: color.ink, fontSize: 19 },
  clear: { ...t.small, color: color.signal, fontWeight: '700' },
  x: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  chipOn: { backgroundColor: color.signal, borderColor: color.signal },
  chipText: { ...t.small, fontWeight: '700', color: color.ink },
  chipTextOn: { color: color.onInk },
  apply: { backgroundColor: color.ink, borderRadius: radius.md, paddingVertical: space.md, alignItems: 'center' },
  applyText: { ...t.bodyStrong, color: color.onInk },
});

const uc = StyleSheet.create({
  /* full-screen page chrome */
  page: { flex: 1, backgroundColor: color.paper },
  body: { flex: 1 },
  bodyInner: { flex: 1 },
  bodyScroll: { flex: 1 },
  head: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.lg, paddingBottom: 10,
    borderBottomWidth: 1, borderBottomColor: color.haze,
    backgroundColor: color.paper,
  },
  headTitle: { ...t.heading, color: color.ink, flex: 1 },
  closeBtn: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze },
  scroll: { paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.lg },
  tripNote: { borderRadius: radius.md, borderWidth: 1, borderColor: color.deep + '40', backgroundColor: color.deep + '0D', paddingHorizontal: 12, paddingVertical: 10, marginBottom: space.md, gap: 2 },
  tripNoteTitle: { ...t.small, fontWeight: '700', color: color.deep },
  tripNoteSub: { ...t.small, color: color.mute },

  /* selected-type compact chip (replaces full grid once a type is picked) */
  typeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: color.signal,
    backgroundColor: color.signal + '08',
    marginBottom: space.md,
  },
  typeChipIcon: {
    width: 26,
    height: 26,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  typeChipLabel: { ...t.bodyStrong, fontSize: 13, color: color.ink },

  /* type grid — 2 columns */
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: space.md },
  typeCard: {
    width: '48.5%',
    backgroundColor: color.paperRaised,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: color.haze,
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 4,
  },
  typeIcon: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  typeLabel: { ...t.bodyStrong, fontSize: 13, color: color.deep },
  typeSub: { ...t.small, fontSize: 10, color: color.faint, lineHeight: 13 },

  /* form */
  form: { gap: space.md },
  field: { gap: 6 },
  fieldLabel: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.mute, letterSpacing: 0.8, textTransform: 'uppercase' },
  fieldLabelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  resetLink: { fontSize: 11, color: color.mute, textDecorationLine: 'underline' },
  input: {
    ...t.body,
    color: color.ink,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: 10,
  },
  multiline: { minHeight: 80, textAlignVertical: 'top', paddingTop: 10 },

  /* media */
  mediaPicker: {
    height: 120,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: color.haze,
    backgroundColor: color.paperRaised,
    overflow: 'hidden',
  },
  mediaEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 5 },
  mediaEmptyIcons: { flexDirection: 'row', gap: 10, marginBottom: 2 },
  mediaEmptyText: { ...t.small, color: color.mute, fontWeight: '600' },
  mediaEmptySub: { ...t.small, fontSize: 10, color: color.faint },
  mediaPreviewWrap: { flex: 1 },
  mediaPreview: { width: '100%', height: '100%' },
  videoPreview: { backgroundColor: '#11110F', alignItems: 'center', justifyContent: 'center', gap: 6 },
  videoPreviewText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  mediaRemove: {
    position: 'absolute', top: 6, end: 6,
    width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center', justifyContent: 'center',
  },

  /* passport toggle */
  toggleRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    padding: space.md, borderRadius: radius.md,
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
  },
  toggleTitle: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  toggleSub: { ...t.small, color: color.mute, marginTop: 2 },

  /* location */
  locBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 12, paddingVertical: 8,
    borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised,
    alignSelf: 'flex-start',
  },
  locBtnText: { ...t.small, fontWeight: '700', color: color.deep },
  locChip: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 12, paddingVertical: 8,
    borderRadius: radius.pill, borderWidth: 1,
    borderColor: color.signal + '50', backgroundColor: color.signal + '10',
    alignSelf: 'flex-start', maxWidth: '100%',
  },
  locChipText: { ...t.small, fontWeight: '600', color: color.signal, flex: 1 },
  locChipRemove: { padding: 2 },
  privacyHint: { ...t.small, color: color.mute, marginTop: 4, fontStyle: 'italic' },

  /* visibility */
  chipRow: { flexDirection: 'row', gap: 8 },
  chipRowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  visChip: {
    paddingHorizontal: 14, paddingVertical: 8,
    borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised,
  },
  visChipOn: { backgroundColor: color.ink, borderColor: color.ink },
  visChipText: { ...t.small, fontWeight: '700', color: color.ink },
  visChipTextOn: { color: color.onInk },

  /* error */
  errorBox: { backgroundColor: '#FEF2F2', borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: '#FCA5A5' },
  errorText: { ...t.small, color: '#DC2626', fontWeight: '600' },

  /* the draft kept on this device */
  draftError: { marginHorizontal: space.lg, marginTop: space.sm },
  discard: { alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, marginTop: space.md },
  discardText: { ...t.small, fontWeight: '600', color: color.mute },

  /* footer */
  footer: { paddingHorizontal: space.lg, paddingTop: 12, borderTopWidth: 1, borderTopColor: color.haze },
  submitBtn: {
    backgroundColor: color.signal,
    borderRadius: radius.pill,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitBtnDisabled: { opacity: 0.45 },
  submitText: { ...t.bodyStrong, color: color.onInk, fontSize: 15 },
});

/** A created post the server is holding: say so, and where it is, instead of closing as if it were live. */
function notifyHeldPost(postStatus: string): void {
  const why =
    postStatus === 'pending_location_exit' ? tr('posts.toKeepLiveLocationPrivateGoesLive')
    : postStatus === 'pending_delay' ? tr('posts.itGoesLiveTimeSet')
    : postStatus === 'pending_safety_review' ? tr('posts.itGoesLiveOnceQuickSafetyCheck')
    : tr('posts.itWillGoLiveShortly');
  Alert.alert(tr('posts.postedNotLiveYet'), why, [
    { text: tr('posts.viewPendingPosts'), onPress: () => router.push('/pending-posts' as never) },
    { text: tr('common.ok'), style: 'cancel' },
  ]);
}

/** What a filter of the feed is called on screen. PULSE_FILTERS holds the names the code compares. */
const FILTER_LABELS: Record<PulseFilter, string> = {
  All: tr('common.all'),
  Posts: tr('posts.postsLabel'),
  Questions: tr('posts.questions'),
  Plans: tr('posts.plans'),
  'Hidden Gems': tr('posts.gems'),
  Itineraries: tr('posts.itineraries'),
  Circle: tr('posts.circle'),
  Food: tr('posts.food'),
  Nightlife: tr('posts.nightlife'),
  Beach: tr('posts.beach'),
  Culture: tr('posts.culture'),
  'Fits My Time': tr('posts.fitsMyTime'),
  'Open Now': tr('posts.openNow'),
};
