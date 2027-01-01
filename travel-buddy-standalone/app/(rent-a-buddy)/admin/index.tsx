/**
 * Rent a Buddy Admin Hub
 * The way to every page for the staff of the Buddy marketplace. The safety alerts stand first and in large print:
 * somebody may be waiting for help.
 */
import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  AlertTriangle, BarChart2, BookOpen, ChevronRight, ClipboardList, FileCheck, Flag, Globe, HandCoins, LifeBuoy, ListChecks, SlidersHorizontal,
  Siren, Star, Store, Target, Users, UsersRound, type LucideIcon,
} from 'lucide-react-native';
import { AdminRow, AdminScroll, AdminSection, adminLook } from '../../../src/components/admin/AdminKit';
import { RabAdminClosed, RabAdminScaffold } from '../../../src/components/rentabuddy/RabAdminScaffold';
import { brand, corner, voice } from '../../../src/theme/brand';
import { space } from '../../../src/theme/tokens';
import { useRentABuddyFlag } from '../../../src/hooks/useRentABuddyFlag';
import { countSafetyAlerts } from '../../../src/services/rentABuddyAdmin';

const SAFETY_ALERTS = '/(rent-a-buddy)/admin/safety-alerts';

const GROUPS: Array<{ title: string; pages: Array<{ icon: LucideIcon; label: string; sub: string; route: string }> }> = [
  { title: 'People', pages: [
    { icon: ClipboardList, label: 'Applications queue', sub: 'Review pending Buddy applications', route: '/(rent-a-buddy)/admin/applications' },
    { icon: Users, label: 'Buddy profiles', sub: 'Search, feature, suspend, and manage Buddies', route: '/(rent-a-buddy)/admin/buddies' },
    { icon: AlertTriangle, label: 'Risk review', sub: 'Buddies on watch / limited / under review; verification overrides', route: '/(rent-a-buddy)/admin/risk' },
    { icon: Star, label: 'Review moderation', sub: 'Approve or reject buddy reviews before they go public', route: '/(rent-a-buddy)/admin/reviews' },
  ] },
  { title: 'Bookings', pages: [
    { icon: BookOpen, label: 'All bookings', sub: 'Browse, filter, and inspect marketplace bookings', route: '/(rent-a-buddy)/admin/bookings' },
    { icon: LifeBuoy, label: 'Support reports', sub: 'Reports filed from bookings: triage, notes, resolve', route: '/(rent-a-buddy)/admin/support' },
    { icon: Flag, label: 'Safety flags', sub: 'Confirm or dismiss open policy violation flags', route: '/(rent-a-buddy)/admin/flags' },
    { icon: HandCoins, label: 'Service cases', sub: 'Decide review appeals and reconcile served segments', route: '/(rent-a-buddy)/admin/service-cases' },
  ] },
  { title: 'Marketplace', pages: [
    { icon: Store, label: 'Marketplace', sub: 'Package review queue, fee rules, and marketplace controls', route: '/(rent-a-buddy)/admin/marketplace' },
    { icon: FileCheck, label: 'Studio moderation', sub: 'Review and publish an experience edition', route: '/(rent-a-buddy)/marketplace-tools?mode=moderation' },
    { icon: Globe, label: 'Rollout dashboard', sub: 'City rollout stages, QA gate, beta access, global kill switches', route: '/(rent-a-buddy)/admin/rollout' },
    { icon: SlidersHorizontal, label: 'Launch controls', sub: 'Per country / city / category booking policy: open, waitlist, ages, ID & phone', route: '/(rent-a-buddy)/admin/launch-controls' },
  ] },
  { title: 'Results', pages: [
    { icon: BarChart2, label: 'Analytics', sub: 'Bookings, revenue, supply & demand by city', route: '/(rent-a-buddy)/admin/analytics' },
    { icon: Target, label: 'Pilot outcomes', sub: 'Assignment, delivery, feedback and provider effort', route: '/(rent-a-buddy)/marketplace-tools?mode=trials' },
    { icon: UsersRound, label: 'Staffing from unmet demand', sub: 'Own and track market staffing actions', route: '/(rent-a-buddy)/marketplace-tools?mode=staffing' },
  ] },
];

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';

export default function RentABuddyAdminHub() {
  useRequireAdmin();
  const { enabled, loading: flagLoading } = useRentABuddyFlag();
  const [alerts, setAlerts] = useState('Counting open alerts…');
  const [urgent, setUrgent] = useState(false);
  useFocusEffect(useCallback(() => {
    if (!enabled) return undefined;
    let here = true;
    void countSafetyAlerts().then((r) => {
      if (!here) return;
      setUrgent(r.ok && (r.data.urgent > 0 || r.data.held_long > 0));
      // A failed count says so: it must never read as "no open alerts".
      setAlerts(!r.ok ? 'The open alerts could not be counted. Open the list.'
        : `${r.data.open === 0 ? 'No open alerts' : `${r.data.open} open${r.data.urgent ? `, ${r.data.urgent} urgent` : ''}`}${
          r.data.reviewing ? ` · ${r.data.reviewing} being handled${r.data.held_long ? `, ${r.data.held_long} for more than an hour` : ''}` : ''}`);
    });
    return () => { here = false; };
  }, [enabled]));
  if (!flagLoading && !enabled) return <RabAdminClosed forbidden={false} />;

  return (
    <RabAdminScaffold title="Rent a Buddy" subtitle="For Rumazi staff" back={() => (router.canGoBack() ? router.back() : router.push('/(tabs)/' as any))}>
      <AdminScroll style={look.body} showsVerticalScrollIndicator={false}>
        <Pressable
          style={({ pressed }) => [look.alerts, urgent && look.urgent, pressed && look.pressed]}
          onPress={() => router.push(SAFETY_ALERTS as any)}
          accessibilityRole="button"
          accessibilityLabel={`Safety alerts. ${alerts}`}
        >
          <Siren size={30} color={brand.paper} strokeWidth={2.2} />
          <View style={look.words}>
            <Text style={look.title}>Safety alerts</Text>
            <Text style={look.count}>{alerts}</Text>
          </View>
          <ChevronRight size={24} color={brand.paper} strokeWidth={2.4} />
        </Pressable>
        {GROUPS.map((group) => (
          <AdminSection key={group.title} title={group.title} style={look.group}>
            {group.pages.map(({ icon: Icon, label, sub, route }) => (
              <AdminRow
                key={route} title={label} sub={sub} lead={<Icon size={24} color={brand.ink} strokeWidth={2.1} />}
                onPress={() => router.push(route as any)} accessibilityLabel={`${label}. ${sub}`}
              />
            ))}
          </AdminSection>
        ))}
        <View style={look.foot}>
          <ListChecks size={17} color={brand.secondary} strokeWidth={2.3} />
          <Text style={[adminLook.meta, look.words]}>All actions verified server-side via admin role check.</Text>
        </View>
      </AdminScroll>
    </RabAdminScaffold>
  );
}

const look = StyleSheet.create({
  body: { gap: 28 },
  alerts: { flexDirection: 'row', alignItems: 'center', gap: space.lg, borderRadius: corner.card, backgroundColor: brand.ink, paddingHorizontal: 22, paddingVertical: 24 },
  urgent: { backgroundColor: brand.strong },
  pressed: { opacity: 0.88, transform: [{ scale: 0.985 }] },
  words: { flex: 1, minWidth: 0 },
  title: { ...voice.section, color: brand.paper },
  count: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.paper, fontVariant: ['tabular-nums'], marginTop: 2 },
  group: { gap: 4, marginTop: 0 },
  foot: { flexDirection: 'row', gap: 9 },
});
