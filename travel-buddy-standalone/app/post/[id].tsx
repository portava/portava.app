import { PostRoamOutings } from "../../src/features/roam/PostRoamOutings.tsx";
import { ImageUnderstandingSheet } from '../../src/components/media/ImageUnderstandingSheet.tsx';
import { RecordingStampBadge } from '../../src/features/capture-stamps/RecordingStamp.tsx';
import React, { useState, useRef, useCallback, useEffect } from 'react';
import {
  View, Text, ScrollView, Pressable, Platform, StyleSheet, Alert, type LayoutChangeEvent,
  useWindowDimensions,
  Keyboard,
} from 'react-native'; import { Modal } from '../../src/components/ui/Modal.tsx';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { PostEngagementBar } from '../../src/components/PostEngagementBar.tsx';
import { SaveButton } from '../../src/components/SaveButton.tsx';
import { PostSharePreview, postShareTarget } from '../../src/components/PostReferenceCard.tsx';
import { getPostAuthRedirect, setPostAuthRedirect, clearPostAuthRedirect } from '../../src/lib/postAuthRedirect.ts';
import { useLocalSearchParams, router } from 'expo-router';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { useAuthAnnouncement } from '../../src/hooks/useAuthAnnouncement.ts';
import { navigateToProfile } from '../../src/lib/navigateToProfile.ts';
import { ShareSheet } from '../../src/components/ShareSheet.tsx'; import { useHideRows, type HideRow } from '../../src/components/compass/useHideRows.ts'; import type { HideableCard } from '../../src/services/hiddenChoices.ts';
import {
  MoreVertical, Flag, Lock,
  MapPin, MessageCircle, Pencil, BookmarkPlus, ScanEye, Trash2, EyeOff, BellOff, RotateCcw,
} from 'lucide-react-native';
import { StampIcon } from '../../src/components/stamps/StampIcon';
import { PortavaShareIcon } from '../../src/components/icons/PortavaShareIcon';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { OfficialBadge } from '../../src/components/OfficialBadge';
import { ReportSheet } from '../../src/components/ReportSheet';
import { PostWrongPlaceSheet } from '../../src/components/PostWrongPlaceSheet';
import { CommentsSection } from '../../src/components/CommentsSheet';
import { RichText } from '../../src/components/RichText.tsx';
import { TranslatedContent } from '../../src/components/TranslatedContent.tsx';
import { MediaStampOverlay } from '../../src/components/StampOverlayBadge';
import { FullscreenPhoto } from '../../src/components/ui/FullscreenPhoto.tsx';
import { SharedVideoPlayer } from '../../src/components/ui/SharedVideoPlayer';
import { getPostById, type PostRow } from '../../src/services/posts'; import { deletePost } from '../../src/services/postEngagement'; // the feed's own delete
import { useSession } from '../../src/context/SessionContext';
import { primaryIdentityText } from '../../src/lib/displayIdentity.ts';
import { DisplayMediaImage, AvatarImage } from '../../src/components/ui/DisplayMediaImage.tsx';
import { color, space, radius, avatar, layout } from '../../src/theme/tokens';
import { brand, corner, displayText, displayWidth, voice } from '../../src/theme/brand.ts';
import { choice, DANGER, DANGER_GROUND, sheet } from '../../src/components/ui/formKit.tsx';
import { TicketTear } from '../../src/components/ui/Ticket.tsx';
import { TiltHeading } from '../../src/components/ui/TiltHeading.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { useHeroClock } from '../../src/components/trips/PageHero.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FloatingBar, FLOATING_BAR, floatingTop, GlassButton } from '../../src/components/photoPage.tsx';
import { IconTicket } from '../../src/components/WayTile.tsx';
import { emitCommentCount } from '../../src/lib/commentCountStore';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse'; import { useFeatureFlags } from '../../src/context/FeatureFlagsContext'; import { SaveOwnPostToMemorySheet, MEMORY_FROM_OWN_MEDIA_FLAG, canOfferSaveToMemory } from '../../src/features/memories/SaveOwnPostToMemorySheet'; // MD385; one line so no cited line moves

const UNDO_WINDOW_MS = 5000;
/** Author avatar diameter. AvatarImage sizes itself, so no style is needed. */
const AVATAR_SIZE = 48;

// ── Small overflow action sheet ─────────────────────────────────────────────

