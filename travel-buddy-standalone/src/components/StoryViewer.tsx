/**
 * StoryViewer — full-screen modal story player.
 *
 * Features:
 * - Progress bar per story; an image story advances after 5s, a video story when it ends
 * - Named Previous / Pause-Resume / Next / Close controls: nothing needs a timed gesture
 * - Tap the left or right half of the MEASURED media area to navigate; hold to pause
 * - Escape, Android back and the close button dismiss (the viewer list first, when open)
 * - Viewer list sheet for story owner
 * - Report a story of somebody else (ReportSheet)
 *
 * Playback is held while any reason applies — an explicit pause, a hold, the reply
 * field, the viewer list, the report sheet, the stamp inspector, or the app in the
 * background — and each reason releases only itself, so a hold's release never resumes a story the
 * person paused. Every advance names the presentation it came from: a stale timer,
 * a late video end or a press from an older render is ignored, never a double step.
 * A story past its expires_at is no longer displayed (the server's own rule); one that
 * is just being reported goes when that sheet is closed.
 */
import { RecordingStampBadge } from '../features/capture-stamps/RecordingStamp.tsx';
import { SharedVideoPlayer } from './ui/SharedVideoPlayer.tsx';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  ActivityIndicator, Animated, AppState, Easing, Pressable, ScrollView,
  StyleSheet, Text, TouchableWithoutFeedback, View, useWindowDimensions,
  type GestureResponderEvent, type LayoutChangeEvent,
} from 'react-native'; import { Modal, DraftInput, DraftDismiss, DraftEscapeView, useDraftDismiss } from './ui/Modal.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowUp, X, Eye, EyeOff, Bookmark, ChevronLeft, ChevronRight, Pause, Play, Flag } from 'lucide-react-native';
import { radius, space, avatar } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { people, sheet } from './ui/formKit.tsx';
import type { Story, StoryFeedUser } from '../services/stories.ts';
import { getViewers, reactToStory, saveToHighlight, type StoryViewer } from '../services/stories.ts';
import { sendStoryReply } from '../services/storyReply.ts'; import { tellNotSent } from '../features/telegraph/sharing/tellNotSent.ts';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { ReportSheet } from './ReportSheet.tsx';
import { useBlockedIds } from '../context/BlockedIdsContext.tsx';
import { useKeepsViewerBelow, useUnderShareSheet } from '../hooks/useUnderShareSheet.ts';

/** PLAT-F33 quick reactions. Any short emoji is accepted by the route (max 10 chars). */
const QUICK_REACTIONS = ['❤️', '😂', '😮', '🔥', '👏'];
import { useSession } from '../context/SessionContext.tsx';
import { formatRelativeTime as formatRelative } from '../lib/dateTime/formatters.ts';
import { primaryIdentityText } from '../lib/displayIdentity.ts';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx'; import { TryAgain } from './ui/TryAgain.tsx';
import { UserIdentityLink } from './interaction/UserIdentityLink.tsx';
import { AvatarImage, DisplayMediaImage } from './ui/DisplayMediaImage.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';

const STORY_DURATION_MS = 5000;
/** setTimeout's ceiling; a later expiry is re-checked when this fires. */
const MAX_TIMER_MS = 2_147_483_647;
const ORIENTATIONS = ['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right'] as const;

type HoldReason = 'user' | 'press' | 'reply' | 'viewers' | 'report' | 'inspect' | 'background';
type Holds = Record<HoldReason, boolean>;
const NO_HOLDS: Holds = { user: false, press: false, reply: false, viewers: false, report: false, inspect: false, background: false };

interface Props {
  visible: boolean;
  feedUser: StoryFeedUser | null;
  onClose: () => void;
  /**
   * Report only displayed media. A failed acknowledgement allows another
   * deliberate presentation to retry, never an automatic polling loop.
   */
  onStoryViewed?: (storyId: string) => void | Promise<boolean>;
}

const isBackground = (state: unknown) => state === 'background' || state === 'inactive';
const expiresAt = (story: Story) => Date.parse(story.expires_at);

// Serialize one action per story without blocking another story. The synchronous
// lock also covers two presses before the disabled state has rendered.
function usePendingStories() {
  const active = useRef(new Set<string>());
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());
  function begin(id: string) {
    if (active.current.has(id)) return false;
    active.current.add(id);
    setIds(new Set(active.current));
    return true;
  }
  function end(id: string) {
    active.current.delete(id);
    setIds(new Set(active.current));
  }
  return { ids, begin, end };
}

