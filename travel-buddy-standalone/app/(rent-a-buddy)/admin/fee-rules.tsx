import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, StyleSheet, Pressable, TextInput, Alert, ActivityIndicator,
} from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Save, DollarSign, Percent } from 'lucide-react-native'; import { ArrowLeft } from '../../../src/components/icons/directional';
import { color, space, radius, type as t } from '../../../src/theme/tokens';
import { TravelButton, TravelLoadingState, TravelErrorState } from '../../../src/components/primitives';
import { supabase } from '../../../src/lib/supabase';
import { adminPatch } from '../../../src/services/adminApi'; import { answerWithin, READ_ANSWER_MS } from '../../../src/lib/answerWithin';


/**
 * A schedule row as the editor holds it.
 *
 * THE RATE IS BASIS POINTS. 1000 == 10 %. `platform_fee_percent` still exists
 * in the table as a rounded legacy mirror and is deliberately NOT part of this
 * shape: an integer percent cannot express 10.5 %, which is why migration 3601
 * moved the rate to basis points, and an editor that round-trips the mirror
 * would quietly put the lossy value back.
 */
interface FeeRule {
  buddy_level: string;
  platform_fee_basis_points: number;
  traveler_service_fee_usd: number; /** What stands in the two fields once somebody typed there. */ percentTyped?: string; feeTyped?: string;
  traveler_service_fee_pct: number;
  description?: string;
}

/**
 * The flat commission (owner decision 2026-10-04). A market override is
 * permitted only when separately approved, and it is set by product and market
 * in the checkout's commission policy, never on a level row (lead ruling P-6) —
 * the API refuses any other rate from this screen, and the fee resolver refuses
 * a level row the charge does not share. Shown here so the operator knows
 * before typing.
 */
const FLAT_COMMISSION_BASIS_POINTS = 1000;

const LEVEL_LABELS: Record<string, string> = {
  new: 'New Buddy',
  rising: 'Rising',
  pro: 'Pro',
  elite: 'Elite',
  city_ambassador: 'City Ambassador',
};

// Both requests end when no answer comes. Saving writes the rates below as
// they are, so the same save again changes nothing more.
const NO_READ = { data: null, error: new Error('Portava did not answer. Please try again.') };


async function loadFeeRules(): Promise<FeeRule[]> {
  const { data, error } = await answerWithin(READ_ANSWER_MS, async (signal) => supabase
    .from('rent_buddy_fee_rules')
    .select('buddy_level, platform_fee_basis_points, traveler_service_fee_usd, traveler_service_fee_pct')
    .order('buddy_level', { ascending: true }).abortSignal(signal), NO_READ);
  if (error) throw error;
  return (data ?? []) as FeeRule[];
}

async function saveFeeRules(rules: FeeRule[]) {
  // Neither saved nor refused is a third answer: `uncertain`.
  return adminPatch(
    '/api/rent-a-buddy/admin/fee-rules',
    // The names as the route reads them.
    {
      updates: rules.map((r) => ({
        buddyLevel: r.buddy_level,
        platformFeeBasisPoints: r.platform_fee_basis_points,
        travelerServiceFeeUsd: r.traveler_service_fee_usd,
        travelerServiceFeePct: r.traveler_service_fee_pct,
      })),
    },
    // The answer is judged by the caller, which
    // also reads the rates again.
  );
}

