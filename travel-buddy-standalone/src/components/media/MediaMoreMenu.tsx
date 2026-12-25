/**
 * MediaMoreMenu — contextual action sheet for Watch and Gems feed items.
 *
 * Actions shown depend on:
 *   - `isOwner`    — whether the viewer created this item.
 *   - `isGems`     — whether this is a Gems (hidden gem) item.
 *   - Feature flags (MEDIA_COMMENTS_ENABLED, MEDIA_SHARING_ENABLED).
 *
 * Viewer actions: Not Interested · Hide · Mute Creator · Unfollow · Block · Report · Why This?
 * Owner actions:  Edit · Delete · Change Visibility
 * Gems extra:     Wrong Place
 *
 * Calls the corresponding API service functions; navigation to edit screens
 * uses expo-router.
 */
import { captureObservedOwnerSnapshot } from '../../services/observedOwnerSnapshot.ts';
import { useMediaStore } from '../../stores/mediaStore.ts';
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  Modal,
  Pressable,
  StyleSheet,
  Alert,
  Platform,
  ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import {
  ThumbsDown,
  EyeOff,
  BellOff,
  UserMinus,
  Ban,
  Flag,
  Edit2,
  Trash2,
  Globe,
  Lock,
  Users,
  AlertTriangle,
  X,
} from 'lucide-react-native';
import { HelpCircle } from '../icons/directional.tsx';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import {
  reportMedia,
  hideMedia,
  deleteMedia,
  updateMediaVisibility,
} from '../../services/mediaInteractions.ts';
import { muteUser } from '../../services/mutes.ts'; import { forThisAccount } from '../../services/forThisAccount.ts';
import { unfollowUser } from '../../services/follows.ts';
import { closeThenRun } from '../../lib/deferredNavigate.ts';
import { useHideRows } from '../compass/useHideRows.ts'; import type { HideableCard } from '../../services/hiddenChoices.ts'; import { blockUser } from '../../services/blocks.ts'; import { errorCopy } from '../../lib/errorCopy.ts'; import { tr } from '../../i18n/index.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface MediaMoreMenuProps {
  visible: boolean;
  /** Media item (post) ID. */
  mediaId: string | null;
  /** Some Gem tiles carry a separate media ID for playback. */
  gemId?: string | null;
  /** Creator user ID. */
  creatorId: string | null;
  /** Whether the viewing user owns this media item. */
  isOwner: boolean;
  /** Whether this is a Gems (hidden gem) item. */
  isGems?: boolean;
  /**
   * Current visibility for owner controls.
   *
   * `posts.visibility` is the `post_visibility` enum — public | trip_only |
   * private | followers_only. 'friends' was never one of them: PATCH
   * /api/media/:id sent it straight to PostgREST, which failed the enum cast
   * (22P02), so the "Friends only" row here returned an error 100% of the time
   * it was tapped. It is gone rather than remapped, because deciding which real
   * label it meant is a product decision. trip_only is not offered here either:
   * it requires the post to HAVE a trip, a cross-field rule only the post
   * editor enforces.
   */
  currentVisibility?: 'public' | 'private';
  /** compassExplanation from the media item — passed to Why This? sheet. */
  compassExplanation?: string | null;
  /** Called when the user chooses "Why This?" */
  onWhyThis?: () => void;
  /** Called when a destructive action removes the item from the feed. */
  onItemRemoved?: (mediaId: string) => void; /** Its category and hashtags, which can be hidden from here. */ hideable?: HideableCard;
  onClose: () => void;
}

// ── Row component ─────────────────────────────────────────────────────────────

interface RowProps {
  icon: React.ReactNode;
  label: string;
  onPress: () => void;
  destructive?: boolean;
}

