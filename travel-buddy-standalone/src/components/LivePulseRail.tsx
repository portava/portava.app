/**
 * LivePulseRail — horizontally scrollable smart rail for the Pulse screen.
 *
 * Features:
 *  - Collapsible: collapsed row shows count summary; tap to expand.
 *  - Filter chips narrow the already-fetched items array client-side.
 *  - Compact skeleton loader, empty state with CTA, and error/retry.
 *  - Each LivePulseCard can be dismissed (editorial cards only).
 */
import React, { useState, useMemo } from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { router } from 'expo-router';
import { brand } from '../theme/brand.ts';
import { ChevronDown, ChevronUp, RefreshCw, CalendarPlus, Luggage, Users, MapPin, ArrowUpRight, Activity } from 'lucide-react-native';
import { color, space, type as t } from '../theme/tokens.ts';
import { EventMenuFlatList } from '../features/eventMenu/EventMenuScrollView.tsx';
import { VisibleRecommendation } from './discovery/VisibleRecommendation.tsx';
import { LivePulseCard } from './LivePulseCard.tsx';
import { buildSummaryText, filterItems, RAIL_FILTERS, type RailFilter } from './LivePulseRail.machine.ts';
import type { UseLivePulseResult } from '../hooks/useLivePulse.ts';
import { livePulseItemKey, type LivePulseItem } from '../services/livePulse.ts';
import { useLocationContext } from '../context/LocationContext.tsx'; import { spokenValue } from '../lib/spokenValue.ts';

// Re-export so the test file can import from the component barrel if needed
export { buildSummaryText } from './LivePulseRail.machine.ts';

// ── Empty state actions ────────────────────────────────────────────────────────

