/**
 * stamps/StampGrid — responsive FlatList grid of PassportStampNew items.
 * Shows skeleton placeholders while loading, a retry button on error,
 * and friendly empty states when the stamp list is empty.
 */
import React from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet, ActivityIndicator, useWindowDimensions,
} from 'react-native';
import { AlertCircle } from 'lucide-react-native';
import { StampCard } from './StampCard.tsx';
import type { PassportStampNew } from '../../services/passportStamps.ts';
import { color, space, radius, type as t, avatar } from '../../theme/tokens.ts';

interface Props {
  stamps: PassportStampNew[];
  loading: boolean;
  error: string | null;
  isOwner: boolean;
  onRetry: () => void;
  onStampPress: (stamp: PassportStampNew) => void;
  emptyTitle: string;
  emptySub: string;
  endMeasured?: React.MutableRefObject<boolean>;
}

// The outer scroll height still excludes the final row when React mounts it.
// Wait for native layout before enabling the parent's 400 point paging rule.
function PageEnd({ measured }: { measured: React.MutableRefObject<boolean> }) {
  const live = React.useRef(false);
  React.useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; measured.current = false; };
  }, [measured]);
  return (
    <View
      testID="stamps-page-end"
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      onLayout={() => { if (live.current) measured.current = true; }}
    />
  );
}

function SkeletonCard() {
  return (
    <View style={sk.card}>
      <View style={sk.artwork} />
      <View style={sk.line1} />
      <View style={sk.line2} />
    </View>
  );
}

export function StampGrid({
  stamps, loading, error, isOwner, onRetry, onStampPress, emptyTitle, emptySub, endMeasured,
}: Props) {
  const { fontScale } = useWindowDimensions();
  // Full stamp names stay readable as system text grows. Changing FlatList's
  // column count requires a new key; the parent owns scrolling and selection.
  const columns = fontScale > 2 ? 1 : fontScale > 1.3 ? 2 : 3;
  if (loading && stamps.length === 0) {
    return (
      <View style={styles.skeletonGrid}>
        {[0, 1, 2, 3, 4, 5].map((i) => <SkeletonCard key={i} />)}
      </View>
    );
  }

  if (error) {
    return (
      <View style={styles.center}>
        <AlertCircle size={28} color={color.mute} />
        <Text style={styles.errorText}>{error}</Text>
        <Pressable accessibilityRole="button" style={styles.retryBtn} onPress={onRetry}>
          <Text style={styles.retryText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  if (stamps.length === 0) {
    return (
      <View style={styles.center}>
        <Text style={styles.emptyTitle}>{emptyTitle}</Text>
        <Text style={styles.emptySub}>{emptySub}</Text>
      </View>
    );
  }

  return (
    <FlatList
      key={columns}
      data={stamps}
      numColumns={columns}
      keyExtractor={(s) => s.id}
      scrollEnabled={false}
      columnWrapperStyle={columns > 1 ? styles.row : undefined}
      style={styles.list}
      ListHeaderComponent={
        <View style={styles.album}>
          <Text style={styles.heading}>TRAVEL STAMPS</Text>
          <View style={styles.rule} />
          <Text style={styles.heading}>{String(stamps.length).padStart(2, '0')}{loading ? '…' : ''}</Text>
        </View>
      }
      initialNumToRender={4}
      windowSize={2.5}
      maxToRenderPerBatch={5}
      updateCellsBatchingPeriod={16}
      renderItem={({ item, index }) => (
        <>
          <StampCard
            stamp={item}
            isOwner={isOwner}
            onPress={() => onStampPress(item)}
          />
          {endMeasured && index === stamps.length - 1 && <PageEnd measured={endMeasured} />}
        </>
      )}
      ListFooterComponent={loading ? <ActivityIndicator size="small" color={color.signal} style={{ marginVertical: space.md }} /> : null}
    />
  );
}

const styles = StyleSheet.create({
  album: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.md },
  heading: { fontSize: 10, fontWeight: '700', letterSpacing: 1.6, color: color.mute },
  rule: { height: 1, backgroundColor: color.haze, flex: 1 },
  list:         { paddingHorizontal: space.md, paddingBottom: space.xl },
  row:          { flex: 1 },
  skeletonGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: space.md,
    gap: 0,
  },
  center: {
    alignItems: 'center',
    paddingVertical: space.xxl,
    paddingHorizontal: space.xl,
    gap: space.sm,
  },
  errorText:  { ...t.body, color: color.mute, textAlign: 'center' },
  retryBtn: {
    marginTop: space.sm,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.signal,
  },
  retryText:  { ...t.bodyStrong, color: color.signal },
  emptyTitle: { ...t.bodyStrong, color: color.ink, textAlign: 'center' },
  emptySub:   { ...t.small, color: color.mute, textAlign: 'center', lineHeight: 18 },
});

const sk = StyleSheet.create({
  card: {
    width: '33.333%',
    alignItems: 'center',
    paddingVertical: space.md,
    paddingHorizontal: space.xs,
    gap: 6,
  },
  artwork: {
    width: avatar.s64, height: avatar.s64, borderRadius: avatar.s64 / 2,
    backgroundColor: color.haze,
    marginBottom: 4,
  },
  line1: { width: 54, height: 10, borderRadius: 5, backgroundColor: color.haze },
  line2: { width: 40, height: 8,  borderRadius: 4, backgroundColor: color.haze, opacity: 0.6 },
});
