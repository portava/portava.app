import React, { useRef, useState, useMemo } from 'react';
import {
  View, Text, Pressable, ActivityIndicator,
  Alert, StyleSheet, useWindowDimensions,
} from 'react-native'; import type { LucideIcon } from 'lucide-react-native'; import { Modal, DraftDismiss, DraftInput } from './ui/Modal.tsx';
import { router } from 'expo-router';
import { ArrowDownUp, Pin, PinOff, MoreHorizontal, Pencil, Plus, Clock, AlertCircle, Eraser, Layers, Lock, Ban, EyeOff, CloudOff, Image as ImageIcon, Mail, Play, Trash2, Luggage } from 'lucide-react-native';

import type { PassportPostcard } from '../types/models.ts';
import { MediaStampOverlay } from './StampOverlayBadge.tsx';
import { KeyboardSafeView } from './ui/KeyboardSafeView.tsx';
import { CachedImage } from './CachedImage.tsx';
import { MediaGridSkeleton } from './loading/MediaGridSkeleton.tsx';
import { PassportEmpty } from './passport/PassportEmpty.tsx';
import { brand, corner, TILT_DEG, voice } from '../theme/brand.ts';
import { cityCode } from '../lib/visuals/cityPhotos.ts';
import { spokenValue } from '../lib/spokenValue.ts';
import { fmtMonthYear } from '../theme/passportTokens.ts';
import type { usePostcardActions } from '../hooks/usePostcardActions.ts';
import type { PostcardsWallNotice } from '../services/profile.ts';
import { avatar } from '../theme/tokens.ts';

/* ────────────────────────────────────────────────────────── */
/* Sentinel state views (private / blocked / unavailable)     */
/* ────────────────────────────────────────────────────────── */
const SENTINEL_COPY: Record<PostcardsWallNotice, { Icon: LucideIcon; title: string; body: string }> = {
  private: {
    Icon: Lock,
    title: 'Private passport',
    body: 'This passport is private. Follow this traveler to see their postcards.',
  },
  blocked: {
    Icon: Ban,
    title: 'Content unavailable',
    body: 'Postcard content is not available.',
  },
  unavailable: {
    Icon: EyeOff,
    title: 'Account unavailable',
    body: 'This account is no longer available.',
  },
  load_failed: { Icon: CloudOff, title: "Postcards didn't load", body: 'Try again in a few minutes.' },
};

/** Only a wall that did not load is read again: a closed one stays closed. */
function PostcardSentinelView({ kind, onRetry }: { kind: PostcardsWallNotice; onRetry?: () => void }) {
  const { Icon, title, body } = SENTINEL_COPY[kind], again = kind === 'load_failed' ? onRetry : undefined;
  return <PassportEmpty icon={Icon} title={title} body={again ? 'Check your connection and try again.' : body} action={again && { label: 'Try again', onPress: again }} accessibilityRole="text" accessibilityLabel={title} />;
}

type Actions = ReturnType<typeof usePostcardActions>;

