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
  Modal,
  Pressable,
  FlatList,
  StyleSheet,
  Keyboard,
  Platform,
  Image,
  ActivityIndicator,
  Alert,
  TextInput,
  useWindowDimensions,
} from 'react-native';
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
import { X, Trash2, Flag, Pencil } from 'lucide-react-native'; import { SendHorizonal, CornerDownRight } from './icons/directional.tsx';
import { StampIcon } from './stamps/StampIcon.tsx';
import { ReportSheet } from './ReportSheet.tsx';
import { blockUser } from '../services/blocks.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { forThisAccount } from '../services/forThisAccount.ts';
import { ProfilePreviewCard } from './ProfilePreviewCard.tsx'; import { avatarImageUri } from '../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { color, space, radius, shadow, avatar } from '../theme/tokens.ts';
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
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';
import { TranslationToggle } from './TranslationToggle.tsx';
import { useContentTranslation } from '../hooks/useContentTranslation.ts';
import { useInputAccountEpoch } from '../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { useCommentTyping } from '../hooks/useCommentTyping.ts';
import { useLiveComments, type CommentMutation } from '../hooks/useLiveComments.ts';
import { useScreenFocused } from '../hooks/useScreenFocused.ts';
import { useCommentDraft } from '../hooks/useCommentDraft.ts'; import { formatSpan, justNow, tr } from '../i18n/index.ts'; import { letterOf, nameWords } from '../lib/signNames.ts';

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

// ── Utility ───────────────────────────────────────────────────────────────────

function timeAgo(iso: string): string {
  const secs = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (secs < 60) return justNow();
  const m = Math.floor(secs / 60);
  if (m < 60) return formatSpan(m, 'minute');
  const h = Math.floor(m / 60);
  if (h < 24) return formatSpan(h, 'hour');
  return formatSpan(Math.floor(h / 24), 'day');
}

function AvatarFallback({ name, size = 32 }: { name: string; size?: number }) {
  // "João da Silva" is JS, เสาวลักษณ์ is ส
  const initials = nameWords(
    name.replace(/^@/, ''),
  )
    .slice(0, 2)
    .map(letterOf)
    .join('');
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontSize: size * 0.38, fontWeight: '700', color: color.onInk }}>{initials}</Text>
    </View>
  );
}

