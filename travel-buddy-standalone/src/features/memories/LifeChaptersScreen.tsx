import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { usePrivateFocusEffect } from '../../hooks/usePrivateSurfaceKey.ts';
import { currentSocialVersion, useSocialVersion } from '../../hooks/useSocialVersion.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../../context/SessionContext.tsx';
import { onAuthChange } from '../../services/auth.ts';
import { getLifeChapters, type LifeChaptersResult } from '../../services/memoryChapters.ts';
import { color, radius, space, type as typography } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

type State = { ownerId: string; result: LifeChaptersResult; current: () => boolean } | null;

export function LifeChaptersScreen() {
  'use no memo'; const { userId, sessionRevision } = useSession();
  const social = useSocialVersion();
  const insets = useSafeAreaInsets();
  const [state, setState] = useState<State>(null);
  const [reload, setReload] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [observedAuth, setObservedAuth] = useState<{ userId: string | null } | null>(null);
  const ownerId = observedAuth && observedAuth.userId !== userId ? null : userId;
  const generation = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);

  useEffect(() => onAuthChange((nextUserId) => {
    generation.current++;
    activeRequest.current?.abort();
    setState(null);
    setExpanded(null);
    setObservedAuth({ userId: nextUserId });
    setReload((previous) => previous + 1);
  }), []);

  usePrivateFocusEffect(useCallback(() => {
    const requestGeneration = ++generation.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    setState(null);
    setExpanded(null);
    if (ownerId) {
      const current = () => generation.current === requestGeneration && !controller.signal.aborted
        && currentSocialVersion() === social;
      void getLifeChapters(controller.signal, { viewerId:ownerId, signal:controller.signal, isCurrent:current }).then(result => {
        if (current()) setState({ ownerId, result, current });
      });
    }
    return () => {
      generation.current++;
      controller.abort();
      setState(null);
      setExpanded(null);
    };
  }, [ownerId, reload, sessionRevision, social]));

  const result = state?.ownerId === ownerId && state.current() ? state.result : null;
  return (
    <View style={[styles.screen, { paddingTop: insets.top + space.md }]} testID="life-chapters-screen">
      <View style={styles.heading}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel={tr('common.goBack')}><Text style={styles.link}>{tr('common.back')}</Text></Pressable>
        <Text style={styles.title} accessibilityRole="header">{tr('memories.lifeChapters')}</Text>
      </View>
      <Text style={styles.note}>{tr('memories.privateChaptersConnectExistingMemories')}</Text>
      {!ownerId ? <Text style={styles.note}>{tr('memories.signSeeLifeChapters')}</Text>
        : !result ? <ActivityIndicator accessibilityLabel={tr('memories.loadingLifeChapters')} color={color.signal} />
          : !result.ok ? <View style={styles.message}>
            <Text style={styles.note}>{result.message}</Text>
            <Pressable onPress={() => setReload((previous) => previous + 1)} accessibilityRole="button" testID="chapters-retry"><Text style={styles.link}>{tr('common.tryAgain')}</Text></Pressable>
          </View>
            : <FlatList
              data={result.chapters}
              keyExtractor={(chapter) => chapter.id}
              contentContainerStyle={{ paddingBottom: insets.bottom + space.lg, gap: space.md }}
              ListHeaderComponent={result.recordedTimeCount > 0 ? <Text style={styles.note}>{tr('memories.someDatesReflectWhenMemoriesWereRecorded')}</Text> : null}
              ListEmptyComponent={<Text style={styles.note}>{tr('memories.noChaptersYetRecurringPlacesPeopleWill')}</Text>}
              ListFooterComponent={result.truncated ? <Text style={styles.note}>{tr('memories.builtFromPartHistoryNotCompleteLifetime')}</Text> : null}
              renderItem={({ item, index }) => <View style={styles.card}>
                <Pressable onPress={() => setExpanded((current) => current === item.id ? null : item.id)} accessibilityRole="button" accessibilityState={{ expanded: expanded === item.id }} testID={`chapter-${index}`}>
                  <Text style={styles.title}>{item.kind === 'place' ? tr('memories.aPlaceReturn') : tr('memories.aCompanionAcrossVisits')}</Text>
                  <Text style={styles.note}>{tr('memories.memories2', { count: item.memoryIds.length, from: new Date(item.startedAt).getUTCFullYear(), to: new Date(item.endedAt).getUTCFullYear() })}</Text>
                  <Text style={styles.link}>{expanded === item.id ? tr('memories.hideMemories') : tr('memories.exploreMemories')}</Text>
                </Pressable>
                {expanded === item.id ? item.memoryIds.map((memoryId, memoryIndex) => <Pressable key={memoryId} style={styles.memory} accessibilityRole="button" onPress={() => { if (state?.current()) router.push(`/memory/${memoryId}` as never); }}>
                  <Text style={styles.link}>{tr('memories.openMemory', { memoryIndex: memoryIndex + 1 })}</Text>
                </Pressable>) : null}
              </View>}
            />}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: space.lg, gap: space.md, backgroundColor: color.paper },
  heading: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  title: { ...(typography.bodyStrong as object), color: color.ink },
  note: { ...(typography.small as object), color: color.mute, marginVertical: space.xs },
  link: { ...(typography.bodyStrong as object), color: color.deep, paddingVertical: space.sm },
  message: { gap: space.sm },
  card: { padding: space.md, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, backgroundColor: color.paperRaised },
  memory: { borderTopWidth: 1, borderColor: color.haze },
});
