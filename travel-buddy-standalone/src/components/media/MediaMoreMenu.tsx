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
  ActivityIndicator,
  View,
  Text,
  Pressable,
  StyleSheet,
  Alert,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { router } from 'expo-router';
import {
  ThumbsDown,
  EyeOff,
  BellOff,
  UserMinus,
  VolumeX,
  Ban,
  Flag,
  CircleHelp,
  Pencil,
  Trash2,
  Globe,
  MapPinOff,
  CircleAlert,
  type LucideIcon,
} from 'lucide-react-native';
import { space } from '../../theme/tokens.ts';
import { brand, corner } from '../../theme/brand.ts';
import { DANGER, DANGER_GROUND, choice, field } from '../ui/formKit.tsx';
import { SHEET_PAD, SheetEnd, SheetHandle, SheetHeader, SheetRow, sheetLook } from '../ui/SheetParts.tsx';
import {
  reportMedia,
  hideMedia,
  deleteMedia,
  updateMediaVisibility,
} from '../../services/mediaInteractions.ts';
import { muteUser } from '../../services/mutes.ts'; import { forThisAccount } from '../../services/forThisAccount.ts';
import { unfollowUser } from '../../services/follows.ts';
import { closeThenRun } from '../../lib/deferredNavigate.ts';
import { useHideRows } from '../compass/useHideRows.ts'; import type { HideableCard } from '../../services/hiddenChoices.ts'; import { blockUser } from '../../services/blocks.ts'; import { errorCopy } from '../../lib/errorCopy.ts';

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

// ── Tile component ────────────────────────────────────────────────────────────

