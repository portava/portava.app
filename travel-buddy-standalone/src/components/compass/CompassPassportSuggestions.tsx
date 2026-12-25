/**
 * CompassPassportSuggestions — "Suggested for You" section on the Passport tab.
 *
 * Owner-only (the Passport tab is always the signed-in user's own passport).
 * Fetches from GET /api/compass/recommendations?surface=passport and renders a
 * horizontal card strip of personalised traveler, event, and place suggestions.
 *
 * Self-hides when:
 *   - Compass is disabled (endpoint returns empty list)
 *   - No items returned
 *   - Network / auth error
 */
import { HideCardMenu } from './HideCardMenu.tsx';
import { fromCompass, leaveHidden, useHiddenChoices } from '../../services/hiddenChoices.ts';
import { compassPlaceId, compassPlaceRoute, unambiguousCompassItems } from '../../hooks/compass/useCompassCards.ts';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native';
import { router } from 'expo-router';
import { Sparkles, UserPlus, UserCheck, MapPin, Calendar } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { fetchCompassRecommendations, type CompassRecommendation } from '../../services/compass.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { useMediaSurfaceActivity } from '../../hooks/useMediaSurfaceActivity.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { captureObservedOwnerSnapshot } from '../../services/observedOwnerSnapshot.ts';
import type { OwnedApiContext } from '../../services/ownedApiRequest.ts';
import { getFollowStatus, followUser, confirmedFollowStatus } from '../../services/follows.ts';
import { resolveCompassTitle, formatCompassSubtitle } from '../../utils/compassFormat.ts'; import { codeText, tr } from '../../i18n/index.ts';

type FollowState = 'none' | 'following' | 'requested' | 'friends' | 'loading' | 'readFailed' | 'writeFailed';

// ── Action label + icon per type (base — follow state overrides for travelers) ─

const EVENT_META  = { label: tr('compass.view'),    icon: <Calendar size={10} color={color.onInk} />,   bg: color.signal };
const PLACE_META  = { label: tr('compass.explore'), icon: <MapPin size={10} color={color.onInk} />,     bg: color.deep };
const DEFAULT_META = { label: tr('compass.view'),   icon: <Sparkles size={10} color={color.onInk} />,   bg: color.signal };

function getMeta(type: string) {
  if (type === 'event')                     return EVENT_META;
  if (type === 'place')                     return PLACE_META;
  return DEFAULT_META;
}

function travelerMeta(state: FollowState): { label: string; icon: React.ReactNode; bg: string } {
  if (state === 'readFailed' || state === 'writeFailed') return { label: tr('common.retry'), icon: null, bg: color.ink };
  if (state === 'friends') return { label: tr('common.friends'), icon: <UserCheck size={10} color={color.onInk} />, bg: color.success };
  if (state === 'following') return { label: tr('common.following'), icon: <UserCheck size={10} color={color.onInk} />, bg: color.success };
  if (state === 'requested') return { label: tr('compass.requested'), icon: <UserCheck size={10} color={color.onInk} />, bg: color.mute };
  if (state === 'loading')   return { label: '…',         icon: <ActivityIndicator size="small" color={color.onInk} />, bg: color.ink };
  return { label: tr('common.follow'), icon: <UserPlus size={10} color={color.onInk} />, bg: color.ink };
}

// ── Loading skeleton ──────────────────────────────────────────────────────────

function Skeleton() {
  return (
    <View style={[s.card, s.skeletonCard]}>
      <View style={[s.skel, { width: 44, height: 8, marginBottom: 8 }]} />
      <View style={[s.skel, { width: 100, height: 12, marginBottom: 6 }]} />
      <View style={[s.skel, { width: 80, height: 9, marginBottom: 10 }]} />
      <View style={[s.skel, { width: 64, height: 26, borderRadius: radius.sm }]} />
    </View>
  );
}

// ── Individual suggestion card ────────────────────────────────────────────────

type PassportRequest = Required<OwnedApiContext>;
const isPerson = (item: CompassRecommendation) => item.type === 'traveler' || item.type === 'user';

