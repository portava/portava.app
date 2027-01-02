/**
 * PostEngagementBar — Stamp / Reaction / Comment / Share actions for a post card.
 *
 * Manages its own stamp and reaction state.
 * Opens CommentsSheet, ShareSheet, ReactionPicker as local Modals.
 *
 * Tapping the stamp count opens the stampers sheet (who stamped this post).
 * Tapping a reaction emoji chip opens the reaction likers sheet (filtered by emoji).
 * Tapping the save count (owner-only) opens PostSaversSheet showing who saved.
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, Alert } from 'react-native';
import { notDone } from '../lib/notDone.ts';
import { MessageCircle, Smile, Bookmark } from 'lucide-react-native';
import { ActionShareIcon, ACTION_STAMP_NOMINAL } from './ui/ActionRowIcon.tsx';
import { color } from '../theme/tokens.ts';
import {
  getReactions,
  reactToPost,
  removeReaction,
  recordShare,
  type ReactionCount,
  type ReactionsResult,
} from '../services/postEngagement.ts';
import { currentDiscoveryScope } from '../services/discoveryViewerScope.ts';
import { useSession } from '../context/SessionContext.tsx';
import { CommentsSheet } from './CommentsSheet.tsx';
import { ShareSheet, type ShareTarget } from './ShareSheet.tsx';
import { ReactionPicker, ReactionSummary } from './ReactionPicker.tsx';
import { EngagementUserListSheet } from './EngagementUserListSheet.tsx';
import { StampButton } from './stamps/StampButton.tsx';
import type { UseStampReturn } from '../hooks/useStamp.ts';
import { PostSaversSheet } from './PostSaversSheet.tsx';
import {
  PostActionGroup, PostActionRow, actionSlot, POST_ACTION_ICON_SIZE,
  type PostActionSlot,
} from './PostActionRow.tsx';
import { formatCompactCount } from '../lib/counterFormat.ts';
import { brand } from '../theme/brand.ts';

const ACTION_STROKE = 2;

type ReactionState = { reactions: ReactionCount[]; myReaction: string | null };

/** The counts without this person's present reaction: one less, and no row left at nothing. */
function withoutMine(state: ReactionState): ReactionCount[] {
  if (state.myReaction === null) return state.reactions;
  return state.reactions
    .map((x) => (x.emoji === state.myReaction ? { ...x, count: Math.max(0, x.count - 1) } : x))
    .filter((x) => x.count > 0);
}

interface Props {
  postId: string;
  stampCount?: number;
  commentCount: number;
  shareCount?: number;
  /** Displayed as a tappable chip when isOwner — opens who-saved list. */
  saveCount?: number;
  isStampedByViewer?: boolean;
  /** When true the save-count chip is tappable (opens PostSaversSheet). */
  isOwner?: boolean;
  canStamp?: boolean;
  canComment?: boolean;
  canShare?: boolean;
  sharingDisabled?: boolean;
  onCommentCountChange?: (n: number) => void;
  /**
   * Share a single useStamp instance with a card-level double-tap handler
   * instead of letting StampButton own a private one — keeps the button's
   * displayed count/state in sync with double-tap stamps. When provided,
   * `stampCount`/`isStampedByViewer` are ignored.
   */
  controlledStamp?: UseStampReturn;
  /** Forwarded to StampButton — see StampButtonProps.localBurst. */
  localBurst?: boolean;
  /** Forwarded to StampButton — see StampButtonProps.onLocalBurst. */
  onLocalBurst?: () => void;
  /**
   * Right-anchored cluster (e.g. Save, More) rendered by the caller and
   * composed into this bar's PostActionRow so the whole post action row
   * (Stamp/Reaction/Comment/Share left, Save/More right) shares one
   * left/right-cluster + flexible-spacer layout instead of a separate
   * sibling row with its own ad hoc spacing.
   */
  right?: PostActionSlot[];
}

