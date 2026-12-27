import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFeatureFlags } from '../../../src/context/FeatureFlagsContext.tsx';
import { createSharedMoment, listSharedMoments, type SharedMoment } from '../../../src/services/sharedMoments.ts';
import { color, radius, space, type as t, typography } from '../../../src/theme/tokens.ts';

export default function PlaceMomentsScreen() { return <ViewerMoments key={useAccountKey()} />; } function ViewerMoments() { // one person's Moments: only another account or signing out starts the screen again, never a token or a block, which would take a typed title
  const { id, placeDayId } = useLocalSearchParams<{ id: string; placeDayId?: string }>();
  const placeId = Array.isArray(id) ? id[0] : id;
  const dayId = Array.isArray(placeDayId) ? placeDayId[0] : placeDayId;
  const { isLivePlacesEnabled } = useFeatureFlags();
  const available = isLivePlacesEnabled('shared_moments_enabled');
  const [moments, setMoments] = useState<SharedMoment[] | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false); const invitesKey = usePrivateSurfaceKey(); // follows a block too: only the invitations and suggestions are read again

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
    if (!result) { Alert.alert('Couldn’t create Moment', 'Please try again.'); return; }
    setTitle('');
    router.push(`/shared-moments/${result.moment.id}` as any);
  };

  return <SafeAreaView style={styles.safe} edges={['bottom']}>
    <Stack.Screen options={{ title: 'Shared Moments', headerShown: true }} />
    {!available ? <View style={styles.center}><Text style={styles.title}>Shared Moments are unavailable</Text><Text style={styles.body}>This space opens when Live Places and Shared Moments are enabled.</Text></View> :
      listFailed ? <View style={styles.center} testID="moments-list-error"><Text style={styles.title}>Couldn’t load Shared Moments</Text><Pressable accessibilityRole="button" testID="moments-list-retry" onPress={load} style={styles.button}><Text style={styles.buttonText}>Try again</Text></Pressable></View> :
      moments === null ? <View style={styles.center}><ActivityIndicator color={color.signal} /></View> :
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={styles.content}>
        <Text style={styles.heading}>Gather travel activity intentionally</Text>
        <Text style={styles.body}>Nothing is added or shared until a person chooses it.</Text>
        <MomentInvitesAndSuggestions key={invitesKey} placeId={placeId} />
        <View style={styles.create}><TextInput value={title} onChangeText={setTitle} accessibilityLabel="Name of this Moment" placeholder="Name this Moment" placeholderTextColor={color.faint} style={styles.input} maxLength={140} /><Pressable accessibilityRole="button" testID="create-shared-moment" onPress={create} style={[styles.button, (!title.trim() || creating) && styles.disabled]} disabled={!title.trim() || creating}><Text style={styles.buttonText}>{creating ? 'Creating…' : 'Create'}</Text></Pressable></View>
        {moments.length === 0 ? <View style={styles.empty}><Text style={styles.title}>No Shared Moments yet</Text><Text style={styles.body}>Start one for people who want to contribute together.</Text></View> :
          moments.map((moment) => <Pressable accessibilityRole="button" key={moment.id} style={styles.card} onPress={() => router.push(`/shared-moments/${moment.id}` as any)}><Text style={styles.title}>{moment.title}</Text>{moment.description ? <Text style={styles.body}>{moment.description}</Text> : null}<Text style={styles.meta}>{moment.role === 'owner' ? 'You manage this Moment' : 'Member'}</Text></Pressable>)}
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
import { MomentInvitesAndSuggestions } from '../../../src/features/sharedMoments/MomentInvitesAndSuggestions.tsx'; import { useAccountKey } from '../../../src/hooks/useAccountKey.ts'; import { usePrivateSurfaceKey } from '../../../src/hooks/usePrivateSurfaceKey.ts';
