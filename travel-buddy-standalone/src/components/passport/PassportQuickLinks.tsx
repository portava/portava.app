/**
 * PassportQuickLinks — the owner's entry points into the standalone Passport
 * detail surfaces (spec §3 "high-priority previews", §28).
 *
 * The detail screens (My World, Trust & Credentials, Travel Identity, Journeys,
 * Plans, Availability) already exist and are route-registered, but nothing on the
 * passport tab surfaced them. This block adds a clear, tappable navigation entry
 * for each, plus a Share entry that opens the Passport QR / Bump share sheet.
 *
 * Navigation is via router.push to the registered routes (see
 * src/navigation/portavaRoutes.ts); Share is delegated to the parent (`onShare`)
 * because the share sheet's data lives with the owner's passport hook.
 *
 * The three that hold a person's travel are tiles; the rest are rows of one ink panel,
 * like "Plan together" on Pulse.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import {
  Globe2,
  ShieldCheck,
  Fingerprint,
  Route as RouteIcon,
  BookOpen,
  CalendarClock,
  CalendarCheck,
  Share2,
  ArrowUpRight, Brain, History,
} from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { TicketShape } from '../ui/Ticket.tsx';
import { yearbookHref } from '../../features/passport/passportNav.ts';

export interface PassportQuickLinksProps {
  /** Opens the Passport QR / Bump share sheet (§25). */
  onShare: () => void;
}

interface LinkRow {
  key: string;
  label: string;
  sublabel: string;
  Icon: typeof Globe2;
  onPress: () => void;
  testID: string;
}

