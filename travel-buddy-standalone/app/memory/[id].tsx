import { MessageSourcePreview } from '../../src/features/telegraph/memory/MessageSourcePreview.tsx';
import { MemoryItemMedia, isPhotoItem } from '../../src/features/memories/MemoryItemMedia.tsx';
/**
 * Memory detail screen — /memory/:id
 *
 * A page of an album. The first photo fills the top of the phone with the name
 * of the memory on it, then come the words, whose it is, the place, what can be
 * done with it, the other photos and videos, and the people. Owners see a
 * delete-item button on each photo and a delete-memory option in the header.
 */
import React, { useCallback, useRef, useState } from 'react';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { currentSocialVersion, useSocialVersion } from '../../src/hooks/useSocialVersion.ts';
import { captureObservedOwnerSnapshot } from '../../src/services/observedOwnerSnapshot.ts';
import type { MemoryDetailAccess } from '../../src/services/memoryOwnerRequest.ts';
import {
  View, Text, Pressable,
  StyleSheet, ActivityIndicator, Alert, useWindowDimensions,
} from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router'; import { clearPostAuthRedirect, getPostAuthRedirect, setPostAuthRedirect } from '../../src/lib/postAuthRedirect.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Trash2, Globe, Users, UsersRound, Lock, Plane, CloudOff,
  MoreHorizontal, Plus, MapPin, Search, Flag, ChevronRight, Tag,
} from 'lucide-react-native';
import { brand, corner } from '../../src/theme/brand';
import { avatar } from '../../src/theme/tokens';
import {
  getMemory, deleteMemoryItem, deleteMemory,
  addMemoryItem, type Memory, type MemoryItem,
} from '../../src/services/memories';
import { MemorySocialBar } from '../../src/features/memories/social/MemorySocialBar.tsx';
import { useSession } from '../../src/context/SessionContext';
import { useMediaPicker } from '../../src/hooks/useMediaPicker.ts';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { PlainBottomFiller } from '../../src/hooks/useBottomInset'; import { errorCopy } from '../../src/lib/errorCopy.ts';
import { useMemoryViewedTelemetry } from '../../src/features/passport/useMemoryViewedTelemetry.ts'; import { MEMORY_TYPE_LABELS, isMemoryType, memoryPlaceLine } from '../../src/features/memories/canonical/memoryCanonical.ts'; // H40/H71
import { Avatar } from '../../src/components/ui/Avatar.tsx';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { TicketShape } from '../../src/components/ui/Ticket.tsx';
import { TiltHeading } from '../../src/components/ui/TiltHeading.tsx';
import { PassportCover } from '../../src/components/passport/PassportCover.tsx';
import { AlbumEmpty, AlbumPart, lastWordHangs, nameSize } from '../../src/features/memories/album.tsx';
import { album } from '../../src/features/memories/albumLook.ts';
import { BOOK_COLUMN, BOOK_PAD, BookBar, BookButton, BookWaiting, bookBarHeight, useRaisedBar } from '../../src/features/passport/book.tsx';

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
  const Icon = v === 'public' ? Globe : v === 'friends_only' ? Users : v === 'circle_only' ? UsersRound : v === 'trip_crew' ? Plane : Lock;
  return <Icon size={17} color={brand.ink} strokeWidth={2.3} />;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

