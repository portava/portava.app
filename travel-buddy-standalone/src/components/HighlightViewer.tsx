import { PostReferenceCard } from './PostReferenceCard.tsx';
import { POST_REFERENCE_MEDIA_TYPE } from '../services/postDestinations.ts';
/**
 * HighlightViewer — full-screen modal highlight player.
 *
 * Shows an ordered list of active highlights (for one user or multiple).
 * Features:
 *   - Segmented progress bar per item (5s for images; video duration for clips)
 *   - Tap right → next, tap left → prev
 *   - Like button, reply button, share button (its file: services/highlightShare.ts), report, close
 *   - POST /highlights/:id/view on each item shown
 *   - Owner sees "👁 N" chip → opens HighlightViewersSheet
 *   - Videos play natively via expo-av; progress driven by onPlaybackStatusUpdate
 *
 * OWNER OPERATIONS, AND WHY THEY ARE FOUR AND NOT ONE. §21: "Delete, archive,
 * do-not-resurface, and 'keep but do not personalize' are different operations
 * and must remain separate in both data model and UX." The owner row therefore
 * carries Archive (reversible, retained, reachable again at
 * /highlights/archived) and Delete (terminal, confirmed) as separate buttons,
 * with the two resurfacing controls living behind the privacy sheet. §12's pin
 * is a fifth, and is not a removal at all.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet,
  Alert, Dimensions, ActivityIndicator, Platform,
} from 'react-native'; import { Modal, DraftDismiss, DraftInput } from './ui/Modal.tsx';
import { notDone } from '../lib/notDone.ts';
import { LinearGradient } from 'expo-linear-gradient';
import { Video, ResizeMode, type AVPlaybackStatus } from 'expo-av';
import { getMediaFilter, buildCssFilter } from '../lib/media/filters.ts';
import { DisplayMediaImage, AvatarImage } from './ui/DisplayMediaImage.tsx';
import { useHydratedMedia } from '../services/mediaUrl.ts';
import { hydratedMediaSource } from '../services/mediaRequestSource.ts'; import { ReportSheet } from './ReportSheet.tsx';
import { X, MessageCircle, Flag, Eye, Plus, Trash2, Volume2, VolumeX, Lock, Pin, Archive } from 'lucide-react-native';
import { ActionStampIcon, ActionShareIcon } from './ui/ActionRowIcon.tsx';
import { POST_ACTION_ICON_SIZE } from './PostActionRow.tsx';
import { SaveButton } from './SaveButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { closeThenNavigate } from '../lib/deferredNavigate.ts';
import { useHighlightShare } from '../hooks/useHighlightShare.ts'; import { useKeepsViewerBelow, useUnderShareSheet } from '../hooks/useUnderShareSheet.ts';
import { color, space, radius, type as t, avatar } from '../theme/tokens.ts';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import type { Highlight } from '../services/highlights.ts';
import { sendHighlightReply } from '../services/highlightReply.ts';
import {
  markHighlightViewed,
  toggleHighlightLike,
  deleteHighlight,
  // §21: "Delete, archive, do-not-resurface, and 'keep but do not personalize'
  // are different operations and must remain separate in both data model and
  // UX." The server has had the archive routes and no caller; the viewer had
  // Delete and nothing else, so the UX half of that sentence was unmet.
  archiveHighlight, unarchiveHighlight,
} from '../services/highlights.ts';
import { useBlockedIds } from '../context/BlockedIdsContext.tsx';
import { markHighlightsViewed } from '../services/messaging.ts';
import { markViewed, invalidateHighlightCache } from '../hooks/useHighlightRingState.ts';
import { HighlightViewersSheet } from './HighlightViewersSheet.tsx';
// §10 / §11 — the owner's privacy controls. Both control tables have been
// deployed since 2026-09-15 and the server enforces what they hold on every
// read; until this sheet was wired here there was no way for the person they
// protect to put anything in them (census §O.2).
import { HighlightPrivacySheet } from '../features/highlights/HighlightPrivacySheet.tsx';
// §12 manual_pin / §17 UNPIN_HIGHLIGHT. `pinned_at` has been on
// public.highlights since migration 2723 landed on 2026-09-15 with no writer
// and no client (census H142/H143); these are the writer's callers.
import { pinHighlight, unpinHighlight } from '../features/highlights/lifetimeApi.ts';
import { EngagementUserListSheet } from './EngagementUserListSheet.tsx';
import { UserIdentityLink } from './interaction/UserIdentityLink.tsx'; import { errorCopy } from '../lib/errorCopy.ts'; import { primaryIdentityText } from '../lib/displayIdentity.ts';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

/** Author avatar diameter. AvatarImage needs this as a number, not a style. */
const AVATAR_SIZE = 36;
const ITEM_DURATION_MS = 5000;

const HIT_SLOP = { top: 12, bottom: 12, left: 12, right: 12 };