function PlanActions({ unavailable = false, cityPickerInHeader }: { unavailable?: boolean; cityPickerInHeader?: boolean }) {
  // "Choose City" opens the city picker (mounted by the Pulse tab), not
  // traveler search: /discover is a people search with no city in it.
  const { openCityPicker } = useLocationContext();
  const actions = [
    { label: 'Create Event', icon: CalendarPlus, onPress: () => router.push('/events/create' as any) },
    { label: 'New Trip', icon: Luggage, onPress: () => router.push('/trip/new' as any) },
    { label: 'Find Your Circle', icon: Users, onPress: () => router.push('/circle' as any) },
    ...(cityPickerInHeader ? [] : [{ label: 'Choose City', icon: MapPin, onPress: openCityPicker }]),
  ];
  return (
    <View style={styles.emptyState}>
      {!unavailable && <Text style={styles.emptySub}>No live plans yet. Start one of your own.</Text>}
      <View style={styles.emptyActions}>
        {actions.map(({label, icon: Icon, onPress}, index) => (
          <TouchableOpacity key={label} accessibilityRole="button" style={[styles.emptyBtn, index > 0 && styles.divider]} onPress={onPress}>
            <Icon size={22} color={brand.ink} strokeWidth={1.8} />
            <Text style={styles.emptyBtnText}>{label}</Text>
            <ArrowUpRight size={19} color={brand.secondary} strokeWidth={1.7} />
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

// ── Skeleton loader ────────────────────────────────────────────────────────────

function SkeletonCard() {
  return (
    <View style={styles.skeletonCard}>
      <View style={styles.skeletonLine} />
      <View style={[styles.skeletonLine, { width: '60%' }]} />
      <View style={[styles.skeletonLine, { width: '80%', marginTop: space.sm }]} />
    </View>
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

interface LivePulseRailProps {
  pulse: UseLivePulseResult;
  cityPickerInHeader?: boolean;
}

export function LivePulseRail({ pulse, cityPickerInHeader }: LivePulseRailProps) {
  const [expanded, setExpanded] = useState(true);
  const [activeFilter, setActiveFilter] = useState<RailFilter>('All');

  // sessionId identifies the serve batch `items` came from; LivePulseCard
  // forwards it on every outcome it reports so the server can attribute the
  // outcome to THIS serve rather than an earlier Live Pulse serve of the same
  // entity. Separation from the ranked /pulse feed comes from the surface
  // ('live_pulse'), not from this session.
  const { items, loading, error, sessionId, refresh, dismiss, changeContext: _changeContext } = pulse;

  const filteredItems = useMemo(
    () => filterItems(items, activeFilter),
    [items, activeFilter],
  );

  const summaryText = useMemo(() => buildSummaryText(items), [items]);

  return (
    <View style={styles.container}>
      {/* Collapsible header */}
      <Pressable style={styles.headerRow} accessibilityRole="button" accessibilityLabel="Live Pulse" accessibilityState={{ expanded }} accessibilityValue={spokenValue(!expanded && items.length > 0 && summaryText)} onPress={() => setExpanded((e) => !e)}>
        <View style={styles.headerLeft}>
          <View style={styles.sectionHeading}>
            <Text style={styles.headerTitle}>Live Pulse</Text>
            <Activity size={22} color={brand.orange} strokeWidth={2.3} />
          </View>
          {!expanded && items.length > 0 && (
            <Text style={styles.summaryText}>{summaryText}</Text>
          )}
        </View>
        {expanded ? <ChevronUp size={16} color={color.mute} /> : <ChevronDown size={16} color={color.mute} />}
      </Pressable>

      {expanded && (
        <>
          {!!items.length && !error && <ScrollView keyboardShouldPersistTaps="handled"
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterRow}
          >
            {RAIL_FILTERS.map((chip) => (
              <Pressable
                key={chip}
                accessibilityRole="button"
                accessibilityState={{ selected: activeFilter === chip }}
                style={[styles.chip, activeFilter === chip && styles.chipActive]}
                onPress={() => setActiveFilter(chip)}
              >
                <Text style={[styles.chipText, activeFilter === chip && styles.chipTextActive]}>
                  {chip}
                </Text>
              </Pressable>
            ))}
          </ScrollView>}

          {/* Content */}
          {loading ? (
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.skeletonRow}>
              {[0, 1, 2].map((i) => <SkeletonCard key={i} />)}
            </ScrollView>
          ) : error ? (
            <>
              <View style={styles.errorState}>
                <Text style={styles.errorText}>Couldn't load live plans.</Text>
                <Pressable accessibilityRole="button" style={styles.retryBtn} onPress={refresh}>
                  <RefreshCw size={14} color={color.signal} />
                  <Text style={styles.retryText}>Retry</Text>
                </Pressable>
              </View>
              <PlanActions unavailable cityPickerInHeader={cityPickerInHeader} />
            </>
          ) : !items.length ? (
            <PlanActions cityPickerInHeader={cityPickerInHeader} />
          ) : filteredItems.length === 0 ? (
            <View style={styles.filterEmpty}>
              <Text style={styles.filterEmptyText}>Nothing matches this filter.</Text>
              <Pressable accessibilityRole="button" style={styles.retryBtn} onPress={() => setActiveFilter('All')}>
                <Text style={styles.filterEmptyClear}>Show all</Text>
              </Pressable>
            </View>
          ) : (
            <EventMenuFlatList
              data={filteredItems}
              horizontal
              showsHorizontalScrollIndicator={false}
              keyExtractor={livePulseItemKey}
              contentContainerStyle={styles.cardRow}
              ItemSeparatorComponent={() => <View style={{ width: space.md }} />}
              renderItem={({ item }) => {
                const card = <LivePulseCard item={item} sessionId={sessionId} onDismiss={(id) => dismiss(id, item)} onActionDone={refresh} />;
                if (!item.recommendationId || !['event', 'trip', 'trip_request', 'hidden_gem', 'available_buddy'].includes(item.item_type)) {
                  return card;
                }
                return (
                  <VisibleRecommendation surface="live_pulse" item={item.item_id} token={item.recommendationId} session={sessionId}>
                    {card}
                  </VisibleRecommendation>
                );
              }}
            />
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderTopWidth: 1, borderTopColor: brand.line, paddingTop: 15,
    marginBottom: space.sm,
    gap: space.xs,
  },
  headerRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
  },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  headerLeft: {
    flex: 1,
    gap: 2,
  },
  headerTitle: {
    ...t.title,
    fontSize: 25, letterSpacing: -1, lineHeight: 30,
    color: color.ink,
  },
  summaryText: {
    ...t.small,
    fontSize: 12,
    color: color.mute,
  },
  filterRow: {
    gap: 21,
    paddingHorizontal: 22,
    paddingVertical: 2,
  },
  chip: {
    borderBottomWidth: 3,
    borderBottomColor: 'transparent',
    minHeight: 44,
    justifyContent: 'center',
  },
  chipActive: {
    borderBottomColor: brand.orange,
  },
  chipText: {
    ...t.small,
    color: brand.secondary,
    fontSize: 14,
    fontWeight: '500',
  },
  chipTextActive: {
    color: brand.ink,
    fontWeight: '700',
  },
  cardRow: {
    paddingHorizontal: 22,
    paddingVertical: space.xs,
  },
  skeletonRow: {
    paddingHorizontal: space.lg,
    gap: space.md,
  },
  skeletonCard: {
    width: 286,
    height: 158,
    backgroundColor: color.paperRaised,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: space.sm,
  },
  skeletonLine: {
    height: 12,
    width: '100%',
    backgroundColor: color.haze,
    borderRadius: 6,
  },
  emptyState: { marginHorizontal: 22, gap: 10 },
  emptySub: { ...t.body, fontSize: 15, color: brand.secondary },
  emptyActions: { paddingTop: 4 },
  emptyBtn: { minHeight: 59, flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: space.md },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: brand.line },
  emptyBtnText: { ...t.bodyStrong, color: brand.ink, letterSpacing: -0.28, flex: 1 },
  errorState: {
    marginHorizontal: 22,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
  },
  errorText: {
    ...t.small,
    color: brand.secondary,
    flex: 1,
  },
  retryBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  retryText: {
    ...t.small,
    fontSize: 13,
    fontWeight: '700',
    color: brand.strong,
  },
  filterEmpty: {
    marginHorizontal: space.lg,
    padding: space.md,
    alignItems: 'center',
    gap: space.xs,
  },
  filterEmptyText: {
    ...t.small,
    color: color.mute,
  },
  filterEmptyClear: {
    ...t.small,
    color: brand.strong,
    fontWeight: '700',
  },
});
