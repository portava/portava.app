/**
 * CompassStatusCard — Active-user visibility status shown on the profile screen.
 *
 * Displays tier label, earned badges, and a single plain-English visibility
 * message. Raw algorithm scores are never shown. Hidden automatically when
 * the user's boost visibility preference is off (opted out).
 */
import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { router } from 'expo-router';
import { ArrowRight, Star, Shield, Zap, Globe, Award, type LucideIcon } from 'lucide-react-native';
import { avatar } from '../../theme/tokens.ts';
import { webName } from '../../lib/spokenOnWeb.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { fetchCompassActiveReward } from '../../services/compass.ts';
import { useCompassContext } from '../../context/CompassContext.tsx';
import { useMediaSurfaceActivity } from '../../hooks/useMediaSurfaceActivity.ts';

const BADGE_LABELS: Record<string, string> = {
  city_ambassador_candidate: 'Ambassador',
  social_connector:          'Connector',
  trusted_guide:             'Trusted Guide',
  safety_champion:           'Safety Champion',
  consistent_explorer:       'Explorer',
};

const BADGE_ICONS: Record<string, LucideIcon> = {
  city_ambassador_candidate: Award,
  social_connector:          Globe,
  trusted_guide:             Star,
  safety_champion:           Shield,
  consistent_explorer:       Zap,
};

function BadgeChip({ badge }: { badge: string }) {
  const label = BADGE_LABELS[badge] ?? badge;
  const Icon  = BADGE_ICONS[badge] ?? Star;
  return (
    <View style={bs.chip}>
      <Icon size={18} strokeWidth={2.2} color={brand.accent} />
      <Text style={bs.label}>{label}</Text>
    </View>
  );
}

export function CompassStatusCard() {
  const { session, reward, setReward } = useCompassContext();
  const { active, isCurrent } = useMediaSurfaceActivity(() => setReward(null));
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!active || !session) return;
    const controller = new AbortController();
    setLoading(true);
    void fetchCompassActiveReward({ ...session, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted && session.isCurrent?.() && isCurrent()) {
        setReward(result.data?.boostEnabled ? result.data : null);
        setLoading(false);
      }
    });
    return () => { controller.abort(); setReward(null); };
  }, [active, session, isCurrent, setReward]);

  if (!active || !session) return null;
  if (loading) return <View style={styles.loading}><ActivityIndicator size="small" color={brand.ink} /></View>;
  if (!reward?.boostEnabled) return null;

  return (
    <Pressable
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
      onPress={() => { if (isCurrent() && session.isCurrent?.()) router.push('/compass-preferences' as any); }}
      accessibilityRole="button"
      accessibilityLabel="View Compass visibility settings" accessibilityValue={{ text: [reward.tierLabel, ...reward.badges.slice(0, 4).map((b) => BADGE_LABELS[b] ?? b), reward.visibilityMessage].filter(Boolean).join(', ') }} {...webName('View Compass visibility settings', [reward.tierLabel, ...reward.badges.slice(0, 4).map((b) => BADGE_LABELS[b] ?? b), reward.visibilityMessage].filter(Boolean).join(', '))}
    >
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.tierLabel}>{reward.tierLabel}</Text>
          <Text style={styles.sectionTitle}>Visibility Status</Text>
        </View>
        <View style={styles.go}><ArrowRight size={20} strokeWidth={2.3} color={brand.ink} /></View>
      </View>

      {/* Badges */}
      {reward.badges.length > 0 && (
        <View style={styles.badges}>
          {reward.badges.slice(0, 4).map((b) => (
            <BadgeChip key={b} badge={b} />
          ))}
        </View>
      )}

      {/* Plain-English message */}
      <Text style={styles.message}>{reward.visibilityMessage}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  loading: { paddingVertical: 20, alignItems: 'center' },
  card: { marginHorizontal: 16, marginTop: 14, padding: 22, gap: 14, borderRadius: corner.card, backgroundColor: brand.ink },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
  headerText: { flex: 1 },
  tierLabel: { ...voice.section, color: brand.paper },
  sectionTitle: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.onInk, marginTop: 2 },
  go: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  badges: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 8 },
  message: { fontSize: 16.5, lineHeight: 23, letterSpacing: -0.3, color: '#E4E4E8' },
});

const bs = StyleSheet.create({
  chip: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  label: { ...voice.button, fontSize: 15, color: brand.paper },
});
