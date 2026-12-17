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
import { onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  View, Text, Modal, Pressable, StyleSheet,
  ActivityIndicator, Alert, Image, ScrollView, PanResponder,
} from 'react-native';
import { MentionInput, type MentionInputHandle } from './MentionInput.tsx';
import { MentionSuggestionList } from './MentionSuggestionList.tsx';
import type { AnyMentionSuggestion } from '../services/tagging.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { X, Camera, ImageIcon, PlayCircle, ChevronDown, MapPin, Minus, Plus, Stamp as StampIcon } from 'lucide-react-native';
import {
  createPostcard,
  discardPostcardShell,
  getUploadUrl,
  uploadToSignedUrl,
  completeUpload,
  validatePostcardMedia,
  type PostcardVisibility,
  type UploadCancelRef,
} from '../services/postcards.ts';
import { validateMedia } from '../services/media.ts';
import { readFileBlob, uploadVideoPoster } from '../services/media/uploadHttp.ts';
import { normalizePickedAsset, prepareImageForUpload } from '../services/media/mediaProcessing.ts';
import { captureLocalAccount } from '../services/accountId.ts';
import { isResumableMediaUploadEnabled } from '../services/media/uploadTransportFlag.ts';
import { color, space, radius, type as t, shadow, avatar } from '../theme/tokens.ts';
import { KeyboardSafeView } from './ui/KeyboardSafeView.tsx';
import { useMediaPicker } from '../hooks/useMediaPicker.ts';
import { GlobalPlacePicker } from './selectors/GlobalPlacePicker.tsx';
import type { Place } from '../lib/location/placeTypes.ts';
import { postcardLocationFields } from './postcardLocation.ts'; import { layoverPostcardPlaceLabel, type LayoverPostcardSource } from './layover/layoverPostcard.ts'; // census-layover L275 — placeToLocationFields is reached through postcardLocationFields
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

import { foregroundPostcard, type ForegroundPostcard, type PreparedPostcardMedia as PickedAsset } from '../services/media/postcardForeground.ts';
import { newClientEventId } from '../services/discoveryDwell.ts';

type Phase = 'pick' | 'restoring' | 'readFailed' | 'resume' | 'uploading' | 'confirming' | 'uncertain';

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

