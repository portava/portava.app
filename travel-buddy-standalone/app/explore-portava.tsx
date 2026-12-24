/**
 * ExplorePortavaScreen
 *
 * App-wide directory screen — a categorised index of every major system.
 * Accessible from the Passport owner menu and Settings.
 *
 * Sections: Social · Discover · Travel · Create · Passport · Services · Account
 */
import React, { useState, useCallback, useMemo } from 'react';
import {
  View, Text, SectionList, Pressable, StyleSheet, Alert,
} from 'react-native';
import { router } from 'expo-router';
import {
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
  User, Camera, FileImage, Stamp, LayoutGrid,
  Eye, Shield, ShieldCheck,
  // Services
  Handshake, ClipboardList, DollarSign, MessageCircle, AlertTriangle, LifeBuoy, Siren,
  // Account
  Settings, Lock, Bell, Languages, Accessibility, Database,
  UserX, VolumeX, KeyRound, Smartphone, Flag,
} from 'lucide-react-native';
import { AlignLeft, HelpCircle, LogOut, ChevronRight } from '../src/components/icons/directional';

import { AppHeader } from '../src/components/ui/AppHeader';
import { CreateHubSheet } from '../src/components/create/CreateHubSheet';
import { useSession } from '../src/context/SessionContext'; import { mayLogOut } from '../src/features/trips/crew/ownShares.ts';
import { color, space, radius, type as t } from '../src/theme/tokens';
import { useBottomInset } from '../src/hooks/useBottomInset'; import { useRentABuddyFlag } from '../src/hooks/useRentABuddyFlag'; import { useFeatureFlags } from '../src/context/FeatureFlagsContext'; import { tr } from '../src/i18n/index.ts';

// ─── Types ─────────────────────────────────────────────────────────────────────

type IconComponent = React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

