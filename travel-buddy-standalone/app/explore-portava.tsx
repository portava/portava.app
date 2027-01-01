/**
 * ExplorePortavaScreen
 *
 * App-wide directory screen — a categorised index of every major system.
 * Accessible from the Passport owner menu and Settings.
 *
 * Sections: Social · Discover · Travel · Create · Passport · Services · Account
 */
import React, { useState, useCallback, useMemo } from 'react';
import { View, Text, SectionList, Pressable, StyleSheet, Alert, type SectionListData } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import {
  type LucideIcon,
  // Social
  Zap, Image as ImageIcon, Film, BookOpen, MessageSquare, Phone, UserPlus, Users, UserCheck,
  // Discover
  Compass, Search, Map, MapPin, Gem, Calendar, Globe, Home, Award,
  // Travel
  Briefcase, Navigation, CalendarDays, Bookmark, CreditCard,
  MailOpen, TicketCheck, FileText,
  // Create
  PenLine, Star,
  // Passport
  User, Camera, FileImage, AlignLeft, Stamp, LayoutGrid,
  Eye, Shield, ShieldCheck,
  // Services
  Handshake, ClipboardList, DollarSign, MessageCircle, AlertTriangle, LifeBuoy, Siren,
  // Account
  Settings, Lock, Bell, Languages, Accessibility, Database,
  UserX, VolumeX, KeyRound, Smartphone, HelpCircle, Flag, LogOut,
} from 'lucide-react-native';
import { CreateHubSheet } from '../src/components/create/CreateHubSheet';
import { useSession } from '../src/context/SessionContext'; import { mayLogOut } from '../src/features/trips/crew/ownShares.ts';
import { layout } from '../src/theme/tokens';
import { brand, voice } from '../src/theme/brand.ts';
import type { SceneName } from '../src/lib/visuals/cityPhotos.ts';
import { PageHero, useHeroClock } from '../src/components/trips/PageHero.tsx';
import { FLOATING_BAR, FloatingBar, floatingTop } from '../src/components/photoPage.tsx';
import { FrontStatusBar } from '../src/components/ui/FrontStatusBar.tsx';
import { wall, WayTile } from '../src/components/WayTile.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBottomInset } from '../src/hooks/useBottomInset'; import { useRentABuddyFlag } from '../src/hooks/useRentABuddyFlag'; import { useFeatureFlags } from '../src/context/FeatureFlagsContext'; import { spokenValue } from '../src/lib/spokenValue.ts';

// ─── Types ─────────────────────────────────────────────────────────────────────

type IconComponent = React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

interface DirectoryItem {
  key: string;
  label: string;
  Icon: IconComponent;
  /** Navigation route to push — omit for action items or disabled rows. */
  route?: string;
  /** For items that trigger an action instead of navigation. */
  action?: 'create-hub' | 'sign-out';
  /** True → nothing behind it yet: the row is left out of the directory. */
  disabled?: boolean;
  /** Listed only while this server feature flag is on. */
  requiresLocalGuides?: boolean; // shown only while local_guides_enabled is on
}

interface DirectorySection {
  title: string;
  data: DirectoryItem[];
}

// ─── Section data ──────────────────────────────────────────────────────────────

