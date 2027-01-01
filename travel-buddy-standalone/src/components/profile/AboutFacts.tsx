/** The facts a person tells about themselves: a quiet question, and the answer in strong type under it. */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { brand, voice } from '../../theme/brand.ts';
import { capital } from './interestLabels.ts';

export function AboutFact({ label, children }: { label: string; children: string }) {
  return (
    <View style={s.fact} accessible accessibilityLabel={`${label}: ${children}`}>
      <Text style={s.label}>{label}</Text>
      <Text style={s.answer}>{children}</Text>
    </View>
  );
}

/** An answer of several words, in one line of text instead of a row of small boxes. */
export function AboutWords({ label, words }: { label: string; words: readonly string[] }) {
  return <AboutFact label={label}>{words.map(capital).join(', ')}</AboutFact>;
}

const s = StyleSheet.create({
  fact: { paddingVertical: 9, gap: 1 },
  label: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  answer: { ...voice.card, color: brand.ink },
});