interface DirectoryItem {
  key: string;
  label: string;
  Icon: IconComponent;
  iconColor: string;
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
    title: tr('discovery.social'),
    data: [
      { key: 'pulse',      label: tr('discovery.pulse'),      Icon: Zap,           iconColor: '#FF4D2E', route: '/(tabs)/' },
      { key: 'media',      label: tr('discovery.media'),       Icon: ImageIcon,     iconColor: '#7B5CE5', route: '/(tabs)/media' },
      { key: 'stories',    label: tr('discovery.stories'),     Icon: Film,          iconColor: '#DB2777', route: '/stories' },
      { key: 'memories',   label: tr('discovery.memories'),    Icon: BookOpen,      iconColor: '#27AE71', route: '/(tabs)/passport?tab=memories' },
      { key: 'telegraph',  label: tr('discovery.telegraph'),   Icon: MessageSquare, iconColor: '#2563EB', route: '/(tabs)/messages' },
      { key: 'calls',      label: tr('discovery.calls'),       Icon: Phone,         iconColor: '#059669', route: '/profile/edit/calling' },
      { key: 'following',  label: tr('discovery.followingList'),   Icon: UserPlus,      iconColor: '#D97706', route: '/following' },
      { key: 'followers',  label: tr('common.followers'),   Icon: Users,         iconColor: '#4F46E5', route: '/followers' },
      { key: 'requests',   label: tr('discovery.requests'),    Icon: UserCheck,     iconColor: '#0891B2', route: '/follow-requests' },
    ],
  },
  {
    title: tr('discovery.discover'),
    data: [
      { key: 'discovery',      label: tr('discovery.discovery'),      Icon: Compass,  iconColor: '#FF4D2E', route: '/(tabs)/discovery' },
      { key: 'search',         label: tr('common.search'),          Icon: Search,   iconColor: '#11110F', route: '/search' },
      { key: 'compass',        label: tr('discovery.compass'),         Icon: Compass,  iconColor: '#3B7DED', route: '/compass-preferences' },
      { key: 'map',            label: tr('discovery.map'),             Icon: Map,      iconColor: '#2563EB', route: '/map?entry=unknown' },
      { key: 'places',         label: tr('discovery.places'),          Icon: MapPin,   iconColor: '#059669', disabled: true },
      { key: 'hidden-gems',    label: tr('discovery.hiddenGems2'),     Icon: Gem,      iconColor: '#D97706', route: '/gems' },
      { key: 'local-guide',    label: tr('discovery.becomeALocalGuide'), Icon: Award, iconColor: '#4C8BF5', route: '/gems/become-guide', requiresLocalGuides: true },
      { key: 'events',         label: tr('discovery.events'),          Icon: Calendar, iconColor: '#7C3AED', route: '/(tabs)/events' },
      { key: 'travelers',      label: tr('discovery.travelers'),       Icon: Globe,    iconColor: '#0891B2', route: '/discover' },
      { key: 'neighborhoods',  label: tr('discovery.neighborhoods'),   Icon: Home,     iconColor: '#27AE71', route: '/map?entry=unknown' },
      { key: 'nearby',         label: tr('discovery.nearby'),          Icon: Navigation, iconColor: '#DB2777', disabled: true },
    ],
  },
  {
    title: tr('discovery.travel'),
    data: [
      { key: 'trips',            label: tr('discovery.trips'),                     Icon: Briefcase,    iconColor: '#7C3AED', route: '/(tabs)/trips' },
      { key: 'active-trip',      label: tr('discovery.activeTrip'),               Icon: Navigation,   iconColor: '#FF4D2E', route: '/(tabs)/trips' },
      { key: 'trip-calendar',    label: tr('discovery.tripCalendar'),             Icon: CalendarDays, iconColor: '#2563EB', disabled: true },
      { key: 'trip-map',         label: tr('discovery.tripMap'),                  Icon: Map,          iconColor: '#059669', disabled: true },
      { key: 'saved-places',     label: tr('discovery.savedPlaces'),              Icon: Bookmark,     iconColor: '#D4A017', route: '/saved-places' },
      { key: 'boarding-passes',  label: tr('discovery.boardingPasses'),           Icon: CreditCard,   iconColor: '#4F46E5', disabled: true },
      { key: 'trip-invitations', label: tr('discovery.tripInvitations'),          Icon: MailOpen,     iconColor: '#0891B2', route: '/(tabs)/trips' },
      { key: 'trip-requests',    label: tr('discovery.tripRequests'),             Icon: TicketCheck,  iconColor: '#DB2777', disabled: true },
      { key: 'visa-passport',    label: tr('discovery.visaAndPassportTools'),   Icon: FileText,     iconColor: '#059669', route: '/profile/edit/passports' },
    ],
  },
  {
    title: tr('common.create'),
    data: [
      { key: 'create-post',    label: tr('discovery.post'),        Icon: PenLine,   iconColor: '#3B7DED', action: 'create-hub' },
      { key: 'create-story',   label: tr('discovery.story'),       Icon: Film,      iconColor: '#DB2777', action: 'create-hub' },
      { key: 'create-memory',  label: tr('discovery.memory'),      Icon: BookOpen,  iconColor: '#27AE71', action: 'create-hub' },
      { key: 'create-event',   label: tr('discovery.event'),       Icon: Calendar,  iconColor: '#7C3AED', action: 'create-hub' },
      { key: 'create-trip',    label: tr('discovery.trip'),        Icon: Briefcase, iconColor: '#4F46E5', action: 'create-hub' },
      { key: 'add-gem',        label: tr('discovery.addAGem'),   Icon: Gem,       iconColor: '#D97706', action: 'create-hub' },
      { key: 'review',         label: tr('discovery.reviewAPlace'), Icon: Star,   iconColor: '#F59E0B', route: '/search?type=places' },
    ],
  },
  {
    title: tr('discovery.passport'),
    data: [
      { key: 'pp-view',        label: tr('discovery.viewPassport'),     Icon: Eye,          iconColor: '#3B7DED', route: '/(tabs)/passport' },
      { key: 'pp-edit',        label: tr('discovery.editProfile'),      Icon: PenLine,      iconColor: '#059669', route: '/profile/edit' },
      { key: 'pp-photo',       label: tr('discovery.profilePhoto'),     Icon: Camera,       iconColor: '#1A9CB0', route: '/profile/edit/photos' },
      { key: 'pp-cover',       label: tr('discovery.cover'),             Icon: FileImage,    iconColor: '#7B5CE5', route: '/profile/edit/photos' },
      { key: 'pp-bio',         label: tr('discovery.bio'),               Icon: AlignLeft,    iconColor: '#27AE71', route: '/profile/edit/about' },
      { key: 'pp-stamps',      label: tr('discovery.stamps'),            Icon: Stamp,        iconColor: '#D97706', route: '/(tabs)/passport?tab=stamps' },
      { key: 'pp-highlights',  label: tr('discovery.highlights'),        Icon: Star,         iconColor: '#F59E0B', route: '/(tabs)/passport' },
      { key: 'pp-posts',       label: tr('discovery.posts'),             Icon: LayoutGrid,   iconColor: '#4F46E5', route: '/(tabs)/passport?tab=postcards' },
      { key: 'pp-memories-tab',label: tr('discovery.memories'),          Icon: BookOpen,     iconColor: '#27AE71', route: '/(tabs)/passport?tab=memories' },
      { key: 'pp-plans',       label: tr('discovery.plans'),             Icon: CalendarDays, iconColor: '#0891B2', route: '/(tabs)/passport?tab=plans' },
      { key: 'pp-trips-tab',   label: tr('discovery.trips'),             Icon: Briefcase,    iconColor: '#7C3AED', route: '/(tabs)/passport?tab=plans' },
      { key: 'pp-followers',   label: tr('common.followers'),         Icon: Users,        iconColor: '#DB2777', route: '/followers' },
      { key: 'pp-following',   label: tr('discovery.followingList'),         Icon: UserPlus,     iconColor: '#059669', route: '/following' },
      { key: 'pp-verification',label: tr('discovery.verification'),      Icon: ShieldCheck,  iconColor: '#2563EB', route: '/profile/verification' },
      { key: 'pp-trust',       label: tr('discovery.trustAndSafety'),  Icon: Shield,       iconColor: '#D94040', route: '/profile/edit/safety' },
    ],
  },
  {
    title: tr('discovery.services'),
    data: [
      { key: 'rent-buddy',      label: tr('discovery.rentABuddy'),      Icon: Handshake,     iconColor: '#7C3AED', route: '/(rent-a-buddy)' },
      { key: 'buddy-requests',  label: tr('discovery.buddyRequests'),    Icon: ClipboardList, iconColor: '#2563EB', disabled: true },
      { key: 'buddy-bookings',  label: tr('discovery.buddyBookings'),    Icon: CalendarDays,  iconColor: '#059669', disabled: true },
      { key: 'payments',        label: tr('discovery.payments'),          Icon: DollarSign,    iconColor: '#D4A017', disabled: true },
      { key: 'reviews',         label: tr('discovery.reviews'),           Icon: Star,          iconColor: '#F59E0B', disabled: true },
      { key: 'safety',          label: tr('discovery.safety'),            Icon: Shield,        iconColor: '#D94040', route: '/profile/edit/safety' },
      { key: 'safe-return',     label: tr('discovery.safeReturn'),       Icon: LifeBuoy,      iconColor: '#0891B2', route: '/safety-history' },
      { key: 'emergency-tools', label: tr('discovery.emergencyTools'),   Icon: Siren,         iconColor: '#FF4D2E', route: '/profile/edit/emergency-contacts' },
    ],
  },
  {
    title: tr('discovery.account'),
    data: [
      { key: 'acc-settings',    label: tr('common.settings'),           Icon: Settings,     iconColor: '#4A4A48', route: '/profile/edit' },
      { key: 'acc-privacy',     label: tr('discovery.privacy'),            Icon: Lock,         iconColor: '#3B7DED', route: '/profile/edit/privacy' },
      { key: 'acc-notifs',      label: tr('discovery.notifications'),      Icon: Bell,         iconColor: '#D97706', route: '/profile/edit/notifications' },
      { key: 'acc-language',    label: tr('settings.appLanguage'),         Icon: Languages,    iconColor: '#27AE71', route: '/settings/language' }, { key: 'acc-spoken', label: tr('profile.languagesISpeak'), Icon: MessageCircle, iconColor: '#0891B2', route: '/profile/edit/languages' },
      { key: 'acc-translation', label: tr('discovery.translation'),        Icon: Globe,        iconColor: '#059669', route: '/profile/edit/content-language' },
      { key: 'acc-a11y',        label: tr('discovery.accessibility'),      Icon: Accessibility, iconColor: '#7C3AED', disabled: true },
      { key: 'acc-data',        label: tr('discovery.dataAndStorage'),   Icon: Database,     iconColor: '#4F46E5', disabled: true },
      { key: 'acc-blocked',     label: tr('discovery.blockedAccounts'),   Icon: UserX,        iconColor: '#D94040', route: '/blocked-users' },
      { key: 'acc-muted',       label: tr('discovery.mutedAccounts'),     Icon: VolumeX,      iconColor: '#6B6862', route: '/muted-users' },
      { key: 'acc-security',    label: tr('discovery.security'),           Icon: KeyRound,     iconColor: '#2563EB', route: '/profile/change-password' },
      { key: 'acc-devices',     label: tr('discovery.devices'),            Icon: Smartphone,   iconColor: '#0891B2', disabled: true },
      { key: 'acc-help',        label: tr('discovery.help'),               Icon: HelpCircle,   iconColor: '#27AE71', disabled: true },
      { key: 'acc-report',      label: tr('discovery.yourReports'),       Icon: Flag,         iconColor: '#D97706', route: '/profile/edit/reports' },
      { key: 'acc-sign-out',    label: tr('discovery.signOut'),           Icon: LogOut,       iconColor: '#D94040', action: 'sign-out' },
    ],
  },
];

