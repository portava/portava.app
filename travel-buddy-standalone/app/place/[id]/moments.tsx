import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFeatureFlags } from '../../../src/context/FeatureFlagsContext.tsx';
import { createSharedMoment, listSharedMoments, type SharedMoment } from '../../../src/services/sharedMoments.ts';
import { color, radius, space, type as t, typography } from '../../../src/theme/tokens.ts';

export default function PlaceMomentsScreen() {
  const { id, placeDayId } = useLocalSearchParams<{ id: string; placeDayId?: string }>();
  const placeId = Array.isArray(id) ? id[0] : id;
  const dayId = Array.isArray(placeDayId) ? placeDayId[0] : placeDayId;
  const { isLivePlacesEnabled } = useFeatureFlags();
  const available = isLivePlacesEnabled('shared_moments_enabled');
  const [moments, setMoments] = useState<SharedMoment[] | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false);

  // `listSharedMoments` answers null for a failed read; that is not "no Moments" (DV-83).
  const load = useCallback(async () => {
    setListFailed(false); setMoments(null);
    const res = await listSharedMoments(dayId);
    if (res) setMoments(res.moments); else setListFailed(true);
  }, [dayId]);
  useEffect(() => { if (available) void load(); }, [available, load]);
  const create = async () => {
    if (!title.trim() || creating) return;
    setCreating(true);
    const result = await createSharedMoment({ title: title.trim(), placeId, placeDayId: dayId });
    setCreating(false);
    if (!result) { Alert.alert(tr('discovery.couldntCreateMoment'), tr('common.pleaseTryAgain')); return; }
    setTitle('');
    router.push(`/shared-moments/${result.moment.id}` as any);
  };

  return <SafeAreaView style={styles.safe} edges={['bottom']}>
    <Stack.Screen options={{ title: tr('discovery.sharedMoments'), headerShown: true }} />
    {!available ? <View style={styles.center}><Text style={styles.title}>{tr('discovery.sharedMomentsAreUnavailable')}</Text><Text style={styles.body}>{tr('discovery.thisSpaceOpensWhenLivePlacesShared')}</Text></View> :
      listFailed ? <View style={styles.center} testID="moments-list-error"><Text style={styles.title}>{tr('discovery.couldntLoadSharedMoments')}</Text><Pressable testID="moments-list-retry" onPress={load} style={styles.button}><Text style={styles.buttonText}>{tr('common.tryAgain')}</Text></Pressable></View> :
      moments === null ? <View style={styles.center}><ActivityIndicator color={color.signal} /></View> :
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={styles.content}>
        <Text style={styles.heading}>{tr('discovery.gatherTravelActivityIntentionally')}</Text>
        <Text style={styles.body}>{tr('discovery.nothingAddedSharedUntilPersonChooses')}</Text>
        <MomentInvitesAndSuggestions placeId={placeId} />
        <View style={styles.create}><TextInput value={title} onChangeText={setTitle} placeholder={tr('discovery.nameThisMoment')} placeholderTextColor={color.faint} style={styles.input} maxLength={140} /><Pressable testID="create-shared-moment" onPress={create} style={[styles.button, (!title.trim() || creating) && styles.disabled]} disabled={!title.trim() || creating}><Text style={styles.buttonText}>{creating ? tr('discovery.creating') : tr('common.create')}</Text></Pressable></View>
        {moments.length === 0 ? <View style={styles.empty}><Text style={styles.title}>{tr('discovery.noSharedMomentsYet')}</Text><Text style={styles.body}>{tr('discovery.startOnePeopleWhoWantContributeTogether')}</Text></View> :
          moments.map((moment) => <Pressable key={moment.id} style={styles.card} onPress={() => router.push(`/shared-moments/${moment.id}` as any)}><Text style={styles.title}>{moment.title}</Text>{moment.description ? <Text style={styles.body}>{moment.description}</Text> : null}<Text style={styles.meta}>{moment.role === 'owner' ? tr('discovery.youManageThisMoment') : tr('discovery.member')}</Text></Pressable>)}
      </FormScrollView>}
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.paper }, content: { padding: space.lg, gap: space.md },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl }, heading: { ...t.heading, color: color.ink },
  title: { ...t.bodyStrong, color: color.ink }, body: { ...typography.body, color: color.mute, textAlign: 'center' },
  create: { gap: space.sm, marginTop: space.sm }, input: { borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, ...typography.body, lineHeight: undefined, minHeight: 44, color: color.ink },
  button: { backgroundColor: color.signal, borderRadius: radius.md, padding: space.md, alignItems: 'center' }, disabled: { opacity: .5 }, buttonText: { ...t.bodyStrong, color: color.paper },
  empty: { padding: space.xl, gap: space.sm, alignItems: 'center' }, card: { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, gap: space.xs },
  meta: { ...typography.caption, color: color.signal },
});

// Testing mode WP-07 (HM-F17, HM-F18). Imported at the TAIL; ESM hoists it.
import { MomentInvitesAndSuggestions } from '../../../src/features/sharedMoments/MomentInvitesAndSuggestions.tsx'; import { tr } from '../../../src/i18n/index.ts';