function CommentAvatar({ uri: rawUri, name, size = 32 }: { uri?: string | null; name: string; size?: number }) { const uri = avatarImageUri(rawUri); // PRIV-FIX-3: a commenter's avatar is Portava storage or initials
  const [imgErr, setImgErr] = useState(false);
  if (uri && !imgErr) {
    return (
      <Image
        source={{ uri }}
        style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color.haze }}
        onError={() => setImgErr(true)}
      />
    );
  }
  return <AvatarFallback name={name} size={size} />;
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
        accessibilityLabel={!loaded || (!open && replies.length === 0) ? tr('posts.viewReplies') : open ? tr('posts.hideReplies') : tr('posts.replies', { count: replies.length })}
        accessibilityState={{ busy: Boolean(loading) }}
        style={s.repliesToggle} onPress={onToggle} hitSlop={4}>
          {loading ? (
            <ActivityIndicator size="small" color={color.signal} />
          ) : (
            <Text style={s.repliesToggleText}>
              {!loaded || !open && replies.length === 0
                ? tr('posts.viewReplies')
                : open
                ? tr('posts.hideReplies')
                : tr('posts.replies', { count: replies.length })}
            </Text>
          )}
      </Pressable>

      {error && <Pressable onPress={onRetry} accessibilityRole="button" accessibilityLabel={tr('posts.retryReplies')}><Text style={s.liveNotice}>{tr('posts.repliesCouldNotRefreshTapRetry')}</Text></Pressable>}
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
            <Text style={s.repliesEmptyText}>{tr('posts.noRepliesYet')}</Text>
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
        Alert.alert(tr('common.error'), tr('posts.couldNotSaveChangesPleaseTryAgain'));
      }
    } finally {
      if (mutation.isCurrent()) setEditSaving(false);
      mutation.finish();
    }
  }, [editSaving, editText, postId, reply.id, onEdit, beginMutation]);

  const isEdited = !!(reply.updatedAt && reply.updatedAt !== reply.createdAt);
  // Names say which reply an icon acts on, using only the identity the row shows.
  const whose = isOwner ? null : primaryIdentityText({ name: reply.author.name, handle: reply.author.handle });

  return (
    <>
      <View style={s.replyRow}>
        <CornerDownRight size={12} color={color.mute} style={s.replyIcon} />
        <CommentAvatar uri={reply.author.avatarUrl} name={primaryIdentityText({ name: reply.author.name, handle: reply.author.handle })} size={24} />
        <View style={s.commentBody}>
          <View style={s.commentMeta}>
            <Pressable onPress={() => onAuthorPress(reply.author.handle)} hitSlop={4}>
              <Text style={s.commentAuthor}>{primaryIdentityText({ name: reply.author.name, handle: reply.author.handle })}</Text>
            </Pressable>
            <Text style={s.commentTime}>{timeAgo(reply.createdAt)}</Text>
            {isEdited && <Text testID={`reply-edited-label-${reply.id}`} style={s.editedLabel}>{tr('posts.edited')}</Text>}
          </View>
          {isEditing ? (
            <View style={s.inlineEditWrap}>
              <TextInput
                accessibilityLabel={tr('posts.editReply')} testID={`reply-edit-input-${reply.id}`}
                style={s.inlineEditInput}
                value={editText}
                onChangeText={setEditText}
                multiline
                maxLength={1000}
                autoFocus
                textAlignVertical="top"
              />
              <View style={s.inlineEditActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr('common.save')}
                  accessibilityState={{ busy: Boolean(editSaving) }}
                  testID={`reply-save-btn-${reply.id}`}
                  onPress={handleEditSave}
                  disabled={editSaving || !editText.trim()}
                  style={[s.inlineEditBtn, s.inlineEditBtnSave]}
                >
                  {editSaving
                    ? <ActivityIndicator size="small" color={color.onInk} />
                    : <Text style={s.inlineEditBtnSaveText}>{tr('common.save')}</Text>}
                </Pressable>
                <Pressable onPress={() => setIsEditing(false)} style={s.inlineEditBtn}>
                  <Text style={s.inlineEditBtnText}>{tr('common.cancel')}</Text>
                </Pressable>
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
        </View>
        <View style={s.commentActions}>
          <Pressable hitSlop={likeHitSlop} onPress={handleLike} disabled={liking} style={s.likeBtn}
            accessibilityRole="button" accessibilityLabel={whose === null ? tr('posts.likeYourReply') : tr('posts.likeReplyOf', { name: whose })} accessibilityState={{ selected: likedByMe, busy: liking }}>
            <StampIcon size={12} active={likedByMe} color={likedByMe ? color.signal : color.mute} />
          </Pressable>
          {likeCount > 0 && (
            <Pressable onPress={() => setLikerReplyId(reply.id)} hitSlop={5} style={s.likeCountBtn}>
              <Text style={[s.likeCount, likedByMe && s.likeCountActive]}>{likeCount}</Text>
            </Pressable>
          )}
          {isOwner && !isEditing && (
            <Pressable
              testID={`reply-edit-btn-${reply.id}`}
              hitSlop={8}
              onPress={() => { setEditText(reply.body); setIsEditing(true); }}
              style={s.deleteBtn}
              accessibilityRole="button"
              accessibilityLabel={tr('posts.editYourReply')}
            >
              <Pencil size={12} color={color.mute} />
            </Pressable>
          )}
          {reply.canDelete && (
            <Pressable
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={whose === null ? tr('posts.deleteYourReply') : tr('posts.deleteReplyOf', { name: whose })}
              onPress={() =>
                Alert.alert(tr('posts.deleteReply'), tr('posts.thisCannotBeUndone'), [
                  { text: tr('common.cancel'), style: 'cancel' },
                  { text: tr('common.delete'), style: 'destructive', onPress: () => onDelete(reply.id) },
                ])
              }
              style={s.deleteBtn}
            >
              <Trash2 size={12} color={color.mute} />
            </Pressable>
          )}
        </View>
      </View>
      {likerReplyId !== null && (
        <EngagementUserListSheet
          visible
          targetType="comment_like"
          targetId={likerReplyId}
          title={tr('posts.likedBy')}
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
    Alert.alert(tr('posts.commentOptions'), undefined, [
      { text: tr('common.report'), onPress: forThisAccount(() => reportComment(comment.author.id, authorName, comment.id)) },
      {
        text: tr('posts.blockAuthor'), style: 'destructive',
        onPress: forThisAccount(() => Alert.alert(
          tr('posts.block', { authorName }),
          tr('posts.theyWontAbleSeeContent'),
          [
            { text: tr('common.cancel'), style: 'cancel' },
            { text: tr('common.block'), style: 'destructive', onPress: forThisAccount(() => blockUser(comment.author.id).catch(() => null).then((res) => { if (!res?.ok) Alert.alert(tr('posts.couldNotBlock'), errorCopy(res?.error, tr('posts.nothingChangedPleaseTryAgain'))); })) }, // a block that failed must not look like one
          ],
        )),
      },
      { text: tr('common.cancel'), style: 'cancel' },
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
        Alert.alert(tr('common.error'), tr('posts.couldNotSaveChangesPleaseTryAgain'));
      }
    } finally {
      if (mutation.isCurrent()) setEditSaving(false);
      mutation.finish();
    }
  }, [editSaving, editText, postId, comment.id, onEdit, beginMutation]);

  const isEdited = !!(comment.updatedAt && comment.updatedAt !== comment.createdAt);
  // Names say which comment an icon acts on, using only the identity the row shows.
  const whose = isOwner ? null : primaryIdentityText({ name: comment.author.name, handle: comment.author.handle });

  return (
    <View>
      <Pressable
        onLongPress={isOwner ? undefined : handleLongPress}
        delayLongPress={400}
        accessible={false}
      >
        <View style={s.commentRow}>
          <CommentAvatar uri={comment.author.avatarUrl} name={primaryIdentityText({ name: comment.author.name, handle: comment.author.handle })} size={32} />
          <View style={s.commentBody}>
            <View style={s.commentMeta}>
              <Pressable onPress={() => onAuthorPress(comment.author.handle)} hitSlop={4} style={s.commentAuthorRow}>
                <Text style={s.commentAuthor}>{primaryIdentityText({ name: comment.author.name, handle: comment.author.handle })}</Text>
                {comment.author.verified ? <VerifiedStamp size="sm" /> : null}
              </Pressable>
              <Text style={s.commentTime}>{timeAgo(comment.createdAt)}</Text>
              {isEdited && <Text testID={`comment-edited-label-${comment.id}`} style={s.editedLabel}>{tr('posts.edited')}</Text>}
            </View>
            {isEditing ? (
              <View style={s.inlineEditWrap}>
                <TextInput
                  accessibilityLabel={tr('posts.editComment')} testID={`comment-edit-input-${comment.id}`}
                  style={s.inlineEditInput}
                  value={editText}
                  onChangeText={setEditText}
                  multiline
                  maxLength={1000}
                  autoFocus
                  textAlignVertical="top"
                />
                <View style={s.inlineEditActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={tr('common.save')}
                    accessibilityState={{ busy: Boolean(editSaving) }}
                    testID={`comment-save-btn-${comment.id}`}
                    onPress={handleEditSave}
                    disabled={editSaving || !editText.trim()}
                    style={[s.inlineEditBtn, s.inlineEditBtnSave]}
                  >
                    {editSaving
                      ? <ActivityIndicator size="small" color={color.onInk} />
                      : <Text style={s.inlineEditBtnSaveText}>{tr('common.save')}</Text>}
                  </Pressable>
                  <Pressable onPress={() => setIsEditing(false)} style={s.inlineEditBtn}>
                    <Text style={s.inlineEditBtnText}>{tr('common.cancel')}</Text>
                  </Pressable>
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
                <View style={s.commentInlineButtons}>
                  <Pressable hitSlop={6} onPress={() => onReply(comment.id, primaryIdentityText({ name: comment.author.name, handle: comment.author.handle }))} style={s.replyBtn}>
                    <Text style={s.replyBtnText}>{tr('common.reply')}</Text>
                  </Pressable>
                  {isOwner && (
                    <Pressable testID={`comment-edit-btn-${comment.id}`} hitSlop={6} onPress={() => { setEditText(comment.body); setIsEditing(true); }} style={s.replyBtn}>
                      <Text style={s.replyBtnText}>{tr('common.edit')}</Text>
                    </Pressable>
                  )}
                </View>
              </>
            )}
          </View>
          <View style={s.commentActions}>
            <Pressable hitSlop={likeHitSlop} onPress={handleLike} disabled={liking} style={s.likeBtn}
              accessibilityRole="button" accessibilityLabel={whose === null ? tr('posts.likeYourComment') : tr('posts.likeCommentOf', { name: whose })} accessibilityState={{ selected: likedByMe, busy: liking }}>
              <StampIcon size={13} active={likedByMe} color={likedByMe ? color.signal : color.mute} />
            </Pressable>
            {likeCount > 0 && (
              <Pressable onPress={() => setLikerCommentId(comment.id)} hitSlop={5} style={s.likeCountBtn}>
                <Text style={[s.likeCount, likedByMe && s.likeCountActive]}>{likeCount}</Text>
              </Pressable>
            )}
            {comment.canDelete && (
              <Pressable
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={whose === null ? tr('posts.deleteYourComment') : tr('posts.deleteCommentOf', { name: whose })}
                onPress={() =>
                  Alert.alert(tr('posts.deleteComment'), tr('posts.thisCannotBeUndone'), [
                    { text: tr('common.cancel'), style: 'cancel' },
                    { text: tr('common.delete'), style: 'destructive', onPress: () => onDelete(comment.id) },
                  ])
                }
                style={s.deleteBtn}
              >
                <Trash2 size={13} color={color.mute} />
              </Pressable>
            )}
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
          title={tr('posts.likedBy')}
          initialTotal={likeCount}
          onClose={() => setLikerCommentId(null)}
        />
      )}
    </View>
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
      else Alert.alert(tr('common.error'), tr('posts.couldNotDeleteReplyPleaseTryAgain'));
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
      Alert.alert(tr('posts.tooLong'), tr('posts.commentsMust1000CharactersFewer'));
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
              Alert.alert(tr('posts.commentsDisabled'), tr('posts.theAuthorHasTurnedOffCommentsPost'));
            } else {
              Alert.alert(tr('posts.commentsLimited'), tr('posts.onlyCertainPeopleCanCommentPost'));
            }
          } else {
            Alert.alert(tr('posts.couldNotPostReply'), tr('common.pleaseTryAgain'));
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
              Alert.alert(tr('posts.commentsDisabled'), tr('posts.theAuthorHasTurnedOffCommentsPost'));
            } else {
              Alert.alert(tr('posts.commentsLimited'), tr('posts.onlyCertainPeopleCanCommentPost'));
            }
          } else {
            Alert.alert(tr('posts.couldNotPostComment'), tr('common.pleaseTryAgain'));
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

  const inputPlaceholder = replyingTo ? tr('posts.replyTo', { authorName: replyingTo.authorName }) : tr('posts.addAComment');

  return (
    <CommentMutationCtx.Provider value={beginMutation}>
    <LikeHitSlopCtx.Provider value={12}>
      <AuthorPressCtx.Provider value={setPreviewHandle}>
        <CommentReportCtx.Provider value={{ onReport: (authorId, authorName, commentId) => setReportTarget({ subjectId: commentId, authorId, authorName }) }}>
        <Pressable onPress={() => Keyboard.dismiss()} accessible={false}>
          <View style={sec.wrap}>
            {commentsFailed && <Pressable onPress={load} accessibilityRole="button" accessibilityLabel={tr('posts.retryComments')}><Text style={s.liveNotice}>{tr('posts.commentsCouldNotRefreshTapRetry')}</Text></Pressable>}
            {newCount > 0 && <Pressable onPress={clearNewCount} accessibilityRole="button" accessibilityLabel={tr('posts.dismissNewCommentNotice')}><Text accessibilityLiveRegion="polite" style={s.liveNotice}>{tr('posts.newComments', { count: newCount })}</Text></Pressable>}
            {loading ? (
              <View style={sec.center}>
                <ActivityIndicator color={color.signal} />
              </View>
            ) : comments.length === 0 ? (
              <View style={sec.center}>
                <Text style={sec.empty}>{commentsFailed ? tr('posts.commentsUnavailableRightNow') : tr('posts.noCommentsYetStartConversation')}</Text>
              </View>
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

            {commentsDisabled && (
              <View style={s.disabledBanner}>
                <Text style={s.disabledText}>{tr('posts.commentsHaveBeenTurnedOff')}</Text>
              </View>
            )}

            {replyingTo && (
              <View style={s.replyContext}>
                <Text style={s.replyContextText} numberOfLines={1}>
                  {tr('posts.replyingTo', { authorName: replyingTo.authorName })}
                </Text>
                <Pressable onPress={() => setReplyingTo(null)} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('posts.cancelReply')}>
                  <X size={14} color={color.mute} />
                </Pressable>
              </View>
            )}

            <MentionSuggestionList
              suggestions={mentionSuggestions}
              loading={mentionLoading}
              visible={mentionVisible}
              onSelect={(sg) => mentionRef.current?.insertTag(sg)}
            />

            {draftError && <Text accessibilityRole="alert" style={s.liveNotice}>{draftError}</Text>}
            {draftReady && !!text.trim() && <Pressable accessibilityRole="button" accessibilityLabel={tr('posts.discardCommentDraft')} disabled={submitting} onPress={() => void discard()}><Text style={s.liveNotice}>{tr('posts.discardDraft')}</Text></Pressable>}
            {typingCount > 0 && <Text accessibilityLiveRegion="polite" style={s.liveNotice}>{tr('posts.peopleAreTyping', { count: typingCount })}</Text>}
            {!commentsDisabled && (
              <View style={s.inputRow}>
                <MentionInput
                  ref={mentionRef}
                  style={s.input}
                  value={text}
                  onChangeText={setText}
                  placeholder={inputPlaceholder}
                  placeholderTextColor={color.mute}
                  multiline
                  maxLength={1000}
                  returnKeyType="default"
                  blurOnSubmit={false}
                  surface="comment"
                  onFocus={onInputFocus}
                  onSuggestionsChange={(items, isLoading, trigger) => {
                    setMentionSuggestions(items);
                    setMentionLoading(isLoading);
                    setMentionVisible(!!trigger && (items.length > 0 || isLoading));
                  }}
                />
                <Pressable
                  style={[s.sendBtn, (!text.trim() || submitting) && s.sendBtnDisabled]}
                  accessibilityRole="button" accessibilityLabel={replyingTo ? tr('posts.sendReply') : tr('posts.sendComment')}
                  accessibilityState={{ busy: submitting }}
                  onPress={handleSubmit}
                  disabled={!draftReady || !text.trim() || submitting}
                  hitSlop={8}
                >
                  {submitting ? (
                    <ActivityIndicator size="small" color={color.onInk} />
                  ) : (
                    <SendHorizonal size={18} color={color.onInk} />
                  )}
                </Pressable>
              </View>
            )}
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
      else Alert.alert(tr('common.error'), tr('posts.couldNotDeleteReplyPleaseTryAgain'));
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
      Alert.alert(tr('posts.tooLong'), tr('posts.commentsMust1000CharactersFewer'));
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
              Alert.alert(tr('posts.commentsDisabled'), tr('posts.theAuthorHasTurnedOffCommentsPost'));
            } else {
              Alert.alert(tr('posts.commentsLimited'), tr('posts.onlyCertainPeopleCanCommentPost'));
            }
          } else {
            Alert.alert(tr('posts.couldNotPostReply'), tr('common.pleaseTryAgain'));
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
              Alert.alert(tr('posts.commentsDisabled'), tr('posts.theAuthorHasTurnedOffCommentsPost'));
            } else {
              Alert.alert(tr('posts.commentsLimited'), tr('posts.onlyCertainPeopleCanCommentPost'));
            }
          } else {
            Alert.alert(tr('posts.couldNotPostComment'), tr('common.pleaseTryAgain'));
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

  const inputPlaceholder = replyingTo ? tr('posts.replyTo', { authorName: replyingTo.authorName }) : tr('posts.addAComment');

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
        left: Math.max((SCREEN_W - 560) / 2, 0),
        right: Math.max((SCREEN_W - 560) / 2, 0),
        borderRadius: 20,
      }
    : undefined;

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <CommentMutationCtx.Provider value={beginMutation}>
    <CommentReportCtx.Provider value={{ onReport: (authorId, authorName, commentId) => setReportTarget({ subjectId: commentId, authorId, authorName }) }}>
    <AuthorPressCtx.Provider value={setPreviewHandle}>
      <Modal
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
        <Animated.View style={[s.sheet, sheetAnimStyle, sheetWideOverride]}>

          {/* Drag handle — tap to collapse (if expanded) or close (if at peek) */}
          <Pressable
            style={s.handleWrap}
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
            <View style={s.handleBar} />
          </Pressable>

          {/* Header */}
          <View style={s.header}>
            <Text style={s.title}>{tr('posts.comments')}</Text>
            <Pressable onPress={doClose} hitSlop={10} accessibilityRole="button" accessibilityLabel={tr('posts.closeComments')}>
              <X size={20} color={color.ink} />
            </Pressable>
          </View>

          {commentsFailed && <Pressable onPress={load} accessibilityRole="button" accessibilityLabel={tr('posts.retryComments')}><Text style={s.liveNotice}>{tr('posts.commentsCouldNotRefreshTapRetry')}</Text></Pressable>}
            {newCount > 0 && <Pressable onPress={clearNewCount} accessibilityRole="button" accessibilityLabel={tr('posts.dismissNewCommentNotice')}><Text accessibilityLiveRegion="polite" style={s.liveNotice}>{tr('posts.newComments', { count: newCount })}</Text></Pressable>}

          {/* Comment list */}
          {loading ? (
            <View style={s.center}>
              <ActivityIndicator color={color.signal} />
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
                <View style={s.center}>
                  <Text style={s.empty}>{commentsFailed ? tr('posts.commentsUnavailableRightNow') : tr('posts.noCommentsYetStartConversation')}</Text>
                </View>
              }
              contentContainerStyle={s.listContent}
              showsVerticalScrollIndicator={false}
              style={s.list}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="interactive"
            />
          )}

          {/* Disabled banner */}
          {commentsDisabled && (
            <View style={s.disabledBanner}>
              <Text style={s.disabledText}>{tr('posts.commentsHaveBeenTurnedOff')}</Text>
            </View>
          )}

          {/* Reply context bar */}
          {replyingTo && (
            <View style={s.replyContext}>
              <Text style={s.replyContextText} numberOfLines={1}>
                {tr('posts.replyingTo', { authorName: replyingTo.authorName })}
              </Text>
              <Pressable onPress={() => setReplyingTo(null)} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('posts.cancelReply')}>
                <X size={14} color={color.mute} />
              </Pressable>
            </View>
          )}

          {/* Mention suggestions — rendered above input row */}
          <MentionSuggestionList
            suggestions={mentionSuggestions}
            loading={mentionLoading}
            visible={mentionVisible}
            onSelect={(sg) => mentionRef.current?.insertTag(sg)}
          />

          {/* Input row — safe-area-aware bottom padding */}
          {draftError && <Text accessibilityRole="alert" style={s.liveNotice}>{draftError}</Text>}
            {draftReady && !!text.trim() && <Pressable accessibilityRole="button" accessibilityLabel={tr('posts.discardCommentDraft')} disabled={submitting} onPress={() => void discard()}><Text style={s.liveNotice}>{tr('posts.discardDraft')}</Text></Pressable>}
            {typingCount > 0 && <Text accessibilityLiveRegion="polite" style={s.liveNotice}>{tr('posts.peopleAreTyping', { count: typingCount })}</Text>}
          {!commentsDisabled && (
            <View style={[s.inputRow, { paddingBottom: insets.bottom > 0 ? insets.bottom : 8 }]}>
              <MentionInput
                ref={mentionRef}
                style={s.input}
                value={text}
                onChangeText={setText}
                placeholder={inputPlaceholder}
                placeholderTextColor={color.mute}
                multiline
                maxLength={1000}
                returnKeyType="default"
                blurOnSubmit={false}
                surface="comment"
                onSuggestionsChange={(items, isLoading, trigger) => {
                  setMentionSuggestions(items);
                  setMentionLoading(isLoading);
                  setMentionVisible(!!trigger && (items.length > 0 || isLoading));
                }}
              />
              <Pressable
                style={[s.sendBtn, (!text.trim() || submitting) && s.sendBtnDisabled]}
                accessibilityRole="button" accessibilityLabel={replyingTo ? tr('posts.sendReply') : tr('posts.sendComment')}
                accessibilityState={{ busy: submitting }}
                onPress={handleSubmit}
                disabled={!draftReady || !text.trim() || submitting}
                hitSlop={8}
              >
                {submitting ? (
                  <ActivityIndicator size="small" color={color.onInk} />
                ) : (
                  <SendHorizonal size={18} color={color.onInk} />
                )}
              </Pressable>
            </View>
          )}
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

