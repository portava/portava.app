import React, { useState, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet, ScrollView, Alert,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CheckCircle } from 'lucide-react-native'; import { ArrowLeft, ArrowRight } from '../../src/components/icons/directional';
import { color, space, radius, type as t } from '../../src/theme/tokens';
import { saveMatchPreferences, bookingErrorCopy } from '../../src/services/rentABuddy';
import { changeNotice, REPEAT_IS_SAFE } from '../../src/services/rentABuddyBookingErrors'; import { formatUsd, tr } from '../../src/i18n/index.ts';

interface QuizStep {
  id: string;
  question: string;
  options: Array<{ label: string; value: string; emoji?: string }>;
  multi?: boolean;
}

const STEPS: QuizStep[] = [
  {
    id: 'need',
    question: tr('buddy.whatDoNeedBuddy'),
    options: [
      { label: tr('buddy.cityExploration'), value: 'city', emoji: '🗺️' },
      { label: tr('buddy.languageHelp'), value: 'language', emoji: '🗣️' },
      { label: tr('buddy.nightlifeGuide2'), value: 'nightlife', emoji: '🌃' },
      { label: tr('buddy.contentPhotos'), value: 'content', emoji: '📸' },
      { label: tr('buddy.airportArrival2'), value: 'arrival', emoji: '✈️' },
      { label: tr('buddy.groupAdventure'), value: 'group', emoji: '👥' },
      { label: tr('buddy.customRequest2'), value: 'custom', emoji: '✨' },
    ],
  },
  {
    id: 'vibe',
    question: tr('buddy.whatsYourTravelVibe'),
    options: [
      { label: tr('buddy.chillRelaxed'), value: 'chill', emoji: '😌' },
      { label: tr('buddy.socialOutgoing'), value: 'social', emoji: '🎉' },
      { label: tr('buddy.adventurous'), value: 'adventurous', emoji: '🏄' },
      { label: tr('buddy.professional'), value: 'professional', emoji: '💼' },
      { label: tr('buddy.flexible'), value: 'flexible', emoji: '🌊' },
    ],
  },
  {
    id: 'energy',
    question: tr('buddy.whatBuddyEnergyDoPrefer'),
    options: [
      { label: tr('buddy.lowKeyCalm'), value: 'low', emoji: '🌿' },
      { label: tr('buddy.balanced'), value: 'medium', emoji: '☯️' },
      { label: tr('buddy.highEnergy'), value: 'high', emoji: '⚡' },
    ],
  },
  {
    id: 'language',
    question: tr('buddy.doNeedSpecificLanguage'),
    options: [
      { label: tr('buddy.englishOnly'), value: 'English', emoji: '🇬🇧' },
      { label: tr('buddy.spanish'), value: 'Spanish', emoji: '🇪🇸' },
      { label: tr('buddy.japanese'), value: 'Japanese', emoji: '🇯🇵' },
      { label: tr('buddy.french'), value: 'French', emoji: '🇫🇷' },
      { label: tr('buddy.mandarin'), value: 'Mandarin', emoji: '🇨🇳' }, { label: tr('buddy.vietnamese'), value: 'Vietnamese', emoji: '🇻🇳' }, { label: tr('buddy.arabic'), value: 'Arabic', emoji: '💬' },
      { label: tr('buddy.anyLanguageIsFine'), value: '', emoji: '🌍' },
    ],
  },
  {
    id: 'budget',
    question: tr('buddy.whatsYourHourlyBudget'),
    options: [
      { label: tr('buddy.underPerHour', { price: formatUsd(20) }), value: '0-20', emoji: '💚' },
      { label: tr('buddy.betweenPerHour', { from: formatUsd(20), to: formatUsd(40) }), value: '20-40', emoji: '💛' },
      { label: tr('buddy.betweenPerHour', { from: formatUsd(40), to: formatUsd(70) }), value: '40-70', emoji: '🧡' },
      { label: tr('buddy.flexible'), value: 'flexible', emoji: '💸' },
    ],
  },
  {
    id: 'bookingLength',
    question: tr('buddy.howLongWillNeedThem'),
    options: [
      { label: tr('buddy.under2Hours'), value: 'under_2h', emoji: '⏱️' },
      { label: tr('buddy.halfDay35h'), value: 'half_day', emoji: '🌅' },
      { label: tr('buddy.fullDay'), value: 'full_day', emoji: '☀️' },
    ],
  },
  {
    id: 'safety',
    question: tr('buddy.anySafetyPreferences'),
    options: [
      { label: tr('buddy.publicMeetupsOnly'), value: 'public_only', emoji: '🏙️' },
      { label: tr('buddy.verifiedBuddiesOnly2'), value: 'verified_only', emoji: '✅' },
      { label: tr('buddy.noSpecificPreferences'), value: 'none', emoji: '🤝' },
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
        if (!saved.ok) { Alert.alert(...changeNotice(saved, tr('buddy.couldNotSave'), tr('buddy.yourAnswersWereNotSavedPleaseTry'), REPEAT_IS_SAFE)); return; }
        router.replace({ pathname: '/(rent-a-buddy)/marketplace', params: {
          fromQuiz: '1', ...(prefs.need ? { category: prefs.need } : {}), ...(prefs.language ? { language: prefs.language } : {}),
          ...(budgetMaxUsd ? { budget: String(budgetMaxUsd) } : {}), ...(prefs.safetyPrefs.verifiedOnly ? { verified: '1' } : {}),
        } } as any);
      } catch (err: any) {
        Alert.alert(tr('common.error'), bookingErrorCopy(err?.message, tr('common.somethingWentWrong')));
      } finally {
        setLoading(false);
      }
    }
  }, [step, answers]);

  const progress = (step + 1) / STEPS.length;

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} style={s.backBtn} onPress={() => step > 0 ? setStep((prev) => prev - 1) : router.back()}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={s.stepLabel}>{tr('buddy.stepOf', { step: step + 1, count: STEPS.length })}</Text>
      </View>

      <View style={s.progressBar}>
        <View style={[s.progressFill, { width: `${progress * 100}%` as any }]} />
      </View>

      <ScrollView style={s.body} contentContainerStyle={s.bodyContent} showsVerticalScrollIndicator={false}>
        <Text style={s.question}>{currentStep.question}</Text>

        <View style={s.options}>
          {currentStep.options.map((opt) => (
            <Pressable
              key={opt.value}
              style={[s.option, isSelected(opt.value) && s.optionSelected]}
              onPress={() => select(opt.value)}
            >
              {opt.emoji ? <Text style={s.emoji}>{opt.emoji}</Text> : null}
              <Text style={[s.optionLabel, isSelected(opt.value) && s.optionLabelSelected]}>
                {opt.label}
              </Text>
              {isSelected(opt.value) && (
                <CheckCircle size={18} color={color.deep} />
              )}
            </Pressable>
          ))}
        </View>
      </ScrollView>

      <View style={[s.footer, { paddingBottom: insets.bottom + space.md }]}>
        <Pressable
          style={[s.continueBtn, (!hasAnswer || loading) && s.continueBtnDisabled]}
          onPress={next}
          disabled={!hasAnswer || loading}
        >
          <Text style={s.continueBtnLabel}>
            {loading ? tr('common.saving') : step < STEPS.length - 1 ? tr('common.continue') : tr('buddy.findMyBuddy')}
          </Text>
          {!loading && <ArrowRight size={18} color="#fff" />}
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md },
  backBtn: { padding: space.sm, marginEnd: space.md },
  stepLabel: { ...t.small, color: color.mute },
  progressBar: { height: 4, backgroundColor: color.haze, marginHorizontal: space.lg },
  progressFill: { height: 4, backgroundColor: color.deep, borderRadius: 2 },
  body: { flex: 1 },
  bodyContent: { padding: space.xl, paddingBottom: space.xxxl },
  question: { ...t.heading, color: color.ink, marginBottom: space.xl },
  options: { gap: space.md },
  option: {
    flexDirection: 'row', alignItems: 'center', padding: space.lg,
    borderRadius: radius.md, borderWidth: 1.5, borderColor: color.haze,
    backgroundColor: color.paper,
  },
  optionSelected: { borderColor: color.deep, backgroundColor: `${color.deep}12` },
  emoji: { fontSize: 22, marginEnd: space.md },
  optionLabel: { ...t.body, color: color.ink, flex: 1 },
  optionLabelSelected: { color: color.deep, fontWeight: '600' },
  footer: { padding: space.lg, backgroundColor: color.paper },
  continueBtn: { backgroundColor: color.deep, borderRadius: radius.md, paddingVertical: space.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  continueBtnDisabled: { opacity: 0.4 },
  continueBtnLabel: { ...t.body, color: '#fff', fontWeight: '700', flexShrink: 1 },
});
