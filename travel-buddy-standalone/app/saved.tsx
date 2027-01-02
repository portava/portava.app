/**
 * Saved — Collections hub screen.
 *
 * What is kept outside a collection is a wall of tiles, one for each kind. Below it the collections, as stacks of prints.
 * Tapping a collection opens its items list within the same screen.
 * The Saved places entry includes Discovery and map wishlist bookmarks.
 */
import React, { useState, useCallback, useRef } from 'react';
import { savedPlacePath } from '../src/lib/savedPlaceDestination.ts';
import { savedHashtagTarget } from '../src/services/hashtag';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts';
import {
  View, Text, ScrollView, FlatList, StyleSheet,
  ActivityIndicator, Pressable, Animated, Keyboard, BackHandler, useWindowDimensions,
} from 'react-native'; import { Modal, DraftDismiss, DraftInput, useDraftDismiss } from '../src/components/ui/Modal.tsx';
import { EmptyState } from '../src/components/ui/EmptyState';
import { ErrorState } from '../src/components/ui/ErrorState';
import { useFocusEffect, router } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppHeader } from '../src/components/ui/AppHeader';
import { color, space, avatar, layout } from '../src/theme/tokens';
import { brand, corner, voice } from '../src/theme/brand.ts';
import { choice, DANGER, field, sheet } from '../src/components/ui/formKit.tsx';
import { ShimmerBox } from '../src/components/ui/ShimmerBox.tsx'; import { ImagePressable } from '../src/components/ui/ImagePressable.tsx';
import { GLASS, MediaTile } from '../src/components/photoPage.tsx';
import { SavedListHead } from '../src/components/SavedListHead.tsx';
import { wall, WayTile } from '../src/components/WayTile.tsx';
import {
  readCollections, createCollection, deleteCollection, updateCollection,
  getCollectionItems,
  type Collection, type CollectionItem,
} from '../src/services/collections';
import { SavedGemsList } from '../src/components/SavedGemsList.tsx';
import { SavedPostsList } from '../src/components/SavedPostsList';
import { SaveToCollectionSheet } from '../src/components/SaveToCollectionSheet';
import { KeyboardSafeView } from '../src/components/ui/KeyboardSafeView.tsx';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../src/hooks/useNavBarCollapse';
import {
  Bookmark, BookmarkX, CalendarDays, EyeOff, Folder, FolderPlus, Gem, Hash, Image as ImageIcon, MapPin, Pencil, Plane, Trash2, User, X, type LucideIcon,
} from 'lucide-react-native';

// ── Suggested starter collections ────────────────────────────────────────────
const STARTER_SUGGESTIONS = ['Food', 'Nightlife', 'Beaches', 'Hidden Gems', 'Future Trips'];

// ── Entity type icon ──────────────────────────────────────────────────────────
const KIND_ICONS: Record<string, LucideIcon> = { place: MapPin, profile: User, hashtag: Hash, event: CalendarDays, trip: Plane, gem: Gem };

// ── Entity routing ───────────────────────────────────────────────────────────
function routeForItem(item: CollectionItem): string | null {
  switch (item.entityType) {
    case 'post':      return `/post/${item.entityId}`;
    case 'event':     return item.title?.trim() ? `/event/${encodeURIComponent(item.entityId)}` : null;
    case 'trip':      return `/trip/${item.entityId}`;
    // entityId is the profile's user id (uuid) — the /u/ route resolves
    // uuid params to the canonical handle via its UuidHandleRedirect fallback.
    case 'profile':   return `/u/${item.entityId}`;
    case 'place': {
      const { placeId, placeKey } = item;
      if (!item.title?.trim() || !placeId) return null;
      return savedPlacePath(placeId, 'place', { placeId, key: placeKey ?? placeId });
    }
    case 'hashtag': {
      const tag = savedHashtagTarget(item.hashtagSlug, item.entityId);
      return tag ? `/hashtag/${tag.slug}?savedHashtagId=${tag.id}` : null;
    }
    case 'memory':    return `/memory/${encodeURIComponent(item.entityId)}`;
    case 'gem':       return item.title?.trim() ? `/gems/${encodeURIComponent(item.entityId)}` : null;
    case 'highlight': return `/highlights/${encodeURIComponent(item.entityId)}`;
    default:          return null;
  }
}

/** With large letters half a line holds no words: the tiles then stand one below the other. */
const useOneByOne = () => useWindowDimensions().fontScale > 1.3;

