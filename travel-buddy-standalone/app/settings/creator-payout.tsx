import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { useSession } from '../../src/context/SessionContext';
import { freshToken, isCurrentSessionToken } from '../../src/services/apiToken';
import { color, space } from '../../src/theme/tokens';

const checkStates = { met: 'Confirmed', not_met: 'Requirement unmet', unknown: 'Unconfirmed' } as const;
interface Answer {
  status: 'on_hold' | 'awaiting_confirmation';
  payable: false;
  reason: string;
  checklist: { id: string; label: string; state: keyof typeof checkStates }[];
  nextSteps: string[];
  appeal: { pathname: '/appeals'; targetType: 'creator_payout_eligibility'; targetId: string };
}
type Load = { state: 'loading' | 'off' | 'error' | 'signed_out' } | { state: 'ready'; answer: Answer };

function validAnswer(value: Answer | undefined, owner: string): value is Answer {
  return !!value && ['on_hold', 'awaiting_confirmation'].includes(value.status)
    && value.payable === false && typeof value.reason === 'string'
    && value.appeal?.pathname === '/appeals' && value.appeal.targetType === 'creator_payout_eligibility'
    && value.appeal.targetId === owner && Array.isArray(value.checklist) && value.checklist.length > 0
    && value.checklist.every(item => item && typeof item.id === 'string' && typeof item.label === 'string'
      && Object.prototype.hasOwnProperty.call(checkStates, item.state))
    && Array.isArray(value.nextSteps) && value.nextSteps.every(step => typeof step === 'string');
}

export default function CreatorPayoutScreen() {
  const { userId } = useSession();
  // Remount on account changes so a new session never paints the previous checklist.
  return <CreatorPayout key={userId ?? ''} owner={userId} />;
}

function CreatorPayout({ owner }: { owner: string | null }) {
  const [result, setResult] = useState<Load>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useFocusEffect(useCallback(() => {
    let active = true;
    const controller = new AbortController();
    setResult({ state: owner ? 'loading' : 'signed_out' });
    if (owner) {
      void (async () => {
        const token = await freshToken();
        if (!active) return;
        if (!token || !await isCurrentSessionToken(owner, token)) { if (active) setResult({ state: 'signed_out' }); return; }
        const response = await fetch(`${process.env.EXPO_PUBLIC_API_BASE_URL ?? ''}/api/creator-economy/me/payout-eligibility`, {
          headers: { Authorization: `Bearer ${token}` }, signal: controller.signal,
        });
        const body = await response.json();
        if (!active) return;
        const sameSession = await isCurrentSessionToken(owner, token);
        if (!active) return;
        if (!sameSession) { setResult({ state: 'signed_out' }); return; }
        if (response.ok && validAnswer(body?.payoutEligibility, owner)) setResult({ state: 'ready', answer: body.payoutEligibility });
        else if (response.status === 404 && body?.error === 'feature_disabled') setResult({ state: 'off' });
        else setResult({ state: response.status === 401 ? 'signed_out' : 'error' });
      })().catch(() => { if (active) setResult({ state: 'error' }); });
    }
    return () => { active = false; controller.abort(); };
  }, [owner, attempt]));

  return <View style={styles.page}>
    <AppHeader variant="detail" title="Creator payout eligibility" onBack={router.back} />
    <ScrollView contentContainerStyle={styles.content}>
      {result.state === 'loading' && <ActivityIndicator accessibilityLabel="Loading eligibility" />}
      {result.state === 'signed_out' && <Text>Sign in to view your checklist.</Text>}
      {result.state === 'off' && <Text>The creator pilot is currently closed.</Text>}
      {result.state === 'error' && <><Text>Your checklist could not be loaded.</Text>
        <Pressable accessibilityRole="button" onPress={() => setAttempt(n => n + 1)}><Text style={styles.link}>Try again</Text></Pressable></>}
      {result.state === 'ready' && <>
        <Text style={styles.heading}>{result.answer.status === 'on_hold' ? 'Eligibility on hold' : 'Awaiting confirmation'}</Text>
        <Text>{result.answer.reason}</Text>
        <Text>This pilot is invite-only. Creator payouts are disabled.</Text>
        {result.answer.checklist.map(item => <View key={item.id} style={styles.row}>
          <Text style={styles.label}>{item.label}</Text><Text>{checkStates[item.state]}</Text>
        </View>)}
        <Text style={styles.heading}>Next steps</Text>
        {result.answer.nextSteps.map(step => <Text key={step}>{step}</Text>)}
        <Pressable accessibilityRole="button" onPress={() => router.push({
          pathname: '/appeals', params: { targetType: result.answer.appeal.targetType, targetId: result.answer.appeal.targetId },
        })}><Text style={styles.link}>Appeal this assessment</Text></Pressable>
      </>}
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper },
  content: { padding: space.lg, gap: 14 },
  heading: { fontSize: 19, fontWeight: '600', color: color.ink },
  row: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  label: { flex: 1 },
  link: { color: color.deep, paddingVertical: 12, fontWeight: '600' },
});