const sec = StyleSheet.create({
  wrap: { gap: space.md },
  center: { alignItems: 'center', paddingVertical: space.xl },
  empty: { fontSize: 14, color: color.mute, textAlign: 'center' },
  list: { gap: space.lg },
});

const s = StyleSheet.create({
  // ── Sheet chrome ─────────────────────────────────────────────────────────────
  backdropFill: { backgroundColor: color.deep },

  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    // `bottom` is driven at runtime by the `kbOffset` shared value
    bottom: 0,
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    overflow: 'hidden',
    ...shadow.card,
  },

  handleWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 6,
  },
  handleBar: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.haze,
  },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingTop: 4,
    paddingBottom: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  title: { fontSize: 16, fontWeight: '700', color: color.ink },

  list: { flex: 1 },
  listContent: {
    flexGrow: 1,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    gap: space.lg,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: space.xxxl },
  empty: { fontSize: 14, color: color.mute, textAlign: 'center', paddingHorizontal: space.xl },

  // ── Shared comment / reply / input styles ─────────────────────────────────────
  disabledBanner: {
    backgroundColor: color.haze,
    paddingVertical: space.sm,
    paddingHorizontal: space.lg,
    alignItems: 'center',
  },
  disabledText: { fontSize: 13, color: color.muteStrong, fontStyle: 'italic' },
  replyContext: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingVertical: space.xs,
    backgroundColor: color.paper,
    borderTopWidth: 1,
    borderTopColor: color.haze,
  },
  replyContextText: { fontSize: 12, color: color.mute, fontStyle: 'italic', flex: 1, marginEnd: space.sm },
  commentRow: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  replyRow: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', paddingStart: space.md, marginTop: space.xs },
  replyIcon: { marginTop: 6 },
  commentBody: { flex: 1, gap: 3 },
  commentMeta: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  commentAuthorRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  commentAuthor: { fontSize: 13, fontWeight: '700', color: color.ink },
  commentTime: { fontSize: 11, color: color.mute },
  commentText: { fontSize: 14, color: color.ink, lineHeight: 20 },
  replyBtn: { alignSelf: 'flex-start', marginTop: 3 },
  replyBtnText: { fontSize: 12, fontWeight: '600', color: color.mute },
  commentActions: { flexDirection: 'column', alignItems: 'center', gap: 6, paddingTop: 2 },
  likeBtn: { alignItems: 'center', gap: 2, paddingHorizontal: 4 },
  likeCountBtn: { alignItems: 'center', paddingHorizontal: 4 },
  likeCount: { fontSize: 10, fontWeight: '700', color: color.mute },
  likeCountActive: { color: color.signalStrong },
  deleteBtn: { paddingStart: space.xs },
  liveNotice: { color: color.signal, fontSize: 13, paddingHorizontal: 16, paddingVertical: 8 },
  editedLabel: { fontSize: 10, color: color.mute, fontStyle: 'italic' },
  commentInlineButtons: { flexDirection: 'row', gap: space.md, alignItems: 'center', marginTop: 3 },
  inlineEditWrap: { marginTop: 4, gap: 6 },
  inlineEditInput: {
    borderWidth: 1.5,
    borderColor: color.haze,
    borderRadius: radius.md,
    paddingHorizontal: space.sm,
    paddingTop: 8,
    paddingBottom: 8,
    fontSize: 14,
    color: color.ink,
    backgroundColor: color.paper,
    minHeight: 60,
  },
  inlineEditActions: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  inlineEditBtn: {
    paddingHorizontal: space.md,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    minWidth: 56,
    alignItems: 'center',
  },
  inlineEditBtnSave: { backgroundColor: color.signalStrong, borderColor: color.signalStrong },
  inlineEditBtnSaveText: { fontSize: 12, fontWeight: '700', color: color.onInk },
  inlineEditBtnText: { fontSize: 12, fontWeight: '600', color: color.mute },
  repliesToggle: { marginStart: 44, paddingVertical: 4, alignSelf: 'flex-start' },
  repliesToggleText: { fontSize: 12, fontWeight: '600', color: color.deep },
  repliesContainer: { marginStart: space.sm, gap: space.md, marginTop: space.xs },
  repliesEmptyText: { marginStart: 44, fontSize: 12, color: color.mute },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: color.haze,
  },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 100,
    borderWidth: 1.5,
    borderColor: color.haze,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 14,
    color: color.ink,
    backgroundColor: color.paper,
  },
  sendBtn: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center' },
  sendBtnDisabled: { backgroundColor: color.haze },
});
