import { PostRoamOutings } from "../../src/features/roam/PostRoamOutings.tsx";
import { ImageUnderstandingSheet } from '../../src/components/media/ImageUnderstandingSheet.tsx';
import { RecordingStampBadge } from '../../src/features/capture-stamps/RecordingStamp.tsx';
import React, { useState, useRef, useCallback, useEffect } from 'react';
import {
  View, Text, ScrollView, Pressable, Platform, StyleSheet, Alert,
  ActivityIndicator, useWindowDimensions,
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
  MoreVertical, Flag, Flag as FlagFill,
  MapPin, MessageCircle, Pencil, BookmarkPlus, Trash2, EyeOff, BellOff,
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
import { color, space, radius, type as t, avatar } from '../../src/theme/tokens';
import { emitCommentCount } from '../../src/lib/commentCountStore';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse'; import { useFeatureFlags } from '../../src/context/FeatureFlagsContext'; import { SaveOwnPostToMemorySheet, MEMORY_FROM_OWN_MEDIA_FLAG, canOfferSaveToMemory } from '../../src/features/memories/SaveOwnPostToMemorySheet'; // MD385; one line so no cited line moves

const UNDO_WINDOW_MS = 5000;
/** Author avatar diameter. AvatarImage sizes itself, so no style is needed. */
const AVATAR_SIZE = 38;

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
        <View style={ov.sheet}>
          <View style={ov.handle} /><ScrollView bounces={false}><HideRows rows={hideRows} dismissWith={dismissWith} onHidden={onHidden} />
          {choosing ? null : <>{onEdit && (
            <>
              <Pressable accessibilityRole="button" style={ov.row} onPress={() => dismissWith(onEdit)}>
                <Pencil size={20} color={color.ink} />
                <Text style={ov.rowLabel}>Edit post</Text>
              </Pressable>
              <View style={ov.divider} />
            </>
          )}
          <Pressable accessibilityRole="button" style={ov.row} onPress={() => dismissWith(onShare)}>
            <PortavaShareIcon size={20} color={color.ink} />
            <Text style={ov.rowLabel}>Share post</Text>
          </Pressable>{onSaveToMemory && (<><View style={ov.divider} /><Pressable style={ov.row} onPress={() => dismissWith(onSaveToMemory)} testID="overflow-save-to-memory" accessibilityRole="button"><BookmarkPlus size={20} color={color.ink} /><Text style={ov.rowLabel}>Save to a Memory</Text></Pressable></>)}
          {onImageUnderstanding && <><View style={ov.divider} /><Pressable style={ov.row} onPress={() => dismissWith(onImageUnderstanding)} testID="overflow-image-understanding" accessibilityRole="button"><Text style={ov.rowLabel}>Image understanding</Text></Pressable></>}
          {onWrongPlace && (
            <>
              <View style={ov.divider} />
              <Pressable accessibilityRole="button" style={ov.row} onPress={() => dismissWith(onWrongPlace)} testID="overflow-wrong-place">
                <MapPin size={20} color={color.mute} />
                <Text style={ov.rowLabel}>Wrong place?</Text>
              </Pressable>
            </>
          )}
          {onReport && (
            <>
              <View style={ov.divider} />
              <Pressable accessibilityRole="button" style={ov.row} onPress={() => dismissWith(onReport)}>
                <Flag size={20} color={color.signal} />
                <Text style={[ov.rowLabel, { color: color.signal }]}>Report post</Text>
              </Pressable>
            </>
          )}{onDelete && (<><View style={ov.divider} /><Pressable style={ov.row} onPress={() => dismissWith(onDelete)} testID="overflow-delete-post" accessibilityRole="button"><Trash2 size={20} color={color.signal} /><Text style={[ov.rowLabel, { color: color.signal }]}>Delete post</Text></Pressable></>)}</>}</ScrollView>
        </View>
      </View>
    </Modal>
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
    <View style={rb.wrap}>
      <View style={rb.iconWrap}>
        <FlagFill size={28} color={color.signal} />
      </View>
      <Text style={rb.title}>You reported this post</Text>
      <Text style={rb.sub}>Thank you. A reviewer will look at it. Showing the post again does not withdraw your report.</Text>
      {undoAvailable && (
        <Pressable style={rb.undoBtn} onPress={onUndo} hitSlop={8} accessibilityRole="button" accessibilityLabel="Show the post. Your report stays sent.">
          <Text style={rb.undoLabel}>Show post</Text>{/* was "Undo": no route withdraws a report, so this only shows the post again */}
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
function PostDetailCard({ post, commentCount, takeover, onCommentCountChange, initialMediaUri, authorizedMedia, initialPositionMillis, onPositionChange }: { post: PostRow; commentCount: number; takeover: boolean; onCommentCountChange: (n: number) => void } & PlaybackOptions) {
  const { width } = useWindowDimensions(); const screenFocused = useScreenFocused(); // the video plays only while this screen is in front: a sound-on video kept talking under a profile opened from it
  const { userId: currentUserId } = useSession();
  const mediaHeight = Math.min(Math.round(width * (5 / 4)), 560);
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

  return (
    <View style={card.wrap}>
      <Pressable disabled={!post.author?.handle}
        style={card.authorRow}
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
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text style={card.ts}>{ts}</Text>
            {post.updatedAt && post.updatedAt > post.createdAt ? (
              <Text style={card.ts}>· Edited</Text>
            ) : null}
          </View>
        </View>
      </Pressable>

      {firstMedia ? (
        <View style={[card.media, { height: mediaHeight, overflow: 'hidden' as const }]}>
          {showsVideo ? (
            <SharedVideoPlayer
              uri={firstMedia}
              poster={withRelayWidth(authorizedMedia ? checkedMedia?.thumbnailUri ?? null : firstMediaItem ? (firstMediaItem.thumbnail_url ?? null) : (post.mediaThumbnailUrl ?? derivedVideoPosterRef(firstMedia)), 1200) ?? undefined}
              autoplay={screenFocused} /* opening the post plays it (2026-11-04), with sound: SharedVideoPlayer starts it muted only on web, where browsers demand it; it pauses while another screen is on top and resumes on return */
              muted={false}
              initialPositionMillis={initialPositionMillis} onPositionChange={onPositionChange}
              style={StyleSheet.absoluteFill}
            />
          ) : (
            <FullscreenPhoto uri={firstMedia} photos={authorizedMedia ? authorizedMedia.filter(item => item.type === 'image').map(item => item.uri) : post.media?.filter(item => item.media_type !== 'video').map(item => item.url)} style={StyleSheet.absoluteFill}>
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
      ) : share ? null : (
        <View style={[card.media, { height: mediaHeight }, card.mediaPlaceholder]}>
          <MapPin size={28} color={color.onInk} />
          <Text style={card.mediaPlaceholderText} numberOfLines={1}>
            {(post.locationCity ?? post.locationName ?? 'TRAVEL').toUpperCase()}
          </Text>
        </View>
      )}

      {showsVideo && <RecordingStampBadge targetType="post" targetId={post.id} />}
      {share && <PostSharePreview target={share} />}
      {post.content && !share?.legacyPostId ? (
        <TranslatedContent entityType="post" entityId={post.id} field="content" original={post.content} style={card.content}>
          <RichText content={post.content} style={card.content} tags={post.tags}
            hashtagUsages={post.hashtagUsages} currentUserId={currentUserId ?? undefined} />
        </TranslatedContent>
      ) : null}

      {loc ? (
        <View style={card.locRow}>
          <MapPin size={12} color={color.mute} />
          <Text style={card.locText}>{loc}</Text>
        </View>
      ) : null}

      {takeover ? <PostEngagementBar postId={post.id} stampCount={post.stampCount ?? post.likeCount}
        commentCount={commentCount} onCommentCountChange={onCommentCountChange}
        isStampedByViewer={post.likedByMe} isOwner={currentUserId === post.authorId} saveCount={post.saveCount}
        canStamp={post.canLike} canComment={post.canComment} canShare={post.canShare}
        right={[{ key: 'save', node: <SaveButton entityType="post" entityId={post.id} initialSaved={post.savedByMe} /> }]} />
        : <View style={card.engRow}>
        <View style={card.engItem}>
          <StampIcon size={14} active={false} />
           <Text style={card.engText}>{post.stampCount ?? post.likeCount}</Text>
        </View>
        <View style={card.engItem}>
          <MessageCircle size={14} color={color.mute} />
          <Text style={card.engText}>{commentCount}</Text>
        </View>
      </View>}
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
  const navBarScrollHandler = useNavBarScrollHandler();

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
                Alert.alert('Error', 'Could not delete post. Please try again.');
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

  function leavePost() {
    if (onClose) onClose();
    else if (router.canGoBack()) router.back();
    else router.replace('/(tabs)' as any);
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <AppHeader
        variant={onClose ? "modal" : "detail"}
        title="Post"
        onBack={leavePost}
        rightActions={post && !deletePending ? [
          { icon: <MoreVertical size={22} color={color.ink} />, onPress: () => setOverflowOpen(true), accessibilityLabel: 'More options' },
        ] : []}
      />
      {deletePending && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{...t.body, color:color.ink, padding:space.md}}>Deleting post…</Text>}
      <KeyboardSafeScrollView>
        <FormScrollView
          ref={scrollRef}
          contentContainerStyle={{ padding: space.lg, gap: space.lg }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
        >
          {loading ? (
            <View style={{ paddingVertical: space.xxl, alignItems: 'center' }}>
              <ActivityIndicator color={color.signal} />
            </View>
          ) : fetchError ? (
            <View style={{gap:space.sm}}>
              <Text key={attempt} accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ ...t.body, color: color.mute }}>{fetchError}</Text>
              {needsLogin ? (
                <Pressable accessibilityRole="button" style={ov.row} onPress={() => {
                  setPostAuthRedirect(returnPath);
                  router.replace('/(auth)/sign-in');
                }}>
                  <Text style={ov.rowLabel}>Sign In</Text>
                </Pressable>
              ) : !!id && <Pressable accessibilityRole="button" style={ov.row} onPress={() => { setFetchError(null); beginAttempt(); setRetry(value => value + 1); }}>
                <Text style={ov.rowLabel}>Try Again</Text>
              </Pressable>}
              <Pressable accessibilityRole="button" style={ov.row} onPress={leavePost}>
                <Text style={ov.rowLabel}>Go Back</Text>
              </Pressable>
            </View>
          ) : post ? (
            reported
              ? <ReportedBanner undoAvailable={undoAvailable} onUndo={handleUndo} />
              : (
                <Pressable accessible={false} onPress={Keyboard.dismiss}>{isOwnPost && post.postStatus === 'private' ? <TakenDownNote postId={post.id} /> : null}
                  <PostDetailCard post={post} commentCount={commentCount} takeover={!!onClose} onCommentCountChange={setCommentCount} {...playback} />
                </Pressable>
              )
          ) : null}

          {post && userId && !reported && post.visibility === 'public' && isEnabled('roam_public_live_plans_enabled') && (
            <PostRoamOutings key={userId+post.id} id={post.id} own={isOwnPost} />
          )}
          {post && !reported && (
            <View style={{ gap: space.md }}>
              <Text style={{ ...t.heading, color: color.ink }}>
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

const card = StyleSheet.create({
  wrap: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: color.haze,
  },
  authorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.md,
  },
  authorNameRow: { flexDirection: 'row', alignItems: 'center' },
  authorName: { ...t.bodyStrong, color: color.ink },
  ts:         { ...t.small,     color: color.mute },
  media:      { width: '100%' },
  mediaPlaceholder: { backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center', gap: 8 },
  mediaPlaceholderText: { fontFamily: 'Courier', fontSize: 12, fontWeight: '700', color: color.onInk, letterSpacing: 2 },
  content: {
    ...t.body,
    color: color.ink,
    padding: space.md,
    lineHeight: 22,
  },
  locRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: space.md,
    paddingBottom: space.sm,
  },
  locText: { ...t.small, color: color.mute },
  engRow: {
    flexDirection: 'row',
    gap: space.lg,
    padding: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.haze,
  },
  engItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  engText: { ...t.small, color: color.mute },
});

const rb = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    paddingHorizontal: space.xl,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    gap: space.sm,
    borderWidth: 1,
    borderColor: color.haze,
  },
  iconWrap: {
    width: avatar.s56, height: avatar.s56,
    borderRadius: avatar.s56 / 2,
    backgroundColor: `${color.signal}12`,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.xs,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: color.ink,
    textAlign: 'center',
  },
  sub: {
    fontSize: 13,
    color: color.mute,
    textAlign: 'center',
    lineHeight: 18,
  },
  undoBtn: {
    marginTop: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: 9,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: color.signal,
  },
  undoLabel: {
    fontSize: 14,
    fontWeight: '700',
    color: color.signal,
  },
});

const ov = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: color.paperRaised, maxHeight: '85%', // a post can have many topics to mute
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: space.lg,
    paddingBottom: 34,
    paddingTop: space.sm,
  },
  handle: {
    width: 36, height: 4, borderRadius: 2, backgroundColor: color.haze,
    alignSelf: 'center', marginBottom: space.md,
  },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: space.md, paddingVertical: 14 },
  rowLabel: { ...t.body, color: color.ink, fontSize: 15 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.haze },
});
import { refPlaysAsVideo, derivedVideoPosterRef } from '../../src/lib/media/videoPosterRef.ts'; // 2026-10-24 video playback: the one ref rule
import { useScreenFocused } from '../../src/hooks/useScreenFocused.ts'; // 2026-11-04: autoplay stops while the post is covered

