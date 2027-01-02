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
  View, Text, Pressable, TextInput,   ActivityIndicator, StyleSheet, KeyboardAvoidingView, Platform, useWindowDimensions,
} from 'react-native'; import { FormScrollView } from '../ui/FormScrollView.tsx'; import { Modal, DraftChoices } from '../ui/Modal.tsx';
import { Sliders, ChevronDown, ChevronUp, Pencil } from 'lucide-react-native';
import { brand, corner, displayText, displayWidth, voice } from '../../theme/brand.ts'; import { avatar } from '../../theme/tokens.ts'; import { FieldInput } from '../ui/formKit.tsx'; import { FormLabel } from '../itinerary/planForm.tsx';
import { SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, sheetLook } from '../ui/SheetParts.tsx'; import { typedNumber } from '../../lib/typedNumber.ts';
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
} from '../../services/tripIntel.ts'; import { spokenValue } from '../../lib/spokenValue.ts'; import { dayOnly } from '../../lib/dateTime/dayTime.ts';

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
    new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(Math.round(n));
  return `${fmt(low)} to ${fmt(high)}`;
}

function formatCurrency(amount: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(Math.round(amount)); // rounded here: phones differ on a half (2.5 is $2 or $3)
}

// Exactly the server's BASELINE_CATEGORIES (domain/trips/services/tripBudgetIntel.ts), which
// POST /trips/:tripId/budget/sandbox validates `protectedCategories` against. The sheet offered
// accommodation / shopping / misc, so protecting one of them failed the whole scenario with
// "Could not run scenario".
const PROTECTED_CATEGORY_OPTIONS = [
  'lodging', 'food', 'transport', 'activities', 'nightlife', 'other',
] as const;

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

/** The share of a category in what is planned, as the length of a bar. The amounts beside it are the ones saved. */
function BreakdownRows({ breakdown, currency }: { breakdown: [string, number][]; currency: string }) {
  const most = Math.max(1, ...breakdown.map(([, amount]) => amount));
  return (
    <View style={styles.rows}>
      {breakdown.map(([cat, amount]) => (
        <View key={cat} style={styles.row}>
          <View style={styles.rowWords}>
            <Text style={styles.rowName}>{cat.charAt(0).toUpperCase() + cat.slice(1)}</Text>
            <Text style={styles.rowSum}>{formatCurrency(amount, currency)}</Text>
          </View>
          <View aria-hidden style={styles.track}><View style={[styles.fill, { width: `${Math.max(0, Math.min(100, (amount / most) * 100))}%` }]} /></View>
        </View>
      ))}
    </View>
  );
}

