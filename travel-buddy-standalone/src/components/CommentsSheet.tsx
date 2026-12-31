/**
 * CommentsSheet — peek-to-full animated bottom sheet for post comments.
 *
 * Behaviour:
 *   • Opens at ~48 % screen height so the post stays visible above the sheet.
 *   • Scrolling down in the comment list smoothly expands the sheet to full-screen.
 *   • Scrolling back to the top collapses the sheet back to peek height.
 *   • Tapping the keyboard focuses the input and auto-expands to fill the
 *     space above the keyboard; dismissing the keyboard restores full height.
 *   • Tapping the backdrop or pressing X / back animates the sheet closed.
 *   • Pressing the handle bar collapses (if expanded) or closes (if at peek).
 *   • On tablets (width > 600) the sheet is centred with a 560 px max-width.
 *
 * All comment data logic, like/reply/delete/mention wiring, and CommentsSection
 * are completely preserved.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  Pressable,
  FlatList,
  StyleSheet,
  Keyboard,
  Platform,
  ActivityIndicator,
  Alert,
  TextInput,
  useWindowDimensions,
} from 'react-native';
import { Modal } from './ui/Modal.tsx';
import { notDone } from '../lib/notDone.ts';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useAnimatedScrollHandler,
  withSpring,
  withTiming,
  runOnJS,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowUp, MessageCircle, Trash2, WifiOff, X } from 'lucide-react-native';
import { StampIcon } from './stamps/StampIcon.tsx';
import { ReportSheet } from './ReportSheet.tsx';
import { blockUser } from '../services/blocks.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { forThisAccount } from '../services/forThisAccount.ts';
import { ProfilePreviewCard } from './ProfilePreviewCard.tsx'; import { avatarImageUri } from '../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { color, space, avatar } from '../theme/tokens.ts';
import { brand, corner } from '../theme/brand.ts';
import { boxShowsFocus, SHEET_PAD, SHEET_WIDTH, SheetButton, SheetHandle, SheetHeader, SheetMessage, SheetSkeleton, sheetLook } from './ui/SheetParts.tsx';
import { MentionInput, type MentionInputHandle } from './MentionInput.tsx';
import { MentionSuggestionList } from './MentionSuggestionList.tsx';
import type { AnyMentionSuggestion } from '../services/tagging.ts';
import {
  addComment,
  deleteComment,
  editComment,
  likeComment,
  unlikeComment,
  addReply,
  type EngagementComment,
  type EngagementReply,
} from '../services/postEngagement.ts';
import { RichText } from './RichText.tsx';
import { useSession } from '../context/SessionContext.tsx';
import { computeOptimisticLike } from '../lib/commentLikeLogic.ts';
import { createSubmitGuard } from '../lib/commentSubmitGuard.ts';
import { createLikeToggleGuard } from '../lib/likeToggleGuard.ts';
import { EngagementUserListSheet } from './EngagementUserListSheet.tsx';
import { primaryIdentityText } from '../lib/displayIdentity.ts';
import { AvatarImage } from './ui/DisplayMediaImage.tsx';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';
import { TranslationToggle } from './TranslationToggle.tsx';
import { useContentTranslation } from '../hooks/useContentTranslation.ts';
import { useInputAccountEpoch } from '../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { useCommentTyping } from '../hooks/useCommentTyping.ts';
import { useLiveComments, type CommentMutation } from '../hooks/useLiveComments.ts';
import { useScreenFocused } from '../hooks/useScreenFocused.ts';
import { useCommentDraft } from '../hooks/useCommentDraft.ts';
import { webState } from '../lib/spokenOnWeb.ts';

// ── Shared contexts ───────────────────────────────────────────────────────────

const AuthorPressCtx = React.createContext<(handle: string) => void>(() => {});
const CommentReportCtx = React.createContext<{ onReport: (authorId: string, authorName: string, commentId: string) => void }>({ onReport: () => {} });

/**
 * Controls the hitSlop of like buttons.
 * Default (8) in the modal where vertical space is tight.
 * CommentsSection (inline) overrides to 12 for thumb comfort.
 */
const LikeHitSlopCtx = React.createContext<number>(8);
const CommentMutationCtx = React.createContext<() => CommentMutation | null>(() => null);

// ── Animated FlatList ─────────────────────────────────────────────────────────

// Reanimated 4's createAnimatedComponent prop types no longer surface FlatList
// props (e.g. onScroll), so re-assert the component as a FlatList that accepts
// a Reanimated scroll handler on onScroll.
type AnimatedFlatListType = React.ComponentType<
  Omit<React.ComponentProps<typeof FlatList>, 'onScroll'> & {
    onScroll?: ReturnType<typeof useAnimatedScrollHandler>;
  }
>;
const AnimFlatList = Animated.createAnimatedComponent(
  FlatList,
) as unknown as AnimatedFlatListType;

// Shared spring config for peek ↔ full transitions
const SHEET_SPRING = { damping: 26, stiffness: 240, mass: 0.85 } as const;

// ── Prop types ────────────────────────────────────────────────────────────────

interface Props {
  visible: boolean;
  postId: string;
  onClose: () => void;
  onCountChange: (n: number) => void;
  /** Called once per comment or reply the server accepted (never on a refusal). */
  onCommentPosted?: () => void;
}

/** Faces: the person who writes, and the people who answer. */
const FACE = avatar.s44, REPLY_FACE = avatar.s32;

// ── Utility ───────────────────────────────────────────────────────────────────

