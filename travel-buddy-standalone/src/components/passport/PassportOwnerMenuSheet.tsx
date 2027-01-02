/**
 * PassportOwnerMenuSheet
 *
 * Scrollable bottom sheet with five labeled sections for the passport owner.
 * Replaces the old 4-column OwnerActionMenu grid.
 *
 * Sections:
 *   Profile · Travel Identity · Content · Connections · Account
 *
 * Dismiss before opening another sheet or starting a new navigation.
 */
import React, { type RefObject } from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet, Alert, Linking,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import {
  PenLine, Camera, Image, FileText, Columns, Star, Eye,
  Stamp, MapPin, Home, Globe, Heart, Calendar,
  ShieldCheck, Shield, LayoutGrid, Film, BookOpen,
  Briefcase, Bookmark, Users, UserPlus, UserCheck, UserX,
  VolumeX, Settings, Lock, Bell, HelpCircle, LogOut,
  ChevronRight, X, MoreHorizontal, Edit2, Compass, PlusCircle,
  BarChart2, Archive,
} from 'lucide-react-native';
import { closeThenNavigate, closeThenRun } from '../../lib/deferredNavigate.ts'; import { useMenuFocusReturn } from '../../hooks/useMenuFocusReturn.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { PassportSecurityPattern } from './PassportSecurityPattern.tsx';
import { ACCOUNT_SUPPORT_EMAIL } from '../../lib/accountAppealContact.ts';
import { PASSPORT_AVAILABILITY_ROUTE } from '../../features/passport/passportNav.ts';
import type { PassportTabKey } from './passportTabs.ts';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PassportOwnerMenuSheetProps {
  visible: boolean;
  onClose: () => void; /** Receives screen reader focus when the menu closes without an action. */ returnFocusRef?: RefObject<View | null>;
  username: string | null;
  /** Navigate to /profile/edit */
  onEditProfile: () => void;
  /** Trigger avatar/photo picker */
  onChangeAvatar?: () => void;
  /** Trigger cover photo picker */
  onChangeCover?: () => void;
  /** Open the tab reorder sheet */
  onArrangeTabs?: () => void;
  /** Open the highlight composer */
  onManageHighlights?: () => void;
  /** Navigate to the owner's public profile */
  onViewAsPublic?: () => void;
  onViewMyStamps?: () => void;
  /** Open the section reorder sheet */
  onArrangeSections?: () => void;
  /** Switch the passport tab (for My Posts / My Memories / My Trips) */
  onSwitchTab?: (tab: PassportTabKey) => void;
  /** Open the Create Hub sheet */
  onCreatePress?: () => void;
  /** Sign the user out (shows confirmation prompt first) */
  onSignOut?: () => Promise<void>;
}

// ─── Item definitions ─────────────────────────────────────────────────────────

type ActionItem = {
  key: string;
  label: string;
  Icon: React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;
  action: (props: PassportOwnerMenuSheetProps) => void;
};

type Section = {
  title: string;
  items: ActionItem[];
};