function SuggestionCard({ item, request }: { item: CompassRecommendation; request: PassportRequest }) {
  const isTraveler = isPerson(item);
  const [followState, setFollowState] = useState<FollowState>(isTraveler ? 'loading' : 'none');
  const busy = useRef(false);
  const title = resolveCompassTitle(item);
  const meta = isTraveler ? travelerMeta(followState) : getMeta(item.type);

  const checkStatus = useCallback(async () => {
    if (!request.isCurrent() || busy.current) return;
    busy.current = true;
    setFollowState('loading');
    try {
      const result = await getFollowStatus(item.id, request).catch(() => null);
      if (!request.isCurrent()) return;
      const status = result?.ok ? result.data : null;
      setFollowState(status?.userId === item.id && typeof status.isFollowing === 'boolean'
        ? status.isFollowing ? 'following' : 'none'
        : 'readFailed');
    } finally {
      busy.current = false;
    }
  }, [item.id, request]);

  useEffect(() => {
    if (isTraveler) void checkStatus();
  }, [isTraveler, checkStatus]);

  async function handlePress() {
    if (!request.isCurrent() || busy.current || followState === 'loading') return;
    if (item.type === 'event') {
      router.push(`/event/${encodeURIComponent(item.id)}` as any);
    } else if (item.type === 'place') {
      router.push(compassPlaceRoute(item) as any);
    } else if (isTraveler) {
      if (followState === 'readFailed') return checkStatus();
      if (followState === 'following' || followState === 'requested' || followState === 'friends') {
        const handle = item.data?.handle ?? item.data?.username;
        if (typeof handle === 'string' && handle) router.push(`/u/${encodeURIComponent(handle)}` as any);
        else router.push('/(tabs)/discovery' as any);
        return;
      }

      busy.current = true;
      setFollowState('loading');
      try {
        const result = await followUser(item.id, request).catch(() => null);
        if (!request.isCurrent()) return;
        const status = confirmedFollowStatus(item.id, result);
        setFollowState(status === 'outgoing_pending' ? 'requested' : status ?? 'writeFailed');
      } finally {
        busy.current = false;
      }
    }
  }

  return (
    <View style={s.card}>
      <View style={s.typeRow}>
        <View style={[s.typeChip, { backgroundColor: meta.bg + '20' }]}>
          <Text style={[s.typeText, { color: meta.bg }]}>{codeText(item.type)}</Text>
        </View>
        <View style={{ flex: 1 }} />
        <HideCardMenu card={fromCompass(item)} label={tr('compass.hideOrMuteFrom', { name: title })} />
      </View>
      <Text style={s.cardTitle} numberOfLines={2}>{title}</Text>
      {(() => {
        const subtitle = formatCompassSubtitle(item);
        return subtitle ? (
          <View style={s.cityRow}>
            <MapPin size={9} color={color.faint} />
            <Text style={s.cityText} numberOfLines={1}>{subtitle}</Text>
          </View>
        ) : null;
      })()}
      <View style={s.reasonPill}>
        <Sparkles size={8} color={color.signal} />
        <Text style={s.reasonText} numberOfLines={2}>{item.reason}</Text>
      </View>
      {(followState === 'readFailed' || followState === 'writeFailed') && (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.cityText}>
          {followState === 'readFailed' ? tr('compass.couldntLoadFollowStatus') : tr('compass.couldntConfirmFollow')}
        </Text>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tr('compass.actionOn', { action: followState === 'loading' ? tr('compass.checking') : meta.label, title })}
        accessibilityState={{ disabled: followState === 'loading', busy: followState === 'loading' }}
        style={[s.actionBtn, { backgroundColor: meta.bg }]}
        onPress={handlePress}
        disabled={followState === 'loading'}
      >
        {meta.icon}
        <Text style={s.actionText}>{meta.label}</Text>
      </Pressable>
    </View>
  );
}

// ── Section header ────────────────────────────────────────────────────────────

function Header({ current }: { current: () => boolean }) {
  return (
    <View style={s.header}>
      <Sparkles size={12} color={color.signal} />
      <Text style={s.sectionTitle}>{tr('compass.suggestedForYou')}</Text>
      <Pressable style={s.allBtn} accessibilityRole="button" onPress={() => { if (current()) router.push('/(tabs)/ai'); }} hitSlop={6}>
        <Text style={s.allBtnText}>{tr('compass.askCompass')}</Text>
      </Pressable>
    </View>
  );
}

// ── Public component ──────────────────────────────────────────────────────────

interface CompassPassportSuggestionsProps {
  isOwner: boolean;
  ownerId: string;
}

const LIMIT = 8;

export function CompassPassportSuggestions({ isOwner, ownerId }: CompassPassportSuggestionsProps) {
  const { userId, sessionRevision } = useSession();
  const audience = useInputAccountEpoch();
  const activity = useMediaSurfaceActivity(() => {});
  if (!isOwner || !ownerId || userId !== ownerId || !activity.active) return null;
  return (
    <OwnerSuggestions
      key={JSON.stringify([ownerId, sessionRevision, audience, activity.epoch])}
      ownerId={ownerId}
      isActive={activity.isCurrent}
    />
  );
}

