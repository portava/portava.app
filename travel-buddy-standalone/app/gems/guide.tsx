/**
 * Local Guide Profile screen
 *
 * Shows a guide's profile, stats, level, city expertise, and their contributed gems.
 * Route: /gems/guide/[userId]
 */
import { EventMenuScrollView } from '../../src/features/eventMenu/EventMenuScrollView.tsx';
import { useState, useCallback, useEffect } from 'react';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { RefreshControl, StyleSheet, Text, View } from 'react-native';
import { Compass, WifiOff } from 'lucide-react-native';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { getGuideProfile } from '../../src/services/hiddenGems';
import { useGemList } from '../../src/hooks/useHiddenGems';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse';
import { GemTile } from '../../src/components/gems/GemTile.tsx';
import { Facts, PhotoPage, PhotoPageLoading, Section, Words } from '../../src/components/place/PhotoPage.tsx';
import { PageProblem } from '../../src/components/place/PageProblem.tsx'; import { TicketShape } from '../../src/components/ui/Ticket.tsx';
import { brand, displayText } from '../../src/theme/brand.ts';

// ── Guide level ────────────────────────────────────────────────────────────────

const LEVELS = ['Newcomer', 'Explorer', 'Regular', 'Expert', 'Master'];

/** The rank, on the ticket of the logo. */
function Level({ level }: { level: number }) {
  return (
    <View style={s.level} accessible accessibilityLabel={`Level ${level} · ${LEVELS[Math.min(level - 1, 4)] ?? LEVELS[0]}`}>
      <View style={s.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} tilted /></View>
        <View><Text style={s.number}>{level}</Text></View>
      </View>
      <View>
        <Text style={s.small}>Level {level}</Text>
        <Text style={s.rank}>{LEVELS[Math.min(level - 1, 4)] ?? LEVELS[0]}</Text>
      </View>
    </View>
  );
}

const goBack = () => returnToPreviousScreen('/(tabs)/discovery');

// ── Main screen ───────────────────────────────────────────────────────────────

export default function GuideProfileScreen() {
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const scope = usePrivateSurfaceKey();
  if (!userId || typeof userId !== 'string') return <PageProblem name="Local Guide" icon={Compass} words="Guide not found" onBack={goBack} />;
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

  if (loading) return <PhotoPageLoading onBack={goBack} share={0.5} name="Local Guide" />;
  if (error || !guide) return <PageProblem name="Local Guide" icon={error ? WifiOff : Compass} words={error ?? 'Guide not found'} onBack={goBack} onRetry={error ? () => { void load(); } : undefined} />;

  // "Unknown" = "we could not find out". Shared by all three figures below so
  // an unreported one never reads as a zero.
  const accuracy = typeof guide.accuracyScore === 'number' ? `${Math.round(guide.accuracyScore * 100)}%` : 'Unknown';
  const count = (figure: unknown) => (typeof figure === 'number' ? String(figure) : 'Unknown');
  const cities: string[] = guide.cityExpertise ?? [];

  return (
    <PhotoPage
      name="Local Guide" city={cities[0]} scene="crowd" share={0.5} onBack={goBack} onScroll={navBarScrollHandler}
      below={cities.length > 0 ? <Text style={s.cities}>Expert in: {cities.join(', ')}</Text> : null}
      Scroller={EventMenuScrollView}
      scroll={{ refreshControl: <RefreshControl refreshing={loading} onRefresh={() => { void load(); void refreshGems(); }} /> }}
    >
      <Section style={s.first}><Level level={guide.guideLevel ?? 1} /></Section>
      <Facts facts={[
        { value: count(guide.contributionCount), label: 'Gems' },
        { value: count(guide.helpfulVotes), label: 'Helpful votes' },
        { value: accuracy, label: 'Accuracy' },
      ]} />
      {guide.bio ? <Section style={s.first}><Words>{guide.bio}</Words></Section> : null}
      {contributedGems.length > 0 ? (
        <Section title="Gems by this guide">
          <View style={s.gems}>
            {contributedGems.map((gem) => <GemTile key={gem.id} gem={gem} label={`${gem.name}, ${gem.city}`} onPress={() => router.push(`/gems/${gem.id}`)} />)}
          </View>
        </Section>
      ) : null}
      <NavBarFiller />
    </PhotoPage>
  );
}

const s = StyleSheet.create({
  cities: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.paper },
  first: { marginTop: 28 },
  level: { flexDirection: 'row', alignItems: 'center', gap: 20 },
  mark: { width: 78, height: 56, alignItems: 'center', justifyContent: 'center' },
  number: { ...displayText(30), color: brand.ink, fontVariant: ['tabular-nums'] },
  small: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  rank: { ...displayText(30), color: brand.ink },
  gems: { gap: 36 },
});
