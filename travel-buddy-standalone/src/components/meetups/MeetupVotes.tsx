/** A time that was proposed for a meetup: the day and the hour, how the votes stand, and your vote. */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Minus, ThumbsDown, ThumbsUp, Trophy, type LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import type { TimeOptionVotes, VoteValue } from '../../services/meetups.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

const VOTES: { value: VoteValue; icon: LucideIcon; bar: string }[] = [
  { value: 'yes', icon: ThumbsUp, bar: brand.orange },
  { value: 'maybe', icon: Minus, bar: '#8F8F98' },
  { value: 'no', icon: ThumbsDown, bar: brand.ink },
];

export function TimePanel({ day, time, note, votes, vote, winner, children }: {
  day: string; time: string; note?: string | null;
  /** Left out where there is nothing to vote on. */
  votes?: TimeOptionVotes;
  /** Left out once nobody can vote any more. */
  vote?: { onVote: (value: VoteValue) => void; busy: VoteValue | null; disabled: boolean };
  /** The time that was confirmed. */
  winner?: boolean;
  children?: React.ReactNode;
}) {
  const words = winner ? brand.paper : brand.ink, quiet = winner ? brand.onInk : '#5D5D64';
  const total = votes ? votes.yes + votes.maybe + votes.no : 0;
  return (
    <View style={[s.panel, winner && s.winner]}>
      <View style={s.head}>
        <View style={s.headWords}>
          <Text style={[s.day, { color: words }]}>{day}</Text>
          <Text style={[s.time, { color: words }]}>{time}</Text>
          {note ? <Text style={[s.note, { color: quiet }]}>{note}</Text> : null}
        </View>
        {winner ? <Trophy size={28} color={brand.accent} strokeWidth={2.2} /> : null}
      </View>
      {votes ? (
        total === 0 ? <Text style={[s.note, { color: quiet }]}>No votes yet</Text> : (
          <View style={s.track} aria-hidden>
            {VOTES.map(({ value, bar }) => votes[value] > 0 ? <View key={value} style={{ flex: votes[value], backgroundColor: winner && value === 'no' ? '#5A5A62' : bar }} /> : null)}
          </View>
        )
      ) : null}
      {votes && !vote && total > 0 ? (
        <View style={s.votes}>
          {VOTES.map(({ value, icon: Icon }) => (
            <View key={value} style={s.count} accessible accessibilityLabel={`${votes[value]} ${value}`}>
              <Icon size={18} color={words} strokeWidth={2.3} />
              <Text style={[s.countText, { color: words }]}>{votes[value]}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {votes && vote ? (
        <View style={s.votes}>
          {VOTES.map(({ value, icon: Icon }) => {
            const chosen = votes.myVote === value;
            const ink = chosen ? brand.paper : brand.ink;
            return (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityLabel={`Vote ${value} for ${day}, ${time}`}
                accessibilityState={{ busy: vote.busy === value, selected: chosen }} {...webState({ busy: vote.busy === value, selected: chosen })}
                accessibilityValue={{ text: `${votes[value]} ${votes[value] === 1 ? 'vote' : 'votes'}` }}
                onPress={() => vote.onVote(value)}
                disabled={vote.disabled}
                style={({ pressed }) => [s.vote, chosen && s.voteOn, pressed && s.pressed]}
              >
                {vote.busy === value ? <ActivityIndicator size="small" color={ink} /> : <Icon size={20} color={ink} strokeWidth={2.3} />}
                <Text style={[s.countText, { color: ink }]}>{votes[value]}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  panel: { borderRadius: corner.tile, backgroundColor: brand.soft, padding: 18, gap: 14 },
  winner: { backgroundColor: brand.ink },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  headWords: { flex: 1, gap: 2 },
  day: { ...voice.card },
  time: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, fontVariant: ['tabular-nums'] },
  note: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2 },
  track: { flexDirection: 'row', height: 8, borderRadius: 4, overflow: 'hidden', gap: 2 },
  votes: { flexDirection: 'row', gap: 8 },
  vote: { flex: 1, minHeight: 50, borderRadius: 25, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: brand.paper },
  voteOn: { backgroundColor: brand.ink },
  count: { flexDirection: 'row', alignItems: 'center', gap: 6, marginRight: 10 },
  countText: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.3, fontVariant: ['tabular-nums'] },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
});
