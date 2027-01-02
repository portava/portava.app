/**
 * TripReadinessCard — Trip Readiness on the trip detail page, EXPLAINED.
 *
 * Trips spec §8: "Readiness is an explanatory projection, not a gamified truth
 * score." Until census-trips §58 this card led with a 36-point percentage,
 * coloured green / amber / red, with a "+8% since yesterday" trend under it —
 * the gamified score, and the explanation fought it for the reader's eye. The
 * header is now the server's `explanation.headline` (what stands between the
 * trip and ready, in words), each category row carries its own `because`, and
 * nothing on this card is a number out of 100 or a day-over-day arrow. The
 * server still computes `score` for its snapshot table; this card does not
 * read it.
 *
 * • Critical items always shown above the explanation (never collapsed/hidden).
 * • Category rows show worst-status icon for each of the seven categories,
 *   with the reason under the label.
 * • Renders nothing when readiness is `off` (not configured / flag off).
 * • Renders an honest "couldn't be checked" row when the read is `unavailable`
 *   — this card is a risk report, and a risk report that failed to load is not
 *   a report with no risks in it. It used to render nothing for both.
 * • A positive pull number or legacy refresh=true requests ?refresh=1.
 */
import React, { useState, useLayoutEffect, useRef } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import {
  CheckCircle2,
  AlertCircle,
  Circle,
  HelpCircle,
  ShieldAlert,
} from 'lucide-react-native';
import { color } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { CardWaiting, SIDE, tripCard } from '../../features/trips/shared/tripLook.tsx';
import { fetchTripReadiness, type ReadinessRead, type ReadinessItem, type ReadinessExplanation } from '../../services/tripIntel.ts';

interface TripReadinessCardProps {
  tripId: string;
  refresh?: boolean | number;
  /**
   * QA round 2, bug 2. The trip header's "Trip Progress" ring used to read
   * `trips.progress` — a column no client call site ever writes, so it was
   * permanently 0 — while this card rendered the readiness score (14%). Two
   * gauges on one screen, two different numbers. Reporting the summary upward
   * lets the header render the SAME source — since §58, the same explanation:
   * the header shows the headline and the seven checks, not a ring.
   *
   * It receives the whole `ReadinessRead`, not a nullable summary, because the
   * header has to tell `off` from `unavailable` too: on `off` it may fall back
   * to the legacy `trips.progress` column, and on `unavailable` it may not —
   * that fallback is how a failed read used to become a 0% progress ring.
   */
  onSummary?: (read: ReadinessRead) => void; /** Opens where a category is added (owner's iPhone, 2026-10-22: the card listed stay, transport, budget, entry, documents and reservations as missing and none of them led anywhere). */ onFix?: (category: string) => void; /** Categories this traveller cannot add here, with the reason shown instead of a CTA. */ unavailable?: Readonly<Record<string, string>>;
}

// The seven standard readiness categories (display order + labels)
const CATEGORIES: Array<{ key: string; label: string }> = [
  { key: 'plan',          label: 'Plan' },
  { key: 'stay',          label: 'Stay' },
  { key: 'transport',     label: 'Transport' },
  { key: 'budget',        label: 'Budget' },
  { key: 'entry',         label: 'Entry' },
  { key: 'documents',     label: 'Documents' },
  { key: 'reservations',  label: 'Reservations' },
];

type ItemStatus = ReadinessItem['status']; const STATUS_WORD: Record<ItemStatus, string> = { action_needed: 'Needs attention', incomplete: 'Not complete', unknown: 'Not checked', ready: 'Ready' }; // what the icon shows

// Severity order for worst-status computation
const STATUS_RANK: Record<ItemStatus, number> = {
  action_needed: 0,
  incomplete:    1,
  unknown:       2,
  ready:         3,
};

function worstStatus(items: ReadinessItem[]): ItemStatus | null {
  if (items.length === 0) return null;
  return items.reduce<ReadinessItem>(
    (worst, item) => STATUS_RANK[item.status] < STATUS_RANK[worst.status] ? item : worst,
    items[0],
  ).status;
}

function StatusIcon({ status }: { status: ItemStatus | null }) {
  if (!status || status === 'unknown') {
    return <HelpCircle size={26} strokeWidth={2.1} color={brand.secondary} />;
  }
  if (status === 'ready') {
    return <CheckCircle2 size={26} strokeWidth={2.1} color={color.success} />;
  }
  if (status === 'action_needed') {
    return <AlertCircle size={26} strokeWidth={2.1} color={brand.strong} />;
  }
  // incomplete
  return <Circle size={26} strokeWidth={2.1} color={brand.secondary} />;
}

