import { PostReferenceCover } from './PostReferenceCard.tsx';
import { POST_REFERENCE_MEDIA_TYPE } from '../services/postDestinations.ts';
import React, { useEffect, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native';
import { router } from 'expo-router';
import { memoryPlaceTarget, placeRouteParams } from '../features/memories/memoryPlaceTarget.ts';
import { BookImage, MapPin } from 'lucide-react-native';
import { getMemoryFeed, type Memory } from '../services/memories.ts';
import { color, space, radius, type as t } from '../theme/tokens.ts'; import { primaryIdentityText } from '../lib/displayIdentity.ts';
import { DisplayMediaImage } from './ui/DisplayMediaImage.tsx'; import { MemoryCover } from './ui/MemoryCover.tsx';

interface MemoriesStripProps {
  limit?: number;
}

export function MemoriesStrip({ limit = 8 }: MemoriesStripProps) {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    getMemoryFeed(limit).then((res) => {
      if (cancelled) return;
      if (res.ok) setMemories(res.memories);
      setLoading(false);
    }).catch(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [limit]);

  if (loading) {
    return (
      <View style={styles.loadingRow}>
        <ActivityIndicator size="small" color={color.signal} />
      </View>
    );
  }

  if (!memories.length) return null;

  return (
    <View style={styles.wrap}>
      <View style={styles.headerRow}>
        <BookImage size={13} color={color.signal} />
        <Text style={styles.header}>Traveler Memories</Text>
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.list}
      >
        {memories.map((m) => (
          <Pressable accessible={false} // else VoiceOver takes the card as one element and never reaches the place inside
            key={m.id}
            style={styles.card}
            onPress={() => router.push(`/memory/${m.id}` as any)}
          >
            {m.cover?.mediaType === POST_REFERENCE_MEDIA_TYPE ? <View style={styles.cover}><PostReferenceCover uri={m.cover?.mediaUrl} /></View> : <MemoryCover uri={m.cover?.mediaUrl} mediaType={m.cover?.mediaType} style={styles.cover}><DisplayMediaImage
              uri={m.cover?.mediaUrl}
              width={CARD_W}
              height={80}
              style={styles.cover}
              fallbackIcon={<BookImage size={22} color={color.onInk} />}
              fallbackBg={color.deep}
              alt={m.title ?? 'Memory'}
            /></MemoryCover>}
            <View style={styles.cardBody}>
              <Text style={styles.cardTitle} numberOfLines={1}>
                {m.title ?? 'Untitled Memory'}
              </Text>
              {primaryIdentityText(m.owner, '') ? (
                <Text style={styles.cardOwner} numberOfLines={1}>
                  {primaryIdentityText(m.owner)}
                </Text>
              ) : null}
              {(() => {
                const placeTarget = memoryPlaceTarget(m);
                const placeText = [m.locationCity, m.locationCountry].filter(Boolean).join(', ');
                if (!placeText) return null;
                return placeTarget ? (
                  <Pressable
                    style={styles.cardLocation}
                    onPress={(e) => {
                      e.stopPropagation();
                      router.push({ pathname: '/memory/location' as any, params: placeRouteParams(placeTarget) });
                    }}
                    hitSlop={4}
                  >
                    <MapPin size={9} color={color.signal} />
                    <Text style={styles.cardLocationText} numberOfLines={1}>{placeText}</Text>
                  </Pressable>
                ) : (
                  <View style={styles.cardLocation}>
                    <MapPin size={9} color={color.mute} />
                    <Text style={styles.cardLocationText} numberOfLines={1}>{placeText}</Text>
                  </View>
                );
              })()}
              {m.likeCount != null && m.likeCount > 0 ? (
                <Text style={styles.cardLikes}>♥ {m.likeCount}</Text>
              ) : null}
            </View>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const CARD_W = 130;

const styles = StyleSheet.create({
  wrap: {
    paddingTop: space.sm,
    paddingBottom: space.xs,
  },
  loadingRow: {
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: space.lg,
    marginBottom: space.sm,
  },
  header: {
    ...t.small,
    color: color.mute,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  list: {
    paddingHorizontal: space.lg,
    gap: space.sm,
  },
  card: {
    width: CARD_W,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: color.haze,
  },
  cover: {
    width: CARD_W,
    height: 80,
    backgroundColor: color.haze,
  },
  coverPlaceholder: {
    backgroundColor: color.deep,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: {
    padding: space.sm,
    gap: 2,
  },
  cardTitle: {
    ...t.small,
    fontWeight: '700',
    color: color.ink,
    fontSize: 12,
  },
  cardOwner: {
    fontSize: 11,
    color: color.mute,
  },
  cardLocation: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  cardLocationText: {
    fontSize: 10,
    color: color.mute,
  },
  cardLikes: {
    fontSize: 10,
    color: color.signal,
    fontWeight: '600',
  },
});