/**
 * This Highlight's §12 pin timestamp: what this session has changed it to, or
 * failing that what the SERVER sent with the row.
 *
 * The server half is the load-bearing one. `GET /users/:id/highlights` projects
 * `pinnedAt` and `pinnedFirst` orders on it, but `mapHighlight` used to drop the
 * field, so this read always answered `undefined` and every Highlight opened as
 * unpinned. The only affordance offered was PIN — which the server accepts and
 * which changes nothing — so a pin made in an earlier session could not be
 * undone. §17's UNPIN_HIGHLIGHT exists precisely so a pin is not a trap.
 *
 * `in` and not `??`: a session value of `null` means THIS SESSION UNPINNED IT,
 * and `session[id] ?? highlight.pinnedAt` would fall straight back through it
 * onto the row's now-stale timestamp — so a successful unpin re-rendered as
 * PINNED one frame later. Presence of the key is the question, not truthiness
 * of the value.
 */
function pinnedAtOf(
  highlight: Highlight,
  session: Record<string, string | null>,
): string | null | undefined {
  return highlight.id in session ? session[highlight.id] : highlight.pinnedAt;
}

interface Props {
  visible: boolean;
  highlights: Highlight[];
  startIndex?: number;
  currentUserId?: string;
  onClose: () => void;
  onHighlightChange?: (index: number) => void;
  onAddHighlight?: () => void;
  onDeleted?: () => void;
}

