/**
 * Location Memory Feed — /memory/location
 *
 * Shows all public memories tagged with the same city/country
 * (or canonicalLocationId when present). Reached by tapping a
 * location chip on a memory card or detail screen.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ArrowLeft, CloudOff, Heart, MapPin } from 'lucide-react-native';
import { brand } from '../../src/theme/brand';
import { getMemoryFeed, type Memory } from '../../src/services/memories';
import { AlbumCard, AlbumEmpty, AlbumList, lastWordHangs } from '../../src/features/memories/album.tsx';
import { BOOK_COLUMN, BOOK_PAD, BookWaiting } from '../../src/features/passport/book.tsx';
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

/** "Paris, FR": the country hangs. A place with a name of its own: its last word does. */
function placeName(label: string): { lead: string; accent: string } {
  const comma = label.lastIndexOf(',');
  return comma > 0 && label.slice(comma + 1).trim() ? { lead: label.slice(0, comma).trim(), accent: label.slice(comma + 1).trim() } : lastWordHangs(label);
}

// ── One memory of the place ────────────────────────────────────────────────────

function MemoryRow({ memory }: { memory: Memory }) {
  const { width } = useWindowDimensions();
  const likes = memory.likeCount ?? 0;
  return (
    <View style={row.wrap}>
      <AlbumCard
        title={memory.title ?? 'Untitled Memory'}
        lines={[primaryIdentityText(memory.owner, '') ? primaryIdentityText(memory.owner) : null, formatDate(memory.createdAt)]}
        cover={memory.cover}
        height={memory.cover?.mediaUrl ? Math.round((Math.min(width, BOOK_COLUMN) - 40) * 0.86) : 172}
        onPress={() => router.push(`/memory/${memory.id}` as any)}
      >
        {likes > 0 ? (
          <View style={row.likes} accessible accessibilityLabel={likes === 1 ? '1 like' : `${likes} likes`}>
            <Heart size={16} color={brand.accent} fill={brand.accent} />
            <Text style={row.likeCount}>{memory.likeCount}</Text>
          </View>
        ) : null}
      </AlbumCard>
    </View>
  );
}

const row = StyleSheet.create({
  wrap: { paddingHorizontal: BOOK_PAD, paddingBottom: 14 },
  likes: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  likeCount: { fontSize: 15, lineHeight: 20, fontWeight: '800', color: brand.paper, fontVariant: ['tabular-nums'] },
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
    <MemoryCollection page>
      {(access) => <PlaceFeed key={identity} target={target} access={access} />}
    </MemoryCollection>
  );
}

function PlaceFeed({ target, access }: { target: MemoryPlaceTarget | null; access: MemoryDetailAccess }) {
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

  const name = placeName(displayLabel);
  const count = !target ? null
    : loading || error ? 'Memories from this place'
    : memories.length === 1 && !hasMore ? '1 memory'
    : `${memories.length}${hasMore ? '+' : ''} memories`;

  // The name of the place stands on the page in every state, with the way back beside it.
  return (
    <AlbumList
      testID={target ? undefined : 'memory-location-unscoped'}
      listTestID="memory-location-list"
      name={displayLabel}
      nameTestID="memory-location-heading"
      lead={name.lead} accent={name.accent} note={count}
      city={target?.city}
      onBack={leavePlace}
      backTestID="memory-location-back"
      rows={memories}
      keyOf={(m) => m.id}
      renderRow={(item) => <MemoryRow memory={item} />}
      instead={
        !target ? <AlbumEmpty icon={MapPin} title="This link does not name a place, so there are no Memories to show." failed action={{ label: 'Go back', onPress: leavePlace, icon: ArrowLeft }} />
          : loading ? <BookWaiting label="Loading memories from this place" rows={1} tall={300} />
            : error ? <AlbumEmpty icon={CloudOff} title={error} failed action={{ label: 'Try again', onPress: () => void loadPage(), testID: 'memory-location-retry' }} />
              : memories.length === 0 ? <AlbumEmpty icon={MapPin} title="No memories here yet" body={`Be the first to share a memory from ${displayLabel}.`} scene="beach" /> : null
      }
      loadingMore={loadingMore}
      onEndReached={() => {
        if (hasMore && !loadingMore && cursor) void loadPage(cursor);
      }}
      onScroll={navBarScrollHandler}
      end={<NavBarFiller />}
    />
  );
}
