import React, { useCallback, useRef, useState } from 'react';
import { View, Text, FlatList, Pressable, ActivityIndicator } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { FolderPlus } from 'lucide-react-native'; import { ChevronLeft } from './icons/directional.tsx';
import { getMySavedGems, type SavedGem } from '../services/collections.ts';
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { color, space, type as t } from '../theme/tokens.ts'; import { tr } from '../i18n/index.ts';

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
  return <View style={{ flex: 1 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg }}>
      <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel={tr('common.back')}><ChevronLeft color={color.ink} /></Pressable>
      <Text style={[t.heading, { flexShrink: 1 }]}>{tr('gems.savedGems')}</Text>
    </View>
    <FlatList data={gems} keyExtractor={g => g.id} contentContainerStyle={{ padding: space.lg, gap: space.md }}
      renderItem={({ item }) => <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Pressable disabled={!item.title} onPress={() => router.push(`/gems/${item.id}` as any)}
          accessibilityRole="button" style={{ flex: 1, paddingVertical: space.md }}>
          <Text style={t.bodyStrong}>{item.title ?? tr('gems.gemUnavailable')}</Text>
          {!item.title ? <Text style={t.small}>{tr('gems.deletedNoLongerVisible')}</Text> : null}
        </Pressable>
        {onOrganize ? <Pressable onPress={() => onOrganize(item.id)} accessibilityRole="button" accessibilityLabel={tr('gems.manageCollections', { title: item.title ?? tr('gems.gem') })} hitSlop={10}>
          <FolderPlus color={color.deep} size={22} />
        </Pressable> : null}
      </View>}
      ListEmptyComponent={!loading && !error ? <Text style={t.body}>{tr('gems.noSavedGemsYetBookmarkGemKeep')}</Text> : null}
      ListFooterComponent={loading ? <ActivityIndicator color={color.signal} /> : error
        ? <Pressable accessibilityRole="button" onPress={() => { void load(gems.length ? cursor ?? undefined : undefined); }}><Text style={t.bodyStrong}>{tr('gems.couldntLoadSavedGemsTapRetry')}</Text></Pressable>
        : cursor ? <Pressable accessibilityRole="button" onPress={() => { void load(cursor); }}><Text style={t.bodyStrong}>{tr('gems.loadMoreGems')}</Text></Pressable> : null} />
  </View>;
}
