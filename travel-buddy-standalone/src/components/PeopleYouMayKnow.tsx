import React, { useEffect, useState, useCallback, useRef, useSyncExternalStore } from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  ActivityIndicator,
  StyleSheet,
  Animated,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';
import { UserPlus, UserCheck, X, User, Users, PlaneTakeoff, Sparkles, RefreshCw } from 'lucide-react-native';
import {
  getSuggestedTravelers,
  getFollowStatus,
  followUser,
  clearSuggestionsSeen,
  type TravelerSearchResult,
} from '../services/follows.ts';
import { useSession } from '../context/SessionContext.tsx';
import { color, space, radius, type as t, avatar } from '../theme/tokens.ts';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts';
import { AvatarImage } from './ui/DisplayMediaImage.tsx';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';
import { resolveSuggestedTravelersDismissedKey } from '../services/suggestedTravelersDismissal.ts';

import { usePeopleSearchActivity } from '../hooks/usePeopleSearchActivity.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';

const FOLLOWING_THRESHOLD = 10;
const STRIP_LIMIT = 5;
const DISMISSED_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const UNDO_TIMEOUT_MS = 4000;

interface DismissedEntry {
  id: string;
  dismissedAt: number;
}

async function loadDismissed(key: string | null): Promise<Map<string, number>> {
  try {
    if (key === null) return new Map(); // no account resolvable — treat as nothing dismissed

    const raw = await AsyncStorage.getItem(key);
    if (!raw) return new Map();

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      await AsyncStorage.removeItem(key);
      return new Map();
    }

    if (!Array.isArray(parsed)) {
      await AsyncStorage.removeItem(key);
      return new Map();
    }

    const now = Date.now();
    let migrated = false;

    const entries: DismissedEntry[] = parsed.map((item) => {
      if (typeof item === 'string') {
        migrated = true;
        return { id: item, dismissedAt: now };
      }
      if (item && typeof item === 'object' && typeof (item as DismissedEntry).id === 'string' && typeof (item as DismissedEntry).dismissedAt === 'number') {
        return item as DismissedEntry;
      }
      migrated = true;
      return { id: String((item as { id?: unknown })?.id ?? ''), dismissedAt: now };
    }).filter((e) => e.id.length > 0);

    const active = entries.filter((e) => now - e.dismissedAt < DISMISSED_TTL_MS);

    if (migrated || active.length < entries.length) {
      await AsyncStorage.setItem(key, JSON.stringify(active));
    }

    return new Map(active.map((e) => [e.id, e.dismissedAt]));
  } catch {
    return new Map();
  }
}

async function saveDismissed(key: string | null, map: Map<string, number>): Promise<void> {
  try {
    if (key === null) return; // no account resolvable — skip the write
    const entries: DismissedEntry[] = [...map.entries()].map(([id, dismissedAt]) => ({
      id,
      dismissedAt,
    }));
    await AsyncStorage.setItem(key, JSON.stringify(entries));
  } catch {
    // silently ignore storage errors
  }
}

function signalIcon(signal: string) {
  const lower = signal.toLowerCase();
  if (lower.includes('follow')) return <User size={9} color={color.signal} />;
  if (lower.includes('mutual')) return <Users size={9} color={color.signal} />;
  if (lower.includes('style') || lower.includes('interest')) return <Sparkles size={9} color={color.signal} />;
  return <PlaneTakeoff size={9} color={color.signal} />;
}

function CardReasonLines({ reason }: { reason: string }) {
  const parts = reason.split(' · ');
  return (
    <View style={styles.cardReasonMulti}>
      {parts.map((part, i) => (
        <View key={i} style={styles.cardReasonRow}>
          {signalIcon(part)}
          <Text style={styles.cardReasonText} numberOfLines={1}>{part}</Text>
        </View>
      ))}
    </View>
  );
}

interface CardProps {
  user: TravelerSearchResult;
  verify: (userId: string) => Promise<TravelerSearchResult | null>;
  onFollowed: (userId: string) => void;
  onDismiss: (userId: string) => void;
}