/** The photos after the first one: alone and wide, or two beside each other. A video, a kept post and a photo with words under it stand alone. */
function spreads(items: MemoryItem[]): MemoryItem[][] {
  const pages: MemoryItem[][] = [];
  for (let i = 0; i < items.length;) {
    let end = i;
    while (end < items.length && isPhotoItem(items[end]!) && !items[end]!.caption) end += 1;
    const run = items.slice(i, end);
    if (!run.length) { pages.push([items[i]!]); i += 1; continue; }
    if (run.length % 2) pages.push([run.shift()!]);
    while (run.length) pages.push(run.splice(0, 2));
    i = end;
  }
  return pages;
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
  const { width: windowWidth, height: windowHeight, fontScale } = useWindowDimensions();
  // On a computer the page stands beside the menu, so its width is measured.
  const [width, setWidth] = useState(Math.min(windowWidth, BOOK_COLUMN));
  const photoHeight = Math.round(Math.min(width * 1.28, windowHeight * 0.68, 660));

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
  // Only a photo can fill the top of the page. A video needs its controls, and a kept post its words.
  const opening = memory?.items?.[0] && isPhotoItem(memory.items[0]) ? memory.items[0] : null;
  const { raised, onScroll } = useRaisedBar(useNavBarScrollHandler(), opening ? photoHeight - bookBarHeight(insets.top) - 40 : 12);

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
    if (getPostAuthRedirect() === `/memory/${encodeURIComponent(id)}`) clearPostAuthRedirect(); // signed in and back on the memory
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
      <View style={s.page}>
        <FrontStatusBar style="light" />
        <View style={[s.waiting, { height: photoHeight }]} />
        <View style={s.column}><BookWaiting label="Loading this memory" rows={2} tall={0} /></View>
        <BookBar name="Memory" onBack={returnFromMemory} raised={false} />
      </View>
    );
  }

  if (error || !memory || !access) {
    return (
      <View style={s.page}>
        <FrontStatusBar style="light" />
        <FormScrollView contentContainerStyle={{ paddingTop: bookBarHeight(insets.top) + 12, paddingBottom: insets.bottom + 32 }}>
          <View style={s.column}>
            <AlbumEmpty icon={CloudOff} title={error || 'Memory not found'} failed
              action={!id ? undefined : userId ? { label: 'Retry', onPress: () => { void load(); } } : { label: 'Sign in', onPress: () => { setPostAuthRedirect(`/memory/${encodeURIComponent(id)}`); router.replace('/(auth)/sign-in'); } }} />
            {tagLookup && access ? <View style={s.consent}><MemoryTagConsentFallback memoryId={id} viewerId={userId} access={access} /></View> : null}
          </View>
        </FormScrollView>
        {/* Shown in every one of these states: signed out, missing, withdrawn
            or unreadable, it is the only way off the screen. */}
        <BookBar name="Memory" onBack={returnFromMemory} raised />
      </View>
    );
  }

  const items = memory.items ?? [];
  const pages = spreads(opening ? items.slice(1) : items);
  const name = lastWordHangs(memory.title ?? 'Memory');
  const date = formatDate(memory.createdAt);

  /** A photo of the owner carries the button that removes it. */
  const removeButton = (item: MemoryItem, style: object) => isOwner ? (
    <Pressable accessibilityRole="button" accessibilityLabel="Delete memory item" accessibilityState={{ busy: deletingItemId === item.id }}
      style={({ pressed }) => [s.remove, style, pressed && album.pressed]}
      onPress={() => handleDeleteItem(item)}
      hitSlop={6}
      disabled={deletingItemId === item.id}
    >
      {deletingItemId === item.id
        ? <ActivityIndicator size="small" color={brand.paper} />
        : <Trash2 size={19} color={brand.paper} strokeWidth={2.2} />}
    </Pressable>
  ) : null;

  return (
    <View style={s.page}>
      <FrontStatusBar style="light" />
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        onScroll={onScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
      >
        <View style={s.column} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>

          {/* The photo and the name of the memory on it. The photo opens full screen, so nothing over it takes a touch. */}
          {opening ? (
            <View style={[s.opening, { height: photoHeight }]}>
              <MemoryItemMedia item={opening} ownerId={memory.ownerId} memoryId={memory.id} isOwner={isOwner} style={StyleSheet.absoluteFill} mark={false} />
              <LinearGradient colors={['rgba(20,20,22,0.5)', 'rgba(20,20,22,0)']} style={[s.clockShade, { height: bookBarHeight(insets.top) + 40 }]} pointerEvents="none" />
              <LinearGradient colors={['rgba(20,20,22,0)', 'rgba(20,20,22,0.55)', 'rgba(20,20,22,0.88)']} style={s.footShade} pointerEvents="none" />
              <View style={[s.name, isOwner && s.nameBesideButton]} pointerEvents="none">
                <TiltHeading lead={name.lead} accent={name.accent} size={Math.round(nameSize(name, width - (isOwner ? 100 : 44)) / Math.max(1, Math.min(fontScale, 1.35)))} color={brand.paper} />
                <Text style={s.date}>{date}</Text>
              </View>
              {removeButton(opening, s.removeOpening)}
            </View>
          ) : (
            <PassportCover lead={name.lead} accent={name.accent} style={s.cover} header={<View style={{ height: bookBarHeight(insets.top) }} />}>
              <Text style={[s.date, s.dateOnCover]}>{date}</Text>
            </PassportCover>
          )}

          <View style={s.words}>
            {opening?.caption ? <Text style={album.quiet}>{opening.caption}</Text> : null}

            {/* Whose it is, and who can see it */}
            <View style={s.whose}>
              {memory.owner ? <Avatar uri={memory.owner.avatarUrl} name={primaryIdentityText(memory.owner, 'Unknown')} size={52} /> : null}
              <View style={album.grow}>
                {memory.owner && (
                  <Text style={album.strong}>
                    {primaryIdentityText(memory.owner, 'Unknown')}
                  </Text>
                )}
                <View style={s.facts}>
                  <View style={s.fact}><VisibilityIcon v={memory.visibility} /><Text style={s.factText}>{visibilityLabel(memory.visibility)}</Text></View>
                  {isMemoryType(memory.memoryType) ? (
                    <View style={s.fact}><Tag size={16} color={brand.ink} strokeWidth={2.3} /><Text style={s.factText} testID="memory-detail-type">{MEMORY_TYPE_LABELS[memory.memoryType]}</Text></View>
                  ) : null}
                </View>
              </View>
            </View>

            {/* Caption */}
            {memory.caption && (
              <Text style={s.caption}>{memory.caption}</Text>
            )}

            {/* Location: §9 (census H71), the place's name as it was when this happened, when the server serves it */}
            {(memory.locationCity || memory.locationCountry || memory.placeDisplayNameAtOccurrence) && (() => {
              // Only a canonical id, a city or a country identifies a place. The
              // name it had when this happened does not, so with none of those
              // the label stays readable and does nothing when pressed.
              const placeTarget = memoryPlaceTarget(memory);
              const pin = (
                <View style={s.pin}>
                  <View style={StyleSheet.absoluteFill}><TicketShape width={62} height={46} tilted /></View>
                  <View style={s.over}><MapPin size={24} color={brand.ink} strokeWidth={2.3} /></View>
                </View>
              );
              return placeTarget ? (
                <Pressable
                  style={({ pressed }) => [s.place, pressed && album.pressed]}
                  onPress={() => router.push({ pathname: '/memory/location' as any, params: placeRouteParams(placeTarget) })}
                  accessibilityRole="link"
                  accessibilityLabel={`Memories from ${placeTarget.label}`} accessibilityValue={{ text: memoryPlaceLine(memory) }}
                >
                  {pin}
                  <Text style={s.placeText} testID="memory-detail-place-line">
                    {memoryPlaceLine(memory)}
                  </Text>
                  <ChevronRight size={24} color={brand.ink} strokeWidth={2.3} />
                </Pressable>
              ) : (
                <View style={s.place}>
                  {pin}
                  <Text style={s.placeText} testID="memory-detail-place-line">{memoryPlaceLine(memory)}</Text>
                </View>
              );
            })()}

            {/* Like / save / share (HM-F09, HM-F13). The like writes memory_likes through useMemoryLike, see MemorySocialBar. */}
            <MemorySocialBar key={memory.id} memory={memory} isOwner={isOwner} access={access} />
            {/* §14 Executable Memories: Do this again / Add to trip / Take me back, compiled against the world now */}
            <MemoryActionBar memoryId={memory.id} access={access} claimAction={claimAction} autoAction={isAutoAction(requestedAction) ? requestedAction : null} />
          </View>

          {/* The rest of the album */}
          {pages.map((page) => page.length === 2 ? (
            <View key={page[0]!.id} style={s.pair}>
              {page.map((item) => (
                <View key={item.id} style={s.half}>
                  <MemoryItemMedia item={item} ownerId={memory.ownerId} memoryId={memory.id} isOwner={isOwner} style={[s.photo, { height: Math.round((width - 40 - 10) / 2 * 1.3) }]} mark={false} />
                  {removeButton(item, s.removeHere)}
                </View>
              ))}
            </View>
          ) : (
            <View key={page[0]!.id} style={s.alone}>
              <MemoryItemMedia item={page[0]!} ownerId={memory.ownerId} memoryId={memory.id} isOwner={isOwner} style={[s.photo, { height: Math.round((width - 40) * 0.86) }]} />
              {page[0]!.caption ? (
                <Text style={[album.quiet, s.under]}>{page[0]!.caption}</Text>
              ) : null}
              {removeButton(page[0]!, s.removeHere)}
            </View>
          ))}

          {/* Add media button (owner + under limit) */}
          {items.length === 0 || (isOwner && items.length < 10) ? (
            <View style={items.length ? s.add : s.emptyMedia}>
              {items.length === 0 ? <Text style={s.emptyMediaText}>No photos yet</Text> : null}
              {isOwner ? (
                <Pressable accessibilityRole="button" accessibilityLabel={addingMedia ? 'Uploading…' : 'Add photos'} accessibilityState={{ busy: addingMedia }}
                  style={({ pressed }) => [album.button, items.length ? album.soft : album.ink, addingMedia && album.off, pressed && album.pressed]}
                  onPress={handleAddMedia}
                  disabled={addingMedia}
                >
                  {addingMedia
                    ? <ActivityIndicator size="small" color={items.length ? brand.ink : brand.paper} />
                    : <Plus size={20} color={items.length ? brand.ink : brand.paper} strokeWidth={2.5} />}
                  <Text style={[album.buttonText, !items.length && album.onInk]}>
                    {addingMedia ? 'Uploading…' : 'Add photos'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {isOwner && memory.telegraphSource !== false && memory.telegraphSource !== undefined ? <View style={s.source}><MessageSourcePreview memoryId={memory.id} /></View> : null}

          {/* People (HM-F12), then own history (HM-F11) */}
          <View style={s.after}>
            <MemoryParticipantsSection
              memoryId={memory.id}
              participants={(memory as MemoryWithParticipants).tags ?? []}
              anonymousCount={(memory as MemoryWithParticipants).anonymousParticipants ?? 0}
              viewerId={userId} isOwner={isOwner} onChanged={load} access={access}
            />
            {userId ? <RememberTogetherPanel memoryId={memory.id} viewerId={userId} access={access} /> : null}
            {userId && isOwner ? <MemoryResurfacingControl ownerId={userId} memoryId={memory.id} /> : null}
          </View>
          <AlbumPart title="Keep looking back" style={s.browse}>
            <MemoryBrowseLinks memory={memory} isOwner={isOwner} />
          </AlbumPart>
        </View>

        <PlainBottomFiller />
      </FormScrollView>

      <BookBar name={memory.title ?? 'Memory'} quietName onBack={returnFromMemory} backLabel="Back" raised={raised} right={
        /* §15 retrieval, reachable.
          *
          * `/memory/search` was mounted and registered and navigated to by
          * NOTHING, so `POST /api/memories/search` had a complete client and no
          * person could open it. It lives here rather than on the Passport
          * Memories tab on purpose: that tab renders `passport_memories`, a
          * different table with different ids, and a search box there would
          * return hits the tab cannot show. This screen reads `GET
          * /api/memories/:id` — the same corpus the search searches, and the
          * screen the search's own results navigate into. */
        <View style={s.barButtons}>
          <BookButton icon={Search} label="Search your memories" onPress={() => router.push('/memory/search' as any)} testID="memory-search-entry" />
          {isOwner ? (
            <BookButton icon={MoreHorizontal} label="Memory options" onPress={handleOwnerMenu} testID="memory-owner-menu" style={s.barNext} />
          ) : (
            <BookButton icon={Flag} label="Report this memory" testID="memory-report" style={s.barNext}
              onPress={() => onReport({ subjectId: memory.id, subjectUserId: memory.ownerId, subjectName: memory.owner ? primaryIdentityText(memory.owner) : null })} />
          )}
        </View>
      } />
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  column: { width: '100%', maxWidth: BOOK_COLUMN, alignSelf: 'center' },
  waiting: { width: '100%', maxWidth: BOOK_COLUMN, alignSelf: 'center', backgroundColor: brand.ink, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  consent: { paddingHorizontal: BOOK_PAD, marginTop: 24 },
  barButtons: { flexDirection: 'row' },
  // The two also take the touches around themselves, so they stand as far apart as both reach.
  barNext: { marginLeft: 12 },

  opening: { overflow: 'hidden', borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8, backgroundColor: brand.ink },
  clockShade: { position: 'absolute', top: 0, left: 0, right: 0 },
  footShade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '62%' },
  name: { position: 'absolute', left: 22, right: 22, bottom: 24, gap: 8 },
  nameBesideButton: { right: 78 },
  date: { fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -0.3, color: brand.paper },
  dateOnCover: { paddingHorizontal: 24, marginTop: 8, color: brand.onInk },
  cover: { paddingBottom: 28 },

  words: { paddingHorizontal: BOOK_PAD, paddingTop: 22, paddingBottom: 12, gap: 20 },
  whose: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 2, marginTop: 2 },
  fact: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  factText: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  caption: { fontSize: 21, lineHeight: 30, fontWeight: '500', letterSpacing: -0.45, color: brand.ink },
  place: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 60 },
  pin: { width: 62, height: 46, alignItems: 'center', justifyContent: 'center' },
  over: { zIndex: 1 },
  placeText: { flex: 1, fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.6, color: brand.ink },

  alone: { marginHorizontal: BOOK_PAD, marginTop: 14 },
  pair: { flexDirection: 'row', gap: 10, marginHorizontal: BOOK_PAD, marginTop: 14 },
  half: { flex: 1 },
  photo: { width: '100%', borderRadius: corner.tile, overflow: 'hidden' },
  under: { marginTop: 9 },
  remove: {
    position: 'absolute', width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,20,22,0.72)',
  },
  removeHere: { top: 10, right: 10 },
  removeOpening: { right: 18, bottom: 24 },

  add: { marginHorizontal: BOOK_PAD, marginTop: 14 },
  emptyMedia: { marginHorizontal: BOOK_PAD, marginTop: 26, borderRadius: corner.tile, backgroundColor: brand.soft, padding: 22, gap: 14, alignItems: 'flex-start' },
  emptyMediaText: { fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.6, color: brand.ink },
  source: { marginHorizontal: BOOK_PAD - 16, marginTop: 18 },
  browse: { paddingHorizontal: BOOK_PAD },
  after: { paddingHorizontal: BOOK_PAD, marginTop: 34, gap: 26 },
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
  else router.replace('/(tabs)');
}