function OwnerSuggestions({ ownerId, isActive }: { ownerId: string; isActive: () => boolean }) {
  'use no memo'; const [owner] = useState(captureObservedOwnerSnapshot);
  const [read, setPage] = useState<{ items: CompassRecommendation[]; request: PassportRequest } | null>(null);
  const hidden = useHiddenChoices();
  const page = read && { ...read, items: leaveHidden(read.items, fromCompass, hidden) };

  useEffect(() => {
    if (!owner?.isCurrent() || owner.ownerId !== ownerId || !isActive()) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent() && isActive();
    // The transport can retire this snapshot on a failed token refresh
    // before the session provider publishes a replacement. Hide the strip then.
    const request: PassportRequest = {
      owner: { ...owner, invalidate() {
        owner.invalidate();
        if (!controller.signal.aborted) setPage({ items: [], request });
      } },
      signal: controller.signal, isCurrent,
    };
    void fetchCompassRecommendations({ surface: 'passport', limit: LIMIT }, request).then(result => {
      if (!isCurrent()) return;
      const raw = result?.ok && result.data?.surface === 'passport' ? result.data.recommendations : null;
      // Apply the server's Passport allowlist before starting any relationship reads.
      const items = Array.isArray(raw) && raw.length <= LIMIT ? unambiguousCompassItems(raw, item => {
        if (item.reason != null && typeof item.reason !== 'string') return false;
        if (item.type === 'place') return compassPlaceId(item) !== null;
        if (!/^[a-zA-Z0-9_-]+$/.test(item.id)) return false;
        return item.type === 'event' || (isPerson(item) && item.id !== ownerId
          && (item.data?.userId == null || item.data.userId === item.id));
      }) : [];
      setPage({ items, request });
    }).catch(() => {
      if (isCurrent()) setPage({ items: [], request });
    });
    return () => controller.abort();
  }, [isActive, owner, ownerId]);

  if (!owner?.isCurrent() || owner.ownerId !== ownerId || !isActive()) return null;
  if (page && (!page.request.isCurrent() || !page.items.length)) return null;

  return (
    <View style={s.container}>
      <Header current={() => owner.isCurrent() && isActive() && (!page || page.request.isCurrent())} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.row}>
        {page ? page.items.map(item => (
          <SuggestionCard key={item.id} item={item} request={page.request} />
        )) : <><Skeleton /><Skeleton /><Skeleton /></>}
      </ScrollView>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  container: {
    marginTop: space.xl,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
  },
  sectionTitle: {
    ...t.stamp,
    color: color.ink,
    fontSize: 12,
    fontWeight: '700' as const,
    letterSpacing: 0.3,
    textTransform: 'uppercase' as const,
    flex: 1,
  },
  allBtn: {
    backgroundColor: color.signal + '15',
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 3,
  },
  allBtnText: {
    ...t.small,
    color: color.signal,
    fontSize: 10,
    fontWeight: '600' as const,
  },
  row: {
    paddingHorizontal: space.lg,
    gap: space.sm,
    paddingEnd: space.xl,
  },
  card: {
    width: 160,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: space.xs,
  },
  skeletonCard: {
    opacity: 0.5,
  },
  skel: {
    backgroundColor: color.haze,
    borderRadius: 4,
  },
  typeRow: {
    flexDirection: 'row',
  },
  typeChip: {
    borderRadius: radius.pill,
    paddingHorizontal: 6,
    paddingVertical: 2, flexShrink: 1,
  },
  typeText: {
    ...t.small,
    fontSize: 9,
    fontWeight: '700' as const,
    textTransform: 'uppercase' as const,
    letterSpacing: 0.4,
  },
  cardTitle: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 13,
    lineHeight: 17,
  },
  cityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  cityText: {
    ...t.small,
    color: color.faint,
    fontSize: 10,
    flex: 1,
  },
  reasonPill: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 3,
    backgroundColor: color.signal + '08',
    borderRadius: radius.sm,
    paddingHorizontal: 5,
    paddingVertical: 4,
  },
  reasonText: {
    ...t.small,
    color: color.signal,
    fontSize: 10,
    fontStyle: 'italic' as const,
    lineHeight: 13,
    flex: 1,
  },
  actionBtn: {
    marginTop: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderRadius: radius.sm,
    paddingVertical: 7,
  },
  actionText: {
    ...t.small,
    color: color.onInk,
    fontWeight: '700' as const,
    fontSize: 11, flexShrink: 1,
  },
});
