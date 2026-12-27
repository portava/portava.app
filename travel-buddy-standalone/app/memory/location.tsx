import { PostReferenceCover } from '../../src/components/PostReferenceCard.tsx';
import { ImagePressable } from '../../src/components/ui/ImagePressable.tsx';
import { POST_REFERENCE_MEDIA_TYPE } from '../../src/services/postDestinations.ts';
/**
 * Location Memory Feed — /memory/location
 *
 * Shows all public memories tagged with the same city/country
 * (or canonicalLocationId when present). Reached by tapping a
 * location chip on a memory card or detail screen.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, FlatList, StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { CachedImage } from '../../src/components/CachedImage'; import { MemoryCover } from '../../src/components/ui/MemoryCover.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, MapPin, BookImage } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../src/theme/tokens';
import { getMemoryFeed, type Memory } from '../../src/services/memories';
import { MemoryCollection } from '../../src/features/memories/social/MemoryCollection.tsx';
import { readMemoryPlaceTarget, type MemoryPlaceTarget } from '../../src/features/memories/memoryPlaceTarget.ts';
import type { MemoryDetailAccess } from '../../src/services/memoryOwnerRequest.ts';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { primaryIdentityText } from '../../src/lib/displayIdentity.ts';

// ── Helpers ────────────────────────────────────────────────────────────────────

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

// ── Memory card row ────────────────────────────────────────────────────────────

function MemoryRow({ memory }: { memory: Memory }) {
  return (
    <ImagePressable accessibilityRole="button"
      style={row.wrap}
      onPress={() => router.push(`/memory/${memory.id}` as any)}
    >
      {memory.cover?.mediaType === POST_REFERENCE_MEDIA_TYPE ? <View style={row.thumb}><PostReferenceCover uri={memory.cover?.mediaUrl} /></View> : memory.cover?.mediaUrl ? (
        <MemoryCover uri={memory.cover.mediaUrl} mediaType={memory.cover.mediaType} style={row.thumb} small><CachedImage source={{ uri: memory.cover.mediaUrl }} style={row.thumb} fallbackLabel="" /></MemoryCover>
      ) : (
        <View style={[row.thumb, row.thumbFallback]}>
          <BookImage size={20} color={color.onInk} />
        </View>
      )}
      <View style={row.body}>
        <Text style={row.title} numberOfLines={1}>
          {memory.title ?? 'Untitled Memory'}
        </Text>
        {primaryIdentityText(memory.owner, '') ? (
          <Text style={row.owner} numberOfLines={1}>{primaryIdentityText(memory.owner)}</Text>
        ) : null}
        <Text style={row.date}>{formatDate(memory.createdAt)}</Text>
        {(memory.likeCount ?? 0) > 0 ? (
          <Text style={row.likes}>♥ {memory.likeCount}</Text>
        ) : null}
      </View>
    </ImagePressable>
  );
}

const row = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  thumb: {
    width: 64,
    height: 64,
    borderRadius: radius.md,
    backgroundColor: color.haze,
  },
  thumbFallback: {
    backgroundColor: color.deep,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1, gap: 3, justifyContent: 'center' },
  title: { ...t.bodyStrong, color: color.ink },
  owner: { ...t.small, color: color.mute },
  date: { ...t.small, color: color.faint },
  likes: { ...t.small, color: color.signal, fontWeight: '600' },
});

// ── Screen ─────────────────────────────────────────────────────────────────────

/** Back when there is somewhere to go back to; otherwise (a link opened cold) home. */
function leavePlace() {
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)/' as any);
}

/**
 * The whole screen is bound to the signed-in person and to this visit: another
 * account, or leaving and returning, starts from nothing (MemoryCollection).
 * The place it shows is bound to the link: a different place is a different
 * screen (the `key`), so rows, count and cursor of one place are never carried
 * into another, and a reply for a place that is no longer the one on screen is
 * dropped.
 */
export default function LocationMemoryFeedScreen() {
  const params = useLocalSearchParams<{ label?: string; city?: string; country?: string; canonicalLocationId?: string }>();
  const target = readMemoryPlaceTarget({
    canonicalLocationId: params.canonicalLocationId, city: params.city, country: params.country, label: params.label,
  });
  const identity = JSON.stringify(target ? [target.canonicalLocationId, target.city, target.country] : null);
  return (
    <MemoryCollection>
      {(access) => <PlaceFeed key={identity} target={target} access={access} />}
    </MemoryCollection>
  );
}