export const SECTIONS: DirectorySection[] = [
  {
    title: 'Social',
    data: [
      { key: 'pulse',      label: 'Pulse',      Icon: Zap, route: '/(tabs)/' },
      { key: 'media',      label: 'Media',       Icon: ImageIcon, route: '/(tabs)/media' },
      { key: 'stories',    label: 'Stories',     Icon: Film, route: '/stories' },
      { key: 'memories',   label: 'Memories',    Icon: BookOpen, route: '/(tabs)/passport?tab=memories' },
      { key: 'telegraph',  label: 'Telegraph',   Icon: MessageSquare, route: '/(tabs)/messages' },
      { key: 'calls',      label: 'Calls',       Icon: Phone, route: '/profile/edit/calling' },
      { key: 'following',  label: 'Following',   Icon: UserPlus, route: '/following' },
      { key: 'followers',  label: 'Followers',   Icon: Users, route: '/followers' },
      { key: 'requests',   label: 'Requests',    Icon: UserCheck, route: '/follow-requests' },
    ],
  },
  {
    title: 'Discover',
    data: [
      { key: 'discovery',      label: 'Discovery',      Icon: Compass, route: '/(tabs)/discovery' },
      { key: 'search',         label: 'Search',          Icon: Search, route: '/search' },
      { key: 'compass',        label: 'Compass',         Icon: Compass, route: '/compass-preferences' },
      { key: 'map',            label: 'Map',             Icon: Map, route: '/map?entry=unknown' },
      { key: 'places',         label: 'Places',          Icon: MapPin, disabled: true },
      { key: 'hidden-gems',    label: 'Hidden Gems',     Icon: Gem, route: '/gems' },
      { key: 'local-guide',    label: 'Become a Local Guide', Icon: Award, route: '/gems/become-guide', requiresLocalGuides: true },
      { key: 'events',         label: 'Events',          Icon: Calendar, route: '/(tabs)/events' },
      { key: 'travelers',      label: 'Travelers',       Icon: Globe, route: '/discover' },
      { key: 'neighborhoods',  label: 'Neighborhoods',   Icon: Home, route: '/map?entry=unknown' },
      { key: 'nearby',         label: 'Nearby',          Icon: Navigation, disabled: true },
    ],
  },
  {
    title: 'Travel',
    data: [
      { key: 'trips',            label: 'Trips',                     Icon: Briefcase, route: '/(tabs)/trips' },
      { key: 'active-trip',      label: 'Active Trip',               Icon: Navigation, route: '/(tabs)/trips' },
      { key: 'trip-calendar',    label: 'Trip Calendar',             Icon: CalendarDays, disabled: true },
      { key: 'trip-map',         label: 'Trip Map',                  Icon: Map, disabled: true },
      { key: 'saved-places',     label: 'Saved Places',              Icon: Bookmark, route: '/saved-places' },
      { key: 'boarding-passes',  label: 'Boarding Passes',           Icon: CreditCard, disabled: true },
      { key: 'trip-invitations', label: 'Trip Invitations',          Icon: MailOpen, route: '/(tabs)/trips' },
      { key: 'trip-requests',    label: 'Trip Requests',             Icon: TicketCheck, disabled: true },
      { key: 'visa-passport',    label: 'Visa and Passport Tools',   Icon: FileText, route: '/profile/edit/passports' },
    ],
  },
  {
    title: 'Create',
    data: [
      { key: 'create-post',    label: 'Post',        Icon: PenLine, action: 'create-hub' },
      { key: 'create-story',   label: 'Story',       Icon: Film, action: 'create-hub' },
      { key: 'create-memory',  label: 'Memory',      Icon: BookOpen, action: 'create-hub' },
      { key: 'create-event',   label: 'Event',       Icon: Calendar, action: 'create-hub' },
      { key: 'create-trip',    label: 'Trip',        Icon: Briefcase, action: 'create-hub' },
      { key: 'add-gem',        label: 'Add a Gem',   Icon: Gem, action: 'create-hub' },
      { key: 'review',         label: 'Review a Place', Icon: Star, route: '/search?type=places' },
    ],
  },
  {
    title: 'Passport',
    data: [
      { key: 'pp-view',        label: 'View Passport',     Icon: Eye, route: '/(tabs)/passport' },
      { key: 'pp-edit',        label: 'Edit Profile',      Icon: PenLine, route: '/profile/edit' },
      { key: 'pp-photo',       label: 'Profile Photo',     Icon: Camera, route: '/profile/edit/photos' },
      { key: 'pp-cover',       label: 'Cover',             Icon: FileImage, route: '/profile/edit/photos' },
      { key: 'pp-bio',         label: 'Bio',               Icon: AlignLeft, route: '/profile/edit/about' },
      { key: 'pp-stamps',      label: 'Stamps',            Icon: Stamp, route: '/(tabs)/passport?tab=stamps' },
      { key: 'pp-highlights',  label: 'Highlights',        Icon: Star, route: '/(tabs)/passport' },
      { key: 'pp-posts',       label: 'Posts',             Icon: LayoutGrid, route: '/(tabs)/passport?tab=postcards' },
      { key: 'pp-memories-tab',label: 'Memories',          Icon: BookOpen, route: '/(tabs)/passport?tab=memories' },
      { key: 'pp-plans',       label: 'Plans',             Icon: CalendarDays, route: '/(tabs)/passport?tab=plans' },
      { key: 'pp-trips-tab',   label: 'Trips',             Icon: Briefcase, route: '/(tabs)/passport?tab=plans' },
      { key: 'pp-followers',   label: 'Followers',         Icon: Users, route: '/followers' },
      { key: 'pp-following',   label: 'Following',         Icon: UserPlus, route: '/following' },
      { key: 'pp-verification',label: 'Verification',      Icon: ShieldCheck, route: '/profile/verification' },
      { key: 'pp-trust',       label: 'Trust and Safety',  Icon: Shield, route: '/profile/edit/safety' },
    ],
  },
  {
    title: 'Services',
    data: [
      { key: 'rent-buddy',      label: 'Rent a Buddy',      Icon: Handshake, route: '/(rent-a-buddy)' },
      { key: 'buddy-requests',  label: 'Buddy Requests',    Icon: ClipboardList, disabled: true },
      { key: 'buddy-bookings',  label: 'Buddy Bookings',    Icon: CalendarDays, disabled: true },
      { key: 'payments',        label: 'Payments',          Icon: DollarSign, disabled: true },
      { key: 'reviews',         label: 'Reviews',           Icon: Star, disabled: true },
      { key: 'safety',          label: 'Safety',            Icon: Shield, route: '/profile/edit/safety' },
      { key: 'safe-return',     label: 'Safe Return',       Icon: LifeBuoy, route: '/safety-history' },
      { key: 'emergency-tools', label: 'Emergency Tools',   Icon: Siren, route: '/profile/edit/emergency-contacts' },
    ],
  },
  {
    title: 'Account',
    data: [
      { key: 'acc-settings',    label: 'Settings',           Icon: Settings, route: '/profile/edit' },
      { key: 'acc-privacy',     label: 'Privacy',            Icon: Lock, route: '/profile/edit/privacy' },
      { key: 'acc-notifs',      label: 'Notifications',      Icon: Bell, route: '/profile/edit/notifications' },
      { key: 'acc-language',    label: 'Language',           Icon: Languages, route: '/profile/edit/languages' },
      { key: 'acc-translation', label: 'Translation',        Icon: Globe, route: '/profile/edit/content-language' },
      { key: 'acc-a11y',        label: 'Accessibility',      Icon: Accessibility, disabled: true },
      { key: 'acc-data',        label: 'Data and Storage',   Icon: Database, disabled: true },
      { key: 'acc-blocked',     label: 'Blocked Accounts',   Icon: UserX, route: '/blocked-users' },
      { key: 'acc-muted',       label: 'Muted Accounts',     Icon: VolumeX, route: '/muted-users' },
      { key: 'acc-security',    label: 'Security',           Icon: KeyRound, route: '/profile/change-password' },
      { key: 'acc-devices',     label: 'Devices',            Icon: Smartphone, disabled: true },
      { key: 'acc-help',        label: 'Help',               Icon: HelpCircle, disabled: true },
      { key: 'acc-report',      label: 'Your Reports',       Icon: Flag, route: '/profile/edit/reports' },
      { key: 'acc-sign-out',    label: 'Sign Out',           Icon: LogOut, action: 'sign-out' },
    ],
  },
];

