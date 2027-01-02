/**
 * PassportStampGrid: every stamp of the collection, set on the page the way a border officer sets them. The grid of
 * the Stamps tab: the same rows, paging and presses as `stamps/StampGrid`, in the look of the passport.
 */
import React, { useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { CloudOff, EyeOff, Lock, RotateCw, Stamp } from 'lucide-react-native';
import type { PassportStampNew } from '../../services/passportStamps.ts';
import { toLegacyStamp } from '../../services/passportStampMappers.ts';
import { normalizeRarity, RARITY_LABEL } from '../../lib/stampRarity.ts';
import { brand, TILT_DEG, voice } from '../../theme/brand.ts';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { PassportEmpty } from './PassportEmpty.tsx';
import { PassportStampFace } from './PassportStampFace.tsx';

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

const VISIBILITY_LABEL: Record<string, string> = { private: 'Private', circle_only: 'Friends', friends_only: 'Friends', trip_crew: 'Crew' };

// The outer scroll height still excludes the final row when React mounts it.
// Wait for native layout before enabling the parent's 400 point paging rule.
function PageEnd({ measured }: { measured: React.MutableRefObject<boolean> }) {
  const live = React.useRef(false);
  React.useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; measured.current = false; };
  }, [measured]);
  return <View testID="stamps-page-end" pointerEvents="none" style={StyleSheet.absoluteFill} onLayout={() => { if (live.current) measured.current = true; }} />;
}

function StampOnPage({ stamp, isOwner, size, onPress }: { stamp: PassportStampNew; isOwner: boolean; size: number; onPress: () => void }) {
  const legacy = toLegacyStamp(stamp);
  const rarity = normalizeRarity(stamp.definition?.rarity);
  const closed = isOwner && stamp.visibility !== 'public' && !stamp.isRevoked;
  const hidden = isOwner && !stamp.displayOnPassport && !stamp.isRevoked;
  // A stamp named after its city says only the country under it.
  const place = [stamp.neighborhood, stamp.city, stamp.country].filter(part => part && part !== legacy.label).join(', ');
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={4} style={({ pressed }) => [s.item, pressed && s.pressed]}>
      <View style={[s.stamp, { width: size, height: size }, hidden && s.faded]}>
        <PassportStampFace
          isOwner={isOwner}
          activeArtworkUrl={stamp.activeArtworkUrl ?? stamp.definition?.universalArtworkUrl}
          thumbnailUrl={stamp.thumbnailUrl}
          stamp={legacy}
          size={size}
        />
      </View>
      <Text style={s.name} numberOfLines={2}>{legacy.label}</Text>
      {place ? <Text style={s.line} numberOfLines={2}>{place}</Text> : null}
      <Text style={s.line}>{new Date(stamp.earnedAt).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}</Text>
      {rarity !== 'common' ? <Text style={s.rarity}>{RARITY_LABEL[rarity]}</Text> : null}
      {closed && VISIBILITY_LABEL[stamp.visibility] ? (
        <View style={s.sign}><Lock size={13} strokeWidth={2.5} color={brand.ink} /><Text style={s.signText}>{VISIBILITY_LABEL[stamp.visibility]}</Text></View>
      ) : null}
      {hidden ? (
        <View style={s.sign}><EyeOff size={13} strokeWidth={2.5} color={brand.ink} /><Text style={s.signText}>Hidden</Text></View>
      ) : null}
    </Pressable>
  );
}

export function PassportStampGrid({ stamps, loading, error, isOwner, onRetry, onStampPress, emptyTitle, emptySub, endMeasured }: Props) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  // Full stamp names stay readable as system text grows. Changing FlatList's
  // column count requires a new key; the parent owns scrolling and selection.
  const columns = fontScale > 2 ? 1 : fontScale > 1.3 ? 2 : width >= 600 ? 5 : 3;
  const size = Math.round(Math.min(118, (width - 24) / columns - 16));
  const measure = { onLayout: (event: { nativeEvent: { layout: { width: number } } }) => { if (event.nativeEvent.layout.width > 0) setWidth(Math.round(event.nativeEvent.layout.width)); } };

  if (loading && stamps.length === 0) {
    return (
      <View style={s.waiting} {...measure}>
        {[0, 1, 2, 3, 4, 5].map(i => (
          <View key={i} style={[s.item, { width: `${100 / columns}%`, flex: undefined }]} aria-hidden>
            <View style={s.stamp}><ShimmerBox width={size} height={size} borderRadius={6} /></View>
            <ShimmerBox width={size * 0.8} height={13} borderRadius={7} />
          </View>
        ))}
      </View>
    );
  }
  if (error) return <PassportEmpty icon={CloudOff} title={error} action={{ label: 'Try again', onPress: onRetry, icon: RotateCw }} />;
  if (stamps.length === 0) return <PassportEmpty icon={Stamp} title={emptyTitle} body={emptySub} />;

  return (
    <View {...measure}>
      <FlatList
        key={columns}
        data={stamps}
        numColumns={columns}
        keyExtractor={stamp => stamp.id}
        scrollEnabled={false}
        style={s.list}
        initialNumToRender={4}
        windowSize={2.5}
        maxToRenderPerBatch={5}
        updateCellsBatchingPeriod={16}
        renderItem={({ item, index }) => (
          // A last row that is not full keeps its stamps in their columns.
          <View style={{ width: `${100 / columns}%` }}>
            <StampOnPage stamp={item} isOwner={isOwner} size={size} onPress={() => onStampPress(item)} />
            {endMeasured && index === stamps.length - 1 && <PageEnd measured={endMeasured} />}
          </View>
        )}
        ListFooterComponent={loading ? <ActivityIndicator size="small" color={brand.ink} style={s.more} accessible accessibilityLabel="Loading more stamps" /> : null}
      />
    </View>
  );
}

const s = StyleSheet.create({
  list: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 24 },
  waiting: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, paddingTop: 8 },
  item: { flex: 1, alignItems: 'center', paddingHorizontal: 4, paddingVertical: 14, gap: 3 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  stamp: { marginBottom: 12, transform: [{ rotate: TILT_DEG }] },
  faded: { opacity: 0.45 },
  name: { ...voice.button, fontSize: 15, lineHeight: 19, textAlign: 'center', color: brand.ink },
  line: { fontSize: 13, lineHeight: 17, fontWeight: '500', letterSpacing: -0.15, textAlign: 'center', color: brand.secondary },
  rarity: { fontSize: 13, lineHeight: 17, fontWeight: '800', letterSpacing: -0.15, textAlign: 'center', color: brand.ink },
  sign: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, backgroundColor: brand.tint },
  signText: { fontSize: 13, lineHeight: 16, fontWeight: '700', color: brand.ink },
  more: { marginVertical: 16 },
});