/** A low and a high figure. `large` is for the one that the panel is about. */
function BandRow({ label, band, currency, large }: { label: string; band: { low: number; mid: number; high: number }; currency: string; large?: boolean }) {
  return (
    <View style={styles.band}>
      <Text style={styles.bandLabel}>{label}</Text>
      <Text style={large ? styles.bandLarge : styles.bandValue}>{formatBand(band.low, band.high, currency)}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Sandbox sheet
// ---------------------------------------------------------------------------

/** The number pad of an iPhone has no minus sign. */
const WITH_MINUS = Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'numeric';

interface SandboxSheetProps {
  tripId: string;
  visible: boolean;
  onClose: () => void;
}

function WhatIfSandboxSheet({ tripId, visible, onClose }: SandboxSheetProps) {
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
    const ed = edText === '' ? NaN : Number(edText);
    if (edText !== '' && (!Number.isInteger(ed) || Math.abs(ed) > 90)) {
      setLoading(false);
      setError('Extra days must be a whole number from -90 to 90, e.g. 2 or -1.');
      return;
    }
    const less = budgetDelta.trim().startsWith('-');
    const daily = dailyOverride.trim() ? typedNumber(dailyOverride) : 0;
    const change = budgetDelta.trim() ? typedNumber(budgetDelta.trim().slice(less ? 1 : 0)) : 0;
    if (daily === null || change === null) {
      setLoading(false);
      setError('Enter amounts as numbers, e.g. 150 or 150.50.');
      return;
    }
    if (!isNaN(ed) && ed !== 0) params.extraDays = ed;
    if (daily > 0) params.dailySpendOverride = daily;
    if (change !== 0) params.budgetDelta = less ? -change : change;
    if (selectedCategories.length > 0) params.protectedCategories = selectedCategories;

    const res = await runBudgetSandbox(tripId, params);
    setLoading(false);
    if (!res || !res.available) {
      setError('Could not run scenario. Try again.');
    } else {
      setResult(res as SandboxResultAvailable);
    }
  }

  const currency = result?.dailySpend ? 'USD' : 'USD'; // currency lives on estimate; sandbox doesn't carry it

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleClose}>
      <DraftChoices now={selectedCategories} saved={[]} />
      <KeyboardAvoidingView
        style={sheetLook.scrimAround}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={[sheetLook.page, styles.sheet]}>
          <SheetHandle />
          <SheetHeader title="What if…" subtitle="Adjust trip parameters and see how the cost estimate changes." onClose={handleClose} />

          <FormScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={styles.sheetBody}>
            {/* Inputs */}
            <View>
              <FormLabel>Extra days</FormLabel>
              <FieldInput draft
                value={extraDays}
                onChangeText={setExtraDays}
                keyboardType={WITH_MINUS}
                placeholder="e.g. 2"
                placeholderTextColor={brand.secondary}
                accessibilityLabel="Extra days"
              />
            </View>

            <View>
              <FormLabel>Daily spend override (amount)</FormLabel>
              <FieldInput draft
                value={dailyOverride}
                onChangeText={setDailyOverride}
                keyboardType="numeric"
                placeholder="e.g. 150"
                placeholderTextColor={brand.secondary}
                accessibilityLabel="Daily spend override"
              />
            </View>

            <View>
              <FormLabel>Budget delta (positive = more, negative = less)</FormLabel>
              <FieldInput draft
                value={budgetDelta}
                onChangeText={setBudgetDelta}
                keyboardType={WITH_MINUS}
                placeholder="e.g. -200"
                placeholderTextColor={brand.secondary}
                accessibilityLabel="Budget delta"
              />
            </View>

            <View>
              <FormLabel>Protected categories (won't be scaled)</FormLabel>
              <View style={styles.picks}>
                {PROTECTED_CATEGORY_OPTIONS.map((cat) => {
                  const active = selectedCategories.includes(cat);
                  return (
                    <Pressable
                      accessibilityState={{ selected: Boolean(active) }} aria-pressed={Boolean(active)}
                      key={cat}
                      style={({ pressed }) => [styles.pick, active && styles.pickOn, pressed && styles.pressed]}
                      onPress={() => toggleCategory(cat)}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.pickText, active && styles.pickTextOn]}>
                        {cat}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Result */}
            {result && (
              <View style={[styles.estimate, styles.result]}>
                <Text accessibilityRole="header" style={styles.panelTitle}>Scenario result</Text>
                {result.dailySpend && (
                  <BandRow
                    label="Per day"
                    band={result.dailySpend}
                    currency={currency}
                  />
                )}
                {result.total && (
                  <BandRow
                    label="Total trip"
                    band={result.total}
                    currency={currency}
                  />
                )}
                {result.days != null && (
                  <Text style={styles.quiet}>
                    Based on {String(result.days)} day{result.days === 1 ? '' : 's'}
                  </Text>
                )}
                {result.notes && result.notes.length > 0 && (
                  <Text style={styles.quiet}>{result.notes[0]}</Text>
                )}
              </View>
            )}

            {error && (
              <Text accessibilityRole="alert" style={styles.wrong}>{error}</Text>
            )}
          </FormScrollView>

          <SheetFoot><SheetButton label="Run scenario" busy={loading} disabled={loading} onPress={() => { void handleRun(); }} /></SheetFoot>
          <SheetEnd />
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
] as const;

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
      init[cat] = initialBreakdown?.[cat] != null ? String(initialBreakdown[cat]) : '';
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
        init[cat] = initialBreakdown?.[cat] != null ? String(initialBreakdown[cat]) : '';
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
      const amount = typedNumber(values[cat]);
      if (amount === null) { setFailed(true); return; } // left out, it would be deleted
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
    new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(Math.round(n));

  const total = BREAKDOWN_CATEGORIES.reduce((acc, cat) => acc + (typedNumber(values[cat] ?? '') ?? 0), 0);

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={sheetLook.scrimAround}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={[sheetLook.page, styles.sheet]}>
          <SheetHandle />
          <SheetHeader title="Budget breakdown" subtitle="Enter planned amounts per category. Leave blank to exclude a category." onClose={onClose} />

          <FormScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetBody}>
            {BREAKDOWN_CATEGORIES.map((cat) => (
              <View key={cat}>
                <FormLabel>{cat.charAt(0).toUpperCase() + cat.slice(1)}</FormLabel>
                <FieldInput draft
                  editable={!saving}
                  value={values[cat]}
                  onChangeText={(v) => handleChange(cat, v)}
                  keyboardType="numeric"
                  placeholder="e.g. 500"
                placeholderTextColor={brand.secondary}
                  accessibilityLabel={`${cat} budget`}
                />
              </View>
            ))}

            {total > 0 && (
              <View style={styles.entered}>
                <Text style={styles.rowNameInk}>Total entered</Text>
                <View style={styles.enteredSum}>
                  <Text style={styles.bandLarge}>{fmt(total)}</Text>
                  {currentTotal != null && (() => {
                    const delta = total - currentTotal;
                    const isMatch = Math.abs(delta) < 1;
                    const label = isMatch
                      ? '= budget'
                      : delta > 0
                        ? `+${fmt(delta)} over`
                        : `−${fmt(Math.abs(delta))} under`;
                    return (
                      <Text style={styles.delta}>{label}</Text>
                    );
                  })()}
                </View>
              </View>
            )}
          </FormScrollView>

          {failed && <Text accessibilityRole="alert" style={[styles.wrong, styles.wrongAtFoot]}>{SAVE_UNCONFIRMED}</Text>}
          <SheetFoot><SheetButton label="Save breakdown" busy={saving} disabled={saving} onPress={() => { void handleSave(); }} /></SheetFoot>
          <SheetEnd />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Manual budget row
// ---------------------------------------------------------------------------

const SAVE_UNCONFIRMED = 'Your budget change was not confirmed. Check the amount and try again.';

function ManualBudgetRow({
  budget, isOwner, onSave,
}: {
  budget: ManualBudget | null;
  isOwner: boolean;
  onSave: (amount: number | null) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(budget?.totalBudget != null ? String(budget.totalBudget) : '');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<TextInput>(null);

  useEffect(() => {
    setValue(budget?.totalBudget != null ? String(budget.totalBudget) : '');
  }, [budget?.totalBudget]);

  async function handleBlur() {
    setEditing(false);
    setFailed(false);
    const newAmount = value.trim() === '' ? null : typedNumber(value);
    if (newAmount === null && value.trim()) { setFailed(true); return; } // no amount: the budget stays as it is
    const current = budget?.totalBudget ?? null;
    if (newAmount === current) return;
    setSaving(true);
    const confirmed = await onSave(newAmount);
    setFailed(!confirmed);
    setSaving(false);
  }

  const currency = budget?.currency ?? 'USD';
  const { width, fontScale } = useWindowDimensions();
  const sum = budget?.totalBudget != null ? formatCurrency(budget.totalBudget, currency) : null;
  // The largest print that keeps the amount on one line.
  const size = Math.max(30, Math.min(68, Math.floor((Math.min(width, 720) - (isOwner ? 152 : 92)) / displayWidth(sum ?? '$00,000') / Math.max(1, fontScale))));

  return (
    <>
      <Text style={styles.sumLabel}>Planned for the whole trip</Text>
      {isOwner ? (
        editing ? (
          <TextInput
            ref={inputRef}
            style={styles.sumInput}
            value={value}
            onChangeText={setValue}
            keyboardType="numeric"
            onBlur={handleBlur}
            placeholder="Enter amount"
            placeholderTextColor={brand.onInk}
            accessibilityLabel="Trip budget amount"
          />
        ) : (
          <Pressable
            style={({ pressed }) => [styles.sumRow, pressed && styles.pressed]}
            disabled={saving}
            accessibilityState={{ busy: saving, disabled: saving }}
            onPress={() => { setEditing(true); }}
            accessibilityRole="button"
            accessibilityLabel="Edit trip budget" accessibilityValue={spokenValue(sum ?? false)}
          >
            {saving
              ? <ActivityIndicator size="large" color={brand.paper} />
              : <Text style={sum ? [styles.sum, displayText(size)] : styles.sumEmpty}>{sum ?? 'Tap to set budget'}</Text>}
            {saving ? null : <View style={styles.pencil}><Pencil size={18} strokeWidth={2.3} color={brand.ink} /></View>}
          </Pressable>
        )
      ) : (
        <Text style={sum ? [styles.sum, displayText(size)] : styles.sumEmpty}>{sum ?? 'Not set yet'}</Text>
      )}
      {failed && <Text accessibilityRole="alert" style={[styles.wrong, styles.wrongOnInk]}>{SAVE_UNCONFIRMED}</Text>}
    </>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

/** Why there is no estimate, by the server's code for it. */
const NO_ESTIMATE: Record<string, string> = {
  dates_not_set: 'Add dates to this trip to see an estimate of what it costs.',
  invalid_dates: 'Check the dates of this trip. The last day is before the first one.',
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
      <Text accessibilityRole="header" style={styles.title}>Budget</Text>

      {/* Only a successful read can establish that no budget has been set. */}
      {isOwnerOrCohost && read?.state === 'unavailable' && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Retry trip budget"
          style={({ pressed }) => [styles.outage, pressed && styles.pressed]}
          onPress={() => { setRead(undefined); setAttempt(value => value + 1); }}
        >
          <Text style={styles.outageText}>Couldn’t load the trip budget. Try again.</Text>
        </Pressable>
      )}
      {isOwnerOrCohost && budget !== undefined && (
        <View style={styles.sumPanel}>
          <ManualBudgetRow budget={budget} isOwner={isOwner} onSave={handleSaveBudget} />

          {/* Spending breakdown — shown when breakdown data exists, or owner can create one */}
          {(budget?.breakdown && Object.keys(budget.breakdown).length > 0) ? (
            <View style={styles.breakdown}>
              <View style={styles.breakdownHead}>
                <Pressable accessibilityState={{ expanded: breakdownOpen }} aria-expanded={breakdownOpen}
                  style={({ pressed }) => [styles.breakdownToggle, pressed && styles.pressed]}
                  onPress={() => setBreakdownOpen((v) => !v)}
                  accessibilityRole="button"
                  accessibilityLabel={breakdownOpen ? 'Collapse breakdown' : 'Expand breakdown'}
                >
                  <Text style={styles.breakdownTitle}>Breakdown</Text>
                  {breakdownOpen
                    ? <ChevronUp size={22} strokeWidth={2.4} color={brand.paper} />
                    : <ChevronDown size={22} strokeWidth={2.4} color={brand.paper} />}
                </Pressable>
                {isOwner && (
                  <Pressable
                    style={({ pressed }) => [styles.breakdownEdit, pressed && styles.pressed]}
                    onPress={() => setBreakdownEditOpen(true)}
                    accessibilityRole="button"
                    accessibilityLabel="Edit budget breakdown"
                  >
                    <Text style={styles.breakdownEditText}>Edit</Text>
                  </Pressable>
                )}
              </View>

              {breakdownOpen && (
                <BreakdownRows
                  breakdown={(Object.entries(budget.breakdown) as [string, number][]).filter(([, v]) => typeof v === 'number')}
                  currency={budget.currency ?? 'USD'}
                />
              )}
            </View>
          ) : isOwner ? (
            <Pressable
              style={({ pressed }) => [styles.setBreakdown, pressed && styles.pressed]}
              onPress={() => setBreakdownEditOpen(true)}
              accessibilityRole="button"
              accessibilityLabel="Set budget breakdown by category"
            >
              <Text style={styles.breakdownEditText}>+ Set breakdown by category</Text>
            </Pressable>
          ) : null}
        </View>
      )}

      {/* Cost estimate */}
      {estimate.available ? (
        <View style={styles.estimate}>
          <Text accessibilityRole="header" style={styles.panelTitle}>AI cost estimate</Text>
          {estimate.confidence ? <Text style={styles.quiet}>{estimate.confidence.charAt(0).toUpperCase() + estimate.confidence.slice(1)} confidence</Text> : null}

          {estimate.total && (
            <BandRow large label="Total trip" band={estimate.total} currency={currency} />
          )}
          {estimate.perDay && (
            <BandRow label="Per day" band={estimate.perDay} currency={currency} />
          )}

          {/* FX converted band — shown only when available; always subordinate
              to the source figure above. Never hides the source amounts. */}
          {converted && (
            <View style={styles.fx}>
              <Text style={styles.fxTitle}>
                ~{converted.currency} equivalent
              </Text>
              {converted.total && (
                <BandRow label="Total trip" band={converted.total} currency={converted.currency} />
              )}
              {converted.perDay && (
                <BandRow label="Per day" band={converted.perDay} currency={converted.currency} />
              )}
              <Text style={styles.quiet}>{converted.disclaimer}</Text>
              {converted.rateDate && (
                <Text style={styles.quiet}>
                  Rate: {dayOnly(converted.rateDate)}
                </Text>
              )}
            </View>
          )}

          {/* Assumptions toggle */}
          {estimate.assumptions && estimate.assumptions.length > 0 && (
            <Pressable accessibilityState={{ expanded: assumptionsOpen }} aria-expanded={assumptionsOpen}
              style={({ pressed }) => [styles.assumptions, pressed && styles.pressed]}
              onPress={() => setAssumptionsOpen((v) => !v)}
              accessibilityRole="button"
            >
              <Text style={styles.assumptionsText}>Assumptions</Text>
              {assumptionsOpen
                ? <ChevronUp size={20} strokeWidth={2.4} color={brand.ink} />
                : <ChevronDown size={20} strokeWidth={2.4} color={brand.ink} />}
            </Pressable>
          )}
          {assumptionsOpen && estimate.assumptions && (
            <View style={styles.assumptionsList}>
              {estimate.assumptions.map((a, i) => (
                <Text key={i} style={styles.assumption}>{a}</Text>
              ))}
            </View>
          )}

          {/* Last verified */}
          {estimate.lastVerifiedAt && (
            <Text style={styles.quiet}>
              Last verified {dayOnly(estimate.lastVerifiedAt)}
            </Text>
          )}

          <Text style={styles.quiet}>
            {estimate.disclaimer ?? 'Figures are estimates and may vary based on travel style and timing.'}
          </Text>

          {/* What if button */}
          <SheetButton small tone="ink" icon={Sliders} label="What if…" onPress={() => setSandboxOpen(true)} style={styles.whatIf} />
        </View>
      ) : (
        /* Unavailable state — show reason honestly */
        <View style={styles.outage}>
          <Text style={styles.outageText}>
            {NO_ESTIMATE[estimate.reason ?? ''] ?? 'No cost estimate available for this destination yet.'}
          </Text>
        </View>
      )}

      <WhatIfSandboxSheet
        tripId={tripId}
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

const number = { fontVariant: ['tabular-nums' as const] };
const styles = StyleSheet.create({
  section: { marginHorizontal: 20, marginTop: 40, marginBottom: 12, gap: 12 },
  title: { ...voice.section, color: brand.ink, marginBottom: 2 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.985 }] },

  // What the trip may cost: the largest figure of the page, on ink.
  sumPanel: { borderRadius: corner.card, paddingHorizontal: 24, paddingTop: 22, paddingBottom: 14, backgroundColor: brand.ink },
  sumLabel: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk },
  sumRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 72, marginTop: 4 },
  sum: { ...number, color: brand.paper, paddingVertical: 6 },
  sumEmpty: { ...displayText(32), color: brand.paper, paddingVertical: 14, flexShrink: 1 },
  pencil: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  sumInput: {
    fontSize: 42, fontWeight: '900', letterSpacing: -1.6, minHeight: 72, marginTop: 4, padding: 0, color: brand.paper,
    borderBottomWidth: 3, borderBottomColor: brand.orange,
  },

  breakdown: { marginTop: 12, borderTopWidth: 1, borderTopColor: brand.inkLine },
  breakdownHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  breakdownToggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 58 },
  breakdownTitle: { ...voice.card, fontSize: 19, color: brand.paper },
  breakdownEdit: { minHeight: 44, minWidth: 64, borderRadius: 22, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, backgroundColor: brand.inkLine },
  breakdownEditText: { ...voice.button, fontSize: 15, color: brand.paper },
  setBreakdown: { alignSelf: 'flex-start', minHeight: 48, borderRadius: 24, justifyContent: 'center', paddingHorizontal: 20, marginTop: 8, marginBottom: 10, backgroundColor: brand.inkLine },
  rows: { gap: 18, paddingTop: 6, paddingBottom: 14 },
  row: { gap: 9 },
  rowWords: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', columnGap: 12 },
  rowName: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.paper },
  rowSum: { ...number, fontSize: 21, lineHeight: 25, fontWeight: '900', letterSpacing: -0.6, color: brand.paper },
  track: { height: 6, borderRadius: 3, backgroundColor: brand.inkLine },
  fill: { height: 6, borderRadius: 3, backgroundColor: brand.accent },

  result: { marginTop: 24 },
  estimate: { borderRadius: corner.card, padding: 22, backgroundColor: brand.soft },
  panelTitle: { ...voice.card, color: brand.ink },
  band: { marginTop: 14 },
  bandLabel: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary },
  bandLarge: { ...number, fontSize: 30, lineHeight: 34, fontWeight: '900', letterSpacing: -1.2, color: brand.ink },
  bandValue: { ...number, fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.6, color: brand.ink },
  fx: { marginTop: 20, paddingTop: 18, borderTopWidth: 1, borderTopColor: '#DFE0E5' },
  fxTitle: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  quiet: { fontSize: 14.5, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary, marginTop: 8 },
  assumptions: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 48, marginTop: 10 },
  assumptionsText: { ...voice.button, color: brand.ink },
  assumptionsList: { gap: 8, marginBottom: 6 },
  assumption: { fontSize: 15.5, lineHeight: 22, letterSpacing: -0.2, color: brand.ink },
  whatIf: { marginTop: 18 },

  outage: { borderRadius: corner.tile, minHeight: 64, justifyContent: 'center', paddingHorizontal: 20, paddingVertical: 18, backgroundColor: brand.soft },
  outageText: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },

  picks: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pick: { minHeight: 48, borderRadius: 24, justifyContent: 'center', paddingHorizontal: 18, backgroundColor: brand.soft },
  pickOn: { backgroundColor: brand.ink },
  pickText: { ...voice.button, color: brand.ink, textTransform: 'capitalize' },
  pickTextOn: { color: brand.paper },
  entered: { marginTop: 24, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 8, borderRadius: corner.tile, padding: 20, backgroundColor: brand.soft },
  rowNameInk: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  enteredSum: { alignItems: 'flex-end' },
  delta: { ...number, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink, marginTop: 2 },
  wrong: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: '#B3261E', marginTop: 12 },
  wrongAtFoot: { paddingHorizontal: 20 },
  sheet: { maxHeight: '88%' },
  sheetBody: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 8 },
  wrongOnInk: { color: brand.accent, marginBottom: 8 },
});