// ── Collection grid card ──────────────────────────────────────────────────────
interface CollectionCardProps {
  col: Collection;
  onPress: () => void;
  onDelete?: () => void;
  onRename?: () => void;
  deleting?: boolean;
}

/** A stack of prints: the cover on top, the edges of two more behind it. */
function CollectionCard({ col, onPress, onDelete, onRename, deleting }: CollectionCardProps) {
  const oneByOne = useOneByOne();
  return (
    <View style={[oneByOne ? s.colAlone : s.colCard, deleting && s.leaving]}>
      <ImagePressable accessibilityRole="button"
        style={({ pressed }) => [pressed && choice.pressed]}
        onPress={onPress}
        disabled={deleting}
      >
        <View style={s.stack}>
          <View style={[s.print, s.printLast]} />
          <View style={[s.print, s.printSecond]} />
          <MediaTile uri={col.coverUrl} icon={col.isDefault ? Bookmark : Folder} orange={!col.isDefault && col.position % 2 === 1} shade="none" style={s.printFirst} />
        </View>
        <Text style={s.colName} numberOfLines={2}>{col.name}</Text>
        <Text style={s.colMeta}>
          {col.itemCount} {col.itemCount === 1 ? 'item' : 'items'}
        </Text>
      </ImagePressable>
      {col.isDefault ? null : <View style={s.colCardActions}>
        {onRename && (
          <Pressable
            hitSlop={4}
            onPress={onRename} accessibilityRole="button"
            style={({ pressed }) => [s.actionBtn, pressed && choice.pressed]}
            disabled={deleting}
            accessibilityLabel={`Rename ${col.name}`}
          >
            <Pencil size={17} strokeWidth={2.2} color={brand.ink} />
          </Pressable>
        )}
        {onDelete && (
          <Pressable
            hitSlop={4}
            onPress={() => { onDelete(); }} accessibilityRole="button"
            style={({ pressed }) => [s.actionBtn, pressed && choice.pressed]}
            disabled={deleting}
            accessibilityLabel={`Delete ${col.name}`} accessibilityState={{ busy: deleting }}
          >
            {deleting ? <ActivityIndicator size="small" color={brand.ink} /> : <Trash2 size={17} strokeWidth={2.2} color={brand.ink} />}
          </Pressable>
        )}
      </View>}
    </View>
  );
}

// ── Collection item tile ───────────────────────────────────────────────────────
function CollectionItemRow({ item, onOrganize }: { item: CollectionItem; onOrganize: (item: CollectionItem) => void }) {
  const dest = routeForItem(item), oneByOne = useOneByOne();
  const isPlace = item.entityType === 'place';
  const title = item.entityType === 'hashtag' ? (dest ? `#${item.hashtagSlug}` : null) : item.title?.trim() || null;
  const missingLabel = item.entityType === 'event' ? 'Event unavailable' : isPlace ? 'Place unavailable'
    : item.entityType === 'gem' ? 'Gem unavailable' : item.entityType === 'hashtag' ? 'Hashtag unavailable'
    : item.entityType === 'profile' ? 'Profile unavailable' : `${item.entityType.charAt(0).toUpperCase()}${item.entityType.slice(1)} unavailable`;
  const Icon = KIND_ICONS[item.entityType] ?? ImageIcon;
  const kind = `${item.entityType.charAt(0).toUpperCase()}${item.entityType.slice(1)}`;
  const cover = dest ? item.coverUrl : null, onOrange = !cover && ['hashtag', 'trip', 'place'].includes(item.entityType);
  const inner = dest ? (
    <MediaTile uri={cover} bare orange={onOrange} shade="words" style={s.item}>
      <View style={s.itemBody} testID={isPlace ? 'place-collection-thumb' : undefined}>
        <Icon size={23} strokeWidth={2.2} color={onOrange ? brand.ink : cover ? brand.paper : brand.accent} />
        <View>
          <Text style={[s.itemTitle, onOrange && s.onOrange]} numberOfLines={3}>{title ?? missingLabel}</Text>
          <Text style={[s.itemMeta, onOrange && s.onOrange]}>{kind}</Text>
        </View>
      </View>
    </MediaTile>
  ) : (
    <View style={[s.item, s.itemLost]}>
      <EyeOff size={23} strokeWidth={2.2} color={brand.ink} />
      <View>
        <Text style={[s.itemTitle, s.onOrange]} numberOfLines={3}>{title ?? missingLabel}</Text>
        <Text style={[s.itemMeta, s.itemMetaLost]}>{kind}</Text>
      </View>
    </View>
  );

  return (
    <View style={oneByOne ? s.whole : s.cell}>
      {dest ? (
        <ImagePressable accessibilityRole="link" accessibilityLabel={title ?? missingLabel} accessibilityValue={{ text: isPlace ? 'Place' : item.entityType }} onPress={() => router.push(dest as any)} style={({ pressed }) => pressed && choice.pressed}>
          {inner}
        </ImagePressable>
      ) : inner}
      <Pressable onPress={() => onOrganize(item)} style={({ pressed }) => [s.organize, pressed && choice.pressed]} hitSlop={6} accessibilityRole="button" accessibilityLabel={`Add ${title ?? 'item'} to collection`}>
        <FolderPlus size={20} strokeWidth={2.2} color={brand.paper} />
      </Pressable>
    </View>
  );
}