// ─── How a section looks ───────────────────────────────────────────────────────

/** What a section is known for stands on tiles, the first of them largest. Everything else in it is a pill below them. */
type Look = { scene?: SceneName; ground?: 'ink' | 'orange' | 'soft'; main?: boolean };
const TILES: Record<string, Record<string, Look>> = {
  Social: { pulse: { scene: 'friends', main: true }, stories: { ground: 'ink' }, media: { scene: 'crowd' } },
  Discover: { discovery: { scene: 'coast', main: true }, 'hidden-gems': { scene: 'boat' }, events: { ground: 'orange' } },
  Travel: { trips: { scene: 'wing', main: true }, 'saved-places': { ground: 'soft' }, 'trip-invitations': { ground: 'ink' } },
  Create: { 'create-post': { ground: 'orange' }, 'create-trip': { scene: 'road' } },
  Passport: { 'pp-view': { ground: 'ink' }, 'pp-stamps': { ground: 'soft' } },
  Services: { 'rent-buddy': { scene: 'coffee', main: true } },
  Account: {},
};

function DirectoryPill({ item, onPress }: { item: DirectoryItem; onPress: () => void }) {
  const { Icon, label, disabled } = item;
  return (
    <Pressable
      style={({ pressed }) => [s.pill, item.action === 'sign-out' && s.pillLeave, disabled && s.pillOff, pressed && s.pressed]}
      onPress={disabled ? undefined : onPress}
      accessibilityRole="button"
      accessibilityLabel={label} accessibilityValue={spokenValue(disabled && 'Soon')}
      accessibilityState={{ disabled: !!disabled }}
    >
      <Icon size={20} color={item.action === 'sign-out' ? brand.paper : brand.ink} strokeWidth={2.2} />
      <Text style={[s.pillText, item.action === 'sign-out' && s.pillTextLeave]}>{label}</Text>
      {disabled ? <Text style={s.soon}>Soon</Text> : null}
    </Pressable>
  );
}

