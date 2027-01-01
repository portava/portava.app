import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Bell, CheckCircle, MapPin, RefreshCw, Users, Wallet } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { dot } from '../../theme/tokens.ts';
import { LIVE } from './BuddyPortrait.tsx';
import { RabGateRefusalState } from '../rentabuddy/RabGateRefusalState.tsx';
import { BuddyRow, BuddyRowSkeleton } from './BuddyRow.tsx';
import { answerWords, preferencesFromQuiz, QUIZ_STEPS } from './buddyQuiz.ts';
import type { BuddyMatch, BuddyMatchState } from './useBuddyMatch.ts';

interface MatchOutcomeProps {
  match: BuddyMatchState;
  city: string;
  /** How many of them are free now, in words. */
  note?: string | null;
  /** Who is free now, by the list of the server. */
  free?: ReadonlySet<string>;
  chosen?: string | null;
  onOpen: (buddy: BuddyMatch) => void;
  onCity: () => void;
  onBrowse: () => void;
}

/** What Match Me found, on ink: the ranked Buddies, a failure to try again, or an honest "none" with what was answered. */
export function MatchOutcome({ match, city, note, free, chosen, onOpen, onCity, onBrowse }: MatchOutcomeProps) {
  const { matching, error, refusal, matches, answers } = match;
  if (matching) return <View style={s.pad}><BuddyRowSkeleton dark /></View>;
  if (refusal) return <View style={s.pad}><RabGateRefusalState compact refusal={refusal} onRetry={() => { void match.run(answers); }} testID="match-gate" /></View>;
  if (error || !matches) {
    return (
      <View style={[s.pad, s.failed]}>
        <Text accessibilityRole="alert" style={s.title}>{error ?? 'Search failed. Please try again.'}</Text>
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.main, pressed && s.pressed]} onPress={() => { void match.run(answers); }}>
          <RefreshCw size={19} strokeWidth={2.4} color={brand.ink} />
          <Text style={s.mainText}>Try again</Text>
        </Pressable>
      </View>
    );
  }
  if (matches.length > 0) {
    return (
      <View>
        <View style={s.head}>
          <Text accessibilityRole="header" style={s.title}>
            {matches.length} matched {matches.length === 1 ? 'Buddy' : 'Buddies'} in {city}
          </Text>
          <View style={s.ranked}>
            <CheckCircle size={16} strokeWidth={2.3} color={brand.accent} />
            <Text style={s.rankedText}>Ranked by compatibility</Text>
          </View>
          {note ? <View style={s.ranked}><View style={s.dot} /><Text style={s.rankedText}>{note}</Text></View> : null}
        </View>
        <View style={s.rows}>
          {matches.map(buddy => (
            <BuddyRow key={buddy.id} id={buddy.id} buddy={buddy} avatarUrl={buddy.coverPhotoUrl} dark free={free?.has(buddy.id)} chosen={chosen === undefined ? undefined : chosen === buddy.id}
              line={buddy.verified ? `Matches your quiz answers for ${city}` : buddy.tagline ?? buddy.bio} onPress={() => onOpen(buddy)} />
          ))}
        </View>
      </View>
    );
  }

  const prefs = answers.length === QUIZ_STEPS.length ? preferencesFromQuiz(answers) : null;
  return (
    <View style={s.pad}>
      <Text accessibilityRole="header" style={s.none}>No matches in {city} right now</Text>
      <Text style={s.text}>Here’s what we captured. We’ll use it the moment a Buddy matching your criteria becomes available.</Text>
      <View style={s.summary}>
        <Text style={s.summaryTitle}>Your preferences</Text>
        {QUIZ_STEPS.map((step, i) => (answers[i] ? (
          <View key={step.id} style={s.answer}>
            <Text style={s.asked}>{step.q}</Text>
            <Text style={s.answered}>{answerWords(answers[i]!)}</Text>
          </View>
        ) : null))}
      </View>
      <Pressable accessibilityRole="button" style={({ pressed }) => [s.main, pressed && s.pressed]}
        onPress={() => router.push({
          pathname: '/(rent-a-buddy)/waitlist' as any,
          params: {
            city,
            budget: prefs?.budgetMaxUsd ? String(prefs.budgetMaxUsd) : undefined,
            notes: `From Match quiz: ${answers.join(' · ')}`,
          },
        })}>
        <Bell size={19} strokeWidth={2.4} color={brand.ink} />
        <Text style={s.mainText}>Join the waitlist for {city}</Text>
      </Pressable>
      <Text style={s.broaden}>Or broaden your search</Text>
      <View style={s.chips}>
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.chip, pressed && s.pressed]} onPress={onCity}>
          <MapPin size={18} strokeWidth={2.3} color={brand.paper} />
          <Text style={s.chipText}>Change city</Text>
        </Pressable>
        {prefs?.budgetMaxUsd != null && (
          <Pressable accessibilityRole="button" style={({ pressed }) => [s.chip, pressed && s.pressed]} onPress={match.relaxBudget}>
            <Wallet size={18} strokeWidth={2.3} color={brand.paper} />
            <Text style={s.chipText}>Relax budget</Text>
          </Pressable>
        )}
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.chip, pressed && s.pressed]} onPress={onBrowse}>
          <Users size={18} strokeWidth={2.3} color={brand.paper} />
          <Text style={s.chipText}>Browse all Buddies</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  pad: { paddingHorizontal: 20 },
  failed: { gap: 18, alignItems: 'flex-start' },
  head: { paddingHorizontal: 20, paddingBottom: 10, gap: 6 },
  title: { ...voice.section, color: brand.paper },
  ranked: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  dot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, marginHorizontal: 4, backgroundColor: LIVE },
  rankedText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.25, color: brand.onInk },
  rows: { paddingHorizontal: 10 },
  none: { ...voice.section, fontSize: 34, lineHeight: 37, fontWeight: '900', letterSpacing: -1.3, color: brand.paper },
  text: { fontSize: 16, lineHeight: 22, letterSpacing: -0.3, color: brand.onInk, paddingTop: 10 },
  summary: { marginVertical: 22, marginHorizontal: -4, borderRadius: corner.tile, padding: 20, gap: 13, backgroundColor: '#26262B' },
  summaryTitle: { ...voice.card, color: brand.paper },
  answer: { gap: 1 },
  asked: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, color: brand.onInk },
  answered: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.35, color: brand.paper },
  main: { alignSelf: 'stretch', marginHorizontal: -4, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 58, borderRadius: 29, paddingHorizontal: 24, paddingVertical: 14, backgroundColor: brand.orange },
  mainText: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.ink, flexShrink: 1, textAlign: 'center' },
  broaden: { ...voice.card, color: brand.paper, paddingTop: 30, paddingBottom: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 50, borderRadius: 25, paddingHorizontal: 18, paddingVertical: 12, backgroundColor: '#26262B' },
  chipText: { ...voice.button, fontSize: 15, color: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
});