function timeAgo(iso: string): string {
  const secs = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (secs < 60) return 'just now';
  const m = Math.floor(secs / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function CommentAvatar({ uri: rawUri, name, size = FACE }: { uri?: string | null; name: string; size?: number }) { const uri = avatarImageUri(rawUri); // PRIV-FIX-3: a commenter's avatar is Portava storage or initials
  // The same portrait as in every other list: a stored picture is asked for by its signed address, and one that is
  // missing or cannot be shown gives way to the initials.
  return <AvatarImage uri={uri} user={{ displayName: name.replace(/^@/, '') }} size={size} bg={brand.ink} thumbnailWidth={size * 3} />;
}

// ── ReplyThread ───────────────────────────────────────────────────────────────

interface ReplyThreadProps {
  replies: EngagementReply[];
  loaded: boolean;
  open: boolean;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  postId: string;
  onToggle: () => void;
  onDelete: (id: string) => void;
  onLikeChange: (id: string, likedByMe: boolean, likeCount: number) => void;
  onReplyEdit: (replyId: string, newBody: string, newUpdatedAt: string) => void;
}

function ReplyThread({ replies, loaded, open, loading, error, onRetry, postId, onToggle, onDelete, onLikeChange, onReplyEdit }: ReplyThreadProps) {
  // Once loaded, keep the toggle visible even when there are zero replies —
  // otherwise tapping "View replies" on a comment with no replies just makes
  // the row vanish with no feedback (looked like the tap did nothing).
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={!loaded || (!open && replies.length === 0) ? 'View replies' : open ? 'Hide replies' : `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`}
        accessibilityState={{ busy: Boolean(loading) }}
        style={({ pressed }) => [s.repliesToggle, pressed && s.pressed]} onPress={onToggle} hitSlop={6}>
          <View style={s.thread} />
          {loading ? (
            <ActivityIndicator size="small" color={brand.ink} />
          ) : (
            <Text style={s.repliesToggleText}>
              {!loaded || !open && replies.length === 0
                ? 'View replies'
                : open
                ? 'Hide replies'
                : `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`}
            </Text>
          )}
      </Pressable>

      {error && <Pressable style={[s.notice, s.repliesNotice]} onPress={onRetry} accessibilityRole="button" accessibilityLabel="Retry replies"><Text style={s.noticeText}>Replies could not refresh. Tap to retry.</Text></Pressable>}
      {open && (
        <View style={s.repliesContainer}>
          {replies.length > 0 ? (
            replies.map((r) => (
              <ReplyRow
                key={r.id}
                reply={r}
                postId={postId}
                onDelete={onDelete}
                onLikeChange={onLikeChange}
                onEdit={onReplyEdit}
              />
            ))
          ) : !loading && !error ? (
            <Text style={s.repliesEmptyText}>No replies yet.</Text>
          ) : null}
        </View>
      )}
    </View>
  );
}

// ── ReplyRow ──────────────────────────────────────────────────────────────────

function ReplyRow({
  reply,
  postId,
  onDelete,
  onLikeChange,
  onEdit,
}: {
  reply: EngagementReply;
  postId: string;
  onDelete: (id: string) => void;
  onLikeChange: (id: string, likedByMe: boolean, likeCount: number) => void;
  onEdit: (replyId: string, newBody: string, newUpdatedAt: string) => void;
}) {
  const [liking, setLiking] = useState(false);
  const { userId: currentUserId } = useSession();
  const onAuthorPress = React.useContext(AuthorPressCtx);
  const likeHitSlop = React.useContext(LikeHitSlopCtx);
  const beginMutation = React.useContext(CommentMutationCtx);
  const likedByMe = reply.likedByMe ?? false;
  const likeCount = reply.likeCount ?? 0;
  const likeGuardRef = useRef(createLikeToggleGuard());
  const [likerReplyId, setLikerReplyId] = useState<string | null>(null);
  const isOwner = !!currentUserId && currentUserId === reply.author.id;
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  const handleLike = useCallback(async () => {
    if (likeGuardRef.current.isToggling()) return;
    const mutation = beginMutation();
    if (!mutation) return;
    setLiking(true);
    const wasLiked = likedByMe;
    const prevCount = likeCount;
    const optimistic = computeOptimisticLike(wasLiked, prevCount);
    onLikeChange(reply.id, optimistic.likedByMe, optimistic.likeCount);
    try {
      await likeGuardRef.current.tryToggle(async () => {
        const result = wasLiked
          ? await unlikeComment(postId, reply.id)
          : await likeComment(postId, reply.id);
        if (!mutation.isCurrent()) return;
        if (result) onLikeChange(reply.id, result.likedByMe, result.likeCount);
        else { onLikeChange(reply.id, wasLiked, prevCount); notDone(wasLiked ? 'take back your like' : 'like this comment'); }
      });
    } finally {
      if (mutation.isCurrent()) setLiking(false);
      mutation.finish();
    }
  }, [likedByMe, likeCount, reply.id, postId, onLikeChange, beginMutation]);

  const handleEditSave = useCallback(async () => {
    if (editSaving || !editText.trim()) return;
    const mutation = beginMutation();
    if (!mutation) return;
    setEditSaving(true);
    try {
      const result = await editComment(postId, reply.id, editText);
      if (!mutation.isCurrent()) return;
      if (result) {
        setIsEditing(false);
        onEdit(reply.id, result.body, result.updatedAt);
      } else {
        Alert.alert('There was a problem', 'Could not save changes. Please try again.');
      }
    } finally {
      if (mutation.isCurrent()) setEditSaving(false);
      mutation.finish();
    }
  }, [editSaving, editText, postId, reply.id, onEdit, beginMutation]);

  const isEdited = !!(reply.updatedAt && reply.updatedAt !== reply.createdAt);
  // Names say which reply an icon acts on, using only the identity the row shows.
  const whose = isOwner ? 'your reply' : `${primaryIdentityText({ name: reply.author.name, handle: reply.author.handle })}'s reply`;

  return (
    <>
      <View style={s.replyRow}>
        <CommentAvatar uri={reply.author.avatarUrl} name={primaryIdentityText({ name: reply.author.name, handle: reply.author.handle })} size={REPLY_FACE} />
        <View style={s.commentBody}>
          <View style={s.commentMeta}>
            <Pressable accessibilityRole="button" onPress={() => onAuthorPress(reply.author.handle)} hitSlop={4}>
              <Text style={s.commentAuthor}>{primaryIdentityText({ name: reply.author.name, handle: reply.author.handle })}</Text>
            </Pressable>
            <Text style={s.commentTime}>{timeAgo(reply.createdAt)}</Text>
            {isEdited && <Text testID={`reply-edited-label-${reply.id}`} style={s.editedLabel}>Edited</Text>}
          </View>
          {isEditing ? (
            <View style={s.inlineEditWrap}>
              <TextInput
                accessibilityLabel="Edit reply" testID={`reply-edit-input-${reply.id}`}
                style={s.inlineEditInput}
                value={editText}
                onChangeText={setEditText}
                multiline
                maxLength={1000}
                autoFocus
                textAlignVertical="top"
              />
              <View style={s.inlineEditActions}>
                <SheetButton
                  small label="Save" testID={`reply-save-btn-${reply.id}`}
                  onPress={handleEditSave} busy={editSaving} disabled={editSaving || !editText.trim()}
                />
                <SheetButton small tone="quiet" label="Cancel" onPress={() => setIsEditing(false)} />
              </View>
            </View>
          ) : (
            <RichText
              content={reply.body}
              tags={reply.tags}
              hashtagUsages={reply.hashtagUsages}
              currentUserId={currentUserId ?? undefined}
              style={s.commentText} mentionColor={color.signalStrong}
            />
          )}
          <View style={s.commentActions}>
            <View style={s.commentInlineButtons}>
              {isOwner && !isEditing && (
                <Pressable
                  testID={`reply-edit-btn-${reply.id}`}
                  hitSlop={8}
                  onPress={() => { setEditText(reply.body); setIsEditing(true); }}
                  style={({ pressed }) => [s.replyBtn, pressed && s.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="Edit your reply"
                >
                  <Text style={s.replyBtnText}>Edit</Text>
                </Pressable>
              )}
            </View>
            {reply.canDelete && (
              <Pressable
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Delete ${whose}`}
                onPress={() =>
                  Alert.alert('Delete reply?', 'This cannot be undone.', [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Delete', style: 'destructive', onPress: () => onDelete(reply.id) },
                  ])
                }
                style={({ pressed }) => [s.likeBtn, pressed && s.pressed]}
              >
                <Trash2 size={18} color={brand.secondary} strokeWidth={2.1} />
              </Pressable>
            )}
            <Pressable hitSlop={likeHitSlop} onPress={handleLike} disabled={liking} style={({ pressed }) => [s.likeBtn, pressed && s.pressed]}
              accessibilityRole="button" accessibilityLabel={`Like ${whose}`} accessibilityState={{ selected: likedByMe, busy: liking }} {...webState({ selected: likedByMe, busy: liking })}>
              <StampIcon size={21} active={likedByMe} color={likedByMe ? brand.orange : brand.secondary} />
            </Pressable>
            {likeCount > 0 && (
              <Pressable accessibilityRole="button" accessibilityLabel={`${likeCount} ${likeCount === 1 ? 'like' : 'likes'}`} onPress={() => setLikerReplyId(reply.id)} hitSlop={LIKES_SLOP} style={s.likeCountBtn}>
                <Text style={[s.likeCount, likedByMe && s.likeCountActive]}>{likeCount}</Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>
      {likerReplyId !== null && (
        <EngagementUserListSheet
          visible
          targetType="comment_like"
          targetId={likerReplyId}
          title="Liked by"
          initialTotal={likeCount}
          onClose={() => setLikerReplyId(null)}
        />
      )}
    </>
  );
}

// ── CommentItem ───────────────────────────────────────────────────────────────

function CommentItem({
  comment,
  postId,
  replies,
  repliesLoaded,
  repliesOpen,
  repliesLoading,
  repliesError,
  onDelete,
  onLikeChange,
  onReply,
  onLoadReplies,
  onToggleReplies,
  onReplyDelete,
  onReplyLikeChange,
  onEdit,
  onReplyEdit,
}: {
  comment: EngagementComment;
  postId: string;
  replies: EngagementReply[];
  repliesLoaded: boolean;
  repliesOpen: boolean;
  repliesLoading: boolean;
  repliesError: boolean;
  onDelete: (id: string) => void;
  onLikeChange: (id: string, likedByMe: boolean, likeCount: number) => void;
  onReply: (commentId: string, authorName: string) => void;
  onLoadReplies: (commentId: string) => void;
  onToggleReplies: (commentId: string) => void;
  onReplyDelete: (commentId: string, replyId: string) => void;
  onReplyLikeChange: (commentId: string, replyId: string, likedByMe: boolean, likeCount: number) => void;
  onEdit: (commentId: string, newBody: string, newUpdatedAt: string) => void;
  onReplyEdit: (commentId: string, replyId: string, newBody: string, newUpdatedAt: string) => void;
  onReport?: (authorId: string, authorName: string, commentId: string) => void;
}) {
  const [liking, setLiking] = useState(false);
  const { userId: currentUserId } = useSession();
  const onAuthorPress = React.useContext(AuthorPressCtx);
  const likeHitSlop = React.useContext(LikeHitSlopCtx);
  const beginMutation = React.useContext(CommentMutationCtx);
  const { onReport: reportComment } = React.useContext(CommentReportCtx);
  const likedByMe = comment.likedByMe ?? false;
  const likeCount = comment.likeCount ?? 0;
  const likeGuardRef = useRef(createLikeToggleGuard());
  const [likerCommentId, setLikerCommentId] = useState<string | null>(null);
  const isOwner = !!currentUserId && currentUserId === comment.author.id;
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  const commentTx = useContentTranslation({
    entityType: 'comment',
    entityId: comment.id,
    originalLanguage: comment.originalLanguage,
    sourceRevision: JSON.stringify([comment.updatedAt, comment.body]),
  });

  function handleLongPress() {
    if (isOwner) return;
    const authorName = primaryIdentityText({ name: comment.author.name, handle: comment.author.handle });
    Alert.alert('Comment options', undefined, [
      { text: 'Report', onPress: forThisAccount(() => reportComment(comment.author.id, authorName, comment.id)) },
      {
        text: 'Block author', style: 'destructive',
        onPress: forThisAccount(() => Alert.alert(
          `Block ${authorName}?`,
          "They won't be able to see your content.",
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Block', style: 'destructive', onPress: forThisAccount(() => blockUser(comment.author.id).catch(() => null).then((res) => { if (!res?.ok) Alert.alert('Could not block', errorCopy(res?.error, 'Nothing was changed. Please try again.')); })) }, // a block that failed must not look like one
          ],
        )),
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  const handleLike = useCallback(async () => {
    if (likeGuardRef.current.isToggling()) return;
    const mutation = beginMutation();
    if (!mutation) return;
    setLiking(true);
    const wasLiked = likedByMe;
    const prevCount = likeCount;
    const optimistic = computeOptimisticLike(wasLiked, prevCount);
    onLikeChange(comment.id, optimistic.likedByMe, optimistic.likeCount);
    try {
      await likeGuardRef.current.tryToggle(async () => {
        const result = wasLiked
          ? await unlikeComment(postId, comment.id)
          : await likeComment(postId, comment.id);
        if (!mutation.isCurrent()) return;
        if (result) onLikeChange(comment.id, result.likedByMe, result.likeCount);
        else { onLikeChange(comment.id, wasLiked, prevCount); notDone(wasLiked ? 'take back your like' : 'like this comment'); }
      });
    } finally {
      if (mutation.isCurrent()) setLiking(false);
      mutation.finish();
    }
  }, [likedByMe, likeCount, comment.id, postId, onLikeChange, beginMutation]);

  const handleToggle = useCallback(() => {
    if (!repliesLoaded) {
      onLoadReplies(comment.id);
    } else {
      onToggleReplies(comment.id);
    }
  }, [repliesLoaded, comment.id, onLoadReplies, onToggleReplies]);

  const handleEditSave = useCallback(async () => {
    if (editSaving || !editText.trim()) return;
    const mutation = beginMutation();
    if (!mutation) return;
    setEditSaving(true);
    try {
      const result = await editComment(postId, comment.id, editText);
      if (!mutation.isCurrent()) return;
      if (result) {
        setIsEditing(false);
        onEdit(comment.id, result.body, result.updatedAt);
      } else {
        Alert.alert('There was a problem', 'Could not save changes. Please try again.');
      }
    } finally {
      if (mutation.isCurrent()) setEditSaving(false);
      mutation.finish();
    }
  }, [editSaving, editText, postId, comment.id, onEdit, beginMutation]);

  const isEdited = !!(comment.updatedAt && comment.updatedAt !== comment.createdAt);
  // Names say which comment an icon acts on, using only the identity the row shows.
  const whose = isOwner ? 'your comment' : `${primaryIdentityText({ name: comment.author.name, handle: comment.author.handle })}'s comment`;

  return (
    <View>
      <Pressable
        onLongPress={isOwner ? undefined : handleLongPress}
        delayLongPress={400}
        accessible={false}
      >
        <View style={s.commentRow}>
          <CommentAvatar uri={comment.author.avatarUrl} name={primaryIdentityText({ name: comment.author.name, handle: comment.author.handle })} />
          <View style={s.commentBody}>
            <View style={s.commentMeta}>
              <Pressable accessibilityRole="button" onPress={() => onAuthorPress(comment.author.handle)} hitSlop={4} style={s.commentAuthorRow}>
                <Text style={s.commentAuthor}>{primaryIdentityText({ name: comment.author.name, handle: comment.author.handle })}</Text>
                {comment.author.verified ? <VerifiedStamp size="sm" /> : null}
              </Pressable>
              <Text style={s.commentTime}>{timeAgo(comment.createdAt)}</Text>
              {isEdited && <Text testID={`comment-edited-label-${comment.id}`} style={s.editedLabel}>Edited</Text>}
            </View>
            {isEditing ? (
              <View style={s.inlineEditWrap}>
                <TextInput
                  accessibilityLabel="Edit comment" testID={`comment-edit-input-${comment.id}`}
                  style={s.inlineEditInput}
                  value={editText}
                  onChangeText={setEditText}
                  multiline
                  maxLength={1000}
                  autoFocus
                  textAlignVertical="top"
                />
                <View style={s.inlineEditActions}>
                  <SheetButton
                    small label="Save" testID={`comment-save-btn-${comment.id}`}
                    onPress={handleEditSave} busy={editSaving} disabled={editSaving || !editText.trim()}
                  />
                  <SheetButton small tone="quiet" label="Cancel" onPress={() => setIsEditing(false)} />
                </View>
              </View>
            ) : (
              <>
                <RichText
                  content={commentTx.translated && commentTx.translatedFields.body ? commentTx.translatedFields.body : comment.body}
                  tags={comment.tags}
                  hashtagUsages={comment.hashtagUsages}
                  currentUserId={currentUserId ?? undefined}
                  style={s.commentText} mentionColor={color.signalStrong}
                />
                <TranslationToggle tx={commentTx} />
              </>
            )}
            <View style={s.commentActions}>
              <View style={s.commentInlineButtons}>
                {!isEditing && (
                  <Pressable accessibilityRole="button" hitSlop={8} onPress={() => onReply(comment.id, primaryIdentityText({ name: comment.author.name, handle: comment.author.handle }))} style={({ pressed }) => [s.replyBtn, pressed && s.pressed]}>
                    <Text style={s.replyBtnText}>Reply</Text>
                  </Pressable>
                )}
                {isOwner && !isEditing && (
                  <Pressable accessibilityRole="button" testID={`comment-edit-btn-${comment.id}`} hitSlop={8} onPress={() => { setEditText(comment.body); setIsEditing(true); }} style={({ pressed }) => [s.replyBtn, pressed && s.pressed]}>
                    <Text style={s.replyBtnText}>Edit</Text>
                  </Pressable>
                )}
              </View>
              {comment.canDelete && (
                <Pressable
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`Delete ${whose}`}
                  onPress={() =>
                    Alert.alert('Delete comment?', 'This cannot be undone.', [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Delete', style: 'destructive', onPress: () => onDelete(comment.id) },
                    ])
                  }
                  style={({ pressed }) => [s.likeBtn, pressed && s.pressed]}
                >
                  <Trash2 size={18} color={brand.secondary} strokeWidth={2.1} />
                </Pressable>
              )}
              <Pressable hitSlop={likeHitSlop} onPress={handleLike} disabled={liking} style={({ pressed }) => [s.likeBtn, pressed && s.pressed]}
                accessibilityRole="button" accessibilityLabel={`Like ${whose}`} accessibilityState={{ selected: likedByMe, busy: liking }} {...webState({ selected: likedByMe, busy: liking })}>
                <StampIcon size={22} active={likedByMe} color={likedByMe ? brand.orange : brand.secondary} />
              </Pressable>
              {likeCount > 0 && (
                <Pressable accessibilityRole="button" accessibilityLabel={`${likeCount} ${likeCount === 1 ? 'like' : 'likes'}`} onPress={() => setLikerCommentId(comment.id)} hitSlop={LIKES_SLOP} style={s.likeCountBtn}>
                  <Text style={[s.likeCount, likedByMe && s.likeCountActive]}>{likeCount}</Text>
                </Pressable>
              )}
            </View>
          </View>
        </View>
      </Pressable>

      <ReplyThread
        replies={replies}
        loaded={repliesLoaded}
        open={repliesOpen}
        loading={repliesLoading}
        error={repliesError}
        onRetry={() => onLoadReplies(comment.id)}
        postId={postId}
        onToggle={handleToggle}
        onDelete={(replyId) => onReplyDelete(comment.id, replyId)}
        onLikeChange={(replyId, liked, count) => onReplyLikeChange(comment.id, replyId, liked, count)}
        onReplyEdit={(replyId, newBody, newUpdatedAt) => onReplyEdit(comment.id, replyId, newBody, newUpdatedAt)}
      />
      {likerCommentId !== null && (
        <EngagementUserListSheet
          visible
          targetType="comment_like"
          targetId={likerCommentId}
          title="Liked by"
          initialTotal={likeCount}
          onClose={() => setLikerCommentId(null)}
        />
      )}
    </View>
  );
}

// ── What both show: the notices, the composer ─────────────────────────────────

/** Above the comments: they could not refresh, or somebody wrote meanwhile. */
function CommentNotices({ failed, onRetry, newCount, onSeen, inset }: { failed: boolean; onRetry: () => void; newCount: number; onSeen: () => void; inset: number }) {
  return (
    <>
      {failed && <Pressable style={[s.notice, { marginHorizontal: inset }]} onPress={onRetry} accessibilityRole="button" accessibilityLabel="Retry comments"><Text style={s.noticeText}>Comments could not refresh. Tap to retry.</Text></Pressable>}
      {newCount > 0 && <Pressable style={[s.notice, s.noticeNew, { marginHorizontal: inset }]} onPress={onSeen} accessibilityRole="button" accessibilityLabel="Dismiss new comment notice" accessibilityValue={{ text: `${newCount} new ${newCount === 1 ? 'comment' : 'comments'}` }}><Text accessibilityLiveRegion="polite" style={s.noticeText}>{newCount} new {newCount === 1 ? 'comment' : 'comments'}</Text></Pressable>}
    </>
  );
}

function NoComments({ failed }: { failed: boolean }) {
  return <SheetMessage icon={failed ? WifiOff : MessageCircle} failed={failed} title={failed ? 'Comments are unavailable right now.' : 'No comments yet. Start the conversation.'} />;
}

interface ComposerProps {
  inputRef: React.RefObject<MentionInputHandle | null>;
  /** The room on both sides: none on a page that has its own. */
  inset: number;
  /** Under the box, above the home bar. */
  foot: number;
  disabled: boolean;
  text: string;
  onChangeText: (text: string) => void;
  replyingTo: { authorName: string } | null;
  onCancelReply: () => void;
  suggestions: AnyMentionSuggestion[];
  suggesting: boolean;
  suggestionsVisible: boolean;
  onSuggestionsChange: (items: AnyMentionSuggestion[], isLoading: boolean, trigger: unknown) => void;
  draftError: string | null | undefined;
  draftReady: boolean;
  onDiscard: () => void;
  typingCount: number;
  submitting: boolean;
  onSubmit: () => void;
  onFocus?: () => void;
}

function Composer({
  inputRef, inset, foot, disabled, text, onChangeText, replyingTo, onCancelReply, suggestions, suggesting, suggestionsVisible,
  onSuggestionsChange, draftError, draftReady, onDiscard, typingCount, submitting, onSubmit, onFocus,
}: ComposerProps) {
  const room = { paddingHorizontal: inset };
  const written = !!text.trim();
  const [focused, setFocused] = useState(false);
  return (
    <>
      {disabled && (
        <View style={[s.disabledBanner, { marginHorizontal: inset }]}>
          <Text style={s.disabledText}>Comments have been turned off.</Text>
        </View>
      )}

      {replyingTo && (
        <View style={[s.replyContext, room]}>
          <Text style={s.replyContextText} numberOfLines={1}>
            Replying to {replyingTo.authorName}
          </Text>
          <Pressable style={({ pressed }) => [s.replyCancel, pressed && s.pressed]} onPress={onCancelReply} hitSlop={8} accessibilityRole="button" accessibilityLabel="Cancel reply">
            <X size={17} color={brand.ink} strokeWidth={2.4} />
          </Pressable>
        </View>
      )}

      {/* Mention suggestions, above the box. */}
      <MentionSuggestionList
        suggestions={suggestions}
        loading={suggesting}
        visible={suggestionsVisible}
        onSelect={(sg) => inputRef.current?.insertTag(sg)}
      />

      {draftError && <Text accessibilityRole="alert" style={[s.draftError, room]}>{draftError}</Text>}
      {typingCount > 0 && <Text accessibilityLiveRegion="polite" style={[s.typing, room]}>{typingCount === 1 ? 'Someone is typing…' : `${typingCount} people are typing…`}</Text>}
      {!disabled && (
        <View style={[s.inputRow, room, { paddingBottom: draftReady && written ? 0 : foot }]}>
          <View style={[s.box, focused && s.boxOn]}>
            <View style={s.boxInput}>
              <MentionInput
                ref={inputRef}
                style={s.input}
                value={text}
                onChangeText={onChangeText}
                placeholder={replyingTo ? `Reply to ${replyingTo.authorName}…` : 'Add a comment…'}
                placeholderTextColor={brand.secondary}
                multiline
                maxLength={1000}
                returnKeyType="default"
                blurOnSubmit={false}
                surface="comment"
                onFocus={() => { setFocused(true); onFocus?.(); }}
                onBlur={() => setFocused(false)}
                onSuggestionsChange={onSuggestionsChange}
              />
            </View>
            <Pressable
              style={({ pressed }) => [s.sendBtn, (!written || submitting) && s.sendBtnDisabled, pressed && s.pressed]}
              accessibilityRole="button" accessibilityLabel={replyingTo ? 'Send reply' : 'Send comment'}
              accessibilityState={{ busy: submitting }}
              onPress={onSubmit}
              disabled={!draftReady || !written || submitting}
              hitSlop={6}
            >
              {submitting ? (
                <ActivityIndicator size="small" color={brand.ink} />
              ) : (
                <ArrowUp size={22} color={written ? brand.ink : brand.secondary} strokeWidth={2.6} />
              )}
            </Pressable>
          </View>
        </View>
      )}
      {draftReady && written && (
        <Pressable style={({ pressed }) => [s.discard, { marginHorizontal: inset, marginBottom: Math.max(0, foot - 10) }, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel="Discard comment draft" disabled={submitting} onPress={onDiscard}>
          <Text style={s.discardText}>Discard draft</Text>
        </Pressable>
      )}
    </>
  );
}

// ── CommentsSection — inline embed (post detail screen) ───────────────────────

interface SectionProps {
  postId: string;
  onCountChange: (n: number) => void;
  /** Called when the comment input receives focus. Use to scroll it into view. */
  onInputFocus?: () => void;
}

export function CommentsSection(props: SectionProps) {
  const { userId } = useSession();
  const epoch = useInputAccountEpoch();
  return <CommentsSectionContent key={`${props.postId}:${userId}:${epoch}`} {...props} />;
}
function CommentsSectionContent({ postId, onCountChange, onInputFocus }: SectionProps) {
  const screenFocused = useScreenFocused();
  const { comments, setComments, loading, error: commentsFailed, newCount, clearNewCount, load,
    repliesMap, setRepliesMap, repliesLoaded, setRepliesLoaded, repliesOpen, setRepliesOpen,
    repliesLoading, repliesErrors, loadReplies: handleLoadReplies, beginMutation,
  } = useLiveComments(postId, screenFocused, onCountChange);
  const [commentsDisabled, setCommentsDisabled] = useState(false);
  const { text, setText, replyingTo, setReplyingTo, finishSubmission, discard, draftError, draftReady } = useCommentDraft(postId, screenFocused, 'comment_inline');
  const [submitting, setSubmitting] = useState(false);
  const mentionRef = useRef<MentionInputHandle>(null);
  const [mentionSuggestions, setMentionSuggestions] = useState<AnyMentionSuggestion[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionVisible, setMentionVisible] = useState(false);


  const [previewHandle, setPreviewHandle] = useState<string | null>(null);
  const submitGuardRef = useRef(createSubmitGuard());
  const [reportTarget, setReportTarget] = useState<{ subjectId: string; authorId: string; authorName: string } | null>(null);

  const handleToggleReplies = useCallback((commentId: string) => {
    setRepliesOpen((prev) => {
      const s = new Set(prev);
      if (s.has(commentId)) s.delete(commentId);
      else s.add(commentId);
      return s;
    });
  }, [setRepliesOpen]);

  const handleReplyDelete = useCallback(async (commentId: string, replyId: string) => {
    const mutation = beginMutation();
    if (!mutation) return;
    try {
      const result = await deleteComment(postId, replyId);
      if (!mutation.isCurrent()) return;
      if (result) setRepliesMap(prev => ({...prev, [commentId]: (prev[commentId] ?? []).filter(row => row.id !== replyId)}));
      else Alert.alert('There was a problem', 'Could not delete reply. Please try again.');
    } finally { mutation.finish(); }
  }, [postId, beginMutation, setRepliesMap]);

  const handleReplyLikeChange = useCallback(
    (commentId: string, replyId: string, likedByMe: boolean, likeCount: number) => {
      setRepliesMap((prev) => ({
        ...prev,
        [commentId]: (prev[commentId] ?? []).map((r) =>
          r.id === replyId ? { ...r, likedByMe, likeCount } : r,
        ),
      }));
    },
    [setRepliesMap],
  );

  const handleReply = useCallback((commentId: string, authorName: string) => {
    setReplyingTo({ id: commentId, authorName });
  }, []);

  const handleSubmit = useCallback(async () => {
    const trimmed = text.trim();
    if (trimmed.length > 1000) {
      Alert.alert('Too long', 'Comments must be 1000 characters or fewer.');
      return;
    }
    if (!draftReady || !trimmed || submitGuardRef.current.isSubmitting()) return;
    const mutation = beginMutation();
    if (!mutation) return;
    setSubmitting(true);
    try {
      await submitGuardRef.current.trySubmit(text, async (t) => {
        if (replyingTo) {
          const result = await addReply(postId, replyingTo.id, t);
          if (!mutation.isCurrent()) return;
          if (result && 'reply' in result) {
            finishSubmission({ text, replyingTo });
            const parentId = replyingTo.id;

            setRepliesMap((prev) => ({
              ...prev,
              [parentId]: [...(prev[parentId] ?? []), result.reply],
            }));
            setRepliesLoaded((prev) => new Set(prev).add(parentId));
            setRepliesOpen((prev) => new Set(prev).add(parentId));
          } else if (result && 'error' in result) {
            if (result.error === 'comments_disabled') {
              setCommentsDisabled(true);
              Alert.alert('Comments disabled', 'The author has turned off comments on this post.');
            } else {
              Alert.alert('Comments limited', 'Only certain people can comment on this post.');
            }
          } else {
            Alert.alert('Could not post reply', 'Please try again.');
          }
        } else {
          const result = await addComment(postId, t);
          if (!mutation.isCurrent()) return;
          if (result && 'comment' in result) {
            finishSubmission({ text, replyingTo });
            setComments((prev) => [...prev, result.comment]);
            onCountChange(result.commentCount);
          } else if (result && 'error' in result) {
            if (result.error === 'comments_disabled') {
              setCommentsDisabled(true);
              Alert.alert('Comments disabled', 'The author has turned off comments on this post.');
            } else {
              Alert.alert('Comments limited', 'Only certain people can comment on this post.');
            }
          } else {
            Alert.alert('Could not post comment', 'Please try again.');
          }
        }
      });
    } finally {
      if (mutation.isCurrent()) setSubmitting(false);
      mutation.finish();
    }
  }, [beginMutation, setComments, setRepliesMap, setRepliesLoaded, setRepliesOpen, text, postId, replyingTo, onCountChange, finishSubmission, draftReady]);

  const handleDelete = useCallback(
    async (commentId: string) => {
      const mutation = beginMutation();
      if (!mutation) return;
      try {
        const result = await deleteComment(postId, commentId);
        if (mutation.isCurrent() && result) {
          setComments((prev) => prev.filter((c) => c.id !== commentId));
          onCountChange(result.commentCount);
        } else if (mutation.isCurrent()) notDone('delete this comment');
      } finally { mutation.finish(); }
    },
    [postId, onCountChange, beginMutation, setComments],
  );

  const handleLikeChange = useCallback(
    (id: string, likedByMe: boolean, likeCount: number) => {
      setComments((prev) =>
        prev.map((c) => (c.id === id ? { ...c, likedByMe, likeCount } : c)),
      );
    },
    [setComments],
  );

  const handleCommentEdit = useCallback(
    (commentId: string, newBody: string, newUpdatedAt: string) => {
      setComments((prev) =>
        prev.map((c) => c.id === commentId ? { ...c, body: newBody, updatedAt: newUpdatedAt } : c),
      );
    },
    [setComments],
  );

  const handleReplyEdit = useCallback(
    (commentId: string, replyId: string, newBody: string, newUpdatedAt: string) => {
      setRepliesMap((prev) => ({
        ...prev,
        [commentId]: (prev[commentId] ?? []).map((r) =>
          r.id === replyId ? { ...r, body: newBody, updatedAt: newUpdatedAt } : r,
        ),
      }));
    },
    [setRepliesMap],
  );

  const typingCount = useCommentTyping(postId, screenFocused && !commentsDisabled, text);
  useEffect(() => {
    if (screenFocused) return;
    // Reset this hidden composer once per navigation transition, never during an active refresh.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSubmitting(false); setCommentsDisabled(false);
    setMentionSuggestions([]); setMentionVisible(false); setMentionLoading(false);
    setPreviewHandle(null); setReportTarget(null);
    submitGuardRef.current = createSubmitGuard();
  }, [screenFocused]);

  return (
    <CommentMutationCtx.Provider value={beginMutation}>
    <LikeHitSlopCtx.Provider value={12}>
      <AuthorPressCtx.Provider value={setPreviewHandle}>
        <CommentReportCtx.Provider value={{ onReport: (authorId, authorName, commentId) => setReportTarget({ subjectId: commentId, authorId, authorName }) }}>
        <Pressable onPress={() => Keyboard.dismiss()} accessible={false}>
          <View style={sec.wrap}>
            <CommentNotices inset={0} failed={commentsFailed} onRetry={load} newCount={newCount} onSeen={clearNewCount} />
            {loading ? (
              <View style={sec.bleed}><SheetSkeleton rows={3} face={FACE} label="Loading comments" /></View>
            ) : comments.length === 0 ? (
              <View style={sec.bleed}><NoComments failed={commentsFailed} /></View>
            ) : (
              <View style={sec.list}>
                {comments.map((item) => (
                  <CommentItem
                    key={item.id}
                    comment={item}
                    postId={postId}
                    replies={repliesMap[item.id] ?? []}
                    repliesLoaded={repliesLoaded.has(item.id)}
                    repliesOpen={repliesOpen.has(item.id)}
                    repliesLoading={repliesLoading.has(item.id)}
                    repliesError={repliesErrors.has(item.id)}
                    onDelete={handleDelete}
                    onLikeChange={handleLikeChange}
                    onReply={handleReply}
                    onLoadReplies={handleLoadReplies}
                    onToggleReplies={handleToggleReplies}
                    onReplyDelete={handleReplyDelete}
                    onReplyLikeChange={handleReplyLikeChange}
                    onEdit={handleCommentEdit}
                    onReplyEdit={handleReplyEdit}
                  />
                ))}
              </View>
            )}

            <Composer
              inputRef={mentionRef}
              inset={0} foot={0}
              disabled={commentsDisabled}
              text={text} onChangeText={setText}
              replyingTo={replyingTo} onCancelReply={() => setReplyingTo(null)}
              suggestions={mentionSuggestions} suggesting={mentionLoading} suggestionsVisible={mentionVisible}
              onSuggestionsChange={(items, isLoading, trigger) => {
                setMentionSuggestions(items);
                setMentionLoading(isLoading);
                setMentionVisible(!!trigger && (items.length > 0 || isLoading));
              }}
              draftError={draftError} draftReady={draftReady} onDiscard={() => void discard()}
              typingCount={typingCount}
              submitting={submitting} onSubmit={handleSubmit}
              onFocus={onInputFocus}
            />
          </View>
        </Pressable>

        <ProfilePreviewCard
          username={previewHandle}
          visible={previewHandle !== null}
          onClose={() => setPreviewHandle(null)}
        />

        {reportTarget && (
          <ReportSheet
            visible
            onClose={() => setReportTarget(null)}
            subjectType="comment"
            subjectId={reportTarget.subjectId}
            subjectUserId={reportTarget.authorId}
          />
        )}
        </CommentReportCtx.Provider>
      </AuthorPressCtx.Provider>
    </LikeHitSlopCtx.Provider>
    </CommentMutationCtx.Provider>
  );
}

// ── CommentsSheet — peek-to-full animated bottom sheet ────────────────────────

export function CommentsSheet(props: Props) {
  const { userId } = useSession();
  const epoch = useInputAccountEpoch();
  return <CommentsSheetContent key={`${props.postId}:${userId}:${epoch}`} {...props} />;
}
function CommentsSheetContent({ visible, postId, onClose, onCountChange, onCommentPosted }: Props) {
  const { height: SCREEN_H, width: SCREEN_W } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  // Height breakpoints — recomputed on rotation/resize
  const PEEK_H = Math.round(SCREEN_H * 0.48);
  const FULL_H = SCREEN_H - Math.max(insets.top, 20);
  const isWide = SCREEN_W > 600;

  // ── Reanimated shared values ────────────────────────────────────────────────
  const sheetH = useSharedValue(0);
  const backdropAlpha = useSharedValue(0);
  const kbOffset = useSharedValue(0);    // lifts sheet above keyboard
  const expanded = useSharedValue(false);

  // Sync height breakpoints into shared values for the scroll worklet
  const peekHSv = useSharedValue(PEEK_H);
  const fullHSv = useSharedValue(FULL_H);
  useEffect(() => { peekHSv.value = PEEK_H; }, [PEEK_H]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { fullHSv.value = FULL_H; }, [FULL_H]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Mount flag — lets us animate out before unmounting the Modal ────────────
  const [mounted, setMounted] = useState(false);
  const isClosingRef = useRef(false);
  const [closing, setClosing] = useState(false);

  // ── Comment data state ──────────────────────────────────────────────────────
  const screenFocused = useScreenFocused();
  const { comments, setComments, loading, error: commentsFailed, newCount, clearNewCount, load,
    repliesMap, setRepliesMap, repliesLoaded, setRepliesLoaded, repliesOpen, setRepliesOpen,
    repliesLoading, repliesErrors, loadReplies: handleLoadReplies, beginMutation,
  } = useLiveComments(postId, visible && screenFocused && !closing, onCountChange);
  const [commentsDisabled, setCommentsDisabled] = useState(false);
  const { text, setText, replyingTo, setReplyingTo, finishSubmission, discard, draftError, draftReady } = useCommentDraft(postId, visible && screenFocused && !closing, 'comment_sheet');
  const [submitting, setSubmitting] = useState(false);
  const mentionRef = useRef<MentionInputHandle>(null);
  const [mentionSuggestions, setMentionSuggestions] = useState<AnyMentionSuggestion[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionVisible, setMentionVisible] = useState(false);
  const [previewHandle, setPreviewHandle] = useState<string | null>(null);
  const submitGuardRef = useRef(createSubmitGuard());
  const [reportTarget, setReportTarget] = useState<{ subjectId: string; authorId: string; authorName: string } | null>(null);

  // ── Open: visible → mount → animate in ─────────────────────────────────────
  useEffect(() => {
    if (visible && !mounted) {
      isClosingRef.current = false;
      setClosing(false);
      setMounted(true);
    }
  }, [visible, mounted]);

  useEffect(() => {
    if (!mounted) return;
    // Reset per-session state
    expanded.value = false;
    kbOffset.value = 0;
    sheetH.value = 0;
    backdropAlpha.value = 0;
    setCommentsDisabled(false);
    // Live comments load when the sheet becomes visible.
    // Slide up from bottom
    sheetH.value = withSpring(PEEK_H, SHEET_SPRING);
    backdropAlpha.value = withTiming(1, { duration: 280 });
  // PEEK_H is stable at mount time; intentionally excluded from deps
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted]);

  // ── Close: animate out → unmount ────────────────────────────────────────────
  const doClose = useCallback(() => {
    if (isClosingRef.current) return;
    isClosingRef.current = true;
    setClosing(true);
    Keyboard.dismiss();
    kbOffset.value = withTiming(0, { duration: 160 });
    backdropAlpha.value = withTiming(0, { duration: 220 });
    // One step: a sheet gone while still asked for would come up once more.
    const gone = () => { setMounted(false); onClose(); };
    sheetH.value = withTiming(0, { duration: 240 }, () => { runOnJS(gone)(); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose]);

  // Stable ref so effects always call the latest doClose without re-subscribing
  const doCloseRef = useRef(doClose);
  useEffect(() => { doCloseRef.current = doClose; }, [doClose]);

  // Sync: if parent sets visible=false externally (e.g. navigating away), or a name or link in the
  // comments opened another page, which would stay hidden behind this sheet
  useEffect(() => {
    if ((!visible || !screenFocused) && mounted && !isClosingRef.current) {
      doCloseRef.current();
    }
  }, [visible, screenFocused, mounted]);

  // ── Keyboard: lift sheet + fill available space while typing ────────────────
  useEffect(() => {
    if (!mounted) return;
    const showEvt = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvt = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const onKbShow = Keyboard.addListener(showEvt, (e) => {
      const kb = e.endCoordinates.height;
      const dur = Platform.OS === 'ios' ? Math.min(e.duration ?? 250, 300) : 200;
      kbOffset.value = withTiming(kb, { duration: dur });
      // Shrink height so the sheet fits between status bar and keyboard
      sheetH.value = withTiming(SCREEN_H - Math.max(insets.top, 20) - kb, { duration: dur });
      expanded.value = true;
    });

    const onKbHide = Keyboard.addListener(hideEvt, (e) => {
      const dur = Platform.OS === 'ios' ? Math.min(e.duration ?? 250, 300) : 200;
      kbOffset.value = withTiming(0, { duration: dur });
      // Restore full-screen height so the list fills the space again
      sheetH.value = withTiming(fullHSv.value, { duration: dur });
      expanded.value = true;
    });

    return () => { onKbShow.remove(); onKbHide.remove(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted, SCREEN_H, insets.top]);

  // ── Scroll-driven expand / collapse ─────────────────────────────────────────
  // Runs entirely on the UI thread — no JS-bridge round-trip per frame.
  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (event) => {
      'worklet';
      const y = event.contentOffset.y;
      if (y > 50 && !expanded.value) {
        expanded.value = true;
        sheetH.value = withSpring(fullHSv.value, SHEET_SPRING);
      } else if (y < 15 && expanded.value) {
        expanded.value = false;
        sheetH.value = withSpring(peekHSv.value, SHEET_SPRING);
      }
    },
  });

  // ── Reply / like / submit handlers ──────────────────────────────────────────
  const handleToggleReplies = useCallback((commentId: string) => {
    setRepliesOpen((prev) => {
      const s = new Set(prev);
      if (s.has(commentId)) s.delete(commentId);
      else s.add(commentId);
      return s;
    });
  }, [setRepliesOpen]);

  const handleReplyDelete = useCallback(async (commentId: string, replyId: string) => {
    const mutation = beginMutation();
    if (!mutation) return;
    try {
      const result = await deleteComment(postId, replyId);
      if (!mutation.isCurrent()) return;
      if (result) setRepliesMap(prev => ({...prev, [commentId]: (prev[commentId] ?? []).filter(row => row.id !== replyId)}));
      else Alert.alert('There was a problem', 'Could not delete reply. Please try again.');
    } finally { mutation.finish(); }
  }, [postId, beginMutation, setRepliesMap]);

  const handleReplyLikeChange = useCallback(
    (commentId: string, replyId: string, likedByMe: boolean, likeCount: number) => {
      setRepliesMap((prev) => ({
        ...prev,
        [commentId]: (prev[commentId] ?? []).map((r) =>
          r.id === replyId ? { ...r, likedByMe, likeCount } : r,
        ),
      }));
    },
    [setRepliesMap],
  );

  const handleReply = useCallback((commentId: string, authorName: string) => {
    setReplyingTo({ id: commentId, authorName });
  }, []);

  const handleSubmit = useCallback(async () => {
    const trimmed = text.trim();
    if (trimmed.length > 1000) {
      Alert.alert('Too long', 'Comments must be 1000 characters or fewer.');
      return;
    }
    if (!draftReady || !trimmed || submitGuardRef.current.isSubmitting()) return;
    const mutation = beginMutation();
    if (!mutation) return;
    setSubmitting(true);
    try {
      await submitGuardRef.current.trySubmit(text, async (t) => {
        if (replyingTo) {
          const result = await addReply(postId, replyingTo.id, t);
          if (!mutation.isCurrent()) return;
          if (result && 'reply' in result) {
            finishSubmission({ text, replyingTo });
            const parentId = replyingTo.id;

            setRepliesMap((prev) => ({
              ...prev,
              [parentId]: [...(prev[parentId] ?? []), result.reply],
            }));
            setRepliesLoaded((prev) => new Set(prev).add(parentId));
            setRepliesOpen((prev) => new Set(prev).add(parentId));
            onCommentPosted?.();
          } else if (result && 'error' in result) {
            if (result.error === 'comments_disabled') {
              setCommentsDisabled(true);
              Alert.alert('Comments disabled', 'The author has turned off comments on this post.');
            } else {
              Alert.alert('Comments limited', 'Only certain people can comment on this post.');
            }
          } else {
            Alert.alert('Could not post reply', 'Please try again.');
          }
        } else {
          const result = await addComment(postId, t);
          if (!mutation.isCurrent()) return;
          if (result && 'comment' in result) {
            finishSubmission({ text, replyingTo });
            onCommentPosted?.();
            // Mark that a successful submit has raced any in-flight load so
            // load()'s setComments won't overwrite the optimistic state.
            setComments((prev) => [...prev, result.comment]);
            onCountChange(result.commentCount);
          } else if (result && 'error' in result) {
            if (result.error === 'comments_disabled') {
              setCommentsDisabled(true);
              Alert.alert('Comments disabled', 'The author has turned off comments on this post.');
            } else {
              Alert.alert('Comments limited', 'Only certain people can comment on this post.');
            }
          } else {
            Alert.alert('Could not post comment', 'Please try again.');
          }
        }
      });
    } finally {
      if (mutation.isCurrent()) setSubmitting(false);
      mutation.finish();
    }
  }, [beginMutation, setComments, setRepliesMap, setRepliesLoaded, setRepliesOpen, text, postId, replyingTo, onCountChange, onCommentPosted, finishSubmission, draftReady]);

  const handleDelete = useCallback(
    async (commentId: string) => {
      const mutation = beginMutation();
      if (!mutation) return;
      try {
        const result = await deleteComment(postId, commentId);
        if (mutation.isCurrent() && result) {
          setComments((prev) => prev.filter((c) => c.id !== commentId));
          onCountChange(result.commentCount);
        } else if (mutation.isCurrent()) notDone('delete this comment');
      } finally { mutation.finish(); }
    },
    [postId, onCountChange, beginMutation, setComments],
  );

  const handleLikeChange = useCallback(
    (id: string, likedByMe: boolean, likeCount: number) => {
      setComments((prev) =>
        prev.map((c) => (c.id === id ? { ...c, likedByMe, likeCount } : c)),
      );
    },
    [setComments],
  );

  const handleCommentEdit = useCallback(
    (commentId: string, newBody: string, newUpdatedAt: string) => {
      setComments((prev) =>
        prev.map((c) => c.id === commentId ? { ...c, body: newBody, updatedAt: newUpdatedAt } : c),
      );
    },
    [setComments],
  );

  const handleReplyEdit = useCallback(
    (commentId: string, replyId: string, newBody: string, newUpdatedAt: string) => {
      setRepliesMap((prev) => ({
        ...prev,
        [commentId]: (prev[commentId] ?? []).map((r) =>
          r.id === replyId ? { ...r, body: newBody, updatedAt: newUpdatedAt } : r,
        ),
      }));
    },
    [setRepliesMap],
  );

  const typingCount = useCommentTyping(postId, visible && screenFocused && !closing && !commentsDisabled, text);
  useEffect(() => {
    if (visible && screenFocused && !closing) return;
    // Reset this hidden composer once per navigation transition, never during an active refresh.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSubmitting(false); setCommentsDisabled(false);
    setMentionSuggestions([]); setMentionVisible(false); setMentionLoading(false);
    setPreviewHandle(null); setReportTarget(null);
    submitGuardRef.current = createSubmitGuard();
  }, [visible, screenFocused, closing]);

  // ── Animated styles ─────────────────────────────────────────────────────────
  const backdropAnimStyle = useAnimatedStyle(() => ({
    opacity: backdropAlpha.value * 0.50,
  }));

  const sheetAnimStyle = useAnimatedStyle(() => ({
    height: sheetH.value,
    bottom: kbOffset.value,
  }));

  // Tablet: centre the sheet with rounded corners on all sides
  const sheetWideOverride: object | undefined = isWide
    ? {
        left: Math.max((SCREEN_W - SHEET_WIDTH) / 2, 0),
        right: Math.max((SCREEN_W - SHEET_WIDTH) / 2, 0),
        borderRadius: corner.card,
      }
    : undefined;

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <CommentMutationCtx.Provider value={beginMutation}>
    <CommentReportCtx.Provider value={{ onReport: (authorId, authorName, commentId) => setReportTarget({ subjectId: commentId, authorId, authorName }) }}>
    <AuthorPressCtx.Provider value={setPreviewHandle}>
      <Modal keepsText
        visible={mounted}
        transparent
        animationType="none"
        onRequestClose={doClose}
        statusBarTranslucent
      >
        {/*
         * Z-order (last child = on top):
         *   1. Dark backdrop  — visual only, pointerEvents="none"
         *   2. Backdrop Pressable — tap area above/beside the sheet to close
         *   3. Animated sheet — highest z-index, intercepts all touches in its area
         *      so backdrop Pressable never fires when user touches the sheet.
         */}

        {/* ① Visual backdrop */}
        <Animated.View
          style={[StyleSheet.absoluteFillObject, s.backdropFill, backdropAnimStyle]}
          pointerEvents="none"
        />

        {/* ② Tap-outside-to-close */}
        <Pressable
          style={StyleSheet.absoluteFillObject}
          onPress={doClose}
          accessible={false}
        />

        {/* ③ Animated sheet */}
        <Animated.View style={[sheetLook.page, s.sheet, sheetAnimStyle, sheetWideOverride]}>

          {/* Drag handle — tap to collapse (if expanded) or close (if at peek) */}
          <Pressable
            onPress={() => {
              if (expanded.value) {
                expanded.value = false;
                sheetH.value = withSpring(peekHSv.value, SHEET_SPRING);
              } else {
                doClose();
              }
            }}
            hitSlop={14}
            accessible={false}
          >
            <SheetHandle />
          </Pressable>

          <SheetHeader title="Comments" onClose={doClose} closeLabel="Close comments" />

          <CommentNotices inset={SHEET_PAD} failed={commentsFailed} onRetry={load} newCount={newCount} onSeen={clearNewCount} />

          {/* Comment list */}
          {loading ? (
            <View style={s.waiting}>
              <SheetSkeleton rows={4} face={FACE} label="Loading comments" />
            </View>
          ) : (
            <AnimFlatList
              onScroll={scrollHandler}
              scrollEventThrottle={16}
              data={comments}
              keyExtractor={(c: any) => c.id}
              renderItem={({ item }: any) => (
                <CommentItem
                  comment={item}
                  postId={postId}
                  replies={repliesMap[item.id] ?? []}
                  repliesLoaded={repliesLoaded.has(item.id)}
                  repliesOpen={repliesOpen.has(item.id)}
                  repliesLoading={repliesLoading.has(item.id)}
                    repliesError={repliesErrors.has(item.id)}
                  onDelete={handleDelete}
                  onLikeChange={handleLikeChange}
                  onReply={handleReply}
                  onLoadReplies={handleLoadReplies}
                  onToggleReplies={handleToggleReplies}
                  onReplyDelete={handleReplyDelete}
                  onReplyLikeChange={handleReplyLikeChange}
                  onEdit={handleCommentEdit}
                  onReplyEdit={handleReplyEdit}
                />
              )}
              ListEmptyComponent={
                <View style={s.none}><NoComments failed={commentsFailed} /></View>
              }
              contentContainerStyle={s.listContent}
              showsVerticalScrollIndicator={false}
              style={s.list}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="interactive"
            />
          )}

          <Composer
            inputRef={mentionRef}
            inset={SHEET_PAD} foot={insets.bottom > 0 ? insets.bottom : 12}
            disabled={commentsDisabled}
            text={text} onChangeText={setText}
            replyingTo={replyingTo} onCancelReply={() => setReplyingTo(null)}
            suggestions={mentionSuggestions} suggesting={mentionLoading} suggestionsVisible={mentionVisible}
            onSuggestionsChange={(items, isLoading, trigger) => {
              setMentionSuggestions(items);
              setMentionLoading(isLoading);
              setMentionVisible(!!trigger && (items.length > 0 || isLoading));
            }}
            draftError={draftError} draftReady={draftReady} onDiscard={() => void discard()}
            typingCount={typingCount}
            submitting={submitting} onSubmit={handleSubmit}
          />
        </Animated.View>

        {/* Inside this sheet, and drawn only while open: iOS shows no sheet beside an open one. */}
        {previewHandle !== null && (
          <ProfilePreviewCard username={previewHandle} visible onClose={() => setPreviewHandle(null)} />
        )}
        {reportTarget && (
          <ReportSheet
            visible
            onClose={() => setReportTarget(null)}
            subjectType="comment"
            subjectId={reportTarget.subjectId}
            subjectUserId={reportTarget.authorId}
          />
        )}
      </Modal>
    </AuthorPressCtx.Provider>
    </CommentReportCtx.Provider>
    </CommentMutationCtx.Provider>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

/** The count stands close to the stamp: its touch area grows away from it. */
const LIKES_SLOP = { top: 12, bottom: 12, left: 0, right: 12 };
/** Where the words of a comment begin. */
const WORDS = FACE + 12;

const sec = StyleSheet.create({
  wrap: { gap: space.md },
  // The page around the section has its own room at the sides.
  bleed: { marginHorizontal: -SHEET_PAD },
  list: { gap: space.xl },
});

const s = StyleSheet.create({
  pressed: { opacity: 0.6 },

  // ── Sheet chrome ─────────────────────────────────────────────────────────────
  backdropFill: { backgroundColor: brand.ink },

  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    // `bottom` is driven at runtime by the `kbOffset` shared value
    bottom: 0,
    overflow: 'hidden',
    width: undefined, maxWidth: undefined, alignSelf: undefined,
  },

  list: { flex: 1 },
  listContent: {
    flexGrow: 1,
    paddingHorizontal: SHEET_PAD,
    paddingTop: space.xs,
    paddingBottom: space.xl,
    gap: space.xl,
  },
  waiting: { flex: 1 },
  none: { flex: 1, marginHorizontal: -SHEET_PAD },

  // ── Shared comment / reply / input styles ─────────────────────────────────────
  notice: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.lg, paddingVertical: 10, marginBottom: space.sm, borderRadius: 18, backgroundColor: brand.soft },
  noticeNew: { backgroundColor: brand.tint },
  noticeText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  disabledBanner: { backgroundColor: brand.soft, borderRadius: 18, paddingVertical: 14, paddingHorizontal: space.lg, marginBottom: space.md },
  disabledText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.15, color: brand.ink },
  replyContext: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingTop: space.sm },
  replyContextText: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  replyCancel: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },

  commentRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  replyRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  commentBody: { flex: 1 },
  commentMeta: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: space.sm },
  commentAuthorRow: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 },
  commentAuthor: { fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.35, color: brand.ink, flexShrink: 1 },
  commentTime: { fontSize: 13, lineHeight: 18, color: brand.secondary, fontVariant: ['tabular-nums'] },
  editedLabel: { fontSize: 13, lineHeight: 18, color: brand.secondary },
  commentText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  commentActions: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 2 },
  commentInlineButtons: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 18, alignItems: 'center' },
  replyBtn: { minHeight: 34, justifyContent: 'center' },
  replyBtnText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.secondary },
  likeBtn: { minWidth: 28, minHeight: 34, alignItems: 'center', justifyContent: 'center' },
  likeCountBtn: { minHeight: 34, justifyContent: 'center', marginLeft: -8 },
  likeCount: { fontSize: 14, lineHeight: 19, fontWeight: '800', color: brand.secondary, fontVariant: ['tabular-nums'] },
  likeCountActive: { color: color.signalStrong },

  inlineEditWrap: { marginTop: space.sm, marginBottom: space.xs, gap: 10 },
  inlineEditInput: {
    backgroundColor: brand.soft, borderRadius: 20, paddingHorizontal: space.lg, paddingTop: 13, paddingBottom: 13,
    fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink, minHeight: 84,
  },
  inlineEditActions: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },

  repliesToggle: { marginLeft: WORDS, minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'flex-start' },
  // The short thread from a comment to its answers.
  thread: { width: 22, height: 2, borderRadius: 1, backgroundColor: '#D3D4DA' },
  repliesToggleText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  repliesNotice: { marginLeft: WORDS, marginTop: space.xs, marginBottom: 0 },
  repliesContainer: { marginLeft: WORDS, gap: space.lg, marginTop: space.sm },
  repliesEmptyText: { fontSize: 15, lineHeight: 20, color: brand.secondary },

  draftError: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: color.signalStrong, paddingTop: space.sm },
  typing: { fontSize: 14, lineHeight: 20, color: brand.secondary, paddingTop: space.sm },
  discard: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.lg },
  discardText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.secondary },
  inputRow: { paddingTop: 10 },
  box: { flexDirection: 'row', alignItems: 'flex-end', gap: space.xs, borderRadius: 28, borderWidth: 2, borderColor: 'transparent', backgroundColor: brand.soft, padding: 4 },
  boxOn: { borderColor: brand.ink, backgroundColor: brand.paper },
  boxInput: { flex: 1, minHeight: 44, justifyContent: 'center' },
  input: { minHeight: 44, maxHeight: 132, paddingHorizontal: 14, paddingTop: 11, paddingBottom: 11, fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.ink, ...boxShowsFocus },
  sendBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center' },
  sendBtnDisabled: { backgroundColor: '#E6E7EC' },
});
