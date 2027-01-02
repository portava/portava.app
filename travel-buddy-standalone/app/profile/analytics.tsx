/**
 * Profile Analytics — owner-only screen showing profile views, follower
 * growth, post impressions, lifetime stamps earned, and milestone history.
 *
 * Data source: GET /me/profile/analytics
 */
import React, { useEffect, useState } from 'react';
import {
  View, Text, StyleSheet, ActivityIndicator, Pressable,
} from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Award, ChevronRight, Eye, Stamp, TrendingUp, Users, type LucideIcon } from 'lucide-react-native';
import { SettingsButton, SettingsDivider, SettingsScreen, SettingsSection, SettingsState } from '../../src/components/settings/SettingsUI.tsx';
import { ErrorState } from '../../src/components/ui/ErrorState.tsx';
import { getProfileAnalytics, type ProfileAnalytics } from '../../src/services/profile';
import { fmtMonthYear } from '../../src/theme/passportTokens';
import { brand, corner, displayText, voice } from '../../src/theme/brand.ts';
import { space } from '../../src/theme/tokens';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { ProfileViewersSheet } from '../../src/components/ProfileViewersSheet'; import { errorCopy } from '../../src/lib/errorCopy';

// ─── helpers ─────────────────────────────────────────────────────────────────

function fmtN(n: number): string {
  const short = (value: number) => value.toFixed(1).replace(/\.0$/, '');
  if (n >= 1_000_000) return `${short(n / 1_000_000)}M`;
  if (n >= 1_000) return `${short(n / 1_000)}K`;
  return n.toLocaleString();
}

function milestoneName(level: number): string {
  if (level >= 10_000) return '10,000 Stamps';
  if (level >= 1_000) return '1,000 Stamps';
  if (level >= 100) return '100 Stamps';
  return `${level} Stamps`;
}

// ─── subcomponents ────────────────────────────────────────────────────────────