export function PassportQuickLinks({ onShare }: PassportQuickLinksProps) {
  // `as any` on the route strings mirrors the existing passport.tsx call sites —
  // these are registered routes, but expo-router's generated href union does not
  // include them in this standalone typings setup.
  const rows: LinkRow[] = [
    {
      key: 'my-world',
      label: 'My World',
      sublabel: 'Countries, cities and your travel map',
      Icon: Globe2,
      onPress: () => router.push('/passport/my-world' as any),
      testID: 'quicklink-my-world',
    },
    {
      key: 'trust',
      label: 'Trust & Credentials',
      sublabel: 'Your trust standing and what it unlocks',
      Icon: ShieldCheck,
      onPress: () => router.push('/passport/trust' as any),
      testID: 'quicklink-trust',
    },
    {
      key: 'travel-identity',
      label: 'Travel Identity',
      sublabel: 'Your Travel DNA and traits',
      Icon: Fingerprint,
      onPress: () => router.push('/passport/travel-identity' as any),
      testID: 'quicklink-travel-identity',
    },
    {
      key: 'journeys',
      label: 'Journeys',
      sublabel: 'Trips, grouped year by year',
      Icon: RouteIcon,
      onPress: () => router.push('/passport/journeys' as any),
      testID: 'quicklink-journeys',
    },
    {
      key: 'yearbook',
      label: 'Yearbook',
      sublabel: 'Your travel, year by year',
      Icon: BookOpen,
      // The §9 Yearbook route is built by passportNav's yearbookHref() rather
      // than hard-coded here, so the route string (and its year param) has a
      // single definition that this call site cannot drift away from.
      onPress: () => router.push(yearbookHref() as any),
      testID: 'quicklink-yearbook',
    },
    {
      key: 'plans',
      label: 'Plans',
      sublabel: 'Where you are headed next',
      Icon: CalendarClock,
      onPress: () => router.push('/passport/plans' as any),
      testID: 'quicklink-plans',
    },
    {
      key: 'availability',
      label: 'Set availability',
      sublabel: 'When and where you are open to meet',
      Icon: CalendarCheck,
      onPress: () => router.push('/passport/availability' as any),
      testID: 'quicklink-availability',
    },
    {
      key: 'remembers',
      label: 'Compass remembers',
      sublabel: 'See what Rumazi remembers. Correct or forget it',
      Icon: Brain,
      onPress: () => router.push('/passport/remembers' as any),
      testID: 'quicklink-remembers',
    },
    {
      key: 'recaps',
      label: 'Recaps & On this day',
      sublabel: 'Look back on your travel. Only you see it',
      Icon: History,
      onPress: () => router.push('/passport/recaps' as any),
      testID: 'quicklink-recaps',
    },
    {
      key: 'share',
      label: 'Share passport',
      sublabel: 'QR, link or Bump to exchange',
      Icon: Share2,
      onPress: onShare,
      testID: 'quicklink-share',
    },
  ];

  const tile = (key: string) => rows.find(row => row.key === key)!;
  const world = tile('my-world'), journeys = tile('journeys'), yearbook = tile('yearbook');
  const listed = rows.filter(row => row !== world && row !== journeys && row !== yearbook);
  const button = (row: LinkRow) => ({
    testID: row.testID, onPress: row.onPress, accessibilityRole: 'button' as const,
    accessibilityLabel: row.label, accessibilityHint: row.sublabel,
  });

  return (
    <View style={s.wrap} accessibilityLabel="Passport sections">
      <Text style={s.title} accessibilityRole="header">Explore your passport</Text>
      <Pressable {...button(world)} style={({ pressed }) => pressed && s.pressed}>
        <CityPhoto scene="coast" width={900} height={560} style={[s.tile, s.world]}>
          <Text style={[s.worldLabel, s.light]}>{world.label}</Text>
          <Text style={[s.tileSub, s.light]}>{world.sublabel}</Text>
        </CityPhoto>
      </Pressable>
      <View style={s.pair}>
        <Pressable {...button(journeys)} style={({ pressed }) => [s.half, s.wide, pressed && s.pressed]}>
          <View style={[s.tile, s.fill, s.orange]}>
            <View style={s.mark} pointerEvents="none"><RouteIcon size={86} strokeWidth={1.5} color={brand.ink} /></View>
            <Text style={s.tileLabel}>{journeys.label}</Text>
            <Text style={s.tileSub}>{journeys.sublabel}</Text>
          </View>
        </Pressable>
        <Pressable {...button(yearbook)} style={({ pressed }) => [s.half, pressed && s.pressed]}>
          <CityPhoto scene="trail" width={560} height={480} style={[s.tile, s.fill]}>
            <Text style={[s.tileLabel, s.light]}>{yearbook.label}</Text>
            <Text style={[s.tileSub, s.light]}>{yearbook.sublabel}</Text>
          </CityPhoto>
        </Pressable>
      </View>
      <View style={s.panel}>
        {listed.map((row, i) => {
          const Glyph = row.Icon;
          return (
            <Pressable key={row.key} {...button(row)} style={({ pressed }) => [s.row, i > 0 && s.divider, pressed && s.pressed]}>
              <View style={s.rowIcon}>
                <View style={StyleSheet.absoluteFill}><TicketShape width={48} height={34} tilted /></View>
                <View style={s.overTicket}><Glyph size={19} color={brand.ink} strokeWidth={2.2} /></View>
              </View>
              <View style={s.rowText}>
                <Text style={s.rowLabel}>{row.label}</Text>
                <Text style={s.rowSublabel}>{row.sublabel}</Text>
              </View>
              <ArrowUpRight size={20} color={brand.onInk} strokeWidth={2.1} />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: 16, marginTop: 34, gap: 10 },
  title: { ...voice.section, color: brand.ink, marginHorizontal: 4, marginBottom: 4 },
  tile: { borderRadius: corner.tile, overflow: 'hidden', justifyContent: 'flex-end', padding: 16, gap: 2 },
  world: { minHeight: 190, padding: 20 },
  worldLabel: { ...voice.section, fontSize: 34, lineHeight: 38, letterSpacing: -1.3 },
  pair: { flexDirection: 'row', gap: 10 },
  half: { flex: 1, minHeight: 152 },
  wide: { flex: 1.2 },
  fill: { flex: 1 },
  orange: { backgroundColor: brand.orange },
  mark: { position: 'absolute', right: -14, top: -12, opacity: 0.9 },
  tileLabel: { ...voice.card, color: brand.ink },
  tileSub: { fontSize: 14, lineHeight: 18, fontWeight: '500', letterSpacing: -0.2, color: brand.ink },
  light: { color: brand.paper },
  panel: { backgroundColor: brand.ink, borderRadius: corner.card, paddingHorizontal: 20, paddingVertical: 8 },
  row: { minHeight: 78, flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 14 },
  divider: { borderTopWidth: 1, borderColor: brand.inkLine },
  rowIcon: { width: 48, height: 34, alignItems: 'center', justifyContent: 'center' },
  overTicket: { zIndex: 1 },
  rowText: { flex: 1, gap: 2 },
  rowLabel: { ...voice.card, fontSize: 19, lineHeight: 23, color: brand.paper },
  rowSublabel: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.onInk },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
});

export default PassportQuickLinks;