/** "Hide this category" and "Mute #topic". Afterwards there is nothing left to read here, so the page closes. */
function HideRows({ rows, dismissWith, onHidden }: { rows: HideRow[]; dismissWith: (action: () => void) => void; onHidden?: () => void }) {
  return (
    <>
      {rows.map((row) => (
        <React.Fragment key={row.key}>
          <Pressable accessibilityRole="button" style={ov.row} onPress={() => { if (row.choose) row.choose(); else dismissWith(() => { void row.hide!(); onHidden?.(); }); }}>
            {row.key === 'hide-category' ? <EyeOff size={20} color={color.ink} /> : <BellOff size={20} color={color.ink} />}
            <Text style={ov.rowLabel}>{row.label}</Text>
          </Pressable>
          <View style={ov.divider} />
        </React.Fragment>
      ))}
    </>
  );
}

/** For its author only: `private` is what a moderator's decision writes, and nothing else (the server's lib/postRejection.ts). */
function TakenDownNote({ postId }: { postId: string }) {
  return (
    <View style={{ gap: space.xs, marginBottom: space.md }}>
      <Text style={{ ...t.body, color: color.ink }}>A moderator took this post down. Only you can see it.</Text>
      <Pressable accessibilityRole="link" style={ov.row} onPress={() => router.push(`/appeals?targetType=post&targetId=${postId}` as any)}>
        <Text style={ov.rowLabel}>Appeal this decision</Text>
      </Pressable>
    </View>
  );
}