function PostOverflowSheet({
  visible,
  onClose,
  onShare,
  onReport,
  onEdit,
  onWrongPlace, onSaveToMemory, onDelete, onImageUnderstanding, hideable = {}, onHidden,
}: { /** Its category and hashtags. */ hideable?: HideableCard; onHidden?: () => void;
  onImageUnderstanding?: () => void;
  visible: boolean;
  onClose: () => void;
  onShare: () => void;
  onReport?: () => void;
  onEdit?: () => void;
  onWrongPlace?: () => void; /** MD385: own post with media, flag on. */ onSaveToMemory?: () => void; /** Own post only. */ onDelete?: () => void;
}) {
  const { rows: hideRows, choosing } = useHideRows(hideable, visible); const pending = useRef<(() => void) | null>(null);
  const dismissWith = (action: () => void) => {
    if (Platform.OS === 'ios') pending.current = action;
    onClose();
    if (Platform.OS !== 'ios') action();
  };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} onDismiss={() => { const action = pending.current; pending.current = null; action?.(); }}>
      <View style={ov.overlay}>
        <Pressable style={{ flex: 1 }} accessibilityRole="button" accessibilityLabel="Close post options" onPress={onClose} />
        <View style={ov.sheet}><ScrollView bounces={false}><HideRows rows={hideRows} dismissWith={dismissWith} onHidden={onHidden} />
          {choosing ? null : <>{onEdit && <OverflowRow icon={<Pencil size={21} strokeWidth={2.2} color={brand.ink} />} label="Edit post" onPress={() => dismissWith(onEdit)} />}
          <OverflowRow icon={<PortavaShareIcon size={21} color={brand.ink} />} label="Share post" onPress={() => dismissWith(onShare)} />
          {onSaveToMemory && <OverflowRow icon={<BookmarkPlus size={21} strokeWidth={2.2} color={brand.ink} />} label="Save to a Memory" onPress={() => dismissWith(onSaveToMemory)} testID="overflow-save-to-memory" />}
          {onImageUnderstanding && <OverflowRow icon={<ScanEye size={21} strokeWidth={2.2} color={brand.ink} />} label="Image understanding" onPress={() => dismissWith(onImageUnderstanding)} testID="overflow-image-understanding" />}
          {onWrongPlace && <OverflowRow icon={<MapPin size={21} strokeWidth={2.2} color={brand.ink} />} label="Wrong place?" onPress={() => dismissWith(onWrongPlace)} testID="overflow-wrong-place" />}
          {onReport && <OverflowRow danger icon={<Flag size={21} strokeWidth={2.2} color={DANGER} />} label="Report post" onPress={() => dismissWith(onReport)} />}
          {onDelete && <OverflowRow danger icon={<Trash2 size={21} strokeWidth={2.2} color={DANGER} />} label="Delete post" onPress={() => dismissWith(onDelete)} testID="overflow-delete-post" />}</>}</ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function OverflowRow({ icon, label, onPress, testID, danger }: { icon: React.ReactNode; label: string; onPress: () => void; testID?: string; danger?: boolean }) {
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [ov.row, pressed && ov.rowPressed]} onPress={onPress} testID={testID}>
      <View style={ov.rowIcon}>{icon}</View>
      <Text style={[ov.rowLabel, danger && { color: DANGER }]}>{label}</Text>
    </Pressable>
  );
}

// ── Reported placeholder ─────────────────────────────────────────────────────

function ReportedBanner({
  undoAvailable,
  onUndo,
}: {
  undoAvailable: boolean;
  onUndo: () => void;
}) {
  return (
    <View style={st.state}>
      <IconTicket icon={Flag} fill={brand.ink} tint={brand.accent} width={78} />
      <Text style={st.stateTitle}>You reported this post</Text>
      <Text style={st.stateText}>Thank you. A reviewer will look at it. Showing the post again does not withdraw your report.</Text>
      {undoAvailable && (
        <Pressable style={({ pressed }) => [sheet.second, st.stateButton, pressed && choice.pressed]} onPress={onUndo} hitSlop={8} accessibilityRole="button" accessibilityLabel="Show the post. Your report stays sent.">
          <Text style={sheet.secondText}>Show post</Text>{/* was "Undo": no route withdraws a report, so this only shows the post again */}
        </Pressable>
      )}
    </View>
  );
}

// ── Minimal post detail card (renders a live PostRow) ────────────────────────

/**
 * Append a ?width=<n> param to a relay URL so the API server signs the image
 * with a resize transform.  Non-relay URLs (direct Supabase URLs, CDN URLs,
 * etc.) are returned unchanged.
 */
function withRelayWidth(url: string | null, targetWidth: number): string | null {
  if (!url || !url.includes('/api/media/file/')) return url;
  return url.includes('?') ? `${url}&width=${targetWidth}` : `${url}?width=${targetWidth}`;
}

