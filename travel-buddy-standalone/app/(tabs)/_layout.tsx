import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated as RNAnimated, Easing, Platform, View, Text, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import Animated, { useAnimatedStyle, interpolate, useSharedValue, withTiming } from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { Tabs, router, useNavigation, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Activity, Compass, Plus, Film, Users, CircleUserRound } from 'lucide-react-native';
import { brand, TILT_DEG } from '../../src/theme/brand';
import { TicketShape } from '../../src/components/ui/Ticket';
import { useReducedMotionSetting } from '../../src/features/wall/hooks/useReducedMotionSetting';
import { RumaziMark } from '../../src/components/ui/RumaziMark';
import { Avatar } from '../../src/components/ui/Avatar';
import type { OwnProfile } from '../../src/types/models';
import { NotificationBell } from '../../src/components/NotificationBell';
import { avatar, space, type as t } from '../../src/theme/tokens';
import { webName } from '../../src/lib/spokenOnWeb.ts';
import { useIsDesktop } from '../../src/hooks/useBreakpoint';
import { useUnreadCounts } from '../../src/hooks/useMessaging';
import { useGeofenceMonitor } from '../../src/hooks/useGeofenceMonitor'; import { useSenseAutoCheck, senseLocationKey } from '../../src/features/live/useSenseAutoCheck';
import { usePendingTripInvites } from '../../src/hooks/useBackend';
import { getMyProfile, subscribeOwnProfileChanges } from '../../src/services/profile'; import { askUntilRead } from '../../src/lib/askUntilRead';
import { useSession } from '../../src/context/SessionContext';
import { navBarProgress } from '../../src/hooks/useNavBarCollapse';
import { CreateHubSheet } from '../../src/components/create/CreateHubSheet';
import { useLocationContext } from '../../src/context/LocationContext';
import { getDiscoveryCategoryCountsBatch, getDiscoveryPlaces } from '../../src/services/discovery';
import { LocationPermissionPrompt } from '../../src/components/LocationPermissionPrompt'; import { ManualCityPicker } from '../../src/components/ManualCityPicker';
import { floatingTabBarMetrics, COMPACT_TAB_NAMES_BELOW, tabNameScale, FLOATING_TAB_BAR_OFFSET } from '../../src/components/navigation/floatingTabBarGeometry.ts';
import { hasPendingLinkLogin, routeSignedInViewer } from '../../src/lib/postAuthRedirect.ts';
import { isTabPathActive, normalizeTabPath } from '../../src/navigation/tabPath.ts'; import { onlySignIn } from '../../src/navigation/onlySignIn.ts'; import { onceNoPickerIsOpen } from '../../src/lib/media/phonePicker.ts'; import { spokenValue } from '../../src/lib/spokenValue.ts'; import { primaryIdentityText } from '../../src/lib/displayIdentity.ts';

const NAV_ITEMS = [
  { href: '/(tabs)/', label: 'Pulse', icon: Activity, match: ['/(tabs)/', '/(tabs)/trips', '/(tabs)/events'] },
  { href: '/(tabs)/discovery', label: 'Discovery', icon: Compass, match: ['/(tabs)/discovery'] },
  { href: '/(tabs)/media', label: 'Roam', icon: Film, match: ['/(tabs)/media'] },
  { href: '/(tabs)/rab', label: 'Buddies', icon: Users, match: ['/(tabs)/rab'] },
  { href: '/(tabs)/passport', label: 'Passport', icon: null, match: ['/(tabs)/passport'] },
] as const;

const tabPaths = new Set(NAV_ITEMS.flatMap(item => item.match.map(normalizeTabPath)));

type MenuProfile = Pick<OwnProfile, 'id' | 'displayName' | 'username' | 'avatarUrl'>;

function PassportMenuAvatar({ profile, selected, tint }: { profile?: MenuProfile | null; selected: boolean; tint?: string }) {
  if (!profile?.displayName && !profile?.username && !profile?.avatarUrl) {
    return <View testID="passport-menu-avatar"><CircleUserRound size={24} strokeWidth={1.8} color={tint ?? brand.secondary} /></View>;
  }
  return <Avatar key={`${profile?.id ?? 'signed-out'}:${profile?.avatarUrl ?? 'initials'}`}
    uri={profile?.avatarUrl} name={profile && primaryIdentityText(profile)}
    size={avatar.s28} selected={selected} accessibilityLabel="Your profile photo" testID="passport-menu-avatar" />;
}