/** What most people open this menu for: one of two large boxes side by side. */
function Tile({ icon: Icon, label, wide, onPress }: { icon: LucideIcon; label: string; /** One under the other, where the print is large. */ wide: boolean; onPress: () => void }) {
  return (
    <Pressable
      style={({ pressed }) => [s.tile, !wide && s.tileHalf, pressed && choice.pressed]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon size={27} color={brand.ink} strokeWidth={2.1} />
      <Text style={s.tileLabel}>{label}</Text>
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
  const { rows: hideRows, choosing } = useHideRows(hideable, visible);
  const { height, fontScale } = useWindowDimensions();
  /** On a small phone the rows go on below the edge, and the bar at the side says so. */
  const list = useRef<ScrollView>(null);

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
      'Mute creator',
      "You won\u2019t see posts from this creator in your feed.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Mute',
          onPress: forThisAccount(async () => {
            await accepted('Could not mute', () => muteUser(creatorId, ['posts']));
          }),
        },
      ],
    );
  }, [creatorId, onClose]);

  const handleUnfollow = useCallback(async () => {
    onClose();
    if (!creatorId) return;
    Alert.alert(
      'Unfollow creator',
      "You\u2019ll stop seeing their posts in your Following feed.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Unfollow',
          onPress: forThisAccount(async () => { await accepted('Could not unfollow', () => unfollowUser(creatorId)); }),
        },
      ],
    );
  }, [creatorId, onClose]);

  const handleBlock = useCallback(async () => {
    onClose();
    if (!creatorId) return;
    Alert.alert(
      'Block creator',
      "They won\u2019t be able to see your profile or content.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block',
          style: 'destructive',
          onPress: forThisAccount(async () => {
            const blocked = await accepted('Could not block', () => blockUser(creatorId));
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
      'Report this content',
      'Select a reason:',
      [
        { text: 'Spam', onPress: forThisAccount(() => reported(id, 'spam')) },
        { text: 'Misleading', onPress: forThisAccount(() => reported(id, 'misinformation')) },
        { text: 'Inappropriate', onPress: forThisAccount(() => reported(id, 'nudity')) },
        { text: 'Harassment', onPress: forThisAccount(() => reported(id, 'harassment')) },
        { text: 'Cancel', style: 'cancel' },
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
      isGems ? 'Remove this gem?' : 'Delete this post?',
      isGems ? 'It disappears from the app for everyone, you included, and cannot be brought back. A trip plan it was already added to keeps its entry.' : 'This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' }, {
          text: isGems ? 'Remove' : 'Delete',
          style: 'destructive',
          onPress: forThisAccount(async () => {
            const gone = await accepted(isGems ? 'Could not remove this gem' : 'Could not delete this post', () => deleteMedia(id), 'We could not confirm it. Please try again.');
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
      { text: 'Public', vis: 'public' },
      { text: 'Private', vis: 'private' },
    ];
    Alert.alert(
      'Change visibility',
      `Currently: ${currentVisibility}`,
      [
        ...options
          .filter((o) => o.vis !== currentVisibility)
          .map((o) => ({
            text: o.text,
            onPress: forThisAccount(async () => { await accepted('Could not change who can see this post', () => updateMediaVisibility(mediaId, o.vis), 'We could not confirm it. Please try again.'); }),
          })),
        { text: 'Cancel', style: 'cancel' },
      ],
    );
  }, [mediaId, currentVisibility, onClose]);

  // ── Gems extra action ─────────────────────────────────────────────────────

  const handleWrongPlace = useCallback(() => {
    onClose(); const id = gemId ?? mediaId;
    if (!mediaId || !id) return;
    Alert.alert(
      'Wrong place?',
      'Report this content as not matching the listed location.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Report wrong place',
          style: 'destructive',
          onPress: forThisAccount(async () => {
            const arrived = await reported(id, 'media_does_not_match_place');
            if (arrived) onItemRemoved?.(mediaId);
          }),
        },
      ],
    );
  }, [mediaId, gemId, onClose, onItemRemoved]);

  // What takes something away, and what reports it: apart from the rest, and in sight without scrolling. Only a very low
  // window has no room for that; there it is the end of the list.
  const last = preference === 'pending' || (choosing && !isOwner) ? null : (
    <View style={isOwner && isGems ? null : s.last}>
      {isOwner ? (
        <SheetRow danger icon={Trash2} label={isGems ? 'Remove gem' : 'Delete'} accessibilityLabel={isGems ? 'Remove gem' : 'Delete'} onPress={handleDelete} />
      ) : (
        <>
          <SheetRow icon={Flag} label="Report" accessibilityLabel="Report" onPress={handleReport} />
          <SheetRow danger icon={Ban} label="Block creator" accessibilityLabel="Block creator" onPress={handleBlock} />
          {isGems && <SheetRow danger icon={MapPinOff} label="Wrong place" accessibilityLabel="Wrong place" onPress={handleWrongPlace} />}
        </>
      )}
    </View>
  );
  const inSight = height / Math.max(1, fontScale) >= 540, stacked = fontScale > 1.3;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Backdrop */}
      <Pressable accessible={false} tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />

      {/* Sheet */}
      <View style={[sheetLook.page, sheetLook.pageAtFoot, s.sheet]}>
        <SheetHandle />
        <SheetHeader title={choosing && !isOwner ? 'Mute a topic' : 'Options'} onClose={onClose} />

        <ScrollView ref={list} style={s.body} bounces={false} persistentScrollbar onLayout={() => list.current?.flashScrollIndicators()}>
          {preference === 'failed' && (
            <View style={s.failed}>
              <CircleAlert size={21} color={DANGER} strokeWidth={2.3} />
              <Text accessibilityRole="alert" style={s.failedText}>
                {isGems ? 'Couldn’t hide this Gem. Try again.' : 'Couldn’t hide this post. Try again.'}
              </Text>
            </View>
          )}
          {preference === 'pending' ? (
            <View style={s.waiting}>
              <ActivityIndicator size="small" color={brand.ink} />
              <Text accessibilityLiveRegion="polite" style={s.waitingText}>
                {isGems ? 'Hiding Gem…' : 'Hiding post…'}
              </Text>
            </View>
          ) : isOwner ? (
            /* ── Owner rows ─────────────────────────────────── */
            /* Gems (isGems=true) only support Delete — Edit and Change visibility are post-only. */
            isGems ? null : (
              <>
                <SheetRow icon={Pencil} label="Edit" accessibilityLabel="Edit" onPress={handleEdit} />
                <SheetRow icon={Globe} label="Change visibility" accessibilityLabel="Change visibility" onPress={handleChangeVisibility} />
              </>
            )
          ) : (
            /* ── Viewer rows ─────────────────────────────────── */
            <>
              {choosing ? null : (
                <>
                  <View style={[s.tiles, stacked && s.tilesStacked]}>
                    <Tile wide={stacked} icon={ThumbsDown} label="Not interested" onPress={() => { void hide(true); }} />
                    <Tile wide={stacked} icon={EyeOff} label="Hide" onPress={() => { void hide(false); }} />
                  </View>
                  {isGems && <Text style={s.note}>This hides the Gem for this session only.</Text>}
                </>
              )}
              {hideRows.map((row) => (
                <SheetRow
                  key={row.key}
                  icon={row.key === 'hide-category' ? EyeOff : BellOff}
                  label={row.label}
                  accessibilityLabel={row.label}
                  chevron={!!row.choose}
                  onPress={() => { if (row.choose) { row.choose(); return; } onClose(); void row.hide!(); }}
                />
              ))}
              {choosing ? null : (
                <>
                  <SheetRow icon={VolumeX} label="Mute creator" accessibilityLabel="Mute creator" onPress={handleMuteCreator} />
                  <SheetRow icon={UserMinus} label="Unfollow creator" accessibilityLabel="Unfollow creator" onPress={handleUnfollow} />
                  <SheetRow icon={CircleHelp} label="Why this?" accessibilityLabel="Why this?" onPress={handleWhyThis} />
                </>
              )}
            </>
          )}
          {inSight ? null : last}
        </ScrollView>
        {inSight ? last : null}
        <SheetEnd />
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  sheet: { maxHeight: '92%' },
  body: { flexGrow: 0, flexShrink: 1 },

  tiles: { flexDirection: 'row', gap: 10, paddingHorizontal: SHEET_PAD, paddingBottom: space.sm },
  tilesStacked: { flexDirection: 'column' },
  tileHalf: { flex: 1, minWidth: 0 },
  tile: { minHeight: 96, borderRadius: corner.ticket, backgroundColor: brand.soft, padding: 16, gap: 12, justifyContent: 'space-between' },
  tileLabel: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.45, color: brand.ink },
  note: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary, paddingHorizontal: SHEET_PAD, paddingBottom: space.sm },

  failed: { flexDirection: 'row', gap: 10, borderRadius: 16, backgroundColor: DANGER_GROUND, marginHorizontal: SHEET_PAD, marginBottom: space.md, paddingHorizontal: 14, paddingVertical: 12 },
  failedText: { ...field.error, flex: 1, fontSize: 15, lineHeight: 20 },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 96, paddingHorizontal: SHEET_PAD },
  waitingText: { flex: 1, fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },

  /** A broad band of soft grey over the last group. */
  last: { borderTopWidth: 8, borderTopColor: brand.soft, marginTop: space.sm, paddingTop: space.sm },
});

/** These services resolve `ok: false` instead of throwing. A refusal is said, never treated as done. */
async function accepted(refusal: string, action: () => Promise<{ ok: boolean; error?: string; message?: string }>, unsure = 'Nothing was changed. Please try again.'): Promise<boolean> {
  const result = await action().catch(() => null);
  if (result?.ok) return true;
  Alert.alert(refusal, errorCopy(result?.message ?? result?.error, unsure));
  return false;
}

/** A report leaves no trace on the screen, so both are said: that it arrived, and that it did not. */
async function reported(id: string, reason: string): Promise<boolean> {
  const arrived = await accepted('Could not send your report', () => reportMedia(id, reason), 'We could not confirm it. Please try again.');
  if (arrived) Alert.alert('Report sent', 'Thank you. We will look at it.');
  return arrived;
}
