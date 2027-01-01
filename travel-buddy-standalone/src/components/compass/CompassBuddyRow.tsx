/**
 * CompassBuddyRow — horizontal strip of Compass-matched Rent a Buddy cards.
 *
 * Shows up to 4 Compass-recommended buddies above the category grid on the
 * Rent a Buddy search screen. Self-hides when:
 *   - show_buddy_recommendations is false in compass_settings
 *   - the API returns 0 results
 *   - loading fails
 *
 * Tapping a card routes to /(rent-a-buddy)/buddy/[id].
 */
import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet } from 'react-native';
import { Avatar } from '../ui/Avatar.tsx';
import { router } from 'expo-router';
import { Sparkles, Star, BadgeCheck, MapPin, Globe } from 'lucide-react-native';
import { space, avatar } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import {
  fetchCompassSettings,
  fetchCompassBuddyMatches,
  type CompassBuddyResult,
} from '../../services/compass.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { resolveCompassTitle } from '../../utils/compassFormat.ts';

interface Props {
  city?: string | null;
  /** Optional trailing label after "Compass Picks" (e.g. "· near Miami").
   * Callers that pass a resolved/current-location city (not necessarily the
   * city the user is currently browsing/searching) should set this so the
   * strip can't be misread as being about a destination it isn't — the
   * `city` prop here always drives the query and per-card city chips, but
   * the section header itself said nothing about which city, which is how a
   * "Compass Picks" strip full of Miami buddies could appear while a
   * traveler was looking at Cebu. */
  headerSuffix?: string | null;
}

function BuddySkeleton() {
  return (
    <View style={s.card}>
      <ShimmerBox width={avatar.s72} height={avatar.s72} borderRadius={avatar.s72 / 2} />
      <ShimmerBox width={130} height={22} borderRadius={8} />
      <ShimmerBox width={170} height={16} borderRadius={8} />
      <ShimmerBox width={150} height={16} borderRadius={8} />
    </View>
  );
}

function BuddyCard({ item }: { item: CompassBuddyResult }) {
  const d = item.data;
  const topCat = item.category ?? 'city';
  const rating = d.averageRating != null ? d.averageRating.toFixed(1) : null;

  return (
    <Pressable accessibilityRole="button"
      style={({ pressed }) => [s.card, pressed && s.pressed]}
      onPress={() => router.push(`/(rent-a-buddy)/buddy/${item.id}` as any)}
    >
      {/* Face, and when they are free */}
      <View style={s.top}>
        <Avatar uri={d.coverPhotoUrl} name={resolveCompassTitle(item)} size={avatar.s72} />
        {d.availabilityStatus !== 'not_available' ? (
          <View style={[s.availBadge, d.availabilityStatus === 'available_today' && s.availToday]}>
            <Text style={[s.availText, d.availabilityStatus === 'available_today' && s.availTodayText]}>
              {d.availabilityStatus === 'available_today' ? 'Today' : 'This week'}
            </Text>
          </View>
        ) : null}
      </View>

      <View>
        <View style={s.line}>
          <Text style={s.name} numberOfLines={1}>{resolveCompassTitle(item)}</Text>
          {d.verified && <BadgeCheck size={20} strokeWidth={2.3} color={brand.ink} accessibilityLabel="Verified" />}
        </View>
        <Text style={s.catText} numberOfLines={1}>{topCat}</Text>
      </View>

      {rating ? (
        <View style={s.line}>
          <Star size={16} strokeWidth={2.2} color={brand.ink} fill={brand.ink} />
          <Text style={s.ratingText}>{rating}</Text>
          {d.reviewCount > 0 && (
            <Text style={s.fact}>({d.reviewCount})</Text>
          )}
        </View>
      ) : null}

      {d.languages && d.languages.length > 0 ? (
        <View style={s.line}>
          <Globe size={16} strokeWidth={2.2} color={brand.secondary} />
          <Text style={s.fact} numberOfLines={1}>
            {d.languages.slice(0, 2).join(', ')}
          </Text>
        </View>
      ) : null}

      {item.city ? (
        <View style={s.line}>
          <MapPin size={16} strokeWidth={2.2} color={brand.secondary} />
          <Text style={s.fact} numberOfLines={1}>{item.city}</Text>
        </View>
      ) : null}

      {/* Why Compass suggests them */}
      <View style={s.reason}>
        <Sparkles size={16} strokeWidth={2.2} color={brand.ink} style={s.reasonMark} />
        <Text style={s.reasonText} numberOfLines={3}>{item.reason}</Text>
      </View>
    </Pressable>
  );
}

export function CompassBuddyRow(props: Props) {
  const epoch=useInputAccountEpoch();
  return <ViewerBuddyRow key={epoch} {...props}/>;
}
function ViewerBuddyRow({city,headerSuffix}: Props) {
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<CompassBuddyResult[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setItems([]);
      // Settings gate — skip buddy API call if setting is off
      const settingsRes = await fetchCompassSettings();
      if (cancelled) return;
      if (!settingsRes.ok || settingsRes.data?.show_buddy_recommendations !== true) {
        setLoading(false);
        return;
      }

      const res = await fetchCompassBuddyMatches({ city, limit: 4 });
      if (!cancelled) {
        setItems((res.ok && !res.disabled) ? (res.data ?? []) : []);
        setLoading(false);
      }
    })().catch(() => { if (!cancelled) { setItems([]); setLoading(false); } });
    return () => { cancelled = true; };
  }, [city]);

  if (loading) {
    return (
      <View style={s.wrap}>
        <View style={s.header}>
          <Text accessibilityRole="header" style={s.headerText}>Compass Picks</Text>
          {headerSuffix ? <Text style={s.headerSub}>{headerSuffix}</Text> : null}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.strip}>
          <BuddySkeleton />
          <BuddySkeleton />
          <BuddySkeleton />
        </ScrollView>
      </View>
    );
  }

  if (items.length === 0) return null;

  return (
    <View style={s.wrap}>
      <View style={s.header}>
        <Text accessibilityRole="header" style={s.headerText}>Compass Picks</Text>
        <Text style={s.headerSub}>{headerSuffix ?? '· matched for you'}</Text>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.strip}>
        {items.map((item) => (
          <BuddyCard key={item.id} item={item} />
        ))}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginBottom: space.xl },
  header: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: space.sm, paddingHorizontal: space.lg, marginBottom: space.md },
  headerText: { ...voice.section, color: brand.ink },
  headerSub: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  strip: { paddingHorizontal: space.lg, gap: space.md },

  card: { width: 228, backgroundColor: brand.soft, borderRadius: corner.tile, padding: 18, gap: space.sm },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  top: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: space.xs },
  line: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  name: { ...voice.card, color: brand.ink, flexShrink: 1 },
  catText: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, textTransform: 'capitalize' },
  ratingText: { fontSize: 15, lineHeight: 21, fontWeight: '800', fontVariant: ['tabular-nums'], color: brand.ink },
  fact: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, flexShrink: 1 },
  availBadge: { borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: brand.paper },
  availToday: { backgroundColor: brand.ink },
  availText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  availTodayText: { color: brand.paper },
  reason: { flexDirection: 'row', alignItems: 'flex-start', gap: 7, marginTop: space.xs },
  reasonMark: { marginTop: 2 },
  reasonText: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, flex: 1 },
});