function PlaceFeed({ target, access }: { target: MemoryPlaceTarget | null; access: MemoryDetailAccess }) {
  const insets = useSafeAreaInsets();
  const navBarScrollHandler = useNavBarScrollHandler();
  const displayLabel = target?.label ?? 'Place unavailable';

  const [memories, setMemories] = useState<Memory[]>([]);
  const [loading, setLoading] = useState(target !== null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const inFlight = useRef(false);

  const loadPage = useCallback(async (before?: string | null) => {
    if (!target || inFlight.current || !access.isCurrent()) return;
    inFlight.current = true;
    if (before) setLoadingMore(true);
    else { setLoading(true); setError(null); }

    const res = await getMemoryFeed(20, before ?? null, {
      canonicalLocationId: target.canonicalLocationId, city: target.city, country: target.country,
    }, access);
    inFlight.current = false;
    // A reply for another person, another visit or another place is not shown.
    if (!access.isCurrent()) return;

    if (before) setLoadingMore(false);
    else setLoading(false);

    if (res.ok) {
      setMemories((prev) => {
        if (!before) return res.memories;
        const known = new Set(prev.map((m) => m.id));
        return [...prev, ...res.memories.filter((m) => !known.has(m.id))];
      });
      setCursor(res.nextCursor);
      setHasMore(!!res.nextCursor);
    } else {
      // Whatever was shown may no longer be allowed: a failed read retires it.
      setMemories([]); setCursor(null); setHasMore(false);
      setError(errorCopy(res.message, 'These Memories could not be loaded. Please try again.'));
    }
  }, [target, access]);

  useEffect(() => { void loadPage(); }, [loadPage]);

  // ── Header (always rendered) ───────────────────────────────────────────────

  const header = (
    <View style={[s.topBar, { paddingTop: insets.top + space.sm }]}>
      <Pressable onPress={leavePlace} hitSlop={11} accessibilityRole="button" accessibilityLabel="Go back" testID="memory-location-back">
        <ArrowLeft size={22} color={color.ink} />
      </Pressable>
      <View style={s.topBarCenter}>
        <View style={s.locationLabel}>
          <MapPin size={14} color={color.signal} />
          <Text style={s.topTitle} numberOfLines={1} accessibilityRole="header" testID="memory-location-heading">{displayLabel}</Text>
        </View>
        <Text style={s.topSub}>
          {!target ? ' '
            : loading || error ? 'Memories from this place'
            : memories.length === 1 && !hasMore ? '1 memory'
            : `${memories.length}${hasMore ? '+' : ''} memories`}
        </Text>
      </View>
      {/* right spacer to balance the back arrow */}
      <View style={{ width: 22 }} />
    </View>
  );

  if (!target) {
    return (
      <View style={s.container} testID="memory-location-unscoped">
        {header}
        <View style={s.center}>
          <Text style={s.errorText}>This link does not name a place, so there are no Memories to show.</Text>
          <Pressable style={s.retryBtn} onPress={leavePlace} accessibilityRole="button">
            <Text style={s.retryText}>Go back</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (loading) {
    return (
      <View style={s.container}>
        {header}
        <View style={s.center}>
          <ActivityIndicator color={color.signal} />
        </View>
      </View>
    );
  }

  if (error) {
    return (
      <View style={s.container}>
        {header}
        <View style={s.center} accessibilityRole="alert">
          <Text style={s.errorText}>{error}</Text>
          <Pressable style={s.retryBtn} onPress={() => void loadPage()} accessibilityRole="button" testID="memory-location-retry">
            <Text style={s.retryText}>Try again</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={s.container}>
      {header}
      <FlatList
        testID="memory-location-list"
        data={memories}
        keyExtractor={(m) => m.id}
        renderItem={({ item }) => <MemoryRow memory={item} />}
        contentContainerStyle={s.list}
        showsVerticalScrollIndicator={false}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
        ItemSeparatorComponent={() => <View style={s.divider} />}
        onEndReached={() => {
          if (hasMore && !loadingMore && cursor) void loadPage(cursor);
        }}
        onEndReachedThreshold={0.4}
        ListFooterComponent={
          <>
            {loadingMore ? (
              <View style={s.footerLoader}>
                <ActivityIndicator size="small" color={color.signal} />
              </View>
            ) : null}
            <NavBarFiller />
          </>
        }
        ListEmptyComponent={
          <View style={s.emptyWrap}>
            <MapPin size={28} color={color.haze} />
            <Text style={s.emptyTitle}>No memories here yet</Text>
            <Text style={s.emptySub}>
              Be the first to share a memory from {displayLabel}.
            </Text>
          </View>
        }
      />
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: color.paper },

  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    gap: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
    backgroundColor: color.paper,
  },
  topBarCenter: { flex: 1, alignItems: 'center', gap: 2 },
  locationLabel: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  topTitle: { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  topSub: { ...t.small, color: color.mute },

  list: { flexGrow: 1 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.haze, marginLeft: space.lg },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  errorText: { ...t.body, color: color.mute, textAlign: 'center', marginBottom: space.md },
  retryBtn: {
    paddingHorizontal: space.lg, paddingVertical: space.sm,
    borderRadius: radius.pill, borderWidth: 1.5, borderColor: color.haze,
  },
  retryText: { ...t.small, color: color.ink, fontWeight: '700' },

  emptyWrap: {
    paddingTop: 60, alignItems: 'center', gap: space.md,
    paddingHorizontal: space.xl,
  },
  emptyTitle: { ...t.bodyStrong, color: color.ink, textAlign: 'center' },
  emptySub: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 22 },

  footerLoader: { paddingVertical: space.xl, alignItems: 'center' },
});