function SectionBody({ title, items, onItem }: { title: string; items: DirectoryItem[]; onItem: (item: DirectoryItem) => void }) {
  const looks = TILES[title] ?? {};
  const tiles = items.filter((item) => looks[item.key]);
  const pills = items.filter((item) => !looks[item.key]);
  const main = tiles.filter((item) => looks[item.key]!.main), pair = tiles.filter((item) => !looks[item.key]!.main);
  const tile = (item: DirectoryItem, style?: object) => (
    <WayTile key={item.key} label={item.label} icon={item.Icon as LucideIcon}
      main={looks[item.key]!.main} scene={looks[item.key]!.scene} ground={looks[item.key]!.ground} style={style} onPress={() => onItem(item)} />
  );
  return (
    <View style={s.section}>
      {main.map((item) => tile(item, s.main))}
      {pair.length > 0 ? <View style={wall.row}>{pair.map((item, n) => tile(item, [n === 0 ? wall.wide : wall.narrow, s.tile]))}</View> : null}
      {pills.length > 0 ? <View style={s.pills}>{pills.map((item) => <DirectoryPill key={item.key} item={item} onPress={() => onItem(item)} />)}</View> : null}
    </View>
  );
}

// ─── Screen ────────────────────────────────────────────────────────────────────

export default function ExplorePortavaScreen() {
  const { signOut } = useSession();
  const bottomInset = useBottomInset();
  const [createHubOpen, setCreateHubOpen] = useState(false);
  // Rent a Buddy is served only while rent_buddy_enabled is on
  // (corrected 2026-12-30): with it off, the row opened nothing but the (rent-a-buddy)
  // layout's "COMING SOON" gate, so it is not listed until the flag is on.
  const rentABuddyOn = useRentABuddyFlag().enabled;
  const localGuidesOn = useFeatureFlags().isEnabled('local_guides_enabled');
  // A `disabled` row has nothing behind it yet. It used to be drawn muted with
  // a "Coming soon" badge, which made a third of the directory read as
  // unfinished; such rows are now left out until they get a route.
  const sections = useMemo(
    () => SECTIONS
      .map((sec) => ({
        ...sec,
        data: [sec.data.filter((item) => !item.disabled && (rentABuddyOn || item.key !== 'rent-buddy') && (localGuidesOn || !item.requiresLocalGuides))],
      }))
      .filter((sec) => sec.data[0]!.length > 0),
    [rentABuddyOn, localGuidesOn],
  );

  const handleItemPress = useCallback((item: DirectoryItem) => {
    if (item.disabled) return;

    if (item.action === 'create-hub') {
      setCreateHubOpen(true);
      return;
    }

    if (item.action === 'sign-out') {
      Alert.alert('Sign Out', 'Are you sure you want to sign out?', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign Out',
          style: 'destructive',
          onPress: async () => {
            if (await mayLogOut()) await signOut();
          },
        },
      ]);
      return;
    }

    if (item.route) {
      router.push(item.route as any);
    }
  }, [signOut]);

  const insets = useSafeAreaInsets();
  const { onScroll, onHeroLayout, past } = useHeroClock(undefined, floatingTop(insets.top) + FLOATING_BAR);

  return (
    <View style={s.root}>
      <FrontStatusBar style={past ? 'dark' : 'light'} />
      <FloatingBar onLeave={() => returnToPreviousScreen('/')} past={past} title="Explore Rumazi" />
      <SectionList
        // One row for each section: its tiles and its pills are laid out together.
        sections={sections as unknown as SectionListData<DirectoryItem[], { title: string }>[]}
        keyExtractor={(_, index) => String(index)}
        initialNumToRender={sections.length * 2}
        ListHeaderComponent={<View onLayout={onHeroLayout}><PageHero scene="road" lead="Explore" accent="Rumazi" label="Explore Rumazi" share={0.46} top={<View style={{ height: floatingTop(insets.top) + FLOATING_BAR }} />} /></View>}
        renderSectionHeader={({ section }) => <Text accessibilityRole="header" style={s.title}>{section.title}</Text>}
        renderItem={({ item, section }) => <SectionBody title={section.title} items={item} onItem={handleItemPress} />}
        stickySectionHeadersEnabled={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={[s.list, { paddingBottom: bottomInset + 32 }]}
        showsVerticalScrollIndicator={false}
      />

      <CreateHubSheet
        visible={createHubOpen}
        onClose={() => setCreateHubOpen(false)}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  list: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center' },
  title: { ...voice.section, fontSize: 32, lineHeight: 36, letterSpacing: -1.2, color: brand.ink, paddingHorizontal: 20, paddingTop: 38, paddingBottom: 14 },
  section: { paddingHorizontal: 20, gap: 10 },
  main: { minHeight: 210 },
  tile: { minHeight: 140 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 },
  pill: { maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 50, borderRadius: 25, backgroundColor: brand.soft, paddingLeft: 16, paddingRight: 19, paddingVertical: 12 },
  pillLeave: { backgroundColor: brand.ink },
  pillOff: { opacity: 0.55 },
  pillText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, flexShrink: 1 },
  pillTextLeave: { color: brand.paper },
  soon: { fontSize: 14, lineHeight: 18, fontWeight: '600', color: brand.secondary },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});