export function StoryViewer({ visible: wanted, feedUser: given, onClose, onStoryViewed }: Props) {
  // A report that is being written keeps the story it is about, also when the page below loses it.
  const { visible, feedUser } = useUnderShareSheet({ visible: wanted, feedUser: given });
  // Outlive one opening: a save that landed stays true, and a story already
  // reported as viewed is not reported again on reopen.
  const [savedHighlightIds, setSavedHighlightIds] = useState<Record<string, string>>({});
  const saves = usePendingStories();
  const impressed = useRef<Set<string>>(new Set()).current;
  const onSaved = useCallback((storyId: string, highlightId: string) => {
    setSavedHighlightIds((m) => ({ ...m, [storyId]: highlightId }));
  }, []);
  if (!visible || !feedUser) return null;
  // One session per person: another person's stories never inherit this index.
  return (
    <StorySession
      key={feedUser.userId}
      feedUser={feedUser}
      onClose={onClose}
      onStoryViewed={onStoryViewed}
      saves={saves}
      savedHighlightIds={savedHighlightIds}
      onSaved={onSaved}
      impressed={impressed}
    />
  );
}

/** Hands the question of the Modal around it ("Stop writing?") to the viewer that draws that Modal. */
function DraftQuestion({ to }: { to: React.RefObject<ReturnType<typeof useDraftDismiss> | null> }) {
  const dismiss = useDraftDismiss();
  useLayoutEffect(() => { to.current = dismiss; });
  return null;
}

interface SessionProps {
  feedUser: StoryFeedUser;
  onClose: () => void;
  onStoryViewed?: Props['onStoryViewed'];
  saves: ReturnType<typeof usePendingStories>;
  savedHighlightIds: Record<string, string>;
  onSaved: (storyId: string, highlightId: string) => void;
  impressed: Set<string>;
}

