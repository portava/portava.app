import { StampArtwork } from './StampArtwork.tsx';
import { cityDesign } from '../lib/cityStamps/catalog.ts';
import React from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import type { PassportStamp } from '../types/models.ts';
import { IllustratedStamp, CITY_ART } from './IllustratedStamp.tsx';
import { brand, corner, voice } from '../theme/brand.ts';

/** One collectible stamp, as the Passport draws it: the city's plate, or the struck plate of its kind. Its name stands under it unless the plate says it. */
export function StampBadge({
  stamp, size = 84, rotate = 0, onPress,
}: {
  stamp: PassportStamp;
  size?: number;
  rotate?: number;
  onPress?: () => void;
}) {
  const city = cityDesign(stamp);
  return (
    <View style={{ width: size, alignItems: 'center', gap: 7 }}>
      <StampArtwork stamp={stamp} size={size} rotate={rotate} plate onPress={onPress} />
      {city && stamp.label.trim().toLowerCase() === city.city.toLowerCase() ? null : <Text style={styles.name} numberOfLines={2}>{stamp.label}</Text>}
    </View>
  );
}

/** Small horizontal hero strip for the profile. 4–6 featured, taps to /stamps. */
export function StampStrip({ stamps }: { stamps: PassportStamp[] }) {
  const earned = stamps.filter((s) => !s.locked);
  const featured = (earned.length ? earned : stamps).slice(0, 6);
  return (
    <View style={styles.stripWrap}>
      <Pressable accessibilityRole="button" style={styles.stripHead} onPress={() => router.push('/stamps')}>
        <View style={styles.stripWords}>
          <Text style={styles.stripTitle}>Passport Stamps</Text>
          <Text style={styles.stripCount}>{earned.length} earned</Text>
        </View>
        <Text style={styles.viewAll}>View all</Text>
        <ChevronRight size={18} strokeWidth={2.4} color={brand.ink} />
      </Pressable>
      {earned.length === 0 ? (
        <View style={styles.emptyStrip}>
          <Text style={styles.emptyText}>No stamps yet. Join a plan or visit a city to earn your first.</Text>
        </View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
          {featured.map((s, i) => (
            <StampBadge key={s.id} stamp={s} size={76} rotate={((i % 3) - 1) * 3} onPress={() => router.push('/stamps')} />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  name: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: brand.ink, textAlign: 'center' },
  stripWrap: { marginTop: 24 },
  stripHead: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 20, marginBottom: 10 },
  stripWords: { flex: 1, minWidth: 0 },
  stripTitle: { ...voice.section, color: brand.ink },
  stripCount: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, fontVariant: ['tabular-nums'], color: brand.secondary },
  viewAll: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  strip: { gap: 14, paddingHorizontal: 20, paddingVertical: 8 },
  emptyStrip: { marginHorizontal: 20, padding: 20, borderRadius: corner.ticket, backgroundColor: brand.soft },
  emptyText: { fontSize: 17, lineHeight: 24, letterSpacing: -0.3, color: brand.ink },
});

/* ── Featured strip using Level-2 illustrated stamps (matches the mockup) ── */
function citySlugOf(stamp: PassportStamp): string | null {
  const hay = `${stamp.label} ${stamp.sublabel ?? ''}`.toLowerCase();
  for (const slug of Object.keys(CITY_ART)) if (hay.includes(slug)) return slug;
  return null;
}

export function FeaturedStamps({ stamps }: { stamps: PassportStamp[] }) {
  const earned = stamps.filter((s) => !s.locked);
  const featured = (earned.length ? earned : stamps).slice(0, 5);
  return (
    <View style={fs.wrap}>
      <Pressable accessibilityRole="button" style={styles.stripHead} onPress={() => router.push('/stamps')}>
        <View style={styles.stripWords}><Text style={styles.stripTitle}>Featured stamps</Text></View>
        <Text style={styles.viewAll}>View all</Text>
        <ChevronRight size={18} strokeWidth={2.4} color={brand.ink} />
      </Pressable>
      {earned.length === 0 ? (
        <View style={styles.emptyStrip}><Text style={styles.emptyText}>No stamps yet. Join a plan or visit a city to earn your first.</Text></View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
          {featured.map((s) => {
            const slug = citySlugOf(s);
            const isExp = !slug; // non-city -> experience-style stamp
            return (
              <Pressable accessibilityRole="button" key={s.id} onPress={() => router.push('/stamps')}>
                <IllustratedStamp
                  slug={slug ?? 'generic'}
                  size={92}
                  locked={s.locked}
                  experienceLabel={isExp ? { title: s.label, sub: s.sublabel ?? '', tint: brand.strong } : undefined}
                />
              </Pressable>
            );
          })}
          {/* On to all of them */}
          <Pressable accessibilityRole="button" style={fs.more} onPress={() => router.push('/stamps')}>
            <ChevronRight size={24} strokeWidth={2.4} color={brand.paper} />
            <Text style={fs.moreText}>More{'\n'}Stamps</Text>
          </Pressable>
        </ScrollView>
      )}
    </View>
  );
}

const fs = StyleSheet.create({
  wrap: { marginTop: 8 },
  more: { width: 92, height: 120, borderRadius: corner.tile, backgroundColor: brand.ink, alignItems: 'flex-start', justifyContent: 'space-between', padding: 14 },
  moreText: { fontSize: 15, lineHeight: 19, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
});