function SuggestionCard({ user, verify, onFollowed, onDismiss }: CardProps) {
  const [following, setFollowing] = useState(user.isFollowing);
  const [toggling, setToggling] = useState(false);
  const opacity = useRef(new Animated.Value(1)).current;
  const scale = useRef(new Animated.Value(1)).current;
  const width = useRef(new Animated.Value(120)).current;
  const marginRight = useRef(new Animated.Value(0)).current;

  async function handleFollow() {
    if (toggling || following) return;
    setToggling(true);
    if (!await verify(user.id)) { setToggling(false); return; }
    setFollowing(true);
    const res = await followUser(user.id);
    if (res.ok) {
      animateOut(() => onFollowed(user.id));
    } else {
      setFollowing(false);
    }
    setToggling(false);
  }

  function animateOut(onDone: () => void) {
    Animated.parallel([
      Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: false }),
      Animated.timing(scale, { toValue: 0.85, duration: 200, useNativeDriver: false }),
      Animated.sequence([
        Animated.delay(150),
        Animated.timing(width, { toValue: 0, duration: 180, useNativeDriver: false }),
        Animated.timing(marginRight, { toValue: -12, duration: 0, useNativeDriver: false }),
      ]),
    ]).start(() => onDone());
  }

  function handleDismiss() {
    animateOut(() => onDismiss(user.id));
  }

  async function handlePress() {
    const visible = await verify(user.id);
    if (visible?.username) router.push(`/u/${visible.username}` as any);
  }

  const displayName = primaryIdentityText({ displayName: user.displayName, username: user.username });
  const handle = secondaryIdentityText({ displayName: user.displayName, username: user.username });
  const reason = user.reason ?? null;

  return (
    <Animated.View style={{ opacity, transform: [{ scale }], width, marginRight, overflow: 'hidden' }}>
      <Pressable style={styles.card} onPress={handlePress} accessibilityRole="button" accessibilityLabel={`View ${displayName}`}>
        <Pressable
          accessibilityRole="button" accessibilityLabel={`Dismiss suggestion for ${displayName}`}
          style={styles.dismissBtn}
          onPress={handleDismiss}
          hitSlop={8}
        >
          <X size={11} color={color.mute} />
        </Pressable>
        <AvatarImage
          uri={user.avatarUrl}
          user={{ displayName: user.displayName, username: user.username }}
          size={44}
          style={styles.avatar}
        />
        <View style={styles.cardNameRow}>
          <Text style={styles.cardName} numberOfLines={1}>{displayName}</Text>
          {user.verified ? <VerifiedStamp size="sm" /> : null}
        </View>
        {handle ? <Text style={styles.cardHandle} numberOfLines={1}>{handle}</Text> : null}
        {reason ? <CardReasonLines reason={reason} /> : null}
        <Pressable
          accessibilityRole="button" accessibilityLabel={`Follow ${displayName}`}
          style={[styles.followBtn, following && styles.followingBtn]}
          onPress={handleFollow}
          disabled={toggling || following}
        >
          {toggling ? (
            <ActivityIndicator size="small" color={following ? color.mute : color.onInk} />
          ) : following ? (
            <>
              <UserCheck size={11} color={color.mute} />
              <Text style={styles.followingText}>Following</Text>
            </>
          ) : (
            <>
              <UserPlus size={11} color={color.onInk} />
              <Text style={styles.followText}>Follow</Text>
            </>
          )}
        </Pressable>
      </Pressable>
    </Animated.View>
  );
}

interface UndoToastProps {
  visible: boolean;
  onUndo: () => void;
}