export function PostEngagementBar({
  postId,
  stampCount = 0,
  commentCount,
  isStampedByViewer = false,
  saveCount = 0,
  isOwner = false,
  canStamp = true,
  canComment = true,
  canShare = true,
  sharingDisabled = false,
  onCommentCountChange,
  controlledStamp,
  localBurst = false,
  onLocalBurst,
  right = [],
}: Props) {
  const { userId } = useSession();

  const [localCommentCount, setLocalCommentCount] = useState(commentCount);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saversOpen, setSaversOpen] = useState(false);

  const [reactions, setReactions] = useState<ReactionCount[]>([]);
  const [myReaction, setMyReaction] = useState<string | null>(null);
  const [reactionsFetched, setReactionsFetched] = useState(false);

  // reactionLikerSheet: null = closed, { emoji: '❤️' } = specific reaction
  const [reactionLikerSheet, setReactionLikerSheet] = useState<{ emoji: string } | null>(null);

  // ── The emoji reaction: one per person, its own write path ─────────────────
  // What the server last said, what is on screen, and whose turn it is. A
  // choice is drawn at once; the requests go out one after the other, in the
  // order the choices were made, and only the latest choice's answer is drawn.
  // Until 2027-01-02 (audit A0) every choice was sent at once and whichever
  // answer came back last was drawn, so a slow first answer put the first
  // emoji back, and a failed choice went back to a snapshot that could be
  // older than what the server had since confirmed.
  const confirmedReactions = useRef<ReactionState>({ reactions: [], myReaction: null });
  const shownReactions = useRef<ReactionState>({ reactions: [], myReaction: null });
  const reactionTurn = useRef(0);
  const reactionQueue = useRef<Promise<void>>(Promise.resolve());
  const barAlive = useRef(true);
  useEffect(() => { barAlive.current = true; return () => { barAlive.current = false; reactionTurn.current += 1; }; }, []);

  const drawReactions = useCallback((next: ReactionState) => {
    shownReactions.current = next;
    setReactions(next.reactions);
    setMyReaction(next.myReaction);
  }, []);

  /** A read of the reactions. It never overwrites a choice that is still on its way. */
  const takeServerReactions = useCallback((data: ReactionState, turn: number) => {
    if (!barAlive.current || turn !== reactionTurn.current) return;
    confirmedReactions.current = { reactions: data.reactions, myReaction: data.myReaction };
    drawReactions(confirmedReactions.current);
  }, [drawReactions]);

  const fetchReactions = useCallback(async () => {
    if (reactionsFetched) return;
    const turn = reactionTurn.current;
    const data = await getReactions(postId);
    if (data) takeServerReactions(data, turn);
    if (barAlive.current) setReactionsFetched(true);
  }, [postId, reactionsFetched, takeServerReactions]);

  useEffect(() => {
    fetchReactions();
  }, [fetchReactions]);

  const handleCommentCountChange = useCallback(
    (n: number) => {
      setLocalCommentCount(n);
      onCommentCountChange?.(n);
    },
    [onCommentCountChange],
  );

  const handleOpenPicker = useCallback(async () => {
    if (!reactionsFetched) {
      const turn = reactionTurn.current;
      const data = await getReactions(postId);
      if (data) takeServerReactions(data, turn);
      setReactionsFetched(true);
    }
    setPickerOpen(true);
  }, [postId, reactionsFetched, takeServerReactions]);

  /** Draws `optimistic` at once and sends the change after every earlier one has been answered. */
  const changeReaction = useCallback((optimistic: ReactionState, send: () => Promise<ReactionsResult | null>, failed: string) => {
    const turn = ++reactionTurn.current;
    const viewer = currentDiscoveryScope().viewer;
    drawReactions(optimistic);
    const run = async () => {
      let result: ReactionsResult | null = null;
      // Sent also when the bar is gone: a reaction that was taken back must not stay because the page was left.
      // Never for another account: the request would carry whoever is signed in by then.
      if (currentDiscoveryScope().viewer === viewer) { try { result = await send(); } catch { result = null; } }
      if (!barAlive.current) return;
      if (result) confirmedReactions.current = { reactions: result.reactions, myReaction: result.myReaction };
      // A later choice is on screen and on its way: its own answer settles it.
      if (turn !== reactionTurn.current) return;
      drawReactions(confirmedReactions.current);
      if (!result) notDone(failed);
    };
    reactionQueue.current = reactionQueue.current.then(run, run);
  }, [drawReactions]);

  const handleReact = useCallback(
    (emoji: string) => {
      const now = shownReactions.current;
      if (now.myReaction === emoji) return; // already this one
      const rest = withoutMine(now);
      const reactions = rest.some((x) => x.emoji === emoji)
        ? rest.map((x) => (x.emoji === emoji ? { ...x, count: x.count + 1 } : x))
        : [...rest, { emoji, count: 1 }];
      changeReaction({ reactions, myReaction: emoji }, () => reactToPost(postId, emoji), 'save your reaction');
    },
    [postId, changeReaction],
  );

  const handleRemoveReaction = useCallback(() => {
    const now = shownReactions.current;
    changeReaction({ reactions: withoutMine(now), myReaction: null }, () => removeReaction(postId), 'take back your reaction');
  }, [postId, changeReaction]);

  const handleShare = useCallback(() => {
    if (sharingDisabled) {
      Alert.alert('Sharing disabled', 'The author has disabled sharing on this post.');
      return;
    }
    setShareOpen(true);
  }, [sharingDisabled]);

  // Only skip rendering entirely when there is truly nothing to show —
  // a caller-supplied `right` cluster (e.g. Save/More) must still render
  // even when every left-side engagement action is disabled.
  if (!canStamp && !canComment && !canShare && saveCount <= 0 && right.length === 0) {
    return null;
  }

  const totalReactions = reactions.reduce((sum, r) => sum + r.count, 0);

  const left: PostActionSlot[] = [];

  if (canStamp) {
    left.push({
      key: 'stamp',
      gapText: stampCount ? formatCompactCount(stampCount) : undefined,
      node: (
        <StampButton
          key="stamp"
          entityType="post"
          entityId={postId}
          initialCount={stampCount}
          initialIsStamped={isStampedByViewer}
          iconSize={ACTION_STAMP_NOMINAL}
          iconBoxSize={POST_ACTION_ICON_SIZE}
          style={s.stampBtnWrapper}
          controlledStamp={controlledStamp}
          localBurst={localBurst}
          onLocalBurst={onLocalBurst}
        />
      ),
    });
  }

  left.push(actionSlot({
    key: 'reaction',
    icon: <Smile size={POST_ACTION_ICON_SIZE} color={myReaction ? brand.orange : brand.secondary} strokeWidth={ACTION_STROKE} />,
    count: totalReactions,
    accessibilityLabel: 'React',
    onPress: handleOpenPicker,
    tint: myReaction ? color.signalStrong : undefined,
  }));

  if (canComment) {
    left.push(actionSlot({
      key: 'comment',
      icon: <MessageCircle size={POST_ACTION_ICON_SIZE} color={brand.secondary} strokeWidth={ACTION_STROKE} />,
      count: localCommentCount,
      accessibilityLabel: 'Comment',
      onPress: () => setCommentsOpen(true),
    }));
  }

  if (canShare) {
    left.push(actionSlot({
      key: 'share',
      icon: <ActionShareIcon color={sharingDisabled ? color.haze : brand.secondary} />,
      accessibilityLabel: sharingDisabled ? 'Share (disabled)' : 'Share',
      onPress: handleShare,
    }));
  }

  return (
    <>
      <View style={s.container}>
        <PostActionRow left={left} right={right} style={s.bar} />

        {(reactions.length > 0 || saveCount > 0) && (
          <View style={s.said}>
            {reactions.length > 0 && (
              <ReactionSummary
                reactions={reactions}
                myReaction={myReaction}
                onPress={handleOpenPicker}
                onChipPress={(emoji) => setReactionLikerSheet({ emoji })}
              />
            )}
            {/* Save count — visible to everyone; tappable (opens who-saved) for owner only. Apart from the Save button
                in the line above, so that one line never holds two bookmarks. */}
            {saveCount > 0 && (
              <View style={s.saves}>
                <PostActionGroup
                  icon={<Bookmark size={17} color={brand.secondary} strokeWidth={2.3} />}
                  count={saveCount}
                  accessibilityLabel="Saved by"
                  onPress={isOwner ? () => setSaversOpen(true) : undefined}
                  disabled={!isOwner}
                />
              </View>
            )}
          </View>
        )}
      </View>

      <CommentsSheet
        visible={commentsOpen}
        postId={postId}
        onClose={() => setCommentsOpen(false)}
        onCountChange={handleCommentCountChange}
      />
      <ShareSheet
        visible={shareOpen}
        postId={postId}
        onClose={() => setShareOpen(false)}
        onShareSuccess={(target: ShareTarget) => recordShare(postId, target)}
      />
      <ReactionPicker
        visible={pickerOpen}
        myReaction={myReaction}
        onSelect={handleReact}
        onRemove={handleRemoveReaction}
        onClose={() => setPickerOpen(false)}
      />

      {reactionLikerSheet !== null && (
        <EngagementUserListSheet
          visible
          targetType="post_reaction"
          targetId={postId}
          reactionType={reactionLikerSheet.emoji}
          title={`${reactionLikerSheet.emoji} Reactions`}
          onClose={() => setReactionLikerSheet(null)}
        />
      )}

      <PostSaversSheet
        visible={saversOpen}
        postId={postId}
        onClose={() => setSaversOpen(false)}
      />
    </>
  );
}

const s = StyleSheet.create({
  container: {
    gap: 6,
  },
  said: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingBottom: 2 },
  saves: { height: 36, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 18, backgroundColor: brand.soft },
  bar: {
    paddingTop: 2,
  },
  stampBtnWrapper: {
    minHeight: 44,
    justifyContent: 'center',
  },
});
