/**
 * Local Guide Profile screen
 *
 * Shows a guide's profile, stats, level, city expertise, and their contributed gems.
 * Route: /gems/guide/[userId]
 */
import { EventMenuScrollView } from '../../src/features/eventMenu/EventMenuScrollView.tsx';
import { VisibleRecommendation } from '../../src/components/discovery/VisibleRecommendation.tsx';
import { useState, useCallback, useEffect, type ReactNode } from 'react';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import {
  View, Text, StyleSheet,
  TouchableOpacity, ActivityIndicator, RefreshControl,
} from 'react-native';
import { DarkPage } from '../../src/components/ui/DarkPage.tsx';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { avatar } from '../../src/theme/tokens';
import { getGuideProfile } from '../../src/services/hiddenGems';
import { useGemList } from '../../src/hooks/useHiddenGems';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse';

// ── Guide level badges ─────────────────────────────────────────────────────────

const LEVEL_BADGES = [
  { level: 1, label: 'Newcomer',  color: '#8A9BB5', icon: 'star-outline' },
  { level: 2, label: 'Explorer',  color: '#4CAF7D', icon: 'star-half'    },
  { level: 3, label: 'Regular',   color: '#4C8BF5', icon: 'star'         },
  { level: 4, label: 'Expert',    color: '#F5A623', icon: 'ribbon'       },
  { level: 5, label: 'Master',    color: '#FF6B6B', icon: 'trophy'       },
];

function LevelBadge({ level }: { level: number }) {
  const badge = LEVEL_BADGES[Math.min(level - 1, 4)] ?? LEVEL_BADGES[0];
  return (
    <View style={[styles.levelBadge, { borderColor: badge.color }]}>
      <Ionicons name={badge.icon as any} size={16} color={badge.color} />
      <Text style={[styles.levelText, { color: badge.color }]}>
        Level {level} · {badge.label}
      </Text>
    </View>
  );
}

// ── Stat tile ─────────────────────────────────────────────────────────────────

function StatTile({ label, value }: { label: string; value: string | number }) {
  return (
    <View style={styles.statTile}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function GuideHeader() {
  return (
    <View style={styles.header}>
      <TouchableOpacity hitSlop={7} accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(tabs)/discovery')} style={styles.headerBack}>
        <Ionicons name="arrow-back" size={22} color="#E8F0FE" />
      </TouchableOpacity>
      <Text style={styles.headerTitle}>Local Guide</Text>
      <View style={{ width: 30 }} />
    </View>
  );
}

/** The page while it has no guide to show. */
function GuideState({ children }: { children: ReactNode }) {
  return <DarkPage style={styles.root} edges={['top']}><GuideHeader /><View style={styles.center}>{children}</View></DarkPage>;
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function GuideProfileScreen() {
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const scope = usePrivateSurfaceKey();
  if (!userId || typeof userId !== 'string') return <GuideState><Text style={styles.errorText}>Guide not found</Text></GuideState>;
  return <GuideForViewer key={JSON.stringify([userId, scope])} userId={userId} />;
}

function GuideForViewer({ userId }: { userId: string }) {
  const router = useRouter();
  const navBarScrollHandler = useNavBarScrollHandler();

  const [guide, setGuide]   = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]   = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    setError(null);
    try {
      const g = await getGuideProfile(userId);
      setGuide(g?.userId === userId ? g : null);
    } catch {
      setError('This guide could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => { void load(); }, [load]);

  // Contributed gems (gems submitted by this user)
  const { gems: contributedGems, refresh: refreshGems } = useGemList({ submittedBy: userId });

  if (loading) return <GuideState><ActivityIndicator size="large" color="#4C8BF5" /></GuideState>;

  if (error || !guide) {
    return (
      <GuideState>
        <Ionicons accessible={false} name="alert-circle-outline" size={48} color="#FF6B6B" />
        <Text style={styles.errorText}>{error ?? 'Guide not found'}</Text>
        {error ? (
          <TouchableOpacity onPress={() => { void load(); }} style={styles.backBtn} accessibilityRole="button">
            <Text style={styles.backBtnText}>Try again</Text>
          </TouchableOpacity>
        ) : null}
      </GuideState>
    );
  }

  // Em dash = "we could not find out". Shared by all three stat tiles below so
  // an unreported figure never reads as a zero.
  const accuracy = typeof guide.accuracyScore === 'number'
    ? `${Math.round(guide.accuracyScore * 100)}%`
    : '—';
  const gemsValue = typeof guide.contributionCount === 'number' ? guide.contributionCount : '—';
  const votesValue = typeof guide.helpfulVotes === 'number' ? guide.helpfulVotes : '—';

  return (
    <DarkPage style={styles.root} edges={['top']}>
      <EventMenuScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => { void load(); void refreshGems(); }} />}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
      >
        <GuideHeader />

        {/* Profile card */}
        <View style={styles.profileCard}>
          <View style={styles.avatarCircle}>
            <Ionicons name="person" size={36} color="#4C8BF5" />
          </View>
          <LevelBadge level={guide.guideLevel ?? 1} />

          {guide.cityExpertise?.length > 0 && (
            <Text style={styles.cities}>
              Expert in: {(guide.cityExpertise as string[]).join(', ')}
            </Text>
          )}

          {guide.bio && (
            <Text style={styles.bio}>{guide.bio}</Text>
          )}
        </View>

        {/* Stats */}
        <View style={styles.statsRow}>
          <StatTile label="Gems" value={gemsValue} />
          <StatTile label="Helpful votes" value={votesValue} />
          <StatTile label="Accuracy" value={accuracy} />
        </View>

        {/* Contributed gems */}
        {contributedGems.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Gems by this guide</Text>
            {contributedGems.map((gem) => (
              <VisibleRecommendation key={gem.id} item={gem.id} token={gem.recommendationId}>
              <TouchableOpacity
                accessibilityRole="button" accessibilityLabel={`${gem.name}, ${gem.city}`} style={styles.gemRow}
                onPress={() => router.push(`/gems/${gem.id}`)}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.gemName}>{gem.name}</Text>
                  <Text style={styles.gemCity}>{gem.city}</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color="#8A9BB5" />
              </TouchableOpacity>
              </VisibleRecommendation>
            ))}
          </View>
        )}
        <NavBarFiller />
      </EventMenuScrollView>
    </DarkPage>
  );
}

