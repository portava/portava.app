/**
 * TripBudgetSection — Trip detail budget block.
 *
 * Shows:
 *  - Manual budget row (owner/co-host only, editable by owner)
 *  - AI cost estimate bands when fetchCostEstimate returns available: true
 *  - Unavailable reason when available: false
 *  - "What if…" sandbox sheet for scenario planning
 *
 * Returns null entirely when fetchCostEstimate returns null (flag off).
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, Pressable, TextInput, Modal, ScrollView,
  ActivityIndicator, StyleSheet, KeyboardAvoidingView, Platform,
} from 'react-native';
import { DollarSign, Sliders, X, ChevronDown, ChevronUp } from 'lucide-react-native';
import { color, space, radius, type as t, shadow } from '../../theme/tokens.ts'; import { ltrInput } from '../../i18n/direction.ts';
import {
  fetchCostEstimate,
  fetchCostEstimateWithFx,
  readManualBudget,
  updateManualBudget,
  runBudgetSandbox,
  type CostEstimate,
  type CostEstimateResponse,
  type CostEstimateConverted,
  type SandboxResultAvailable,
  type ManualBudget,
  type ManualBudgetRead,
} from '../../services/tripIntel.ts'; import { formatDate, formatMoney, formatSpan, plainNumber, parseTypedNumber, asTyped, currencyDecimals, latinDigits, tr } from '../../i18n/index.ts'; import { shownCode } from '../../lib/shownCode.ts'; import { fromTo } from '../../lib/inLine.ts';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface TripBudgetSectionProps {
  tripId: string;
  /** True when the current user is the trip owner or a co-host. */
  isOwnerOrCohost: boolean;
  /** True when the current user is the trip owner (can write budget). */
  isOwner: boolean;
  /**
   * ISO-4217 home currency code (e.g. 'EUR', 'GBP'). When provided and the
   * server returns a converted figure, the budget section shows a secondary
   * FX band underneath the source-currency estimate. Always subordinate —
   * never replaces the source figure. `undefined` = no FX band.
   */
  homeCurrency?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatBand(low: number, high: number, currency: string): string {
  const fmt = (n: number) =>
    formatMoney(Math.round(n), currency, { maximumFractionDigits: 0 });
  return fromTo(fmt(low), fmt(high));
}

function formatCurrency(amount: number, currency = 'USD'): string {
  return formatMoney(Math.round(amount), currency, { maximumFractionDigits: 0 }); // rounded here: phones differ on a half (2.5 is $2 or $3)
}

// Exactly the server's BASELINE_CATEGORIES (domain/trips/services/tripBudgetIntel.ts), which
// POST /trips/:tripId/budget/sandbox validates `protectedCategories` against. The sheet offered
// accommodation / shopping / misc, so protecting one of them failed the whole scenario with
// "Could not run scenario".
const PROTECTED_CATEGORY_OPTIONS = [
  'lodging', 'food', 'transport', 'activities', 'nightlife', 'other',
] as const; const CATEGORY_WORD: Record<string, string> = { lodging: tr('tripPayments.spendLodging'), accommodation: tr('tripPayments.spendAccommodation'), food: tr('tripPayments.spendFood'), transport: tr('tripPayments.spendTransport'), activities: tr('tripPayments.spendActivities'), nightlife: tr('tripPayments.spendNightlife'), shopping: tr('tripPayments.spendShopping'), misc: tr('tripPayments.spendMisc'), other: tr('tripPayments.spendOther') };

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

const CONFIDENCE_TEXT: Record<string, string> = { high: tr('tripPayments.highConfidence'), medium: tr('tripPayments.mediumConfidence'), low: tr('tripPayments.lowConfidence') }; function ConfidenceChip({ confidence }: { confidence: string }) {
  const bg =
    confidence === 'high'   ? '#E8F5E9' :
    confidence === 'medium' ? '#FFF8E1' :
                              '#FBE9E7';
  const fg =
    confidence === 'high'   ? '#2E7D32' :
    confidence === 'medium' ? '#F57F17' :
                              '#BF360C';
  return (
    <View style={[styles.chip, { backgroundColor: bg }]}>
      <Text style={[styles.chipText, { color: fg }]}>{CONFIDENCE_TEXT[confidence] ?? shownCode(confidence)}</Text>
    </View>
  );
}

