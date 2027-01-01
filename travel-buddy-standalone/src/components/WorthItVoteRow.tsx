/**
 * WorthItVoteRow — Worth It / Skip It voting for place and gem detail screens.
 *
 * - Fetches vote tallies on mount via GET /api/places/:id/votes
 * - Optimistic update on tap; rolls back with a toast on API failure
 * - Two halves of one answer, large enough for a thumb: worth it, or skip it
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { ThumbsUp, ThumbsDown } from 'lucide-react-native';
import { getPlaceVotes, castPlaceVote, type PlaceVoteType } from '../services/reviews.ts';
import { useSession } from '../context/SessionContext.tsx';
import { brand, corner, voice } from '../theme/brand.ts';
import { webState } from '../lib/spokenOnWeb.ts';

interface WorthItVoteRowProps {
  /** UUID of the entity — place or hidden gem */
  entityId: string;
  /** 'place' for discovery_places, 'gem' for hidden_gems */
  entityType?: 'place' | 'gem';
  /** 'onDark' where the row stands on a dark card: its words are light there. */
  tone?: 'default' | 'onDark';
}

export function WorthItVoteRow({ entityId, entityType = 'place', tone = 'default' }: WorthItVoteRowProps) {
  const dark = tone === 'onDark';
  const { isAuthed } = useSession();

  const [worthItCount, setWorthItCount] = useState(0);
  const [skipItCount,  setSkipItCount]  = useState(0);
  const [myVote,       setMyVote]       = useState<PlaceVoteType | null>(null);
  const [loading,      setLoading]      = useState(true);
  const [casting,      setCasting]      = useState(false);
  // TM-social TRUST-F13 (DV-83): unreadable tallies are an error state, not
  // "0 · 0" — and no vote is offered from a baseline that was never read.
  const [loadError,    setLoadError]    = useState(false);
  const [reloadKey,    setReloadKey]    = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(false);
    getPlaceVotes(entityId, entityType)
      .then((data) => {
        if (!active) return;
        setWorthItCount(data.worthItCount);
        setSkipItCount(data.skipItCount);
        setMyVote(data.myVote);
      })
      .catch(() => {
        // The detail screen still works; this row says it could not load.
        if (active) setLoadError(true);
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [entityId, entityType, reloadKey]);

  const handleVote = useCallback(async (vote: PlaceVoteType) => {
    if (!isAuthed) {
      Alert.alert('Sign in required', 'You need to sign in to vote.');
      return;
    }
    if (casting) return;

    // Optimistic update
    const prevMyVote      = myVote;
    const prevWorthIt     = worthItCount;
    const prevSkipIt      = skipItCount;

    setCasting(true);

    // If tapping same vote → remove; otherwise switch/set
    const nextVote: PlaceVoteType | null = myVote === vote ? null : vote;

    // Apply optimistic delta
    if (prevMyVote === 'worth_it') setWorthItCount((c) => Math.max(0, c - 1));
    if (prevMyVote === 'skip_it')  setSkipItCount((c)  => Math.max(0, c - 1));
    if (nextVote   === 'worth_it') setWorthItCount((c) => c + 1);
    if (nextVote   === 'skip_it')  setSkipItCount((c)  => c + 1);
    setMyVote(nextVote);

    try {
      const result = await castPlaceVote(entityId, entityType, nextVote);
      // Sync with server counts
      setWorthItCount(result.worthItCount);
      setSkipItCount(result.skipItCount);
      setMyVote(result.myVote);
    } catch {
      // Rollback on error
      setWorthItCount(prevWorthIt);
      setSkipItCount(prevSkipIt);
      setMyVote(prevMyVote);
      Alert.alert('Could not save vote', 'Please try again.');
    } finally {
      setCasting(false);
    }
  }, [isAuthed, casting, myVote, worthItCount, skipItCount, entityId, entityType]);

  if (loading) return null;

  if (loadError) {
    return (
      <View style={s.wrap}>
        <Text accessibilityRole="header" style={[s.label, dark && s.onDark]}>Worth it?</Text>
        <Text style={[s.tally, dark && s.tallyOnDark]}>Couldn't load votes.</Text>
        <Pressable
          onPress={() => setReloadKey((k) => k + 1)}
          accessibilityRole="button"
          accessibilityLabel="Retry loading votes"
          testID="votes-retry"
          hitSlop={8}
          style={({ pressed }) => [s.retry, dark && s.halfOnDark, pressed && s.pressed]}
        >
          <Text style={[s.word, dark && s.onDark]}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  const totalVotes = worthItCount + skipItCount;
  const half = (vote: PlaceVoteType, words: string, count: number, Thumb: typeof ThumbsUp) => {
    const mine = myVote === vote;
    const ink = mine && vote === 'skip_it' ? (dark ? brand.ink : brand.paper) : mine || !dark ? brand.ink : brand.paper;
    return (
      <Pressable
        accessibilityState={{ selected: Boolean(mine) }} {...webState({ selected: Boolean(mine) })}
        style={({ pressed }) => [
          s.half,
          dark && s.halfOnDark,
          mine && (vote === 'worth_it' ? s.worth : dark ? s.skipOnDark : s.skip),
          (pressed || casting) && s.pressed,
        ]}
        onPress={() => handleVote(vote)}
        disabled={casting}
        accessibilityRole="button"
        accessibilityLabel={`${words}, ${count} votes`}
      >
        <Thumb size={24} color={ink} strokeWidth={mine ? 2.6 : 2.2} />
        <Text style={[s.word, { color: ink }]}>{words}</Text>
        {count > 0 ? <Text style={[s.count, { color: ink }]}>{count}</Text> : null}
      </Pressable>
    );
  };

  return (
    <View style={s.wrap}>
      <View style={s.head}>
        <Text accessibilityRole="header" style={[s.label, dark && s.onDark]}>Worth it?</Text>
        {totalVotes > 0 && (
          <Text style={[s.tally, dark && s.tallyOnDark]}>
            {Math.round((worthItCount / totalVotes) * 100)}% recommend
          </Text>
        )}
      </View>
      <View style={s.halves}>
        {half('worth_it', 'Worth it', worthItCount, ThumbsUp)}
        {half('skip_it', 'Skip it', skipItCount, ThumbsDown)}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 14 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 12 },
  label: { ...voice.section, color: brand.ink },
  onDark: { color: brand.paper },
  tally: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.secondary, fontVariant: ['tabular-nums'] },
  tallyOnDark: { color: brand.onInk },
  halves: { flexDirection: 'row', gap: 8 },
  half: { flex: 1, minHeight: 72, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', justifyContent: 'center', columnGap: 9, borderRadius: corner.tile, paddingHorizontal: 10, paddingVertical: 12, backgroundColor: brand.soft },
  halfOnDark: { backgroundColor: brand.inkLine },
  worth: { backgroundColor: brand.orange },
  skip: { backgroundColor: brand.ink },
  skipOnDark: { backgroundColor: brand.paper },
  word: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  count: { fontSize: 17, lineHeight: 22, fontWeight: '600', color: brand.ink, fontVariant: ['tabular-nums'] },
  retry: { alignSelf: 'flex-start', minHeight: 46, justifyContent: 'center', borderRadius: 23, paddingHorizontal: 20, backgroundColor: brand.soft },
  pressed: { opacity: 0.85, transform: [{ scale: 0.98 }] },
});