/* ────────────────────────────────────────────────────────── */
/* Action menu bottom sheet                                   */
/* ────────────────────────────────────────────────────────── */
function CardMenu({
  card,
  visible,
  onClose,
  actions,
}: {
  card: PassportPostcard;
  visible: boolean;
  onClose: () => void;
  actions: Actions;
}) {
  const [noteMode, setNoteMode] = useState(false);
  const [noteText, setNoteText] = useState(card.note ?? '');
  /** The last note that was sent, and what stood there before. Still the same there: it did not arrive, and is there to be sent again. */
  const kept = useRef<{ was: string; text: string } | null>(null);
  const isPinned = Boolean(card.pinnedAt);
  const isDeleting = actions.busy === card.id;

  const doPin = async () => { onClose(); await (isPinned ? actions.unpin(card.id) : actions.pin(card.id)); };
  const openNote = () => { setNoteText(kept.current?.was === (card.note ?? '') ? kept.current.text : card.note ?? ''); setNoteMode(true); };
  const doSaveNote = async () => {
    kept.current = { was: card.note ?? '', text: noteText.trim() };
    await actions.editNote(card.id, noteText.trim() || null);
    setNoteMode(false);
    onClose();
  };
  const doClearNote = async () => { kept.current = null; await actions.clearNote(card.id); setNoteMode(false); onClose(); };
  const doRemove = () => {
    onClose();
    Alert.alert('Remove from Passport', 'This hides the postcard from your Passport but keeps the original post.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => actions.remove(card.id) },
    ]);
  };
  const doDelete = () => {
    onClose();
    Alert.alert('Delete post', 'This permanently deletes the original post and removes it from your Passport.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => actions.deletePostAndCard(card.id, card.postId) },
    ]);
  };

  const leaveNote = () => { kept.current = null; setNoteText(card.note ?? ''); setNoteMode(false); };
  const close = () => { if (noteMode) leaveNote(); onClose(); };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}><KeyboardSafeView contentContainerStyle={{ flexGrow: 1 }} scrollViewProps={{ bounces: false }}>
      <DraftDismiss accessible={false} style={mn.overlay} onPress={close} />
      <View style={mn.sheet}>
        {noteMode ? (
          <>
            <Text style={mn.sheetTitle} accessibilityRole="header">Edit note</Text>
            <DraftInput saved={card.note ?? ''}
              style={mn.noteInput}
              value={noteText}
              onChangeText={setNoteText}
              placeholder="Add a note to this postcard…" accessibilityLabel="Note"
              placeholderTextColor={brand.secondary}
              multiline
              maxLength={500}
              autoFocus
            />
            <View style={mn.noteActions}>
              <DraftDismiss accessibilityRole="button" style={mn.noteBtn} onPress={leaveNote}><Text style={mn.noteBtnText}>Cancel</Text></DraftDismiss>
              <Pressable accessibilityRole="button" style={({ pressed }) => [mn.noteBtn, mn.noteSave, pressed && pc.pressed]} onPress={doSaveNote}><Text style={mn.noteBtnText}>Save</Text></Pressable>
            </View>
            {card.note && (
              <Pressable accessibilityRole="button" style={({ pressed }) => [mn.clearNote, pressed && pc.pressed]} onPress={doClearNote}><Text style={mn.clearNoteText}>Clear note</Text></Pressable>
            )}
          </>
        ) : (
          <>
            <View style={mn.handle} />
            <Text style={mn.sheetTitle} accessibilityRole="header">Postcard options</Text>
            {isDeleting && <ActivityIndicator style={mn.busy} color={brand.ink} />}
            <MenuItem icon={Pencil} label={card.note ? 'Edit note' : 'Add note'} onPress={openNote} />
            {card.note ? <MenuItem icon={Eraser} label="Clear note" onPress={doClearNote} /> : null}
            <MenuItem icon={isPinned ? PinOff : Pin} label={isPinned ? 'Unpin postcard' : 'Pin to top'} onPress={doPin} />
            <View style={mn.divider} />
            <MenuItem icon={EyeOff} label="Remove from Passport" onPress={doRemove} danger />
            <MenuItem icon={Trash2} label="Delete post" onPress={doDelete} danger />
            <DraftDismiss accessibilityRole="button" style={mn.cancelItem} onPress={close}>
              <Text style={mn.noteBtnText}>Cancel</Text>
            </DraftDismiss>
          </>
        )}
      </View>
    </KeyboardSafeView></Modal>
  );
}

function MenuItem({ icon: Icon, label, onPress, danger }: { icon: LucideIcon; label: string; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [mn.item, pressed && pc.pressed]} onPress={onPress}>
      <Icon size={22} strokeWidth={2.2} color={danger ? DANGER : brand.ink} />
      <Text style={[mn.itemText, danger && mn.danger]}>{label}</Text>
    </Pressable>
  );
}