function Row({ icon, label, onPress, destructive }: RowProps) {
  return (
    <Pressable
      style={({ pressed }) => [s.row, pressed && s.rowPressed]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <View style={s.rowIcon}>{icon}</View>
      <Text style={[s.rowLabel, destructive && s.rowLabelDestructive]}>{label}</Text>
    </Pressable>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

export function MediaMoreMenu({
  visible,
  mediaId,
  gemId,
  creatorId,
  isOwner,
  isGems = false,
  currentVisibility = 'public',
  onWhyThis,
  onItemRemoved, hideable = {},
  onClose,
}: MediaMoreMenuProps) {
  const insets = useSafeAreaInsets(); const { rows: hideRows, choosing } = useHideRows(hideable, visible);
  const iconSize = 20;
  const iconColor = color.ink;

  // ── Viewer actions ────────────────────────────────────────────────────────

  const { dismissMedia } = useMediaStore();
  const active = useRef<{ busy: boolean; owner: ReturnType<typeof captureObservedOwnerSnapshot> } | null>(null);
  const [preference, setPreference] = useState<'ready' | 'pending' | 'failed'>('ready');
  useLayoutEffect(() => {
    active.current = visible ? { busy: false, owner: captureObservedOwnerSnapshot() } : null;
    setPreference('ready');
    return () => { active.current = null; };
  }, [visible, mediaId, isGems, gemId]);

  async function hide(notInterested: boolean) {
    const visit = active.current;
    const sourceType = isGems ? 'gem' : 'post';
    const id = isGems ? gemId ?? mediaId : mediaId;
    if (!visit || visit.busy || !mediaId || !id) return;
    const { owner } = visit;
    if (!owner?.isCurrent()) { setPreference('failed'); return; }
    visit.busy = true;
    setPreference('pending');
    const result = notInterested
      ? await hideMedia(id, sourceType)
      : await reportMedia(id, 'hide_from_feed', undefined, { sourceType });
    if (!owner.isCurrent()) return;
    const receipt = result.data;
    const confirmed = result.ok && receipt?.ok === true && (isGems
      ? receipt.hidden === false && receipt.store === 'none'
      : receipt.hidden === true && receipt.store === 'post_hides');
    // Keep the confirmed choice if the person left the menu while waiting,
    // without closing a new menu or delivering an earlier error to it.
    if (confirmed) dismissMedia(owner, sourceType, id);
    if (visit !== active.current) return;
    visit.busy = false;
    if (confirmed) onClose();
    else setPreference('failed');
  }

  const handleMuteCreator = useCallback(async () => {
    onClose();
    if (!creatorId) return;
    Alert.alert(
      tr('media.muteCreator'),
      tr('media.youWontSeePostsFromCreatorFeed'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('common.mute'),
          onPress: forThisAccount(async () => {
            await accepted(tr('media.couldNotMute'), () => muteUser(creatorId, ['posts']));
          }),
        },
      ],
    );
  }, [creatorId, onClose]);

  const handleUnfollow = useCallback(async () => {
    onClose();
    if (!creatorId) return;
    Alert.alert(
      tr('media.unfollowCreator'),
      tr('media.youllStopSeeingTheirPostsFollowingFeed'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('common.unfollow'),
          onPress: forThisAccount(async () => { await accepted(tr('media.couldNotUnfollow'), () => unfollowUser(creatorId)); }),
        },
      ],
    );
  }, [creatorId, onClose]);

  const handleBlock = useCallback(async () => {
    onClose();
    if (!creatorId) return;
    Alert.alert(
      tr('media.blockCreator'),
      tr('media.theyWontAbleSeeProfileContent'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('common.block'),
          style: 'destructive',
          onPress: forThisAccount(async () => {
            const blocked = await accepted(tr('media.couldNotBlock'), () => blockUser(creatorId));
            if (blocked && mediaId) onItemRemoved?.(mediaId);
          }),
        },
      ],
    );
  }, [creatorId, mediaId, onClose, onItemRemoved]);

  const handleReport = useCallback(() => {
    onClose(); const id = isGems ? gemId ?? mediaId : mediaId;
    if (!mediaId || !id) return;
    Alert.alert(
      tr('media.reportThisContent'),
      tr('media.selectAReason'),
      [
        { text: tr('media.spam'), onPress: forThisAccount(() => reported(id, 'spam')) },
        { text: tr('media.misleading'), onPress: forThisAccount(() => reported(id, 'misinformation')) },
        { text: tr('media.inappropriate'), onPress: forThisAccount(() => reported(id, 'nudity')) },
        { text: tr('media.harassment'), onPress: forThisAccount(() => reported(id, 'harassment')) },
        { text: tr('common.cancel'), style: 'cancel' },
      ],
    );
  }, [mediaId, gemId, isGems, onClose]);

  const handleWhyThis = useCallback(() => {
    closeThenRun(onClose, onWhyThis); // iOS shows no sheet that comes while this one leaves
  }, [onClose, onWhyThis]);

  // ── Owner actions ─────────────────────────────────────────────────────────

  const handleEdit = useCallback(() => {
    onClose();
    if (!mediaId) return;
    router.push(`/post/edit/${mediaId}`);
  }, [mediaId, onClose]);

  const handleDelete = useCallback(() => {
    onClose(); const id = isGems ? gemId ?? mediaId : mediaId; const owner = captureObservedOwnerSnapshot({ loginOnly: true });
    if (!mediaId || !id) return;
    Alert.alert(
      isGems ? tr('media.removeThisGem') : tr('media.deleteThisPost'),
      isGems ? tr('media.itDisappearsFromAppEveryoneIncluded') : tr('media.thisCannotBeUndone'),
      [
        { text: tr('common.cancel'), style: 'cancel' }, {
          text: isGems ? tr('common.remove') : tr('common.delete'),
          style: 'destructive',
          onPress: forThisAccount(async () => {
            const gone = await accepted(isGems ? tr('media.couldNotRemoveGem') : tr('media.couldNotDeletePost'), () => deleteMedia(id), tr('media.weCouldNotConfirmPleaseTryAgain'));
            if (!gone || owner?.isCurrent() === false) return; // somebody else has signed in since
            if (owner) dismissMedia(owner, isGems ? 'gem' : 'post', id); onItemRemoved?.(mediaId);
          }),
        },
      ],
    );
  }, [mediaId, gemId, isGems, dismissMedia, onClose, onItemRemoved]);

  const handleChangeVisibility = useCallback(() => {
    onClose();
    if (!mediaId) return;
    const options: Array<{ text: string; vis: 'public' | 'private' }> = [
      { text: tr('common.public'), vis: 'public' },
      { text: tr('common.private'), vis: 'private' },
    ];
    Alert.alert(
      tr('media.changeVisibility'),
      currentVisibility === 'private' ? tr('media.currentlyPrivate') : tr('media.currentlyPublic'),
      [
        ...options
          .filter((o) => o.vis !== currentVisibility)
          .map((o) => ({
            text: o.text,
            onPress: forThisAccount(async () => { await accepted(tr('media.couldNotChangeWhoCanSeePost'), () => updateMediaVisibility(mediaId, o.vis), tr('media.weCouldNotConfirmPleaseTryAgain')); }),
          })),
        { text: tr('common.cancel'), style: 'cancel' },
      ],
    );
  }, [mediaId, currentVisibility, onClose]);

  // ── Gems extra action ─────────────────────────────────────────────────────

  const handleWrongPlace = useCallback(() => {
    onClose(); const id = gemId ?? mediaId;
    if (!mediaId || !id) return;
    Alert.alert(
      tr('media.wrongPlace'),
      tr('media.reportContentNotMatchingListedLocation'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('media.reportWrongPlace'),
          style: 'destructive',
          onPress: forThisAccount(async () => {
            const arrived = await reported(id, 'media_does_not_match_place');
            if (arrived) onItemRemoved?.(mediaId);
          }),
        },
      ],
    );
  }, [mediaId, gemId, onClose, onItemRemoved]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Backdrop */}
      <Pressable accessible={false} style={s.backdrop} onPress={onClose} />

      {/* Sheet */}
      <View style={[s.sheet, { paddingBottom: insets.bottom + space.md }]}>
        <View style={s.handle} />

        {/* Header */}
        <View style={s.sheetHeader}>
          <Text style={s.sheetTitle}>{tr('media.options')}</Text>
          <Pressable onPress={onClose} style={s.closeBtn} hitSlop={8} accessibilityLabel={tr('common.close')}>
            <X size={20} color={color.mute} strokeWidth={1.8} />
          </Pressable>
        </View>

        <ScrollView bounces={false} showsVerticalScrollIndicator={false}>
          {preference === 'failed' && (
            <Text accessibilityRole="alert" style={s.feedback}>
              {isGems ? tr('media.couldntHideGemTryAgain') : tr('media.couldntHidePostTryAgain')}
            </Text>
          )}
          {preference === 'pending' ? (
            <Text accessibilityLiveRegion="polite" style={s.feedback}>
              {isGems ? tr('media.hidingGem') : tr('media.hidingPost')}
            </Text>
          ) : isOwner ? (
            /* ── Owner rows ─────────────────────────────────── */
            /* Gems (isGems=true) only support Delete — Edit and Change visibility are post-only. */
            <>
              {!isGems && (
                <Row icon={<Edit2 size={iconSize} color={iconColor} strokeWidth={1.8} />} label={tr('common.edit')} onPress={handleEdit} />
              )}
              {!isGems && (
                <Row
                  icon={<Globe size={iconSize} color={iconColor} strokeWidth={1.8} />}
                  label={tr('media.changeVisibility')}
                  onPress={handleChangeVisibility}
                />
              )}
              {!isGems && <View style={s.separator} />}
              <Row
                icon={<Trash2 size={iconSize} color={color.signal} strokeWidth={1.8} />}
                label={isGems ? tr('media.removeGem') : tr('common.delete')}
                onPress={handleDelete}
                destructive
              />
            </>
          ) : (
            /* ── Viewer rows ─────────────────────────────────── */
            <>{hideRows.map((row) => <Row key={row.key} icon={row.key === 'hide-category' ? <EyeOff size={iconSize} color={iconColor} strokeWidth={1.8} /> : <BellOff size={iconSize} color={iconColor} strokeWidth={1.8} />} label={row.label} onPress={() => { if (row.choose) { row.choose(); return; } onClose(); void row.hide!(); }} />)}
              {choosing ? null : <><Row
                icon={<ThumbsDown size={iconSize} color={iconColor} strokeWidth={1.8} />}
                label={tr('media.notInterested')}
                onPress={() => { void hide(true); }}
              />
              <Row
                icon={<EyeOff size={iconSize} color={iconColor} strokeWidth={1.8} />}
                label={tr('media.hide')}
                onPress={() => { void hide(false); }}
              />
              {isGems && <Text style={s.feedback}>{tr('media.thisHidesGemSessionOnly')}</Text>}
              <Row
                icon={<BellOff size={iconSize} color={iconColor} strokeWidth={1.8} />}
                label={tr('media.muteCreator')}
                onPress={handleMuteCreator}
              />
              <Row
                icon={<UserMinus size={iconSize} color={iconColor} strokeWidth={1.8} />}
                label={tr('media.unfollowCreator')}
                onPress={handleUnfollow}
              />
              <View style={s.separator} />
              <Row
                icon={<HelpCircle size={iconSize} color={iconColor} strokeWidth={1.8} />}
                label={tr('media.whyThis')}
                onPress={handleWhyThis}
              />
              <Row
                icon={<Flag size={iconSize} color={iconColor} strokeWidth={1.8} />}
                label={tr('common.report')}
                onPress={handleReport}
              />
              <View style={s.separator} />
              <Row
                icon={<Ban size={iconSize} color={color.signal} strokeWidth={1.8} />}
                label={tr('media.blockCreator')}
                onPress={handleBlock}
                destructive
              />
              {isGems && (
                <Row
                  icon={<AlertTriangle size={iconSize} color={color.signal} strokeWidth={1.8} />}
                  label={tr('media.wrongPlace2')}
                  onPress={handleWrongPlace}
                  destructive
                />
              )}</>}
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: color.paper,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: space.sm,
    maxHeight: '75%',
    ...Platform.select({
      ios: { shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 16, shadowOffset: { width: 0, height: -4 } },
      android: { elevation: 12 },
    }),
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.haze,
    marginBottom: space.sm,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
  },
  feedback: { ...t.body, color: color.ink, padding: space.md },
  sheetTitle: {
    ...t.heading,
    color: color.ink,
    fontSize: 16,
  },
  closeBtn: {
    padding: 4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: 14,
    gap: space.md,
  },
  rowPressed: {
    backgroundColor: color.haze,
  },
  rowIcon: {
    width: 24,
    alignItems: 'center',
  },
  rowLabel: {
    ...t.body,
    color: color.ink,
    flex: 1,
  },
  rowLabelDestructive: {
    color: '#C43B23', // census-media §31.12: `signal` x 0.77, 4.99:1 on paper (`signal` is 3.14); the same shade as the World rail's ACTIVE_ON_PAPER
  },
  separator: {
    height: 1,
    backgroundColor: color.haze,
    marginHorizontal: space.lg,
    marginVertical: space.xs,
  },
});

/** These services resolve `ok: false` instead of throwing. A refusal is said, never treated as done. */
async function accepted(refusal: string, action: () => Promise<{ ok: boolean; error?: string; message?: string }>, unsure = tr('media.nothingChangedPleaseTryAgain')): Promise<boolean> {
  const result = await action().catch(() => null);
  if (result?.ok) return true;
  Alert.alert(refusal, errorCopy(result?.message ?? result?.error, unsure));
  return false;
}

/** A report leaves no trace on the screen, so both are said: that it arrived, and that it did not. */
async function reported(id: string, reason: string): Promise<boolean> {
  const arrived = await accepted(tr('media.couldNotSendReport'), () => reportMedia(id, reason), tr('media.weCouldNotConfirmPleaseTryAgain'));
  if (arrived) Alert.alert(tr('media.reportSent'), tr('media.thankWeWillLook'));
  return arrived;
}