// ─── DirectoryRow ──────────────────────────────────────────────────────────────

function DirectoryRow({
  item,
  onPress,
}: {
  item: DirectoryItem;
  onPress: () => void;
}) {
  const { Icon, label, iconColor, disabled } = item;
  return (
    <Pressable
      style={({ pressed }) => [
        dr.row,
        disabled && dr.rowDisabled,
        pressed && !disabled && dr.rowPressed,
      ]}
      onPress={disabled ? undefined : onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
    >
      <View style={[dr.iconWrap, { opacity: disabled ? 0.35 : 1 }]}>
        <Icon size={19} color={iconColor} strokeWidth={1.8} />
      </View>
      <Text style={[dr.label, disabled && dr.labelMuted]} numberOfLines={1}>
        {label}
      </Text>
      {disabled ? (
        <View style={dr.soonBadge}>
          <Text style={dr.soonText}>{tr('discovery.soon')}</Text>
        </View>
      ) : (
        <ChevronRight size={16} color={color.faint} strokeWidth={1.5} />
      )}
    </Pressable>
  );
}

const dr = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: 12,
    backgroundColor: color.paperRaised,
  },
  rowDisabled: {
    opacity: 0.55,
  },
  rowPressed: {
    backgroundColor: color.haze,
  },
  iconWrap: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: color.paper,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    flex: 1,
    ...t.body,
    color: color.ink,
    fontWeight: '500',
  },
  labelMuted: {
    color: color.mute,
  },
  soonBadge: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    backgroundColor: color.haze,
    borderRadius: radius.pill,
  },
  soonText: {
    fontSize: 9,
    fontWeight: '700',
    color: color.faint,
    letterSpacing: 0.6,
  },
});