function showHelp() {
  Alert.alert('Rumazi support', `For help with your account or the app, email ${ACCOUNT_SUPPORT_EMAIL}.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Open email', onPress: () => {
      Linking.openURL(`mailto:${ACCOUNT_SUPPORT_EMAIL}`).catch(() => {
        Alert.alert('Could not open email', `Write to ${ACCOUNT_SUPPORT_EMAIL} from your mail app.`);
      });
    } },
  ]);
}

function close(props: PassportOwnerMenuSheetProps) {
  props.onClose();
}

const SECTIONS: Section[] = [
  {
    title: 'Profile',
    items: [
      {
        key: 'edit-profile',
        label: 'Edit Profile',
        Icon: PenLine,
        action: (p) => { closeThenRun(p.onClose, p.onEditProfile); },
      },
      {
        key: 'change-photo',
        label: 'Change Profile Photo',
        Icon: Camera,
        action: (p) => { closeThenRun(p.onClose, p.onChangeAvatar); },
      },
      {
        key: 'change-cover',
        label: 'Change Passport Cover',
        Icon: Image,
        action: (p) => { closeThenRun(p.onClose, p.onChangeCover); },
      },
      {
        key: 'edit-bio',
        label: 'Edit Bio',
        Icon: FileText,
        action: (p) => { closeThenNavigate(p.onClose, '/profile/edit/identity'); },
      },
      {
        key: 'reorder-sections',
        label: 'Arrange Passport Sections',
        Icon: LayoutGrid,
        action: (p) => { closeThenRun(p.onClose, p.onArrangeSections); },
      },
      {
        key: 'reorder-tabs',
        label: 'Reorder Passport Tabs',
        Icon: Columns,
        action: (p) => { closeThenRun(p.onClose, p.onArrangeTabs); },
      },
      {
        key: 'highlights',
        label: 'Manage Highlights',
        Icon: Star,
        action: (p) => { closeThenRun(p.onClose, p.onManageHighlights); },
      },
      {
        // §21 Archive's "unless explicitly requested". Archiving retains the
        // Highlight and takes it out of normal browsing; this is the only way
        // back to one, and without it Archive would be irreversible from
        // inside the app — which is Delete, under a kinder name.
        key: 'archived-highlights',
        label: 'Archived Highlights',
        Icon: Archive,
        action: (p) => { closeThenNavigate(p.onClose, '/highlights/archived'); },
      },
      {
        key: 'preview-public',
        label: 'Preview Public Profile',
        Icon: Eye,
        action: (p) => { closeThenRun(p.onClose, p.onViewAsPublic); },
      },
      {
        key: 'analytics',
        label: 'Profile Analytics',
        Icon: BarChart2,
        action: (p) => { closeThenNavigate(p.onClose, '/profile/analytics'); },
      },
    ],
  },
  {
    title: 'Travel Identity',
    items: [
      {
        key: 'my-stamps',
        label: 'My Stamps',
        Icon: Stamp,
        action: (p) => { closeThenRun(p.onClose, p.onViewMyStamps); },
      },
      {
        key: 'travel-history',
        label: 'Travel History',
        Icon: MapPin,
        action: (p) => { closeThenNavigate(p.onClose, '/profile/travel-history'); },
      },
      {
        key: 'home-base',
        label: 'Home Base',
        Icon: Home,
        action: (p) => { closeThenNavigate(p.onClose, '/profile/edit/home-base'); },
      },
      {
        key: 'languages',
        label: 'Languages',
        Icon: Globe,
        action: (p) => { closeThenNavigate(p.onClose, '/profile/edit/languages'); },
      },
      {
        key: 'interests',
        label: 'Interests',
        Icon: Heart,
        action: (p) => { closeThenNavigate(p.onClose, '/profile/edit/interests'); },
      },
      {
        key: 'availability',
        label: 'Availability',
        Icon: Calendar,
        action: (p) => { closeThenNavigate(p.onClose, PASSPORT_AVAILABILITY_ROUTE); },
      },
      {
        key: 'verification',
        label: 'Verification',
        Icon: ShieldCheck,
        action: (p) => { closeThenNavigate(p.onClose, '/profile/verification'); },
      },
      {
        key: 'trust-safety',
        label: 'Trust and Safety',
        Icon: Shield,
        action: (p) => { closeThenNavigate(p.onClose, '/profile/edit/safety'); },
      },
    ],
  },
  {
    title: 'Content',
    items: [
      {
        key: 'create',
        label: 'Create',
        Icon: PlusCircle,
        action: (p) => { closeThenRun(p.onClose, p.onCreatePress); },
      },
      {
        key: 'my-posts',
        label: 'My Posts',
        Icon: LayoutGrid,
        action: (p) => { close(p); p.onSwitchTab?.('postcards'); },
      },
      {
        key: 'my-stories',
        label: 'My Stories',
        Icon: Film,
        // /stories opens your own story (viewer, or the composer when you have none).
        action: (p) => { closeThenNavigate(p.onClose, '/stories'); },
      },
      {
        key: 'story-archive',
        label: 'Story Archive',
        Icon: Archive,
        action: (p) => { closeThenNavigate(p.onClose, '/story-archive'); },
      },
      {
        key: 'my-memories',
        label: 'My Memories',
        Icon: BookOpen,
        action: (p) => { close(p); p.onSwitchTab?.('memories'); },
      },
      {
        key: 'my-events',
        label: 'My Events',
        Icon: Calendar,
        // The Events hub (drafts, invites, hosting, going). /events/list is the
        // public browse list, so "My Events" there showed other people's events.
        action: (p) => { closeThenNavigate(p.onClose, '/(tabs)/events'); },
      },
      {
        key: 'my-trips',
        label: 'My Trips',
        Icon: Briefcase,
        action: (p) => { close(p); p.onSwitchTab?.('plans'); },
      },
      {
        key: 'saved-places',
        label: 'My Saved Places',
        Icon: Bookmark,
        action: (p) => { closeThenNavigate(p.onClose, '/saved-places'); },
      },
    ],
  },
  {
    title: 'Connections',
    items: [
      {
        key: 'followers',
        label: 'Followers',
        Icon: Users,
        action: (p) => { closeThenNavigate(p.onClose, '/followers'); },
      },
      {
        key: 'following',
        label: 'Following',
        Icon: UserPlus,
        action: (p) => { closeThenNavigate(p.onClose, '/following'); },
      },
      {
        key: 'follow-requests',
        label: 'Follow Requests',
        Icon: UserCheck,
        action: (p) => { closeThenNavigate(p.onClose, '/follow-requests'); },
      },
      {
        key: 'blocked',
        label: 'Blocked Accounts',
        Icon: UserX,
        // Demonstrates object-form Href: closeThenNavigate now accepts
        // { pathname, params } in addition to plain strings, so sheets
        // that need to pass route params can use the shared helper too.
        action: (p) => { closeThenNavigate(p.onClose, { pathname: '/blocked-users' }); },
      },
      {
        key: 'muted',
        label: 'Muted Accounts',
        Icon: VolumeX,
        action: (p) => { closeThenNavigate(p.onClose, '/muted-users'); },
      },
    ],
  },
  {
    title: 'Account',
    items: [
      {
        key: 'settings',
        label: 'Settings',
        Icon: Settings,
        action: (p) => { closeThenNavigate(p.onClose, '/profile/edit'); },
      },
      {
        key: 'privacy',
        label: 'Privacy',
        Icon: Lock,
        action: (p) => { closeThenNavigate(p.onClose, '/profile/edit/privacy'); },
      },
      {
        key: 'notifications',
        label: 'Notifications',
        Icon: Bell,
        action: (p) => { closeThenNavigate(p.onClose, '/notifications'); },
      },
      {
        key: 'help',
        label: 'Help',
        Icon: HelpCircle,
        action: (p) => { closeThenRun(p.onClose, showHelp); },
      },
      {
        key: 'explore-portava',
        label: 'Explore Rumazi',
        Icon: Compass,
        action: (p) => { closeThenNavigate(p.onClose, '/explore-portava'); },
      },
      {
        key: 'sign-out',
        label: 'Sign Out',
        Icon: LogOut,
        action: (p) => {
          Alert.alert(
            'Sign Out',
            'Are you sure you want to sign out?',
            [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Sign Out',
                style: 'destructive',
                onPress: () => { close(p); p.onSignOut?.(); },
              },
            ],
          );
        },
      },
    ],
  },
];

// ─── Section header ───────────────────────────────────────────────────────────

function SectionHeader({ title }: { title: string }) {
  return <Text style={sh.sectionTitle} accessibilityRole="header">{title}</Text>;
}

const sh = StyleSheet.create({
  sectionTitle: { ...voice.section, fontSize: 24, lineHeight: 28, color: brand.ink, marginTop: 30, marginBottom: 6, paddingHorizontal: 22 },
});

// ─── Row ──────────────────────────────────────────────────────────────────────

/** Leaving is the one row that is not like the others. */
const LEAVES = new Set(['sign-out']);

function MenuRow({
  item,
  onAction,
  first,
}: {
  item: ActionItem;
  onAction: () => void;
  first: boolean;
}) {
  const { Icon, label } = item;
  const tone = LEAVES.has(item.key) ? '#B3261E' : brand.ink;
  return (
    <Pressable
      style={({ pressed }) => [mr.row, pressed && mr.rowPressed]}
      onPress={onAction}
      testID={`owner-menu-${item.key}`}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon size={23} color={tone} strokeWidth={2.1} />
      <View style={[mr.line, !first && mr.divider]}>
        <Text style={[mr.label, { color: tone }]}>{label}</Text>
        <ChevronRight size={19} color={brand.secondary} strokeWidth={2.1} />
      </View>
    </Pressable>
  );
}

const mr = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingLeft: 22 },
  rowPressed: { backgroundColor: brand.tint },
  line: { flex: 1, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingRight: 20, paddingVertical: 12 },
  divider: { borderTopWidth: 1, borderTopColor: brand.line },
  label: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -0.35 },
});

// ─── Main component ───────────────────────────────────────────────────────────

export function PassportOwnerMenuSheet(props: PassportOwnerMenuSheetProps) {
  const { visible, onClose, returnFocusRef } = props; const focus = useMenuFocusReturn(visible); // Menu items call onClose themselves; their destination takes focus.
  const dismiss = () => { focus.request(returnFocusRef); onClose(); };
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={dismiss} onDismiss={focus.onDismiss}
    >
      <View testID="owner-menu-root" style={s.root} accessibilityViewIsModal onAccessibilityEscape={dismiss}>
      <Pressable testID="owner-menu-backdrop" accessible={false} style={s.overlay} onPress={dismiss} />
      <View style={s.sheet}>
        {/* Handle + title row */}
        <View style={s.cover}>
          <PassportSecurityPattern color="#4A4A52" size={300} style={s.rosette} />
          <View style={s.handle} />
          <View style={s.titleRow}>
            <Text style={s.title} accessibilityRole="header">My Passport</Text>
            <Pressable style={({ pressed }) => [s.closeBtn, pressed && s.pressed]} onPress={dismiss} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close menu">
              <X size={21} color={brand.ink} strokeWidth={2.4} />
            </Pressable>
          </View>
        </View>

        {/* Scrollable sections */}
        <ScrollView
          style={s.scroll}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={s.scrollContent}
        >
          {SECTIONS.map((section) => (
            <View key={section.title}>
              <SectionHeader title={section.title} />
              {section.items.map((item, at) => (
                <MenuRow
                  key={item.key}
                  item={item}
                  first={at === 0}
                  onAction={() => item.action(props)}
                />
              ))}
            </View>
          ))}
          <View style={{ height: 24 }} />
        </ScrollView>
      </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  // The sheet must sit inside a parent with a REAL height, or the ScrollView
  // below collapses. See the note on `scroll`.
  root: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(20,20,22,0.55)',
  },
  sheet: {
    backgroundColor: brand.paper,
    borderTopLeftRadius: corner.card,
    borderTopRightRadius: corner.card,
    // DEFINITE height, not maxHeight.
    //
    // maxHeight alone gives Yoga no definite height to resolve a child against,
    // so the ScrollView below could not be shrunk to fit: its frame took the
    // full content height, `overflow: hidden` clipped the excess at this
    // boundary, and the list rendered but would not scroll — the content that
    // was cut off was simply unreachable. A definite height gives the
    // ScrollView a real viewport, which is what makes it scrollable.
    height: '82%',
    overflow: 'hidden',
  },
  cover: { backgroundColor: brand.ink, paddingTop: 10, paddingBottom: 20, overflow: 'hidden' },
  rosette: { right: '-18%', bottom: undefined, top: -120 },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: '#74747C', alignSelf: 'center', marginBottom: 14 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 22, paddingRight: 16 },
  title: { ...voice.code, fontSize: 34, lineHeight: 38, color: brand.paper, flex: 1 },
  closeBtn: {
    width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.paper,
    alignItems: 'center', justifyContent: 'center',
  },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  // flex:1 inside a sheet with a DEFINITE height (see `sheet` above).
  //
  // This menu rendered as a bare header with no items: the overlay above was
  // `flex: 1` and consumed the modal's whole height, leaving `sheet` (which has
  // only maxHeight, no flex and no height) to size itself from its content. A
  // child with `flex: 1` inside a content-sized parent resolves to ZERO height,
  // so the ScrollView — and every one of the eight menu sections in it —
  // measured 0pt. The data was always fine; nothing was ever visible.
  //
  // Now the overlay is an absolute backdrop, `root` gives the sheet somewhere
  // bounded to sit, and `sheet` has a definite height — so this flex:1 resolves
  // against a real viewport and the list scrolls.
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 24,
  },
});
