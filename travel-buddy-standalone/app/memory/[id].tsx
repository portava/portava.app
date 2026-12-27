import { MessageSourcePreview } from '../../src/features/telegraph/memory/MessageSourcePreview.tsx';
import { MemoryItemMedia } from '../../src/features/memories/MemoryItemMedia.tsx';
/**
 * Memory detail screen — /memory/:id
 *
 * Loads the memory and renders all attached photos/videos in a scrollable
 * view. Owners see a delete-item button on each photo and a delete-memory
 * option in the header.
 */
import React, { useCallback, useRef, useState } from 'react';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { currentSocialVersion, useSocialVersion } from '../../src/hooks/useSocialVersion.ts';
import { captureObservedOwnerSnapshot } from '../../src/services/observedOwnerSnapshot.ts';
import type { MemoryDetailAccess } from '../../src/services/memoryOwnerRequest.ts';
import {
  View, Text, Pressable,
  StyleSheet, ActivityIndicator, Alert, Dimensions,
} from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { CachedImage } from '../../src/components/CachedImage';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft, Trash2, Globe, Users, Lock, Eye,
  MoreHorizontal, Plus, CalendarDays, MapPin, Search, Flag,
} from 'lucide-react-native';
import { color, space, radius, type as t } from '../../src/theme/tokens';
import {
  getMemory, deleteMemoryItem, deleteMemory,
  addMemoryItem, type Memory, type MemoryItem,
} from '../../src/services/memories';
import { MemorySocialBar } from '../../src/features/memories/social/MemorySocialBar.tsx';
import { useSession } from '../../src/context/SessionContext';
import { useMediaPicker } from '../../src/hooks/useMediaPicker.ts';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { PlainBottomFiller } from '../../src/hooks/useBottomInset'; import { errorCopy } from '../../src/lib/errorCopy.ts';
import { useMemoryViewedTelemetry } from '../../src/features/passport/useMemoryViewedTelemetry.ts'; import { MEMORY_TYPE_LABELS, isMemoryType, memoryPlaceLine } from '../../src/features/memories/canonical/memoryCanonical.ts'; // H40/H71; on this line so no cited line moves

const { width: SCREEN_W } = Dimensions.get('window');

// ── Helpers ───────────────────────────────────────────────────────────────────

function visibilityLabel(v: string): string {
  if (v === 'public')       return 'Public';
  if (v === 'friends_only') return 'Friends';
  if (v === 'trip_crew')    return 'Trip crew';
  if (v === 'circle_only')  return 'Circle';
  if (v === 'only_me')      return 'Only me';
  return v;
}

