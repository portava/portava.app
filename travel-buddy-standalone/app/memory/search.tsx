/**
 * Memory Search — /memory/search
 *
 * Highlights/Memories Development Architecture Spec v1 §15 ("Memory Retrieval
 * and Search"). Census H110–H114.
 *
 * This is the MOUNT. All of the behaviour lives in
 * `src/features/memories/MemorySearchScreen.tsx`, which was complete and
 * tested and which nothing under `app/` referenced — so `POST
 * /api/memories/search` had a client and no person could reach it.
 *
 * THE INTENT IS NOT A NAMESPACE. This route always asks for `{ kind: 'mine' }`
 * and accepts no owner, namespace or projection id from its params. The server
 * derives all three from the authenticated viewer; a route that could name
 * somebody else's namespace would put one equality check on the server between
 * a stranger and a private timeline. `memorySearchApi.ts` states the same rule
 * at the request boundary and this screen does not weaken it.
 */
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { BookOpen, Bookmark, History } from 'lucide-react-native';
import { brand } from '../../src/theme/brand';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { AlbumPart } from '../../src/features/memories/album.tsx';
import { BookBar, BookRow, bookBarHeight, useInsets } from '../../src/features/passport/book.tsx';
import { MemoryCollection } from '../../src/features/memories/social/MemoryCollection.tsx';
import { MemorySearchScreen } from '../../src/features/memories/MemorySearchScreen';

export default function MemorySearchRoute() {
  const insets = useInsets();

  return (
    <View style={s.screen}>
      <FrontStatusBar style="light" />
      <View style={[s.top, { height: bookBarHeight(insets.top) }]} />
      <MemoryCollection page>{access => (
        <MemorySearchScreen
          access={access}
          intent={{ kind: 'mine' }}
          onOpenMemory={(memoryId) => router.push(`/memory/${memoryId}` as never)}
          before={
            <AlbumPart title="Or look through them" style={s.other}>
              <View>
                <BookRow icon={History} title="Your timeline" sub="Every memory, day by day" onPress={() => router.push('/memory/timeline' as never)} />
                <BookRow icon={BookOpen} title="Your Life Chapters" sub="People and places you return to" onPress={() => router.push('/memory/chapters' as never)} />
                <BookRow icon={Bookmark} title="Saved memories" sub="What you kept from others" onPress={() => router.push('/memory/saved' as never)} />
              </View>
            </AlbumPart>
          }
        />
      )}</MemoryCollection>
      <BookBar name="Search memories" onBack={() => returnToPreviousScreen('/(tabs)/passport')} raised />
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: brand.paper },
  top: { backgroundColor: brand.ink },
  other: { marginTop: 6 },
});