export function HighlightViewer({
  visible,
  highlights: given,
  startIndex: startsAt = 0,
  currentUserId,
  onClose,
  onHighlightChange,
  onAddHighlight,
  onDeleted,
}: Props) {
  const insets = useSafeAreaInsets(); const { highlights, startIndex } = useUnderShareSheet({ highlights: given, startIndex: startsAt });
  const [index, setIndex] = useState(startIndex);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);
  const [localHighlights, setLocalHighlights] = useState<Highlight[]>(highlights);
  const [likeMap, setLikeMap] = useState<Record<string, { liked: boolean; count: number }>>({});
  const [likerHighlightId, setLikerHighlightId] = useState<string | null>(null);
  const [viewersOpen, setViewersOpen] = useState(false); const [collectionsOpen, setCollectionsOpen] = useState(false); const [reportOpen, setReportOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  // Keyed by highlight id so the state survives advancing through the set.
  const [pinState, setPinState] = useState<Record<string, string | null>>({});
  const [pinBusy, setPinBusy] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // The answer closes the viewer after the last highlight. A list must not be coming up over it then (see `still`), so the lists rest until it is there.
  const leaving = archiving || deleting;
  // The highlight a reply is being written for. The words stay with it and never reach another one.
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [replying, setReplying] = useState(false);
  // Mute state for video highlights. As component state it survives index
  // changes, so the choice carries forward as highlights advance and persists
  // for the session (not reset when the viewer reopens).
  const [isMuted, setIsMuted] = useState(false);
  // QA round 2, bug 11: a highlight whose video fails to load used to sit on a
  // black frame with a progress bar that never moved and no way to tell why.
  const [videoError, setVideoError] = useState(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const videoRef = useRef<Video>(null);
  // Separate ref for the HTML <video> element rendered on web
  const webVideoRef = useRef<any>(null);
  // goNextRef lets the stable handleVideoStatus callback call the latest goNext
  const goNextRef = useRef<() => void>(() => {});
  const endedRef = useRef(false), leftRef = useRef(false); // `leftRef`: a reply was sent, and that closes the viewer

  const current = localHighlights[index];
  const replyOpen = replyTo !== null && replyTo === current?.id;
  const isOwner = current?.ownerId === currentUserId;
  const currentPinnedAt = current ? pinnedAtOf(current, pinState) : undefined;
  const isVideo = (current?.mediaType ?? '').startsWith('video/');
  const isReference = current?.mediaType === POST_REFERENCE_MEDIA_TYPE; const listOpen = viewersOpen || privacyOpen || likerHighlightId !== null || collectionsOpen || reportOpen;
  const mayShare = !isOwner && !isReference && (current?.visibility === 'public' || current?.visibility === 'travelers_nearby');
  const share = useHighlightShare(visible && current && mayShare && !listOpen ? current : null); // Opening a list ends the share. A share sheet that comes up over a list would be closed in place of the list (see below).
  const still = paused || replyOpen || listOpen || share.holds, stays = still || (replyText.trim() !== '' && index === localHighlights.length - 1); // `stays` only does not go on: a video plays to its end while a reply waits. Going on would send the reply to the next highlight, and after the last one the viewer closes: on iOS, under a list or a share sheet, the app then takes no more touches.

  // Video sources hydrate exactly as SharedVideoPlayer's do (deb8c9a86).
  // post-media is a PRIVATE bucket, so the stored value is a bare
  // `post-media/<uid>/<file>.mp4` reference with no scheme — neither expo-av's
  // <Video> nor the HTML <video> can load it, and expo-av cannot raise a useful
  // error for a URI it cannot parse, so the surface just sat blank.
  //
  // This applies to the web branch too. The comment that used to sit there
  // argued the original URL had to be used because <video> cannot attach a
  // Bearer header — true but beside the point: a signed URL is
  // self-authenticating and needs no header, which is exactly what hydration
  // returns.
  const videoSourceUrl = isVideo ? (current?.mediaUrl ?? null) : null;
  const { resolved: hydratedVideo, sources } = useHydratedMedia(videoSourceUrl ? [videoSourceUrl] : []);
  const hydratedVideoUri = videoSourceUrl ? hydratedVideo[videoSourceUrl] : undefined;
  // Until the resolve lands this is the raw value, which is correct for the
  // absolute URLs some older rows still hold.
  const videoSourceState = playbackUriState(videoSourceUrl, hydratedVideo); const playbackUri = videoSourceState.state === 'ready' ? videoSourceState.uri : ''; // 2026-10-24: no player until the source is loadable
  // Server said no: unreadable. Same user-visible outcome as a decode failure.
  const videoUnresolvable = isVideo && videoSourceState.state === 'unavailable'; void hydratedVideoUri;

  // Reset when visible/startIndex changes; mark all circle highlights read when viewer opens.
  useEffect(() => {
    if (visible) {
      setLocalHighlights(highlights);
      setIndex(startIndex);
      setProgress(0);
      setPaused(false);
      setReplyTo(null);
      setReplyText('');
      const map: Record<string, { liked: boolean; count: number }> = {};
      for (const h of highlights) map[h.id] = { liked: h.likedByMe, count: h.likeCount };
      setLikeMap(map);
      // Best-effort: advance the highlights_last_viewed_at cursor so the
      // Explore tab badge clears after the user opens any highlight viewer.
      markHighlightsViewed().catch(() => {});
    }
  }, [visible, startIndex, highlights]);

  // Closed from outside, it forgets the list above it, or that would come up again with the next opening.
  useEffect(() => {
    if (visible) return;
    setViewersOpen(false);
    setPrivacyOpen(false);
    setLikerHighlightId(null); setReportOpen(false);
  }, [visible]);

  // Mark viewed when item shown — both local ring state and server-side
  useEffect(() => {
    if (!visible || !current) return;
    markViewed(current.id, current.expiresAt);
    markHighlightViewed(current.id);
  }, [visible, current?.id]);

  // Keep goNextRef current on every render so handleVideoStatus always calls
  // the latest version without a stale closure. A video whose end arrives just
  // after something was opened above it goes on once that is closed again.
  goNextRef.current = stays ? () => { endedRef.current = true; } : goNext;
  useEffect(() => { endedRef.current = false; leftRef.current = false; }, [visible, index]);
  useEffect(() => {
    if (stays || !endedRef.current) return;
    endedRef.current = false;
    goNextRef.current();
  }, [stays]);

  // Web: sync pause/resume to the HTML <video> element
  useEffect(() => {
    if (Platform.OS !== 'web' || !webVideoRef.current) return;
    if (still) {
      webVideoRef.current.pause();
    } else {
      webVideoRef.current.play().catch(() => {});
    }
  }, [still]);

  // Web: sync muted state to the HTML <video> element
  useEffect(() => {
    if (Platform.OS !== 'web' || !webVideoRef.current) return;
    webVideoRef.current.muted = isMuted;
  }, [isMuted]);

  // Progress timer — images only. Videos drive progress via onPlaybackStatusUpdate.
  useEffect(() => {
    if (!visible || stays || isVideo || isReference) {
      if (intervalRef.current) clearInterval(intervalRef.current);
      return;
    }
    if (intervalRef.current) clearInterval(intervalRef.current);
    setProgress(0);
    const tickMs = 50;
    let done = 0;
    // The going on is asked for here and not inside setProgress: React may run that only while it draws the list just opened.
    intervalRef.current = setInterval(() => {
      done = Math.min(1, done + tickMs / ITEM_DURATION_MS);
      setProgress(done);
      if (done < 1) return;
      clearInterval(intervalRef.current!);
      goNextRef.current();
    }, tickMs);
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  }, [visible, index, stays, isVideo, isReference]);

  // Reset video progress when navigating to a new item.
  //
  // playbackUri is in the deps deliberately. The first render passes the raw
  // bare reference, which expo-av rejects and latches into videoError; when
  // hydration lands a moment later the URL is valid but the latch would keep
  // "Video unavailable" on screen until the user navigated away. Clearing on
  // the URI change lets the resolved source actually get a chance to play.
  useEffect(() => {
    if (isVideo) setProgress(0);
    setVideoError(false); // QA round 2, bug 11: clear per item.
  }, [index, isVideo, playbackUri]);

  // Video playback status — drives progress bar and auto-advance for video items
  const handleVideoStatus = useCallback((status: AVPlaybackStatus) => {
    if (!status.isLoaded) {
      // QA round 2, bug 11: the failure branch of AVPlaybackStatus was being
      // swallowed by this bare early return. Surface it instead.
      if ((status as { error?: string }).error) setVideoError(true);
      return;
    }
    const dur = status.durationMillis;
    if (dur && dur > 0) {
      setProgress(status.positionMillis / dur);
    }
    if (status.didJustFinish) {
      goNextRef.current();
    }
  }, []);

  /**
   * Drop the current Highlight from THIS viewer after the server accepted a
   * removal, and tell the surface behind it to re-read.
   *
   * Shared by Delete and Archive because the viewer-side consequence is the
   * same — the row leaves every normal read — while the operations are not:
   * one is terminal, the other is reversible from /highlights/archived. §21
   * requires them to stay separate, and they do; what they share is this
   * bookkeeping, which is not a policy.
   */
  function dropCurrentFromViewer(removedId: string, ownerId: string) {
    invalidateHighlightCache(ownerId);
    onDeleted?.();
    const remaining = localHighlights.filter((h) => h.id !== removedId);
    if (remaining.length === 0) {
      onClose();
      return;
    }
    setLocalHighlights(remaining);
    setIndex((i) => Math.min(i, remaining.length - 1));
    setProgress(0);
  }

  /**
   * §21 Archive — reversible, retains the row, does NOT consume the delete.
   *
   * No destructive confirmation, deliberately: a confirmation prompt is how a
   * reversible operation starts looking like the terminal one next to it, and
   * the way back is one screen away. A REFUSED write leaves the Highlight
   * exactly where it was — closing the viewer on a failure would tell the
   * owner it had been archived when nothing was written.
   */
  async function handleArchive() {
    if (!current || !isOwner || archiving) return;
    const id = current.id;
    const ownerId = current.ownerId;
    setArchiving(true);
    const result = await archiveHighlight(id);
    setArchiving(false);
    if (!result.ok) {
      Alert.alert('Could not archive', errorCopy(result.message, 'Please try again.'));
      return;
    }
    dropCurrentFromViewer(id, ownerId); Alert.alert('Highlight archived', "It's off your rings and kept in Archived highlights.", [{ text: 'Undo', onPress: () => { void unarchiveHighlight(id).then((r) => { if (r.ok) { invalidateHighlightCache(ownerId); onDeleted?.(); } else { Alert.alert('Could not undo', errorCopy(r.message, 'You can restore it from Archived highlights.')); } }); } }, { text: 'OK', style: 'cancel' }]); // an archive left without a word, one icon from Delete: the owner's highlight just vanished (owner's iPhone, 2026-10-23, archived 11 s after it was opened)
  }

  function goNext() {
    if (leftRef.current) return;
    if (index < localHighlights.length - 1) {
      const next = index + 1;
      setIndex(next);
      setProgress(0);
      onHighlightChange?.(next);
    } else {
      onClose();
    }
  }

  async function handleDelete() {
    if (!current || !isOwner) return;
    Alert.alert(
      'Delete Highlight',
      'Remove this highlight? This can\u2019t be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            const ownerId = current.ownerId;
            setDeleting(true);
            const result = await deleteHighlight(current.id);
            setDeleting(false);
            if (!result.ok) {
              Alert.alert('Could not delete', errorCopy(result.message, 'Please try again.'));
              return;
            }
            dropCurrentFromViewer(current.id, ownerId);
          },
        },
      ],
    );
  }

  /**
   * §12 pin / §17 unpin.
   *
   * The local state is set from the SERVER'S answer, never optimistically. A
   * pin that springs back silently is how somebody concludes a Highlight is
   * pinned when the write never landed — and `feature_disabled` (this build has
   * no `pinned_at`) is reported as itself rather than as a retryable failure,
   * because retrying will never work on that deployment.
   */
  async function handlePinToggle() {
    if (!current || !isOwner || pinBusy) return;
    const id = current.id;
    const currentlyPinned = pinnedAtOf(current, pinState) != null;
    setPinBusy(true);
    const result = currentlyPinned ? await unpinHighlight(id) : await pinHighlight(id);
    setPinBusy(false);
    if (!result.ok) {
      Alert.alert(
        currentlyPinned ? 'Could not unpin' : 'Could not pin',
        result.kind === 'not_available'
          ? 'Pinning isn\u2019t available on this version of Rumazi yet.'
          : errorCopy(result.detail, 'Please try again.'),
      );
      return;
    }
    setPinState((m) => ({ ...m, [id]: result.data.pinnedAt }));
  }

  const toggleMute = useCallback(() => {
    setIsMuted((m) => !m);
  }, []);

  function goPrev() {
    if (index > 0) {
      const prev = index - 1;
      setIndex(prev);
      setProgress(0);
      onHighlightChange?.(prev);
    }
  }

  const handleLike = useCallback(async () => {
    if (!current) return;
    const prev = likeMap[current.id] ?? { liked: current.likedByMe, count: current.likeCount };
    const nextLiked = !prev.liked;
    const nextCount = Math.max(0, prev.count + (nextLiked ? 1 : -1));
    setLikeMap((m) => ({ ...m, [current.id]: { liked: nextLiked, count: nextCount } }));
    const r = await toggleHighlightLike(current.id, prev.liked);
    if (r.ok && r.data) {
      // The server answers `likeCount: null` when the like LANDED but the
      // count could not be read (routes/highlights.ts says so rather than
      // inventing a zero). Writing that null over the count erased the number
      // from the screen; the optimistic count is the best figure there is.
      const serverCount = r.data.likeCount;
      setLikeMap((m) => ({
        ...m,
        [current.id]: { liked: r.data!.likedByMe, count: typeof serverCount === 'number' ? serverCount : nextCount },
      }));
    } else {
      setLikeMap((m) => ({ ...m, [current.id]: prev }));
      notDone(prev.liked ? 'take back your like' : 'like this highlight', r.message);
    }
  }, [current, likeMap]);

  async function handleReply() {
    if (!current || !replyText.trim() || replying) return;
    setReplying(true);
    try {
      const r = await sendHighlightReply(current.id, current.ownerId, replyText.trim());
      if (r.state === 'sent') {
        setReplyTo(null);
        setReplyText(''); endedRef.current = false; leftRef.current = true; // it closes here, and not a second time for a video that has ended or runs on
        // BUG CC/CD fix: defer navigation until after the sheet close animation.
        share.afterSheet(() => closeThenNavigate(onClose, `/messages/${r.threadId}`));
      } else if (r.state !== 'ended') {
        Alert.alert(r.title, r.message);
      }
    } finally {
      setReplying(false);
    }
  }

  /** The sheet that every report in the app uses: it gives thanks only for a report that the server has confirmed, and
   *  a report begun by one account is never sent by another. */
  function handleReport() {
    if (current && !listOpen) setReportOpen(true);
  }

  // What is reported stays in front of the person who reports it. The highlight does not go on meanwhile (see `still`),
  // and the page below keeps the viewer. Otherwise that would go whenever the app is not in front, which is also so
  // under the phone's question about the photos and while Android's photo library is open, and the words and the photo
  // of the report would go with it.
  useKeepsViewerBelow(reportOpen);
  const { blockedIds } = useBlockedIds();

  /** Somebody just blocked from the sheet is not shown any longer, and the viewer may hold more from them. */
  function closeReport() {
    setReportOpen(false);
    if (current && blockedIds.has(current.ownerId)) onClose();
  }

  if (!visible || !current) return null;

  const likeState = likeMap[current.id] ?? { liked: current.likedByMe, count: current.likeCount };
  const locLabel = [current.locationName ?? current.locationCity, current.locationCountry].filter(Boolean).join(', '); const pauseAction = { accessibilityActions: [{ name: 'longpress', label: paused ? 'Resume' : 'Pause' }], onAccessibilityAction: ({ nativeEvent }: { nativeEvent: { actionName: string } }) => { if (nativeEvent.actionName === 'longpress') setPaused(!paused); } }; // hold-to-pause for whoever cannot hold: a highlight goes on by itself

  const isVideoHighlight = (current.mediaType ?? '').startsWith('video/');
  const hasFilter = current.filterId && current.filterId !== 'original';
  const shouldApplyFilter = isVideoHighlight && hasFilter;
  const cssFilter = shouldApplyFilter
    ? buildCssFilter(getMediaFilter(current.filterId), current.filterIntensity ?? 100)
    : 'none';
  const NextPress = index === localHighlights.length - 1 ? DraftDismiss : Pressable; // after the last one Next closes the viewer
  return (
    <Modal visible={visible} dirty={replyText.trim() !== ''} transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View style={s.container} pointerEvents={share.covered ? 'none' : 'auto'} onTouchStart={share.touched}>
        {/* Media — web <video> on web, expo-av Video on native, Image for photos */}
        {isReference ? <View style={[StyleSheet.absoluteFill, { justifyContent: 'center', padding: 24, zIndex: 6 }]} pointerEvents="box-none"><PostReferenceCard key={current.id} autoplay={!paused} active={visible} mediaType={current.mediaType} uri={current.mediaUrl} /><View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 16 }}><Pressable accessibilityRole="button" onPress={goPrev}><Text style={{ color: color.onInk, padding: 12 }}>Previous</Text></Pressable><NextPress accessibilityRole="button" onPress={goNext}><Text style={{ color: color.onInk, padding: 12 }}>Next</Text></NextPress></View></View> : isVideo && !playbackUri && !videoUnresolvable ? (<View testID="highlight-video-resolving" style={StyleSheet.absoluteFill} />) : isVideo && Platform.OS === 'web' ? (
          // Web video fallback: HTML <video> element with progress/auto-advance wired
          // via onTimeUpdate / onEnded; paused and muted are synced via useEffect above.
          // src is the hydrated URL — signed URLs are self-authenticating, so no
          // Authorization header is needed here (see the note at playbackUri).
          <video
            key={`${current.id}:${playbackUri}`}
            ref={webVideoRef}
            src={playbackUri}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              ...(shouldApplyFilter ? { filter: cssFilter } : {}),
            } as any}
            autoPlay
            muted={isMuted}
            playsInline
            onTimeUpdate={(e: React.SyntheticEvent<HTMLVideoElement>) => {
              const el = e.currentTarget;
              if (el.duration > 0) setProgress(el.currentTime / el.duration);
            }}
            onEnded={() => goNextRef.current()}
            onError={() => setVideoError(true)} // QA round 2, bug 11
            // Browsers refuse autoPlay WITH sound until the viewer has interacted
            // with the page (Safari nearly always), which left the highlight on a
            // still frame. When that happens, play it muted instead; the speaker
            // button turns the sound on (2026-11-04).
            onCanPlay={(e: React.SyntheticEvent<HTMLVideoElement>) => {
              const el = e.currentTarget;
              if (!el.paused || still) return;
              el.play().catch((err: { name?: string } | undefined) => {
                if (err?.name !== 'NotAllowedError') return;
                el.muted = true;
                setIsMuted(true);
                el.play().catch(() => {});
              });
            }}
          />
        ) : isVideo ? (
          <Video
            // The URI is part of the key so the player remounts against the
            // signed URL once hydration resolves, rather than depending on
            // expo-av noticing a changed source prop mid-playback.
            key={`${current.id}:${playbackUri}`}
            ref={videoRef}
            source={hydratedMediaSource(playbackUri, sources) ?? undefined}
            style={StyleSheet.absoluteFill}
            resizeMode={ResizeMode.COVER}
            shouldPlay={!still}
            isLooping={false}
            isMuted={isMuted}
            useNativeControls={false}
            onPlaybackStatusUpdate={handleVideoStatus}
          />
        ) : (
          // Photo branch. This was a bare RN <Image> bound straight to
          // current.mediaUrl — a private-bucket post-media reference, which
          // renders as dead whitespace unhydrated. DisplayMediaImage hydrates
          // it, gives it a designed failure state, and carries the filter.
          <DisplayMediaImage
            uri={current.mediaUrl}
            width={SCREEN_W}
            height={SCREEN_H}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
            alt={current.caption ?? 'Highlight photo'}
            fallbackLabel="Photo unavailable"
            filterId={current.filterId}
            filterIntensity={current.filterIntensity}
          />
        )}

        {/* QA round 2, bug 11: tell the user the video failed instead of
            showing an indefinitely black frame. */}
        {(videoError || videoUnresolvable) && (
          <View style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]} pointerEvents="none">
            <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600', textAlign: 'center', paddingHorizontal: 24 }}>
              Video unavailable
            </Text>
          </View>
        )}

        {/* Progress bars */}
        <View style={[s.progressRow, { marginTop: insets.top + 8 }]}>
          {localHighlights.map((h, i) => (
            <View key={h.id} style={s.progressTrack}>
              <View
                style={[
                  s.progressFill,
                  { width: `${i < index ? 100 : i === index ? Math.round(progress * 100) : 0}%` },
                ]}
              />
            </View>
          ))}
        </View>

        {/* Top row: author + close */}
        <View style={s.topRow}>
          {current.author && (
            <UserIdentityLink groupIdentityText
              userId={current.author.id}
              handle={current.author.handle}
              currentUserId={currentUserId}
              onDismissBeforeNavigate={onClose}
              testID="highlight-author-identity"
            >
              <View style={s.authorRow}>
                {/* Was a bare RN <Image> on a profile-media URL — same private-
                    bucket class as the photo branch, rendering an empty grey
                    circle. AvatarImage hydrates and degrades to initials. */}
                <AvatarImage
                  uri={current.author.avatarUrl}
                  user={current.author}
                  size={AVATAR_SIZE}
                  style={s.avatar}
                />
                <View>
                  <Text style={s.authorName}>{current.author.name ?? (current.author.handle ? '@' + current.author.handle : '')}</Text>
                  {locLabel ? <Text style={s.locText}>{locLabel}</Text> : null}
                </View>
                <View style={s.timeChip}>
                  <Text style={s.timeText}>{fmtExpiry(current.expiresAt)}</Text>
                </View>
              </View>
            </UserIdentityLink>
          )}
          <View style={{ flex: 1 }} />
          {isVideo && (
            <Pressable
              onPress={toggleMute}
              hitSlop={8}
              style={[s.closeBtn, s.muteBtn]}
              accessibilityRole="button"
              accessibilityLabel={isMuted ? 'Unmute video' : 'Mute video'}
            >
              {isMuted ? <VolumeX size={20} color="#fff" /> : <Volume2 size={20} color="#fff" />}
            </Pressable>
          )}
          {isOwner && onAddHighlight && (
            <Pressable onPress={onAddHighlight} hitSlop={8} style={[s.closeBtn, s.addBtn]} accessibilityRole="button" accessibilityLabel="Add a highlight">
              <Plus size={20} color="#fff" />
            </Pressable>
          )}
          <DraftDismiss onPress={onClose} hitSlop={8} style={s.closeBtn} accessibilityRole="button" accessibilityLabel="Close highlights">
            <X size={20} color="#fff" />
          </DraftDismiss>
        </View>

        {/* Tap zones. A referenced post has its own Previous and Next, so there these are hidden from assistive technology as well as from touch. "First" is a state, not `disabled`, which would also switch off hold-to-pause. */}
        <View style={s.tapZones} pointerEvents={isReference ? "none" : "box-none"} accessibilityElementsHidden={isReference} importantForAccessibility={isReference ? 'no-hide-descendants' : 'auto'}>
          <Pressable
            {...pauseAction} style={s.tapLeft} accessibilityRole="button" accessibilityLabel="Previous highlight" accessibilityState={{ disabled: index === 0 }}
            onPress={goPrev}
            onLongPress={() => setPaused(true)}
            onPressOut={() => setPaused(false)}
          />
          <NextPress
            {...pauseAction} style={s.tapRight} accessibilityRole="button" accessibilityLabel="Next highlight" accessibilityHint={index === localHighlights.length - 1 ? 'Last highlight. Closes the viewer.' : undefined}
            onPress={goNext}
            onLongPress={() => setPaused(true)}
            onPressOut={() => setPaused(false)}
          />
        </View>

        {/* Cinematic scrim — bottom 60 % gradient, end-stop 0.85, keeps
            author / controls WCAG AA readable on bright (snowy/beach) media. */}
        <LinearGradient
          colors={['rgba(17,17,15,0)', 'rgba(17,17,15,0.85)']}
          style={s.scrim}
          pointerEvents="none"
        />

        {/* Bottom: caption + actions — keyboard-safe so the reply input stays
            above the keyboard when open */}
        <KeyboardSafeScrollView hangsAtBottom style={s.bottomWrap}>
        <View style={[s.bottom, { paddingBottom: Math.max(insets.bottom, 24) }]}>
          {current.caption ? (
            <Text style={s.caption} numberOfLines={3}>{current.caption}</Text>
          ) : null}
          {/* §12 executable verbs (census H102): Do this / Add to trip / View place / Save, on the Memory this Highlight projects */}
          <HighlightActionChips highlightId={current.id} onClose={onClose} />

          {replyOpen && (
            <View style={s.replyRow}>
              <DraftInput
                style={s.replyInput}
                placeholder="Send a reply…" accessibilityLabel="Reply"
                placeholderTextColor="rgba(255,255,255,0.5)"
                value={replyText}
                onChangeText={setReplyText}
                autoFocus
                returnKeyType="send"
                onSubmitEditing={handleReply}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Send"
                accessibilityState={{ busy: Boolean(replying) }}
                onPress={handleReply} disabled={replying || !replyText.trim()} style={s.replyBtn}>
                {replying
                  ? <ActivityIndicator size="small" color="#fff" />
                  : <Text style={s.replyBtnText}>Send</Text>}
              </Pressable>
            </View>
          )}

          <View style={s.actions}>
            {!isOwner && (
              <View style={s.actionBtn}>
                <Pressable
                  onPress={handleLike}
                  onLongPress={() => setLikerHighlightId(current.id)}
                  hitSlop={HIT_SLOP}
                  testID="highlight-like" accessibilityRole="button" accessibilityLabel="Like this highlight" accessibilityState={{ selected: likeState.liked }}
                >
                  <ActionStampIcon
                    active={likeState.liked}
                    color={likeState.liked ? color.signal : '#fff'}
                  />
                </Pressable>
                {likeState.count > 0 && (
                  <Pressable accessibilityRole="button" accessibilityLabel={`${likeState.count} ${likeState.count === 1 ? 'like' : 'likes'}`} onPress={() => setLikerHighlightId(current.id)} hitSlop={6}>
                    <Text style={s.actionCount}>{likeState.count}</Text>
                  </Pressable>
                )}
              </View>
            )}

            {!isOwner && !replyOpen && (
              <Pressable onPress={() => { setReplyTo(current.id); setReplyText(''); }} style={s.actionBtn} hitSlop={HIT_SLOP} accessibilityRole="button" accessibilityLabel="Reply to this highlight">
                <MessageCircle size={POST_ACTION_ICON_SIZE} color="#fff" />
              </Pressable>
            )}

            {isOwner && (
              <Pressable accessibilityRole="button" accessibilityLabel={`${current.viewCount} ${current.viewCount === 1 ? 'view' : 'views'}`} onPress={() => setViewersOpen(true)} disabled={leaving} style={s.actionBtn} hitSlop={HIT_SLOP}>
                <Eye size={POST_ACTION_ICON_SIZE} color="#fff" />
                <Text style={s.actionCount}>{current.viewCount}</Text>
              </Pressable>
            )}

            {isOwner && (
              <Pressable
                onPress={() => void handlePinToggle()}
                style={s.actionBtn}
                hitSlop={HIT_SLOP}
                testID={currentPinnedAt != null ? 'highlight-pin-on' : 'highlight-pin-off'}
                accessibilityRole="button"
                accessibilityState={{ selected: currentPinnedAt != null, disabled: pinBusy }}
                accessibilityLabel={currentPinnedAt != null ? 'Unpin this highlight' : 'Pin this highlight'}
              >
                <Pin
                  size={POST_ACTION_ICON_SIZE}
                  color={currentPinnedAt != null ? color.signal : 'rgba(255,255,255,0.85)'}
                />
              </Pressable>
            )}

            {isOwner && (
              <Pressable
                onPress={() => setPrivacyOpen(true)}
                disabled={leaving}
                style={s.actionBtn}
                hitSlop={HIT_SLOP}
                accessibilityRole="button"
                accessibilityLabel="Privacy controls for this highlight"
              >
                <Lock size={POST_ACTION_ICON_SIZE} color="rgba(255,255,255,0.85)" />
              </Pressable>
            )}

            {/* §21 Archive, next to Delete and distinct from it: this one is
              * reversible and the row is retained. The way back is
              * /highlights/archived. */}
            {isOwner && (
              <Pressable
                onPress={() => void handleArchive()}
                style={s.actionBtn}
                hitSlop={HIT_SLOP}
                testID="highlight-archive"
                accessibilityRole="button"
                accessibilityState={{ disabled: archiving, busy: archiving }}
                accessibilityLabel="Archive this highlight"
              >
                {archiving
                  ? <ActivityIndicator size="small" color="#fff" />
                  : <Archive size={POST_ACTION_ICON_SIZE} color="rgba(255,255,255,0.85)" />}
              </Pressable>
            )}

            {isOwner && (
              <Pressable
                onPress={handleDelete}
                style={s.actionBtn}
                hitSlop={HIT_SLOP}
                testID="highlight-delete"
                accessibilityRole="button"
                accessibilityLabel="Delete this highlight"
              >
                <Trash2 size={POST_ACTION_ICON_SIZE} color="rgba(255,255,255,0.7)" />
              </Pressable>
            )}

            {mayShare && (
              <Pressable
                onPress={share.share}
                style={s.actionBtn}
                hitSlop={HIT_SLOP}
                accessibilityRole="button"
                accessibilityState={{ busy: share.busy, disabled: share.busy }} aria-busy={share.busy /* a browser hears only this one */}
                accessibilityLabel="Share this highlight"
              >
                {share.busy
                  ? <ActivityIndicator size="small" color="#fff" />
                  : <ActionShareIcon color="rgba(255,255,255,0.85)" />}
              </Pressable>
            )}

            {!isOwner && current && (
              <SaveButton entityType="highlight" entityId={current.id} size={POST_ACTION_ICON_SIZE} tint="rgba(255,255,255,0.85)" onSheet={setCollectionsOpen} />
            )}

            {!isOwner && (
              <Pressable onPress={handleReport} style={s.actionBtn} hitSlop={HIT_SLOP} testID="highlight-report" accessibilityRole="button" accessibilityLabel="Report this highlight">
                <Flag size={POST_ACTION_ICON_SIZE} color="rgba(255,255,255,0.7)" />
              </Pressable>
            )}
          </View>
        </View>
        </KeyboardSafeScrollView>
      </View>

      <HighlightViewersSheet
        visible={viewersOpen}
        highlightId={current.id}
        onClose={() => setViewersOpen(false)}
      />

      {isOwner && (
        <HighlightPrivacySheet
          visible={privacyOpen}
          highlightId={current.id}
          onClose={() => setPrivacyOpen(false)}
          // The viewer holds its own copy of the list, so a control that
          // suppresses this Highlight has to be reflected by whoever owns the
          // feed. `onDeleted` is the existing "this list is stale" signal and
          // is reused rather than inventing a second one.
          onChanged={() => onDeleted?.()}
        />
      )}

      {likerHighlightId !== null && (
        <EngagementUserListSheet
          visible
          targetType="highlight_like"
          targetId={likerHighlightId}
          title="Liked by"
          initialTotal={likeMap[likerHighlightId]?.count ?? 0}
          onClose={() => setLikerHighlightId(null)}
          onDismissBeforeNavigate={() => { setLikerHighlightId(null); onClose(); }}
        />
      )}

      {reportOpen && (
        <ReportSheet
          visible
          onClose={closeReport}
          subjectType="highlight"
          subjectId={current.id}
          subjectUserId={current.ownerId}
          subjectName={current.author ? primaryIdentityText(current.author) : null}
        />
      )}
    </Modal>
  );
}