function VisibilityIcon({ v }: { v: string }) {
  const sz = 13;
  if (v === 'public')       return <Globe  size={sz} color={color.success} />;
  if (v === 'friends_only') return <Users  size={sz} color={color.signal} />;
  if (v === 'trip_crew')    return <Eye    size={sz} color={color.deep} />;
  if (v === 'only_me')      return <Lock   size={sz} color={color.mute} />;
  return <Lock size={sz} color={color.mute} />;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function MemoryDetailScreen() {
  const { id, action } = useLocalSearchParams<{ id: string; action?: string }>();
  const { userId } = useSession();
  const scope = usePrivateSurfaceKey();
  // A route can survive foregrounding or a new sign-in. Its automatic
  // suggestion belongs only to the original visit and runs at most once.
  const visit = useRef({ id, action, scope, used: false });
  if (visit.current.id !== id || visit.current.action !== action) visit.current = { id, action, scope, used: false };
  const social = useSocialVersion(), { report, sheet } = usePageReport('memory', JSON.stringify([id, userId, scope]));
  return <><MemoryDetail key={JSON.stringify([id, userId, scope, social])}
    id={typeof id === 'string' ? id : ''} userId={userId ?? null} social={social} requestedAction={action}
    claimAction={() => {
      if (visit.current.used || visit.current.scope !== scope || visit.current.id !== id) return false;
      visit.current.used = true;
      return true;
    }} onReport={report} />{sheet}</>;
}

function MemoryDetail({ id, userId, social, requestedAction, claimAction, onReport }: {
  id: string; userId: string | null; social: number; requestedAction?: string; claimAction: () => boolean; onReport: ReturnType<typeof usePageReport>['report'];
}) {
  const { pickMedia } = useMediaPicker();
  const insets = useSafeAreaInsets();
  const navBarScrollHandler = useNavBarScrollHandler();

  const [memory, setMemory] = useState<Memory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [addingMedia, setAddingMedia] = useState(false);
  const [selection, setSelection] = useState<{
    id: string; updatedAt: Memory['updatedAt']; count: number;
    assets: NonNullable<Awaited<ReturnType<typeof pickMedia>>>;
  }>();
  const picking = useRef(false);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);

  const isOwner = memory?.ownerId === userId;

  // ── Load ────────────────────────────────────────────────────────────────────

  const currentRequest = useRef<AbortController | null>(null);
  const [access, setAccess] = useState<MemoryDetailAccess>();
  const [tagLookup, setTagLookup] = useState(false);
  const focused = useRef(false);
  const load = useCallback(async () => {
    if (!focused.current) return;
    currentRequest.current?.abort();
    setMemory(null);
    setTagLookup(false);
    setAccess(undefined);
    if (!id || !userId) {
      setError(!id ? 'Memory not found' : 'Sign in to view this Memory.');
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    currentRequest.current = controller;
    const viewer = captureObservedOwnerSnapshot();
    const read = { viewerId: userId, signal: controller.signal, isCurrent: () =>
      focused.current && !controller.signal.aborted && currentSocialVersion() === social && (!viewer || viewer.isCurrent()) };
    setLoading(true);
    setError('');
    const result = await getMemory(id, undefined, read);
    if (!read.isCurrent()) return;
    setLoading(false);
    setAccess(read);
    if (!result.ok) {
      setTagLookup(result.tagLookup === true);
      setError(errorCopy(result.message, 'This Memory could not be loaded. Please try again.'));
      return;
    }
    setMemory(result.memory);
  }, [id, userId, social]);

  usePrivateFocusEffect(useCallback(() => {
    focused.current = true;
    void load();
    return () => {
      focused.current = false;
      currentRequest.current?.abort();
      setMemory(null);
      setAccess(undefined);
      setLoading(true);
      setAddingMedia(false);
    };
  }, [load]));

  // Only the server-resolved survivor is counted for a merged Memory.
  useMemoryViewedTelemetry(memory?.id ?? null, !!memory);

  // ── Owner actions menu ──────────────────────────────────────────────────────

  const handleOwnerMenu = useCallback(() => {
    if (!memory || !access?.isCurrent() || !isOwner) return;
    Alert.alert('Memory options', undefined, [
      {
        text: 'Edit',
        onPress: () => access.isCurrent() && router.push({ pathname: '/memory/edit' as any, params: { id: memory.id } }),
      },
      {
        text: 'Delete', style: 'destructive',
        onPress: () => {
          if (!access.isCurrent()) return;
          Alert.alert(
            'Delete memory?',
            'This will permanently remove the memory and all its photos.',
            [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Delete', style: 'destructive',
                onPress: async () => {
                  if (!access.isCurrent()) return;
                  const del = await deleteMemory(memory.id, { access }); // HM-F09: a refused delete is said, not hidden behind router.back()
                  if (!access.isCurrent()) return;
                  if (del.ok) returnFromMemory(); else Alert.alert('Could not delete', 'The memory was not deleted. Please try again.');
                },
              },
            ],
          );
        },
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }, [memory, access, isOwner]);

  // ── Delete item ─────────────────────────────────────────────────────────────

  const handleDeleteItem = useCallback((item: MemoryItem) => {
    if (!memory || !access?.isCurrent() || !isOwner) return;
    Alert.alert('Remove photo?', undefined, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove', style: 'destructive',
        onPress: async () => {
          if (!access.isCurrent()) return;
          setDeletingItemId(item.id);
          const res = await deleteMemoryItem(memory.id, item.id, { access });
          if (!access.isCurrent()) return;
          setDeletingItemId(null);
          if (res.ok) {
            setMemory((prev) => {
              if (!prev) return prev;
              return { ...prev, items: (prev.items ?? []).filter((i) => i.id !== item.id) };
            });
          } else {
            Alert.alert('Could not remove', 'Something went wrong. Please try again.');
          }
        },
      },
    ]);
  }, [memory, access, isOwner]);

  // ── Add media ───────────────────────────────────────────────────────────────

  const handleAddMedia = useCallback(async () => {
    if (!memory || !access?.isCurrent() || !isOwner) return;

    if (picking.current) return;
    picking.current = true;
    const count = memory.items?.length ?? 0;
    try {
      const assets = await pickMedia({
        title: 'Add to memory',
        mediaTypes: ['images', 'videos'],
        allowsMultipleSelection: true,
        quality: 0.85,
        selectionLimit: Math.max(1, 10 - count),
      });
      if (assets?.length) setSelection({ id: memory.id, updatedAt: memory.updatedAt, count, assets });
    } finally {
      picking.current = false;
    }
  }, [memory, access, isOwner, pickMedia]);

  // A native photo picker can temporarily background the app. Hold just the
  // selection in this keyed screen until the same owner and revision return.
  React.useEffect(() => {
    if (!selection || loading) return;
    setSelection(undefined);
    const currentCount = memory?.items?.length ?? 0;
    if (!memory || !access?.isCurrent() || !isOwner || memory.id !== selection.id) return;
    if (selection.updatedAt !== memory.updatedAt || selection.count !== currentCount || currentCount + selection.assets.length > 10) {
      Alert.alert('Memory changed', 'Check the current photos and choose again.');
      return;
    }
    setAddingMedia(true);
    const { assets } = selection;
    void Promise.allSettled(
      assets.map((asset, i) => {
        const mediaType = asset.mimeType ?? (asset.type === 'video' ? 'video/mp4' : 'image/jpeg');
        return addMemoryItem(memory.id, asset.uri, mediaType, null, currentCount + i, { access });
      }),
    ).then(results => {
      if (!access.isCurrent()) return;
      const newItems: MemoryItem[] = results
        .filter((r): r is PromiseFulfilledResult<{ ok: true; item: MemoryItem }> =>
          r.status === 'fulfilled' && r.value.ok)
        .map((r) => r.value.item);

      if (newItems.length > 0) {
        setMemory((prev) => {
          if (!prev) return prev;
          return { ...prev, items: [...(prev.items ?? []), ...newItems] };
        });
      }

      const failures = results.length - newItems.length;
      if (failures > 0) {
        Alert.alert('Upload issue', `${failures === 1 ? 'One photo' : `${failures} photos`} could not be uploaded. Please try again.`);
      }

      setAddingMedia(false);
    });
  }, [selection, loading, memory, access, isOwner]);


  // ── Render ──────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <View style={[s.centered, { paddingTop: insets.top }]}>
        <ActivityIndicator color={color.signal} /><GoBackLink />
      </View>
    );
  }

  if (error || !memory || !access) {
    return (
      <View style={[s.centered, { paddingTop: insets.top }]}>
        <Text style={s.errorText}>{error || 'Memory not found'}</Text>
        {tagLookup && access ? <MemoryTagConsentFallback memoryId={id} viewerId={userId} access={access} /> : null}
        {id && userId ? <Pressable accessibilityRole="button" accessibilityLabel="Retry" onPress={load} style={s.backLink}>
          <Text style={s.backLinkText}>Retry</Text>
        </Pressable> : null}
        {/* Shown in every one of these states: signed out, missing, withdrawn
            or unreadable, it is the only way off the screen. */}
        <GoBackLink />
      </View>
    );
  }

  const items = memory.items ?? [];

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      {/* Header */}
      <View style={[s.header, { paddingTop: insets.top + space.sm }]}>
        <Pressable onPress={returnFromMemory} hitSlop={11} accessibilityRole="button" accessibilityLabel="Back">
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={s.headerTitle} numberOfLines={1}>
          {memory.title ?? 'Memory'}
        </Text>
        {/* §15 retrieval, reachable.
          *
          * `/memory/search` was mounted and registered and navigated to by
          * NOTHING, so `POST /api/memories/search` had a complete client and no
          * person could open it. It lives here rather than on the Passport
          * Memories tab on purpose: that tab renders `passport_memories`, a
          * different table with different ids, and a search box there would
          * return hits the tab cannot show. This screen reads `GET
          * /api/memories/:id` — the same corpus the search searches, and the
          * screen the search's own results navigate into. */}
        <Pressable
          onPress={() => router.push('/memory/search' as any)}
          hitSlop={8}
          testID="memory-search-entry"
          accessibilityRole="button"
          accessibilityLabel="Search your memories"
        >
          <Search size={20} color={color.ink} />
        </Pressable>
        {isOwner ? (
          <Pressable onPress={handleOwnerMenu} hitSlop={8} testID="memory-owner-menu" accessibilityRole="button" accessibilityLabel="Memory options">
            <MoreHorizontal size={22} color={color.ink} />
          </Pressable>
        ) : (
          <Pressable onPress={() => onReport({ subjectId: memory.id, subjectUserId: memory.ownerId, subjectName: memory.owner ? primaryIdentityText(memory.owner) : null })} hitSlop={8} style={{ marginLeft: space.lg }} testID="memory-report" accessibilityRole="button" accessibilityLabel="Report this memory"><Flag size={20} color={color.ink} /></Pressable>
        )}
      </View>

      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl }}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
      >

        {isOwner && memory.telegraphSource !== false && memory.telegraphSource !== undefined ? <MessageSourcePreview memoryId={memory.id} /> : null}

        {/* Media items */}
        {items.length > 0 ? (
          <View>
            {items.map((item) => (
              <View key={item.id} style={s.mediaItem}>
                <MemoryItemMedia item={item} ownerId={memory.ownerId} memoryId={memory.id} isOwner={isOwner} style={s.mediaImage} />
                {item.caption ? (
                  <Text style={s.mediaCaption}>{item.caption}</Text>
                ) : null}
                {isOwner && (
                  <Pressable accessibilityRole="button" accessibilityLabel="Delete memory item" accessibilityState={{ busy: deletingItemId === item.id }}
                    style={s.deleteItemBtn}
                    onPress={() => handleDeleteItem(item)}
                    hitSlop={4}
                    disabled={deletingItemId === item.id}
                  >
                    {deletingItemId === item.id
                      ? <ActivityIndicator size="small" color="#fff" />
                      : <Trash2 size={15} color="#fff" />}
                  </Pressable>
                )}
              </View>
            ))}
          </View>
        ) : (
          <View style={s.emptyMedia}>
            <Text style={s.emptyMediaText}>No photos yet</Text>
          </View>
        )}

        {/* Add media button (owner + under limit) */}
        {isOwner && items.length < 10 && (
          <Pressable accessibilityRole="button" accessibilityLabel={addingMedia ? 'Uploading…' : 'Add photos'} accessibilityState={{ busy: addingMedia }}
            style={[s.addMoreBtn, addingMedia && s.addMoreBtnDisabled]}
            onPress={handleAddMedia}
            disabled={addingMedia}
          >
            {addingMedia
              ? <ActivityIndicator size="small" color={color.signal} />
              : <Plus size={18} color={color.signal} />}
            <Text style={s.addMoreText}>
              {addingMedia ? 'Uploading…' : 'Add photos'}
            </Text>
          </Pressable>
        )}

        {/* Meta block */}
        <View style={s.meta}>
          {/* Owner */}
          {memory.owner && (
            <Text style={s.ownerText}>
              {memory.owner.name ?? memory.owner.handle ?? 'Unknown'}
            </Text>
          )}

          {/* Title */}
          {memory.title && (
            <Text style={s.titleText}>{memory.title}</Text>
          )}

          {/* Caption */}
          {memory.caption && (
            <Text style={s.captionText}>{memory.caption}</Text>
          )}

          {/* Location — §9 (census H71): the place's name as it was when this happened, when the server serves it */}
          {(memory.locationCity || memory.locationCountry || memory.placeDisplayNameAtOccurrence) && (() => {
            // Only a canonical id, a city or a country identifies a place. The
            // name it had when this happened does not, so with none of those
            // the label stays readable and does nothing when pressed.
            const placeTarget = memoryPlaceTarget(memory);
            return placeTarget ? (
              <Pressable
                style={s.locationRow}
                onPress={() => router.push({ pathname: '/memory/location' as any, params: placeRouteParams(placeTarget) })}
                hitSlop={6}
                accessibilityRole="link"
                accessibilityLabel={`Memories from ${placeTarget.label}`} accessibilityValue={{ text: memoryPlaceLine(memory) }}
              >
                <MapPin size={13} color={color.signal} />
                <Text style={[s.locationText, s.locationTextTappable]} testID="memory-detail-place-line">
                  {memoryPlaceLine(memory)}
                </Text>
              </Pressable>
            ) : (
              <View style={s.locationRow}>
                <MapPin size={13} color={color.mute} />
                <Text style={s.locationText} testID="memory-detail-place-line">{memoryPlaceLine(memory)}</Text>
              </View>
            );
          })()}

          {/* Metadata row */}
          <View style={s.metaRow}>
            <VisibilityIcon v={memory.visibility} />
            <Text style={s.metaChip}>{visibilityLabel(memory.visibility)}</Text>
            <Text style={s.metaDot}>·</Text>
            <CalendarDays size={13} color={color.mute} />
            <Text style={s.metaChip}>{formatDate(memory.createdAt)}</Text>
            {isMemoryType(memory.memoryType) ? (
              <>
                <Text style={s.metaDot}>·</Text>
                <Text style={s.metaChip} testID="memory-detail-type">{MEMORY_TYPE_LABELS[memory.memoryType]}</Text>
              </>
            ) : null}
          </View>

          {/* Like / save / share (HM-F09, HM-F13), people (HM-F12), own history (HM-F11) */}
          {userId && isOwner ? <MemoryResurfacingControl ownerId={userId} memoryId={memory.id} /> : null}
          {userId ? <RememberTogetherPanel memoryId={memory.id} viewerId={userId} access={access} /> : null}
          <MemorySocialBar key={memory.id} memory={memory} isOwner={isOwner} access={access} />
          {/* §14 Executable Memories: Do this again / Add to trip / Take me back, compiled against the world now */}
          <MemoryActionBar memoryId={memory.id} access={access} claimAction={claimAction} autoAction={isAutoAction(requestedAction) ? requestedAction : null} />
          <MemoryParticipantsSection
            memoryId={memory.id}
            participants={(memory as MemoryWithParticipants).tags ?? []}
            anonymousCount={(memory as MemoryWithParticipants).anonymousParticipants ?? 0}
            viewerId={userId} isOwner={isOwner} onChanged={load} access={access}
          />
          <MemoryBrowseLinks memory={memory} isOwner={isOwner} />
          {/* The like writes memory_likes through useMemoryLike — see MemorySocialBar. */}
        </View>

        <PlainBottomFiller />
      </FormScrollView>

    </View>
  );
}

