import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, TextInput, FlatList, ActivityIndicator,
  Platform, Pressable, StyleSheet, LayoutAnimation, useWindowDimensions,
  type NativeScrollEvent, type NativeSyntheticEvent, type TextStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { notDone } from '../src/lib/notDone';
import { KeyboardSafeScrollView } from '../src/components/ui/KeyboardSafeView';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { ChevronLeft, Search, X, RefreshCw, Users } from 'lucide-react-native';
import { FrontStatusBar } from '../src/components/ui/FrontStatusBar.tsx';
import { PageHero } from '../src/components/trips/PageHero.tsx';
import { ProfileCard } from '../src/components/cards/ProfileCard';
import { ProfileSkeleton } from '../src/components/loading/ProfileSkeleton';
import { EmptyState } from '../src/components/ui/EmptyState';
import { ErrorState } from '../src/components/ui/ErrorState';
import { searchUsers, getSuggestedTravelers, clearSuggestionsSeen, followUser, unfollowUser, type TravelerSearchResult } from '../src/services/follows';
import { brand, voice } from '../src/theme/brand.ts';
import { avatar } from '../src/theme/tokens.ts'; import { primaryIdentityText } from '../src/lib/displayIdentity.ts';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { PlainBottomFiller } from '../src/hooks/useBottomInset'; import { useInputAccountEpoch } from '../src/platform/input-assistance/hooks/useInputAccountEpoch'; import { currentDiscoveryScope } from '../src/services/discoveryViewerScope';

