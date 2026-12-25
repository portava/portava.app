import React, { useEffect, useState, useCallback, useRef } from 'react';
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
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { useSession } from '../context/SessionContext.tsx';
import { color, space, radius, type as t, avatar } from '../theme/tokens.ts';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts';
import { AvatarImage } from './ui/DisplayMediaImage.tsx';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../services/discoveryViewerScope.ts';
import { resolveSuggestedTravelersDismissedKey } from '../services/suggestedTravelersDismissal.ts'; import { tr } from '../i18n/index.ts';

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

function signalIcon(signal: string) { // a server code (follows_you, mutuals …), or the English text of an older server
  const lower = signal.toLowerCase();
  if (lower.includes('follow')) return <User size={9} color={color.signal} />;
  if (lower.includes('mutual')) return <Users size={9} color={color.signal} />;
  if (lower.includes('style') || lower.includes('interest')) return <Sparkles size={9} color={color.signal} />;
  return <PlaneTakeoff size={9} color={color.signal} />;
}

function CardReasonLines({ reason, signals }: { reason: string; signals?: string[] }) {
  const parts = reason.split(' · ');
  return (
    <View style={styles.cardReasonMulti}>
      {parts.map((part, i) => (
        <View key={i} style={styles.cardReasonRow}>
          {signalIcon(signals?.[i] ?? part)}
          <Text style={styles.cardReasonText} numberOfLines={1}>{part}</Text>
        </View>
      ))}
    </View>
  );
}

interface CardProps {
  user: TravelerSearchResult;
  onFollowed: (userId: string) => void;
  onDismiss: (userId: string) => void;
}

function SuggestionCard({ user, onFollowed, onDismiss }: CardProps) {
  const [relationship, setRelationship] = useState<'none' | 'following' | 'outgoing_pending' | 'friends'>(
    user.isFollowing ? 'following' : user.friendRequestPending ? 'outgoing_pending' : 'none',
  );
  const connected = relationship !== 'none';
  const action = relationship === 'following' ? tr('common.following') : relationship === 'friends' ? tr('common.friends')
    : relationship === 'outgoing_pending' ? tr('circle.pending') : user.isPrivate ? tr('circle.request') : tr('common.follow');
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const generation = useRef(0);
  React.useLayoutEffect(() => () => { generation.current++; }, []);
  const [toggling, setToggling] = useState(false);
  const opacity = useRef(new Animated.Value(1)).current;
  const scale = useRef(new Animated.Value(1)).current;
  const width = useRef(new Animated.Value(120)).current;
  const marginRight = useRef(new Animated.Value(0)).current;

  async function handleFollow() {
    if (busy.current || connected) return;
    const generationAtPress = generation.current;
    const scope = currentDiscoveryScope();
    const current = () => generationAtPress === generation.current && isCurrentDiscoveryScope(scope);
    busy.current = true;
    setToggling(true);
    setFailed(false);
    const reply = await followUser(user.id).catch(() => null);
    if (!current()) return;
    const data = reply?.ok ? reply.data : null;
    setToggling(false);
    if (data?.userId === user.id && data.following === true && !data.friendRequest) {
      setRelationship('following');
      animateOut(() => onFollowed(user.id));
      return;
    }
    busy.current = false;
    if (data?.userId === user.id && data.friendRequest && data.following === false
        && (data.status === 'outgoing_pending' || data.status === 'friends')) {
      setRelationship(data.status);
    } else {
      setFailed(true);
    }
  }

  function animateOut(onDone: () => void) {
    const attempt = generation.current;
    Animated.parallel([
      Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: false }),
      Animated.timing(scale, { toValue: 0.85, duration: 200, useNativeDriver: false }),
      Animated.sequence([
        Animated.delay(150),
        Animated.timing(width, { toValue: 0, duration: 180, useNativeDriver: false }),
        Animated.timing(marginRight, { toValue: -12, duration: 0, useNativeDriver: false }),
      ]),
    ]).start(() => { if (attempt === generation.current) onDone(); });
  }

  function handleDismiss() {
    if (busy.current) return;
    busy.current = true;
    animateOut(() => onDismiss(user.id));
  }

  function handlePress() {
    if (user.username) router.push(`/u/${user.username}` as any);
  }

  const displayName = primaryIdentityText({ displayName: user.displayName, username: user.username });
  const handle = secondaryIdentityText({ displayName: user.displayName, username: user.username });
  const reason = user.reason ?? null;

  return (
    <Animated.View style={{ opacity, transform: [{ scale }], width, marginEnd: marginRight, overflow: 'hidden' }}>
      <View style={styles.card}>
        <Pressable
          style={styles.dismissBtn}
          accessibilityRole="button"
          accessibilityLabel={tr('circle.dismiss', { displayName })}
          disabled={toggling}
          onPress={handleDismiss}
          hitSlop={8}
        >
          <X size={11} color={color.mute} />
        </Pressable>
        <Pressable style={styles.profile} onPress={handlePress} disabled={!user.username}
          accessibilityRole="button" accessibilityLabel={tr('circle.viewProfile', { displayName })}
          accessibilityHint={reason ?? undefined}>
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
          {reason ? <CardReasonLines reason={reason} signals={user.reasonSignals} /> : null}
        </Pressable>
        <Pressable
          style={[styles.followBtn, connected && styles.followingBtn]}
          accessibilityRole="button"
          accessibilityLabel={tr(relationship === 'following' ? 'circle.following2' : relationship === 'friends' ? 'circle.friendsName' : relationship === 'outgoing_pending' ? 'circle.pendingName' : user.isPrivate ? 'circle.requestName' : 'circle.follow', { displayName })}
          accessibilityState={{ busy: toggling, disabled: toggling || connected }}
          onPress={() => { void handleFollow(); }}
          disabled={toggling || connected}
        >
          {toggling ? (
            <ActivityIndicator size="small" color={connected ? color.mute : color.onInk} />
          ) : connected ? (
            <>
              <UserCheck size={11} color={color.mute} />
              <Text style={styles.followingText}>{action}</Text>
            </>
          ) : (
            <>
              <UserPlus size={11} color={color.onInk} />
              <Text style={styles.followText}>{action}</Text>
            </>
          )}
        </Pressable>
        {failed && <Text accessibilityRole="alert" style={styles.cardName}>{tr('circle.couldNotConfirmTryAgain2')}</Text>}
      </View>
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
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    >
      <Text style={styles.toastLabel}>{tr('circle.suggestionRemoved')}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('circle.undoDismissal')} onPress={onUndo} hitSlop={8}>
        <Text style={styles.toastUndo}>{tr('common.undo')}</Text>
      </Pressable>
    </Animated.View>
  );
}

