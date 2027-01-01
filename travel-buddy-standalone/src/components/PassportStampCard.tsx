import { StampArtwork } from './StampArtwork.tsx';
import { cityDesign } from '../lib/cityStamps/catalog.ts';
import React from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import {
  MapPin, Moon, Utensils, Users, Gem, ShieldCheck, Plane, Lock, ChevronRight,
} from 'lucide-react-native';
import type { ComponentType } from 'react';
import type { PassportStamp } from '../types/models.ts';
import { brand, corner, TILT, voice } from '../theme/brand.ts';

type LucideIcon = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

/**
 * Header stamp strip — Level-1 OFFICIAL passport format (CITY · CATEGORY ink
 * stamps), NOT illustrated city art (that's reserved for the full Stamps page).
 * Consistent frame, muted ink, distressed border, no overflow. 4–6 max.
 *
 * Maps the existing stamp data model into {city, category, date/status} without
 * faking dates: missing date -> "LOCKED"/"SOON" or omitted.
 */

type StampView = { city: string; category: string; status: string; Icon: LucideIcon; locked: boolean };

const KIND_CATEGORY: Record<string, { category: string; Icon: LucideIcon }> = {
  city: { category: 'Arrival', Icon: Plane },
  plan: { category: 'Joined', Icon: Users },
  gem: { category: 'Found', Icon: Gem },
  safe: { category: 'Checked', Icon: ShieldCheck },
  host: { category: 'Hosted', Icon: MapPin },
  perk: { category: 'Perk', Icon: Gem },
};

/** Derive a clean CITY · CATEGORY view from a stamp, honest about dates. */
function toView(s: PassportStamp): StampView {
  const km = KIND_CATEGORY[s.kind] ?? { category: 'Stamp', Icon: MapPin };
  // city stamps: label is the city; non-city: label is the achievement
  const city = s.label;
  // category: prefer an explicit sublabel hint, else kind-based
  let category = km.category;
  let Icon = km.Icon;
  const sub = (s.sublabel ?? '').toLowerCase();
  if (sub.includes('night')) { category = 'Nightlife'; Icon = Moon; }
  else if (sub.includes('food') || sub.includes('lechon')) { category = 'Food'; Icon = Utensils; }
  // status / date — never fabricated
  let status: string;
  if (s.locked) status = 'Locked';
  else if (s.earnedAt) status = new Date(s.earnedAt).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  else status = 'Earned';
  return { city, category, status, Icon, locked: !!s.locked };
}

export function PassportStampCard({ stamp, rotate = 0, onPress }: { stamp: PassportStamp; rotate?: number; onPress?: () => void }) {
  if (cityDesign(stamp)) return <StampArtwork stamp={stamp} size={86} rotate={rotate} onPress={onPress} />;
  const v = toView(stamp);
  const ink = v.locked ? brand.secondary : brand.ink;
  const Icon = v.locked ? Lock : v.Icon;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={4} style={({ pressed }) => [{ opacity: pressed ? 0.85 : 1 }]}>
      <View style={[sc.card, { transform: [{ rotate: `${rotate}deg` }] }, v.locked && sc.locked]}>
        <Icon size={22} color={ink} strokeWidth={2.2} />
        <View>
          <Text style={[sc.city, { color: ink }]} numberOfLines={2}>{v.city}</Text>
          <Text style={[sc.category, { color: ink }]} numberOfLines={1}>{v.category}</Text>
          <Text style={[sc.category, { color: ink }]} numberOfLines={1}>{v.status}</Text>
        </View>
      </View>
    </Pressable>
  );
}

export function PassportStampStrip({ stamps }: { stamps: PassportStamp[] }) {
  const earned = stamps.filter((s) => !s.locked);
  const featured = (earned.length ? [...earned, ...stamps.filter((s) => s.locked)] : stamps).slice(0, 6);
  return (
    <View style={sc.stripWrap}>
      <Pressable accessibilityRole="button" style={sc.head} onPress={() => router.push('/stamps')}>
        <View style={{ flex: 1 }}>
          <Text style={sc.headTitle}>Passport stamps</Text>
          <Text style={sc.headCount}>{earned.length} earned</Text>
        </View>
        <Text style={sc.viewAll}>View all</Text>
        <ChevronRight size={20} strokeWidth={2.2} color={brand.ink} />
      </Pressable>
      {earned.length === 0 ? (
        <View style={sc.empty}><Text style={sc.emptyText}>No stamps yet. Join a plan or visit a city to earn your first.</Text></View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={sc.strip}>
          {featured.map((s) => (
            <PassportStampCard key={s.id} stamp={s} rotate={TILT} onPress={() => router.push('/stamps')} />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const sc = StyleSheet.create({
  card: { width: 124, minHeight: 142, borderRadius: corner.tile, backgroundColor: brand.tint, justifyContent: 'space-between', padding: 14, gap: 10 },
  locked: { backgroundColor: brand.soft },
  city: { fontSize: 17, lineHeight: 20, fontWeight: '800', letterSpacing: -0.5 },
  category: { fontSize: 13, lineHeight: 17, fontWeight: '600', letterSpacing: -0.1 },

  stripWrap: { marginTop: 12 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 52, paddingHorizontal: 20, marginBottom: 8 },
  headTitle: { ...voice.section, color: brand.ink },
  headCount: { fontSize: 15, lineHeight: 20, color: brand.secondary },
  viewAll: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  strip: { gap: 10, paddingHorizontal: 20, paddingVertical: 8 },
  empty: { marginHorizontal: 20, padding: 20, borderRadius: corner.card, backgroundColor: brand.soft },
  emptyText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
});