/** What is counted, and the count. `hero` stands on ink: the one number that opens something. */
function StatPanel({ icon: Icon, label, counts, hero }: {
  icon: LucideIcon; label: string; hero?: boolean;
  counts: { value: string; period: string }[];
}) {
  return (
    <View style={[s.panel, hero && s.panelHero]}>
      <View style={s.head}>
        <View style={[s.icon, hero && s.iconHero]}><Icon size={20} color={brand.ink} strokeWidth={2.2} /></View>
        <Text style={[s.label, hero && s.onInk]}>{label}</Text>
        {hero ? <ChevronRight size={20} color={brand.onInk} strokeWidth={2.2} /> : null}
      </View>
      <View style={s.counts}>
        {counts.map(({ value, period }) => (
          <View key={period} style={s.count}>
            <Text style={[s.value, hero && s.onInk]}>{value}</Text>
            <Text style={[s.period, hero && s.periodHero]}>{period}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={s.group}>
      <Text accessibilityRole="header" style={s.groupTitle}>{title}</Text>
      {children}
    </View>
  );
}

// ─── screen ───────────────────────────────────────────────────────────────────

export default function ProfileAnalyticsScreen() {
  const owner = usePrivateSurfaceKey();
  return <PrivateAnalytics key={owner}/>;
}

function PrivateAnalytics() {
  const [data, setData] = useState<ProfileAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewersSheetVisible, setViewersSheetVisible] = useState(false);

  useEffect(() => {
    setLoading(true);
    getProfileAnalytics()
      .then((res) => {
        if (res.ok && res.data) {
          setData(res.data);
        } else {
          setError(errorCopy(res.message, 'Could not load analytics'));
        }
      })
      .catch(() => setError('Could not load analytics'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <>
      <SettingsScreen
        title="Profile Analytics"
        subtitle="All figures are your private owner stats, never visible to other travelers."
        backLabel="Back"
        onBack={() => returnToPreviousScreen('/(tabs)/passport')}
        right={<SettingsButton small label="My earnings" onPress={() => router.push('/profile/earnings' as never)} />}
      >
        {loading ? (
          <View style={s.center}>
            <ActivityIndicator color={brand.ink} size="large" />
          </View>
        ) : error ? (
          <SettingsState>
            <ErrorState
              message={error}
              onRetry={() => {
                setError(null);
                setLoading(true);
                getProfileAnalytics()
                  .then((res) => {
                    if (res.ok && res.data) setData(res.data);
                    else setError(errorCopy(res.message, 'Could not load analytics'));
                  })
                  .catch(() => setError('Could not load analytics'))
                  .finally(() => setLoading(false));
              }}
            />
          </SettingsState>
        ) : data ? (
          <>
            <Group title="Reach">
              <Pressable
                style={({ pressed }) => pressed && s.pressed}
                onPress={() => setViewersSheetVisible(true)}
                accessibilityRole="button"
                accessibilityLabel="Open profile viewers list"
                accessibilityValue={{ text: `Profile Views, ${fmtN(data.profileViews.sevenDay)} in 7 days, ${fmtN(data.profileViews.thirtyDay)} in 30 days` }}
              >
                <StatPanel
                  hero
                  icon={Eye}
                  label="Profile Views"
                  counts={[
                    { value: fmtN(data.profileViews.sevenDay), period: '7 days' },
                    { value: fmtN(data.profileViews.thirtyDay), period: '30 days' },
                  ]}
                />
              </Pressable>
              <StatPanel icon={TrendingUp} label="Post Impressions" counts={[{ value: fmtN(data.postImpressions7d), period: 'Last 7 days' }]} />
            </Group>

            <Group title="Audience">
              <StatPanel
                icon={Users}
                label="New Followers"
                counts={[
                  { value: fmtN(data.followerGrowth.sevenDay), period: '7 days' },
                  { value: fmtN(data.followerGrowth.thirtyDay), period: '30 days' },
                ]}
              />
            </Group>

            <Group title="Stamps">
              <StatPanel icon={Stamp} label="Stamps Earned" counts={[{ value: fmtN(data.stampsEarned), period: 'Lifetime total' }]} />
            </Group>

            {data.milestones.length > 0 && (
              <SettingsSection title="Milestones">
                {data.milestones
                  .slice()
                  .sort((a, b) => b.level - a.level)
                  .map((m, i) => (
                    <React.Fragment key={m.level}>
                      {i > 0 ? <SettingsDivider /> : null}
                      <View style={s.milestone}>
                        <View style={s.icon}><Award size={20} color={brand.ink} strokeWidth={2.2} /></View>
                        <View style={s.milestoneWords}>
                          <Text style={s.label}>{milestoneName(m.level)}</Text>
                          <Text style={s.period}>{fmtMonthYear(m.celebratedAt)}</Text>
                        </View>
                      </View>
                    </React.Fragment>
                  ))}
              </SettingsSection>
            )}
          </>
        ) : null}
      </SettingsScreen>

      <ProfileViewersSheet
        visible={viewersSheetVisible}
        onClose={() => setViewersSheetVisible(false)}
      />
    </>
  );
}

// ─── styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  center: { paddingVertical: 80, alignItems: 'center' },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  group: { gap: space.md },
  groupTitle: { ...voice.card, color: brand.ink },

  panel: { backgroundColor: brand.soft, borderRadius: corner.tile, padding: space.lg, gap: space.lg },
  panelHero: { backgroundColor: brand.dark },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  icon: { width: 40, height: 40, borderRadius: 13, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  iconHero: { backgroundColor: brand.orange },
  label: { flexGrow: 1, flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  onInk: { color: brand.paper },
  counts: { flexDirection: 'row', flexWrap: 'wrap', gap: space.lg },
  count: { flexGrow: 1, flexBasis: 110, gap: 2 },
  value: { ...displayText(40), color: brand.ink },
  period: { fontSize: 14, lineHeight: 19, color: brand.secondary },
  periodHero: { color: brand.onInk },

  milestone: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: 14 },
  milestoneWords: { flex: 1, gap: 1 },
});
