/**
 * NeighborhoodMatchSection — entry-point banner on the trip page.
 *
 * Calls fetchNeighborhoodMatch on mount. Renders nothing when the service
 * returns null (flag off / unconfigured). When non-null, shows a "Where
 * should I stay?" banner that opens NeighborhoodMatchSheet.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { ArrowUpRight } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { SIDE, tripCard } from '../../features/trips/shared/tripLook.tsx';
import { fetchNeighborhoodMatch } from '../../services/neighborhoods.ts';
import { NeighborhoodMatchSheet } from './NeighborhoodMatchSheet.tsx';

export interface NeighborhoodMatchSectionProps {
  tripId: string;
}

export function NeighborhoodMatchSection({ tripId }: NeighborhoodMatchSectionProps) {
  const [checking, setChecking] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function check() {
      const result = await fetchNeighborhoodMatch(tripId);
      if (!cancelled) {
        setEnabled(result !== null);
        setChecking(false);
      }
    }
    check();
    return () => { cancelled = true; };
  }, [tripId]);

  // Render nothing while checking or when flag is off
  if (checking || !enabled) return null;

  return (
    <>
      <Pressable
        style={({ pressed }) => [styles.banner, pressed && styles.pressed]}
        onPress={() => setSheetOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="Where should I stay? Find neighborhood matches"
      >
        <CityPhoto scene="crowd" shade="foot" width={900} height={520} style={styles.photo}>
          <View style={styles.words}>
            <Text style={styles.bannerTitle}>Where should I stay?</Text>
            <Text style={styles.bannerSub}>Find the best neighborhoods for your trip</Text>
          </View>
          <ArrowUpRight size={28} strokeWidth={2.3} color={brand.paper} />
        </CityPhoto>
      </Pressable>

      <NeighborhoodMatchSheet
        visible={sheetOpen}
        tripId={tripId}
        onClose={() => setSheetOpen(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  banner: { marginHorizontal: SIDE, marginTop: 14, borderRadius: corner.card, overflow: 'hidden' },
  photo: { flexDirection: 'row', alignItems: 'flex-end', gap: 12, minHeight: 190, borderRadius: corner.card, padding: 20, paddingTop: 80 },
  words: { flex: 1 },
  bannerTitle: { ...voice.section, color: brand.paper },
  bannerSub: { ...tripCard.body, color: brand.paper, marginTop: 4 },
  pressed: { opacity: 0.9, transform: [{ scale: 0.985 }] },
});