function CriticalItemRow({ item, onFix }: { item: ReadinessItem; onFix?: () => void }) {
  const ref = item.actionRef as Record<string, unknown> | null; const href = ref?.href ?? ref?.path ?? ref?.route; const hasTap = typeof href === 'string' || !!onFix; // the server names dates, a source or a booking there, not a screen: then "Fix" leads to the category
  const content = (
    <View style={s.criticalRow}>
      <ShieldAlert size={26} strokeWidth={2.1} color={brand.strong} />
      <View style={{ flex: 1 }}>
        <Text style={s.criticalTitle}>{item.title}</Text>
        {item.detail ? <Text style={s.criticalDetail}>{item.detail}</Text> : null}
      </View>
      {hasTap && (
        <View style={s.pill}><Text style={s.pillText}>Fix</Text></View>
      )}
    </View>
  );

  if (hasTap) {
    return (
      <Pressable accessibilityRole="button" style={({ pressed }) => pressed && s.pressed}
        onPress={() => {
          // A screen that is named wins; otherwise the page goes to where this category is added.
          if (typeof href === 'string') router.push(href as any);
          else onFix?.();
        }}
      >
        {content}
      </Pressable>
    );
  }
  return content;
}

function CategoryRow({ label, status, because, onFix, note }: { label: string; status: ItemStatus | null; because: string | null; onFix?: () => void; note?: string | null }) {
  const row = (
    <View style={s.catRow}>
      <StatusIcon status={status} />
      <View style={{ flex: 1 }}>
        <Text style={s.catLabel}>{label}</Text>
        {because ? <Text style={s.catBecause} testID={`readiness-because-${label.toLowerCase()}`}>{because}</Text> : null}{note ? <Text style={s.catBecause} testID={`readiness-note-${label.toLowerCase()}`}>{note}</Text> : null}
      </View>{onFix ? <View style={s.pillQuiet}><Text style={s.pillQuietText}>Add</Text></View> : null}
    </View>);
  return onFix ? <Pressable onPress={onFix} style={({ pressed }) => pressed && s.pressed} accessibilityRole="button" accessibilityLabel={`${label}: add it`} accessibilityValue={{ text: [STATUS_WORD[status ?? 'unknown'], because, note].filter(Boolean).join(', ') }} testID={`readiness-row-${label.toLowerCase()}`}>{row}</Pressable> : row;
}

/**
 * §8: the explanation is the header. The headline is the server's sentence;
 * under it, the count of checks that could be made and were ready — a count,
 * said as one, never a percentage — and the checks that could not be made.
 * An older server that sent no explanation gets the counts alone: this card
 * does not write a sentence the server did not.
 */
function ExplanationHeader({
  explanation,
  unmeasured,
}: {
  explanation: ReadinessExplanation | undefined;
  unmeasured: string[];
}) {
  const measured = explanation?.measured ?? (7 - unmeasured.length);
  const ready = explanation?.ready ?? null;
  return (
    <View style={s.explainArea} testID="trip-readiness-explanation">
      <Text accessibilityRole="header" style={explanation ? s.explainLabel : s.explainHeadline}>Trip Readiness</Text>
      {explanation ? (
        <Text style={s.explainHeadline} testID="trip-readiness-headline">{explanation.headline}</Text>
      ) : null}
      {measured === 0 ? (
        <Text style={s.explainCount}>Nothing could be checked</Text>
      ) : ready !== null ? (
        <Text style={s.explainCount} testID="trip-readiness-count">
          {ready} of {measured} check{measured === 1 ? '' : 's'} ready
        </Text>
      ) : null}
      {/* Five ready of seven is not "ready": the checks that could not be made
          are said, every time. */}
      {unmeasured.length > 0 && (
        <Text style={s.explainCount}>
          {unmeasured.length} of 7 not checked: {unmeasured.join(', ')}
        </Text>
      )}
    </View>
  );
}