function fmtExpiry(expiresAt: string | null): string {
  return highlightExpiryLabel(expiresAt, Date.now());
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  progressRow: {
    position: 'absolute',
    top: 0,
    left: space.md,
    right: space.md,
    flexDirection: 'row',
    gap: 3,
    zIndex: 10,
  },
  progressTrack: {
    flex: 1,
    height: 2.5,
    backgroundColor: 'rgba(255,255,255,0.3)',
    borderRadius: 2,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: '#fff',
    borderRadius: 2,
  },
  topRow: {
    position: 'absolute',
    left: space.md,
    right: space.md,
    top: 42,
    flexDirection: 'row',
    alignItems: 'center',
    zIndex: 10,
  },
  authorRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flex: 1 },
  // Size lives in AVATAR_SIZE and is passed to AvatarImage, which needs the
  // number to lay out its initials fallback; only the ring is styled here.
  avatar: { borderWidth: 1.5, borderColor: '#fff' },
  authorName: { color: '#fff', fontWeight: '700', fontSize: 14 },
  locText: { color: 'rgba(255,255,255,0.8)', fontSize: 11, marginTop: 1 },
  timeChip: { backgroundColor: 'rgba(17,17,15,0.5)', paddingHorizontal: 7, paddingVertical: 3, borderRadius: radius.sm },
  timeText: { color: '#fff', fontSize: 11, fontFamily: 'Courier', fontWeight: '700' },
  closeBtn: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(17,17,15,0.4)' },
  addBtn: { marginRight: 8 },
  muteBtn: { marginRight: 8 },
  tapZones: { ...StyleSheet.absoluteFillObject, flexDirection: 'row', zIndex: 5 },
  tapLeft: { flex: 1 },
  tapRight: { flex: 1 },
  scrim: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '60%', zIndex: 8 },
  bottomWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 10,
  },
  bottom: {
    padding: space.lg,
    gap: space.md,
  },
  caption: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '500',
    lineHeight: 21,
    textShadowColor: 'rgba(0,0,0,0.7)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  actionCount: { color: '#fff', fontSize: 13, fontWeight: '700' },
  replyRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  replyInput: {
    flex: 1,
    color: '#fff',
    fontSize: 14,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.4)',
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    backgroundColor: 'rgba(17,17,15,0.4)',
  },
  replyBtn: { backgroundColor: color.signal, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 8 },
  replyBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
});
// §12 Highlight actions (census H102). Imported at the TAIL so no cited line above moves; ESM hoists it.
import { HighlightActionChips } from '../features/highlights/actions/HighlightActionChips.tsx';
import { highlightExpiryLabel } from '../features/highlights/highlightExpiryLabel.ts';
import { playbackUriState } from '../services/playbackUri.ts'; // 2026-10-24 video playback: the one playback rule