/* ────────────────────────────────────────────────────────── */
/* One postcard: the picture with its white edge, and under it */
/* what was written on it. The first one of a wall is large.   */
/* ────────────────────────────────────────────────────────── */
function PostcardTile({
  card,
  isOwner,
  actions,
  width,
  large = false,
}: {
  card: PassportPostcard;
  isOwner: boolean;
  actions?: Actions;
  width: number;
  large?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  // A picture that failed stays out until it has another address. The wall is first given the bare path of a private
  // picture and the signed one a moment later: the reset lands in the same commit as the new address, or the tile
  // would stay blank for good.
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const isPinned = Boolean(card.pinnedAt);

  // media — prefer thumbnail_url from structured media[], fall back to legacy mediaUrl
  const allMedia = card.media ?? [];
  const firstReady = allMedia.find((m) => m.processing_status === 'ready');
  const firstAny = allMedia[0];
  const displayItem = firstReady ?? firstAny;
  const sourceIsVideo = displayItem?.media_type === 'video';

  // IMAGE preference order: thumbnail (400px, smallest that still reads at this
  // size) → 0208 feed variant (~1500px) → original. feed_url is NULL for
  // pre-0208 uploads and failed derives, so it is skipped rather than
  // requested-and-404'd; the chain degrades to the original.
  //
  // VIDEO is deliberately NOT part of that chain. A video row's `url` and
  // `feed_url` address the video file itself, not a poster frame, so letting
  // them reach an <Image> source is the blank-tile bug: the old chain fell
  // straight past thumbnail_url to url for EVERY video postcard, because no
  // video postcard has a thumbnail_url. The only postcard upload path
  // (PostcardComposer → completeUpload) never sends `thumbnailPath`, and
  // routes/postcards.ts only derives a feed variant when media_type ===
  // 'image'. So an .mp4 was reliably bound into an image and rendered nothing.
  //
  // For video we therefore offer ONLY a real poster, and null when there isn't
  // one — the tile draws a play mark on ink for a null
  // address, which is both the correct affordance and immediate, rather
  // than waiting on a decode error that does not fire on every platform.
  const displayUri = sourceIsVideo
    ? (displayItem?.thumbnail_url ?? null)
    : (firstReady?.thumbnail_url ?? firstReady?.feed_url ?? firstReady?.url ??
       firstAny?.thumbnail_url ?? firstAny?.feed_url ?? firstAny?.url ??
       card.mediaUrl);
  const isVideo = sourceIsVideo || card.hasVideo;
  const hasPending = allMedia.length > 0 && !firstReady && allMedia.some((m) => m.processing_status === 'pending');
  const hasFailed = allMedia.length > 0 && !firstReady && allMedia.every((m) => m.processing_status === 'failed');
  const isCarousel = allMedia.length > 1;

  const location = [card.locationCity ?? card.locationName, card.locationCountry]
    .filter(Boolean).join(', '); const called = card.caption?.trim() ? `Postcard: ${card.caption.trim()}` : location ? `Postcard from ${location}` : 'Postcard';
  const caption = card.caption?.trim();
  const more = [caption && location, isPinned && 'Pinned', isCarousel && `${allMedia.length} photos or videos`, hasPending && 'Processing', hasFailed && 'Failed'].filter(Boolean).join(', ');
  const shownUri = displayUri && displayUri !== failedUri ? displayUri : null;
  const sent = fmtMonthYear(card.createdAt);
  const letters = card.locationCity ? cityCode(card.locationCity) : '';
  const owns = isOwner && !!actions;

  return (
    <View style={{ width }}>
      <Pressable
        style={({ pressed }) => [pc.card, large && pc.cardLarge, pressed && pc.pressed]}
        onPress={() => card.postId && router.push(`/post/${card.postId}` as any)}
        onLongPress={owns ? () => setMenuOpen(true) : undefined}
        accessibilityRole="button"
        accessibilityLabel={called} accessibilityValue={spokenValue([isVideo ? 'Video' : 'Photo', more, isOwner && card.visibility !== 'public' && (card.visibility === 'trip_only' ? 'Trip' : 'Private'), (large || (!caption && !location)) && sent].filter(Boolean).join(', '))}
      >
        <View style={[pc.picture, large && pc.pictureLarge]}>
          {shownUri ? (
            <CachedImage source={{ uri: shownUri }} thumbnailWidth={large ? 900 : 400} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setFailedUri(shownUri)} />
          ) : (
            <View style={[StyleSheet.absoluteFill, pc.noPicture]}>
              {isVideo ? <Play size={34} strokeWidth={2} color={brand.orange} /> : <Mail size={34} strokeWidth={2} color={brand.orange} />}
            </View>
          )}
          {/* Passport-stamp overlay — parse-gated; malformed data renders nothing */}
          {displayItem ? <MediaStampOverlay raw={displayItem.stamp_overlay} /> : null}
          <View style={pc.signs}>
            {hasPending ? (
              <View style={pc.sign}><Clock size={14} strokeWidth={2.4} color={brand.paper} /><Text style={pc.signText}>Processing…</Text></View>
            ) : hasFailed ? (
              <View style={[pc.sign, pc.signFailed]}><AlertCircle size={14} strokeWidth={2.4} color={brand.paper} /><Text style={pc.signText}>Failed</Text></View>
            ) : (
              <>
                {isVideo && shownUri ? <View style={pc.sign}><Play size={14} strokeWidth={2.4} color={brand.paper} fill={brand.paper} /><Text style={pc.signText}>Video</Text></View> : null}
                {isCarousel ? <View style={pc.sign}><Layers size={14} strokeWidth={2.4} color={brand.paper} /><Text style={pc.signText}>{allMedia.length}</Text></View> : null}
                {/* Owner-only: who sees it, where that is not everyone */}
                {isOwner && card.visibility !== 'public' ? (
                  <View style={pc.sign}>
                    {card.visibility === 'trip_only' ? <Luggage size={14} strokeWidth={2.4} color={brand.paper} /> : <Lock size={14} strokeWidth={2.4} color={brand.paper} />}
                    <Text style={pc.signText}>{card.visibility === 'trip_only' ? 'Trip' : 'Private'}</Text>
                  </View>
                ) : null}
              </>
            )}
          </View>
        </View>
        <View style={[pc.back, large && pc.backLarge]}>
          <View style={pc.written}>
            {caption ? <Text style={[pc.caption, large && pc.captionLarge]} numberOfLines={large ? 6 : 3}>{caption}</Text> : null}
            {location ? <Text style={caption ? pc.place : [pc.caption, large && pc.captionLarge]} numberOfLines={2}>{location}</Text> : null}
            {large && sent ? <Text style={pc.place}>{sent}</Text> : null}
            {!caption && !location ? <Text style={pc.place}>{sent || 'Postcard'}</Text> : null}
          </View>
          {large && letters ? <Postmark letters={letters} /> : null}
        </View>
      </Pressable>

      {/* Pinned: held by an orange pin at the edge of the card */}
      {isPinned ? (
        <View style={pc.pin} pointerEvents="none">
          <Pin size={16} color={brand.ink} fill={brand.ink} strokeWidth={2.2} />
        </View>
      ) : null}

      {/* Owner menu button */}
      {owns ? (
        <Pressable
          style={({ pressed }) => [pc.menuBtn, pressed && pc.pressed]}
          onPress={() => setMenuOpen(true)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={`Options, ${called}`}
        >
          <MoreHorizontal size={20} strokeWidth={2.4} color={brand.paper} />
        </Pressable>
      ) : null}

      {isOwner && actions && (
        <CardMenu
          card={card}
          visible={menuOpen}
          onClose={() => setMenuOpen(false)}
          actions={actions}
        />
      )}
    </View>
  );
}

/** The mark of the post office of the place it was sent from. Decoration: the place is written beside it. */
function Postmark({ letters }: { letters: string }) {
  return (
    <View style={pc.postmark} aria-hidden pointerEvents="none">
      <View style={pc.postmarkRing}><Text style={pc.postmarkCode} allowFontScaling={false}>{letters}</Text></View>
    </View>
  );
}

/* ────────────────────────────────────────────────────────── */
/* PostcardsTab                                               */
/* ────────────────────────────────────────────────────────── */
const PAGE_SIZE = 16;

type SortKey = 'newest' | 'oldest';

export function PostcardsTab({
  postcards,
  isOwner,
  actions,
  onAddPostcard,
  sentinel,
  loading, onRetry,
}: {
  postcards: PassportPostcard[];
  isOwner: boolean;
  actions?: Actions;
  onAddPostcard?: () => void;
  /** Sentinel returned by the postcards endpoint — renders a graceful state instead of the grid. */
  sentinel?: PostcardsWallNotice;
  /** When true, renders a MediaGridSkeleton placeholder instead of the grid. */
  loading?: boolean; /** Reads the postcards again, for a page that can. */ onRetry?: () => void;
}) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  // The page is narrower than the window beside a sidebar, so the wall is measured.
  const [measured, setMeasured] = useState(0);
  const width = measured || Math.min(windowWidth, 720);
  const [sort, setSort] = useState<SortKey>('newest');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // Very large text needs the whole width for a line of a postcard.
  const columns = fontScale > 1.5 && width < 600 ? 1 : width >= 600 ? 3 : 2;
  const gap = 12;
  const pad = 16;
  const tileW = Math.floor((width - pad * 2 - gap * (columns - 1)) / columns);

  const sorted = useMemo(() => {
    const list = postcards.slice();
    // pinned first, then by date
    list.sort((a, b) => {
      const pin = (b.pinnedAt ? 1 : 0) - (a.pinnedAt ? 1 : 0);
      if (pin !== 0) return pin;
      const cmp = (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
      return sort === 'newest' ? cmp : -cmp;
    });
    return list;
  }, [postcards, sort]);

  // Sentinel states take precedence over an empty (or populated) postcard list.
  if (sentinel) return <PostcardSentinelView kind={sentinel} onRetry={onRetry} />;

  if (loading) {
    return <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading postcards"><MediaGridSkeleton columns={columns} count={columns * 3} /></View>;
  }

  if (postcards.length === 0) {
    return (
      <PassportEmpty
        testID="postcard-empty-state"
        icon={ImageIcon}
        scene={isOwner ? 'coast' : undefined}
        title={isOwner ? 'Your adventure starts here' : 'No postcards yet'}
        body={
          isOwner
            ? 'Every journey has a first moment. Share a place to start your story.'
            : "This traveler hasn't shared a public postcard yet."
        }
        action={
          isOwner && onAddPostcard
            ? { label: 'Post your first postcard', onPress: onAddPostcard }
            : undefined
        }
      />
    );
  }

  const shown = sorted.slice(0, visibleCount);
  const hasMore = sorted.length > visibleCount;

  const [first, ...others] = shown;

  return (
    <View onLayout={({ nativeEvent }) => setMeasured(Math.round(nativeEvent.layout.width))}>
      {/* toolbar: add + sort */}
      <View style={pc.toolbar}>
        {isOwner && onAddPostcard ? (
          <Pressable accessibilityRole="button" style={({ pressed }) => [pc.addBtn, pressed && pc.pressed]} onPress={onAddPostcard}>
            <Plus size={20} strokeWidth={2.5} color={brand.ink} />
            <Text style={pc.addBtnText}>Add Postcard</Text>
          </Pressable>
        ) : null}
        <Pressable
          style={({ pressed }) => [pc.sortBtn, pressed && pc.pressed]}
          onPress={() => setSort((s) => (s === 'newest' ? 'oldest' : 'newest'))}
          accessibilityRole="button"
          accessibilityLabel={`Sorted by ${sort}. Tap to change`}
        >
          <ArrowDownUp size={17} strokeWidth={2.3} color={brand.ink} />
          <Text style={pc.sortText}>{sort === 'newest' ? 'Newest' : 'Oldest'}</Text>
        </Pressable>
      </View>

      {/* the wall: one large, the others beside each other */}
      <View style={[pc.grid, { paddingHorizontal: pad, gap }]}>
        <PostcardTile card={first} isOwner={isOwner} actions={actions} width={width - pad * 2} large key={first.id} />
        {others.map((card) => (
          <PostcardTile
            key={card.id}
            card={card}
            isOwner={isOwner}
            actions={actions}
            width={tileW}
          />
        ))}
      </View>

      {hasMore && (
        <Pressable
          style={({ pressed }) => [pc.moreBtn, pressed && pc.pressed]}
          onPress={() => setVisibleCount((c) => c + PAGE_SIZE)}
          accessibilityRole="button"
          accessibilityLabel="Show more postcards"
        >
          <Text style={pc.moreText}>Show more</Text>
        </Pressable>
      )}
    </View>
  );
}

/** The colour of a thing that cannot be taken back, and of one that failed. */
const DANGER = '#C62828';

const pc = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  toolbar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingHorizontal: 16 },
  addBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, flexGrow: 1,
    minHeight: 52, borderRadius: 26, paddingHorizontal: 22, paddingVertical: 12, backgroundColor: brand.orange,
  },
  addBtnText: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.ink },
  sortBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    minHeight: 52, borderRadius: 26, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: brand.soft,
  },
  sortText: { ...voice.button, color: brand.ink },

  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingTop: 20 },

  // White on a white page: a postcard is seen by its shadow, as on a table.
  card: {
    backgroundColor: brand.paper, borderRadius: 8, padding: 8,
    shadowColor: brand.ink, shadowOpacity: 0.18, shadowRadius: 14, shadowOffset: { width: 0, height: 7 }, elevation: 6,
  },
  cardLarge: { padding: 11, borderRadius: 10 },
  picture: { aspectRatio: 1.16, borderRadius: 3, overflow: 'hidden', backgroundColor: brand.ink },
  pictureLarge: { aspectRatio: 1.34, borderRadius: 4 },
  noPicture: { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  signs: { position: 'absolute', left: 8, right: 8, bottom: 8, flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  sign: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 28, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: 'rgba(20,20,22,0.82)' },
  signFailed: { backgroundColor: DANGER },
  signText: { ...voice.print, fontWeight: '700', color: brand.paper },

  back: { flexDirection: 'row', alignItems: 'flex-end', gap: 12, paddingHorizontal: 5, paddingTop: 11, paddingBottom: 7 },
  backLarge: { paddingHorizontal: 11, paddingTop: 18, paddingBottom: 14 },
  written: { flex: 1, gap: 4 },
  caption: { ...voice.button, fontSize: 15.5, lineHeight: 20, color: brand.ink },
  captionLarge: { ...voice.section, fontSize: 25, lineHeight: 30, marginBottom: 4 },
  place: { fontSize: 13.5, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.secondary },
  postmark: { width: avatar.s72, height: avatar.s72, borderRadius: avatar.s72 / 2, borderWidth: 2, borderColor: brand.ink, padding: 4, transform: [{ rotate: TILT_DEG }] },
  postmarkRing: { flex: 1, borderRadius: 32, borderWidth: 1.5, borderStyle: 'dashed', borderColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  postmarkCode: { fontSize: 19, lineHeight: 23, fontWeight: '900', letterSpacing: -0.6, color: brand.ink },

  pin: {
    position: 'absolute', top: -9, left: 14, width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange,
  },
  menuBtn: {
    position: 'absolute', top: 14, right: 14, width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2,
    backgroundColor: 'rgba(20,20,22,0.82)', alignItems: 'center', justifyContent: 'center',
  },

  moreBtn: {
    marginTop: 22, marginHorizontal: 16, minHeight: 54, borderRadius: 27, paddingHorizontal: 22, paddingVertical: 12,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink,
  },
  moreText: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.paper },
});

