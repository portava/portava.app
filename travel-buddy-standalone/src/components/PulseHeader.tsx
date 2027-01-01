import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { CachedImage } from './CachedImage.tsx'; import { avatarImageUri } from '../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import Animated, { useAnimatedStyle, interpolate } from 'react-native-reanimated';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Search, SlidersHorizontal, MapPin, Pencil, MessageCircle, CircleUserRound, Plus } from 'lucide-react-native';
import { color, space, radius, type as t, avatar, dot} from '../theme/tokens.ts';
import { pv } from '../theme/pulseTheme.ts';
import { useUnreadCounts } from '../hooks/useMessaging.ts';
import { NotificationBell } from './NotificationBell.tsx';
import { navBarProgress } from '../hooks/useNavBarCollapse.ts';
import { getMyProfile } from '../services/profile.ts';
import { PulseLiveCarousel } from './PulseLiveCarousel.tsx';
import { CreateHubSheet } from './create/CreateHubSheet.tsx';
import type { CityEvent } from '../types/models.ts'; import { spokenValue } from '../lib/spokenValue.ts';

/**
 * Portava Pulse top bar — approved dark-navy concept.
 *
 * Row 1 (always visible): user avatar → Passport, centered PORTAVA wordmark,
 * and right-side actions: search, Telegraph, notifications, filters.
 * Row 2+3 (collapse on scroll-down, in sync with the floating nav bar):
 * large "Pulse" title + subtitle, then the My City pill and availability pill.
 *
 * All previous actions stay wired: search → onSearch, city pill → onCityPress,
 * availability pill → /availability, messages → Telegraph, filter → onFilter.
 */

// Hero block natural height — must match the real content or heroClip clips early.
// Breakdown:
//   title 34
//   + carousel container (2 marginTop + 79 card + 11 dots-max) = 92
//   + pill row (10 marginTop + 30 pill height) = 40
//   = 166
// The carousel is wrapped in a fixed-height View so this constant stays reliable
// regardless of how many events are live (fallback text fills the same space).
const CAROUSEL_H = 92;
const HERO_H = 34 + CAROUSEL_H + 40;