const s = StyleSheet.create({
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: color.paper },
  errorText: { ...(t.body as object), color: color.mute, textAlign: 'center', margin: space.xl },
  backLink: { marginTop: space.md },
  backLinkText: { ...(t.body as object), color: color.signal },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderBottomWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  headerTitle: { ...(t.bodyStrong as object), color: color.ink, flex: 1, marginHorizontal: space.md },

  mediaItem: {
    position: 'relative',
    borderBottomWidth: 1,
    borderColor: color.haze,
  },
  mediaImage: {
    width: SCREEN_W,
    height: SCREEN_W,
  },
  mediaFallback: {
    backgroundColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mediaFallbackText: {
    ...(t.small as object),
    color: color.mute,
  },
  mediaCaption: {
    ...(t.small as object),
    color: color.mute,
    padding: space.md,
    backgroundColor: color.paperRaised,
  },
  deleteItemBtn: {
    position: 'absolute',
    top: space.sm,
    right: space.sm,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: radius.pill,
    padding: 7,
  },

  emptyMedia: {
    height: 160,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.haze,
  },
  emptyMediaText: { ...(t.body as object), color: color.faint },

  addMoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    borderBottomWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  addMoreBtnDisabled: { opacity: 0.5 },
  addMoreText: { ...(t.body as object), color: color.signal, fontWeight: '600' },

  meta: {
    padding: space.lg,
    gap: space.sm,
  },
  ownerText: { ...(t.small as object), color: color.mute, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  titleText: { ...(t.title as object), color: color.ink },
  captionText: { ...(t.body as object), color: color.ink, lineHeight: 22 },

  locationRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  locationText: { ...(t.small as object), color: color.mute },
  locationTextTappable: { color: color.signal },

  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: space.xs },
  metaChip: { ...(t.small as object), color: color.mute },
  metaDot: { ...(t.small as object), color: color.faint },

  likeRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: space.sm },
  likeCount: { ...(t.small as object), color: color.mute },
});