type PlaybackOptions = Pick<import('../../src/components/PostTakeover.tsx').PostTakeoverProps, 'initialPositionMillis' | 'onPositionChange' | 'initialMediaUri' | 'authorizedMedia'>;
function PostDetailCard({ post, commentCount, takeover, onCommentCountChange, onHeroLayout, notice, initialMediaUri, authorizedMedia, initialPositionMillis, onPositionChange }: { onHeroLayout: (event: LayoutChangeEvent) => void; /** Stands above who wrote it. */ notice?: React.ReactNode; post: PostRow; commentCount: number; takeover: boolean; onCommentCountChange: (n: number) => void } & PlaybackOptions) {
  const { width: windowWidth, fontScale } = useWindowDimensions(), insets = useSafeAreaInsets(); const [width, setWidth] = useState(Math.min(windowWidth, layout.maxWidth)); const screenFocused = useScreenFocused(); // the video plays only while this screen is in front: a sound-on video kept talking under a profile opened from it
  const { userId: currentUserId } = useSession();
  const mediaHeight = Math.min(Math.round(width * (5 / 4)), 620);
  const barRoom = floatingTop(insets.top) + FLOATING_BAR;
  const share = postShareTarget(post.postReferenceId, post.content);
  const firstMediaItem = post.media?.find(item => item.url === initialMediaUri) ?? post.media?.[0] ?? null;
  // Raw relay URL — used as-is for video so the relay issues a plain signed
  // URL rather than redirecting through Supabase's image transform endpoint
  // (which would break video playback).
  const checkedMedia = authorizedMedia?.find(item => item.uri === initialMediaUri) ?? authorizedMedia?.[0];
  const firstMedia = authorizedMedia ? checkedMedia?.uri ?? null : firstMediaItem?.url ?? post.mediaUrls.find(uri => uri === initialMediaUri) ?? post.mediaUrls[0] ?? null;
  const showsVideo = authorizedMedia ? checkedMedia?.type === 'video' : firstMediaItem ? firstMediaItem.media_type === 'video' : refPlaysAsVideo(firstMedia, post); // 2026-10-24: a post with no media item still plays its video file (PulseFeedCard's #776 rule, plus the post's own declared type)
  const loc = post.locationName ?? post.locationCity ?? null;
  const authorName = primaryIdentityText(post.author ?? undefined);
  const authorAvatar = post.author?.avatarUrl ?? null;
  const ts = new Date(post.createdAt).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  });

  // Without a picture the place is the picture: its name in large print on ink.
  const noPicture = !firstMedia && !share, where = noPicture ? post.locationCity ?? post.locationName ?? 'Travel' : '';
  const stamps = post.stampCount ?? post.likeCount;
  const largeText = fontScale > 1.3; // the place and the counts no longer fit beside each other
  const whereSize = Math.min(64, Math.floor((width - 40) / displayWidth(where) / Math.max(1, Math.min(fontScale, 1.5))));
  // A line or two is set like a caption on a wall; a longer text like a page to read.
  const words = [card.content, post.content.length > 180 && card.contentLong];

  return (
    <View onLayout={event => setWidth(Math.min(event.nativeEvent.layout.width, layout.maxWidth))}>
      <View onLayout={onHeroLayout} style={card.hero}>
        {firstMedia ? (
          // The buttons of the page float on a photograph. A video has its own in that corner, so it begins below them.
          <View style={[card.media, showsVideo ? { paddingTop: barRoom + 10, height: mediaHeight + barRoom + 10 } : { height: mediaHeight + Math.round(insets.top / 2) }]}>
            {showsVideo ? (
              <SharedVideoPlayer
                uri={firstMedia}
                poster={withRelayWidth(authorizedMedia ? checkedMedia?.thumbnailUri ?? null : firstMediaItem ? (firstMediaItem.thumbnail_url ?? null) : (post.mediaThumbnailUrl ?? derivedVideoPosterRef(firstMedia)), 1200) ?? undefined}
                autoplay={screenFocused} /* opening the post plays it (2026-11-04), with sound: SharedVideoPlayer starts it muted only on web, where browsers demand it; it pauses while another screen is on top and resumes on return */
                muted={false}
                initialPositionMillis={initialPositionMillis} onPositionChange={onPositionChange}
                style={card.video}
              />
            ) : (
              <FullscreenPhoto mark={false} uri={firstMedia} photos={authorizedMedia ? authorizedMedia.filter(item => item.type === 'image').map(item => item.uri) : post.media?.filter(item => item.media_type !== 'video').map(item => item.url)} style={StyleSheet.absoluteFill}>
                <DisplayMediaImage
                  uri={withRelayWidth(firstMedia, 1200)}
                  width={width}
                  height={mediaHeight}
                  resizeMode="cover"
                  style={StyleSheet.absoluteFill}
                />
                <MediaStampOverlay raw={authorizedMedia ? undefined : firstMediaItem?.stamp_overlay} />
              </FullscreenPhoto>
            )}
          </View>
        ) : share ? <View style={{ height: barRoom + 12 }} /> : (
          <View style={[card.noPicture, { paddingTop: barRoom + 34 }]}>
            {whereSize >= 24
              ? <TiltHeading accent={where} size={whereSize} style={card.where} />
              : <Text accessibilityRole="header" style={card.whereLong}>{where}</Text>}
          </View>
        )}
      </View>

      <View style={card.body}>
        {notice}
        {showsVideo && <RecordingStampBadge targetType="post" targetId={post.id} />}
        <Pressable disabled={!post.author?.handle}
          style={({ pressed }) => [card.authorRow, pressed && choice.pressed]}
          accessibilityRole={post.author?.handle ? 'button' : 'text'}
          accessibilityHint={post.author?.handle ? 'Opens profile' : undefined}
          onPress={post.author?.handle ? () => navigateToProfile(post.author!.handle, post.author!.id, currentUserId) : undefined}
        >
          {/* AvatarImage, not a bare <Image>: the avatar lives in the private
              profile-media bucket, so the stored URL needs hydrating, and a
              failed load must land on initials rather than an empty circle. */}
          <AvatarImage
            uri={authorAvatar}
            user={post.author ?? undefined}
            size={AVATAR_SIZE}
          />
          <View style={{ flex: 1 }}>
            <View style={card.authorNameRow}>
              <Text style={card.authorName}>{authorName}</Text>
              {post.author?.isOfficial ? <OfficialBadge size="sm" /> : null}
            </View>
            <View style={card.when}>
              <Text style={card.ts}>{ts}</Text>
              {post.updatedAt && post.updatedAt > post.createdAt ? (
                <Text style={card.ts}>· Edited</Text>
              ) : null}
            </View>
          </View>
        </Pressable>

        {post.content && !share?.legacyPostId ? (
          <TranslatedContent entityType="post" entityId={post.id} field="content" original={post.content} style={words}>
            <RichText content={post.content} style={words} tags={post.tags}
              hashtagUsages={post.hashtagUsages} currentUserId={currentUserId ?? undefined} />
          </TranslatedContent>
        ) : null}
        {share && <PostSharePreview target={share} />}

        {/* Where it was, and what others did with it: a ticket with its stub. */}
        {loc || !takeover ? (
          <View style={[card.ticket, largeText && card.ticketDown]}>
            {loc ? (
              <View style={[card.locRow, !largeText && card.locBeside]}>
                <MapPin size={20} strokeWidth={2.3} color={brand.strong} />
                <Text style={card.locText}>{loc}</Text>
              </View>
            ) : null}
            {loc && !takeover ? <TicketTear vertical={!largeText} ground={brand.paper} line="#C9CAD1" /> : null}
            {takeover ? null : (
              <View style={[card.engRow, (!loc || largeText) && card.engAlone]}>
                <View accessible accessibilityRole="image" accessibilityLabel={`${stamps} ${stamps === 1 ? 'stamp' : 'stamps'}`} style={card.engItem}>
                  <StampIcon size={26} active={false} color={brand.ink} />
                  <Text style={card.engText}>{stamps}</Text>
                </View>
                <View accessible accessibilityRole="image" accessibilityLabel={`${commentCount} ${commentCount === 1 ? 'comment' : 'comments'}`} style={card.engItem}>
                  <MessageCircle size={20} strokeWidth={2.2} color={brand.ink} />
                  <Text style={card.engText}>{commentCount}</Text>
                </View>
              </View>
            )}
          </View>
        ) : null}

        {takeover ? <PostEngagementBar postId={post.id} stampCount={post.stampCount ?? post.likeCount}
          commentCount={commentCount} onCommentCountChange={onCommentCountChange}
          isStampedByViewer={post.likedByMe} isOwner={currentUserId === post.authorId} saveCount={post.saveCount}
          canStamp={post.canLike} canComment={post.canComment} canShare={post.canShare}
          right={[{ key: 'save', node: <SaveButton entityType="post" entityId={post.id} initialSaved={post.savedByMe} /> }]} /> : null}
      </View>
    </View>
  );
}