/** The orange ticket of the logo, behind the icon of the page that is open. It is punched in when the page is chosen. */
function SelectedTicket({ width, height }: { width: number; height: number }) {
  const reduced = useReducedMotionSetting();
  const arrive = useRef(new RNAnimated.Value(0)).current;
  useEffect(() => {
    if (reduced) { arrive.setValue(1); return; }
    const land = RNAnimated.timing(arrive, {
      toValue: 1, duration: 420, easing: Easing.bezier(0.2, 1.5, 0.35, 1),
      useNativeDriver: Platform.OS !== 'web', isInteraction: false,
    });
    land.start();
    return () => land.stop();
  }, [arrive, reduced]);
  return (
    <RNAnimated.View pointerEvents="none" style={[fb.ticket, { width, height, marginLeft: -width / 2, marginTop: -height / 2, transform: [
      { scale: arrive.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }) },
      { rotate: arrive.interpolate({ inputRange: [0, 1], outputRange: ['-12deg', TILT_DEG] }) },
    ] }]}>
      <TicketShape width={width} height={height} />
    </RNAnimated.View>
  );
}

/* ─── Desktop sidebar ──────────────────────────────────────────────────── */
function DesktopSidebar({
  unreadNotifications,
  unreadMessages,
  profile,
}: {
  unreadNotifications: number;
  unreadMessages: number;
  profile: MenuProfile | null;
}) {
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const [hubVisible, setHubVisible] = useState(false);

  return (
    <View style={[ds.sidebar, { paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.lg }]}>
      <View style={ds.brand}>
        <RumaziMark size={34} inverse />
        <Text style={ds.brandName}>Rumazi</Text>
      </View>

      <View style={ds.navLinks}>
        {NAV_ITEMS.map(({ href, label, icon: Icon, match }) => {
          const active = isTabPathActive(pathname, match);
          return (
            <Pressable
              key={href}
              style={[ds.navItem, active && ds.navItemActive]}
              onPress={() => router.push(href as any)}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: active }} aria-current={active ? 'page' : undefined}
            >
              <View style={ds.navIcon}>
                {active && <SelectedTicket width={42} height={30} />}
                <View style={fb.overTicket}>{Icon ? <Icon size={20} strokeWidth={active ? 2.4 : 1.9} color={active ? brand.ink : brand.onInk} /> : <PassportMenuAvatar profile={profile} selected={false} tint={active ? brand.ink : brand.onInk} />}</View>
              </View>
              <Text style={[ds.navLabel, active && ds.navLabelActive]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>

      <View style={{ flex: 1 }} />

      <View style={ds.notifBtn}>
        <NotificationBell tint={brand.onInk} />
        <Text style={ds.navLabel}>Notifications</Text>
      </View>

      <Pressable accessibilityRole="button" style={ds.composeBtn} onPress={() => setHubVisible(true)}>
        <Plus size={18} color={brand.ink} strokeWidth={2.6} />
        <Text style={ds.composeBtnText}>Create</Text>
      </Pressable>

      <CreateHubSheet visible={hubVisible} onClose={() => setHubVisible(false)} />
    </View>
  );
}

/* ─── Floating tab bar ─────────────────────────────────────────────────── */

interface FloatBarProps {
  newHighlights: number;
  pendingTripInvites: number;
  unreadNotifications: number;
  profile?: MenuProfile | null;
}

export function FloatingTabBar({ newHighlights, pendingTripInvites, unreadNotifications, profile }: FloatBarProps) {
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const metrics = floatingTabBarMetrics(fontScale);
  const compactLabels = width < COMPACT_TAB_NAMES_BELOW;

  const isActive = (match: readonly string[]) => isTabPathActive(pathname, match);

  // Animated styles driven by the module-level navBarProgress shared value.
  // Expanded height grows with text size. Collapsed height still leaves a
  // 44pt tab target inside the pill's two-pixel vertical padding.
  const animatedPillStyle = useAnimatedStyle(() => {
    const progress = navBarProgress.value;
    return {
      height:          interpolate(progress, [0, 1], [metrics.height, 48]),
      paddingVertical: interpolate(progress, [0, 1], [5, 1]),
    };
  });

  const animatedLabelStyle = useAnimatedStyle(() => {
    // Labels fade out fast, then their LAYOUT height collapses to 0 so the
    // icon re-centres inside the shorter pill. Without the height collapse the
    // invisible label keeps 13 px of layout and pushes the icon off-centre —
    // that's what caused the clipped/cut-off look at the old 20 px height.
    // Applied to a clip WRAPPER (not the Text itself) — animating height
    // directly on text is unreliable on RN web.
    const progress = navBarProgress.value;
    return {
      opacity: interpolate(progress, [0, 0.4], [1, 0], 'clamp'),
      height:  interpolate(progress, [0, 1], [metrics.labelHeight, 0]),
    };
  });

  // Nav icons shrink uniformly (scale, not scaleY) so they look like miniature
  // icons rather than vertically-squished glyphs. 0.80 keeps them clearly
  // recognisable — 20 px × 0.80 = 16 px rendered.
  const animatedIconStyle = useAnimatedStyle(() => {
    const scale = interpolate(navBarProgress.value, [0, 1], [1, 0.80]);
    return { transform: [{ scale }] };
  });

  // Item inner padding compresses vertically so icon + (collapsed) label fit
  // the 40 px pill: 3 + 20 + 3 + 0 + 3 = 29 px < 36 px inner space.
  const animatedItemInnerStyle = useAnimatedStyle(() => {
    const paddingVertical = interpolate(navBarProgress.value, [0, 1], [4, 2]);
    return { paddingVertical };
  });

  const TAB_HITSLOP = { top: 10, bottom: 10, left: 6, right: 6 };

  // Draws a standard tab item (icon + animated label). Called, not used as an
  // element: a component made in here is a new one on every update of the bar,
  // and a touch that is down at that moment is lost.
  function tabItem({
    href,
    label,
    icon: Icon,
    match,
    badge,
  }: {
    href: string;
    label: string;
    icon: React.ComponentType<{ size: number; color: string; strokeWidth: number }> | null;
    match: readonly string[];
    badge?: number;
  }) {
    const active = isActive(match);
    return (
      <Pressable
        style={fb.item}
        onPress={() => router.push(href as any)}
        hitSlop={TAB_HITSLOP}
        accessibilityRole="button"
        accessibilityLabel={label} accessibilityValue={spokenValue((badge ?? 0) > 0 && `${badge} new`)}
        accessibilityState={{ selected: active }} aria-current={active ? 'page' : undefined}
        {...webName(label, (badge ?? 0) > 0 && `${badge} new`)}
      >
        <Animated.View style={[fb.itemInner, compactLabels && { paddingHorizontal: 0 }, animatedItemInnerStyle]}>
          <Animated.View style={animatedIconStyle}>
            <View style={fb.iconBox}>
              {active && <SelectedTicket width={44} height={31} />}
              <View style={fb.overTicket}>{Icon ? <Icon size={22} strokeWidth={active ? 2.4 : 1.9} color={active ? brand.ink : brand.onInk} /> : <PassportMenuAvatar profile={profile} selected={false} tint={active ? brand.ink : brand.onInk} />}</View>
              {(badge ?? 0) > 0 && (
                <View style={fb.dot}>
                  <Text style={fb.dotText}>{(badge ?? 0) > 9 ? '9+' : String(badge)}</Text>
                </View>
              )}
            </View>
          </Animated.View>
          <Animated.View style={[fb.labelClip, animatedLabelStyle]}>
            <Text numberOfLines={1} ellipsizeMode="tail" adjustsFontSizeToFit minimumFontScale={0.9}
              maxFontSizeMultiplier={tabNameScale(width)}
              style={[fb.label, compactLabels && { fontSize: 9 }, active && fb.labelActive]}>{label}</Text>
          </Animated.View>
        </Animated.View>
      </Pressable>
    );
  }

  return (
    <View
      style={[fb.wrapper, { bottom: insets.bottom + FLOATING_TAB_BAR_OFFSET }]}
      pointerEvents="box-none"
    >
      <Animated.View testID="floating-tab-pill" style={[fb.pill, animatedPillStyle]}>

        {/* Pulse, Discovery */}
        {tabItem({ ...NAV_ITEMS[0], badge: pendingTripInvites })}
        {tabItem({ ...NAV_ITEMS[1], badge: newHighlights })}

        {/* Center: Media */}
        {tabItem({ ...NAV_ITEMS[2] })}

        {/* RAB, Passport */}
        {tabItem({ ...NAV_ITEMS[3] })}
        {tabItem({ ...NAV_ITEMS[4], badge: unreadNotifications })}

      </Animated.View>
    </View>
  );
}

/* ─── Root layout ──────────────────────────────────────────────────────── */

export default function TabLayout() {
  const insets = useSafeAreaInsets();
  // The Wall's tab-bar entry is driven by the same server flag that gates its
  // routes, so the tab cannot appear while /wall would refuse to serve it.
  const isDesktop = useIsDesktop();
  const { messages: unreadMessages, notifications: unreadNotifications, newHighlights, refresh: refreshUnread } = useUnreadCounts();
  const { userId, isAuthed, loading, configured } = useSession();
  const { invites, reload: reloadInvites } = usePendingTripInvites(isAuthed && !loading);
  const pendingTripInvites = invites.length;
  const [menuProfile, setMenuProfile] = useState<MenuProfile | null>(null);
  const [profileRevision, setProfileRevision] = useState(0);
  useEffect(() => subscribeOwnProfileChanges(() => setProfileRevision(revision => revision + 1)), []);
  // Never paint the outgoing account's photo while the next profile loads.
  const visibleMenuProfile = isAuthed && !loading && menuProfile?.id === userId ? menuProfile : null;
  const { resolvedLocation } = useLocationContext();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  const resumingLogin = !loading && isAuthed && !!userId && normalizeTabPath(pathname) === '/' && hasPendingLinkLogin();
  useEffect(() => {
    if (resumingLogin && userId) return routeSignedInViewer(userId, path => router.replace(path as any));
  }, [resumingLogin, userId]);
  const retryProfile = useRef(false);
  useEffect(() => {
    // Keep the Passport refresh without invalidating an in-flight profile
    // read on every unrelated screen transition.
    const enteringPassport = isTabPathActive(pathname, ['/passport']) && !isTabPathActive(pathnameRef.current, ['/passport']);
    if (enteringPassport || retryProfile.current) {
      setProfileRevision(revision => revision + 1);
    }
    pathnameRef.current = pathname;
  }, [pathname]);

  // ── Slide-in animation shared values ──────────────────────────────────
  const slideX = useSharedValue(0);
  const slideOpacity = useSharedValue(1);

  const animatedSlideStyle = useAnimatedStyle(() => ({
    flex: 1,
    transform: [{ translateX: slideX.value }],
    opacity: slideOpacity.value,
  }));

  // ── Inter-tab swipe gesture ────────────────────────────────────────────
  const swipePan = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(30)
        .runOnJS(true)
        .onEnd((e) => {
          // Only act on strongly horizontal swipes
          if (Math.abs(e.translationX) <= Math.abs(e.translationY) * 1.5) return;
          const distOk = Math.abs(e.translationX) > 80;
          const velOk  = Math.abs(e.velocityX) > 300;
          if (!distOk && !velOk) return;

          // Find active tab index
          const p = pathnameRef.current;
          const currentIdx = NAV_ITEMS.findIndex(item => isTabPathActive(p, item.match));
          if (currentIdx < 0) return;

          // Skip when on Roam — Watch feed owns its own horizontal gestures
          if (NAV_ITEMS[currentIdx].label === 'Roam') return;

          // swipe left (translationX < 0) → advance; swipe right → go back
          const delta    = e.translationX < 0 ? 1 : -1;
          const nextIdx  = currentIdx + delta;
          if (nextIdx < 0 || nextIdx >= NAV_ITEMS.length) return;

          const nextHref = NAV_ITEMS[nextIdx].href;

          // Brief slide-in: incoming content enters from ±20 px, fades in
          slideX.value      = -delta * 20;
          slideOpacity.value = 0;
          router.replace(nextHref as any);
          slideX.value       = withTiming(0, { duration: 200 });
          slideOpacity.value = withTiming(1, { duration: 200 });
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  // Prefetch Discovery data when the user is on Pulse or one of its planning screens.
  // Warms the client-side in-memory cache so the Discovery tab paints instantly
  // from cache when the user navigates there. Fires once per city change, after a
  // 300 ms delay so it doesn't compete with the active tab's own data fetches.
  const prefetchCity = resolvedLocation.place.city ?? null;
  useEffect(() => {
    if (!prefetchCity) return;
    const onAdjacentTab = isTabPathActive(pathname, NAV_ITEMS[0].match);
    if (!onAdjacentTab) return;
    const timer = setTimeout(() => {
      // Warm the batch counts endpoint (1 request covers all 7 category tabs)
      getDiscoveryCategoryCountsBatch(prefetchCity, 10).catch(() => {});
      // Warm the For You OSM baseline (populates the client result cache)
      getDiscoveryPlaces(
        prefetchCity, 'for_you',
        { radiusKm: 25, openNow: false, minRating: null },
      ).catch(() => {});
    }, 300);
    return () => clearTimeout(timer);
  }, [pathname, prefetchCity]);

  const navigation = useNavigation(); useEffect(() => {
    if (configured && !loading && !isAuthed) {
      return onceNoPickerIsOpen(() => navigation.dispatch(onlySignIn)); // these tabs go too
    }
  }, [configured, loading, isAuthed, navigation]);

  // Profile-completeness gate for cold-start / session-restore paths.
  // Fires once per authenticated session. When the profile lacks displayName
  // or username (user abandoned onboarding mid-flow), redirect back to finish.
  const profileGateChecked = useRef<string | null>(null);
  useEffect(() => {
    retryProfile.current = false;
    if (!isAuthed || loading || !userId) return;
    let active = true;
    // Refresh on account changes, profile edits and Passport entry.
    // getMyProfile shares any in-flight read with the Passport screen.
    const stop = askUntilRead(() => getMyProfile().then((res) => {
      if (!active) return true;
      if (!res.ok || !res.data || res.data.id !== userId) {
        retryProfile.current = true;
        return false; // asked again by itself, and at once with the next change of page
      }
      const { id, displayName, username, avatarUrl } = res.data;
      setMenuProfile({ id, displayName, username, avatarUrl });
      if (profileGateChecked.current !== userId) {
        profileGateChecked.current = userId;
        if (!displayName || !username) router.replace('/(auth)/onboarding' as any);
      }
      retryProfile.current = false; return true;
    }).catch(() => {
      // Retry on the next route change without interrupting an outstanding read.
      if (active) retryProfile.current = true; return false;
    })); return () => { active = false; stop(); };
  }, [isAuthed, loading, userId, profileRevision]);

  useGeofenceMonitor(); useSenseAutoCheck({ enabled: isAuthed && !loading, locationKey: senseLocationKey(resolvedLocation) }); // TM-live COMP-F11: nothing else ever asks Compass Sense to look

  useEffect(() => {
    if (loading || !isAuthed) return;
    const timer = setInterval(reloadInvites, 60_000);
    return () => clearInterval(timer);
  }, [isAuthed, loading, reloadInvites]);

  const tabs = (
    <Tabs
      screenOptions={{
        headerShown: false,
        // Visited tabs stay mounted and go on drawing. Frozen ones made the whole app hang: see hiddenPages.test.ts.
        freezeOnBlur: false,
        tabBarShowLabel: false,
        tabBarStyle: isDesktop
          ? { display: 'none' }
          : { display: 'none' },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Pulse' }} />
      <Tabs.Screen
        name="discovery"
        options={{ title: 'Discovery' }}
        listeners={{ focus: refreshUnread }}
      />
      <Tabs.Screen
        name="media"
        options={{ title: 'Roam' }}
      />
      <Tabs.Screen name="rab" options={{ title: 'Rent a Buddy' }} />
      <Tabs.Screen name="events" options={{ title: 'Events', href: null }} />
      <Tabs.Screen
        name="trips"
        options={{ title: 'Trips', href: null }}
        listeners={{
          focus: () => {
            void reloadInvites();
          },
        }}
      />
      <Tabs.Screen
        name="messages"
        options={{ href: null, title: 'Telegraph' }}
      />
      <Tabs.Screen
        name="passport"
        options={{ title: 'Passport' }}
        listeners={{ focus: refreshUnread, tabPress: refreshUnread }}
      />
      <Tabs.Screen name="ai" options={{ href: null, title: 'AI' }} />
      <Tabs.Screen name="wall" options={{ href: null, title: 'Wall' }} />
    </Tabs>
  );

  if (isDesktop) {
    return (
      <View style={ds.desktopShell}>
        <DesktopSidebar
          unreadNotifications={unreadNotifications}
          unreadMessages={unreadMessages}
          profile={visibleMenuProfile}
        />
        <View style={ds.desktopContent}>{tabs}</View>
      </View>
    );
  }

  return (
    <GestureDetector gesture={swipePan}>
      <View style={{ flex: 1 }}>
        <Animated.View style={animatedSlideStyle}>
          {tabs}
        </Animated.View>
        <FloatingTabBar
          newHighlights={newHighlights}
          pendingTripInvites={pendingTripInvites}
          unreadNotifications={unreadNotifications}
          profile={visibleMenuProfile}
        />
        {!resumingLogin && tabPaths.has(normalizeTabPath(pathname)) && (
          <LocationPermissionPrompt />
        )}
        {!isTabPathActive(pathname, ['/', '/discovery']) && <ManualCityPicker />}{/* it offers a city, and only these two pages draw their own choice */}
      </View>
    </GestureDetector>
  );
}

/* ─── Floating bar styles ──────────────────────────────────────────────── */

const fb = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    paddingHorizontal: 14,
    alignItems: 'center',
    zIndex: 100,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    maxWidth: 460,
    backgroundColor: brand.ink,
    paddingHorizontal: 8,
    borderRadius: 32,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: brand.inkLine,
    shadowColor: brand.ink,
    shadowOpacity: 0.32,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 10 },
    elevation: 12,
  },
  item: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemInner: {
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 2,
    paddingVertical: 7,
    minWidth: 0,
    width: '100%',
  },
  iconBox: { width: 44, height: 29, alignItems: 'center', justifyContent: 'center' },
  ticket: { position: 'absolute', left: '50%', top: '50%', zIndex: 0 },
  overTicket: { zIndex: 1 },
  labelClip: {
    // Carries the scaled line height → 0 + opacity; clips the static Text
    // inside. Web-safe: RN web handles height animation on Views reliably.
    overflow: 'hidden',
    alignItems: 'center',
    width: '100%',
    minWidth: 0,
  },
  label: {
    fontSize: 11,
    lineHeight: 13, // matches labelClip's full animated height
    fontWeight: '600',
    color: brand.onInk,
    letterSpacing: -0.1,
    width: '100%',
    textAlign: 'center',
  },
  labelActive: {
    color: brand.paper,
    fontWeight: '700',
  },
  dot: {
    position: 'absolute',
    top: -3,
    right: 1,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: brand.paper,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
    borderWidth: 1.5,
    borderColor: brand.ink,
  },
  dotText: {
    color: brand.ink,
    fontSize: 9,
    fontWeight: '800',
    lineHeight: 11,
  },
});

/* ─── Desktop styles ───────────────────────────────────────────────────── */

const SIDEBAR_WIDTH = 220;

const ds = StyleSheet.create({
  desktopShell: { flex: 1, flexDirection: 'row', justifyContent: 'center', backgroundColor: brand.paper },
  desktopContent: { flex: 1, maxWidth: 720 },
  sidebar: {
    width: SIDEBAR_WIDTH,
    backgroundColor: brand.ink,
    paddingHorizontal: space.lg,
    gap: space.xl,
  },
  brand: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  brandName: { ...t.title, fontSize: 25, lineHeight: 30, fontWeight: '900', color: brand.paper, letterSpacing: -1.3 },
  navLinks: { gap: space.xs },
  navItem: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    minHeight: 48, borderRadius: 24,
  },
  navItemActive: {},
  navIcon: { width: 44, height: 32, alignItems: 'center', justifyContent: 'center' },
  navLabel: { ...t.body, color: brand.onInk, fontWeight: '600', letterSpacing: -0.2, flex: 1 },
  navLabelActive: { color: brand.paper, fontWeight: '800' },
  notifBtn: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingVertical: space.md,
  },
  composeBtn: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: brand.orange, borderRadius: 28,
    paddingVertical: space.md, paddingHorizontal: space.lg,
    justifyContent: 'center',
  },
  composeBtnText: { ...t.bodyStrong, color: brand.ink, fontWeight: '800', letterSpacing: -0.3 },
});