function FindTravelers({ epoch }: { epoch: number }) {
  const navBarScrollHandler = useNavBarScrollHandler();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TravelerSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [suggestions, setSuggestions] = useState<TravelerSearchResult[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [refreshingSuggestions, setRefreshingSuggestions] = useState(false);
  // Track whether suggestions were ever non-empty so we can distinguish
  // "user ran through the list" from "server returned nothing on first load".
  const [hasHadSuggestions, setHasHadSuggestions] = useState(false);
  // Optimistic follow overrides — Map<userId, isFollowing>; presence overrides server value
  const [followOverrides, setFollowOverrides] = useState<Map<string, boolean>>(new Map());
  // Optimistic request-pending overrides — Map<userId, pending>; for private accounts
  const [requestPendingOverrides, setRequestPendingOverrides] = useState<Map<string, boolean>>(new Map());
  const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set());
  // census-discovery §106 (tm-people): a failed read is its own state, never an
  // empty list. `searchFailed` is the last search's read failing (network, a
  // db_error, the search stop's refusal); `suggestionsFailed` is the same for
  // "People you may know".
  const [searchFailed, setSearchFailed] = useState(false);
  const [suggestionsFailed, setSuggestionsFailed] = useState(false);
  // The generation of the latest search. Every new query, clear or retry bumps
  // it; an answer for an older generation never writes the screen (the
  // DiscoveryCategoryTab loadIdRef pattern, D-W11X2-38).
  const searchSeqRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<TextInput>(null);
  const [focused, setFocused] = useState(false);

  const suggestionSeqRef = useRef(0); const loadSuggestions = useCallback(async () => {
    const seq = ++suggestionSeqRef.current; setLoadingSuggestions(true);
    setSuggestionsFailed(false);
    const res = await getSuggestedTravelers(10); if (seq !== suggestionSeqRef.current) return;
    if (!res.ok || !res.data) {
      // Not "you've seen everyone": the read failed, and the screen says so.
      setSuggestionsFailed(true);
      setLoadingSuggestions(false);
      return;
    }
    const data = res.data;
    setSuggestions(data);
    if (data.length > 0) setHasHadSuggestions(true);
    setLoadingSuggestions(false);
  }, []);

  // Load follow-back suggestions once on mount
  useEffect(() => {
    loadSuggestions();
  }, [loadSuggestions]);

  const handleRefreshSuggestions = useCallback(async () => {
    if (refreshingSuggestions || loadingSuggestions) return;
    setRefreshingSuggestions(true);
    await clearSuggestionsSeen();
    await loadSuggestions();
    setRefreshingSuggestions(false);
  }, [refreshingSuggestions, loadingSuggestions, loadSuggestions]);

  const runSearch = useCallback(async (q: string) => {
    const seq = ++searchSeqRef.current;
    setSearchFailed(false);
    if (!q.trim()) {
      setResults([]);
      setSearched(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    const res = await searchUsers(q.trim());
    // Only the latest request writes: a slower answer for an earlier query can
    // neither replace the later one's rows nor end its loading.
    if (seq !== searchSeqRef.current) return;
    setLoading(false);
    setSearched(true);
    if (!res.ok || !res.data) {
      // A failed read is not "No travelers found".
      setResults([]);
      setSearchFailed(true);
      return;
    }
    setResults(res.data);
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    // The query changed: whatever is in flight answers a question no longer asked.
    searchSeqRef.current++;
    setSearchFailed(false);
    if (!query.trim()) {
      setResults([]);
      setSearched(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    debounceRef.current = setTimeout(() => {
      runSearch(query);
    }, 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, runSearch]);

  function handleClear() {
    setQuery('');
    setResults([]);
    setSearched(false);
    inputRef.current?.focus();
  }

  const handleSuggestionFollowed = useCallback((userId: string) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setSuggestions((prev) => prev.filter((s) => s.id !== userId));
  }, []);

  // Sends a follow request to a private account. The server converts the follow
  // call into a pending friend_request row. We track pending state locally so the
  // button immediately shows "Pending" and reverts on failure.
  const handleRequest = useCallback(async (userId: string, currentlyPending: boolean) => {
    if (currentlyPending || togglingIds.has(userId)) return;
    setTogglingIds((prev) => new Set([...prev, userId]));
    setRequestPendingOverrides((prev) => new Map(prev).set(userId, true));
    try {
      const res = await followUser(userId);
      if (!res.ok) {
        setRequestPendingOverrides((prev) => new Map(prev).set(userId, false));
        notDone('send this request', res.message);
      }
      // On success we leave pending=true (server confirmed the request)
    } catch {
      setRequestPendingOverrides((prev) => new Map(prev).set(userId, false));
    } finally {
      setTogglingIds((prev) => {
        const next = new Set(prev);
        next.delete(userId);
        return next;
      });
    }
  }, [togglingIds]);

  const handleFollow = useCallback(async (userId: string, currentlyFollowing: boolean) => {
    if (togglingIds.has(userId)) return;
    setTogglingIds((prev) => new Set([...prev, userId]));
    // Optimistic update
    setFollowOverrides((prev) => new Map(prev).set(userId, !currentlyFollowing));
    try {
      const res = currentlyFollowing
        ? await unfollowUser(userId)
        : await followUser(userId);
      if (!res.ok) {
        // Service returned a non-throwing failure — revert optimistic update
        setFollowOverrides((prev) => new Map(prev).set(userId, currentlyFollowing));
        notDone(currentlyFollowing ? 'unfollow' : 'follow', res.message);
        return;
      }
      // Only remove from suggestions once the server confirmed a follow
      if (!currentlyFollowing) {
        handleSuggestionFollowed(userId);
      }
    } catch {
      // Network-level throw — revert optimistic update
      setFollowOverrides((prev) => new Map(prev).set(userId, currentlyFollowing));
    } finally {
      setTogglingIds((prev) => {
        const next = new Set(prev);
        next.delete(userId);
        return next;
      });
    }
  }, [togglingIds, handleSuggestionFollowed]);

  // A block, mute or unfriend made elsewhere (a profile opened from here) changes
  // who may be listed. Nothing read before it stays, and nothing in flight lands.
  // An unfollow made on a row here changes only that row, which already shows it.
  const seenEpoch = useRef(epoch);
  const ownFollow = useRef(false);
  ownFollow.current = togglingIds.size > 0;
  const queryRef = useRef(query);
  queryRef.current = query;
  useEffect(() => {
    if (seenEpoch.current === epoch) return;
    seenEpoch.current = epoch;
    if (ownFollow.current) return;
    setResults([]); setSuggestions([]);
    setFollowOverrides(new Map()); setRequestPendingOverrides(new Map());
    void loadSuggestions();
    void runSearch(queryRef.current);
  }, [epoch, loadSuggestions, runSearch]);

  const showEmpty = searched && !loading && !searchFailed && results.length === 0;
  const showIdle = !searched && !loading && !query.trim();

  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const barHeight = insets.top + BAR;
  // Whether the headline has reached the bar with the field, which is white from there on: no words run behind it or the clock.
  const [past, setPast] = useState(false);
  const wordsTop = useRef(0);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    navBarScrollHandler(event);
    setPast(wordsTop.current > 0 && event.nativeEvent.contentOffset.y > wordsTop.current - barHeight);
  }, [navBarScrollHandler, barHeight]);
  // The two lists are mounted one after the other (their keys), so each begins at its top.
  useEffect(() => { setPast(false); wordsTop.current = 0; }, [showIdle]);
  const overPhoto = showIdle && !past;

  const renderPerson = (item: TravelerSearchResult, large: boolean) => {
    const isFollowing = followOverrides.has(item.id) ? followOverrides.get(item.id)! : item.isFollowing;
    const requestPending = requestPendingOverrides.has(item.id) ? requestPendingOverrides.get(item.id)! : (item.friendRequestPending ?? false);
    return (
      <ProfileCard
        id={item.id}
        displayName={primaryIdentityText(item)}
        handle={item.username}
        avatarUrl={item.avatarUrl}
        isVerified={item.verified}
        isFollowing={isFollowing}
        isPrivate={item.isPrivate}
        requestPending={requestPending}
        onPress={() => router.push(`/u/${item.username ?? item.id}` as any)}
        onFollow={item.isPrivate ? undefined : () => handleFollow(item.id, isFollowing)}
        onRequest={item.isPrivate ? () => handleRequest(item.id, requestPending) : undefined}
        large={large}
      />
    );
  };

  const shownSuggestions = suggestionsFailed && !loadingSuggestions ? NOBODY : suggestions;

  return (
    <View style={styles.root}>
      <FrontStatusBar style={overPhoto ? 'light' : 'dark'} />
      <KeyboardSafeScrollView>
        {/* Over the photograph, and white after it. It stays where it is, so that the field never loses the keyboard. Before the people: the way back and the field are reached first. */}
        <View style={[styles.bar, !overPhoto && styles.barWhite, { paddingTop: insets.top + 6 }]} pointerEvents="box-none">
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/')}
            style={({ pressed }) => [styles.round, !overPhoto && styles.roundSoft, pressed && styles.pressed]}>
            <ChevronLeft size={26} strokeWidth={2.3} color={brand.ink} />
          </Pressable>
          <View style={[styles.field, !overPhoto && styles.roundSoft, focused && Platform.OS === 'web' && styles.fieldFocused]}>
            <Search size={20} strokeWidth={2.4} color={brand.ink} />
            <TextInput
              ref={inputRef}
              style={styles.input}
              placeholder="Search by name or @username" accessibilityLabel="Search by name or @username"
              placeholderTextColor={brand.secondary}
              value={query}
              onChangeText={setQuery}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              clearButtonMode="never"
            />
            {query.length > 0 && (
              <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={handleClear} style={({ pressed }) => [styles.clear, pressed && styles.pressed]}>
                <X size={20} strokeWidth={2.4} color={brand.ink} />
              </Pressable>
            )}
          </View>
        </View>

        {showIdle ? (
          /* Idle state: show suggestions if available, otherwise placeholder */
          <FlatList
            key="suggestions"
            data={shownSuggestions}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            onScroll={onScroll}
            scrollEventThrottle={16}
            ListHeaderComponent={
              <>
                <PageHero scene="friends" lead="Find" accent="Travelers" share={height < 640 ? 0.4 : 0.48}
                  onWordsLayout={event => { wordsTop.current = event.nativeEvent.layout.y + WORDS_BEGIN; }} top={<View style={{ height: barHeight }} />} />
                {shownSuggestions.length > 0 || loadingSuggestions ? (
                  <View style={styles.headingRow}>
                    <Text style={styles.heading} accessibilityRole="header">People you may know</Text>
                    {shownSuggestions.length > 0 ? (
                      <Pressable accessibilityRole="button" accessibilityLabel="Refresh suggestions" accessibilityState={{ busy: refreshingSuggestions }}
                        onPress={handleRefreshSuggestions}
                        disabled={refreshingSuggestions || loadingSuggestions}
                        style={({ pressed }) => [styles.round, styles.roundSoft, pressed && styles.pressed]}
                      >
                        {refreshingSuggestions ? (
                          <ActivityIndicator size="small" color={brand.ink} />
                        ) : (
                          <RefreshCw size={20} strokeWidth={2.3} color={brand.ink} />
                        )}
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </>
            }
            renderItem={({ item, index }) => renderPerson(item, index === 0)}
            ListEmptyComponent={
              suggestionsFailed && !loadingSuggestions ? (
                <ErrorState
                  message="We couldn't load suggestions just now."
                  onRetry={() => { void loadSuggestions(); }}
                />
              ) : loadingSuggestions ? null : hasHadSuggestions ? (
                <EmptyState
                  icon={Users}
                  title="You've seen everyone for now"
                  description="Refresh to discover new travelers"
                  primaryAction={{
                    label: refreshingSuggestions ? 'Looking for new faces' : 'See new faces',
                    onPress: handleRefreshSuggestions,
                  }}
                />
              ) : (
                <EmptyState
                  icon={Users}
                  title="Find your next travel buddy"
                  description="Search by name or @username to discover travelers"
                />
              )
            }
            ListFooterComponent={
              <>
                {loadingSuggestions ? (
                  <View accessible accessibilityLabel="Loading suggestions">
                    <ProfileSkeleton />
                    <ProfileSkeleton />
                    {shownSuggestions.length === 0 ? <ProfileSkeleton /> : null}
                  </View>
                ) : null}
                <PlainBottomFiller />
              </>
            }
          />
        ) : (
          <FlatList
            key="results"
            data={loading ? NOBODY : results}
            keyExtractor={(item) => item.id}
            contentContainerStyle={[styles.list, { paddingTop: barHeight + 6 }]}
            keyboardShouldPersistTaps="handled"
            onScroll={onScroll}
            scrollEventThrottle={16}
            renderItem={({ item }) => renderPerson(item, false)}
            ListEmptyComponent={
              loading ? (
                <View accessible accessibilityLabel="Searching">
                  <ProfileSkeleton />
                  <ProfileSkeleton />
                  <ProfileSkeleton />
                </View>
              ) : searchFailed && !!query.trim() ? (
                <ErrorState
                  message="We couldn't search travelers just now. Nothing was searched, so this doesn't mean no one matched."
                  onRetry={() => { void runSearch(query); }}
                />
              ) : showEmpty ? (
                <EmptyState
                  icon={Users}
                  title="No travelers found"
                  description="Try a different name or @username"
                />
              ) : null
            }
            ListFooterComponent={<PlainBottomFiller />}
          />
        )}
      </KeyboardSafeScrollView>
    </View>
  );
}

/** The row with the field, under the clock. */
const BAR = 66; const WORDS_BEGIN = 26; // the room above the headline inside its box, less a little
const NOBODY: TravelerSearchResult[] = [];
/** A browser draws a square around the words inside the round field. The field has an edge of its own while it is typed in. */
const NO_SQUARE = (Platform.OS === 'web' ? { outlineStyle: 'none' } : null) as TextStyle | null;

const styles = StyleSheet.create({
  root: { flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center', backgroundColor: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },

  bar: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 5, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingBottom: 8 },
  barWhite: { backgroundColor: brand.paper },
  round: { width: avatar.s48, height: avatar.s48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  roundSoft: { backgroundColor: brand.soft },
  field: { flex: 1, minWidth: 0, minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 26, paddingLeft: 17, paddingRight: 4, borderWidth: 2, borderColor: 'transparent', backgroundColor: brand.paper },
  fieldFocused: { borderColor: brand.ink },
  input: { flex: 1, minWidth: 0, minHeight: 44, padding: 0, fontSize: 16, fontWeight: '600', letterSpacing: -0.4, color: brand.ink, ...NO_SQUARE },
  clear: { width: avatar.s44, height: avatar.s44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },

  list: { flexGrow: 1 },
  headingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 48, paddingLeft: 20, paddingRight: 16, marginTop: 22, marginBottom: 4 },
  heading: { ...voice.section, color: brand.ink, flexShrink: 1 },
});

/** Each account starts empty: a query or list typed by one is never shown to the next. */
export default function DiscoverScreen() {
  'use no memo'; const epoch = useInputAccountEpoch();
  return <FindTravelers key={currentDiscoveryScope().viewer ?? 'unknown'} epoch={epoch} />;
}
