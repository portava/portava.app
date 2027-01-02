import { getPostcardUploadQueue, type PostcardUploadQueue, type QueueEvent } from '../services/media/postcardUploadQueue.ts';
import { useFeatureFlags } from '../context/FeatureFlagsContext.tsx';
import { composerDraftKey } from '../services/localComposerDraft.ts';
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { useSession } from '../context/SessionContext.tsx';
import { useLocalComposerDraft } from '../hooks/useLocalComposerDraft.ts';
import { useComposerOutcome } from '../hooks/useComposerOutcome.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { preserveDraftAsset, discardDraftAsset, restoreDraftAsset, releaseDraftPreview } from '../services/composerDraftAsset.ts';
import { isPostcardDraft, postcardDraftNonempty, type PostcardDraft } from '../services/postcardDraft.ts';
/**
 * PostcardComposer — full-screen modal for creating a video/photo Postcard.
 *
 * Upload flow:
 *   pick → details → uploading (XHR progress) → success → onSuccess()
 *
 * Phases:
 *   'pick'     — media picker + preview + caption/location/visibility form
 *   'uploading' — progress bar, cancel button
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet,
  Alert, Image, ScrollView, PanResponder,
} from 'react-native'; import { Modal } from './ui/Modal.tsx'; import { ClockRoom } from './ui/ClockRoom.tsx';
import { MentionInput, type MentionInputHandle } from './MentionInput.tsx';
import { MentionSuggestionList } from './MentionSuggestionList.tsx';
import { WritingAssistControl } from '../platform/input-assistance/compass/WritingAssistControl.tsx';
import { AI_WRITING_FIELD_IDS } from '../platform/input-assistance/compass/compassFields.ts';
import type { AnyMentionSuggestion } from '../services/tagging.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { X, Camera, Check, ImageIcon, PlayCircle, ChevronDown, Eye, MapPin, Minus, Plus, Stamp as StampIcon } from 'lucide-react-native';
import {
  validatePostcardMedia,
  type PostcardVisibility,
} from '../services/postcards.ts';
import { validateMedia } from '../services/media.ts';
import { readFileBlob } from '../services/media/uploadHttp.ts';
import { normalizePickedAsset, prepareImageForUpload } from '../services/media/mediaProcessing.ts';
import { isResumableMediaUploadEnabled } from '../services/media/uploadTransportFlag.ts';
import { aspect, avatar, color, layout } from '../theme/tokens.ts'; import { brand, displayText, voice } from '../theme/brand.ts'; import { choice, DANGER, DANGER_GROUND, sheet } from './ui/formKit.tsx'; import { TiltHeading } from './ui/TiltHeading.tsx'; import { IconTicket } from './WayTile.tsx';
import { KeyboardSafeView } from './ui/KeyboardSafeView.tsx';
import { useMediaPicker } from '../hooks/useMediaPicker.ts';
import { GlobalPlacePicker } from './selectors/GlobalPlacePicker.tsx';
import type { Place } from '../lib/location/placeTypes.ts';
import { notifyHeldPost, notifyPlaceHidden, placeHiddenWords } from './heldPostNotice.ts'; import { postcardLocationFields } from './postcardLocation.ts'; import { layoverPostcardPlaceLabel, type LayoverPostcardSource } from './layover/layoverPostcard.ts'; // census-layover L275 — placeToLocationFields is reached through postcardLocationFields
import { StampPickerSheet } from './StampPickerSheet.tsx';
import { StampOverlayBadge } from './StampOverlayBadge.tsx';
import {
  clamp,
  clampOverlayPosition,
  completePayloadFromDraft,
  draftFromOption,
  draftToRenderData,
  overlayLayout,
  STAMP_OVERLAY_CORNERS,
  STAMP_OVERLAY_MAX_SCALE,
  STAMP_OVERLAY_MIN_SCALE,
  STAMP_OVERLAY_SCALE_STEP,
  STAMP_OVERLAY_STYLES,
  type StampOverlayDraft,
} from '../lib/stampOverlay.ts';

type Phase = 'pick' | 'uploading';

interface PickedAsset {
  uri: string;
  photoCapturedAt?: string | null;
  recoveryUri?: string;
  mimeType: string;
  fileName: string;
  fileSizeBytes: number;
  width?: number;
  height?: number;
  durationSeconds?: number;
  isVideo: boolean;
}

const VISIBILITIES: { key: PostcardVisibility; label: string }[] = [
  { key: 'public',   label: 'Public' },
  { key: 'trip_only', label: 'Trip crew only' }, // offered only with a tripId — see `visibilities` below
  { key: 'private',  label: 'Only me' },
];

interface Props {
  visible: boolean;
  onClose: () => void;
  onSuccess: () => void; /** census-layover L275: a postcard of this COMPLETED layover. The place comes from the layover, the picker is off, and it starts as Only me. */ layover?: LayoverPostcardSource | null; /** The trip this postcard is posted to (sent as `tripId`). Without one there is no crew to show it to, so "Trip crew only" is not offered. */ tripId?: string | null;
}

