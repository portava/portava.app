import React from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { ArrowRight, MapPin } from 'lucide-react-native';
import { brand, displayText, voice } from '../../theme/brand.ts';
import { answerWords, QUIZ_STEPS } from './buddyQuiz.ts';

interface MatchQuestionsProps {
  step: number;
  city: string;
  /** All five are answered, and only the city is missing. */
  needsCity: boolean;
  onCity: () => void;
  onAnswer: (answer: string) => void;
}

/** The five questions of Match Me, one at a time, on ink. An answer goes on by itself. */
export function MatchQuestions({ step, city, needsCity, onCity, onAnswer }: MatchQuestionsProps) {
  const { width, fontScale } = useWindowDimensions();
  const question = QUIZ_STEPS[step]!;
  const size = Math.round(Math.min(42, Math.max(29, (Math.min(width, 720) - 40) / 9.4)) / Math.max(1, Math.min(fontScale, 1.3)));
  return (
    <View style={s.page}>
      <View style={s.progress} aria-hidden>
        {QUIZ_STEPS.map((q, i) => <View key={q.id} style={[s.part, i < step && s.done, i === step && s.now]} />)}
      </View>
      <Text style={s.count}>Question {step + 1} of {QUIZ_STEPS.length}</Text>
      <Text key={question.id} accessibilityRole="header" style={[displayText(size), s.question]}>{question.q}</Text>
      {!city.trim() && (
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.city, pressed && s.pressed]} onPress={onCity}>
          <MapPin size={20} strokeWidth={2.3} color={brand.ink} />
          <Text style={s.cityText}>
            {needsCity
              ? 'A city is required to match you with local Buddies. Tap to choose one.'
              : 'A city is required to get matched with local Buddies. Tap to choose one.'}
          </Text>
        </Pressable>
      )}
      <View style={s.options}>
        {question.options.map(option => (
          <Pressable key={option} accessibilityRole="button" style={({ pressed }) => [s.option, pressed && s.optionPressed]} onPress={() => onAnswer(option)}>
            {({ pressed }) => (
              <>
                <Text style={[s.optionText, pressed && s.optionTextPressed]}>{answerWords(option)}</Text>
                <ArrowRight size={21} strokeWidth={2.3} color={pressed ? brand.ink : brand.accent} />
              </>
            )}
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  page: { paddingHorizontal: 20, paddingTop: 10 },
  progress: { flexDirection: 'row', gap: 6 },
  part: { flex: 1, height: 7, borderRadius: 4, backgroundColor: brand.inkLine },
  done: { backgroundColor: brand.paper },
  now: { backgroundColor: brand.orange },
  count: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.25, color: brand.onInk, paddingTop: 22 },
  question: { color: brand.paper, paddingTop: 6 },
  city: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, borderRadius: 22, paddingHorizontal: 18, paddingVertical: 14, marginTop: 20, backgroundColor: brand.orange },
  cityText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, flex: 1 },
  options: { gap: 10, paddingTop: 26 },
  option: { minHeight: 66, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14, borderRadius: 33, paddingLeft: 26, paddingRight: 22, paddingVertical: 16, backgroundColor: '#26262B' },
  optionPressed: { backgroundColor: brand.orange, transform: [{ scale: 0.985 }] },
  optionText: { ...voice.card, fontSize: 19, lineHeight: 24, color: brand.paper, flexShrink: 1 },
  optionTextPressed: { color: brand.ink },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.9 },
});
