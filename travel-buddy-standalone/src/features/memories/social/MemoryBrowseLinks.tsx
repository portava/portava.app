/**
 * MemoryBrowseLinks — the ways out of one Memory into the owner's own history
 * (HM-F11) and the saved shelf (HM-F13).
 *
 *   Your timeline        — owner only (MemoryTimelineProjection is owner-private).
 *   Your history here    — owner only, and only when the Memory has a place the
 *                          place-history route can answer for.
 *   Saved memories       — anyone: the shelf `POST /memories/:id/save` fills.
 */
import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { BookOpen, Bookmark, History, MapPin } from 'lucide-react-native';
import { BookRow } from '../../passport/book.tsx';
import { memoryPlaceHistoryId } from '../../../services/memorySocial.ts';
import type { Memory } from '../../../services/memories.ts';

export function MemoryBrowseLinks({ memory, isOwner }: { memory: Memory; isOwner: boolean }) {
  const placeId = isOwner ? memoryPlaceHistoryId(memory) : null;
  const placeLabel = [memory.locationCity, memory.locationCountry].filter(Boolean).join(', ') || 'this place';
  return (
    <View>
      {isOwner ? (
        <BookRow testID="memory-open-chapters" icon={BookOpen} title="Your Life Chapters" onPress={() => router.push('/memory/chapters' as never)} />
      ) : null}
      {isOwner ? (
        <BookRow testID="memory-open-timeline" icon={History} title="Your timeline" onPress={() => router.push('/memory/timeline' as never)} />
      ) : null}
      {placeId ? (
        <BookRow
          testID="memory-open-place-history"
          icon={MapPin}
          title={`Your history at ${placeLabel}`}
          onPress={() => router.push({ pathname: '/memory/place-history' as never, params: { placeId, label: placeLabel } } as never)}
        />
      ) : null}
      <BookRow testID="memory-open-saved" icon={Bookmark} title="Saved memories" onPress={() => router.push('/memory/saved' as never)} />
    </View>
  );
}