// ─── Section header ─────────────────────────────────────────────────────────────

function SectionHeader({ title }: { title: string }) {
  return (
    <View style={sh.wrap}>
      <Text style={sh.label}>{title.toUpperCase()}</Text>
    </View>
  );
}

const sh = StyleSheet.create({
  wrap: {
    paddingHorizontal: space.lg,
    paddingTop: space.xl,
    paddingBottom: space.xs,
  },
  label: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
    color: color.faint,
  },
});

// ─── Screen ────────────────────────────────────────────────────────────────────

export default function ExplorePortavaScreen() {
  const { signOut } = useSession();
  const bottomInset = useBottomInset();
  const [createHubOpen, setCreateHubOpen] = useState(false);
  // Rent a Buddy is served only while rent_buddy_enabled is on (off in
  // production, 2026-10-22): the row opened nothing but the (rent-a-buddy)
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
        data: sec.data.filter((item) => !item.disabled && (rentABuddyOn || item.key !== 'rent-buddy') && (localGuidesOn || !item.requiresLocalGuides)),
      }))
      .filter((sec) => sec.data.length > 0),
    [rentABuddyOn, localGuidesOn],
  );

  const handleItemPress = useCallback((item: DirectoryItem) => {
    if (item.disabled) return;

    if (item.action === 'create-hub') {
      setCreateHubOpen(true);
      return;
    }

    if (item.action === 'sign-out') {
      Alert.alert(tr('discovery.signOut'), tr('discovery.areSureWantSignOut'), [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('discovery.signOut'),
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

  return (
    <View style={s.root}>
      <AppHeader
        variant="detail"
        title={tr('discovery.explorePortava')}
        onBack={() => router.back()}
      />

      <SectionList
        sections={sections}
        keyExtractor={(item) => item.key}
        renderSectionHeader={({ section }) => (
          <SectionHeader title={section.title} />
        )}
        renderItem={({ item, index, section }) => {
          const isLast = index === section.data.length - 1;
          return (
            <View>
              <DirectoryRow
                item={item}
                onPress={() => handleItemPress(item)}
              />
              {!isLast && <View style={s.divider} />}
            </View>
          );
        }}
        SectionSeparatorComponent={() => null}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingBottom: bottomInset + space.xl }}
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
  root: {
    flex: 1,
    backgroundColor: color.paper,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.haze,
    marginStart: space.lg + 34 + space.md, // align with label start
  },
});