function BandRow({ label, band, currency }: { label: string; band: { low: number; mid: number; high: number }; currency: string }) {
  return (
    <View style={styles.bandRow}>
      <Text style={styles.bandLabel}>{label}</Text>
      <Text style={styles.bandValue}>{formatBand(band.low, band.high, currency)}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Sandbox sheet
// ---------------------------------------------------------------------------

/** The number pad of an iPhone has no minus sign. */
const WITH_MINUS = Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'numeric';

interface SandboxSheetProps {
  tripId: string; /** What the typed amounts are in. */ amountsIn: string;
  visible: boolean;
  onClose: () => void;
}

function WhatIfSandboxSheet({ tripId, amountsIn, visible, onClose }: SandboxSheetProps) {
  const [extraDays, setExtraDays] = useState('');
  const [dailyOverride, setDailyOverride] = useState('');
  const [budgetDelta, setBudgetDelta] = useState('');
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<SandboxResultAvailable | null>(null);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setExtraDays('');
    setDailyOverride('');
    setBudgetDelta('');
    setSelectedCategories([]);
    setResult(null);
    setError(null);
    setLoading(false);
  }

  function handleClose() {
    reset();
    onClose();
  }

  function toggleCategory(cat: string) {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    );
  }

  async function handleRun() {
    setLoading(true);
    setError(null);
    setResult(null);
    const params: Parameters<typeof runBudgetSandbox>[1] = {};
    // extraDays is a whole number from -90 to 90 on the server (z.number().int().min(-90).max(90)); "1.5" used
    // to be sent as 1.5, refused, and shown as "Could not run scenario". Say what is wrong instead of sending it.
    const edText = extraDays.trim();
    const ed = edText === '' ? NaN : Number(plainNumber(edText, 0));
    if (edText !== '' && (!Number.isInteger(ed) || Math.abs(ed) > 90)) {
      setLoading(false);
      setError(tr('tripPayments.extraDaysMustWholeNumberFrom90'));
      return;
    }
    const decimals = decimalsOf(amountsIn), delta = latinDigits(budgetDelta), less = /^\s*[-\u2212]/.test(delta);
    const daily = dailyOverride.trim() ? parseTypedNumber(dailyOverride, decimals) : 0;
    const change = delta.trim() ? parseTypedNumber(delta.replace(/^\s*[-\u2212]/, ''), decimals) : 0;
    if (daily === null || change === null || daily < 0 || change < 0) {
      setLoading(false);
      setError(tr('tripPayments.enterAmountsAsNumbers', { example: '150', other: decimals ? asTyped((150.5).toFixed(decimals), decimals) : '1500' }));
      return;
    }
    if (!isNaN(ed) && ed !== 0) params.extraDays = ed;
    if (daily > 0) params.dailySpendOverride = daily;
    if (change !== 0) params.budgetDelta = less ? -change : change;
    if (selectedCategories.length > 0) params.protectedCategories = selectedCategories;

    const res = await runBudgetSandbox(tripId, params);
    setLoading(false);
    if (!res || !res.available) {
      setError(tr('tripPayments.couldNotRunScenarioTryAgain'));
    } else {
      setResult(res as SandboxResultAvailable);
    }
  }

  const currency = result?.dailySpend ? 'USD' : 'USD'; // currency lives on estimate; sandbox doesn't carry it

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleClose}>
      <KeyboardAvoidingView
        style={styles.sandboxOverlay}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.sandboxSheet}>
          {/* Header */}
          <View style={styles.sandboxHeader}>
            <Text style={styles.sandboxTitle}>{tr('tripPayments.whatIf')}</Text>
            <Pressable onPress={handleClose} hitSlop={8} accessibilityLabel={tr('common.close')}>
              <X size={20} color={color.ink} />
            </Pressable>
          </View>
          <Text style={styles.sandboxSub}>{tr('tripPayments.adjustTripParametersSeeHowCostEstimate')}</Text>

          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {/* Inputs */}
            <View style={styles.sandboxInputGroup}>
              <Text style={styles.inputLabel}>{tr('tripPayments.extraDays')}</Text>
              <TextInput
                style={styles.sandboxInput}
                value={extraDays}
                onChangeText={setExtraDays}
                keyboardType={WITH_MINUS}
                placeholder={tr('tripPayments.forExample', { example: '2' })}
                placeholderTextColor={color.faint}
                accessibilityLabel={tr('tripPayments.extraDays')}
              />
            </View>

            <View style={styles.sandboxInputGroup}>
              <Text style={styles.inputLabel}>{tr('tripPayments.dailySpendOverrideAmount')}</Text>
              <TextInput
                style={styles.sandboxInput}
                value={dailyOverride}
                onChangeText={setDailyOverride}
                keyboardType="numeric"
                placeholder={tr('tripPayments.forExample', { example: '150' })}
                placeholderTextColor={color.faint}
                accessibilityLabel={tr('tripPayments.dailySpendOverride')}
              />
            </View>

            <View style={styles.sandboxInputGroup}>
              <Text style={styles.inputLabel}>{tr('tripPayments.budgetDeltaPositiveMoreNegativeLess')}</Text>
              <TextInput
                style={[styles.sandboxInput, ltrInput()]}
                value={budgetDelta}
                onChangeText={setBudgetDelta}
                keyboardType={WITH_MINUS}
                placeholder={tr('tripPayments.forExample', { example: '-200' })}
                placeholderTextColor={color.faint}
                accessibilityLabel={tr('tripPayments.budgetDelta')}
              />
            </View>

            <View style={styles.sandboxInputGroup}>
              <Text style={styles.inputLabel}>{tr('tripPayments.protectedCategoriesWontScaled')}</Text>
              <View style={styles.categoryRow}>
                {PROTECTED_CATEGORY_OPTIONS.map((cat) => {
                  const active = selectedCategories.includes(cat);
                  return (
                    <Pressable
                      accessibilityState={{ selected: Boolean(active) }}
                      key={cat}
                      style={[styles.catChip, active && styles.catChipActive]}
                      onPress={() => toggleCategory(cat)}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.catChipText, active && styles.catChipTextActive]}>
                        {CATEGORY_WORD[cat]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Result */}
            {result && (
              <View style={styles.sandboxResult}>
                <Text style={styles.sandboxResultTitle}>{tr('tripPayments.scenarioResult')}</Text>
                {result.dailySpend && (
                  <BandRow
                    label={tr('tripPayments.perDay')}
                    band={result.dailySpend}
                    currency={currency}
                  />
                )}
                {result.total && (
                  <BandRow
                    label={tr('tripPayments.totalTrip')}
                    band={result.total}
                    currency={currency}
                  />
                )}
                {result.days != null && (
                  <Text style={styles.sandboxResultNote}>
                    {tr('tripPayments.basedOn', { span: formatSpan(result.days, 'day', 'long') })}
                  </Text>
                )}
                {result.notes && result.notes.length > 0 && (
                  <Text style={styles.sandboxResultNote}>{result.notes[0]}</Text>
                )}
              </View>
            )}

            {error && (
              <View style={styles.sandboxError}>
                <Text style={styles.sandboxErrorText}>{error}</Text>
              </View>
            )}
          </ScrollView>

          <Pressable
            accessibilityLabel={tr('tripPayments.runScenario')}
            accessibilityState={{ busy: Boolean(loading) }}
            style={[styles.sandboxRunBtn, loading && { opacity: 0.6 }]}
            onPress={handleRun}
            disabled={loading}
            accessibilityRole="button"
          >
            {loading
              ? <ActivityIndicator color={color.onInk} size="small" />
              : <Text style={styles.sandboxRunBtnText}>{tr('tripPayments.runScenario')}</Text>}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Breakdown edit sheet
// ---------------------------------------------------------------------------

const BREAKDOWN_CATEGORIES = [
  'accommodation', 'food', 'transport', 'activities', 'shopping', 'misc',
] as const; const categoryLabel = (cat: string) => { const word = CATEGORY_WORD[cat] ?? shownCode(cat); return word.charAt(0).toUpperCase() + word.slice(1); };

interface BreakdownEditSheetProps {
  visible: boolean;
  initialBreakdown: Record<string, number> | null;
  currency: string;
  /** The owner's currently saved totalBudget, used to show a delta indicator. */
  currentTotal?: number | null;
  onClose: () => void;
  onSave: (breakdown: Record<string, number>) => Promise<boolean>;
}

function BreakdownEditSheet({
  visible, initialBreakdown, currency, currentTotal, onClose, onSave,
}: BreakdownEditSheetProps) {
  const [values, setValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const cat of BREAKDOWN_CATEGORIES) {
      init[cat] = initialBreakdown?.[cat] != null ? asTyped(initialBreakdown[cat]!, decimalsOf(currency)) : '';
    }
    return init;
  });
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  // Re-initialise when sheet is opened with new data.
  useEffect(() => {
    if (visible) {
      setFailed(false);
      const init: Record<string, string> = {};
      for (const cat of BREAKDOWN_CATEGORIES) {
        init[cat] = initialBreakdown?.[cat] != null ? asTyped(initialBreakdown[cat]!, decimalsOf(currency)) : '';
      }
      setValues(init);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  function handleChange(cat: string, raw: string) {
    setValues((prev) => ({ ...prev, [cat]: raw }));
  }

  async function handleSave() {
    const breakdown: Record<string, number> = {};
    for (const cat of BREAKDOWN_CATEGORIES) {
      if (!values[cat]?.trim()) continue;
      const amount = parseTypedNumber(values[cat], decimalsOf(currency));
      if (amount === null || amount < 0) { setFailed(true); return; } // left out, it would be deleted
      breakdown[cat] = amount;
    }
    setFailed(false);
    setSaving(true);
    const confirmed = await onSave(breakdown);
    setSaving(false);
    if (confirmed) onClose();
    else setFailed(true);
  }

  const fmt = (n: number) =>
    formatMoney(Math.round(n), currency, { maximumFractionDigits: 0 });

  const total = BREAKDOWN_CATEGORIES.reduce((acc, cat) => acc + Math.max(0, parseTypedNumber(values[cat], decimalsOf(currency)) ?? 0), 0);

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.sandboxOverlay}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.sandboxSheet}>
          {/* Header */}
          <View style={styles.sandboxHeader}>
            <Text style={styles.sandboxTitle}>{tr('tripPayments.budgetBreakdown')}</Text>
            <Pressable onPress={onClose} hitSlop={8} accessibilityLabel={tr('common.close')}>
              <X size={20} color={color.ink} />
            </Pressable>
          </View>
          <Text style={styles.sandboxSub}>
            {tr('tripPayments.enterPlannedAmountsPerCategoryLeave')}
          </Text>

          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            {BREAKDOWN_CATEGORIES.map((cat) => (
              <View key={cat} style={styles.sandboxInputGroup}>
                <Text style={styles.inputLabel}>
                  {categoryLabel(cat)}
                </Text>
                <TextInput
                  style={styles.sandboxInput}
                  editable={!saving}
                  value={values[cat]}
                  onChangeText={(v) => handleChange(cat, v)}
                  keyboardType="numeric"
                  placeholder={tr('tripPayments.forExample', { example: '500' })}
                  placeholderTextColor={color.faint}
                  accessibilityLabel={tr('tripPayments.budget', { category: CATEGORY_WORD[cat]! })}
                />
              </View>
            ))}

            {total > 0 && (
              <View style={styles.breakdownTotalRow}>
                <Text style={styles.breakdownTotalLabel}>{tr('tripPayments.totalEntered')}</Text>
                <View style={styles.breakdownTotalRight}>
                  <Text style={styles.breakdownTotalValue}>{fmt(total)}</Text>
                  {currentTotal != null && (() => {
                    const delta = total - currentTotal;
                    const isMatch = Math.abs(delta) < 1;
                    const label = isMatch
                      ? tr('tripPayments.budget2')
                      : delta > 0
                        ? tr('tripPayments.over', { delta: fmt(delta) })
                        : tr('tripPayments.under', { delta: fmt(Math.abs(delta)) });
                    const labelStyle = isMatch
                      ? styles.deltaMatch
                      : delta > 0
                        ? styles.deltaOver
                        : styles.deltaUnder;
                    return (
                      <Text style={[styles.deltaText, labelStyle]}>{label}</Text>
                    );
                  })()}
                </View>
              </View>
            )}
          </ScrollView>

          {failed && <Text accessibilityRole="alert" style={styles.sandboxErrorText}>{SAVE_UNCONFIRMED}</Text>}
          <Pressable
            accessibilityLabel={tr('tripPayments.saveBreakdown')}
            accessibilityState={{ busy: Boolean(saving) }}
            style={[styles.sandboxRunBtn, saving && { opacity: 0.6 }]}
            onPress={handleSave}
            disabled={saving}
            accessibilityRole="button"
          >
            {saving
              ? <ActivityIndicator color={color.onInk} size="small" />
              : <Text style={styles.sandboxRunBtnText}>{tr('tripPayments.saveBreakdown')}</Text>}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Manual budget row
// ---------------------------------------------------------------------------

const SAVE_UNCONFIRMED = tr('tripPayments.yourBudgetChangeNotConfirmedCheckAmount');

function ManualBudgetRow({
  budget, isOwner, onSave,
}: {
  budget: ManualBudget | null;
  isOwner: boolean;
  onSave: (amount: number | null) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(budget?.totalBudget != null ? asTyped(budget.totalBudget, decimalsOf(budget.currency)) : '');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<TextInput>(null);

  useEffect(() => {
    setValue(budget?.totalBudget != null ? asTyped(budget.totalBudget, decimalsOf(budget.currency)) : '');
  }, [budget?.totalBudget]);

  async function handleBlur() {
    setEditing(false);
    setFailed(false);
    const newAmount = parseTypedNumber(value, decimalsOf(currency));
    if (value.trim() && (newAmount === null || newAmount < 0)) { setFailed(true); return; } // no amount: the budget stays as it is
    const current = budget?.totalBudget ?? null;
    if (newAmount === current || value === shown) return; // untouched: a stored 100.555 is not to become the 100.56 that the field shows
    setSaving(true);
    const confirmed = await onSave(newAmount);
    setFailed(!confirmed);
    setSaving(false);
  }

  const currency = budget?.currency ?? 'USD', shown = budget?.totalBudget != null ? asTyped(budget.totalBudget, decimalsOf(budget.currency)) : null;

  return (
    <>
      <View style={styles.manualRow}>
        <Text style={styles.manualLabel}>{tr('tripPayments.budget3')}</Text>
        {isOwner ? (
          editing ? (
            <TextInput
              ref={inputRef}
              style={styles.manualInput}
              value={value}
              onChangeText={setValue}
              keyboardType="numeric"
              onBlur={handleBlur}
              placeholder={tr('tripPayments.enterAmount')}
              placeholderTextColor={color.faint}
              accessibilityLabel={tr('tripPayments.tripBudgetAmount')}
            />
          ) : (
            <Pressable
              style={styles.manualValueBtn}
              disabled={saving}
              accessibilityState={{ busy: saving, disabled: saving }}
              onPress={() => { setEditing(true); }}
              accessibilityRole="button"
              accessibilityLabel={tr('tripPayments.editTripBudget')}
            >
              {saving
                ? <ActivityIndicator size="small" color={color.mute} />
                : (
                  <Text style={styles.manualValue}>
                    {budget?.totalBudget != null
                      ? formatCurrency(budget.totalBudget, currency)
                      : tr('tripPayments.tapToSetBudget')}
                  </Text>
                )}
            </Pressable>
          )
        ) : (
          <Text style={styles.manualValue}>
            {budget?.totalBudget != null
              ? formatCurrency(budget.totalBudget, currency)
              : '—'}
          </Text>
        )}
      </View>
      {failed && <Text accessibilityRole="alert" style={styles.sandboxErrorText}>{SAVE_UNCONFIRMED}</Text>}
    </>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

/** Why there is no estimate, by the server's code for it. */
const NO_ESTIMATE: Record<string, string> = {
  dates_not_set: tr('tripPayments.addDatesToSeeEstimate'),
  invalid_dates: tr('tripPayments.checkDatesLastBeforeFirst'),
};

export function TripBudgetSection(props: TripBudgetSectionProps) {
  // Trip Detail owns the viewer/focus lifetime. Only a different trip or
  // home currency needs a new estimate when the member role resolves.
  return <TripEstimate key={JSON.stringify([props.tripId, props.homeCurrency])} {...props} />;
}

function TripEstimate({ tripId, homeCurrency, isOwnerOrCohost, isOwner }: TripBudgetSectionProps) {
  const [quote, setQuote] = useState<CostEstimateResponse | null>();
  useEffect(() => {
    let active = true;
    const read = homeCurrency
      ? fetchCostEstimateWithFx(tripId, homeCurrency)
      : fetchCostEstimate(tripId).then(estimate => ({ estimate, converted: null }));
    void read.then(result => { if (active) setQuote(result); });
    return () => { active = false; };
  }, [tripId, homeCurrency]);

  const converted = quote?.converted;
  return (
    <BudgetContent
      key={isOwnerOrCohost ? (isOwner ? 'editor' : 'reader') : 'member'}
      tripId={tripId} isOwnerOrCohost={isOwnerOrCohost} isOwner={isOwner}
      estimate={quote?.estimate}
      converted={converted && converted.currency === homeCurrency?.trim().toUpperCase()
        && typeof converted.disclaimer === 'string' && converted.disclaimer.trim() ? converted : null}
    />
  );
}

// Retire the manual amount, drafts and any running scenario together on a
// permission change. A late response can then only update an unmounted view.
function BudgetContent({ tripId, isOwnerOrCohost, isOwner, estimate, converted }: TripBudgetSectionProps & {
  estimate: CostEstimate | null | undefined;
  converted: CostEstimateConverted | null;
}) {
  const [read, setRead] = useState<ManualBudgetRead>();
  const [attempt, setAttempt] = useState(0);
  const budget = read?.state === 'ok' ? read.budget : undefined;
  const [sandboxOpen, setSandboxOpen] = useState(false);
  const [assumptionsOpen, setAssumptionsOpen] = useState(false);
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const [breakdownEditOpen, setBreakdownEditOpen] = useState(false);

  useEffect(() => {
    if (!isOwnerOrCohost) return;
    let active = true;
    void readManualBudget(tripId).then(result => { if (active) setRead(result); });
    return () => { active = false; };
  }, [tripId, isOwnerOrCohost, attempt]);

  async function handleSaveBudget(amount: number | null) {
    const updated = await updateManualBudget(tripId, { totalBudget: amount });
    if (updated) setRead({ state: 'ok', budget: updated });
    return !!updated;
  }

  async function handleSaveBreakdown(breakdown: Record<string, number>) {
    const sum = Object.values(breakdown).reduce((acc, v) => acc + v, 0);
    const currentTotal = budget?.totalBudget ?? null;
    const data: Parameters<typeof updateManualBudget>[1] = { breakdown };
    // Auto-fill totalBudget from the category sum when it differs from the
    // current value (or when no total has been set yet), so owners don't have
    // to type it twice.
    if (sum > 0 && sum !== currentTotal) {
      data.totalBudget = sum;
    }
    const updated = await updateManualBudget(tripId, data);
    if (updated) setRead({ state: 'ok', budget: updated });
    return !!updated;
  }

  // Still loading
  if (estimate === undefined) return null;

  // Flag off — hide section entirely
  if (estimate === null) return null;

  const currency = estimate.available ? estimate.currency : 'USD';

  return (
    <View style={styles.section}>
      {/* Section header */}
      <View style={styles.sectionHeader}>
        <DollarSign size={16} color={color.deep} />
        <Text style={styles.sectionTitle}>{tr('tripPayments.budget3')}</Text>
      </View>

      {/* Only a successful read can establish that no budget has been set. */}
      {isOwnerOrCohost && read?.state === 'unavailable' && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr('tripPayments.retryTripBudget')}
          onPress={() => { setRead(undefined); setAttempt(value => value + 1); }}
        >
          <Text style={styles.unavailableText}>{tr('tripPayments.couldntLoadTripBudgetTryAgain')}</Text>
        </Pressable>
      )}
      {isOwnerOrCohost && budget !== undefined && (
        <>
          <ManualBudgetRow budget={budget} isOwner={isOwner} onSave={handleSaveBudget} />

          {/* Spending breakdown — shown when breakdown data exists, or owner can create one */}
          {(budget?.breakdown && Object.keys(budget.breakdown).length > 0) ? (
            <View style={styles.breakdownCard}>
              <View style={styles.breakdownToggleRow}>
                <Pressable
                  style={styles.breakdownToggle}
                  onPress={() => setBreakdownOpen((v) => !v)}
                  accessibilityRole="button"
                  accessibilityLabel={breakdownOpen ? tr('tripPayments.collapseBreakdown') : tr('tripPayments.expandBreakdown')}
                >
                  <Text style={styles.breakdownToggleText}>{tr('tripPayments.breakdown')}</Text>
                  {breakdownOpen
                    ? <ChevronUp size={14} color={color.mute} />
                    : <ChevronDown size={14} color={color.mute} />}
                </Pressable>
                {isOwner && (
                  <Pressable
                    onPress={() => setBreakdownEditOpen(true)}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={tr('tripPayments.editBudgetBreakdown')}
                  >
                    <Text style={styles.breakdownEditLink}>{tr('common.edit')}</Text>
                  </Pressable>
                )}
              </View>

              {breakdownOpen && (
                <View style={styles.breakdownList}>
                  {(Object.entries(budget.breakdown) as [string, number][])
                    .filter(([, v]) => typeof v === 'number')
                    .map(([cat, amount]) => (
                      <View key={cat} style={styles.breakdownRow}>
                        <Text style={styles.breakdownLabel}>
                          {categoryLabel(cat)}
                        </Text>
                        <Text style={styles.breakdownValue}>
                          {formatCurrency(amount, budget.currency ?? 'USD')}
                        </Text>
                      </View>
                    ))}
                </View>
              )}
            </View>
          ) : isOwner ? (
            <Pressable
              style={styles.setBreakdownBtn}
              onPress={() => setBreakdownEditOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={tr('tripPayments.setBudgetBreakdownCategory')}
            >
              <Text style={styles.setBreakdownBtnText}>{tr('tripPayments.setBreakdownByCategory')}</Text>
            </Pressable>
          ) : null}
        </>
      )}

      {/* Cost estimate */}
      {estimate.available ? (
        <View style={styles.estimateCard}>
          <View style={styles.estimateHeader}>
            <Text style={styles.estimateLabel}>{tr('tripPayments.aiCostEstimate')}</Text>
            {estimate.confidence ? <ConfidenceChip confidence={estimate.confidence} /> : null}
          </View>

          {estimate.perDay && (
            <BandRow label={tr('tripPayments.perDay')} band={estimate.perDay} currency={currency} />
          )}
          {estimate.total && (
            <BandRow label={tr('tripPayments.totalTrip')} band={estimate.total} currency={currency} />
          )}

          {/* FX converted band — shown only when available; always subordinate
              to the source figure above. Never hides the source amounts. */}
          {converted && (
            <View style={styles.fxBand}>
              <Text style={styles.fxLabel}>
                {tr('tripPayments.equivalent', { currency: converted.currency })}
              </Text>
              {converted.perDay && (
                <BandRow label={tr('tripPayments.perDay')} band={converted.perDay} currency={converted.currency} />
              )}
              {converted.total && (
                <BandRow label={tr('tripPayments.totalTrip')} band={converted.total} currency={converted.currency} />
              )}
              <Text style={styles.fxDisclaimer}>{converted.disclaimer}</Text>
              {converted.rateDate && (
                <Text style={styles.fxRateDate}>
                  {tr('tripPayments.rate', { date: formatDate(converted.rateDate) })}
                </Text>
              )}
            </View>
          )}

          {/* Assumptions toggle */}
          {estimate.assumptions && estimate.assumptions.length > 0 && (
            <Pressable
              style={styles.assumptionsToggle}
              onPress={() => setAssumptionsOpen((v) => !v)}
              accessibilityRole="button"
            >
              <Text style={styles.assumptionsToggleText}>{tr('tripPayments.assumptions')}</Text>
              {assumptionsOpen
                ? <ChevronUp size={14} color={color.mute} />
                : <ChevronDown size={14} color={color.mute} />}
            </Pressable>
          )}
          {assumptionsOpen && estimate.assumptions && (
            <View style={styles.assumptionsList}>
              {estimate.assumptions.map((a, i) => (
                <Text key={i} style={styles.assumptionItem}>· {a}</Text>
              ))}
            </View>
          )}

          {/* Last verified */}
          {estimate.lastVerifiedAt && (
            <Text style={styles.lastVerified}>
              {tr('tripPayments.lastVerified', { date: formatDate(estimate.lastVerifiedAt) })}
            </Text>
          )}

          <Text style={styles.disclaimer}>
            {estimate.disclaimer ?? tr('tripPayments.figuresEstimatesMayVaryBasedTravelStyle')}
          </Text>

          {/* What if button */}
          <Pressable
            style={styles.whatIfBtn}
            onPress={() => setSandboxOpen(true)}
            accessibilityRole="button"
          >
            <Sliders size={14} color={color.signal} />
            <Text style={styles.whatIfBtnText}>{tr('tripPayments.whatIf')}</Text>
          </Pressable>
        </View>
      ) : (
        /* Unavailable state — show reason honestly */
        <View style={styles.unavailableBox}>
          <Text style={styles.unavailableText}>
            {NO_ESTIMATE[estimate.reason ?? ''] ?? tr('tripPayments.noCostEstimateAvailableDestinationYet')}
          </Text>
        </View>
      )}

      <WhatIfSandboxSheet
        tripId={tripId} amountsIn={currency}
        visible={sandboxOpen}
        onClose={() => setSandboxOpen(false)}
      />

      {isOwnerOrCohost && isOwner && budget !== undefined && (
        <BreakdownEditSheet
          visible={breakdownEditOpen}
          initialBreakdown={budget?.breakdown ?? null}
          currency={budget?.currency ?? 'USD'}
          currentTotal={budget?.totalBudget ?? null}
          onClose={() => setBreakdownEditOpen(false)}
          onSave={handleSaveBreakdown}
        />
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  section: {
    marginHorizontal: space.lg,
    marginTop: space.xl,
    marginBottom: space.md,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginBottom: space.md,
  },
  sectionTitle: {
    ...t.heading,
    color: color.ink,
  },

  // Manual budget
  manualRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    marginBottom: space.md,
    ...shadow.card,
  },
  manualLabel: {
    ...t.bodyStrong,
    color: color.ink,
  },
  manualValueBtn: {
    paddingHorizontal: space.sm,
    paddingVertical: space.xs,
  },
  manualValue: {
    ...t.bodyStrong,
    color: color.signal,
  },
  manualInput: {
    ...t.bodyStrong, lineHeight: undefined, minHeight: 31,
    color: color.ink,
    borderBottomWidth: 1,
    borderBottomColor: color.signal,
    minWidth: 120,
    textAlign: 'right',
    paddingVertical: space.xs,
  },

  // Breakdown
  breakdownCard: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    marginBottom: space.md,
    ...shadow.card,
  },
  breakdownToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  breakdownToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  breakdownToggleText: {
    ...t.small,
    color: color.mute,
    fontWeight: '600',
  },
  breakdownEditLink: {
    ...t.small,
    color: color.signal,
    fontWeight: '600',
  },
  breakdownList: {
    gap: space.xs,
    paddingTop: space.sm,
  },
  breakdownRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  breakdownLabel: {
    ...t.body,
    color: color.ink,
  },
  breakdownValue: {
    ...t.bodyStrong,
    color: color.ink,
    fontVariant: ['tabular-nums'],
  },
  // "Set breakdown" button when no breakdown exists yet
  setBreakdownBtn: {
    alignSelf: 'flex-start',
    marginBottom: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  setBreakdownBtnText: {
    ...t.small,
    color: color.mute,
    fontWeight: '600',
  },
  // Breakdown edit sheet total row
  breakdownTotalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: space.md,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: color.haze,
  },
  breakdownTotalLabel: {
    ...t.small,
    color: color.mute,
    fontWeight: '600',
  },
  breakdownTotalRight: {
    alignItems: 'flex-end',
    gap: 2,
  },
  breakdownTotalValue: {
    ...t.bodyStrong,
    color: color.ink,
    fontVariant: ['tabular-nums'],
  },
  deltaText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  deltaMatch: {
    color: color.mute,
  },
  deltaOver: {
    color: '#BF360C',
  },
  deltaUnder: {
    color: '#2E7D32',
  },

  // Estimate card
  estimateCard: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.lg,
    gap: space.sm,
    ...shadow.card,
  },
  estimateHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: space.xs,
  },
  estimateLabel: {
    ...t.small,
    color: color.mute,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },

  // Band row
  bandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  bandLabel: {
    ...t.body,
    color: color.ink,
  },
  bandValue: {
    ...t.bodyStrong,
    color: color.ink,
    fontVariant: ['tabular-nums'],
  },

  // Confidence chip
  chip: {
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  chipText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.3,
  },

  // Assumptions
  assumptionsToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: space.xs,
  },
  assumptionsToggleText: {
    ...t.small,
    color: color.mute,
    fontWeight: '600',
  },
  assumptionsList: {
    gap: 3,
    paddingStart: space.sm,
  },
  assumptionItem: {
    ...t.small,
    color: color.mute,
  },

  // Meta
  lastVerified: {
    ...t.stamp,
    color: color.faint,
    marginTop: space.xs,
  },
  disclaimer: {
    ...t.small,
    color: color.faint,
    fontStyle: 'italic',
    marginTop: space.xs,
  },

  // What if button
  whatIfBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    alignSelf: 'flex-start',
    marginTop: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: color.signal,
  },
  whatIfBtnText: {
    ...t.small,
    fontWeight: '700',
    color: color.signal,
  },

  // Unavailable
  unavailableBox: {
    padding: space.lg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: color.haze,
  },
  unavailableText: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
  },

  // Sandbox sheet
  sandboxOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(17,17,15,0.5)',
  },
  sandboxSheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: space.xl,
    maxHeight: '85%',
    ...shadow.float,
  },
  sandboxHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: space.xs,
  },
  sandboxTitle: {
    ...t.heading,
    color: color.ink, flexShrink: 1,
  },
  sandboxSub: {
    ...t.small,
    color: color.mute,
    marginBottom: space.lg,
  },
  sandboxInputGroup: {
    marginBottom: space.md,
  },
  inputLabel: {
    ...t.small,
    color: color.mute,
    fontWeight: '600',
    marginBottom: space.xs,
  },
  sandboxInput: {
    ...t.body, lineHeight: undefined, minHeight: 44,
    color: color.ink,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    backgroundColor: color.paperRaised,
  },
  categoryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
    marginTop: space.xs,
  },
  catChip: {
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paperRaised,
  },
  catChipActive: {
    backgroundColor: color.signal,
    borderColor: color.signal,
  },
  catChipText: {
    ...t.small,
    color: color.ink,
    fontWeight: '600',
  },
  catChipTextActive: {
    color: color.onInk,
  },
  sandboxRunBtn: {
    backgroundColor: color.signal,
    borderRadius: radius.md,
    paddingVertical: space.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: space.lg,
  },
  sandboxRunBtnText: {
    ...t.bodyStrong,
    color: color.onInk,
  },
  sandboxResult: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.lg,
    gap: space.sm,
    marginTop: space.md,
    ...shadow.card,
  },
  sandboxResultTitle: {
    ...t.small,
    color: color.mute,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: space.xs,
  },
  sandboxResultNote: {
    ...t.small,
    color: color.faint,
    marginTop: space.xs,
  },
  sandboxError: {
    padding: space.md,
    borderRadius: radius.sm,
    backgroundColor: '#FBE9E7',
    marginTop: space.md,
  },
  sandboxErrorText: {
    ...t.small,
    color: '#BF360C',
  },
  // ── FX converted band ──────────────────────────────────────────────────────
  fxBand: {
    marginTop: space.sm,
    paddingTop: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.haze,
    gap: 2,
  },
  fxLabel: {
    ...t.small,
    fontWeight: '700',
    color: color.mute,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: space.xs,
  },
  fxDisclaimer: {
    ...t.small,
    color: color.faint,
    fontStyle: 'italic',
    marginTop: space.xs,
  },
  fxRateDate: {
    ...t.small,
    color: color.faint,
  },
});

/** The decimals an amount of this currency can have; two where the code names no currency. */
function decimalsOf(currency: string | null | undefined): number {
  try { return currencyDecimals(currency || 'USD'); } catch { return 2; }
}