export function PostcardComposer({ visible, onClose, onSuccess, layover = null, tripId = null }: Props) {
  // "Trip crew only" used to be offered with no trip: the postcard was stored
  // trip_only with trip_id null, which nobody but its author could ever see.
  const visibilities = tripId ? VISIBILITIES : VISIBILITIES.filter((v) => v.key !== 'trip_only'); const tripFields = tripId ? { tripId } : {};
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>('pick');
  const [asset, setAsset] = useState<PickedAsset | null>(null);
  const [caption, setCaption] = useState('');
  // @mention / #hashtag tokenization in the caption (§26) — parity with the
  // Pulse/Comment composers, which the audit flagged this field lacked.
  const mentionRef = useRef<MentionInputHandle>(null);
  const [mentionSuggestions, setMentionSuggestions] = useState<AnyMentionSuggestion[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionVisible, setMentionVisible] = useState(false);
  // Canonical location from the universal picker (replaces the old free-text
  // city field). Null = no location tagged; the postcard still posts.
  const [place, setPlace] = useState<Place | null>(null);
  const [cityPickerOpen, setCityPickerOpen] = useState(false);
  const [visibility, setVisibility] = useState<PostcardVisibility>(layover ? 'private' : 'public'); // census-layover L275: a layover postcard starts private (least exposure); the traveller can change it
  const [showVis, setShowVis] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<UploadCancelRef>({});
  // Closing the screen and explicitly cancelling an upload are distinct.
  const cancelAttempt = useRef<(() => void) | null>(null);
  const pending = useRef<Parameters<typeof completeUpload> | null>(null);
  const saved = useRef<ForegroundPostcard | null>(null);
  const journal = useRef<ReturnType<typeof foregroundPostcard>>(null);
  // §37 background upload (uploadTransportFlag; ships OFF): the job id this
  // composer is watching, and its queue subscription. Closing the composer
  // unsubscribes — it does NOT cancel: the queue owns the upload.
  const queuedJobRef = useRef<string | null>(null);
  const queueUnsubRef = useRef<(() => void) | null>(null);
  const draftOwner = useRef<ReturnType<typeof captureLocalAccount>>(null);
  const generation = useRef(0);
  const handingOff = useRef(false);
  useEffect(() => () => { generation.current++; cancelRef.current.cancel?.(); queueUnsubRef.current?.(); }, []);
  const { pickMedia } = useMediaPicker();
  // A retained modal can be pointed at another trip or another account.
  useLayoutEffect(() => {
    const retire = () => {
      cancelRef.current.cancel?.();
      stopWatchingQueue();
      reset();
    };
    retire();
    if (visible) void restore();
    return onDiscoveryScopeChange(retire);
  }, [visible, tripId, layover?.sessionId]);

  async function restore() {
    const store = foregroundPostcard(tripId, layover?.sessionId ?? null);
    if (!store) return;
    const attempt = generation.current;
    setPhase('restoring');
    try {
      const item = await store.load();
      if (attempt !== generation.current || !store.owner.isCurrent()) return;
      if (!item) { setPhase('pick'); return; }
      journal.current = store;
      draftOwner.current = store.owner;
      saved.current = item;
      if (item.stage === 'confirm') {
        pending.current = item.args;
        setPhase('uncertain');
      } else setPhase('resume');
    } catch {
      if (attempt === generation.current) setPhase('readFailed');
    }
  }

  async function pickPostcardMedia() {
    const owner = captureLocalAccount();
    const selection = generation.current;
    const assets = await pickMedia({
      title: asset ? 'Replace media' : 'Add media',
      mediaTypes: ['images', 'videos'],
      videoMaxDuration: 60,
    });
    if (!assets?.[0] || selection !== generation.current || handingOff.current) return;
    if ((owner && !owner.isCurrent()) || (draftOwner.current && !draftOwner.current.isCurrent())) {
      reset();
      return;
    }
    applyAsset(assets[0], owner);
  }


  // ── Stamp overlay editing state (images only; optional) ─────────────────
  const [stampOverlay, setStampOverlay] = useState<StampOverlayDraft | null>(null);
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

  function reset() {
    generation.current++;
    draftOwner.current = null;
    handingOff.current = false;
    setPhase('pick');
    setAsset(null);
    setCaption('');
    setMentionSuggestions([]);
    setMentionVisible(false);
    setMentionLoading(false);
    setPlace(null);
    setCityPickerOpen(false);
    setVisibility(layover ? 'private' : 'public');
    setShowVis(false);
    setProgress(0);
    setError(null);
    setStampOverlay(null);
    setStampPickerOpen(false);
    setPreviewSize(null);
    pending.current = null;
    saved.current = null;
    journal.current = null;
    cancelRef.current = {};
    cancelAttempt.current = null;
  }

  function handleClose() {
    const attempt = generation.current;
    if (pending.current) {
      Alert.alert('Close confirmation?', 'Your postcard may already be posted. Check your postcards before posting again.', [
        { text: 'Keep open', style: 'cancel' },
        { text: 'Close', onPress: () => { if (attempt === generation.current) { reset(); onClose(); } } },
      ]);
      return;
    }
    if (phase === 'uploading' && queuedJobRef.current) {
      const jobId = queuedJobRef.current;
      Alert.alert('Upload in progress', 'Your postcard keeps uploading if you close this.', [
        { text: 'Continue in background', style: 'cancel', onPress: () => { if (attempt === generation.current) { stopWatchingQueue(); reset(); onClose(); } } },
        { text: 'Cancel upload', style: 'destructive', onPress: () => { if (attempt === generation.current) { void cancelQueuedJob(jobId); reset(); onClose(); } } },
      ]);
      return;
    }
    if (phase === 'uploading') {
      Alert.alert('Cancel upload?', 'Your upload is in progress. Cancel it?', [
        { text: 'Keep uploading', style: 'cancel' },
        {
          text: 'Cancel upload',
          style: 'destructive',
          onPress: () => {
            if (generation.current !== attempt || pending.current) return;
            cancelAttempt.current?.();
            cancelRef.current.cancel?.();
            reset();
            onClose();
          },
        },
      ]);
      return;
    }
    reset();
    onClose();
  }

  // applyAsset validates and stores the picked asset. Called directly from
  // pickPostcardMedia after the useMediaPicker chooser resolves.
  function applyAsset(picked: ImagePicker.ImagePickerAsset, owner: ReturnType<typeof captureLocalAccount>) {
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

    draftOwner.current = owner;
    setAsset({
      uri: picked.uri,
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
    setError(null);
  }

  function forgetRecovery() {
    const store = journal.current;
    const item = saved.current;
    const attempt = generation.current;
    if (!store || !item || handingOff.current) return;
    Alert.alert('Forget this recovery?', 'This clears the saved progress on this device. It will not delete a post. Check your postcards before posting again.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Forget', style: 'destructive', onPress: async () => {
        if (generation.current !== attempt || handingOff.current || saved.current !== item) return;
        const release = store.claim();
        if (!release) return;
        handingOff.current = true;
        try {
          await store.clear(item);
          if (generation.current === attempt) reset();
        } catch {
          if (generation.current === attempt) setPhase('readFailed');
        } finally {
          release();
          if (generation.current === attempt) handingOff.current = false;
        }
      } },
    ]);
  }

  async function handlePost() {
    if ((!asset && !saved.current) || handingOff.current) return;
    const queued = isResumableMediaUploadEnabled();
    const owner = draftOwner.current;
    const attempt = generation.current;
    if (!owner?.isCurrent()) { reset(); setError('Choose your photo or video again after signing in.'); return; }
    handingOff.current = true;
    const current = () => generation.current === attempt && owner.isCurrent();
    setError(null);
    let shell: string | undefined;
    let creating: ForegroundPostcard | null = null;
    let cancelled = false;
    cancelAttempt.current = () => { cancelled = true; };
    const store = journal.current ?? (!queued ? foregroundPostcard(tripId, layover?.sessionId ?? null) : null);
    const release = store?.claim();
    const prior = saved.current;
    try {
      if (store && !release) { setError('This postcard is still being processed. Try again shortly.'); return; }
      if (prior && store) {
        const held = await store.load();
        if (!current()) return;
        if (held?.id !== prior.id || held.stage !== prior.stage) {
          reset();
          await restore();
          return;
        }
      }
      if (pending.current) {
        await confirmUpload(pending.current, current, true);
        return;
      }
      setPhase('uploading');
      setProgress(0);
      const upload = prior?.stage === 'create' ? prior.media : asset ? await withinServerEnvelope(asset, current) : null;
      if (!upload || !current()) return;
      if (queued && !prior) {
        await postThroughQueue(upload, owner, attempt);
        return;
      }

      if (!store) { setError('Sign in again before posting.'); setPhase('pick'); return; }
      const item: ForegroundPostcard = prior?.stage === 'create' ? prior : {
        stage: 'create', id: newClientEventId(), media: upload,
        draft: {
          caption: caption.trim() || undefined, visibility,
          ...postcardLocationFields(place, layover), ...tripFields,
          addToPassport: true,
        },
        overlay: stampOverlay && !upload.isVideo ? completePayloadFromDraft(stampOverlay) : undefined,
      };
      creating = item;
      if (!prior) {
        await store.save(item);
        if (!current()) return;
        journal.current = store;
        saved.current = item;
      }
      const postRes = await createPostcard(item.draft, item.id);
      if (postRes.ok) shell = postRes.data.id;
      if (!current()) return;
      if (!postRes.ok) {
        setError(postRes.message);
        if (postRes.uncertain) { setPhase('resume'); return; }
        await store.clear(item);
        if (!current()) return;
        saved.current = null;
        setPhase('pick');
        return;
      }
      const postId = postRes.data.id;
      const urlRes = await getUploadUrl(postId, {
        mimeType: upload.mimeType,
        fileSizeBytes: upload.fileSizeBytes > 0 ? upload.fileSizeBytes : 1,
      });

      if (!current()) return;
      if (!urlRes.ok) { setError(urlRes.message); setPhase('pick'); return; }
      const { mediaId, uploadUrl } = urlRes.data;

      cancelRef.current = { isCurrent: current };
      const uploadRes = await uploadToSignedUrl(
        uploadUrl,
        upload.uri,
        upload.mimeType,
        (p) => { if (current()) setProgress(p); },
        cancelRef.current,
      );

      if (!current()) return;
      if (!uploadRes.ok) { setError(uploadRes.message ?? 'Upload failed'); setPhase('pick'); return; }

      // §37 "Thumbnail generation": a video postcard gets a real poster frame,
      // extracted on this device and stored by the server beside the video (the
      // server has no decoder). Fail-soft — a video without one still posts.
      const thumbnailPath = upload.isVideo ? await uploadVideoPoster(postId, mediaId, upload.uri) : null;
      if (!current()) return;
      const request: Parameters<typeof completeUpload> = [postId, mediaId, {
        mimeType: upload.mimeType,
        fileSizeBytes: upload.fileSizeBytes > 0 ? upload.fileSizeBytes : 1,
        durationSeconds: upload.durationSeconds,
        width: upload.width,
        height: upload.height,
        thumbnailPath: thumbnailPath ?? undefined,
        stampOverlay: item.overlay,
      }];
      const confirmation: ForegroundPostcard = { stage: 'confirm', id: item.id, args: request };
      setPhase('confirming');
      await store.save(confirmation);
      // A remount may now confirm this slot, even before this screen resumes.
      shell = undefined;
      if (!current()) return;
      saved.current = confirmation;
      await confirmUpload(request, current, false);
    } catch {
      if (!current()) return;
      if (pending.current) setPhase('uncertain');
      else if (saved.current && !shell) setPhase('resume');
      else {
        setError(queued ? 'Could not save this upload on your device. Try posting again.' : 'Could not upload your postcard. Try again.');
        setPhase('pick');
      }
    } finally {
      if (owner.isCurrent() && (cancelled || (shell && current()))) {
        if (shell) void discardPostcardShell(shell);
        if (creating) {
          try { await store?.clear(creating); }
          catch { if (current()) setPhase('readFailed'); }
          if (current()) saved.current = null;
        }
      }
      release?.();
      if (generation.current === attempt) {
        cancelAttempt.current = null;
        handingOff.current = false;
        if (!owner.isCurrent()) reset();
      }
    }
  }

  async function confirmUpload(request: Parameters<typeof completeUpload>, current: () => boolean, replay: boolean) {
    pending.current = request;
    setPhase('confirming');
    const completeRes = await completeUpload(...request);
    if (!current()) return;
    if (!completeRes.ok) {
      if (completeRes.uncertain || replay) { setPhase('uncertain'); return; }
      if (saved.current) await journal.current?.clear(saved.current);
      if (!current()) return;
      pending.current = null;
      saved.current = null;
      void discardPostcardShell(request[0]);
      setError(completeRes.message);
      setPhase('pick');
      return;
    }

    if (saved.current) await journal.current?.clear(saved.current);
    if (!current()) return;
    // A stamp problem never blocks the post — surface it quietly after success.
    const overlayWarning =
      completeRes.data.stampOverlayApplied === false
        ? stampOverlayErrorMessage(completeRes.data.stampOverlayError)
        : null;

    reset();
    onSuccess();
    if (overlayWarning) {
      Alert.alert('Posted without stamp', overlayWarning);
    }
  }

  /** The picked asset, brought inside the server's envelope — or null (error already shown). */
  async function withinServerEnvelope(picked: PickedAsset, current: () => boolean): Promise<PickedAsset | null> {
    if (picked.isVideo) return (await compressVideoForUpload(picked)).video; // §37 MD282: the SAME asset unless a compressor module is in the binary AND its switch is on (both absent today)
    const prepared = await prepareImageForUpload(
      normalizePickedAsset({
        uri: picked.uri,
        mimeType: picked.mimeType,
        fileName: picked.fileName,
        fileSize: picked.fileSizeBytes > 0 ? picked.fileSizeBytes : null,
        width: picked.width ?? null,
        height: picked.height ?? null,
        type: 'image',
      }),
    );
    if (!current()) return null;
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
    const { getPostcardUploadQueue } = require('../services/media/postcardUploadQueue.ts') as typeof import('../services/media/postcardUploadQueue.ts');
    (await getPostcardUploadQueue()).cancel(jobId);
  }

  /**
   * §37 background upload: the upload is handed to the app-level queue, which
   * persists it before the first request and resumes it after a closed screen,
   * a backgrounded app or a relaunch. This composer only WATCHES the job.
   */
  async function postThroughQueue(upload: PickedAsset, owner: NonNullable<ReturnType<typeof captureLocalAccount>>, attempt: number) {
    const { getPostcardUploadQueue } = require('../services/media/postcardUploadQueue.ts') as typeof import('../services/media/postcardUploadQueue.ts');
    const queue = await getPostcardUploadQueue();
    if (attempt !== generation.current) return;
    if (!owner.isCurrent()) { reset(); return; }
    const job = await queue.enqueue({
      asset: normalizePickedAsset({
        uri: upload.uri,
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
    }, owner);
    if (attempt !== generation.current) {
      if (job && owner.isCurrent()) queue.cancel(job.id);
      return;
    }
    if (!job || !owner.isCurrent()) {
      reset();
      setError('Please sign in and choose your photo or video again.');
      return;
    }
    queuedJobRef.current = job.id;
    queueUnsubRef.current?.();
    queueUnsubRef.current = queue.subscribe((e) => {
      if (generation.current !== attempt || e.job.id !== job.id || e.job.accountId !== owner.ownerId || !owner.isCurrent()) return;
      if (e.paused) { setError('Upload paused. Return to the app to try again.'); return; }
      if (typeof e.progress === 'number') setProgress(e.progress);
      if (e.job.stage === 'done') {
        stopWatchingQueue();
        const warning =
          e.job.result?.stampOverlayApplied === false ? stampOverlayErrorMessage(e.job.result.stampOverlayError) : null;
        reset();
        onSuccess();
        if (warning) Alert.alert('Posted without stamp', warning);
      } else if (e.job.stage === 'failed') {
        stopWatchingQueue();
        if (e.job.completionUncertain) reset();
        setError(e.job.lastError ?? 'Upload failed');
        setPhase('pick');
      } else if (e.job.retryable) {
        setError('Waiting for a connection — your upload will continue.');
      }
    });
  }

  const visLabel = VISIBILITIES.find((v) => v.key === visibility)?.label ?? 'Public';
  const cityLabel = place?.country ? `${place.name}, ${place.country}` : place?.name ?? 'Search for a city';
  const progressPct = Math.round(progress * 100);
  const editorLayout =
    stampOverlay && previewSize
      ? overlayLayout(previewSize.w, previewSize.h, stampOverlay)
      : null;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={handleClose}
    >
      <View style={[s.root, { paddingTop: insets.top }]}>
        {/* Header */}
        <View style={s.header}>
          <Pressable style={s.headerBtn} onPress={handleClose} hitSlop={8}>
            <X size={22} color={color.ink} />
          </Pressable>
          <Text style={s.headerTitle}>New Postcard</Text>
          {phase === 'pick' && asset ? (
            <Pressable
              style={s.postBtn}
              onPress={handlePost}
              disabled={!asset}
            >
              <Text style={s.postBtnText}>Post</Text>
            </Pressable>
          ) : (
            <View style={{ width: 60 }} />
          )}
        </View>

        {phase === 'pick' && (
          <KeyboardSafeView
            offset={insets.top}
            scrollViewProps={{ style: { flex: 1 } }}
            contentContainerStyle={s.scrollContent}
          >
            {/* Error */}
            {error && (
              <View style={s.errorBanner}>
                <Text style={s.errorText}>{error}</Text>
              </View>
            )}

            {/* Preview or picker */}
            {asset ? (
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
                    <PlayCircle size={48} color="#fff" />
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
                <Pressable style={s.changeBtn} onPress={pickPostcardMedia} hitSlop={8}>
                  <Text style={s.changeBtnText}>Change</Text>
                </Pressable>
              </View>
            ) : (
              <View style={s.pickerArea}>
                <Text style={s.pickerHint}>Photo or video (up to 100 MB)</Text>
                <View style={s.pickerBtns}>
                  <Pressable style={s.pickerBtn} onPress={pickPostcardMedia}>
                    <Camera size={28} color={color.signal} />
                    <Text style={s.pickerBtnText}>Camera</Text>
                  </Pressable>
                  <Pressable style={s.pickerBtn} onPress={pickPostcardMedia}>
                    <ImageIcon size={28} color={color.signal} />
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
                  placeholderTextColor={color.faint}
                  multiline
                  maxLength={2000}
                  surface="post"
                  onSuggestionsChange={(items, isLoading, trigger) => {
                    setMentionSuggestions(items);
                    setMentionLoading(isLoading);
                    setMentionVisible(!!trigger && (items.length > 0 || isLoading));
                  }}
                />

                {/* City — universal canonical location picker */}
                <Text style={s.label}>City</Text>
                {layover ? (
                  <View style={s.visSelector} testID="postcard-layover-place" accessible accessibilityRole="text">
                    <View style={s.cityValue}>
                      <MapPin size={16} color={color.mute} />
                      <Text style={[s.visSelectorText, s.cityValueText]} numberOfLines={1}>
                        {layoverPostcardPlaceLabel(layover)}
                      </Text>
                    </View>
                  </View>
                ) : (
                  <View style={[s.visSelector, { padding: 0 }]}>
                    <Pressable
                      style={s.cityPicker}
                      accessibilityRole="button"
                      accessibilityLabel={place ? `Change city, ${cityLabel}` : cityLabel}
                      onPress={() => setCityPickerOpen(true)}
                    >
                      <View style={s.cityValue}>
                        <MapPin size={16} color={place ? color.signal : color.mute} />
                        <Text style={[s.visSelectorText, s.cityValueText, !place && s.cityPlaceholder]} numberOfLines={1}>
                          {cityLabel}
                        </Text>
                      </View>
                      {!place && <ChevronDown size={16} color={color.mute} />}
                    </Pressable>
                    {place && (
                      <Pressable style={s.cityClear} accessibilityRole="button" accessibilityLabel="Clear city" onPress={() => setPlace(null)}>
                        <X size={16} color={color.mute} />
                      </Pressable>
                    )}
                  </View>
                )}

                {/* Passport stamp — optional overlay placed on the photo */}
                {!asset.isVideo && (
                  <>
                    <Text style={s.label}>Passport stamp</Text>
                    {!stampOverlay ? (
                      <Pressable style={s.stampAddBtn} accessibilityRole="button" onPress={() => setStampPickerOpen(true)}>
                        <StampIcon size={16} color={color.signal} />
                        <Text style={s.stampAddText}>Add a stamp (optional)</Text>
                      </Pressable>
                    ) : (
                      <View style={s.stampControls}>
                        <View style={s.stampMetaRow}>
                          <Text style={s.stampName} numberOfLines={1}>{stampOverlay.label}</Text>
                          <Pressable accessibilityRole="button" accessibilityLabel="Replace stamp" onPress={() => setStampPickerOpen(true)} hitSlop={6}>
                            <Text style={s.stampAction}>Replace</Text>
                          </Pressable>
                          <Pressable accessibilityRole="button" accessibilityLabel="Remove stamp" onPress={() => setStampOverlay(null)} hitSlop={6}>
                            <Text style={[s.stampAction, { color: color.mute }]}>Remove</Text>
                          </Pressable>
                        </View>
                        <View style={s.stampChipRow}>
                          {STAMP_OVERLAY_STYLES.map((st) => (
                            <Pressable
                              key={st.key}
                              accessibilityRole="button"
                              accessibilityState={{ selected: stampOverlay.style === st.key }}
                              style={[s.stampChip, stampOverlay.style === st.key && s.stampChipActive]}
                              onPress={() => setStampOverlay({ ...stampOverlay, style: st.key })}
                            >
                              <Text style={[s.stampChipText, stampOverlay.style === st.key && s.stampChipTextActive]}>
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
                            <Minus size={14} color={color.ink} />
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
                            <Plus size={14} color={color.ink} />
                          </Pressable>
                          <View style={{ flex: 1 }} />
                          {STAMP_OVERLAY_CORNERS.map((c) => (
                            <Pressable
                              key={c.key}
                              style={s.stampCorner}
                              accessibilityRole="button"
                              accessibilityLabel={`Move stamp, ${c.label}`}
                              accessibilityState={{ selected: stampOverlay.x === c.x && stampOverlay.y === c.y }}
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
                <Pressable
                  style={s.visSelector}
                  onPress={() => setShowVis((v) => !v)}
                >
                  <Text style={s.visSelectorText}>{visLabel}</Text>
                  <ChevronDown size={16} color={color.mute} />
                </Pressable>
                {showVis && (
                  <View style={s.visDropdown}>
                    {visibilities.map((v) => (
                      <Pressable
                        key={v.key}
                        style={[s.visOption, visibility === v.key && s.visOptionActive]}
                        onPress={() => { setVisibility(v.key); setShowVis(false); }}
                      >
                        <Text style={[s.visOptionText, visibility === v.key && s.visOptionTextActive]}>
                          {v.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            )}
          </KeyboardSafeView>
        )}

        {phase === 'restoring' && <ActivityIndicator accessibilityLabel="Checking saved postcard" />}
        {phase === 'readFailed' && (
          <View style={s.uploadingWrap}>
            <Text accessibilityRole="alert" style={s.errorText}>Could not read your saved postcard. Unlock your device and try again.</Text>
            <Pressable accessibilityRole="button" style={s.postBtn} onPress={restore}>
              <Text style={s.postBtnText}>Retry</Text>
            </Pressable>
          </View>
        )}
        {phase === 'resume' && (
          <View style={s.uploadingWrap}>
            <Text accessibilityRole="alert" style={s.errorText}>{error ?? 'A postcard was interrupted. Resume with the original media and audience.'}</Text>
            <Pressable accessibilityRole="button" style={s.postBtn} onPress={handlePost}>
              <Text style={s.postBtnText}>Resume postcard</Text>
            </Pressable>
          </View>
        )}

        {(phase === 'resume' || phase === 'uncertain') && (
          <Pressable accessibilityRole="button" style={s.cancelUploadBtn} onPress={forgetRecovery}>
            <Text style={s.cancelUploadText}>Forget saved progress</Text>
          </Pressable>
        )}

        {(phase === 'confirming' || phase === 'uncertain') && (
          <View style={s.uploadingWrap}>
            {phase === 'confirming' ? (
              <>
                <ActivityIndicator size="large" color={color.signal} />
                <Text accessibilityLiveRegion="polite" style={s.uploadingTitle}>Confirming your postcard…</Text>
              </>
            ) : (
              <>
                <Text accessibilityRole="alert" style={s.errorText}>Your postcard may already be posted. Retry confirmation without uploading again.</Text>
                <Pressable accessibilityRole="button" style={s.postBtn} onPress={handlePost}>
                  <Text style={s.postBtnText}>Retry confirmation</Text>
                </Pressable>
              </>
            )}
            <Pressable accessibilityRole="button" style={s.cancelUploadBtn} onPress={handleClose}>
              <Text style={s.cancelUploadText}>Close</Text>
            </Pressable>
          </View>
        )}

        {phase === 'uploading' && (
          <View style={s.uploadingWrap}>
            <ActivityIndicator size="large" color={color.signal} />
            <Text style={s.uploadingTitle}>
              {progressPct < 5 ? 'Preparing upload…' : `Uploading ${progressPct}%`}
            </Text>

            {error && <Text accessibilityRole="alert" style={s.errorText}>{error}</Text>}
            {/* Progress bar */}
            <View style={s.progressTrack}>
              <View style={[s.progressFill, { width: `${progressPct}%` }]} />
            </View>

            <Pressable
              style={s.cancelUploadBtn}
              onPress={() => {
                if (pending.current) { handleClose(); return; }
                cancelAttempt.current?.();
                cancelRef.current.cancel?.();
                if (queuedJobRef.current) void cancelQueuedJob(queuedJobRef.current);
                reset();
              }}
            >
              <Text style={s.cancelUploadText}>Cancel</Text>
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
                ? { ...draftFromOption(opt), style: prev.style, x: prev.x, y: prev.y, scale: prev.scale }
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
    case 'tl': return { top: 3, left: 3 };
    case 'tr': return { top: 3, right: 3 };
    case 'bl': return { bottom: 3, left: 3 };
    default: return { bottom: 3, right: 3 };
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

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingVertical: space.md,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  headerBtn: { width: 60, alignItems: 'flex-start' },
  headerTitle: { ...t.bodyStrong, color: color.ink, fontSize: 17 },
  postBtn: {
    width: 60, backgroundColor: color.signal,
    borderRadius: radius.pill, paddingVertical: 8, alignItems: 'center',
  },
  postBtnText: { ...t.bodyStrong, color: color.onInk, fontSize: 14 },
  scrollContent: { paddingBottom: 40 },
  errorBanner: {
    backgroundColor: '#FEE2E2', marginHorizontal: space.lg, marginTop: space.md,
    borderRadius: radius.md, padding: space.md,
  },
  errorText: { ...t.small, color: '#B91C1C' },
  previewWrap: {
    marginHorizontal: space.lg, marginTop: space.md,
    borderRadius: radius.lg, overflow: 'hidden',
    height: 280, backgroundColor: color.haze,
  },
  preview: { ...StyleSheet.absoluteFillObject },
  playOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.25)',
  },
  changeBtn: {
    position: 'absolute', top: 10, right: 10,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 6,
  },
  changeBtnText: { ...t.small, color: '#fff', fontWeight: '600' },
  pickerArea: {
    marginHorizontal: space.lg, marginTop: space.lg,
    borderWidth: 1.5, borderStyle: 'dashed', borderColor: color.haze,
    borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center',
    paddingVertical: 48, gap: space.xl,
  },
  pickerHint: { ...t.small, color: color.mute },
  pickerBtns: { flexDirection: 'row', gap: space.xl },
  pickerBtn: { alignItems: 'center', gap: space.sm, paddingHorizontal: space.xl, paddingVertical: space.md },
  pickerBtnText: { ...t.bodyStrong, color: color.ink },
  form: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.md },
  label: { ...t.small, color: color.mute, fontWeight: '600', marginBottom: 2 },
  captionInput: {
    ...t.body, color: color.ink,
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    padding: space.md, minHeight: 96, textAlignVertical: 'top',
  },
  textInput: {
    ...t.body, color: color.ink,
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    padding: space.md, height: 48,
  },
  visSelector: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    padding: space.md, height: 48,
  },
  visSelectorText: { ...t.body, color: color.ink },
  cityPicker: { flex: 1, height: '100%', flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md },
  cityClear: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  cityValue: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flex: 1, marginRight: space.sm },
  cityValueText: { flexShrink: 1 },
  cityPlaceholder: { color: color.faint },
  visDropdown: {
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    overflow: 'hidden', ...shadow.card,
  },
  visOption: { paddingVertical: 14, paddingHorizontal: space.md, backgroundColor: color.paper },
  visOptionActive: { backgroundColor: color.haze },
  visOptionText: { ...t.body, color: color.ink },
  visOptionTextActive: { fontWeight: '700', color: color.signal },
  uploadingWrap: {
    flex: 1, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: space.xl, gap: space.xl,
  },
  uploadingTitle: { ...t.heading, color: color.ink, textAlign: 'center' },
  progressTrack: {
    width: '100%', height: 6, backgroundColor: color.haze,
    borderRadius: 3, overflow: 'hidden',
  },
  progressFill: { height: '100%', backgroundColor: color.signal, borderRadius: 3 },
  cancelUploadBtn: {
    paddingHorizontal: space.xl, paddingVertical: space.md,
    borderRadius: radius.pill, borderWidth: 1.5, borderColor: color.mute,
  },
  cancelUploadText: { ...t.bodyStrong, color: color.ink },

  // ── Stamp overlay controls ────────────────────────────────────────────────
  stampAddBtn: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    borderWidth: 1.5, borderStyle: 'dashed', borderColor: color.haze,
    borderRadius: radius.md, padding: space.md, height: 48,
  },
  stampAddText: { ...t.body, color: color.signal, fontWeight: '600' },
  stampControls: {
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    padding: space.md, gap: space.sm,
  },
  stampMetaRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  stampName: { ...t.bodyStrong, color: color.ink, flex: 1 },
  stampAction: { ...t.small, color: color.signal, fontWeight: '700' },
  stampChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  stampChip: {
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.pill,
    paddingHorizontal: 12, paddingVertical: 6,
  },
  stampChipActive: { borderColor: color.signal, backgroundColor: 'rgba(255,77,46,0.08)' },
  stampChipText: { ...t.small, color: color.ink },
  stampChipTextActive: { color: color.signal, fontWeight: '700' },
  stampToolRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  stampTool: {
    width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, borderWidth: 1, borderColor: color.haze,
    alignItems: 'center', justifyContent: 'center',
  },
  stampCorner: {
    width: 26, height: 26, borderRadius: 6, borderWidth: 1, borderColor: color.haze,
  },
  stampCornerDot: {
    position: 'absolute', width: 7, height: 7, borderRadius: 2,
    backgroundColor: color.signal,
  },
  stampHint: { ...t.small, color: color.faint },
});

// §37 MD282 (census-media §37): device video compression seam. Imported at the TAIL so the
// lines census-media cites in this file do not move; ESM hoists imports.
import { compressVideoForUpload } from '../services/media/videoCompression.ts';