export function PostcardComposer(props: Props) {
  const scope = usePrivateSurfaceKey();
  const { userId } = useSession();
  return <PostcardComposerContent key={`${scope}:${userId ?? ''}:${props.tripId ?? ''}:${props.layover?.sessionId ?? ''}`} {...props} />;
}
function PostcardComposerContent({ visible, onClose, onSuccess, layover = null, tripId = null }: Props) {
  const { userId } = useSession();
  const [owner] = useState(captureMessagingOwnerRequest);
  const record = useComposerOutcome('postcard');
  const publicationRequested = useRef(false);
  const { isEnabled } = useFeatureFlags();
  const [initial] = useState<PostcardDraft>(() => ({ caption: '', asset: null, place: null, visibility: layover ? 'private' : 'public', stampOverlay: null }));
  const draft = useLocalComposerDraft({ accountId: owner?.ownerId === userId ? userId : null, composer: `postcard:${tripId ?? ''}:${layover?.sessionId ?? ''}`,
    initial, validate: isPostcardDraft, nonempty: postcardDraftNonempty, active: visible,
    onLeave: () => { if (!publicationRequested.current) record('left_with_unsent'); } });
  const { asset, caption, place, visibility, stampOverlay } = draft.value;
  const patch = useCallback(<K extends keyof PostcardDraft,>(field: K, value: PostcardDraft[K] | ((previous: PostcardDraft[K]) => PostcardDraft[K])) => {
    draft.setValue(previous => ({ ...previous, uploadJobId: undefined, [field]: typeof value === 'function' ? value(previous[field]) : value }));
  }, [draft.setValue]);
  const setAsset = (value: PickedAsset | null) => patch('asset', value);
  const setCaption = (value: string) => patch('caption', value);
  const setPlace = (value: Place | null) => patch('place', value);
  const setVisibility = (value: PostcardVisibility) => patch('visibility', value);
  const setStampOverlay = useCallback((value: StampOverlayDraft | null | ((previous: StampOverlayDraft | null) => StampOverlayDraft | null)) => patch('stampOverlay', value), [patch]);

  // "Trip crew only" used to be offered with no trip: the postcard was stored
  // trip_only with trip_id null, which nobody but its author could ever see.
  const visibilities = tripId ? VISIBILITIES : VISIBILITIES.filter((v) => v.key !== 'trip_only'); const tripFields = tripId ? { tripId } : {};
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>('pick');
  // @mention / #hashtag tokenization in the caption (§26) — parity with the
  // Pulse/Comment composers, which the audit flagged this field lacked.
  const mentionRef = useRef<MentionInputHandle>(null);
  const [mentionSuggestions, setMentionSuggestions] = useState<AnyMentionSuggestion[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionVisible, setMentionVisible] = useState(false);
  // Canonical location from the universal picker (replaces the old free-text
  // city field). Null = no location tagged; the postcard still posts.
  const [cityPickerOpen, setCityPickerOpen] = useState(false);
  // // census-layover L275: a layover postcard starts private (least exposure); the traveller can change it
  const [showVis, setShowVis] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const uploadAttempt = useRef(0);
  const screenActive = useRef(visible);
  // §37 background upload (uploadTransportFlag; ships OFF): the job id this
  // composer is watching, and its queue subscription. Closing the composer
  // unsubscribes — it does NOT cancel: the queue owns the upload.
  const queuedJobRef = useRef<string | null>(null);
  const queueUnsubRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    screenActive.current = visible;
    return () => { screenActive.current = false; stopWatchingQueue(); };
  }, [visible]);
  const { pickMedia } = useMediaPicker();
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const [recoveringUpload, setRecoveringUpload] = useState(true);
  useEffect(() => {
    if (!visible) { setRecoveringUpload(true); setPhase('pick'); return; }
    if (!draft.ready) return;
    const jobId = draft.value.uploadJobId;
    if (!jobId) { setRecoveringUpload(false); return; }
    let active = true;
    setError(null);
    publicationRequested.current = true;
    void getPostcardUploadQueue().then(queue => {
      if (active && owner?.isCurrent()) return watchUpload(queue, draft.value, jobId, true);
    }).catch(() => { if (active && owner?.isCurrent()) pauseRecovery(); });
    return () => { active = false; stopWatchingQueue(); };
    // Reconcile on opening or explicit retry. Draft edits never restart a job.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.ready, visible, recoveryAttempt]);

  const restoredPreview = useRef<string | null>(null);
  const assetRecoveryActive = useRef(true);
  const selectionVersion = useRef(0);
  useEffect(() => { assetRecoveryActive.current = true; return () => { assetRecoveryActive.current = false; releaseDraftPreview(restoredPreview.current); }; }, []);
  const restored = useRef(false);
  useEffect(() => { if (!visible) { selectionVersion.current++; restored.current = false; releaseDraftPreview(restoredPreview.current); restoredPreview.current = null; } }, [visible]);
  useEffect(() => {
    if (!visible || !draft.ready || recoveringUpload || phase !== 'pick' || restored.current) return; restored.current = true;
    const saved = draft.value.asset;
    if (saved && userId) void restoreDraftAsset(saved.recoveryUri ?? saved.uri, userId).then(uri => {
      if (!assetRecoveryActive.current || !owner?.isCurrent()) { releaseDraftPreview(uri); return; }
      restoredPreview.current = uri;
      // A native draft may have moved after an iOS update. Browser previews
      // are temporary object URLs and keep the original durable reference.
      const asset = uri.startsWith('file://') ? { ...saved, uri, recoveryUri: uri } : { ...saved, uri };
      draft.setValue(previous => previous.asset === saved ? { ...previous, asset } : previous);
    }).catch(() => setError('Saved media could not be restored. Your caption is kept; select the media again.'));
  }, [draft.ready, draft.value.asset, draft.setValue, userId, owner, visible, recoveringUpload, phase]);

  async function pickPostcardMedia() {
    const version = ++selectionVersion.current;
    const assets = await pickMedia({
      title: asset ? 'Replace media' : 'Add media',
      mediaTypes: ['images', 'videos'],
      videoMaxDuration: 60,
    });
    if (assets?.[0] && version === selectionVersion.current && assetRecoveryActive.current && owner?.isCurrent()) void applyAsset(assets[0], version);
  }


  // ── Stamp overlay editing state (images only; optional) ─────────────────
  const [stampPickerOpen, setStampPickerOpen] = useState(false);
  const [previewSize, setPreviewSize] = useState<{ w: number; h: number } | null>(null);
  const stampOverlayRef = useRef<StampOverlayDraft | null>(null);
  stampOverlayRef.current = stampOverlay;
  const previewSizeRef = useRef<{ w: number; h: number } | null>(null);
  previewSizeRef.current = previewSize;
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  // Plain PanResponder (no gesture libs) — works on native AND react-native-web.
  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) + Math.abs(g.dy) > 4,
      // Don't let the surrounding ScrollView steal an in-progress drag.
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        const ov = stampOverlayRef.current;
        dragStartRef.current = ov ? { x: ov.x, y: ov.y } : null;
      },
      onPanResponderMove: (_e, g) => {
        const start = dragStartRef.current;
        const ov = stampOverlayRef.current;
        const size = previewSizeRef.current;
        if (!start || !ov || !size || size.w <= 0 || size.h <= 0) return;
        const next = clampOverlayPosition(start.x + g.dx / size.w, start.y + g.dy / size.h);
        setStampOverlay({ ...ov, x: next.x, y: next.y });
      },
      onPanResponderRelease: () => { dragStartRef.current = null; },
      onPanResponderTerminate: () => { dragStartRef.current = null; },
    }),
  ).current;

  function resizeStamp(dir: 1 | -1) {
    setStampOverlay((ov) =>
      ov
        ? {
            ...ov,
            scale: clamp(
              Number((ov.scale + dir * STAMP_OVERLAY_SCALE_STEP).toFixed(6)),
              STAMP_OVERLAY_MIN_SCALE,
              STAMP_OVERLAY_MAX_SCALE,
            ),
          }
        : ov,
    );
  }

  function resetUpload() {
    setPhase('pick'); setProgress(0); setError(null);
    setMentionSuggestions([]); setMentionVisible(false); setMentionLoading(false);
  }
  async function cancelUpload() {
    // A later Post tap cannot revive a cancelled encoder or enqueue.
    uploadAttempt.current++;
    publicationRequested.current = false;
    const jobId = queuedJobRef.current;
    if (jobId) await cancelQueuedJob(jobId);
    resetUpload();
  }
  const discarding = useRef(false);
  async function discardDraft() {
    if (discarding.current) return; discarding.current = true;
    selectionVersion.current++;
    try {
    if (phase === 'uploading') await cancelUpload();
    const discarded = draft.value;
    if (!await draft.clear(initial, discarded)) return;
    const uploadJob = discarded.uploadJobId ? (await (await getPostcardUploadQueue()).list()).find(job => job.id === discarded.uploadJobId) : null;
    record(uploadJob?.bytesUploaded ? 'post_discarded_after_upload' : 'discarded_draft');
    if (owner) await discardDraftAsset(discarded.asset?.recoveryUri ?? discarded.asset?.uri, owner.ownerId).catch(() => {
      setError('Draft text was discarded. Its local media could not be removed yet.');
    });
    resetUpload(); onClose();
    } catch { setError('Draft could not be discarded. Your saved copy is kept; try again.'); }
    finally { discarding.current = false; }
  }
  function handleClose() {
    selectionVersion.current++;
    if (phase === 'uploading') {
      Alert.alert('Upload in progress', 'Keep your draft or continue posting.', [
        { text: 'Keep uploading', style: 'cancel' },
        ...(isResumableMediaUploadEnabled() ? [{ text: 'Continue in background', onPress: () => { draft.leave(); stopWatchingQueue(); onClose(); } }] : []),
        { text: 'Cancel upload and keep draft', onPress: () => { void cancelUpload().then(() => { draft.leave(); onClose(); }); } },
      ]);
      return;
    }
    void draft.persist().then(saved => { if (saved) { draft.leave(); onClose(); } });
  }


  // applyAsset validates and stores the picked asset. Called directly from
  // pickPostcardMedia after the useMediaPicker chooser resolves.
  async function applyAsset(picked: ImagePicker.ImagePickerAsset & { photoCapturedAt?: string | null }, version: number) {
    const mimeType =
      picked.mimeType ??
      (picked.type === 'video' ? 'video/mp4' : 'image/jpeg');

    const fileSizeBytes = picked.fileSize ?? 0;

    // Always validate MIME type — reject unsupported formats immediately.
    const mimeValidation = validatePostcardMedia(mimeType, fileSizeBytes > 0 ? fileSizeBytes : 1);
    if (!mimeValidation.ok && mimeValidation.reason === 'mime') {
      Alert.alert('Cannot use this file', mimeValidation.message);
      return;
    }

    // Validate file size when available. If the picker omits fileSize (common on
    // Android for camera captures), skip the size check and let the server enforce it.
    if (fileSizeBytes > 0) {
      const sizeValidation = validatePostcardMedia(mimeType, fileSizeBytes);
      if (!sizeValidation.ok) {
        Alert.alert('Cannot use this file', sizeValidation.message);
        return;
      }
    }

    const durationSeconds =
      picked.type === 'video' && picked.duration != null
        ? Math.round(picked.duration / 1000)
        : undefined;

    // Enforce the postcard-specific duration limit (60 s).
    if (picked.type === 'video' && durationSeconds != null) {
      const durationValidation = validateMedia(
        { uri: picked.uri, mimeType, type: 'video', duration: durationSeconds },
        { surface: 'postcard' },
      );
      if (!durationValidation.ok) {
        Alert.alert('Cannot use this video', durationValidation.message);
        return;
      }
    }

    if (!owner?.isCurrent()) return;
    let localUri: string;
    try { localUri = await preserveDraftAsset(picked.uri, owner); } catch { setError('Media could not be saved on this device. Free some storage and try again.'); return; }
    if (version !== selectionVersion.current || !assetRecoveryActive.current || !owner.isCurrent()) {
      await discardDraftAsset(localUri, owner.ownerId).catch(() => {});
      return;
    }
    const previousAsset = draft.value.asset;
    setAsset({
      uri: localUri, recoveryUri: localUri,
      ...(picked.type !== 'video' && picked.photoCapturedAt ? { photoCapturedAt: picked.photoCapturedAt } : {}),
      mimeType,
      fileName: picked.fileName ?? `postcard.${mimeType.split('/')[1] ?? 'jpg'}`,
      fileSizeBytes,
      width: picked.width ?? undefined,
      height: picked.height ?? undefined,
      durationSeconds,
      isVideo: picked.type === 'video',
    });
    // Stamps only apply to photos — drop any draft overlay for videos.
    if (picked.type === 'video') setStampOverlay(null);
    if (await draft.persist() && previousAsset && (previousAsset.recoveryUri ?? previousAsset.uri) !== localUri) {
      await discardDraftAsset(previousAsset.recoveryUri ?? previousAsset.uri, owner.ownerId).catch(() => {});
    }
    setError(null);
  }

  async function handlePost() {
    if (publicationRequested.current || !asset || !draft.ready || recoveringUpload || !owner?.isCurrent() || owner.ownerId !== userId || phase === 'uploading') return;
    const attempt = ++uploadAttempt.current;
    publicationRequested.current = true; setError(null); setPhase('uploading'); setProgress(0);
    try {
      const upload = await withinServerEnvelope(asset, attempt);
      if (attempt !== uploadAttempt.current || !owner.isCurrent()) return;
      if (!upload) { publicationRequested.current = false; return; }
      // Encoders return cache files; queue recovery needs its own durable copy.
      const uploadUri = await preserveDraftAsset(upload.uri, owner);
      if (attempt !== uploadAttempt.current || !owner.isCurrent()) {
        if (uploadUri !== (asset.recoveryUri ?? asset.uri)) await discardDraftAsset(uploadUri, owner.ownerId);
        return;
      }
      await postThroughQueue({ ...upload, uri: uploadUri }, attempt);
    } catch {
      if (attempt !== uploadAttempt.current || !owner.isCurrent()) return;
      publicationRequested.current = false;
      record('upload_failed', 'storage');
      setError('Could not save this upload on your device. Check available storage and try again.');
      setPhase('pick');
    }
  }

  /** The picked asset, brought inside the server's envelope — or null (error already shown). */
  async function withinServerEnvelope(picked: PickedAsset, attempt: number): Promise<PickedAsset | null> {
    if (picked.isVideo) return (await compressVideoForUpload(picked)).video; // §37 MD282: the SAME asset unless a compressor module is in the binary AND its switch is on (both absent today)
    const prepared = await prepareImageForUpload(
      normalizePickedAsset({
        uri: picked.uri,
        photoCapturedAt: picked.photoCapturedAt,
        mimeType: picked.mimeType,
        fileName: picked.fileName,
        fileSize: picked.fileSizeBytes > 0 ? picked.fileSizeBytes : null,
        width: picked.width ?? null,
        height: picked.height ?? null,
        type: 'image',
      }),
    );
    if (attempt !== uploadAttempt.current || !owner?.isCurrent()) return null;
    if (!prepared.ok) {
      setError(prepared.message);
      setPhase('pick');
      return null;
    }
    if (!prepared.resized) return picked;
    // The re-encoded size is what the slot is reserved for — read it, never guess.
    const resizedBytes = await readFileBlob(prepared.asset.uri).then((b) => b.size, () => 0);
    return {
      ...picked,
      uri: prepared.asset.uri,
      mimeType: prepared.asset.mimeType,
      fileName: prepared.asset.fileName,
      fileSizeBytes: resizedBytes,
      width: prepared.asset.width ?? undefined,
      height: prepared.asset.height ?? undefined,
    };
  }

  function stopWatchingQueue() {
    queueUnsubRef.current?.();
    queueUnsubRef.current = null;
    queuedJobRef.current = null;
  }

  async function cancelQueuedJob(jobId: string) {
    stopWatchingQueue();
    await (await getPostcardUploadQueue()).cancel(jobId);
  }

  /**
   * §37 background upload: the upload is handed to the app-level queue, which
   * persists it before the first request and resumes it after a closed screen,
   * a backgrounded app or a relaunch. This composer only WATCHES the job.
   */
  async function postThroughQueue(upload: PickedAsset, attempt: number) {
    const queue = await getPostcardUploadQueue();
    if (attempt !== uploadAttempt.current || !owner?.isCurrent()) return;
    const submitted = draft.value;
    const job = await queue.enqueue({
      draftKey: userId ? composerDraftKey(userId, `postcard:${tripId ?? ''}:${layover?.sessionId ?? ''}`) : undefined,
      trackOutcomes: isEnabled('MEDIA_ANALYTICS_ENABLED'),
      retainedDraftAssetUri: submitted.asset?.recoveryUri ?? submitted.asset?.uri,
      asset: normalizePickedAsset({
        uri: upload.uri,
        photoCapturedAt: upload.photoCapturedAt,
        mimeType: upload.mimeType,
        fileName: upload.fileName,
        fileSize: upload.fileSizeBytes > 0 ? upload.fileSizeBytes : null,
        width: upload.width ?? null,
        height: upload.height ?? null,
        type: upload.isVideo ? 'video' : 'image',
        duration: upload.durationSeconds != null ? upload.durationSeconds * 1000 : null,
      }),
      caption: caption.trim() || undefined,
      visibility,
      location: { ...postcardLocationFields(place, layover), ...tripFields },
      addToPassport: true,
      stampOverlay: stampOverlay && !upload.isVideo ? completePayloadFromDraft(stampOverlay) : undefined,
    }, { start: false, owner });
    if (!job) {
      if (attempt !== uploadAttempt.current || !owner.isCurrent()) return;
      publicationRequested.current = false;
      setError('Please sign in to continue');
      setPhase('pick');
      return;
    }
    if (attempt !== uploadAttempt.current || !owner.isCurrent()) { await queue.cancel(job.id); return; }
    draft.setValue(previous => ({ ...previous, uploadJobId: job.id }));
    if (!await draft.persist()) { await queue.cancel(job.id); throw new Error('Draft save failed'); }
    if (attempt !== uploadAttempt.current || !owner.isCurrent()) { await queue.cancel(job.id); return; }
    if (!screenActive.current) {
      // The app owns this queued job. Only a visible visit can consume its result.
      void queue.resumePending().catch(() => { /* The durable job retries on foreground. */ });
      return;
    }
    await watchUpload(queue, { ...submitted, uploadJobId: job.id }, job.id, false);
  }

  // Subscribe first so the read of the durable job cannot miss a foreground
  // completion. Only this watcher may settle it, even if both paths report it.
  async function watchUpload(queue: PostcardUploadQueue, submitted: PostcardDraft,
    jobId: string, reopening: boolean) {
    stopWatchingQueue();
    queuedJobRef.current = jobId;
    let eventSeen = false;
    let settled = false;
    const current = () => queueUnsubRef.current === unsubscribe && owner?.isCurrent();
    const receive = (e: QueueEvent, snapshot = false) => {
      if (!current() || settled || e.job.id !== jobId || e.job.accountId !== owner?.ownerId) return;
      if (!snapshot) eventSeen = true;
      if (e.job.stage === 'done' && !e.job.cancelRequested) {
        settled = true;
        setRecoveringUpload(true);
        setPhase('pick');
        const warning = e.job.result?.stampOverlayApplied === false ? stampOverlayErrorMessage(e.job.result.stampOverlayError) : null;
        void draft.clear(initial, submitted).then(cleared => {
          if (!current()) return;
          if (!cleared) { pauseRecovery(); return; }
          stopWatchingQueue();
          publicationRequested.current = false;
          setRecoveringUpload(false);
          resetUpload();
          if (owner) void discardDraftAsset(submitted.asset?.recoveryUri ?? submitted.asset?.uri, owner.ownerId);
          // Reconcile an already finished job without replaying a previous visit's success.
          if (!reopening || !snapshot) {
            onSuccess();
            const held = e.job.result?.postStatus, hidden = placeHiddenWords(e.job.result?.exactPlaceHidden);
            if (held?.startsWith('pending_')) notifyHeldPost(held, [warning && `Posted without stamp. ${warning}`, hidden].filter(Boolean).join('\n\n'));
            else if (warning) Alert.alert('Posted without stamp', [warning, hidden].filter(Boolean).join('\n\n')); else if (hidden) notifyPlaceHidden(hidden);
          }
        });
        return;
      }
      setRecoveringUpload(false);
      if (e.job.stage === 'failed' || e.job.stage === 'cancelled') {
        settled = true;
        stopWatchingQueue();
        publicationRequested.current = false;
        resetUpload();
        setError(e.job.lastError ?? 'Upload failed');
        return;
      }
      publicationRequested.current = true;
      setPhase('uploading');
      if (typeof e.progress === 'number') setProgress(e.progress);
      if (e.paused || e.job.retryable) setError(e.job.lastError ?? 'Upload paused. Reopen this draft to retry.');
    };
    const unsubscribe = queue.subscribe(receive);
    queueUnsubRef.current = unsubscribe;
    try {
      const latest = (await queue.list()).find(row => row.id === jobId && row.accountId === owner?.ownerId);
      if (!current() || settled) return;
      if (!eventSeen) {
        if (!latest) { pauseRecovery(); return; }
        receive({ job: latest }, true);
      }
    } catch {
      if (current() && !settled && !eventSeen) pauseRecovery();
      if (!eventSeen) return;
    }
    if (!current() || settled) return;
    void queue.resumePending().catch(() => {
      if (current() && !settled) setError('Upload paused. Reopen this draft to retry.');
    });
  }

  function pauseRecovery() {
    stopWatchingQueue();
    setPhase('pick');
    setRecoveringUpload(true);
    setError('Saved upload could not be read. Check it again before editing.');
  }

  const checkingJob = phase === 'pick' && recoveringUpload && !!draft.value.uploadJobId;
  const visLabel = VISIBILITIES.find((v) => v.key === visibility)?.label ?? 'Public';
  const cityLabel = place?.country ? `${place.name}, ${place.country}` : place?.name ?? 'Search for a city';
  const progressPct = Math.round(progress * 100);
  const editorLayout =
    stampOverlay && previewSize
      ? overlayLayout(previewSize.w, previewSize.h, stampOverlay)
      : null;

  return (
    <Modal keepsText
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={handleClose}
    ><ClockRoom sheet />
      <View style={s.root}>
        {/* Header */}
        <View style={s.header}>
          <TiltHeading style={s.headerTitle} lead="New" accent="Postcard" size={42} accentColor={brand.strong} />
          <Pressable accessibilityRole="button" accessibilityLabel="Close postcard composer" style={({ pressed }) => [sheet.close, pressed && choice.pressed]} onPress={handleClose} hitSlop={8}>
            <X size={22} strokeWidth={2.3} color={brand.ink} />
          </Pressable>
        </View>

        {draft.error ? <Text accessibilityRole="alert" style={[s.errorText, s.line]}>{draft.error}</Text> : null}
        {checkingJob && (
          <View style={s.uploadingWrap}>
            {error ? (
              <>
                <Text accessibilityRole="alert" style={s.errorText}>{error}</Text>
                <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.main, pressed && choice.pressed]} onPress={() => {
                  setError(null);
                  setRecoveryAttempt(attempt => attempt + 1);
                }}>
                  <Text style={sheet.mainText}>Check saved upload again</Text>
                </Pressable>
              </>
            ) : <Text accessibilityLiveRegion="polite" style={s.uploadingTitle}>Checking saved upload…</Text>}
          </View>
        )}
        {phase === 'pick' && !checkingJob && (
          <KeyboardSafeView
            offset={insets.top}
            scrollViewProps={{ style: { flex: 1 } }}
            contentContainerStyle={s.scrollContent}
          >
            {/* Error */}
            {error && (
              <Text accessibilityRole="alert" style={s.errorText}>{error}</Text>
            )}

            {/* Preview or picker */}
            {asset ? (
              // The card as it will be: a picture with a white edge.
              <View style={s.card}>
              <View
                style={s.previewWrap}
                onLayout={(e) => {
                  const { width, height } = e.nativeEvent.layout;
                  setPreviewSize((prev) =>
                    prev && prev.w === width && prev.h === height
                      ? prev
                      : { w: width, h: height },
                  );
                }}
              >
                <Image
                  source={{ uri: asset.uri }}
                  style={s.preview}
                  resizeMode="cover"
                />
                {asset.isVideo && (
                  <View style={s.playOverlay}>
                    <PlayCircle size={54} strokeWidth={2} color={brand.paper} />
                  </View>
                )}
                {/* Placed stamp + invisible drag target (photos only) */}
                {!asset.isVideo && stampOverlay && previewSize && (
                  <>
                    <StampOverlayBadge
                      overlay={draftToRenderData(stampOverlay)}
                      containerWidth={previewSize.w}
                      containerHeight={previewSize.h}
                    />
                    {editorLayout && (
                      <View
                        {...panResponder.panHandlers}
                        style={{
                          position: 'absolute',
                          left: editorLayout.left - 10,
                          top: editorLayout.top - 10,
                          width: editorLayout.size + 20,
                          height: editorLayout.size + 20,
                        }}
                      />
                    )}
                  </>
                )}
                <Pressable accessibilityRole="button" style={({ pressed }) => [s.changeBtn, pressed && choice.pressed]} onPress={pickPostcardMedia} hitSlop={8}>
                  <Text style={s.changeBtnText}>Change</Text>
                </Pressable>
              </View>
              </View>
            ) : (
              <View style={s.card}>
                <View style={s.pickerArea}>
                  <IconTicket icon={ImageIcon} width={96} />
                  <Text style={s.pickerHint}>Photo or video (up to 100 MB)</Text>
                </View>
                <View style={s.pickerBtns}>
                  <Pressable accessibilityRole="button" style={({ pressed }) => [s.pickerBtn, s.pickerMain, pressed && choice.pressed]} onPress={pickPostcardMedia}>
                    <Camera size={22} strokeWidth={2.3} color={brand.ink} />
                    <Text style={s.pickerBtnText}>Camera</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" style={({ pressed }) => [s.pickerBtn, pressed && choice.pressed]} onPress={pickPostcardMedia}>
                    <ImageIcon size={22} strokeWidth={2.3} color={brand.ink} />
                    <Text style={s.pickerBtnText}>Library</Text>
                  </Pressable>
                </View>
              </View>
            )}

            {/* Form — only shown after picking */}
            {asset && (
              <View style={s.form}>
                {/* Caption */}
                <Text style={s.label}>Caption</Text>
                <MentionSuggestionList
                  suggestions={mentionSuggestions}
                  loading={mentionLoading}
                  visible={mentionVisible}
                  onSelect={(sug) => mentionRef.current?.insertTag(sug)}
                />
                <MentionInput
                  ref={mentionRef}
                  style={s.captionInput}
                  value={caption}
                  onChangeText={setCaption}
                  placeholder="Where did you go? What did you do?"
                  placeholderTextColor={brand.secondary}
                  multiline
                  maxLength={2000}
                  surface="post"
                  onSuggestionsChange={(items, isLoading, trigger) => {
                    setMentionSuggestions(items);
                    setMentionLoading(isLoading);
                    setMentionVisible(!!trigger && (items.length > 0 || isLoading));
                  }}
                />

                <WritingAssistControl context="caption" fieldId={AI_WRITING_FIELD_IDS.caption}
                  text={caption} onInsert={setCaption} maxLength={2000} disabled={!visible || phase !== 'pick'} />

                {/* City — universal canonical location picker */}
                <Text style={s.label}>City</Text>
                {layover ? (
                  <View style={s.row} testID="postcard-layover-place" accessible accessibilityRole="text">
                    <MapPin size={22} strokeWidth={2.3} color={brand.ink} />
                    <Text style={s.rowText}>{layoverPostcardPlaceLabel(layover)}</Text>
                  </View>
                ) : (
                  <View style={[s.row, place && s.rowSet]}>
                    <Pressable
                      style={({ pressed }) => [s.cityPicker, pressed && choice.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel={place ? `Change city, ${cityLabel}` : cityLabel}
                      onPress={() => setCityPickerOpen(true)}
                    >
                      <MapPin size={22} strokeWidth={2.3} color={place ? brand.accent : brand.ink} />
                      <Text style={[s.rowText, place && s.rowTextSet]}>{cityLabel}</Text>
                      {!place && <ChevronDown size={22} strokeWidth={2.3} color={brand.ink} />}
                    </Pressable>
                    {place && (
                      <Pressable style={({ pressed }) => [s.cityClear, pressed && choice.pressed]} accessibilityRole="button" accessibilityLabel="Clear city" onPress={() => setPlace(null)}>
                        <X size={20} strokeWidth={2.3} color={brand.paper} />
                      </Pressable>
                    )}
                  </View>
                )}

                {/* Passport stamp — optional overlay placed on the photo */}
                {!asset.isVideo && (
                  <>
                    <Text style={s.label}>Passport stamp</Text>
                    {!stampOverlay ? (
                      <Pressable style={({ pressed }) => [s.row, pressed && choice.pressed]} accessibilityRole="button" onPress={() => setStampPickerOpen(true)}>
                        <StampIcon size={22} strokeWidth={2.3} color={brand.ink} />
                        <Text style={s.rowText}>Add a stamp (optional)</Text>
                      </Pressable>
                    ) : (
                      <View style={s.stampControls}>
                        <View style={s.stampMetaRow}>
                          <Text
                            style={s.stampName}
                            numberOfLines={1}
                            accessible
                            accessibilityLabel={`${stampOverlay.label}, stamp position`}
                            accessibilityValue={{ text: `${Math.round(stampOverlay.x * 100)}% from left, ${Math.round(stampOverlay.y * 100)}% from top` }}
                            accessibilityActions={[
                              { name: 'left', label: 'Move stamp left' },
                              { name: 'right', label: 'Move stamp right' },
                              { name: 'up', label: 'Move stamp up' },
                              { name: 'down', label: 'Move stamp down' },
                            ]}
                            onAccessibilityAction={({ nativeEvent: { actionName } }) => {
                              const dx = actionName === 'left' ? -1 : actionName === 'right' ? 1 : 0;
                              const dy = actionName === 'up' ? -1 : actionName === 'down' ? 1 : 0;
                              if (dx || dy) setStampOverlay(ov => ov && ({
                                ...ov,
                                ...clampOverlayPosition(Number((ov.x + dx * 0.02).toFixed(6)), Number((ov.y + dy * 0.02).toFixed(6))),
                              }));
                            }}
                          >{stampOverlay.label}</Text>
                          <Pressable accessibilityRole="button" accessibilityLabel="Replace stamp" onPress={() => setStampPickerOpen(true)} style={s.stampActionBtn} hitSlop={6}>
                            <Text style={s.stampAction}>Replace</Text>
                          </Pressable>
                          <Pressable accessibilityRole="button" accessibilityLabel="Remove stamp" onPress={() => setStampOverlay(null)} style={s.stampActionBtn} hitSlop={6}>
                            <Text style={s.stampAction}>Remove</Text>
                          </Pressable>
                        </View>
                        {stampOverlay.printId && <Text style={s.stampHint}>This links to your public design, including its inscription. Editing it or making it private removes this print.</Text>}
                        <View style={s.stampChipRow}>
                          {STAMP_OVERLAY_STYLES.filter(st => !stampOverlay.printId || st.key === 'original').map((st) => (
                            <Pressable
                              key={st.key}
                              accessibilityRole="button"
                              accessibilityState={{ selected: stampOverlay.style === st.key }} {...webState({ selected: stampOverlay.style === st.key })}
                              style={[s.stampChip, stampOverlay.style === st.key && choice.on]}
                              onPress={() => setStampOverlay({ ...stampOverlay, style: st.key })}
                            >
                              <Text style={[choice.text, stampOverlay.style === st.key && choice.textOn]}>
                                {st.label}
                              </Text>
                            </Pressable>
                          ))}
                        </View>
                        <View style={s.stampToolRow}>
                          <Pressable
                            style={s.stampTool}
                            accessibilityRole="button"
                            accessibilityLabel="Decrease stamp size"
                            accessibilityValue={{ text: `${Math.round(stampOverlay.scale * 100)}%` }}
                            disabled={stampOverlay.scale <= STAMP_OVERLAY_MIN_SCALE}
                            onPress={() => resizeStamp(-1)}
                            hitSlop={6}
                          >
                            <Minus size={20} strokeWidth={2.4} color={brand.ink} />
                          </Pressable>
                          <Pressable
                            style={s.stampTool}
                            accessibilityRole="button"
                            accessibilityLabel="Increase stamp size"
                            accessibilityValue={{ text: `${Math.round(stampOverlay.scale * 100)}%` }}
                            disabled={stampOverlay.scale >= STAMP_OVERLAY_MAX_SCALE}
                            onPress={() => resizeStamp(1)}
                            hitSlop={6}
                          >
                            <Plus size={20} strokeWidth={2.4} color={brand.ink} />
                          </Pressable>
                          <View style={{ flex: 1 }} />
                          {STAMP_OVERLAY_CORNERS.map((c) => (
                            <Pressable
                              key={c.key}
                              style={[s.stampCorner, stampOverlay.x === c.x && stampOverlay.y === c.y && s.stampCornerOn]}
                              accessibilityRole="button"
                              accessibilityLabel={`Move stamp, ${c.label}`}
                              accessibilityState={{ selected: stampOverlay.x === c.x && stampOverlay.y === c.y }} {...webState({ selected: stampOverlay.x === c.x && stampOverlay.y === c.y })}
                              onPress={() => setStampOverlay({ ...stampOverlay, x: c.x, y: c.y })}
                              hitSlop={4}
                            >
                              <View style={[s.stampCornerDot, cornerDotPos(c.key)]} />
                            </Pressable>
                          ))}
                        </View>
                        <Text style={s.stampHint}>Drag the stamp on the photo or choose a corner.</Text>
                      </View>
                    )}
                  </>
                )}

                {/* Visibility */}
                <Text style={s.label}>Visibility</Text>
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: showVis }} {...webState({ expanded: showVis })}
                  style={({ pressed }) => [s.row, pressed && choice.pressed]}
                  onPress={() => setShowVis((v) => !v)}
                >
                  <Eye size={22} strokeWidth={2.3} color={brand.ink} />
                  <Text style={s.rowText}>{visLabel}</Text>
                  <ChevronDown size={22} strokeWidth={2.3} color={brand.ink} />
                </Pressable>
                {showVis && (
                  <View style={s.visOptions}>
                    {visibilities.map((v) => (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: Boolean(visibility === v.key) }} {...webState({ selected: Boolean(visibility === v.key) })}
                        key={v.key}
                        style={({ pressed }) => [s.visOption, visibility === v.key && s.visOptionActive, pressed && choice.pressed]}
                        onPress={() => { setVisibility(v.key); setShowVis(false); }}
                      >
                        <Text style={[s.rowText, visibility === v.key && s.rowTextSet]}>
                          {v.label}
                        </Text>
                        {visibility === v.key && <Check size={20} strokeWidth={2.4} color={brand.accent} />}
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            )}
            {draft.ready && postcardDraftNonempty(draft.value) ? <Pressable accessibilityRole="button" accessibilityLabel="Discard postcard draft" style={({ pressed }) => [s.discard, pressed && choice.pressed]} onPress={() => void discardDraft()}><Text style={s.discardText}>Discard draft</Text></Pressable> : null}
          </KeyboardSafeView>
        )}
        {phase === 'pick' && !checkingJob && asset ? (
          <View style={[s.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Publish postcard"
              style={({ pressed }) => [sheet.main, (!draft.ready || recoveringUpload) && sheet.mainOff, pressed && choice.pressed]}
              onPress={handlePost}
              disabled={!asset || !draft.ready || recoveringUpload}
            >
              <Text style={[sheet.mainText, (!draft.ready || recoveringUpload) && sheet.mainTextOff]}>Post</Text>
            </Pressable>
          </View>
        ) : null}

        {phase === 'uploading' && (
          <View style={s.uploadingWrap}>
            <Text style={s.uploadingTitle}>
              {progressPct < 5 ? 'Preparing upload…' : `Uploading ${progressPct}%`}
            </Text>

            {/* Progress bar */}
            <View style={s.progressTrack}>
              <View style={[s.progressFill, { width: `${progressPct}%` }]} />
            </View>
            {error && <Text accessibilityRole="alert" style={s.errorText}>{error}</Text>}

            <Pressable accessibilityRole="button"
              style={({ pressed }) => [sheet.second, pressed && choice.pressed]}
              onPress={() => { void cancelUpload(); }}
            >
              <Text style={sheet.secondText}>Cancel</Text>
            </Pressable>
          </View>
        )}
        {/* Universal location picker — canonical city search with Popular /
            Nearby / Recent suggestions. Renders its own transparent Modal. */}
        <GlobalPlacePicker
          visible={cityPickerOpen}
          title="Where was this?"
          mode="city"
          usedFor="postcard_location"
          onSelect={(selected) => {
            setPlace(selected);
            setCityPickerOpen(false);
          }}
          onClose={() => setCityPickerOpen(false)}
        />
        {/* Stamp picker — earned + location-suggested universal stamps */}
        <StampPickerSheet
          visible={stampPickerOpen}
          onClose={() => setStampPickerOpen(false)}
          onSelect={(opt) => {
            setStampOverlay((prev) =>
              prev
                ? { ...draftFromOption(opt), style: opt.printId ? 'original' : prev.style, x: prev.x, y: prev.y, scale: prev.scale }
                : draftFromOption(opt),
            );
            setStampPickerOpen(false);
          }}
          city={place ? place.city ?? place.name : null}
          country={place?.country ?? null}
        />
      </View>
    </Modal>
  );
}

/** Dot position inside the little corner-preset buttons. */
function cornerDotPos(key: string): { top?: number; bottom?: number; left?: number; right?: number } {
  switch (key) {
    case 'tl': return { top: 7, left: 7 };
    case 'tr': return { top: 7, right: 7 };
    case 'bl': return { bottom: 7, left: 7 };
    default: return { bottom: 7, right: 7 };
  }
}

/** Friendly copy for the non-blocking "posted without stamp" cases. */
function stampOverlayErrorMessage(code?: string): string {
  switch (code) {
    case 'stamp_not_eligible':
      return "You haven't earned that stamp for this location yet, so the postcard was posted without it.";
    case 'stamp_unavailable':
      return 'That stamp is no longer available, so the postcard was posted without it.';
    case 'stamp_overlay_images_only':
    case 'stamp_overlay_not_supported':
      return 'Stamps can only be placed on photos, so the postcard was posted without one.';
    default:
      return 'The stamp could not be added, so the postcard was posted without it.';
  }
}

const COLUMN = { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center' } as const;

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: { ...COLUMN, flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 14 },
  headerTitle: { flex: 1 },
  scrollContent: { ...COLUMN, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 32, gap: 22 },
  footer: { ...COLUMN, paddingHorizontal: 20, paddingTop: 10, backgroundColor: brand.paper },
  line: { marginHorizontal: 20, marginBottom: 12 },
  errorText: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: DANGER, backgroundColor: DANGER_GROUND, borderRadius: 20, padding: 16, overflow: 'hidden' },

  // The same card as in PostcardsTab and on the page of a postcard.
  card: {
    backgroundColor: brand.paper, borderRadius: 10, padding: 12,
    shadowColor: brand.ink, shadowOpacity: 0.2, shadowRadius: 20, shadowOffset: { width: 0, height: 9 }, elevation: 8,
  },
  previewWrap: { width: '100%', aspectRatio: aspect.card, borderRadius: 4, overflow: 'hidden', backgroundColor: brand.ink },
  preview: { ...StyleSheet.absoluteFillObject },
  playOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.3)' },
  changeBtn: { position: 'absolute', top: 10, right: 10, minHeight: 44, justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.72)', borderRadius: 22, paddingHorizontal: 18, paddingVertical: 10 },
  changeBtnText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  pickerArea: { minHeight: 320, borderRadius: 4, backgroundColor: brand.ink, alignItems: 'flex-start', justifyContent: 'space-between', gap: 40, padding: 20 },
  pickerHint: { ...displayText(30), color: brand.paper },
  pickerBtns: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingTop: 14, paddingBottom: 2 },
  pickerBtn: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, minHeight: 56, borderRadius: 28, backgroundColor: brand.soft, paddingHorizontal: 20, paddingVertical: 14 },
  pickerMain: { backgroundColor: brand.orange },
  pickerBtnText: { ...voice.button, color: brand.ink },

  form: { gap: 10 },
  label: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5, color: brand.ink, marginTop: 10 },
  // Written on the page itself, as large as it is read on the card.
  captionInput: { fontSize: 23, lineHeight: 30, fontWeight: '700', letterSpacing: -0.6, color: brand.ink, borderBottomWidth: 2, borderColor: brand.ink, paddingHorizontal: 0, paddingTop: 6, paddingBottom: 14, minHeight: 104, textAlignVertical: 'top' },

  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 58, borderRadius: 22, backgroundColor: brand.soft, paddingHorizontal: 18, paddingVertical: 15 },
  rowSet: { backgroundColor: brand.ink },
  rowText: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  rowTextSet: { color: brand.paper },
  cityPicker: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, margin: -15, marginHorizontal: -18, paddingHorizontal: 18, paddingVertical: 15, minHeight: 58 },
  cityClear: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', marginVertical: -8, marginRight: -8, backgroundColor: brand.inkLine },
  visOptions: { gap: 8 },
  visOption: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, borderRadius: 20, backgroundColor: brand.soft, paddingHorizontal: 18, paddingVertical: 14 },
  visOptionActive: { backgroundColor: brand.ink },

  uploadingWrap: { ...COLUMN, flex: 1, justifyContent: 'center', paddingHorizontal: 24, gap: 22 },
  uploadingTitle: { ...displayText(40), color: brand.ink, fontVariant: ['tabular-nums'] },
  progressTrack: { width: '100%', height: 10, backgroundColor: brand.soft, borderRadius: 5, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: brand.orange, borderRadius: 5 },

  // ── Stamp overlay controls ────────────────────────────────────────────────
  stampControls: { borderRadius: 24, backgroundColor: brand.soft, padding: 18, gap: 14 },
  stampMetaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16 },
  stampName: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink, flexGrow: 1, flexShrink: 1, flexBasis: 120 },
  stampActionBtn: { minHeight: 44, justifyContent: 'center' },
  stampAction: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink, textDecorationLine: 'underline' },
  stampChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stampChip: { minHeight: 44, justifyContent: 'center', borderRadius: 22, backgroundColor: brand.paper, paddingHorizontal: 17, paddingVertical: 10 },
  stampToolRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  stampTool: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  stampCorner: { width: 40, height: 40, borderRadius: 12, backgroundColor: brand.paper },
  stampCornerOn: { backgroundColor: brand.ink },
  stampCornerDot: { position: 'absolute', width: 12, height: 12, borderRadius: 4, backgroundColor: brand.orange },
  stampHint: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  discard: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  discardText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: brand.secondary, textDecorationLine: 'underline' },
});

// §37 MD282 (census-media §37): device video compression seam. Imported at the TAIL so the
// lines census-media cites in this file do not move; ESM hoists imports.
import { compressVideoForUpload } from '../services/media/videoCompression.ts'; import { webState } from '../lib/spokenOnWeb.ts';