// ── Collection items view ─────────────────────────────────────────────────────
interface CollectionItemsViewProps {
  collection: Collection;
  onBack: () => void;
  onOrganize: (item: CollectionItem) => void;
  revision: number;
}

function CollectionItemsView({ collection, onBack, onOrganize, revision }: CollectionItemsViewProps) {
  'use no memo'; const navBarScrollHandler = useNavBarScrollHandler(), oneByOne = useOneByOne();
  const [items, setItems]     = useState<CollectionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor]   = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const generation = useRef(0);
  const pendingPage = useRef(false);

  const load = useCallback(async () => {
    const attempt = ++generation.current;
    pendingPage.current = false;
    setLoading(true);
    setLoadingMore(false);
    const result = await getCollectionItems(collection.id);
    if (generation.current !== attempt) return;
    setLoadFailed(!result.ok);
    setMoreFailed(false);
    if (result.ok) {
      setItems(result.items);
      setHasMore(result.hasMore);
      setCursor(result.nextCursor);
    }
    setLoading(false);
  }, [collection.id, revision]);

  useFocusEffect(useCallback(() => {
    void load();
    return () => { generation.current += 1; pendingPage.current = false; };
  }, [load]));

  const loadMore = async () => {
    if (!hasMore || !cursor || loading || pendingPage.current) return;
    pendingPage.current = true;
    const attempt = generation.current;
    setLoadingMore(true);
    const result = await getCollectionItems(collection.id, cursor);
    if (generation.current !== attempt) return;
    pendingPage.current = false;
    setMoreFailed(!result.ok);
    if (result.ok) {
      setItems((prev) => [...new Map([...prev, ...result.items].map(item => [item.id, item])).values()]);
      setHasMore(result.hasMore);
      setCursor(result.nextCursor);
    }
    setLoadingMore(false);
  };

  const subHeader = (
    <SavedListHead name={collection.name} backLabel="Back to collections" onBack={onBack} count={`${collection.itemCount} ${collection.itemCount === 1 ? 'item' : 'items'}`} />
  );

  return (
    <View style={{ flex: 1 }}>
      {loading ? (
        <View style={{ flex: 1 }}>
          <View style={s.headAlone}>{subHeader}</View>
          <Waiting label="Loading this collection" />
        </View>
      ) : loadFailed ? (
        <View style={{ flex: 1 }}>
          <View style={s.headAlone}>{subHeader}</View>
          <ErrorState message="This collection could not be loaded. Please try again." onRetry={() => void load()} />
        </View>
      ) : items.length === 0 ? (
        <View style={{ flex: 1 }}>
          <View style={s.headAlone}>{subHeader}</View>
          <EmptyState
            icon={BookmarkX}
            title="Nothing saved here yet"
            description="Tap the bookmark icon on posts, places, and more to add items."
          />
        </View>
      ) : (
        <FlatList
          key={oneByOne ? 'one' : 'two'}
          testID="saved-collection-items"
          data={items}
          keyExtractor={(item) => item.id}
          numColumns={oneByOne ? 1 : 2}
          columnWrapperStyle={oneByOne ? undefined : s.pair}
          contentContainerStyle={s.list}
          renderItem={({ item }) => <CollectionItemRow item={item} onOrganize={onOrganize} />}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          onEndReached={moreFailed ? undefined : loadMore}
          onEndReachedThreshold={0.3}
          ListHeaderComponent={subHeader}
          ListFooterComponent={
            <>
              {moreFailed ? <ErrorState message="More saved items could not be loaded." onRetry={() => void loadMore()} /> : null}
              {loadingMore ? (
                <View style={{ paddingVertical: space.lg, alignItems: 'center' }}>
                  <ActivityIndicator color={brand.ink} />
                </View>
              ) : null}
              <NavBarFiller />
            </>
          }
        />
      )}
    </View>
  );
}