const mn = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)' },
  sheet: {
    backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card,
    paddingHorizontal: 20, paddingBottom: 36, paddingTop: 14, minHeight: 200,
    width: '100%', maxWidth: 560, alignSelf: 'center',
  },
  handle: { width: 44, height: 5, borderRadius: 3, backgroundColor: '#C9C9CF', alignSelf: 'center', marginBottom: 18 },
  sheetTitle: { ...voice.section, color: brand.ink, marginBottom: 10 },
  busy: { marginVertical: 8 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 56, paddingVertical: 10 },
  itemText: { ...voice.button, fontSize: 18, lineHeight: 23, color: brand.ink, flexShrink: 1 },
  danger: { color: DANGER },
  divider: { height: 1, backgroundColor: brand.line, marginVertical: 6 },
  cancelItem: { minHeight: 54, marginTop: 12, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  noteInput: {
    borderRadius: corner.tile, backgroundColor: brand.soft, padding: 18, fontSize: 17, lineHeight: 24, letterSpacing: -0.25,
    color: brand.ink, minHeight: 130, textAlignVertical: 'top', marginBottom: 14,
  },
  noteActions: { flexDirection: 'row', gap: 10 },
  noteBtn: { flex: 1, minHeight: 54, borderRadius: 27, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  noteSave: { backgroundColor: brand.orange },
  noteBtnText: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.ink },
  clearNote: { minHeight: 48, marginTop: 10, alignItems: 'center', justifyContent: 'center' },
  clearNoteText: { ...voice.button, color: brand.ink, textDecorationLine: 'underline' },
});