// ── Screen ───────────────────────────────────────────────────────────────────

export default function PostDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId } = useSession();
  const scope = usePrivateSurfaceKey();
  return <PostDetailContent key={JSON.stringify([id, userId, scope])} id={id} />;
}

export function PostDetailContent({ id, onClose, ...playback }: { id: string; onClose?: () => void } & PlaybackOptions) {
  const { userId } = useSession();
  const navBarScrollHandler = useNavBarScrollHandler(); const insets = useSafeAreaInsets();
  const { onScroll, onHeroLayout, past } = useHeroClock(navBarScrollHandler, floatingTop(insets.top) + FLOATING_BAR); // the bar gets its ground, and the clock turns dark, where the picture ends

  const [post, setPost]             = useState<PostRow | null>(null);
  const [loading, setLoading]       = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [commentCount, setCommentCount] = useState(0);

  const [shareMounted, setShareMounted] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [overflowOpen, setOverflowOpen]   = useState(false);
  const [reportOpen, setReportOpen]       = useState(false);
  const [wrongPlaceOpen, setWrongPlaceOpen] = useState(false);
  const [reported, setReported]           = useState(false);
  const [undoAvailable, setUndoAvailable] = useState(false);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<ScrollView>(null);

  const handleInputFocus = useCallback(() => {
    // Delay matches the iOS keyboard animation (~250 ms) so the scroll
    // fires after the view has already shrunk to its new height.
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 300);
  }, []);

  const [needsLogin, setNeedsLogin] = useState(false);
  const returnPath = '/post/' + encodeURIComponent(id ?? '');
  const [retry, setRetry] = useState(0);
  const readEpoch = useRef(0);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deleting = useRef(false);
  const [deletePending, setDeletePending] = useState(false);
  const { attempt, beginAttempt } = useAuthAnnouncement(fetchError);

  usePrivateFocusEffect(useCallback(() => {
    const epoch = ++readEpoch.current;
    setNeedsLogin(false);
    setLoading(!!id);
    setPost(null);
    setFetchError(id ? null : 'Post not found.');
    if (id) {
      void getPostById(id)
        .then(result => {
          if (epoch !== readEpoch.current) return;
          if (result.ok && result.data) {
            if (getPostAuthRedirect() === returnPath) clearPostAuthRedirect();
            setPost(result.data);
            setCommentCount(result.data.commentCount);
          } else {
            if (result.errorKind === 'unauthenticated') {
              setNeedsLogin(true);
              setFetchError('Sign in to see this post.');
              return;
            }
            setFetchError(result.errorKind === 'not_found' ? 'Post not found.' : 'Could not load this post.');
          }
        })
        .catch(() => { if (epoch === readEpoch.current) setFetchError('Could not load this post.'); })
        .finally(() => { if (epoch === readEpoch.current) setLoading(false); });
    }
    return (reason: 'background' | 'blur') => {
      ++readEpoch.current;
      if (confirmTimer.current) clearTimeout(confirmTimer.current);
      // A route pushed above the post pauses its player. A backgrounded
      // screen must also retire the content until the next authorized read.
      if (reason === 'background') setPost(null);
      setOverflowOpen(false);
      setReportOpen(false);
      setWrongPlaceOpen(false);
      setSaveToMemoryOpen(false);
      setShareOpen(false);
      setShareMounted(false);
      setImageUnderstandingOpen(false);
    };
  }, [id, userId, retry, returnPath]));

  useEffect(() => () => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, []);

  // Emit the live comment count so feed cards update instantly on return.
  // Guard on `post` being loaded — commentCount starts at 0 before the fetch
  // resolves, and emitting that premature zero would clobber the feed card.
  useEffect(() => {
    if (id && post && typeof commentCount === 'number') {
      emitCommentCount(post.id, commentCount);
    }
  }, [id, post, commentCount]);

  const [imageUnderstandingOpen, setImageUnderstandingOpen] = useState(false);
  const isOwnPost = !!(userId && post?.author?.id === userId);

  const { isEnabled } = useFeatureFlags(); const [saveToMemoryOpen, setSaveToMemoryOpen] = useState(false); const canSaveToMemory = isEnabled(MEMORY_FROM_OWN_MEDIA_FLAG) && isOwnPost && canOfferSaveToMemory(post, userId); const handleReported = useCallback(() => { // MD385 (before this): own post, with media, flag on — nothing while off
    setReported(true);
    setUndoAvailable(true);
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    undoTimerRef.current = setTimeout(() => setUndoAvailable(false), UNDO_WINDOW_MS);
  }, []);

  const handleUndo = useCallback(() => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setReported(false);
    setUndoAvailable(false);
  }, []);

  // The owner had Edit here but no Delete, while the edit screen tells them to
  // "delete this post and create a new one" to change its media. Called as the
  // overflow sheet closes; the confirm waits out the dismissal, because an
  // alert raised mid-dismissal can be lost on iOS (as in SafeReturnSetupSheet).
  function confirmDelete() {
    if (!post || !isOwnPost || deleting.current) return;
    const owner = captureMessagingOwnerRequest();
    if (!owner || owner.ownerId !== userId) return;
    const postId = post.id;
    const epoch = readEpoch.current;
    const current = () => epoch === readEpoch.current && owner.isCurrent();
    if (confirmTimer.current) clearTimeout(confirmTimer.current);
    const ask = () => {
      if (!current()) return;
      Alert.alert('Delete post?', 'This cannot be undone.', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            if (!current() || deleting.current) return;
            deleting.current = true;
            setDeletePending(true);
            try {
              const ok = await deletePost(postId).catch(() => false);
              if (!current()) return;
              if (!ok) {
                Alert.alert('There was a problem', 'Could not delete post. Please try again.');
                return;
              }
              leavePost();
            } finally {
              deleting.current = false;
              setDeletePending(false);
            }
          },
        },
      ]);
    };
    // UIKit has already delivered onDismiss. Android has no modal
    // dismissal event, so allow the close animation to finish there.
    if (Platform.OS === 'ios') ask();
    else confirmTimer.current = setTimeout(ask, 400);
  }

  const pictured = !!post && !loading && !fetchError && !reported;
  // A shared post without media of its own begins on the white page: a light clock could not be read there.
  const pictures = playback.authorizedMedia ?? [...(post?.media ?? []), ...(post?.mediaUrls ?? [])];
  const onPaper = past || (!!post && pictures.length === 0 && !!postShareTarget(post.postReferenceId, post.content));
  function leavePost() {
    if (onClose) onClose();
    else if (router.canGoBack()) router.back();
    else router.replace('/(tabs)' as any);
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      {/* A post stands under the clock, and its buttons float on it. While there is none, the page has a bar with its name. */}
      {pictured ? null : <AppHeader
        variant={onClose ? "modal" : "detail"}
        title="Post"
        onBack={leavePost}
        rightActions={post && !deletePending ? [
          { icon: <MoreVertical size={22} color={color.ink} />, onPress: () => setOverflowOpen(true), accessibilityLabel: 'More options' },
        ] : []}
      />}
      {pictured ? <><FrontStatusBar style={onPaper ? 'dark' : 'light'} animated />
        <FloatingBar onLeave={leavePost} close={!!onClose} past={past} title={primaryIdentityText(post?.author ?? undefined)}>{deletePending ? null : <GlassButton icon={MoreVertical} label="More options" onPress={() => setOverflowOpen(true)} />}</FloatingBar></> : null}
      {deletePending && <View pointerEvents="none" style={[st.deletingRow, { top: floatingTop(insets.top) }]}><Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={st.deleting}>Deleting post…</Text></View>}
      <KeyboardSafeScrollView>
        <FormScrollView
          ref={scrollRef}
          contentContainerStyle={st.page}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          onScroll={onScroll}
          scrollEventThrottle={16}
        >
          {loading ? (
            <View accessible accessibilityLabel="Loading post" accessibilityState={{ busy: true }} style={st.loading}>
              <ShimmerBox height={380} borderRadius={corner.card} />
              <View style={st.loadingRow}><ShimmerBox width={AVATAR_SIZE} height={AVATAR_SIZE} borderRadius={AVATAR_SIZE / 2} /><ShimmerBox width="46%" height={20} borderRadius={10} /></View>
              <ShimmerBox width="92%" height={26} borderRadius={13} />
              <ShimmerBox width="68%" height={26} borderRadius={13} />
            </View>
          ) : fetchError ? (
            <View style={st.state}>
              <IconTicket icon={needsLogin ? Lock : RotateCcw} fill={brand.ink} tint={brand.accent} width={78} />
              <Text key={attempt} accessibilityRole="alert" accessibilityLiveRegion="assertive" style={st.stateTitle}>{fetchError}</Text>
              {needsLogin ? (
                <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.main, st.stateButton, pressed && choice.pressed]} onPress={() => {
                  setPostAuthRedirect(returnPath);
                  router.replace('/(auth)/sign-in');
                }}>
                  <Text style={sheet.mainText}>Sign In</Text>
                </Pressable>
              ) : !!id && <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.main, st.stateButton, pressed && choice.pressed]} onPress={() => { setFetchError(null); beginAttempt(); setRetry(value => value + 1); }}>
                <Text style={sheet.mainText}>Try Again</Text>
              </Pressable>}
              <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.second, pressed && choice.pressed]} onPress={leavePost}>
                <Text style={sheet.secondText}>Go Back</Text>
              </Pressable>
            </View>
          ) : post ? (
            reported
              ? <ReportedBanner undoAvailable={undoAvailable} onUndo={handleUndo} />
              : (
                <Pressable accessible={false} onPress={Keyboard.dismiss}>
                  <PostDetailCard onHeroLayout={onHeroLayout} notice={isOwnPost && post.postStatus === 'private' ? <TakenDownNote postId={post.id} /> : null} post={post} commentCount={commentCount} takeover={!!onClose} onCommentCountChange={setCommentCount} {...playback} />
                </Pressable>
              )
          ) : null}

          {post && userId && !reported && post.visibility === 'public' && isEnabled('roam_public_live_plans_enabled') && (
            <View style={st.section}><PostRoamOutings key={userId+post.id} id={post.id} own={isOwnPost} /></View>
          )}
          {post && !reported && (
            <View style={[st.section, st.talk]}>
              <Text accessibilityRole="header" style={st.talkTitle}>
                {commentCount > 0
                  ? `${commentCount} Comment${commentCount !== 1 ? 's' : ''}`
                  : 'Comments'}
              </Text>
              <CommentsSection
                postId={post.id}
                onCountChange={setCommentCount}
                onInputFocus={handleInputFocus}
              />
            </View>
          )}
          {!onClose && <NavBarFiller />}
        </FormScrollView>
      </KeyboardSafeScrollView>

      {post && (
        <>
          <PostOverflowSheet
            visible={overflowOpen}
            onClose={() => setOverflowOpen(false)}
            onShare={() => { if (post.canShare) { setShareMounted(true); setShareOpen(true); } else Alert.alert('Sharing unavailable', 'The author has restricted sharing.'); }}
            onEdit={isOwnPost ? () => router.push(`/post/edit/${post.id}` as any) : undefined}
            onDelete={isOwnPost ? confirmDelete : undefined}
            onImageUnderstanding={isOwnPost && post.media?.length ? () => setImageUnderstandingOpen(true) : undefined}
            onReport={!isOwnPost ? () => setReportOpen(true) : undefined} hideable={isOwnPost ? undefined : { category: post.category, topics: post.hashtagUsages?.map((tag) => tag.slug) }} onHidden={leavePost}
            onWrongPlace={!isOwnPost && !!post.locationName ? () => setWrongPlaceOpen(true) : undefined} onSaveToMemory={canSaveToMemory ? () => setSaveToMemoryOpen(true) : undefined}
          />{canSaveToMemory && userId ? <SaveOwnPostToMemorySheet visible={saveToMemoryOpen} post={post} viewerId={userId} onClose={() => setSaveToMemoryOpen(false)} /> : null}
          {imageUnderstandingOpen && isOwnPost && post.media?.length ? <ImageUnderstandingSheet media={post.media} onClose={() => setImageUnderstandingOpen(false)} /> : null}
          {shareMounted && <ShareSheet visible={shareOpen} postId={post.id} onClose={() => setShareOpen(false)} />}
          {!isOwnPost && (
            <ReportSheet
              visible={reportOpen}
              onClose={() => setReportOpen(false)}
              subjectType="post"
              subjectId={post.id}
              subjectUserId={post.author?.id ?? undefined}
              onReported={handleReported}
            />
          )}
          {!isOwnPost && (
            <PostWrongPlaceSheet
              postId={post.id}
              visible={wrongPlaceOpen}
              onClose={() => setWrongPlaceOpen(false)}
            />
          )}
        </>
      )}
    </View>
  );
}