function RuleEditor({ rule, onChange }: { rule: FeeRule; onChange: (r: FeeRule) => void }) {
  // The text the operator is typing, kept separately from the stored rate so a
  // partially-typed "10." is not round-tripped through a number.
  const [percentText, setPercentText] = useState(asTyped(rule.platform_fee_basis_points / 100, 2));
  const [feeText, setFeeText] = useState(asTyped(rule.traveler_service_fee_usd, 2));
  const offFlat = rule.platform_fee_basis_points !== FLAT_COMMISSION_BASIS_POINTS;
  return (
    <View style={ed.wrap}>
      <Text style={ed.level}>{LEVEL_LABELS[rule.buddy_level] ?? rule.buddy_level}</Text>

      <View style={ed.fieldRow}>
        <View style={ed.field}>
          <Text style={ed.fieldLabel}>Platform fee % (stored as basis points)</Text>
          <View style={ed.inputRow}>
            <TextInput
              style={ed.input}
              keyboardType="decimal-pad"
              value={percentText}
              onChangeText={(v) => {
                setPercentText(v);
                const n = parseTypedNumber(v, 2);
                // An unparseable entry leaves the stored rate alone. Coercing
                // it to 0 — which `Number(v) || 0` did — turns a half-typed
                // keystroke into a 0 % commission the operator never chose.
                if (n === null || n < 0 || n > 100) { onChange({ ...rule, percentTyped: v }); return; } // and is not saved
                onChange({ ...rule, percentTyped: v, platform_fee_basis_points: Math.round(n * 100) });
              }}
            />
            <Percent size={14} color={color.mute} />
          </View>
        </View>

        <View style={ed.field}>
          <Text style={ed.fieldLabel}>Traveler fee $</Text>
          <View style={ed.inputRow}>
            <DollarSign size={14} color={color.mute} />
            <TextInput
              style={ed.input}
              keyboardType="decimal-pad"
              value={feeText}
              onChangeText={(v) => {
                setFeeText(v);
                const usd = parseTypedNumber(v, 2); // as beside it: what is no amount leaves the stored fee alone
                onChange(usd === null || usd < 0 ? { ...rule, feeTyped: v } : { ...rule, feeTyped: v, traveler_service_fee_usd: usd });
              }}
            />
          </View>
        </View>
      </View>

      <Text style={ed.example}>
        {rule.platform_fee_basis_points} basis points. Example {formatUsd(100)} booking: Buddy earns{' '}
        {formatUsd(((10000 - rule.platform_fee_basis_points) / 100).toFixed(2))} · Platform{' '}
        {formatUsd((rule.platform_fee_basis_points / 100).toFixed(2))} · Traveler pays{' '}
        {formatUsd((100 + rule.traveler_service_fee_usd).toFixed(2))}
      </Text>{rateProblem(rule) ? <Text style={[ed.example, { color: color.warn }]}>{rateProblem(rule)}</Text> : null}
      {offFlat ? (
        <Text style={ed.example}>
          This is not the flat {FLAT_COMMISSION_BASIS_POINTS / 100}% commission. Saving it will be
          refused: a market override requires separate approval and is set by product and market
          in the commission policy, not per level here.
        </Text>
      ) : null}
    </View>
  );
}

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { bookingErrorCopy, changeNotice, noReply, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors'; import { formatUsd, asTyped, numberNeeded, parseTypedNumber } from '../../../src/i18n/index.ts';

export default function FeeRulesEditor() {
  useRequireAdmin();
  const insets = useSafeAreaInsets();
  const [rules, setRules] = useState<FeeRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    loadFeeRules()
      .then(setRules)
      .catch((err) => setError(bookingErrorCopy(err?.message, 'Please try again.')))
      .finally(() => setLoading(false));
  }, []);

  const updateRule = useCallback((idx: number, updated: FeeRule) => {
    setRules((prev) => prev.map((r, i) => (i === idx ? updated : r)));
  }, []);

  const save = useCallback(async () => { const problem = rules.map(rateProblem).find((text) => text !== null); if (problem) { Alert.alert('Not saved', problem); return; }
    setSaving(true);
    const res = await saveFeeRules(rules);
    const now = noReply(res) ? await loadFeeRules().catch(() => null) : null;
    setSaving(false);
    if (res.ok) { Alert.alert('Saved', 'Fee rules updated successfully.'); return; }
    // The typed rates stay: they are either what is saved now, or still to be saved.
    const saved = now && rules.every((r) => now.some((n) => n.buddy_level === r.buddy_level && ([
      'platform_fee_basis_points', 'traveler_service_fee_usd', 'traveler_service_fee_pct',
    ] as const).every((k) => Number(n[k]) === Number(r[k]))));
    Alert.alert(...changeNotice(res, 'Error', undefined, !now ? REPEAT_IS_SAFE : saved
      ? 'Portava did not answer. The rules were read again and show what is saved now.'
      : 'Portava did not answer, and your changes are not saved yet. What you entered is still here, so you can save it again.'));
  }, [rules]);

  if (loading) return <TravelLoadingState label="Loading fee rules…" />;
  if (error) return <TravelErrorState title="Failed to load" sub={error} onRetry={() => { setLoading(true); setError(null); loadFeeRules().then(setRules).catch((e) => setError(bookingErrorCopy(e?.message, 'Please try again.'))).finally(() => setLoading(false)); }} />;

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} style={s.backBtn}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={s.title}>Fee Rules</Text>
        {saving && <ActivityIndicator size="small" color={color.deep} />}
      </View>

      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={[s.content, { paddingBottom: insets.bottom + space.xxxl }]} showsVerticalScrollIndicator={false}>
        <View style={s.notice}>
          <Text style={s.noticeText}>The commission is a flat {FLAT_COMMISSION_BASIS_POINTS / 100}% ({FLAT_COMMISSION_BASIS_POINTS} basis points) across all Buddy levels. Any other rate is refused here: a market override requires separate approval and is set by product and market in the commission policy, not per level. Changes take effect for new bookings; existing bookings keep the rate already stored on their ledger row.</Text>
        </View>

        {rules.map((rule, idx) => (
          <RuleEditor key={rule.buddy_level} rule={rule} onChange={(updated) => updateRule(idx, updated)} />
        ))}

        {rules.length === 0 && (
          <Text style={s.empty}>No fee rules found. Every fee-dependent screen will refuse until the schedule is seeded — check that the Rent-a-Buddy marketplace migration and 3601 have run.</Text>
        )}

        <Pressable
          style={[ed2.saveBtn, (saving || rules.length === 0) && ed2.saveBtnDisabled]}
          onPress={save}
          disabled={saving || rules.length === 0}
        >
          <Save size={16} color="#fff" />
          <Text style={ed2.saveBtnLabel}>{saving ? 'Saving…' : 'Save Fee Rules'}</Text>
        </Pressable>
      </FormScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn: { padding: space.xs },
  title: { ...t.heading, color: color.ink, flex: 1 },
  content: { padding: space.lg, gap: space.lg },
  notice: { backgroundColor: `${color.warn}12`, borderRadius: radius.md, padding: space.md },
  noticeText: { ...t.small, color: color.warn },
  empty: { ...t.body, color: color.mute, textAlign: 'center', marginTop: space.xxxl },
});

