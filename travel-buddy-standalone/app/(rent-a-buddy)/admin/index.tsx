/**
 * Rent a Buddy Admin Hub
 * Navigation hub linking to all 5 admin sections.
 */
import React, { useCallback, useState } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Users, BookOpen, ShieldAlert, BarChart2, ClipboardList, Globe, Store, Star, LifeBuoy, AlertTriangle, SlidersHorizontal, Siren } from 'lucide-react-native'; import { ArrowLeft } from '../../../src/components/icons/directional';
import { color, space, radius, type as t, shadow } from '../../../src/theme/tokens';
import { useRentABuddyFlag } from '../../../src/hooks/useRentABuddyFlag';
import { countSafetyAlerts } from '../../../src/services/rentABuddyAdmin';

const SAFETY_ALERTS = '/(rent-a-buddy)/admin/safety-alerts';

const SECTIONS = [
  {
    icon: Siren,
    label: 'Safety alerts',
    sub: 'Counting open alerts…',
    route: SAFETY_ALERTS,
    accent: color.signal,
  },
  {icon:BarChart2,label:'Pilot outcomes',sub:'Assignment, delivery, feedback and provider effort',route:'/(rent-a-buddy)/marketplace-tools?mode=trials',accent:color.deep},
  {icon:BookOpen,label:'Studio moderation',sub:'Review and publish an experience edition',route:'/(rent-a-buddy)/marketplace-tools?mode=moderation',accent:color.deep},
  {icon:Users,label:'Staffing from unmet demand',sub:'Own and track market staffing actions',route:'/(rent-a-buddy)/marketplace-tools?mode=staffing',accent:color.deep},
  {
    icon: ClipboardList,
    label: 'Service cases',
    sub: 'Decide review appeals and reconcile served segments',
    route: '/(rent-a-buddy)/admin/service-cases',
    accent: color.deep,
  },
  {
    icon: Globe,
    label: 'Rollout Dashboard',
    sub: 'City rollout stages, QA gate, beta access, global kill switches',
    route: '/(rent-a-buddy)/admin/rollout',
    accent: '#6366F1',
  },
  {
    icon: SlidersHorizontal,
    label: 'Launch Controls',
    sub: 'Per country / city / category booking policy: open, waitlist, ages, ID & phone',
    route: '/(rent-a-buddy)/admin/launch-controls',
    accent: '#6366F1',
  },
  {
    icon: ClipboardList,
    label: 'Applications Queue',
    sub: 'Review pending Buddy applications',
    route: '/(rent-a-buddy)/admin/applications',
    accent: color.deep,
  },
  {
    icon: Users,
    label: 'Buddy Profiles',
    sub: 'Search, feature, suspend, and manage Buddies',
    route: '/(rent-a-buddy)/admin/buddies',
    accent: color.deep,
  },
  {
    icon: BookOpen,
    label: 'All Bookings',
    sub: 'Browse, filter, and inspect marketplace bookings',
    route: '/(rent-a-buddy)/admin/bookings',
    accent: color.deep,
  },
  {
    icon: ShieldAlert,
    label: 'Safety Flags',
    sub: 'Confirm or dismiss open policy violation flags',
    route: '/(rent-a-buddy)/admin/flags',
    accent: color.signal,
  },
  {
    icon: Star,
    label: 'Review Moderation',
    sub: 'Approve or reject buddy reviews before they go public',
    route: '/(rent-a-buddy)/admin/reviews',
    accent: color.deep,
  },
  {
    icon: LifeBuoy,
    label: 'Support Reports',
    sub: 'Reports filed from bookings — triage, notes, resolve',
    route: '/(rent-a-buddy)/admin/support',
    accent: color.signal,
  },
  {
    icon: AlertTriangle,
    label: 'Risk Review',
    sub: 'Buddies on watch / limited / under review; verification overrides',
    route: '/(rent-a-buddy)/admin/risk',
    accent: color.signal,
  },
  {
    icon: BarChart2,
    label: 'Analytics',
    sub: 'Bookings, revenue, supply & demand by city',
    route: '/(rent-a-buddy)/admin/analytics',
    accent: color.deep,
  },
  {
    icon: Store,
    label: 'Marketplace',
    sub: 'Package review queue, fee rules, and marketplace controls',
    route: '/(rent-a-buddy)/admin/marketplace',
    accent: color.deep,
  },
] as const;

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';

export default function RentABuddyAdminHub() {
  useRequireAdmin();
  const insets = useSafeAreaInsets();
  const { enabled, loading: flagLoading } = useRentABuddyFlag();
  const [alerts, setAlerts] = useState('Counting open alerts…');
  useFocusEffect(useCallback(() => {
    if (!enabled) return undefined;
    let here = true;
    void countSafetyAlerts().then((r) => {
      if (!here) return;
      // A failed count says so: it must never read as "no open alerts".
      setAlerts(!r.ok ? 'The open alerts could not be counted. Open the list.'
        : `${r.data.open === 0 ? 'No open alerts' : `${r.data.open} open${r.data.urgent ? `, ${r.data.urgent} urgent` : ''}`}${
          r.data.reviewing ? ` · ${r.data.reviewing} being handled${r.data.held_long ? `, ${r.data.held_long} for more than an hour` : ''}` : ''}`);
    });
    return () => { here = false; };
  }, [enabled]));
  if (!flagLoading && !enabled) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
        <Text style={{ fontFamily: 'Courier', fontSize: 12, color: '#9CA3AF', textAlign: 'center' }}>
          Rent a Buddy is not enabled in this environment.
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back"
          onPress={() => router.canGoBack() ? router.back() : router.push('/(tabs)/' as any)}
          style={({ pressed }) => [styles.backBtn, pressed && { opacity: 0.6 }]}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <View style={styles.headerText}>
          <Text style={styles.stamp}>ADMIN</Text>
          <Text style={styles.title}>Rent a Buddy</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
        {SECTIONS.map((s) => {
          const Icon = s.icon;
          const sub = s.route === SAFETY_ALERTS ? alerts : s.sub;
          return (
            <Pressable
              key={s.route}
              style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}
              onPress={() => router.push(s.route as any)}
              accessibilityRole="button"
              accessibilityLabel={`${s.label}. ${sub}`}
            >
              <View style={[styles.iconWrap, { backgroundColor: s.accent + '18' }]}>
                <Icon size={22} color={s.accent} />
              </View>
              <View style={styles.cardBody}>
                <Text style={styles.cardLabel}>{s.label}</Text>
                <Text style={styles.cardSub}>{sub}</Text>
              </View>
            </Pressable>
          );
        })}
        <View style={styles.footer}>
          <Text style={styles.footerText}>All actions verified server-side via admin role check.</Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderColor: color.haze,
  },
  backBtn: { padding: space.xs },
  headerText: { flex: 1 },
  stamp: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.mute, letterSpacing: 2, marginBottom: 1 },
  title: { ...t.heading, color: color.ink },
  list: { padding: space.lg, gap: space.md, paddingBottom: 48 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.lg,
    ...shadow.card,
  },
  iconWrap: { width: 44, height: 44, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  cardBody: { flex: 1, gap: 2 },
  cardLabel: { ...t.bodyStrong, color: color.ink },
  cardSub: { ...t.small, color: color.mute },
  footer: { marginTop: space.xl, alignItems: 'center' },
  footerText: { ...t.small, color: color.faint, textAlign: 'center' },
});
