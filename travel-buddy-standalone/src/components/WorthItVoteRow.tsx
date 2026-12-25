/**
 * WorthItVoteRow — Worth It / Skip It voting for place and gem detail screens.
 *
 * - Fetches vote tallies on mount via GET /api/places/:id/votes
 * - Optimistic update on tap; rolls back with a toast on API failure
 * - Compact pill buttons: thumbs-up (worth it) + thumbs-down (skip it)
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { ThumbsUp, ThumbsDown } from 'lucide-react-native';
import { getPlaceVotes, castPlaceVote, type PlaceVoteType } from '../services/reviews.ts';
import { useSession } from '../context/SessionContext.tsx'; import { formatPercent, tr } from '../i18n/index.ts';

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
      Alert.alert(tr('ui.signInRequired'), tr('ui.youNeedSignVote'));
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
      Alert.alert(tr('ui.couldNotSaveVote'), tr('common.pleaseTryAgain'));
    } finally {
      setCasting(false);
    }
  }, [isAuthed, casting, myVote, worthItCount, skipItCount, entityId, entityType]);

  if (loading) return null;

  if (loadError) {
    return (
      <View style={s.row}>
        <Text style={[s.label, dark && s.labelOnDark]}>{tr('ui.worthIt')}</Text>
        <Text style={[s.tally, dark && s.tallyOnDark]}>{tr('ui.couldntLoadVotes')}</Text>
        <Pressable
          onPress={() => setReloadKey((k) => k + 1)}
          accessibilityRole="button"
          accessibilityLabel={tr('ui.retryLoadingVotes')}
          testID="votes-retry"
          hitSlop={8}
        >
          <Text style={[s.retry, dark && s.retryOnDark]}>{tr('common.tryAgain')}</Text>
        </Pressable>
      </View>
    );
  }

  const totalVotes = worthItCount + skipItCount;

  return (
    <View style={s.row}>
      <Text style={[s.label, dark && s.labelOnDark]}>{tr('ui.worthIt')}</Text>

      <View style={s.pills}>
        {/* Worth It */}
        <Pressable
          accessibilityState={{ selected: Boolean(myVote === 'worth_it') }}
          style={({ pressed }) => [
            s.pill,
            s.pillWorth,
            myVote === 'worth_it' && s.pillWorthActive,
            (pressed || casting) && { opacity: 0.7 },
          ]}
          onPress={() => handleVote('worth_it')}
          disabled={casting}
          accessibilityRole="button"
          accessibilityLabel={tr('ui.worthItVotes', { count: worthItCount })}
        >
          <ThumbsUp
            size={14}
            color={myVote === 'worth_it' ? '#047857' : '#6B7280'}
            strokeWidth={myVote === 'worth_it' ? 2.5 : 1.8}
          />
          <Text style={[s.pillText, myVote === 'worth_it' && s.pillTextWorthActive]}>
            {worthItCount > 0 ? tr('ui.worthItVoteCount', { count: worthItCount }) : tr('ui.worthItVote')}
          </Text>
        </Pressable>

        {/* Skip It */}
        <Pressable
          accessibilityState={{ selected: Boolean(myVote === 'skip_it') }}
          style={({ pressed }) => [
            s.pill,
            s.pillSkip,
            myVote === 'skip_it' && s.pillSkipActive,
            (pressed || casting) && { opacity: 0.7 },
          ]}
          onPress={() => handleVote('skip_it')}
          disabled={casting}
          accessibilityRole="button"
          accessibilityLabel={tr('ui.skipItVotes', { count: skipItCount })}
        >
          <ThumbsDown
            size={14}
            color={myVote === 'skip_it' ? '#B91C1C' : '#6B7280'}
            strokeWidth={myVote === 'skip_it' ? 2.5 : 1.8}
          />
          <Text style={[s.pillText, myVote === 'skip_it' && s.pillTextSkipActive]}>
            {skipItCount > 0 ? tr('ui.skipItVoteCount', { count: skipItCount }) : tr('ui.skipItVote')}
          </Text>
        </Pressable>
      </View>

      {totalVotes > 0 && (
        <Text style={[s.tally, dark && s.tallyOnDark]}>
          {tr('ui.recommend', { percent: formatPercent(Math.round((worthItCount / totalVotes) * 100)) })}
        </Text>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  row: {
    flexDirection:  'row',
    alignItems:     'center',
    flexWrap:       'wrap',
    gap:            8,
    paddingVertical: 10,
  },
  label: {
    fontSize:   13,
    fontWeight: '600',
    color:      '#374151',
    marginEnd: 2,
  },
  pills: {
    flexDirection: 'row',
    gap:           6,
    flex:          1,
    flexWrap:      'wrap',
  },
  pill: {
    flexDirection:  'row',
    alignItems:     'center',
    gap:            5,
    paddingVertical:  6,
    paddingHorizontal: 12,
    borderRadius:   999,
    borderWidth:    1,
    borderColor:    '#E5E7EB',
    backgroundColor: '#F9FAFB',
  },
  pillWorth:       {},
  pillWorthActive: { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' },
  pillSkip:        {},
  pillSkipActive:  { backgroundColor: '#FEF2F2', borderColor: '#FECACA' },

  pillText: {
    fontSize:   12,
    fontWeight: '500',
    color:      '#6B7280', flexShrink: 1,
  },
  pillTextWorthActive: { color: '#047857', fontWeight: '700' },
  pillTextSkipActive:  { color: '#B91C1C', fontWeight: '700' },

  retry: { fontSize: 12, fontWeight: '700', color: '#2563EB' },
  tally: {
    fontSize:   11,
    color:      '#6B7280',
    marginStart: 4,
  },
  labelOnDark: { color: '#E8F0FE' },
  tallyOnDark: { color: '#B0C4DE' },
  retryOnDark: { color: '#8AB4FF' },
});
