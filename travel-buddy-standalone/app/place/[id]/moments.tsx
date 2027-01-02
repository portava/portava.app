import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { ChevronRight, UsersRound, WifiOff } from 'lucide-react-native';
import { useFeatureFlags } from '../../../src/context/FeatureFlagsContext.tsx';
import { createSharedMoment, listSharedMoments, type SharedMoment } from '../../../src/services/sharedMoments.ts';
import { AppHeader } from '../../../src/components/ui/AppHeader.tsx'; import { EmptyState } from '../../../src/components/ui/EmptyState.tsx'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { FieldLabel, SettingsButton, TextField } from '../../../src/components/settings/SettingsUI.tsx'; import { ShimmerBox } from '../../../src/components/ui/ShimmerBox.tsx';
import { brand, corner, voice } from '../../../src/theme/brand.ts';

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

  const { bottom } = useSafeAreaInsets(), idle = !title.trim() || creating;
  return <View style={styles.page}>
    <Stack.Screen options={{ title: 'Shared Moments', headerShown: false }} />
    <AppHeader variant="detail" title="Shared Moments" onBack={() => returnToPreviousScreen('/(tabs)/discovery')} />
    {!available ? <View style={styles.middle}><EmptyState icon={UsersRound} title="Shared Moments are unavailable" description="This space opens when Live Places and Shared Moments are enabled." /></View> :
      listFailed ? <View style={styles.middle} testID="moments-list-error"><EmptyState icon={WifiOff} title="Couldn’t load Shared Moments" /><View style={[styles.column, styles.retry]}><SettingsButton label="Try again" tone="ink" testID="moments-list-retry" onPress={load} /></View></View> :
      moments === null ? <View style={[styles.column, styles.content]} accessible accessibilityRole="progressbar" accessibilityLabel="Loading"><ShimmerBox width="100%" height={58} borderRadius={18} /><ShimmerBox width="100%" height={96} borderRadius={corner.card} /><ShimmerBox width="100%" height={96} borderRadius={corner.card} /></View> :
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={[styles.column, styles.content, { paddingBottom: bottom + 40 }]}>
        <View style={styles.intro}>
          <Text accessibilityRole="header" style={styles.heading}>Gather travel activity intentionally</Text>
          <Text style={styles.body}>Nothing is added or shared until a person chooses it.</Text>
        </View>
        <MomentInvitesAndSuggestions key={invitesKey} placeId={placeId} />
        <View style={styles.create}>
          <FieldLabel>Name this Moment</FieldLabel>
          <TextField value={title} onChangeText={setTitle} accessibilityLabel="Name of this Moment" placeholder="Name this Moment" maxLength={140} />
          <SettingsButton label={creating ? 'Creating…' : 'Create'} testID="create-shared-moment" tone="main" onPress={create} busy={creating} disabled={idle} />
        </View>
        {moments.length === 0 ? <EmptyState icon={UsersRound} title="No Shared Moments yet" description="Start one for people who want to contribute together." /> :
          moments.map((moment) => <Pressable accessibilityRole="button" key={moment.id} style={({ pressed }) => [styles.card, pressed && styles.pressed]} onPress={() => router.push(`/shared-moments/${moment.id}` as any)}>
            <View style={styles.flex}>
              <Text style={styles.title}>{moment.title}</Text>
              {moment.description ? <Text style={styles.body}>{moment.description}</Text> : null}
              <Text style={styles.meta}>{moment.role === 'owner' ? 'You manage this Moment' : 'Member'}</Text>
            </View>
            <ChevronRight size={22} strokeWidth={2.3} color={brand.secondary} />
          </Pressable>)}
      </FormScrollView>}
  </View>;
}
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  flex: { flex: 1, minWidth: 0, gap: 4 },
  middle: { flex: 1, justifyContent: 'center', paddingBottom: 48 },
  retry: { maxWidth: 480, paddingHorizontal: 24 },
  column: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20 },
  content: { gap: 16, paddingTop: 8 },
  intro: { gap: 6 },
  heading: { ...voice.section, color: brand.ink },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  create: { gap: 10, marginVertical: 14 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: brand.soft, borderRadius: corner.card, padding: 20 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.985 }] },
  title: { ...voice.card, color: brand.ink },
  meta: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.15, color: brand.ink, marginTop: 4 },
});

// Testing mode WP-07 (HM-F17, HM-F18). Imported at the TAIL; ESM hoists it.
import { MomentInvitesAndSuggestions } from '../../../src/features/sharedMoments/MomentInvitesAndSuggestions.tsx'; import { useAccountKey } from '../../../src/hooks/useAccountKey.ts'; import { usePrivateSurfaceKey } from '../../../src/hooks/usePrivateSurfaceKey.ts';