function StorySession({ feedUser, onClose, onStoryViewed, saves, savedHighlightIds, onSaved, impressed }: SessionProps) {
  const insets = useSafeAreaInsets();
  const viewport = useWindowDimensions();
  const { userId } = useSession();

  // The clock that decides expiry; moved forward at each expiry and on foreground.
  const [clock, setClock] = useState(() => Date.now());
  const stories: Story[] = feedUser.stories ?? [];
  const live = useUnderShareSheet(useMemo(() => stories.filter(s => s.id && s.owner_id === feedUser.userId &&
    s.state === 'active' && expiresAt(s) > clock), [stories, feedUser.userId, clock]));

  // The story on screen is tracked by id (a refreshed list keeps it), its last
  // position (a removed story is replaced by the one now in its place), and a
  // presentation number that every advance must quote.
  const seqRef = useRef(1);
  const [cur, setCur] = useState<{ id: string | null; pos: number; seq: number }>(() => ({ id: live[0]?.id ?? null, pos: 0, seq: 1 }));
  const found = cur.id === null ? -1 : live.findIndex((s) => s.id === cur.id);
  const pos = found >= 0 ? found : Math.max(0, Math.min(cur.pos, live.length - 1));
  const current: Story | undefined = live[pos];
  const settled = found >= 0;
  const token = cur.seq;
  // One progress value per presentation: a bar that unmounted never stays attached to the next one.
  const progressAnim = useMemo(() => new Animated.Value(0), [token]);

  const [holds, setHolds] = useState<Holds>(() => ({ ...NO_HOLDS, background: isBackground(AppState.currentState) }));
  const [viewersOpen, setViewersOpen] = useState(false);
  const [viewers, setViewers] = useState<StoryViewer[]>([]);
  const [viewersHidden, setViewersHidden] = useState(false);
  const [loadingViewers, setLoadingViewers] = useState(false);
  const [viewersError, setViewersError] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  useKeepsViewerBelow(reportOpen);
  const { blockedIds } = useBlockedIds();
  // PLAT-F33: react / reply (someone else's story) and save-to-highlight (your own).
  const [drafts, setDrafts] = useState(() => new Map<string, { text: string }>());
  const draft = current && drafts.get(current.id);
  const replyText = draft?.text ?? '';
  const replies = usePendingStories();
  const replying = !!current && replies.ids.has(current.id);
  const unsent = [...drafts].some(([id, reply]) => reply.text.trim() !== '' && !replies.ids.has(id)); const held = Object.values(holds).some(Boolean) || (replyText.trim() !== '' && !replying); // it would go on without the reply
  useLayoutEffect(() => {
    const allowed = new Set(live.map(s => s.id));
    setDrafts(previous => {
      if ([...previous.keys()].every(id => allowed.has(id))) return previous;
      return new Map([...previous].filter(([id]) => allowed.has(id)));
    });
  }, [live]);
  // A result speaks only for the story it was about.
  const [notice, setNotice] = useState<{ storyId: string; text: string } | null>(null);

  const mounted = useRef(true);
  const closed = useRef(false);
  const onCloseRef = useRef(onClose);
  const attempted = useRef(0);
  const [shown, setShown] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const ready = useCallback(() => {
    if (mounted.current && !closed.current && seqRef.current === token) setLoaded(token);
  }, [token]);
  const onProgress = useCallback((ms: number) => {
    if (ms > 0 && Number.isFinite(ms) && !holds.background && shown && loaded !== token) ready();
  }, [holds.background, shown, loaded, token, ready]);
  const liveRef = useRef(live);
  const posRef = useRef(pos);
  const heldRef = useRef(held); const unsentRef = useRef(unsent);
  const endedWhileHeld = useRef<number | null>(null);
  const remaining = useRef({ seq: 0, ms: STORY_DURATION_MS });
  const viewersRequest = useRef(0);
  const longPressed = useRef(false);
  // The media area in window coordinates, as pageX is: measured, never assumed.
  const mediaRef = useRef<View>(null);
  const mediaFrame = useRef<{ x: number; width: number } | null>(null);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
    liveRef.current = live;
    posRef.current = pos;
    heldRef.current = held; unsentRef.current = unsent;
  });
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const hold = useCallback((reason: HoldReason, on: boolean) => {
    setHolds((h) => (h[reason] === on ? h : { ...h, [reason]: on }));
  }, []);

  /** Leave once; later timers, end signals and navigation do nothing. */
  const finish = useCallback(() => {
    if (closed.current) return;
    closed.current = true;
    onCloseRef.current();
  }, []);
  /** An explicit close (button, escape, back) is always honoured. */
  const closeNow = useCallback(() => {
    closed.current = true;
    setReportOpen(false); // the chat of a reply can be asked for from above the report sheet
    onCloseRef.current();
  }, []);

  const present = useCallback((id: string, at: number) => {
    seqRef.current += 1;
    endedWhileHeld.current = null;
    setCur({ id, pos: at, seq: seqRef.current });
    setNotice(null);
    // Expiry or withdrawal can replace the item even while a sheet is up.
    // Retire every affordance tied to that presentation before the next paint.
    viewersRequest.current++;
    setViewersOpen(false);
    setReportOpen(false);
    setLoadingViewers(false);
    setViewers([]);
    setHolds(h => ({ ...NO_HOLDS, user: h.user, background: h.background }));
  }, []);

  /** Step from the presentation `from`; a stale or repeated signal is ignored. */
  const step = useCallback((delta: 1 | -1, from: number) => {
    if (closed.current || from !== seqRef.current) return;
    const list = liveRef.current;
    const next = posRef.current + delta;
    if (next < 0) return;
    if (next >= list.length) { if (unsentRef.current) hold('user', true); else finish(); return; } // the viewer goes with the replies in it
    present(list[next].id, next);
  }, [finish, present, hold]);

  // Settle on what is now displayable: the story in this position when the
  // current one was removed or expired, and close once when nothing is left.
  useLayoutEffect(() => {
    if (!current) { finish(); return; }
    if (!settled) present(current.id, pos);
    else if (pos !== cur.pos) setCur((c) => ({ ...c, pos }));
  }, [current, settled, pos, cur.pos, finish, present]);

  // Expiry is a deadline like any other.
  useEffect(() => {
    const next = stories.map(expiresAt).filter((ms) => ms > clock).reduce((a, b) => Math.min(a, b), Infinity);
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.min(MAX_TIMER_MS, Math.max(0, next - Date.now())));
    return () => clearTimeout(timer);
  }, [stories, clock]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      const away = isBackground(state);
      hold('background', away);
      if (!away) setClock(Date.now());
    });
    return () => { sub?.remove?.(); };
  }, [hold]);

  const isVideo = Boolean(current?.media_type?.startsWith('video/'));

  // The image clock: one timer for the time left, quoting this presentation.
  // A hold stops it and keeps the time left; a new presentation starts at 0.
  useEffect(() => {
    if (!settled || !current) return;
    if (remaining.current.seq !== token) remaining.current = { seq: token, ms: STORY_DURATION_MS };
    if (isVideo || held) return;
    const left = remaining.current.ms;
    const startedAt = Date.now();
    progressAnim.setValue(1 - left / STORY_DURATION_MS);
    const anim = Animated.timing(progressAnim, { toValue: 1, duration: left, easing: Easing.linear, useNativeDriver: true });
    anim.start();
    const timer = setTimeout(() => step(1, token), left);
    return () => {
      clearTimeout(timer);
      anim.stop();
      if (remaining.current.seq === token) {
        remaining.current = { seq: token, ms: Math.max(0, left - (Date.now() - startedAt)) };
        progressAnim.setValue(1 - remaining.current.ms / STORY_DURATION_MS);
      }
    };
  }, [settled, current?.id, token, isVideo, held, progressAnim, step]);

  // A video that ended while held moves on when the hold is released.
  useEffect(() => {
    if (!held && endedWhileHeld.current === token) {
      endedWhileHeld.current = null;
      step(1, token);
    }
  }, [held, token, step]);

  const isOwner = userId === feedUser.userId;

  // Mounting a modal, buffering or looking at a covered screen isn't a view.
  useEffect(() => {
    if (!shown || loaded !== token || token !== seqRef.current || !settled || !current || closed.current
      || !userId || isOwner || holds.background || holds.inspect || viewersOpen || reportOpen || current.viewedByMe
      || !onStoryViewed || !(expiresAt(current) > Date.now())) return;
    const key = JSON.stringify([userId, current.owner_id, current.id]);
    if (attempted.current === token || impressed.has(key)) return;
    attempted.current = token;
    impressed.add(key);
    const acknowledgement = onStoryViewed(current.id);
    if (acknowledgement) void acknowledgement.then(ok => { if (!ok) impressed.delete(key); }, () => impressed.delete(key));
  }, [shown, loaded, token, settled, current, userId, isOwner, holds.background, holds.inspect, viewersOpen, reportOpen, onStoryViewed, impressed]);

  const onVideoEnd = useCallback((from: number) => {
    if (closed.current || from !== seqRef.current) return;
    if (heldRef.current) { endedWhileHeld.current = from; return; }
    step(1, from);
  }, [step]);

  // The viewer list and the report sheet cover the story; the stamp check only holds playback.
  const overlayOpen = viewersOpen || reportOpen;
  const askFirst = useRef<ReturnType<typeof useDraftDismiss>>(null);
  const navigate = (delta: 1 | -1) => {
    if (overlayOpen) return;
    // After the last story this closes the viewer, with the replies in it. (A story that only ends waits there, see `step`.)
    if (delta === 1 && unsent && posRef.current === liveRef.current.length - 1 && token === seqRef.current) askFirst.current?.(finish);
    else step(delta, token);
  };

  function onMediaLayout(e: LayoutChangeEvent) {
    const { x, width } = e.nativeEvent.layout;
    mediaFrame.current = { x, width };
    mediaRef.current?.measureInWindow?.((wx, _wy, ww) => {
      if (mounted.current && ww > 0) mediaFrame.current = { x: wx, width: ww };
    });
  }

  function onMediaPress(e: GestureResponderEvent) {
    if (longPressed.current) { longPressed.current = false; return; }
    if (overlayOpen) return;
    const { pageX, locationX } = e.nativeEvent;
    const frame = mediaFrame.current;
    const width = frame?.width || viewport.width;
    const x = Number.isFinite(pageX) ? pageX - (frame?.x ?? 0) : locationX;
    navigate(x < width / 2 ? -1 : 1);
  }

  function say(storyId: string, text: string) {
    if (mounted.current) setNotice({ storyId, text });
  }

  async function openViewers() {
    if (!current || viewersOpen || closed.current || token !== seqRef.current) return;
    hold('viewers', true);
    setViewersOpen(true);
    await loadViewers(current.id);
  }

  async function loadViewers(storyId: string) {
    const request = ++viewersRequest.current;
    setViewers([]);
    setViewersHidden(false);
    setLoadingViewers(true);
    setViewersError(false);
    const res = await getViewers(storyId);
    if (!mounted.current || request !== viewersRequest.current) return;
    setLoadingViewers(false);
    if (res.ok) {
      setViewers(res.viewers);
      setViewersHidden(res.hidden);
    } else {
      // A failed read is not "No viewers yet" (DV-83).
      setViewersError(true);
    }
  }

  function closeViewers() {
    viewersRequest.current += 1;
    setViewersOpen(false);
    setLoadingViewers(false);
    hold('viewers', false);
  }

  function openReport() {
    if (!current || overlayOpen || closed.current || token !== seqRef.current) return;
    hold('report', true);
    setReportOpen(true);
  }

  function closeReport() {
    // Somebody just blocked from the sheet is not shown any longer.
    if (blockedIds.has(feedUser.userId)) { closeNow(); return; }
    setReportOpen(false);
    hold('report', false);
  }

  function onRequestClose() {
    if (viewersOpen) closeViewers();
    else if (reportOpen) closeReport();
    else closeNow();
  }

  async function react(emoji: string) {
    if (!current || token !== seqRef.current || closed.current) return;
    const storyId = current.id;
    const res = await reactToStory(storyId, emoji);
    say(storyId, res.ok ? 'Reaction sent' : 'Your reaction could not be sent.');
  }

  async function sendReply() {
    if (!current || token !== seqRef.current || closed.current || !replyText.trim() || !replies.begin(current.id)) return;
    const storyId = current.id;
    try {
      const res = await sendStoryReply({ storyId, ownerId: feedUser.userId, text: replyText.trim() }); const waiting = res.ok ? res.waiting : undefined;
      if (waiting && res.ok) tellNotSent(waiting, res.threadId, () => { if (!closed.current) closeNow(); }); // also after the viewer was closed
      // A reply that did not go out is said here only while its story is still on the screen.
      if (!res.ok && !res.ended && (!mounted.current || closed.current || liveRef.current[posRef.current]?.id !== storyId)) {
        tellNotSent({ state: 'failed', title: 'Could not send your reply', message: res.message }, '');
        return;
      }
      if (!mounted.current) return;
      if (res.ok) {
        setDrafts(previous => {
          // Identical text typed again is a different draft.
          if (previous.get(storyId) !== draft) return previous;
          const next = new Map(previous);
          next.delete(storyId);
          return next;
        });
        if (!waiting) say(storyId, 'Reply sent to their chat');
      } else say(storyId, res.message);
    } finally {
      if (mounted.current) replies.end(storyId);
    }
  }

  async function saveCurrentToHighlight() {
    if (!current || token !== seqRef.current || closed.current || !saves.begin(current.id)) return;
    const storyId = current.id;
    hold('user', true);
    try {
      const res = await saveToHighlight(storyId);
      if (res.ok) onSaved(storyId, res.highlightId);
      if (!res.ok) say(storyId, errorCopy(res.message, 'This story could not be saved. Please try again.', UNCONFIRMED_CHANGE));
      else say(storyId, res.linked === false ? 'Highlight created. The story link could not be saved.' : 'Saved to your highlights');
    } finally {
      saves.end(storyId);
    }
  }

  if (!current) return null;

  const alreadySaved = Boolean(savedHighlightIds[current.id] || (current as Story & { saved_to_highlight_id?: string | null }).saved_to_highlight_id);
  const savingHighlight = saves.ids.has(current.id);
  const isFirst = pos === 0;
  const isLast = pos === live.length - 1;
  const userPaused = holds.user;
  const shownNotice = notice?.storyId === current.id ? notice.text : null;
  const sides = { marginLeft: insets.left, marginRight: insets.right }; // a phone on its side

  return (
    <Modal
      visible dirty={unsent}
      animationType="slide"
      statusBarTranslucent
      supportedOrientations={[...ORIENTATIONS]}
      onRequestClose={onRequestClose}
      onShow={() => setShown(true)}
      testID="story-viewer-modal"
    >
      <KeyboardSafeScrollView style={s.root}>
      <DraftEscapeView
        testID="story-viewer"
        style={s.root}
        onAccessibilityEscape={onRequestClose}
        onMagicTap={() => { if (!overlayOpen) hold('user', !userPaused); }}
      >
        {/* Everything under the viewer list or the report sheet is hidden from assistive tech while it is open. */}
        <View
          style={[s.root, isVideo && { paddingTop: insets.top }]}
          accessibilityElementsHidden={overlayOpen}
          importantForAccessibility={overlayOpen ? 'no-hide-descendants' : 'auto'}
        >
        {/* A photo runs up under the clock, with these on a shade over it. A video starts below them: its own buttons are at its top. */}
        <View style={[s.top, !isVideo && s.topOver, { paddingTop: (isVideo ? 0 : insets.top) + 6, paddingLeft: insets.left, paddingRight: insets.right }]} pointerEvents="box-none">
        {isVideo ? null : <LinearGradient colors={TOP_SHADE} locations={[0, 0.72, 1]} style={StyleSheet.absoluteFill} pointerEvents="none" />}
        {/* Progress bars */}
        <View style={s.progressRow} accessible accessibilityLabel={`Story ${pos + 1} of ${live.length}`}>
          {live.map((story, i) => (
            <View key={story.id} style={s.progressTrack}>
              {i < pos ? <View style={[s.progressFill, s.progressFull]} /> : null}
              {i === pos ? (
                <Animated.View key={token} style={[s.progressFill, s.progressFull, s.progressCurrent, { transform: [{ scaleX: progressAnim }] }]} />
              ) : null}
            </View>
          ))}
        </View>

        {/* Header */}
        <View style={s.header}>
          <View style={s.headerAuthor}>
            <UserIdentityLink groupIdentityText
              userId={feedUser.userId}
              handle={feedUser.handle}
              currentUserId={userId}
              onDismissBeforeNavigate={finish}
              testID="story-author-identity"
            >
              <View style={s.authorRow}>
                <AvatarImage uri={feedUser.avatarUrl} user={{ name: primaryIdentityText({ name: feedUser.name, handle: feedUser.handle }) }} size={avatar.s44} />
                <View style={s.authorText}>
                  <View style={s.authorNameRow}>
                    <Text style={s.authorName}>{primaryIdentityText({ name: feedUser.name, handle: feedUser.handle })}</Text>
                    {feedUser.verified ? <VerifiedStamp size="sm" dark /> : null}
                  </View>
                  <Text style={s.timeAgo}>{formatRelative(current.created_at)}</Text>
                </View>
              </View>
            </UserIdentityLink>
          </View>
          {isOwner ? null : (
            <Pressable onPress={openReport} style={s.iconBtn} accessibilityRole="button" accessibilityLabel="Report this story" testID="story-report">
              <Flag size={20} strokeWidth={2.2} color={brand.paper} />
            </Pressable>
          )}
          <DraftDismiss onPress={closeNow} hitSlop={12} style={s.iconBtn} accessibilityRole="button" accessibilityLabel="Close stories" testID="story-close">
            <X size={23} strokeWidth={2.3} color={brand.paper} />
          </DraftDismiss>
        </View>
        </View>

        {/* Media — routed through DisplayMediaImage for signed-URL hydration.
            Tap halves and hold are pointer shortcuts; the named controls below
            do the same without a gesture, so this layer is not an a11y element. */}
        <TouchableWithoutFeedback
          accessible={false}
          onPressIn={() => { longPressed.current = false; }}
          onLongPress={() => { longPressed.current = true; hold('press', true); }}
          onPressOut={() => hold('press', false)}
          onPress={onMediaPress}
        >
          <View ref={mediaRef} testID="story-media" style={s.media} onLayout={onMediaLayout}>
            {isVideo ? <SharedVideoPlayer key={current.id} uri={current.media_url}
              autoplay={!held} onPositionChange={onProgress} onEnd={() => onVideoEnd(token)} style={{ flex: 1 }} /> :
            <DisplayMediaImage key={current.id} uri={current.media_url} alt={current.caption?.trim() || 'Photo story'} onLoad={ready} width={viewport.width} height={viewport.height} style={s.photo} resizeMode="cover" />}
            {current.caption ? (
              <View style={s.captionBg} pointerEvents="none">
                <LinearGradient colors={FOOT_SHADE} locations={[0, 0.34, 1]} style={StyleSheet.absoluteFill} />
                <Text style={s.caption} accessible={isVideo || loaded !== token}>{current.caption}</Text>
              </View>
            ) : null}
          </View>
        </TouchableWithoutFeedback>

        {isVideo && <RecordingStampBadge targetType="story" targetId={current.id} onInspectChange={open => {
          if (token === seqRef.current && !closed.current) hold('inspect', open);
        }} />}

        {/* Playback controls — every gesture has a named, untimed equivalent. */}
        <View style={[s.controls, sides]} testID="story-controls">
          <Pressable
            onPress={() => navigate(-1)}
            disabled={isFirst}
            style={[s.controlBtn, isFirst && s.dim]}
            accessibilityRole="button"
            accessibilityLabel="Previous story"
            accessibilityHint={isFirst ? 'First story.' : undefined}
            testID="story-previous"
          >
            <ChevronLeft size={19} strokeWidth={2.4} color={brand.paper} />
            <Text style={s.controlText}>Previous</Text>
          </Pressable>
          <Pressable
            onPress={() => { if (!overlayOpen) hold('user', !userPaused); }}
            style={s.controlBtn}
            accessibilityRole="button"
            accessibilityLabel={userPaused ? 'Resume story' : 'Pause story'}
            testID="story-pause"
          >
            {userPaused ? <Play size={19} strokeWidth={2.4} color={brand.paper} /> : <Pause size={19} strokeWidth={2.4} color={brand.paper} />}
            <Text style={s.controlText}>{userPaused ? 'Resume' : 'Pause'}</Text>
          </Pressable>
          <Pressable
            onPress={() => navigate(1)}
            style={s.controlBtn}
            accessibilityRole="button"
            accessibilityLabel="Next story"
            accessibilityHint={isLast ? 'Last story. Closes the viewer.' : undefined}
            testID="story-next"
          >
            <Text style={s.controlText}>Next</Text>
            <ChevronRight size={19} strokeWidth={2.4} color={brand.paper} />
          </Pressable>
        </View>

        {/* Footer */}
        {shownNotice ? <Text style={s.notice} accessibilityLiveRegion="polite">{shownNotice}</Text> : null}
        {isOwner ? (
          <View style={[s.ownerRow, sides, { paddingBottom: insets.bottom + space.md }]}>
            <Pressable style={({ pressed }) => [s.viewersBtn, s.viewersMain, pressed && s.pressed]} onPress={openViewers} accessibilityRole="button">
              <Eye size={19} strokeWidth={2.3} color={brand.ink} />
              <Text style={s.viewersBtnText}>Viewers</Text>
            </Pressable>
            {alreadySaved ? (
              <View style={s.viewersBtn}>
                <Bookmark size={19} strokeWidth={2.3} color={brand.accent} fill={brand.accent} />
                <Text style={[s.viewersBtnText, s.onBlack]}>In your highlights</Text>
              </View>
            ) : (
              <Pressable style={({ pressed }) => [s.viewersBtn, s.viewersSave, pressed && s.pressed]} onPress={saveCurrentToHighlight} disabled={savingHighlight} testID="story-save-highlight" accessibilityRole="button" accessibilityLabel="Save to highlight" accessibilityState={{ busy: savingHighlight }}>
                {savingHighlight ? <ActivityIndicator size="small" color={brand.paper} /> : <Bookmark size={19} strokeWidth={2.3} color={brand.paper} />}
                <Text style={[s.viewersBtnText, s.onBlack]}>Save to highlight</Text>
              </Pressable>
            )}
          </View>
        ) : (
          <View style={[s.replyWrap, sides, { paddingBottom: insets.bottom + space.md }]}>
            <View style={s.reactRow}>
              {QUICK_REACTIONS.map((emoji) => (
                <Pressable key={emoji} onPress={() => react(emoji)} testID={`story-react-${emoji}`} accessibilityRole="button" accessibilityLabel={`React ${emoji}`} hitSlop={6} style={({ pressed }) => [s.react, pressed && s.pressed]}>
                  <Text style={s.reactEmoji}>{emoji}</Text>
                </Pressable>
              ))}
            </View>
            <View style={s.replyRow}>
              <DraftInput
                key={current.id}
                testID="story-reply-input"
                value={replyText}
                onChangeText={text => {
                  if (token === seqRef.current) setDrafts(previous => new Map(previous).set(current.id, { text }));
                }}
                onFocus={() => { if (token === seqRef.current) hold('reply', true); }}
                onBlur={() => { if (token === seqRef.current) hold('reply', false); }}
                placeholder="Reply…"
                placeholderTextColor={brand.onInk}
                style={s.replyInput}
                maxLength={1000}
                accessibilityLabel="Reply to this story"
              />
              <Pressable testID="story-reply-send" hitSlop={6} onPress={sendReply} disabled={replying || !replyText.trim()} style={[s.sendBtn, !replying && !replyText.trim() && s.sendOff]} accessibilityRole="button" accessibilityLabel="Send reply" accessibilityState={{ busy: replying }}>
                {replying ? <ActivityIndicator size="small" color={brand.ink} /> : <ArrowUp size={23} strokeWidth={2.6} color={replyText.trim() ? brand.ink : brand.onInk} />}
              </Pressable>
            </View>
          </View>
        )}
        </View>

        {/* Viewers sheet */}
        {viewersOpen && (
          <Modal visible={viewersOpen} transparent animationType="slide" supportedOrientations={[...ORIENTATIONS]} onRequestClose={closeViewers} testID="story-viewers-modal">
            <View style={sheet.room}>
            <Pressable style={sheet.shade} onPress={closeViewers} accessible={false} importantForAccessibility="no" />
            <View
              testID="story-viewers-sheet"
              style={[sheet.body, s.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]}
              accessibilityViewIsModal
              onAccessibilityEscape={closeViewers}
            >
              <View style={sheet.head}>
                <Text style={sheet.title} accessibilityRole="header">Viewers</Text>
                <Pressable onPress={closeViewers} hitSlop={12} style={({ pressed }) => [sheet.close, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel="Close viewer list">
                  <X size={21} strokeWidth={2.3} color={brand.ink} />
                </Pressable>
              </View>
              <ScrollView style={s.sheetList} contentContainerStyle={s.sheetRoom}>
              {loadingViewers ? (
                <ActivityIndicator accessible accessibilityLabel="Loading viewers" color={brand.ink} style={{ marginVertical: 24 }} />
              ) : viewersError ? (
                <>
                  <Text style={s.emptyText}>Viewers could not be loaded.</Text>
                  <TryAgain onPress={() => { if (current) void loadViewers(current.id); }} />
                </>
              ) : viewersHidden ? (
                <View style={s.hiddenMsg}>
                  <EyeOff size={26} strokeWidth={2.2} color={brand.ink} />
                  <Text style={s.hiddenText}>Viewer list is hidden</Text>
                </View>
              ) : viewers.length === 0 ? (
                <Text style={s.emptyText}>No viewers yet</Text>
              ) : (
                viewers.map((v) => (
                  <UserIdentityLink groupIdentityText
                    key={v.userId}
                    userId={v.userId}
                    handle={v.handle}
                    currentUserId={userId}
                    onDismissBeforeNavigate={finish}
                    testID={`viewer-identity-${v.userId}`}
                  >
                    <View style={people.row}>
                      <AvatarImage uri={v.avatarUrl} user={{ name: primaryIdentityText({ name: v.name, handle: v.handle }) }} size={avatar.s44} />
                      <View style={s.viewerNameRow}>
                        <Text style={people.name}>{primaryIdentityText({ name: v.name, handle: v.handle })}</Text>
                        {v.verified ? <VerifiedStamp size="sm" /> : null}
                      </View>
                      <Text style={s.viewerTime}>{formatRelative(v.viewedAt)}</Text>
                    </View>
                  </UserIdentityLink>
                ))
              )}
              </ScrollView>
            </View>
            </View>
          </Modal>
        )}

        {reportOpen && (
          <ReportSheet
            visible
            onClose={closeReport}
            subjectType="story"
            subjectId={current.id}
            subjectUserId={feedUser.userId}
            subjectName={primaryIdentityText({ name: feedUser.name, handle: feedUser.handle })}
          />
        )}
        <DraftQuestion to={askFirst} />
      </DraftEscapeView>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

/** Behind the bars and the name: white words read on any photo down to where it starts to clear. */
const TOP_SHADE = ['rgba(20,20,22,0.74)', 'rgba(20,20,22,0.62)', 'rgba(20,20,22,0)'] as const;
/** Behind the caption, the other way round. */
const FOOT_SHADE = ['rgba(20,20,22,0)', 'rgba(20,20,22,0.64)', 'rgba(20,20,22,0.88)'] as const;

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  top: { zIndex: 2 },
  topOver: { position: 'absolute', top: 0, left: 0, right: 0, paddingBottom: 34 },
  progressRow: { flexDirection: 'row', gap: 4, paddingHorizontal: 14, paddingVertical: 4 },
  progressTrack: { flex: 1, height: 3, backgroundColor: 'rgba(255,255,255,0.4)', borderRadius: 2, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: brand.paper, borderRadius: 2 },
  progressFull: { width: '100%' },
  progressCurrent: { transformOrigin: 'left' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.xs, paddingLeft: 14, paddingRight: 8, paddingVertical: 8 },
  headerAuthor: { flex: 1, minWidth: 0 },
  authorRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  authorText: { flexShrink: 1 },
  authorNameRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 5, flexWrap: 'wrap' },
  authorName: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4, color: brand.paper, flexShrink: 1 },
  timeAgo: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.1, color: brand.paper },
  iconBtn: { minWidth: 46, minHeight: 46, alignItems: 'center', justifyContent: 'center' },
  // The controls lie below the picture, never on it: they cannot cover a face.
  media: { flex: 1, overflow: 'hidden', borderBottomLeftRadius: corner.card, borderBottomRightRadius: corner.card, backgroundColor: brand.ink },
  photo: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' }, // of the room above the controls, not of the window
  captionBg: { position: 'absolute', bottom: 0, left: 0, right: 0, paddingHorizontal: 20, paddingTop: 64, paddingBottom: 22 },
  caption: { fontSize: 21, lineHeight: 27, fontWeight: '700', letterSpacing: -0.5, color: brand.paper },
  controls: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4 },
  controlBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 46, minWidth: 46, paddingHorizontal: 14, borderRadius: radius.pill, backgroundColor: brand.dark, flexGrow: 1, flexShrink: 1 },
  controlText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper, flexShrink: 1 },
  viewersBtn: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'center', minHeight: 54, borderRadius: radius.pill, paddingHorizontal: 20, paddingVertical: 12 },
  viewersMain: { backgroundColor: brand.orange },
  viewersSave: { backgroundColor: brand.dark },
  viewersBtnText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  onBlack: { color: brand.paper },
  sheet: { minHeight: 240, maxHeight: '80%' },
  sheetList: { flexGrow: 0, flexShrink: 1 },
  sheetRoom: { paddingHorizontal: 20, paddingBottom: 8 },
  hiddenMsg: { gap: 14, paddingVertical: 18 },
  hiddenText: { ...voice.card, color: brand.ink },
  emptyText: { ...voice.card, color: brand.ink, paddingVertical: 18 },
  viewerNameRow: { flex: 1, flexDirection: 'row' as const, alignItems: 'center' as const, gap: 4 },
  viewerTime: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary },
  notice: { color: brand.paper, textAlign: 'center', fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, paddingHorizontal: 20, paddingVertical: 8 },
  ownerRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 6 },
  replyWrap: { paddingHorizontal: 14, gap: 6 },
  reactRow: { flexDirection: 'row', justifyContent: 'space-around' },
  react: { minWidth: 46, minHeight: 46, alignItems: 'center', justifyContent: 'center' },
  reactEmoji: { fontSize: 28 },
  replyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  replyInput: { flex: 1, minHeight: 52, backgroundColor: brand.dark, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.5)', borderRadius: radius.pill, paddingHorizontal: 20, paddingVertical: 12, color: brand.paper, fontSize: 17, letterSpacing: -0.3 },
  sendBtn: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  sendOff: { backgroundColor: brand.dark },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  dim: { opacity: 0.5 },
});
