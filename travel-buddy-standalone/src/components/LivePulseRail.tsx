/**
 * LivePulseRail — horizontally scrollable smart rail for the Pulse screen.
 *
 * Features:
 *  - Collapsible: collapsed row shows count summary; tap to expand.
 *  - Filter chips narrow the already-fetched items array client-side.
 *  - Compact skeleton loader, empty state with CTA, and error/retry.
 *  - Each LivePulseCard can be dismissed (editorial cards only).
 *  - What already moves at the top of the page (`above`) comes last here, with all its buttons, and is not reported twice.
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
import { brand, corner, voice } from '../theme/brand.ts';
import { TicketShape } from './ui/Ticket.tsx';
import { ChevronDown, ChevronUp, RefreshCw, CalendarPlus, Luggage, Users, MapPin, ArrowUpRight } from 'lucide-react-native';
import { space, type as t } from '../theme/tokens.ts';
import { EventMenuFlatList } from '../features/eventMenu/EventMenuScrollView.tsx';
import { VisibleRecommendation } from './discovery/VisibleRecommendation.tsx';
import { LivePulseCard } from './LivePulseCard.tsx';
import { buildSummaryText, filterItems, isAbove, newFirst, RAIL_FILTERS, type RailFilter } from './LivePulseRail.machine.ts';
import { useServeOnce } from './pulse/serveOnce.tsx';
import { isLivePulseSession, livePulseViewKey } from '../services/pendingVisibleEvidence.ts';
import type { UseLivePulseResult } from '../hooks/useLivePulse.ts';
import { livePulseItemKey, type LivePulseItem } from '../services/livePulse.ts';
import { useLocationContext } from '../context/LocationContext.tsx'; import { spokenValue } from '../lib/spokenValue.ts';
import { webState } from '../lib/spokenOnWeb.ts';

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
            <View style={styles.emptyIcon}>
              <View style={StyleSheet.absoluteFill}><TicketShape width={48} height={34} tilted /></View>
              <View style={styles.overTicket}><Icon size={20} color={brand.ink} strokeWidth={2.2} /></View>
            </View>
            <Text style={styles.emptyBtnText}>{label}</Text>
            <ArrowUpRight size={20} color={brand.onInk} strokeWidth={2} />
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

/** The types whose serve the server can match with a card that was seen. */
const REPORTED = ['event', 'trip', 'trip_request', 'hidden_gem', 'available_buddy'];

/** A card that says when it was seen, unless the ticket at the top of the page has said so for the same serve. */
function ServedCard({ item, sessionId, children }: { item: LivePulseItem; sessionId: string | null; children: React.ReactNode }) {
  const token = item.recommendationId;
  const once = useServeOnce(token && isLivePulseSession(sessionId) ? livePulseViewKey(item.item_id, token, sessionId) : null);
  if (!token || !REPORTED.includes(item.item_type)) return <>{children}</>;
  return (
    <VisibleRecommendation surface="live_pulse" item={item.item_id} token={once.taken ? undefined : token} session={sessionId} onConfirmed={once.noted}>
      {children}
    </VisibleRecommendation>
  );
}

interface LivePulseRailProps {
  pulse: UseLivePulseResult;
  /** The ids of the events that move at the top of the page. */
  above?: ReadonlySet<string>;
  cityPickerInHeader?: boolean;
  preview?: boolean;
}