// ── Styles ───────────────────────────────────────────────────────────────────

const COLUMN = { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center' } as const;

const card = StyleSheet.create({
  hero: { ...COLUMN },
  media: { width: '100%', backgroundColor: brand.ink, overflow: 'hidden', borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  video: { flex: 1, borderRadius: 0, backgroundColor: brand.ink },
  noPicture: { backgroundColor: brand.ink, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8, paddingHorizontal: 20, paddingBottom: 26, overflow: 'hidden' },
  where: { alignSelf: 'flex-start' },
  whereLong: { ...voice.section, color: brand.paper },
  body: { ...COLUMN, paddingHorizontal: 20, paddingTop: 20, gap: 18 },
  authorRow: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  authorNameRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  authorName: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink, flexShrink: 1 },
  when: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  ts: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary, fontVariant: ['tabular-nums'] },
  content: { fontSize: 24, lineHeight: 31, fontWeight: '600', letterSpacing: -0.6, color: brand.ink },
  contentLong: { fontSize: 18, lineHeight: 27, fontWeight: '500', letterSpacing: -0.3 },
  ticket: { flexDirection: 'row', alignItems: 'stretch', borderRadius: corner.ticket, backgroundColor: brand.soft, overflow: 'hidden', minHeight: 72 },
  ticketDown: { flexDirection: 'column' },
  locBeside: { flex: 1 },
  locRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingLeft: 18, paddingRight: 6, paddingVertical: 14 },
  locText: { flex: 1, ...voice.button, color: brand.ink },
  engRow: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingLeft: 6, paddingRight: 20, paddingVertical: 14 },
  engAlone: { paddingLeft: 20 },
  engItem: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  engText: { ...voice.card, color: brand.ink, fontVariant: ['tabular-nums'] },
});