export function PulseHeader({
  city = 'Cebu',
  cityFull = 'Cebu City',
  availabilityText = 'Open tonight',
  filterCount = 0,
  liveEvents,
  onSearch,
  onFilter,
  onCityPress,
}: {
  city?: string;
  area?: string;
  cityFull?: string;
  availabilityText?: string;
  availabilityTime?: string;
  travelerType?: string;
  openToMeet?: boolean;
  filterCount?: number;
  liveEvents?: CityEvent[];
  onSearch?: () => void;
  onFilter?: () => void;
  onCityPress?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { messages: unreadMessages } = useUnreadCounts();
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [createHubOpen, setCreateHubOpen] = useState(false);

  // Best-effort avatar load — the fallback glyph renders until it arrives.
  useEffect(() => {
    let alive = true;
    getMyProfile().then((res) => {
      if (alive && res.ok && res.data?.avatarUrl) setAvatarUrl(res.data.avatarUrl);
    }).catch(() => { /* keep fallback */ });
    return () => { alive = false; };
  }, []);

  const animatedHero = useAnimatedStyle(() => {
    const p = navBarProgress.value;
    return {
      height: interpolate(p, [0, 1], [HERO_H, 0]),
      marginTop: interpolate(p, [0, 1], [8, 0]),
      opacity: interpolate(p, [0, 0.6], [1, 0], 'clamp'),
    };
  });

  const animatedWrap = useAnimatedStyle(() => ({
    paddingBottom: interpolate(navBarProgress.value, [0, 1], [10, 4]),
  }));

  return (
    <Animated.View style={[styles.wrap, { paddingTop: insets.top + 6 }, animatedWrap]}>
      {/* Top bar: avatar · wordmark · actions */}
      <View style={styles.topRow}>
        <Pressable
          onPress={() => router.push('/(tabs)/passport')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Your profile"
        >
          {avatarImageUri(avatarUrl) ? (
            <CachedImage source={{ uri: avatarImageUri(avatarUrl) ?? undefined }} style={styles.avatar} />
          ) : (
            <View style={[styles.avatar, styles.avatarFallback]}>
              <CircleUserRound size={20} color={pv.textMute} />
            </View>
          )}
        </Pressable>

        <View pointerEvents="none" style={styles.wordmarkWrap}>
          <Text style={styles.wordmark}>RUMAZI</Text>
        </View>

        <View style={{ flex: 1 }} />

        {/* Create hub button */}
        <Pressable
          style={styles.iconBtn}
          onPress={() => setCreateHubOpen(true)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Create"
        >
          <Plus size={17} color={color.ink} />
        </Pressable>

        <Pressable
          style={styles.iconBtn}
          onPress={onSearch ?? (() => router.push('/(tabs)/discovery'))}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Search"
        >
          <Search size={17} color={color.ink} />
        </Pressable>

        <Pressable
          style={styles.iconBtn}
          onPress={() => router.push('/(tabs)/messages')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Telegraph messages" accessibilityValue={spokenValue(unreadMessages > 0 && `${unreadMessages} unread`)}
        >
          <MessageCircle size={17} color={color.ink} />
          {unreadMessages > 0 && (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{unreadMessages > 9 ? '9+' : String(unreadMessages)}</Text>
            </View>
          )}
        </Pressable>

        <View style={styles.bellWrap}>
          <NotificationBell />
        </View>

        <Pressable
          style={styles.iconBtn}
          onPress={onFilter}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Feed filters" accessibilityValue={spokenValue(filterCount > 0 && `${filterCount} on`)}
        >
          <SlidersHorizontal size={17} color={color.ink} />
          {filterCount > 0 && (
            <View style={styles.badge}><Text style={styles.badgeText}>{filterCount}</Text></View>
          )}
        </Pressable>
      </View>

      {/* Hero: Pulse title + subtitle + city/availability pills — collapses */}
      <Animated.View style={[styles.heroClip, animatedHero]}>
        <Text style={styles.heroTitle}>Pulse</Text>
        {/* Fixed-height wrapper keeps HERO_H accurate regardless of event count */}
        <View style={styles.carouselSlot}>
          <PulseLiveCarousel events={liveEvents ?? []} />
        </View>

        <View style={styles.pillRow}>
          <Pressable
            style={styles.pill}
            onPress={onCityPress ?? (() => router.push('/(tabs)/discovery'))}
            accessibilityRole="button"
            accessibilityLabel={`Change city, currently ${cityFull || city}`}
          >
            <MapPin size={12} color={pv.teal} />
            <Text style={styles.pillText} numberOfLines={1}>My City: {city}</Text>
          </Pressable>

          <Pressable
            style={styles.pill}
            onPress={() => router.push('/availability')}
            accessibilityRole="button"
            accessibilityLabel="Edit availability" accessibilityValue={{ text: availabilityText }}
          >
            <View style={styles.liveDot} />
            <Text style={styles.pillText} numberOfLines={1}>{availabilityText}</Text>
            <Pencil size={10} color={pv.textFaint} />
          </Pressable>
        </View>
      </Animated.View>

      {/* Create hub sheet — opened by the Plus button in the top bar */}
      <CreateHubSheet
        visible={createHubOpen}
        onClose={() => setCreateHubOpen(false)}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: pv.navy,
    paddingHorizontal: space.lg,
    // paddingBottom is animated (10 → 4) via animatedWrap
    borderBottomWidth: 1,
    borderBottomColor: pv.navyEdge,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  avatar: {
    width: avatar.s32, height: avatar.s32,
    borderRadius: avatar.s32 / 2,
    borderWidth: 1,
    borderColor: pv.navyEdge,
  },
  avatarFallback: {
    backgroundColor: pv.navySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wordmarkWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  wordmark: {
    fontVariant: ['tabular-nums'],
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    letterSpacing: 3.5,
    color: pv.textMute,
  },
  iconBtn: {
    width: avatar.s34, height: avatar.s34,
    borderRadius: avatar.s34 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F4F7FB',
  },
  bellWrap: {
    width: avatar.s34, height: avatar.s34,
    borderRadius: avatar.s34 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F4F7FB',
  },
  badge: {
    position: 'absolute',
    top: -3,
    right: -3,
    minWidth: 15,
    height: 15,
    borderRadius: 8,
    backgroundColor: pv.coral,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  badgeText: {
    color: '#fff',
    fontSize: 9,
    fontWeight: '700',
    lineHeight: 11,
  },
  heroClip: {
    overflow: 'hidden',
    // height + marginTop animated via animatedHero
  },
  carouselSlot: {
    height: CAROUSEL_H,
    overflow: 'hidden',
    justifyContent: 'flex-start',
  },
  heroTitle: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '800',
    letterSpacing: -0.6,
    color: pv.text,
  },
  heroSub: {
    ...t.small,
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
    color: pv.textMute,
  },
  pillRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 10,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: pv.navySoft,
    borderWidth: 1,
    borderColor: pv.navyEdge,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  pillText: {
    ...t.small,
    fontSize: 11,
    lineHeight: 18,
    color: pv.text,
    fontWeight: '600',
    maxWidth: 150,
  },
  liveDot: {
    width: dot.s7,
    height: dot.s7,
    borderRadius: dot.s7 / 2,
    backgroundColor: pv.teal,
  },
});
