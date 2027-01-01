import React, { useCallback, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { EyeOff, FolderPlus, Gem } from 'lucide-react-native';
import { getMySavedGems, type SavedGem } from '../services/collections.ts';
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { avatar } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { PillButton } from './place/PhotoPage.tsx';
import { SavedListHead } from './SavedListHead.tsx';
import { EmptyState } from './ui/EmptyState.tsx'; import { ErrorState } from './ui/ErrorState.tsx';
import { ShimmerBox } from './ui/ShimmerBox.tsx';

type Props = { onBack: () => void; onOrganize?: (gemId: string) => void; revision?: number };
export function SavedGemsList(props: Props) {
  const scope = usePrivateSurfaceKey();
  return <SavedGemsForViewer key={scope} {...props} />;
}
function SavedGemsForViewer({ onBack, onOrganize, revision = 0 }: Props) {
  'use no memo'; const [gems, setGems] = useState<SavedGem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);
  const load = useCallback(async (before?: string) => {
    if (busy.current && before) return;
    const request = ++generation.current;
    busy.current = true; setLoading(true); setError(false);
    if (!before) { setGems([]); setCursor(null); }
    const result = await getMySavedGems(before);
    if (request !== generation.current) return;
    busy.current = false; setLoading(false);
    if (!result.ok) { setError(true); return; }
    setCursor(result.nextCursor);
    setGems(old => before ? [...new Map([...old, ...result.gems].map(g => [g.id, g])).values()] : result.gems);
  }, []);
  useFocusEffect(useCallback(() => {
    void load();
    return () => { generation.current += 1; busy.current = false; };
  }, [load, revision]));
  // Said once all of them are read: before that nobody knows how many there are.
  const count = !loading && !error && !cursor && gems.length > 0 ? `${gems.length} ${gems.length === 1 ? 'gem' : 'gems'}` : null;
  return <FlatList data={gems} keyExtractor={g => g.id} contentContainerStyle={s.list} showsVerticalScrollIndicator={false}
    ListHeaderComponent={<SavedListHead name="Saved gems" backLabel="Back" onBack={onBack} count={count} />}
    renderItem={({ item }) => <View style={[s.tile, !item.title && s.gone]}>
      <Pressable disabled={!item.title} onPress={() => router.push(`/gems/${item.id}` as any)}
        accessibilityRole="button" style={({ pressed }) => [s.open, pressed && s.pressed]}>
        {item.title ? <Gem size={26} strokeWidth={2.1} color={brand.accent} /> : <EyeOff size={24} strokeWidth={2.2} color={brand.ink} />}
        <View style={s.words}>
          <Text style={[s.title, !item.title && s.goneTitle]}>{item.title ?? 'Gem unavailable'}</Text>
          {!item.title ? <Text style={s.small}>Deleted or no longer visible to you</Text> : null}
        </View>
      </Pressable>
      {onOrganize ? <Pressable onPress={() => onOrganize(item.id)} accessibilityRole="button" accessibilityLabel={`Manage ${item.title ?? 'gem'} collections`} style={({ pressed }) => [s.file, !item.title && s.fileGone, pressed && s.pressed]} hitSlop={4}>
        <FolderPlus color={item.title ? brand.paper : brand.ink} size={21} strokeWidth={2.2} />
      </Pressable> : null}
    </View>}
    ListEmptyComponent={!loading && !error ? <EmptyState icon={Gem} title="No saved gems yet" description="Bookmark a gem to keep it here." /> : null}
    ListFooterComponent={loading ? <View style={s.waiting} accessible accessibilityRole="progressbar" accessibilityLabel="Loading your saved gems">
        {(gems.length ? [0] : [0, 1, 2]).map(n => <ShimmerBox key={n} width="100%" height={88} borderRadius={corner.card} />)}
      </View>
      : error ? <View style={s.failed}><ErrorState message={gems.length ? 'More saved gems could not be loaded.' : 'Your saved gems could not be loaded. They are still saved.'} onRetry={() => { void load(gems.length ? cursor ?? undefined : undefined); }} /></View>
      : cursor ? <View style={s.end}><PillButton label="Load more gems" onPress={() => { void load(cursor); }} /></View> : null} />;
}

const s = StyleSheet.create({
  list: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingBottom: 48, gap: 10 },
  tile: { flexDirection: 'row', alignItems: 'center', minHeight: 88, borderRadius: corner.card, paddingLeft: 20, paddingRight: 14, backgroundColor: brand.ink },
  gone: { backgroundColor: brand.soft },
  open: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 88, paddingVertical: 16 },
  pressed: { opacity: 0.75, transform: [{ scale: 0.985 }] },
  words: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...voice.card, color: brand.paper },
  goneTitle: { color: brand.ink },
  small: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  file: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', marginLeft: 6, backgroundColor: brand.inkLine },
  fileGone: { backgroundColor: brand.paper },
  waiting: { gap: 10 },
  end: { alignItems: 'flex-start', marginTop: 8 },
  /** ErrorState keeps its own distance from the edge of the screen. */
  failed: { marginHorizontal: -20 },
});