const st = StyleSheet.create({
  page: { paddingBottom: space.xxl },
  loading: { ...COLUMN, paddingHorizontal: 20, paddingTop: space.sm, gap: 16 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  state: { ...COLUMN, alignItems: 'flex-start', paddingHorizontal: 24, paddingVertical: 36, gap: 12 },
  stateTitle: { ...displayText(33), lineHeight: 37, color: brand.ink, marginTop: 14 },
  stateText: { fontSize: 17, lineHeight: 25, letterSpacing: -0.25, color: brand.secondary },
  stateButton: { marginTop: 8 },
  // Beside the way back, where the menu was: it is seen however far the page has been scrolled.
  deletingRow: { ...COLUMN, position: 'absolute', left: 0, right: 0, marginHorizontal: 'auto', zIndex: 6, minHeight: FLOATING_BAR, alignItems: 'flex-end', justifyContent: 'center', paddingHorizontal: 16 },
  deleting: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, backgroundColor: brand.orange, borderRadius: 20, overflow: 'hidden', paddingHorizontal: 16, paddingVertical: 9 },
  section: { ...COLUMN, paddingHorizontal: 20, paddingTop: 28 },
  talk: { gap: space.md },
  talkTitle: { ...voice.section, color: brand.ink, fontVariant: ['tabular-nums'] },
  down: { backgroundColor: DANGER_GROUND, borderRadius: corner.tile, padding: 18, gap: 12, alignItems: 'flex-start' },
  downText: { fontSize: 17, lineHeight: 24, fontWeight: '700', letterSpacing: -0.3, color: DANGER },
  appeal: { minHeight: 48, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: brand.paper, paddingHorizontal: 20 },
});

