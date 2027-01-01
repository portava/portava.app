/**
 * stamps/StampGrid — responsive FlatList grid of PassportStampNew items.
 * Shows skeleton placeholders while loading, a retry button on error,
 * and friendly empty states when the stamp list is empty.
 */
import React from 'react';
import {
  View, Text, FlatList, StyleSheet, ActivityIndicator, useWindowDimensions,
} from 'react-native';
import { RotateCcw, Stamp, TriangleAlert } from 'lucide-react-native';
import { StampCard } from './StampCard.tsx';
import type { PassportStampNew } from '../../services/passportStamps.ts';
import { brand, TILT_DEG, voice } from '../../theme/brand.ts';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { PassportEmpty } from '../passport/PassportEmpty.tsx';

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
      <View style={sk.artwork}><ShimmerBox width={92} height={92} borderRadius={14} /></View>
      <ShimmerBox width={70} height={14} borderRadius={7} />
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
      <View style={styles.message}>
        <PassportEmpty icon={TriangleAlert} title={error} action={{ label: 'Try again', onPress: onRetry, icon: RotateCcw }} />
      </View>
    );
  }

  if (stamps.length === 0) {
    return (
      <View style={styles.message}>
        <PassportEmpty icon={Stamp} scene="wing" title={emptyTitle} body={emptySub} />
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
          <Text accessibilityRole="header" style={styles.heading}>Travel stamps</Text>
          <Text style={[styles.heading, styles.count]}>{stamps.length}{loading ? '…' : ''}</Text>
        </View>
      }
      initialNumToRender={4}
      windowSize={2.5}
      maxToRenderPerBatch={5}
      updateCellsBatchingPeriod={16}
      renderItem={({ item, index }) => (
        <>
          <View style={{ width: `${100 / columns}%` }}>
            <StampCard
              stamp={item}
              isOwner={isOwner}
              onPress={() => onStampPress(item)}
            />
          </View>
          {endMeasured && index === stamps.length - 1 && <PageEnd measured={endMeasured} />}
        </>
      )}
      ListFooterComponent={loading ? <ActivityIndicator size="small" color={brand.strong} style={styles.more} /> : null}
    />
  );
}

const styles = StyleSheet.create({
  album: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, paddingHorizontal: 8, paddingBottom: 10 },
  heading: { ...voice.section, color: brand.ink },
  count: { color: brand.strong, fontVariant: ['tabular-nums'] },
  // As tall as its stamps: a list grows by itself, and what follows it on the page was pushed to the foot of the screen.
  list: { flexGrow: 0, paddingHorizontal: 12, paddingTop: 28, paddingBottom: 8 },
  row: { alignItems: 'stretch' },
  skeletonGrid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, paddingTop: 28 },
  message: { paddingTop: 22 },
  more: { marginVertical: 12 },
});

const sk = StyleSheet.create({
  card: { width: '33.333%', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 4, gap: 14 },
  artwork: { transform: [{ rotate: TILT_DEG }] },
});