import { memoryPlaceTarget, placeRouteParams } from '../../src/features/memories/memoryPlaceTarget.ts'; // on the tail so no cited line moves
// Testing mode WP-06. Imported at the TAIL so no line above moves; ESM hoists them.
import { MemoryParticipantsSection, MemoryTagConsentFallback } from '../../src/features/memories/social/MemoryParticipantsSection.tsx';
import { MemoryBrowseLinks } from '../../src/features/memories/social/MemoryBrowseLinks.tsx';
import type { MemoryWithParticipants } from '../../src/services/memorySocial.ts';
import { MemoryActionBar, isAutoAction } from '../../src/features/memories/actions/MemoryActionBar.tsx';
import { MemoryResurfacingControl } from '../../src/features/memories/MemoryResurfacingControl.tsx';
import { RememberTogetherPanel } from '../../src/features/memories/RememberTogetherPanel.tsx'; import { usePageReport } from '../../src/hooks/usePageReport.tsx'; import { primaryIdentityText } from '../../src/lib/displayIdentity.ts'; // §5 (census H53): appended so no cited line moves

/** A Memory opened from a shared link is the only screen in the stack. */
function returnFromMemory() {
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)/');
}

function GoBackLink() {
  return (
    <Pressable onPress={returnFromMemory} accessibilityRole="button" accessibilityLabel="Go back" style={s.backLink}>
      <Text style={s.backLinkText}>Go back</Text>
    </Pressable>
  );
}