const ov = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)', justifyContent: 'flex-end' },
  sheet: { ...sheet.body, maxHeight: '85%', paddingHorizontal: 12, paddingTop: 14, paddingBottom: 34 }, // a post can have many topics to mute
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 58, gap: 14, paddingVertical: 10, paddingHorizontal: 10, borderRadius: 18 },
  rowPressed: { backgroundColor: brand.soft },
  rowIcon: { width: avatar.s28, alignItems: 'center' },
  rowLabel: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.ink, flexShrink: 1 },
});
import { refPlaysAsVideo, derivedVideoPosterRef } from '../../src/lib/media/videoPosterRef.ts'; // 2026-10-24 video playback: the one ref rule
import { useScreenFocused } from '../../src/hooks/useScreenFocused.ts'; // 2026-11-04: autoplay stops while the post is covered

/** "Hide this category" and "Mute #topic". Afterwards there is nothing left to read here, so the page closes. */
function HideRows({ rows, dismissWith, onHidden }: { rows: HideRow[]; dismissWith: (action: () => void) => void; onHidden?: () => void }) {
  return (
    <>
      {rows.map((row) => (
        <OverflowRow key={row.key} label={row.label} onPress={() => { if (row.choose) row.choose(); else dismissWith(() => { void row.hide!(); onHidden?.(); }); }}
          icon={row.key === 'hide-category' ? <EyeOff size={21} strokeWidth={2.2} color={brand.ink} /> : <BellOff size={21} strokeWidth={2.2} color={brand.ink} />} />
      ))}
    </>
  );
}

/** For its author only: `private` is what a moderator's decision writes, and nothing else (the server's lib/postRejection.ts). */
function TakenDownNote({ postId }: { postId: string }) {
  return (
    <View style={st.down}>
      <Text style={st.downText}>A moderator took this post down. Only you can see it.</Text>
      <Pressable accessibilityRole="link" style={({ pressed }) => [st.appeal, pressed && choice.pressed]} onPress={() => router.push(`/appeals?targetType=post&targetId=${postId}` as any)}>
        <Text style={sheet.secondText}>Appeal this decision</Text>
      </Pressable>
    </View>
  );
}