export function TripReadinessCard({ tripId, refresh = false, onSummary, onFix, unavailable }: TripReadinessCardProps) {
  const [result, setResult] = useState<{ tripId: string; read: ReadinessRead }>();
  const settledTrip = useRef<string | null>(null);
  const report = useRef(onSummary);
  useLayoutEffect(() => { report.current = onSummary; }, [onSummary]);

  // Retire the old request in the same commit that switches trips, replaces
  // a pull or removes the card, before a late reply can update the header.
  useLayoutEffect(() => {
    // Clearing a completed pull acknowledges its result. It must not read the
    // cache again. A new trip or a remounted card still needs its initial read.
    if (!refresh && settledTrip.current === tripId) return;
    settledTrip.current = null;
    setResult(undefined);
    let current = true;
    async function load() {
      let read: ReadinessRead;
      try {
        read = await fetchTripReadiness(tripId, Boolean(refresh));
      } catch (e: any) {
        read = { state: 'unavailable', detail: String(e?.message ?? 'unexpected error') };
      }
      if (!current) return;
      settledTrip.current = tripId;
      setResult({ tripId, read });
      report.current?.(read);
    }
    void load();
    return () => { current = false; };
  }, [tripId, refresh]);

  const read = result?.tripId === tripId ? result.read : undefined;
  if (read === undefined) {
    return (
      <CardWaiting />
    );
  }

  // Not available here — nothing was measured, so nothing is shown and nothing
  // is claimed. This is the ONLY case that renders nothing.
  if (read.state === 'off') return null;

  // The read failed. Say so. Vanishing here is what let a trip with unmet
  // critical readiness items look exactly like a trip with none.
  if (read.state === 'unavailable') {
    return (
      <View style={s.wrap} testID="trip-readiness-unavailable">
        <View style={s.criticalSection}>
          <View style={s.criticalRow}>
            <ShieldAlert size={26} strokeWidth={2.1} color={brand.strong} />
            <View style={{ flex: 1 }}>
              <Text style={s.criticalTitle}>Readiness couldn't be checked</Text>
              <Text style={s.criticalDetail}>
                We could not load this trip's readiness, so this is not a clean bill of health. Pull to refresh to try again.
              </Text>
            </View>
          </View>
        </View>
      </View>
    );
  }

  const summary = read.summary;

  // Build a map from category key → items
  const byCategory = new Map<string, ReadinessItem[]>();
  for (const item of summary.items) {
    const key = item.category.toLowerCase();
    if (!byCategory.has(key)) byCategory.set(key, []);
    byCategory.get(key)!.push(item);
  }

  return (
    <View style={s.wrap} testID="trip-readiness-card">
      {/* Critical items — always above the score */}
      {summary.criticalItems.length > 0 && (
        <View style={s.criticalSection}>
          {summary.criticalItems.map((item, i) => (
            <CriticalItemRow key={`${item.category}-${i}`} item={item} onFix={onFix && !unavailable?.[item.category.toLowerCase()] && item.status !== 'unknown' ? () => onFix(item.category.toLowerCase()) : undefined} />
          ))}
        </View>
      )}

      {/* The explanation (§8) — where the score used to be */}
      <ExplanationHeader
        explanation={summary.explanation}
        unmeasured={summary.unmeasuredCategories ?? []}
      />

      {/* Category rows, each with its reason */}
      <View style={s.categories}>
        {CATEGORIES.map(({ key, label }) => {
          const items = byCategory.get(key) ?? [];
          // Also check categories map from the summary (worst-status string)
          const summaryStatus = summary.categories[key] as ItemStatus | undefined;
          const status: ItemStatus | null = items.length > 0
            ? worstStatus(items)
            : summaryStatus ?? null;
          const because = summary.explanation?.byCategory.find((c) => c.category === key)?.because ?? null;
          // A row that says something is missing leads to where it is added; one this traveller cannot add says why.
          const note = unavailable?.[key] ?? null;
          const fixable = !!onFix && !note && (status === 'incomplete' || status === 'action_needed');
          return <CategoryRow key={key} label={label} status={status} because={because} note={note} onFix={fixable ? () => onFix(key) : undefined} />;
        })}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginTop: 14 },
  criticalSection: { marginHorizontal: SIDE, marginBottom: 18, paddingVertical: 10, borderRadius: corner.card, backgroundColor: brand.tint },
  criticalRow: { ...tripCard.row, alignItems: 'center' },
  criticalTitle: tripCard.title,
  criticalDetail: { ...tripCard.detail, color: brand.ink },
  pill: { minHeight: 36, justifyContent: 'center', borderRadius: 18, paddingHorizontal: 16, paddingVertical: 6, backgroundColor: brand.ink },
  pillText: { ...tripCard.buttonText, color: brand.paper },
  pillQuiet: { minHeight: 36, justifyContent: 'center', borderRadius: 18, paddingHorizontal: 16, paddingVertical: 6, backgroundColor: brand.soft },
  pillQuietText: tripCard.buttonText,
  explainArea: { paddingHorizontal: SIDE, paddingBottom: 10, gap: 4 },
  explainLabel: { ...tripCard.detail, marginTop: 0, fontWeight: '700' },
  explainHeadline: { ...voice.section, color: brand.ink },
  explainCount: { ...tripCard.detail, fontSize: 15.5 },
  catBecause: { ...tripCard.detail, marginTop: 1 },
  categories: { paddingHorizontal: SIDE },
  catRow: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 64, paddingVertical: 12, borderTopWidth: 1, borderTopColor: brand.line },
  catLabel: { ...tripCard.title, fontSize: 19, lineHeight: 24 },
  pressed: { opacity: 0.7 },
});
