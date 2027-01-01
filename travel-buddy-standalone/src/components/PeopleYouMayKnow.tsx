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
import { avatar } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { useReducedMotionSetting } from '../features/wall/hooks/useReducedMotionSetting.ts';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts';
import { AvatarImage } from './ui/DisplayMediaImage.tsx';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../services/discoveryViewerScope.ts';
import { resolveSuggestedTravelersDismissedKey } from '../services/suggestedTravelersDismissal.ts'; import { spokenValue } from '../lib/spokenValue.ts';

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
  const Icon = lower.includes('follow') ? User : lower.includes('mutual') ? Users
    : lower.includes('style') || lower.includes('interest') ? Sparkles : PlaneTakeoff;
  return <Icon size={14} strokeWidth={2.2} color={brand.ink} />;
}

function CardReasonLines({ reason }: { reason: string }) {
  const parts = reason.split(' · ');
  return (
    <View style={styles.cardReasonMulti}>
      {parts.map((part, i) => (
        <View key={i} style={styles.cardReasonRow}>
          {signalIcon(part)}
          <Text style={styles.cardReasonText} numberOfLines={2}>{part}</Text>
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
  const action = relationship === 'following' ? 'Following' : relationship === 'friends' ? 'Friends'
    : relationship === 'outgoing_pending' ? 'Pending' : user.isPrivate ? 'Request' : 'Follow';
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const generation = useRef(0);
  React.useLayoutEffect(() => () => { generation.current++; }, []);
  const [toggling, setToggling] = useState(false);
  const opacity = useRef(new Animated.Value(1)).current;
  const scale = useRef(new Animated.Value(1)).current;
  const width = useRef(new Animated.Value(CARD)).current;
  const marginRight = useRef(new Animated.Value(0)).current;
  const reduced = useReducedMotionSetting();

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
    if (reduced) { onDone(); return; }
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
    <Animated.View style={{ opacity, transform: [{ scale }], width, marginRight, overflow: 'hidden' }}>
      <View style={styles.card}>
        <Pressable
          style={styles.dismissBtn}
          accessibilityRole="button"
          accessibilityLabel={`Dismiss ${displayName}`}
          disabled={toggling}
          onPress={handleDismiss}
        >
          <X size={18} strokeWidth={2.2} color={brand.secondary} />
        </Pressable>
        <Pressable style={styles.profile} onPress={handlePress} disabled={!user.username}
          accessibilityRole="button" accessibilityLabel={`View profile ${displayName}`} accessibilityValue={spokenValue([user.verified && 'Verified', handle].filter(Boolean).join(', '))}
          accessibilityHint={reason ?? undefined}>
          <AvatarImage
            uri={user.avatarUrl}
            user={{ displayName: user.displayName, username: user.username }}
            size={avatar.s96}
            bg={brand.ink}
            style={styles.avatar}
          />
          <View style={styles.cardNameRow}>
            <Text style={styles.cardName} numberOfLines={1}>{displayName}</Text>
            {user.verified ? <VerifiedStamp size="sm" /> : null}
          </View>
          {handle ? <Text style={styles.cardHandle} numberOfLines={1}>{handle}</Text> : null}
          {reason ? <CardReasonLines reason={reason} /> : null}
        </Pressable>
        <Pressable
          style={({ pressed }) => [styles.followBtn, connected && styles.followingBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={`${action} ${displayName}`}
          accessibilityState={{ busy: toggling, disabled: toggling || connected }}
          onPress={() => { void handleFollow(); }}
          disabled={toggling || connected}
        >
          {toggling ? (
            <ActivityIndicator size="small" color={connected ? brand.ink : brand.paper} />
          ) : connected ? (
            <>
              <UserCheck size={17} strokeWidth={2.2} color={brand.ink} />
              <Text style={styles.followingText}>{action}</Text>
            </>
          ) : (
            <>
              <UserPlus size={17} strokeWidth={2.2} color={brand.paper} />
              <Text style={styles.followText}>{action}</Text>
            </>
          )}
        </Pressable>
        {failed && <Text accessibilityRole="alert" style={styles.cardFailed}>Could not confirm. Try again.</Text>}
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
  const reduceMotion = useReducedMotionSetting();

  useEffect(() => {
    if (visible && !prevVisible.current) {
      Animated.parallel([
        Animated.timing(translateY, { toValue: 0, duration: reduceMotion ? 0 : 200, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: reduceMotion ? 0 : 200, useNativeDriver: true }),
      ]).start();
    } else if (!visible && prevVisible.current) {
      Animated.parallel([
        Animated.timing(translateY, { toValue: 20, duration: reduceMotion ? 0 : 180, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0, duration: reduceMotion ? 0 : 180, useNativeDriver: true }),
      ]).start();
    }
    prevVisible.current = visible;
  }, [visible, translateY, opacity, reduceMotion]);

  return (
    <Animated.View
      style={[styles.toast, !visible && styles.toastAway, { opacity, transform: [{ translateY }] }]}
      pointerEvents={visible ? 'auto' : 'none'}
      accessibilityElementsHidden={!visible} aria-hidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    >
      <Text style={styles.toastLabel}>Suggestion removed</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Undo dismissal" disabled={!visible} style={styles.toastAction} onPress={onUndo}>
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
    <Pressable style={[styles.container, styles.failed]} accessibilityRole="button" onPress={() => void load()}>
      <Text style={styles.failedText}>People suggestions unavailable · Retry</Text>
    </Pressable>
  );
  // Hide only if server returned 0 suggestions on first load with no prior interaction
  if (suggestions.length === 0 && !toastVisible && !hasHadSuggestions) return null;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>People you may know</Text>
        <View style={styles.headerActions}>
          {/* "See all" opens Find Travelers, which lists the same "People you
              may know" suggestions in full; the Discovery tab is places. */}
          <Pressable style={styles.seeAllBtn} onPress={() => router.push('/discover' as any)} accessibilityRole="button"
            accessibilityLabel="See all people you may know">
            <Text style={styles.seeAll}>See all</Text>
          </Pressable>
          <Pressable
            onPress={handleRefresh}
            disabled={refreshing || loading}
            accessibilityRole="button"
            accessibilityLabel="Refresh people suggestions"
            accessibilityState={{ busy: refreshing || loading }}
            style={styles.refreshBtn}
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={brand.ink} />
            ) : (
              <RefreshCw size={20} strokeWidth={2.2} color={brand.ink} />
            )}
          </Pressable>
        </View>
      </View>
      {suggestions.length === 0 && !toastVisible ? (
        <View style={styles.emptyState}>
          <Text style={styles.emptyText}>You've seen everyone for now</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="See new faces"
            accessibilityState={{ busy: refreshing || loading }}
            style={[styles.newFacesBtn, (refreshing || loading) && styles.newFacesBtnDisabled]}
            onPress={handleRefresh}
            disabled={refreshing || loading}
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={brand.ink} />
            ) : (
              <>
                <Sparkles size={19} strokeWidth={2.2} color={brand.ink} />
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

/** The width of a person in the strip. A card that leaves closes from this width to nothing. */
const CARD = 176;

const styles = StyleSheet.create({
  container: { marginTop: 36 },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 8, paddingLeft: 20, paddingRight: 12, marginBottom: 12 },
  headerActions: { flexDirection: 'row', alignItems: 'center' },
  refreshBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { ...voice.section, color: brand.ink, flexGrow: 1, flexShrink: 1 },
  seeAllBtn: { minHeight: 44, minWidth: 44, justifyContent: 'center', paddingRight: 8 },
  seeAll: { ...voice.button, fontSize: 15, color: brand.ink, textDecorationLine: 'underline', textDecorationColor: brand.orange },
  strip: { gap: 12, paddingHorizontal: 20, paddingBottom: 8 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
  card: { width: CARD, flexGrow: 1, borderRadius: corner.tile, backgroundColor: brand.soft, padding: 14, paddingTop: 18, justifyContent: 'space-between', gap: 14 },
  dismissBtn: { position: 'absolute', top: 0, right: 0, width: 44, height: 44, alignItems: 'center', justifyContent: 'center', zIndex: 1 },
  avatar: { marginBottom: 8 },
  profile: { alignItems: 'flex-start', gap: 3, width: '100%' },
  cardNameRow: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%' },
  cardName: { ...voice.card, fontSize: 18, lineHeight: 22, letterSpacing: -0.4, color: brand.ink, flexShrink: 1 },
  cardHandle: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary, maxWidth: '100%' },
  cardFailed: { fontSize: 13, lineHeight: 18, fontWeight: '600', color: brand.ink },
  cardReasonMulti: { width: '100%', gap: 4, marginTop: 6 },
  cardReasonRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  cardReasonText: { fontSize: 13, lineHeight: 17, fontWeight: '600', letterSpacing: -0.1, color: brand.ink, flexShrink: 1 },
  followBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 46, borderRadius: 23, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: brand.ink },
  followingBtn: { backgroundColor: brand.line },
  followText: { ...voice.button, fontSize: 15, color: brand.paper, flexShrink: 1 },
  followingText: { ...voice.button, fontSize: 15, color: brand.ink, flexShrink: 1 },
  emptyState: { marginHorizontal: 16, padding: 24, gap: 18, borderRadius: corner.card, backgroundColor: brand.soft, alignItems: 'flex-start' },
  emptyText: { ...voice.card, fontSize: 24, lineHeight: 28, letterSpacing: -0.8, color: brand.ink },
  failed: { minHeight: 44, justifyContent: 'center' },
  failedText: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, marginHorizontal: 20 },
  newFacesBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 52, borderRadius: 26, paddingHorizontal: 22, paddingVertical: 14, backgroundColor: brand.orange },
  newFacesBtnDisabled: { opacity: 0.5 },
  newFacesBtnText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  toast: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginHorizontal: 16, marginTop: 10, minHeight: 56, paddingLeft: 20, paddingRight: 8, borderRadius: 28, backgroundColor: brand.ink },
  /** Takes no room on the page while there is nothing to undo. */
  toastAway: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  toastLabel: { ...voice.button, fontSize: 15, color: brand.paper, flexShrink: 1 },
  toastAction: { minHeight: 44, minWidth: 64, alignItems: 'center', justifyContent: 'center' },
  toastUndo: { ...voice.button, fontSize: 15, color: brand.accent },
});