const ed2 = StyleSheet.create({
  saveBtn: { marginTop: space.lg, backgroundColor: color.deep, borderRadius: radius.md, paddingVertical: space.lg, flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'center' as const, gap: space.sm },
  saveBtnDisabled: { opacity: 0.4 },
  saveBtnLabel: { ...t.body, color: '#fff', fontWeight: '700' as const },
});

const ed = StyleSheet.create({
  wrap: { backgroundColor: color.paper, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.lg },
  level: { ...t.bodyStrong, color: color.ink, marginBottom: space.md },
  fieldRow: { flexDirection: 'row', gap: space.md, marginBottom: space.sm },
  field: { flex: 1 },
  fieldLabel: { ...t.small, color: color.mute, marginBottom: space.sm },
  inputRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: color.haze, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.md, gap: space.sm },
  input: { ...t.body, lineHeight: undefined, minHeight: 46, color: color.ink, flex: 1, paddingVertical: space.md },
  example: { ...t.small, color: color.mute, fontStyle: 'italic', marginTop: space.sm },
});

/** What to say about a level with a rate that is no number, or no percentage; null when both can be saved. */
function rateProblem(rule: FeeRule): string | null {
  const level = LEVEL_LABELS[rule.buddy_level] ?? rule.buddy_level;
  const percent = rule.percentTyped === undefined ? 0 : parseTypedNumber(rule.percentTyped, 2);
  if (percent === null || percent < 0 || percent > 100) return numberNeeded(`${level}, platform fee %`, 2);
  return rule.feeTyped !== undefined && (parseTypedNumber(rule.feeTyped, 2) ?? -1) < 0 ? numberNeeded(`${level}, traveler fee $`, 2) : null;
}
