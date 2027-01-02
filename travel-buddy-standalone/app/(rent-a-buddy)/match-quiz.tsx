import React, { useState, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet, ScrollView, Alert, useWindowDimensions,
} from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react-native';
import { avatar } from '../../src/theme/tokens';
import { brand, displayText, voice } from '../../src/theme/brand';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar';
import { saveMatchPreferences, bookingErrorCopy } from '../../src/services/rentABuddy';
import { changeNotice, REPEAT_IS_SAFE } from '../../src/services/rentABuddyBookingErrors';
import { webState } from '../../src/lib/spokenOnWeb.ts';

interface QuizStep {
  id: string;
  question: string;
  options: Array<{ label: string; value: string }>;
  multi?: boolean;
}

const STEPS: QuizStep[] = [
  {
    id: 'need',
    question: "What do you need a Buddy for?",
    options: [
      { label: 'City exploration', value: 'city' },
      { label: 'Language help', value: 'language' },
      { label: 'Nightlife guide', value: 'nightlife' },
      { label: 'Content and photos', value: 'content' },
      { label: 'Airport arrival', value: 'arrival' },
      { label: 'Group adventure', value: 'group' },
      { label: 'Custom request', value: 'custom' },
    ],
  },
  {
    id: 'vibe',
    question: "What’s your travel vibe?",
    options: [
      { label: 'Chill and relaxed', value: 'chill' },
      { label: 'Social and outgoing', value: 'social' },
      { label: 'Adventurous', value: 'adventurous' },
      { label: 'Professional', value: 'professional' },
      { label: 'Flexible', value: 'flexible' },
    ],
  },
  {
    id: 'energy',
    question: "What Buddy energy do you prefer?",
    options: [
      { label: 'Low-key and calm', value: 'low' },
      { label: 'Balanced', value: 'medium' },
      { label: 'High energy', value: 'high' },
    ],
  },
  {
    id: 'language',
    question: "Do you need a specific language?",
    options: [
      { label: 'English only', value: 'English' },
      { label: 'Spanish', value: 'Spanish' },
      { label: 'Japanese', value: 'Japanese' },
      { label: 'French', value: 'French' },
      { label: 'Mandarin', value: 'Mandarin' },
      { label: 'Any language is fine', value: '' },
    ],
  },
  {
    id: 'budget',
    question: "What’s your hourly budget?",
    options: [
      { label: 'Under $20/hr', value: '0-20' },
      { label: '$20 to $40/hr', value: '20-40' },
      { label: '$40 to $70/hr', value: '40-70' },
      { label: 'Flexible', value: 'flexible' },
    ],
  },
  {
    id: 'bookingLength',
    question: "How long will you need them?",
    options: [
      { label: 'Under 2 hours', value: 'under_2h' },
      { label: 'Half day (3 to 5 hours)', value: 'half_day' },
      { label: 'Full day', value: 'full_day' },
    ],
  },
  {
    id: 'safety',
    question: "Any safety preferences?",
    options: [
      { label: 'Public meetups only', value: 'public_only' },
      { label: 'Verified Buddies only', value: 'verified_only' },
      { label: 'No specific preferences', value: 'none' },
    ],
    multi: true,
  },
];

function parseBudget(val: string): { min: number | undefined; max: number | undefined } {
  if (val === 'flexible' || !val) return { min: undefined, max: undefined };
  const [minStr, maxStr] = val.split('-');
  return { min: Number(minStr) || undefined, max: Number(maxStr) || undefined };
}

