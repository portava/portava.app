import React, { useCallback, useRef, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { getPlaceRecap, recapAction, type PlaceRecapDetail } from '../../src/services/placeRecaps.ts';
import { CachedImage } from '../../src/components/CachedImage.tsx'; import { MemoryCover } from '../../src/components/ui/MemoryCover.tsx';
import { RoundButton } from '../../src/components/auth/RoundButton.tsx';
import { TripNotice } from '../../src/components/trip/TripStates.tsx';
import { titleParts } from '../../src/components/trip/TripFront.tsx';
import { CityPhoto } from '../../src/components/ui/CityPhoto.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx';
import { TiltHeading } from '../../src/components/ui/TiltHeading.tsx';
import { brand, corner, displayText, displayWidth, voice } from '../../src/theme/brand.ts';

export default function RecapDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>(); const recapId = Array.isArray(id) ? id[0] : id;
  const [detail, setDetail] = useState<PlaceRecapDetail | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const requestGeneration = useRef(0);
  const load = useCallback(async () => {
    if (!recapId) return;
    const generation = ++requestGeneration.current;
    setDetail(undefined); setLoadError(null);
    const result = await getPlaceRecap(recapId);
    if (generation !== requestGeneration.current) return;
    setDetail(result.data); setLoadError(result.error);
  }, [recapId]);
  useFocusEffect(useCallback(() => { void load(); return () => { requestGeneration.current += 1; }; }, [load]));
  const act = async (action: 'review' | 'publish' | 'regenerate' | 'archive' | 'restore') => {
    if (!recapId || acting) return;
    setActing(true);
    const result = await recapAction(recapId, action);
    setActing(false);
    if (!result) { Alert.alert('Couldn’t update recap', 'Please try again.'); return; } void load();
  };
  const { width, height, fontScale } = useWindowDimensions();
  // The header (and its back button) shows in every state: the loading and
  // unavailable screens used to have none, so the only way out was a gesture.
  const header = <Stack.Screen options={{ title: 'Travel recap', headerShown: true }} />;
  if (detail === undefined) {
    return (
      <SafeAreaView style={styles.safe} edges={['bottom']}>{header}
        <View style={styles.page} accessible accessibilityRole="progressbar" accessibilityLabel="Loading the recap">
          <View style={[styles.photo, styles.waitingPhoto, { minHeight: Math.max(340, Math.min(500, height * 0.5)) }]}>
            <View style={[styles.bar, { width: '70%' }]} /><View style={[styles.bar, { width: '44%' }]} />
          </View>
          <View style={styles.waiting}><ShimmerBox height={20} width="92%" /><ShimmerBox height={20} width="64%" /></View>
        </View>
      </SafeAreaView>
    );
  }
  if (!detail || !detail.version) {
    const message = loadError === 'disabled' ? 'Recaps are not enabled for this place yet.'
      : loadError === 'removed' ? 'This recap was removed from your archive.'
        : loadError === 'network' ? 'Check your connection and try again.'
          : 'This recap is unavailable right now.';
    return (
      <SafeAreaView style={styles.safe} edges={['bottom']}>{header}
        <TripNotice underBar scene="road" lead="This recap is" accent="unavailable" text={message}
          action={loadError === 'network' || loadError === 'server' ? { label: 'Try again', onPress: () => void load() } : undefined} />
      </SafeAreaView>
    );
  }
  const version = detail.version; const canReview = version.status === 'draft'; const canPublish = version.status === 'reviewed';
  const { lead, accent } = titleParts(version.title);
  const widest = Math.max(displayWidth(accent), ...lead.split(' ').map(displayWidth));
  const size = Math.round(Math.max(32, Math.min(66, (Math.min(width, 720) - 64) / widest)) / Math.max(1, Math.min(fontScale, 1.35)));
  const city = version.place_snapshot?.city;
  const name = (
    <>
      <TiltHeading key={accent} lead={lead || undefined} accent={accent} size={size} color={brand.paper} label={version.title} />
      <Text style={styles.version}>Version {version.version_number}, {version.status}</Text>
    </>
  );
  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>{header}
      <ScrollView contentContainerStyle={styles.content}>
        {city
          ? <CityPhoto city={city} shade="hero" width={1000} height={1000} style={[styles.photo, { minHeight: Math.max(340, Math.min(500, height * 0.5)) }]}>{name}</CityPhoto>
          : <View style={[styles.photo, styles.noPhoto]}>{name}</View>}
        <Text style={styles.summary}>{version.summary || 'Draft recap. Review the suggested chapters before publishing.'}</Text>
        {detail.chapters.map((chapter, index) => (
          <View key={chapter.id} style={styles.chapter}>
            <Text style={styles.number} aria-hidden maxFontSizeMultiplier={1.3}>{index + 1}</Text>
            <View style={styles.words}>
              <Text style={styles.title}>{chapter.title}</Text>
              <Text style={styles.body}>{chapter.body}</Text>
              {chapter.origin === 'compass_suggested' ? <Text style={styles.note}>Compass suggestion grounded in selected sources</Text> : null}
            </View>
          </View>
        ))}
        {detail.snapshots.filter((s) => s.snapshot_kind === 'post').map((source) => (
          <View key={`${source.source_id}-snapshot`} style={styles.source}>
            <MemoryCover uri={source.payload.mediaUrl} mediaType={source.payload.mediaType} posterUri={source.payload.thumbnailUrl} style={styles.image}>{source.payload.thumbnailUrl ?? source.payload.mediaUrl ? <CachedImage source={{ uri: source.payload.thumbnailUrl ?? source.payload.mediaUrl! }} style={styles.image} /> : null}</MemoryCover>
            <Text style={styles.caption}>{source.payload.caption ?? 'Archived source snapshot'}</Text>
          </View>
        ))}
        <Text style={[styles.note, styles.kept]}>Published versions preserve their captured place and media details. Regenerating creates a new draft; it never changes published history.</Text>
        <View style={styles.actions}>
          {canReview ? <RoundButton title="Review suggestions" disabled={acting} onPress={() => act('review')} /> : null}
          {canPublish ? <RoundButton title="Publish recap" disabled={acting} onPress={() => act('publish')} /> : null}
          <RoundButton title="Create new version" look="soft" disabled={acting} onPress={() => act('regenerate')} />
          {detail.recap.status === 'archived'
            ? <RoundButton title="Restore recap" look="soft" disabled={acting} onPress={() => act('restore')} />
            : <RoundButton title="Archive recap" look="soft" disabled={acting} onPress={() => act('archive')} />}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: brand.paper },
  page: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  content: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingBottom: 32 },
  photo: { justifyContent: 'flex-end', marginHorizontal: 12, marginTop: 4, padding: 20, paddingBottom: 24, borderRadius: corner.card + 4 },
  /** Nothing says which city it is, so no picture stands for it. */
  noPhoto: { backgroundColor: brand.ink, paddingTop: 96 },
  version: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.paper, marginTop: 14 },
  summary: { fontSize: 20, lineHeight: 28, fontWeight: '600', letterSpacing: -0.4, color: brand.ink, marginHorizontal: 20, marginTop: 26, marginBottom: 6 },
  chapter: { flexDirection: 'row', gap: 16, marginHorizontal: 20, marginTop: 28 },
  number: { ...displayText(44), minWidth: 42, color: brand.ink },
  words: { flex: 1, gap: 6, paddingTop: 5 },
  title: { ...voice.card, color: brand.ink },
  body: { fontSize: 17, lineHeight: 25, letterSpacing: -0.2, color: brand.ink },
  note: { fontSize: 14.5, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary },
  source: { marginHorizontal: 12, marginTop: 30, gap: 12 },
  image: { height: 280, width: '100%', borderRadius: corner.card },
  caption: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink, marginHorizontal: 8 },
  kept: { marginHorizontal: 20, marginTop: 34 },
  actions: { gap: 10, marginHorizontal: 20, marginTop: 18 },
  waitingPhoto: { backgroundColor: brand.ink, gap: 12 },
  bar: { height: 42, borderRadius: 14, backgroundColor: brand.inkLine },
  waiting: { padding: 20, paddingTop: 28, gap: 12 },
});