const styles = StyleSheet.create({
  root:  { flex: 1, backgroundColor: '#0A1628' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 },
  errorText: { color: '#FF6B6B', fontSize: 16, textAlign: 'center' },
  scroll: { paddingBottom: 40 },

  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12 },
  headerBack: { padding: 4 },
  headerTitle: { fontSize: 18, fontWeight: '700', color: '#E8F0FE' },
  backBtn: { backgroundColor: '#1E2D45', borderRadius: 12, paddingHorizontal: 24, paddingVertical: 12, marginTop: 8 },
  backBtnText: { color: '#4C8BF5', fontWeight: '600' },

  profileCard: { alignItems: 'center', paddingHorizontal: 20, paddingVertical: 24, gap: 12 },
  avatarCircle: { width: avatar.s72, height: avatar.s72, borderRadius: avatar.s72 / 2, backgroundColor: '#1E2D45', alignItems: 'center', justifyContent: 'center' },
  levelBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1.5, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 6 },
  levelText: { fontSize: 14, fontWeight: '600' },
  cities: { color: '#8A9BB5', fontSize: 14, textAlign: 'center' },
  bio: { color: '#B0C4DE', fontSize: 14, textAlign: 'center', lineHeight: 20 },

  statsRow: { flexDirection: 'row', marginHorizontal: 16, marginBottom: 24, borderRadius: 16, backgroundColor: '#1E2D45', overflow: 'hidden' },
  statTile: { flex: 1, alignItems: 'center', paddingVertical: 16 },
  statValue: { fontSize: 20, fontWeight: '700', color: '#E8F0FE' },
  statLabel: { fontSize: 12, color: '#8A9BB5', marginTop: 2 },

  section: { paddingHorizontal: 16 },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: '#E8F0FE', marginBottom: 12 },
  gemRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#1E2D45', borderRadius: 12, padding: 14, marginBottom: 8 },
  gemName: { fontSize: 15, fontWeight: '600', color: '#E8F0FE' },
  gemCity: { fontSize: 13, color: '#8A9BB5', marginTop: 2 },
});