interface PeopleYouMayKnowProps {
  refreshKey?: number;
}

export function PeopleYouMayKnow({ refreshKey }: PeopleYouMayKnowProps = {}) {
  const { userId, isAuthed } = useSession();
  const scope = usePrivateSurfaceKey();
  // Pending Undo, dismissals, in-flight follows and private rows belong
  // to one audience. Never reuse them across logout or a privacy change.
  if (!isAuthed || !userId) return null;
  return <SuggestionsForViewer key={JSON.stringify([userId, scope])} userId={userId} refreshKey={refreshKey} />;
}

function SuggestionsForViewer({ userId, refreshKey }: PeopleYouMayKnowProps & { userId: string }) {
  const [suggestions, setSuggestions] = useState<TravelerSearchResult[]>([]);
  const [followingCount, setFollowingCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const dismissals = useRef<{ key: string | null; entries: Map<string, number> }>({ key: null, entries: new Map() });

  // Undo state — ref holds live pending data to avoid stale closures in timer
  const pendingRef = useRef<{ user: TravelerSearchResult; index: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [toastVisible, setToastVisible] = useState(false);

  // Track whether we have ever displayed suggestions — determines whether the
  // empty state shows "See new faces" (user ran through the list) vs. hiding
  // (server returned 0 suggestions on initial load with no interaction).
  const [hasHadSuggestions, setHasHadSuggestions] = useState(false);
  useEffect(() => {
    if (suggestions.length > 0) setHasHadSuggestions(true);
  }, [suggestions.length]);

  const [readFailed, setReadFailed] = useState(false);
  const readGeneration = useRef(0);
  const load = useCallback(async () => {
    const generation = ++readGeneration.current;
    setSuggestions([]);
    setReadFailed(false);
    setFollowingCount(null);
    setLoading(true);
    try {
      const scope = currentDiscoveryScope();
      const key = await resolveSuggestedTravelersDismissedKey(AsyncStorage);
      if (generation !== readGeneration.current || !isCurrentDiscoveryScope(scope)) return;
      const [status, people, dismissedMap] = await Promise.all([
        getFollowStatus(userId), getSuggestedTravelers(STRIP_LIMIT), loadDismissed(key),
      ]);
      if (generation !== readGeneration.current || !isCurrentDiscoveryScope(scope)) return;
      dismissals.current = { key, entries: dismissedMap };
      if (status.ok && status.data) setFollowingCount(status.data.followingCount);
      if (people.ok && people.data) setSuggestions(people.data.filter(person => !dismissedMap.has(person.id)).slice(0, STRIP_LIMIT));
      else setReadFailed(true);
    } catch {
      if (generation === readGeneration.current) setReadFailed(true);
    } finally {
      if (generation === readGeneration.current) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void load();
    return () => { readGeneration.current++; };
  }, [load, refreshKey]);

  const handleRefresh = useCallback(async () => {
    if (refreshing || loading) return;
    setRefreshing(true);
    // Clear locally-dismissed entries so previously-skipped people reappear.
    // Must happen before load() so loadDismissed() sees an empty store and the
    // filter in load() doesn't exclude anyone the user dismissed days ago.
    const scope = currentDiscoveryScope();
    const generation = readGeneration.current;
    try {
      const { key } = dismissals.current;
      if (key !== null) await AsyncStorage.removeItem(key);
      if (generation !== readGeneration.current || !isCurrentDiscoveryScope(scope)) return;
      dismissals.current = { key, entries: new Map() };
      await clearSuggestionsSeen();
      if (generation === readGeneration.current && isCurrentDiscoveryScope(scope)) await load();
    } catch {
      if (generation === readGeneration.current) setReadFailed(true);
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, loading, load]);

  // Commit a pending dismissal to AsyncStorage + dismissed state
  const commitPending = useCallback((user: TravelerSearchResult) => {
    const { key, entries } = dismissals.current;
    const next = new Map(entries);
    next.set(user.id, Date.now());
    dismissals.current = { key, entries: next };
    void saveDismissed(key, next);
  }, []);

  const handleFollowed = useCallback((uid: string) => {
    setSuggestions((prev) => prev.filter((u) => u.id !== uid));
    setFollowingCount((c) => (c !== null ? c + 1 : c));
  }, []);

  const handleDismiss = useCallback((uid: string) => {
    setSuggestions((prev) => {
      const index = prev.findIndex((u) => u.id === uid);
      const user = prev[index];
      if (!user) return prev;

      // If another dismissal was pending, commit it first
      if (pendingRef.current) {
        commitPending(pendingRef.current.user);
      }
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }

      pendingRef.current = { user, index };
      setToastVisible(true);

      timerRef.current = setTimeout(() => {
        if (pendingRef.current?.user.id === uid) {
          commitPending(pendingRef.current.user);
          pendingRef.current = null;
        }
        timerRef.current = null;
        setToastVisible(false);
      }, UNDO_TIMEOUT_MS);

      return prev.filter((u) => u.id !== uid);
    });
  }, [commitPending]);

  const handleUndo = useCallback(() => {
    if (!pendingRef.current) return;

    const { user, index } = pendingRef.current;
    pendingRef.current = null;

    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    // Re-insert at the original position (clamped to current list length)
    setSuggestions((prev) => {
      const insertAt = Math.min(index, prev.length);
      const next = [...prev];
      next.splice(insertAt, 0, user);
      return next;
    });

    setToastVisible(false);
  }, []);

  // Clean up timer on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      // Commit any pending dismissal so it isn't lost
      if (pendingRef.current) {
        commitPending(pendingRef.current.user);
      }
    };
  }, [commitPending]);

  // Hide: not authed, still loading with no data, following >= threshold
  if (loading && suggestions.length === 0) return null;
  if (followingCount !== null && followingCount >= FOLLOWING_THRESHOLD) return null;
  if (readFailed) return (
    <Pressable style={styles.container} accessibilityRole="button" onPress={() => void load()}>
      <Text style={[styles.emptyText, { flex: 0, marginHorizontal: space.lg }]}>{tr('circle.peopleSuggestionsUnavailableRetry')}</Text>
    </Pressable>
  );
  // Hide only if server returned 0 suggestions on first load with no prior interaction
  if (suggestions.length === 0 && !toastVisible && !hasHadSuggestions) return null;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>{tr('circle.peopleYouMayKnow')}</Text>
        <View style={styles.headerActions}>
          <Pressable
            onPress={handleRefresh}
            hitSlop={8}
            disabled={refreshing || loading}
            accessibilityRole="button"
            accessibilityLabel={tr('circle.refreshPeopleSuggestions')}
            accessibilityState={{ busy: refreshing || loading }}
            style={styles.refreshBtn}
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={color.signal} />
            ) : (
              <RefreshCw size={15} color={color.signal} />
            )}
          </Pressable>
          {/* "See all" opens Find Travelers, which lists the same "People you
              may know" suggestions in full; the Discovery tab is places. */}
          <Pressable onPress={() => router.push('/discover' as any)} accessibilityRole="button"
            accessibilityLabel={tr('circle.seeAllPeopleMayKnow')}>
            <Text style={styles.seeAll}>{tr('common.seeAll')}</Text>
          </Pressable>
        </View>
      </View>
      {suggestions.length === 0 && !toastVisible ? (
        <View style={styles.emptyState}>
          <Text style={styles.emptyText}>{tr('circle.youveSeenEveryoneNow')}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr('circle.seeNewFaces')}
            accessibilityState={{ busy: refreshing || loading }}
            style={[styles.newFacesBtn, (refreshing || loading) && styles.newFacesBtnDisabled]}
            onPress={handleRefresh}
            disabled={refreshing || loading}
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={color.onInk} />
            ) : (
              <>
                <Sparkles size={13} color={color.onInk} />
                <Text style={styles.newFacesBtnText}>{tr('circle.seeNewFaces')}</Text>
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
    fontSize: 17, flexShrink: 1,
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
    end: 6,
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
  profile: {
    alignItems: 'center',
    gap: 5,
    width: '100%',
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
    fontSize: 11, flexShrink: 1, textAlign: 'center',
  },
  followingText: {
    ...t.bodyStrong,
    color: color.mute,
    fontSize: 11, flexShrink: 1, textAlign: 'center',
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
    fontSize: 13, flexShrink: 1,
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