/** The shape of what is on its way: two tiles in a row. */
function Waiting({ label, height = 190 }: { label: string; height?: number }) {
  return (
    <View style={s.waiting} accessible accessibilityLabel={label} accessibilityState={{ busy: true }}>
      {[0, 1].map(row => <View key={row} style={s.waitingPair}>{[0, 1].map(n => <View key={n} style={s.cell}><ShimmerBox height={height} borderRadius={corner.tile} /></View>)}</View>)}
    </View>
  );
}

// ── Create collection modal ───────────────────────────────────────────────────
interface CreateCollectionModalProps {
  initialName: string;
  existingNames: string[];
  onClose: () => void;
  onCreated: (col: Collection) => void;
}

function CreateCollectionModal({
  initialName, existingNames, onClose, onCreated,
}: CreateCollectionModalProps) {
  const [name, setName]       = useState(initialName);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy.current) return;
    busy.current = true;
    setError(null);
    setLoading(true);
    const col = await createCollection(trimmed).catch(() => null);
    if (!mounted.current) return;
    busy.current = false;
    setLoading(false);
    if (col) { setName(''); onCreated(col); }
    else setError('Couldn’t create this collection. Try again.');
  };

  const suggestions = STARTER_SUGGESTIONS.filter((n) => !existingNames.includes(n));

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={s.modalBackdrop} />
      <KeyboardSafeView contentContainerStyle={s.modalContainer}>
      <BesideTheBox onClose={onClose} />
      <View style={s.modalBox}>
        <View style={s.modalHeader}>
          <Text accessibilityRole="header" style={s.modalTitle}>New collection</Text>
          <DraftDismiss style={sheet.close} accessibilityRole="button" onPress={onClose} hitSlop={8} accessibilityLabel="Close new collection">
            <X size={21} strokeWidth={2.3} color={brand.ink} />
          </DraftDismiss>
        </View>
        <DraftInput
          style={[field.box, field.typed, field.on, s.modalInput]}
          value={name}
          editable={!loading}
          onChangeText={setName}
          placeholder="Collection name" accessibilityLabel="Collection name"
          placeholderTextColor={brand.secondary}
          autoFocus
          maxLength={120}
          returnKeyType="done"
          onSubmitEditing={handleCreate}
        />
        {suggestions.length > 0 && (
          <View style={s.suggestRow}>
            {suggestions.map((sug) => (
              <Pressable accessibilityRole="button" key={sug} style={({ pressed }) => [choice.chip, pressed && choice.pressed]} onPress={() => setName(sug)} disabled={loading}>
                <Text style={choice.text}>{sug}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {error ? <Text accessibilityRole="alert" style={field.error}>{error}</Text> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Create"
          accessibilityState={{ busy: Boolean(loading) }}
          style={({ pressed }) => [sheet.main, !name.trim() && sheet.mainOff, pressed && choice.pressed]}
          onPress={handleCreate}
          disabled={!name.trim() || loading}
        >
          {loading
            ? <ActivityIndicator size="small" color={brand.ink} />
            : <Text style={[sheet.mainText, !name.trim() && sheet.mainTextOff]}>Create</Text>
          }
        </Pressable>
      </View>
      </KeyboardSafeView>
    </Modal>
  );
}

/**
 * What a tap beside the box meets: the list that holds the box fills the screen, so nothing behind it can be tapped.
 * With the keyboard open the first tap only puts that away, or a name half typed would be gone.
 */
function BesideTheBox({ onClose }: { onClose: () => void }) { const dismiss = useDraftDismiss();
  return <Pressable accessible={false} testID="beside-the-box" style={StyleSheet.absoluteFill} onPress={() => { if (Keyboard.isVisible()) Keyboard.dismiss(); else dismiss(onClose); }} />;
}

// ── Rename collection modal ───────────────────────────────────────────────────
interface RenameCollectionModalProps {
  collection: Collection;
  onClose: () => void;
  onRenamed: (col: Collection) => void;
}

function RenameCollectionModal({ collection, onClose, onRenamed }: RenameCollectionModalProps) {
  const [name, setName]       = useState(collection?.name ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const handleRename = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy.current || trimmed === collection.name) return;
    busy.current = true;
    setError(null);
    setLoading(true);
    const updated = await updateCollection(collection.id, { name: trimmed }).catch(() => null);
    if (!mounted.current) return;
    busy.current = false;
    setLoading(false);
    if (updated) onRenamed(updated);
    else setError('Couldn’t rename this collection. Try again.');
  };

  return (
    <Modal visible={!!collection} transparent animationType="fade" onRequestClose={onClose}>
      <View style={s.modalBackdrop} />
      <KeyboardSafeView contentContainerStyle={s.modalContainer}>
      <BesideTheBox onClose={onClose} />
      <View style={s.modalBox}>
        <View style={s.modalHeader}>
          <Text accessibilityRole="header" style={s.modalTitle}>Rename collection</Text>
          <DraftDismiss style={sheet.close} accessibilityRole="button" onPress={onClose} hitSlop={8} accessibilityLabel="Close rename collection">
            <X size={21} strokeWidth={2.3} color={brand.ink} />
          </DraftDismiss>
        </View>
        <DraftInput
          style={[field.box, field.typed, field.on, s.modalInput]}
          value={name}
          editable={!loading}
          onChangeText={setName}
          placeholder="Collection name" accessibilityLabel="Collection name"
          placeholderTextColor={brand.secondary}
          autoFocus
          maxLength={120}
          returnKeyType="done"
          onSubmitEditing={handleRename}
          selectTextOnFocus
        />
        {error ? <Text accessibilityRole="alert" style={field.error}>{error}</Text> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Save"
          accessibilityState={{ busy: Boolean(loading) }}
          style={({ pressed }) => [sheet.main, (!name.trim() || name.trim() === collection?.name) && sheet.mainOff, pressed && choice.pressed]}
          onPress={handleRename}
          disabled={!name.trim() || loading || name.trim() === collection?.name}
        >
          {loading
            ? <ActivityIndicator size="small" color={brand.ink} />
            : <Text style={[sheet.mainText, (!name.trim() || name.trim() === collection?.name) && sheet.mainTextOff]}>Save</Text>
          }
        </Pressable>
      </View>
      </KeyboardSafeView>
    </Modal>
  );
}

// ── What is saved outside a collection ───────────────────────────────────────
/** Saved people live in user_saves (TM-social PLAT-F16) and followed hashtags are listed nowhere else: each has a tile, not a card with a guessed count. */
function SavedEntries({ onPosts, onGems }: { onPosts: () => void; onGems: () => void }) {
  return (
    <View style={[wall.wall, s.kinds]}>
      <WayTile main label="Saved places" icon={MapPin} scene="coast" style={s.places} onPress={() => router.push('/saved-places' as never)} />
      <View style={wall.row}>
        {/* A post bookmark writes post_saves, which no collection lists. */}
        <WayTile label="Saved posts" icon={ImageIcon} ground="ink" testID="saved-posts-entry" style={[wall.wide, s.kind]} onPress={onPosts} />
        <WayTile label="Saved people" icon={User} scene="crowd" testID="saved-people-entry" style={[wall.narrow, s.kind]} onPress={() => router.push('/saved-people' as never)} />
      </View>
      <View style={wall.row}>
        <WayTile label="Saved gems" icon={Gem} scene="boat" style={[wall.narrow, s.kind]} onPress={onGems} />
        <WayTile label="Hashtags you follow" icon={Hash} ground="orange" testID="followed-hashtags-entry" style={[wall.wide, s.kind]} onPress={() => router.push('/followed-hashtags' as never)} />
      </View>
    </View>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function SavedScreen() {
  const scope = usePrivateSurfaceKey();
  return <SavedForViewer key={scope} />;
}

function SavedForViewer() {
  const navBarScrollHandler = useNavBarScrollHandler(), oneByOne = useOneByOne();
  const [collections, setCollections]           = useState<Collection[]>([]);
  const [loading, setLoading]                   = useState(true);
  const [loadFailed, setLoadFailed]             = useState(false);
  const [activeCollection, setActiveCollection] = useState<Collection | null>(null);
  const [savedGemsOpen, setSavedGemsOpen] = useState(false);
  const [savedPostsOpen, setSavedPostsOpen]     = useState(false);
  const [organizeItem, setOrganizeItem] = useState<Pick<CollectionItem, 'entityType' | 'entityId'> | null>(null);
  const [createOpen, setCreateOpen]             = useState(false);
  const [createName, setCreateName] = useState('');
  const [contentsRevision, setContentsRevision] = useState(0);
  const [renameTarget, setRenameTarget]         = useState<Collection | null>(null);
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set());
  const pendingDeletes = useRef(new Set<string>());
  const generation = useRef(0);
  const mounted = useRef(true);
  const [removeError, setRemoveError]           = useState<string | null>(null);
  const errorY = useRef(new Animated.Value(80)).current;
  const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      if (errorTimer.current) clearTimeout(errorTimer.current);
      errorY.stopAnimation();
    };
  }, [errorY]);

  const showError = useCallback((msg: string) => {
    if (!mounted.current) return;
    if (errorTimer.current) clearTimeout(errorTimer.current);
    setRemoveError(msg);
    Animated.spring(errorY, { toValue: 0, useNativeDriver: true }).start();
    errorTimer.current = setTimeout(() => {
      Animated.timing(errorY, { toValue: 80, duration: 220, useNativeDriver: true }).start(
        () => { if (mounted.current) setRemoveError(null); },
      );
    }, 3000);
  }, [errorY]);

  const load = useCallback(async () => {
    const attempt = ++generation.current;
    setLoading(true);
    const read = await readCollections();
    if (!mounted.current || generation.current !== attempt) return;
    setCollections(read.data);
    setLoadFailed(!read.ok);
    setLoading(false);
  }, []);

  useFocusEffect(useCallback(() => {
    // A collection may have been created or filled on the screen we just left.
    void load();
    return () => { generation.current += 1; };
  }, [load]));

  const handleDelete = useCallback(async (col: Collection) => {
    if (pendingDeletes.current.has(col.id)) return;
    pendingDeletes.current.add(col.id);
    setDeleting(new Set(pendingDeletes.current));
    const ok = await deleteCollection(col.id).catch(() => false);
    if (!mounted.current) return;
    generation.current += 1;
    setLoading(false);
    pendingDeletes.current.delete(col.id);
    setDeleting(new Set(pendingDeletes.current));
    if (ok) setCollections(previous => previous.filter(item => item.id !== col.id));
    // The server only deletes an empty collection: nobody loses what they saved. Trying again would not help then.
    else showError(col.itemCount > 0 ? 'Only an empty collection can be deleted. Move its items to another one first.' : 'Couldn’t delete this collection. Try again.');
  }, [showError]);

  const handleRenamed = useCallback((updated: Collection) => {
    generation.current += 1;
    setLoading(false);
    setCollections((cs) => cs.map((c) => c.id === updated.id ? updated : c));
    setRenameTarget(null);
  }, []);

  // These lists replace the hub inline, including its inset-aware AppHeader.
  const { top } = useSafeAreaInsets();
  const inList = savedGemsOpen || savedPostsOpen || activeCollection !== null;
  const backToCollections = useCallback(() => {
    setSavedGemsOpen(false);
    setSavedPostsOpen(false);
    setActiveCollection(null);
  }, []);
  useFocusEffect(useCallback(() => {
    if (!inList) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      backToCollections();
      return true;
    });
    return () => sub.remove();
  }, [inList, backToCollections]));

  const existingNames = collections.map((c) => c.name);

  return (
    <View testID="saved-screen" style={{ flex: 1, backgroundColor: color.paper, paddingTop: inList ? top : 0 }}>
      {savedGemsOpen ? (
        <SavedGemsList revision={contentsRevision} onBack={backToCollections} onOrganize={gemId => setOrganizeItem({ entityType: 'gem', entityId: gemId })} />
      ) : savedPostsOpen ? (
        <SavedPostsList revision={contentsRevision} onBack={backToCollections} onOrganize={(postId) => setOrganizeItem({ entityType: 'post', entityId: postId })} />
      ) : activeCollection ? (
        <CollectionItemsView
          key={activeCollection.id}
          collection={collections.find(item => item.id === activeCollection.id) ?? activeCollection}
          revision={contentsRevision}
          onBack={backToCollections}
          onOrganize={setOrganizeItem}
        />
      ) : (
        <>
          <AppHeader variant="detail" title="Saved" onBack={() => returnToPreviousScreen('/(tabs)/passport')} />
          {/* The kinds are always there. Collections that were read before stay while they are read again. */}
          {loading && collections.length === 0 ? (
            <ScrollView contentContainerStyle={s.hub} onScroll={navBarScrollHandler} scrollEventThrottle={16}>
              <SavedEntries onPosts={() => setSavedPostsOpen(true)} onGems={() => setSavedGemsOpen(true)} />
              <View style={s.waitingRoom}><Waiting label="Loading your collections" height={150} /></View>
              <NavBarFiller />
            </ScrollView>
          ) : loadFailed && collections.length === 0 ? (
            <ScrollView
              contentContainerStyle={s.hub}
              onScroll={navBarScrollHandler}
              scrollEventThrottle={16}
            >
              <SavedEntries onPosts={() => setSavedPostsOpen(true)} onGems={() => setSavedGemsOpen(true)} />
              {/* Not the empty state: its starter chips would make duplicates of collections that exist. */}
              <View testID="collections-load-error" style={s.state}>
                <ErrorState message="Your collections could not be loaded. They are still saved." onRetry={() => void load()} />
              </View>
              <NavBarFiller />
            </ScrollView>
          ) : collections.length === 0 ? (
            <ScrollView
              contentContainerStyle={s.hub}
              onScroll={navBarScrollHandler}
              scrollEventThrottle={16}
            >
              <SavedEntries onPosts={() => setSavedPostsOpen(true)} onGems={() => setSavedGemsOpen(true)} />
              <View style={s.state}><EmptyState
                icon={Bookmark}
                title="No collections yet"
                description="Saved places, posts, gems and people are listed above. Save places, events, and more into collections, and they'll appear here."
                primaryAction={{ label: 'Create a collection', onPress: () => { setCreateName(''); setCreateOpen(true); } }}
              /></View>
              <Text style={s.suggestLabel}>Starter ideas</Text>
              <View style={s.suggestRow}>
                {STARTER_SUGGESTIONS.map((name) => (
                  <Pressable accessibilityRole="button"
                    key={name}
                    style={({ pressed }) => [choice.chip, pressed && choice.pressed]}
                    onPress={() => { setCreateName(name); setCreateOpen(true); }}
                  >
                    <Text style={choice.text}>{name}</Text>
                  </Pressable>
                ))}
              </View>
              <NavBarFiller />
            </ScrollView>
          ) : (
            <FlatList
              key={oneByOne ? 'one' : 'two'}
              data={collections}
              keyExtractor={(c) => c.id}
              numColumns={oneByOne ? 1 : 2}
              columnWrapperStyle={oneByOne ? undefined : s.stackPair}
              contentContainerStyle={s.hub}
              onScroll={navBarScrollHandler}
              scrollEventThrottle={16}
              ListHeaderComponent={
                <>
                  <SavedEntries onPosts={() => setSavedPostsOpen(true)} onGems={() => setSavedGemsOpen(true)} />
                  <View style={s.colsHead}>
                    <Text accessibilityRole="header" style={s.colsTitle}>Collections</Text>
                    <Pressable accessibilityRole="button" style={({ pressed }) => [s.newCollection, pressed && choice.pressed]} onPress={() => { setCreateName(''); setCreateOpen(true); }}>
                      <FolderPlus size={18} strokeWidth={2.3} color={brand.paper} />
                      <Text style={s.newCollectionText}>New collection</Text>
                    </Pressable>
                  </View>
                </>
              }
              renderItem={({ item: col }) => (
                <CollectionCard
                  col={col}
                  deleting={deleting.has(col.id)}
                  onPress={() => setActiveCollection(col)}
                  onDelete={col.isDefault ? undefined : () => handleDelete(col)}
                  onRename={col.isDefault ? undefined : () => setRenameTarget(col)}
                />
              )}
              ListFooterComponent={<NavBarFiller />}
            />
          )}
        </>
      )}

      {createOpen ? <CreateCollectionModal
        initialName={createName}
        existingNames={existingNames}
        onClose={() => setCreateOpen(false)}
        onCreated={(col) => {
          generation.current += 1;
          setLoading(false);
          setCollections((prev) => [...prev.filter(item => item.id !== col.id), col]);
          setCreateOpen(false);
          setActiveCollection(col);
        }}
      /> : null}

      {organizeItem ? (
        <SaveToCollectionSheet
          key={`${organizeItem.entityType}:${organizeItem.entityId}`}
          visible
          entityType={organizeItem.entityType}
          entityId={organizeItem.entityId}
          isSaved
          onSaved={() => {}}
          onClose={() => { setOrganizeItem(null); setContentsRevision(value => value + 1); void load(); }}
        />
      ) : null}

      {renameTarget ? <RenameCollectionModal
        key={renameTarget.id}
        collection={renameTarget}
        onClose={() => setRenameTarget(null)}
        onRenamed={handleRenamed}
      /> : null}

      {removeError && (
        <Animated.View
          style={[s.errorToast, { transform: [{ translateY: errorY }] }]}
          pointerEvents="none"
        >
          <Text style={s.errorToastText}>{removeError}</Text>
        </Animated.View>
      )}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const COLUMN = { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center' } as const;
const HALF = { flexGrow: 1, flexShrink: 1, flexBasis: 0, maxWidth: '49%' } as const; // two in a row, and the last one alone keeps its half

const s = StyleSheet.create({
  hub: { ...COLUMN, paddingHorizontal: 20, paddingTop: 6, paddingBottom: space.lg },
  kinds: { marginBottom: 30 },
  places: { minHeight: 196 },
  kind: { minHeight: 132 },
  /** EmptyState and ErrorState keep their own distance from the edge of the screen. */
  state: { marginHorizontal: -20, marginTop: -20 },
  suggestLabel: { ...voice.card, color: brand.ink, marginBottom: space.md },
  suggestRow: { ...choice.row },

  colsHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 },
  colsTitle: { ...voice.section, color: brand.ink },
  newCollection: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 46, borderRadius: 23, backgroundColor: brand.ink, paddingHorizontal: 18, paddingVertical: 10 },
  newCollectionText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  stackPair: { gap: 16, marginTop: 14 },
  colCard: { ...HALF, maxWidth: '48%' },
  colAlone: { width: '100%', marginTop: 14 },
  leaving: { opacity: 0.5 },
  stack: { paddingTop: 14, marginBottom: 10 },
  print: { position: 'absolute', height: 80, borderRadius: 20 },
  printLast: { top: 0, left: 22, right: 22, backgroundColor: '#DCDDE3' },
  printSecond: { top: 7, left: 11, right: 11, backgroundColor: '#BFC0C9' },
  printFirst: { height: 138, borderWidth: 2, borderColor: brand.paper },
  colName: { fontSize: 18, lineHeight: 22, fontWeight: '800', letterSpacing: -0.45, color: brand.ink },
  colMeta: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary, marginTop: 2, fontVariant: ['tabular-nums'] },
  colCardActions: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  actionBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },

  list: { ...COLUMN, paddingHorizontal: 20, paddingBottom: space.xl, gap: 10 },
  headAlone: { paddingHorizontal: 20 },
  pair: { gap: 10 },
  cell: { ...HALF },
  whole: { width: '100%' },
  waiting: { ...COLUMN, paddingHorizontal: 20, gap: 10 },
  waitingPair: { flexDirection: 'row', gap: 10 },
  waitingRoom: { marginHorizontal: -20 },
  item: { minHeight: 190 },
  itemBody: { flex: 1, justifyContent: 'space-between', gap: 20, padding: 16 },
  itemLost: { borderRadius: corner.tile, backgroundColor: brand.soft, justifyContent: 'space-between', padding: 16 },
  itemTitle: { fontSize: 18, lineHeight: 22, fontWeight: '800', letterSpacing: -0.45, color: brand.paper },
  itemMeta: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.paper, marginTop: 3 },
  itemMetaLost: { color: brand.secondary },
  onOrange: { color: brand.ink },
  organize: { position: 'absolute', top: 8, right: 8, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: GLASS, alignItems: 'center', justifyContent: 'center' },

  modalBackdrop: { ...sheet.shade },
  modalBox: { width: '100%', maxWidth: 480, alignSelf: 'center', backgroundColor: brand.paper, borderRadius: corner.card, padding: 20, gap: 16 },
  modalContainer: { flexGrow: 1, justifyContent: 'center', padding: space.lg },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  modalTitle: { ...voice.section, flex: 1, color: brand.ink },
  modalInput: { fontSize: 18, fontWeight: '700' },

  errorToast: { position: 'absolute', bottom: 24, left: 20, right: 20, marginHorizontal: 'auto', maxWidth: 480, backgroundColor: DANGER, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 14 },
  errorToastText: { color: brand.paper, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2 },
});
