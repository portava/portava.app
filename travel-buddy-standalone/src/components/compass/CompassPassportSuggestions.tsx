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
import { ArrowRight, CalendarDays, Compass, MapPin, RotateCcw, UserCheck, UserPlus, UserRound, type LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { fetchCompassRecommendations, type CompassRecommendation } from '../../services/compass.ts';
import { useSession } from '../../context/SessionContext.tsx';
import { useMediaSurfaceActivity } from '../../hooks/useMediaSurfaceActivity.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { captureObservedOwnerSnapshot } from '../../services/observedOwnerSnapshot.ts';
import type { OwnedApiContext } from '../../services/ownedApiRequest.ts';
import { getFollowStatus, followUser, confirmedFollowStatus } from '../../services/follows.ts';
import { resolveCompassTitle, formatCompassSubtitle } from '../../utils/compassFormat.ts';

type FollowState = 'none' | 'following' | 'requested' | 'friends' | 'loading' | 'readFailed' | 'writeFailed';

// ── Action label + icon per type (base — follow state overrides for travelers) ─

interface Meta { label: string; Icon: LucideIcon | null; quiet?: boolean }
const EVENT_META: Meta   = { label: 'View',    Icon: ArrowRight };
const PLACE_META: Meta   = { label: 'Explore', Icon: ArrowRight };
const DEFAULT_META: Meta = { label: 'View',    Icon: ArrowRight };

function getMeta(type: string): Meta {
  if (type === 'event')                     return EVENT_META;
  if (type === 'place')                     return PLACE_META;
  return DEFAULT_META;
}

/** What it is, on the ticket in the corner. */
function kindIcon(type: string): LucideIcon {
  if (type === 'event') return CalendarDays;
  if (type === 'place') return MapPin;
  if (type === 'traveler' || type === 'user') return UserRound;
  return Compass;
}

function travelerMeta(state: FollowState): Meta {
  if (state === 'readFailed' || state === 'writeFailed') return { label: 'Retry', Icon: RotateCcw };
  if (state === 'friends') return { label: 'Friends', Icon: UserCheck, quiet: true };
  if (state === 'following') return { label: 'Following', Icon: UserCheck, quiet: true };
  if (state === 'requested') return { label: 'Requested', Icon: UserCheck, quiet: true };
  if (state === 'loading')   return { label: '…', Icon: null, quiet: true };
  return { label: 'Follow', Icon: UserPlus };
}

// ── Loading skeleton ──────────────────────────────────────────────────────────

function Skeleton() {
  return <ShimmerBox width={CARD} height={270} borderRadius={corner.card} />;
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

  const subtitle = formatCompassSubtitle(item);
  const Kind = kindIcon(item.type);
  return (
    <View style={s.card}>
      <View style={s.typeRow}>
        <View style={s.mark}>
          <View style={StyleSheet.absoluteFill}><TicketShape width={56} height={40} tilted /></View>
          <View style={s.over}><Kind size={21} strokeWidth={2.2} color={brand.ink} /></View>
        </View>
        <Text style={s.kind} numberOfLines={1}>{item.type.replace('_', ' ')}</Text>
        <HideCardMenu card={fromCompass(item)} label={`Hide or mute from ${title}`} tint={brand.paper} />
      </View>
      <Text style={s.cardTitle} numberOfLines={3}>{title}</Text>
      {subtitle ? <Text style={s.cityText} numberOfLines={2}>{subtitle}</Text> : null}
      {item.reason ? <Text style={s.reasonText} numberOfLines={3}>{item.reason}</Text> : null}
      <View style={s.fill} />
      {(followState === 'readFailed' || followState === 'writeFailed') && (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.failed}>
          {followState === 'readFailed' ? 'Couldn’t load follow status.' : 'Couldn’t confirm follow.'}
        </Text>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${followState === 'loading' ? 'Checking' : meta.label} ${title}`}
        accessibilityState={{ disabled: followState === 'loading', busy: followState === 'loading' }}
        style={({ pressed }) => [s.actionBtn, meta.quiet && s.actionQuiet, pressed && s.pressed]}
        onPress={handlePress}
        disabled={followState === 'loading'}
      >
        {meta.Icon ? <meta.Icon size={18} strokeWidth={2.4} color={meta.quiet ? brand.paper : brand.ink} /> : <ActivityIndicator size="small" color={brand.paper} />}
        <Text style={[s.actionText, meta.quiet && s.actionTextQuiet]}>{meta.label}</Text>
      </Pressable>
    </View>
  );
}

// ── Section header ────────────────────────────────────────────────────────────

function Header({ current }: { current: () => boolean }) {
  return (
    <View style={s.header}>
      <Text style={s.sectionTitle} accessibilityRole="header">Suggested for You</Text>
      <Pressable style={({ pressed }) => [s.allBtn, pressed && s.pressed]} accessibilityRole="button" onPress={() => { if (current()) router.push('/(tabs)/ai'); }} hitSlop={6}>
        <Text style={s.allBtnText}>Ask Compass</Text>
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

const CARD = 244;

const s = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  container: { marginTop: 36 },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 20, paddingBottom: 14 },
  sectionTitle: { ...voice.section, color: brand.ink, flexShrink: 1 },
  allBtn: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 18, backgroundColor: brand.soft },
  allBtnText: { ...voice.button, fontSize: 15, color: brand.ink },
  row: { paddingHorizontal: 16, gap: 12 },
  card: { width: CARD, minHeight: 270, padding: 18, borderRadius: corner.card, backgroundColor: brand.ink },
  typeRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 },
  /** An icon alone does not say whether this is a place or an event. */
  kind: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.15, color: brand.onInk, textTransform: 'capitalize' },
  mark: { width: 56, height: 40, alignItems: 'center', justifyContent: 'center' },
  over: { zIndex: 1 },
  cardTitle: { ...voice.card, color: brand.paper },
  cityText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.25, color: brand.paper, marginTop: 4 },
  reasonText: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.onInk, marginTop: 6 },
  failed: { fontSize: 14.5, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.accent, marginTop: 8 },
  fill: { flex: 1, minHeight: 14 },
  actionBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 50, marginTop: 10, borderRadius: 25, paddingHorizontal: 18, backgroundColor: brand.orange },
  actionQuiet: { backgroundColor: brand.inkLine },
  actionText: { ...voice.button, color: brand.ink },
  actionTextQuiet: { color: brand.paper },
});