export function LivePulseRail({ pulse, above, cityPickerInHeader, preview }: LivePulseRailProps) {
  const [chosen, setExpanded] = useState<boolean | null>(null);
  const [activeFilter, setActiveFilter] = useState<RailFilter>('All');

  // sessionId identifies the serve batch `items` came from; LivePulseCard
  // forwards it on every outcome it reports so the server can attribute the
  // outcome to THIS serve rather than an earlier Live Pulse serve of the same
  // entity. Separation from the ranked /pulse feed comes from the surface
  // ('live_pulse'), not from this session.
  const { items, loading, error, sessionId, refresh, dismiss, changeContext: _changeContext } = pulse;

  const filteredItems = useMemo(
    () => newFirst(filterItems(items, activeFilter), above),
    [items, activeFilter, above],
  );
  // Closed at first when it could only repeat what moves right above it. Its line then says how much there is.
  const expanded = chosen ?? (loading || !!error || !items.length || items.some(item => !isAbove(item, above)));

  const summaryText = useMemo(() => buildSummaryText(items), [items]);

  if (preview) {
    return (
      <View style={styles.container}>
        <Text accessibilityRole="header" style={[styles.headerTitle, { paddingHorizontal: 20 }]}>Plan together</Text>
        <PlanActions cityPickerInHeader={cityPickerInHeader} unavailable />
      </View>
    );
  }
  return (
    <View style={styles.container}>
      {/* Collapsible header */}
      <Pressable style={styles.headerRow} accessibilityRole="button" accessibilityLabel="Live Pulse" accessibilityState={{ expanded }} {...webState({ expanded })} accessibilityValue={spokenValue(!expanded && items.length > 0 && summaryText)} onPress={() => setExpanded(!expanded)}>
        <View style={styles.headerLeft}>
          <Text style={styles.headerTitle}>Live Pulse</Text>
          {!expanded && items.length > 0 && (
            <Text style={styles.summaryText}>{summaryText}</Text>
          )}
        </View>
        {expanded ? <ChevronUp size={20} color={brand.secondary} /> : <ChevronDown size={20} color={brand.secondary} />}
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
                accessibilityState={{ selected: activeFilter === chip }} {...webState({ selected: activeFilter === chip })}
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
                  <RefreshCw size={16} strokeWidth={2.3} color={brand.strong} />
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
                return (
                  <ServedCard item={item} sessionId={sessionId}>
                    <LivePulseCard item={item} sessionId={sessionId} onDismiss={(id) => dismiss(id, item)} onActionDone={refresh} />
                  </ServedCard>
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
  container: { paddingTop: 34, marginBottom: space.sm, gap: 10 },
  headerRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
  },
  headerLeft: { flex: 1, gap: 2 },
  headerTitle: { ...voice.section, color: brand.ink },
  summaryText: { ...t.small, fontSize: 14, color: brand.secondary },
  filterRow: { gap: 8, paddingHorizontal: 20, paddingVertical: 2 },
  chip: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 16, backgroundColor: brand.soft },
  chipActive: { backgroundColor: brand.ink },
  chipText: { ...t.small, fontSize: 14, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  chipTextActive: { color: brand.paper, fontWeight: '700' },
  cardRow: { paddingHorizontal: 20, paddingVertical: space.xs },
  skeletonRow: { paddingHorizontal: 20, gap: space.md },
  skeletonCard: { width: 304, height: 236, backgroundColor: brand.soft, borderRadius: corner.ticket, padding: 20, gap: space.md },
  skeletonLine: { height: 14, width: '100%', backgroundColor: brand.line, borderRadius: 7 },
  emptyState: { marginHorizontal: 16, gap: 12 },
  emptySub: { ...t.body, fontSize: 16, color: brand.secondary, marginHorizontal: 4 },
  emptyActions: { backgroundColor: brand.ink, borderRadius: corner.card, paddingHorizontal: 20, paddingVertical: 8 },
  emptyBtn: { minHeight: 74, flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: space.md },
  emptyIcon: { width: 48, height: 34, alignItems: 'center', justifyContent: 'center' },
  overTicket: { zIndex: 1 },
  divider: { borderTopWidth: 1, borderColor: brand.inkLine },
  emptyBtnText: { ...voice.card, fontSize: 19, color: brand.paper, flex: 1 },
  errorState: {
    marginHorizontal: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
  },
  errorText: { ...t.body, color: brand.secondary, flex: 1 },
  retryBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 },
  retryText: { ...voice.button, fontSize: 15, color: brand.strong },
  filterEmpty: { marginHorizontal: 20, padding: space.xl, alignItems: 'center', gap: space.xs, backgroundColor: brand.soft, borderRadius: corner.tile },
  filterEmptyText: { ...t.body, color: brand.secondary },
  filterEmptyClear: { ...voice.button, fontSize: 15, color: brand.strong },
});