function UndoToast({ visible, onUndo }: UndoToastProps) {
  const translateY = useRef(new Animated.Value(20)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const prevVisible = useRef(false);

  useEffect(() => {
    if (visible && !prevVisible.current) {
      Animated.parallel([
        Animated.timing(translateY, { toValue: 0, duration: 200, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }),
      ]).start();
    } else if (!visible && prevVisible.current) {
      Animated.parallel([
        Animated.timing(translateY, { toValue: 20, duration: 180, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0, duration: 180, useNativeDriver: true }),
      ]).start();
    }
    prevVisible.current = visible;
  }, [visible, translateY, opacity]);

  return (
    <Animated.View
      style={[styles.toast, { opacity, transform: [{ translateY }] }]}
      pointerEvents={visible ? 'auto' : 'none'}
    >
      <Text style={styles.toastLabel}>Suggestion removed</Text>
      <Pressable onPress={onUndo} hitSlop={8}>
        <Text style={styles.toastUndo}>Undo</Text>
      </Pressable>
    </Animated.View>
  );
}

interface PeopleYouMayKnowProps {
  refreshKey?: number;
}

export function PeopleYouMayKnow({ refreshKey }: PeopleYouMayKnowProps = {}) {
  const { userId, isAuthed } = useSession();
  const scopeKey = useSyncExternalStore(onDiscoveryScopeChange, () => {
    const scope = currentDiscoveryScope();
    return `${scope.viewer}:${scope.epoch}`;
  });
  if (!isAuthed || !userId) return null;
  return <TravelerStrip key={`${userId}:${scopeKey}`} userId={userId} refreshKey={refreshKey} />;
}

function TravelerStrip({ userId, refreshKey }: PeopleYouMayKnowProps & { userId: string }) {
  const activity = usePeopleSearchActivity(true);
  const scope = useRef(currentDiscoveryScope()).current;
  const [rows, setRows] = useState<TravelerSearchResult[]>([]);
  const [verified, setVerified] = useState(-1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [hasHadSuggestions, setHasHadSuggestions] = useState(false);
  const [dismissed, setDismissed] = useState<Map<string, number>>(new Map());
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const storageKey = useRef<string | null>(null);
  const dismissedRef = useRef(dismissed);
  const served = useRef<string[] | undefined>(undefined);
  const sequence = useRef(0);
  const lastRefresh = useRef(refreshKey);
  const followingCount = useRef<number | null>(null);
  const view = useRef(activity);
  view.current = activity;
  const isCurrent = useCallback((generation: number) =>
    view.current.isCurrent(generation) && isCurrentDiscoveryScope(scope), [scope]);

  const load = useCallback(async (fresh: boolean) => {
    const generation = view.current.generation;
    if (!isCurrent(generation)) return;
    const request = ++sequence.current;
    const ids = fresh ? undefined : served.current;
    setLoading(true);
    setVerified(-1);
    if (!ids) {
      const [status, key] = await Promise.all([getFollowStatus(userId), resolveSuggestedTravelersDismissedKey(AsyncStorage)]);
      const saved = await loadDismissed(key);
      if (request !== sequence.current || !isCurrent(generation)) return;
      storageKey.current = key;
      dismissedRef.current = saved;
      setDismissed(saved);
      if (status.ok && status.data) followingCount.current = status.data.followingCount;
    }
    if (followingCount.current !== null && followingCount.current >= FOLLOWING_THRESHOLD) { setLoading(false); return; }
    const response = ids ? await getSuggestedTravelers(STRIP_LIMIT, ids) : await getSuggestedTravelers(STRIP_LIMIT);
    if (request !== sequence.current || !isCurrent(generation)) return;
    setLoading(false);
    if (!response.ok || !response.data) return;
    const eligible = new Map(response.data.map(row => [row.id, row]));
    const currentRows = ids ? ids.flatMap(id => eligible.get(id) ?? []) : response.data.slice(0, STRIP_LIMIT);
    served.current = currentRows.map(row => row.id);
    setRows(currentRows);
    setVerified(generation);
    if (currentRows.some(person => !dismissedRef.current.has(person.id))) setHasHadSuggestions(true);
  }, [userId, isCurrent]);

  useEffect(() => {
    const fresh = lastRefresh.current !== refreshKey;
    lastRefresh.current = refreshKey;
    if (activity.available) void load(fresh);
    return () => { sequence.current++; };
  }, [load, refreshKey, activity.available, activity.generation]);

  const verify = async (id: string) => {
    const request = sequence.current;
    if (!isCurrent(verified) || !served.current?.includes(id)) return null;
    const response = await getSuggestedTravelers(1, [id]);
    if (request !== sequence.current || !isCurrent(verified) || !served.current?.includes(id)) return null;
    const row = response.ok ? response.data?.find(person => person.id === id) : null;
    if (!row) {
      setRows(previous => previous.filter(person => person.id !== id));
      if (response.ok) served.current = served.current.filter(personId => personId !== id);
    }
    return row ?? null;
  };

  const handleRefresh = async () => {
    if (refreshing || loading) return;
    const generation = view.current.generation;
    if (!isCurrent(generation)) return;
    setRefreshing(true);
    try {
      if (timer.current) clearTimeout(timer.current);
      pendingRef.current = null;
      setPending(null);
      if (storageKey.current) await AsyncStorage.removeItem(storageKey.current);
      if (!isCurrent(generation)) return;
      await clearSuggestionsSeen();
      if (isCurrent(generation)) await load(true);
    } finally { setRefreshing(false); }
  };

  function persistDismissal(id: string) {
    const next = new Map(dismissedRef.current);
    next.set(id, Date.now());
    dismissedRef.current = next;
    void saveDismissed(storageKey.current, next);
    return next;
  }
  const handleFollowed = (id: string) => {
    if (!isCurrent(verified)) return;
    served.current = served.current?.filter(personId => personId !== id);
    setRows(previous => previous.filter(person => person.id !== id));
    if (followingCount.current !== null) followingCount.current++;
  };
  const handleDismiss = (id: string) => {
    if (!isCurrent(verified) || !served.current?.includes(id)) return;
    if (pendingRef.current) setDismissed(persistDismissal(pendingRef.current));
    if (timer.current) clearTimeout(timer.current);
    pendingRef.current = id;
    setPending(id);
    timer.current = setTimeout(() => {
      setDismissed(persistDismissal(id));
      pendingRef.current = null;
      setPending(null);
    }, UNDO_TIMEOUT_MS);
  };
  const handleUndo = () => {
    if (!isCurrent(verified)) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pendingRef.current = null;
    setPending(null);
    void load(false);
  };
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    if (pendingRef.current) persistDismissal(pendingRef.current);
  }, []);

  if (!activity.available || verified !== activity.generation) return null;
  if (followingCount.current !== null && followingCount.current >= FOLLOWING_THRESHOLD) return null;
  const suggestions = rows.filter(row => row.id !== pending && !dismissed.has(row.id));
  const toastVisible = pending !== null;
  if (suggestions.length === 0 && !toastVisible && !hasHadSuggestions) return null;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>People you may know</Text>
        <View style={styles.headerActions}>
          <Pressable
            onPress={handleRefresh}
            hitSlop={8}
            disabled={refreshing || loading}
            style={styles.refreshBtn}
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={color.signal} />
            ) : (
              <RefreshCw size={15} color={color.signal} />
            )}
          </Pressable>
          <Pressable onPress={() => router.push('/(tabs)/discovery' as any)}>
            <Text style={styles.seeAll}>See all</Text>
          </Pressable>
        </View>
      </View>
      {suggestions.length === 0 && !toastVisible ? (
        <View style={styles.emptyState}>
          <Text style={styles.emptyText}>You've seen everyone for now</Text>
          <Pressable
            style={[styles.newFacesBtn, (refreshing || loading) && styles.newFacesBtnDisabled]}
            onPress={handleRefresh}
            disabled={refreshing || loading}
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={color.onInk} />
            ) : (
              <>
                <Sparkles size={13} color={color.onInk} />
                <Text style={styles.newFacesBtnText}>See new faces</Text>
              </>
            )}
          </Pressable>
        </View>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.strip}
        >
          {suggestions.map((user) => (
            <SuggestionCard
              key={user.id}
              user={user}
              verify={verify}
              onFollowed={handleFollowed}
              onDismiss={handleDismiss}
            />
          ))}
        </ScrollView>
      )}
      <UndoToast visible={toastVisible} onUndo={handleUndo} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: space.xl,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    marginBottom: space.md,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  refreshBtn: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    ...t.title,
    color: color.ink,
    fontSize: 17,
  },
  seeAll: {
    ...t.small,
    color: color.signal,
    fontWeight: '700',
  },
  strip: {
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
  },
  card: {
    width: 120,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    alignItems: 'center',
    gap: 5,
  },
  dismissBtn: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  avatar: {
    width: avatar.s52, height: avatar.s52,
    borderRadius: avatar.s52 / 2,
    backgroundColor: color.haze,
    marginBottom: 2,
  },
  avatarEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F0EDE8',
  },
  cardNameRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 2,
  },
  cardName: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 12,
    textAlign: 'center',
    flexShrink: 1,
  },
  cardHandle: {
    fontFamily: 'Courier',
    fontSize: 10,
    color: color.mute,
    textAlign: 'center',
    width: '100%',
  },
  cardReason: {
    ...t.small,
    fontSize: 10,
    color: color.signal,
    textAlign: 'center',
    width: '100%',
  },
  cardReasonMulti: {
    width: '100%',
    gap: 3,
  },
  cardReasonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  cardReasonText: {
    ...t.small,
    fontSize: 10,
    color: color.signal,
    flexShrink: 1,
  },
  followBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    backgroundColor: color.signal,
    paddingHorizontal: space.sm,
    paddingVertical: 5,
    borderRadius: radius.pill,
    width: '100%',
    marginTop: 2,
  },
  followingBtn: {
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
  },
  followText: {
    ...t.bodyStrong,
    color: color.onInk,
    fontSize: 11,
  },
  followingText: {
    ...t.bodyStrong,
    color: color.mute,
    fontSize: 11,
  },
  emptyState: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: space.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    gap: space.md,
  },
  emptyText: {
    ...t.body,
    color: color.mute,
    fontSize: 13,
    flex: 1,
  },
  newFacesBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: color.signal,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    borderRadius: radius.pill,
    minWidth: 44,
    justifyContent: 'center',
  },
  newFacesBtnDisabled: {
    opacity: 0.5,
  },
  newFacesBtnText: {
    ...t.bodyStrong,
    color: color.onInk,
    fontSize: 13,
  },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: space.lg,
    marginTop: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    backgroundColor: color.ink,
    borderRadius: radius.md,
  },
  toastLabel: {
    ...t.body,
    color: color.onInk,
    fontSize: 13,
  },
  toastUndo: {
    ...t.bodyStrong,
    color: color.signal,
    fontSize: 13,
  },
});