export default function MatchQuiz() {
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const [loading, setLoading] = useState(false);

  const currentStep = STEPS[step];
  const currentAnswer = answers[currentStep.id];

  function select(value: string) {
    if (currentStep.multi) {
      const prev = (currentAnswer as string[] | undefined) ?? [];
      if (value === 'none') {
        setAnswers((a) => ({ ...a, [currentStep.id]: ['none'] }));
      } else {
        const without = prev.filter((v) => v !== 'none');
        const toggled = without.includes(value) ? without.filter((v) => v !== value) : [...without, value];
        setAnswers((a) => ({ ...a, [currentStep.id]: toggled }));
      }
    } else {
      setAnswers((a) => ({ ...a, [currentStep.id]: value }));
    }
  }

  function isSelected(value: string): boolean {
    if (currentStep.multi) {
      return ((currentAnswer as string[] | undefined) ?? []).includes(value);
    }
    return currentAnswer === value;
  }

  const hasAnswer = currentStep.multi
    ? ((currentAnswer as string[] | undefined) ?? []).length > 0
    : currentAnswer !== undefined;

  const next = useCallback(async () => {
    if (step < STEPS.length - 1) {
      setStep((s) => s + 1);
    } else {
      setLoading(true);
      try {
        const safetyArr = (answers.safety as string[] | undefined) ?? [];
        const budgetStr = answers.budget as string | undefined;
        const { min: budgetMinUsd, max: budgetMaxUsd } = budgetStr ? parseBudget(budgetStr) : { min: undefined, max: undefined };

        const prefs = {
          need: (answers.need as string) || null,
          vibe: (answers.vibe as string) || null,
          energy: (answers.energy as string) || null,
          language: (answers.language as string) || null,
          budgetMinUsd: budgetMinUsd ?? null,
          budgetMaxUsd: budgetMaxUsd ?? null,
          bookingLength: (answers.bookingLength as string) || null,
          publicOnly: safetyArr.includes('public_only'),
          safetyPrefs: { verifiedOnly: safetyArr.includes('verified_only') },
          rawAnswers: Object.fromEntries(
            Object.entries(answers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])
          ),
        };

        const saved = await saveMatchPreferences(prefs);
        if (!saved.ok) { Alert.alert(...changeNotice(saved, 'Could not save', 'Your answers were not saved. Please try again.', REPEAT_IS_SAFE)); return; }
        router.replace({ pathname: '/(rent-a-buddy)/marketplace', params: {
          fromQuiz: '1', ...(prefs.need ? { category: prefs.need } : {}), ...(prefs.language ? { language: prefs.language } : {}),
          ...(budgetMaxUsd ? { budget: String(budgetMaxUsd) } : {}), ...(prefs.safetyPrefs.verifiedOnly ? { verified: '1' } : {}),
        } } as any);
      } catch (err: any) {
        Alert.alert('There was a problem', bookingErrorCopy(err?.message, 'Something went wrong'));
      } finally {
        setLoading(false);
      }
    }
  }, [step, answers]);

  const { width, fontScale } = useWindowDimensions();
  const size = Math.round(Math.min(44, Math.max(31, (Math.min(width, 720) - 40) / 8.6)) / Math.max(1, Math.min(fontScale, 1.3)));

  return (
    <View style={[s.root, { paddingTop: insets.top + 8 }]}>
      <FrontStatusBar style="light" />
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" style={({ pressed }) => [s.backBtn, pressed && s.pressed]} onPress={() => step > 0 ? setStep((prev) => prev - 1) : returnToPreviousScreen('/(rent-a-buddy)/marketplace')}>
          <ArrowLeft size={23} strokeWidth={2.2} color={brand.paper} />
        </Pressable>
        <Text style={s.stepLabel}>Step {step + 1} of {STEPS.length}</Text>
      </View>

      <View style={s.progress} aria-hidden>
        {STEPS.map((q, i) => <View key={q.id} style={[s.part, i < step && s.done, i === step && s.now]} />)}
      </View>

      <ScrollView style={s.body} contentContainerStyle={s.bodyContent} showsVerticalScrollIndicator={false}>
        <Text key={currentStep.id} accessibilityRole="header" style={[displayText(size), s.question]}>{currentStep.question}</Text>
        {currentStep.multi && <Text style={s.hint}>Choose all that matter to you.</Text>}

        <View style={s.options}>
          {currentStep.options.map((opt) => {
            const on = isSelected(opt.value);
            return (
              <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} {...webState({ selected: on })}
                key={opt.value}
                style={({ pressed }) => [s.option, on && s.optionSelected, pressed && s.pressed]}
                onPress={() => select(opt.value)}
              >
                <Text style={[s.optionLabel, on && s.optionLabelSelected]}>{opt.label}</Text>
                <View style={s.mark}>{on && <Check size={24} strokeWidth={2.8} color={brand.ink} />}</View>
              </Pressable>
            );
          })}
        </View>
      </ScrollView>

      <View style={[s.footer, { paddingBottom: insets.bottom + 14 }]}>
        <Pressable accessibilityRole="button"
          style={({ pressed }) => [s.continueBtn, (!hasAnswer || loading) && s.continueBtnDisabled, pressed && s.pressed]}
          onPress={next}
          disabled={!hasAnswer || loading}
        >
          <Text style={[s.continueBtnLabel, (!hasAnswer || loading) && s.continueBtnLabelDisabled]}>
            {loading ? 'Saving…' : step < STEPS.length - 1 ? 'Continue' : 'Find My Buddy'}
          </Text>
          {!loading && <ArrowRight size={22} strokeWidth={2.4} color={hasAnswer ? brand.ink : brand.onInk} />}
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.ink },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, width: '100%', maxWidth: 720, alignSelf: 'center' },
  backBtn: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: '#26262B' },
  stepLabel: { ...voice.button, color: brand.paper },
  progress: { flexDirection: 'row', gap: 6, paddingHorizontal: 20, paddingTop: 18, width: '100%', maxWidth: 720, alignSelf: 'center' },
  part: { flex: 1, height: 7, borderRadius: 4, backgroundColor: brand.inkLine },
  done: { backgroundColor: brand.paper },
  now: { backgroundColor: brand.orange },
  body: { flex: 1 },
  bodyContent: { paddingHorizontal: 16, paddingTop: 26, paddingBottom: 28, width: '100%', maxWidth: 720, alignSelf: 'center' },
  question: { color: brand.paper, paddingHorizontal: 4 },
  hint: { fontSize: 16, lineHeight: 22, letterSpacing: -0.3, color: brand.onInk, paddingHorizontal: 4, paddingTop: 8 },
  options: { gap: 9, paddingTop: 24 },
  option: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 32, paddingLeft: 26, paddingRight: 20, paddingVertical: 14, backgroundColor: '#26262B' },
  optionSelected: { backgroundColor: brand.paper },
  mark: { width: 24 },
  optionLabel: { ...voice.card, fontSize: 19, lineHeight: 24, color: brand.paper, flex: 1 },
  optionLabelSelected: { color: brand.ink },
  footer: { paddingHorizontal: 16, paddingTop: 10, width: '100%', maxWidth: 720, alignSelf: 'center' },
  continueBtn: { minHeight: 60, borderRadius: 30, paddingHorizontal: 26, paddingVertical: 15, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: brand.orange },
  continueBtnDisabled: { backgroundColor: '#26262B' },
  continueBtnLabel: { ...voice.button, fontSize: 18, lineHeight: 23, fontWeight: '800', color: brand.ink, flexShrink: 1 },
  continueBtnLabelDisabled: { color: brand.onInk },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
