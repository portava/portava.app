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
import { ChevronDown, ChevronUp, RefreshCw } from 'lucide-react-native';
import { color, space, type as t } from '../theme/tokens.ts';
import { EventMenuFlatList } from '../features/eventMenu/EventMenuScrollView.tsx';
import { VisibleRecommendation } from './discovery/VisibleRecommendation.tsx';
import { LivePulseCard } from './LivePulseCard.tsx';
import { buildSummaryText, filterItems, railFilterLabel, RAIL_FILTERS, type RailFilter } from './LivePulseRail.machine.ts';
import type { UseLivePulseResult } from '../hooks/useLivePulse.ts';
import { livePulseItemKey, type LivePulseItem } from '../services/livePulse.ts';
import { useLocationContext } from '../context/LocationContext.tsx'; import { tr } from '../i18n/index.ts';

// Re-export so the test file can import from the component barrel if needed
export { buildSummaryText } from './LivePulseRail.machine.ts';

// ── Empty state actions ────────────────────────────────────────────────────────

function EmptyState() {
  // "Choose City" opens the city picker (mounted by the Pulse tab), not
  // traveler search: /discover is a people search with no city in it.
  const { openCityPicker } = useLocationContext();
  return (
    <View style={styles.emptyState}>
      <Text style={styles.emptyTitle}>{tr('posts.noLivePlansRightNow')}</Text>
      <Text style={styles.emptySub}>{tr('posts.createEventStartTripExploreWhatsNear')}</Text>
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.emptyActions}>
        {/* Routes match actual Expo Router file structure */}
        <TouchableOpacity accessibilityRole="button" style={styles.emptyBtn} onPress={() => router.push('/events/create' as any)}>
          <Text style={styles.emptyBtnText}>{tr('posts.createEvent')}</Text>
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" style={styles.emptyBtn} onPress={() => router.push('/trip/new' as any)}>
          <Text style={styles.emptyBtnText}>{tr('posts.newTrip')}</Text>
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" style={styles.emptyBtn} onPress={() => router.push('/circle' as any)}>
          <Text style={styles.emptyBtnText}>{tr('posts.findYourCircle')}</Text>
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" style={styles.emptyBtn} onPress={openCityPicker}>
          <Text style={styles.emptyBtnText}>{tr('posts.chooseCity')}</Text>
        </TouchableOpacity>
      </ScrollView>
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
}

export function LivePulseRail({ pulse }: LivePulseRailProps) {
  const [expanded, setExpanded] = useState(true);
  const [activeFilter, setActiveFilter] = useState<RailFilter>('All'); const showAll = () => setActiveFilter('All'); // i18n-ignore: the name of a filter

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

  if (!loading && !error && items.length === 0) {
    return (
      <View style={styles.container}>
        <Pressable style={styles.headerRow} accessibilityRole="button" accessibilityLabel={tr('posts.livePulse')} accessibilityState={{ expanded }} onPress={() => setExpanded((e) => !e)}>
          <Text style={[styles.headerTitle, { flexShrink: 1 }]}>{tr('posts.livePulse')}</Text>
          {expanded ? <ChevronUp size={16} color={color.mute} /> : <ChevronDown size={16} color={color.mute} />}
        </Pressable>
        {expanded && <EmptyState />}
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {/* Collapsible header */}
      <Pressable style={styles.headerRow} accessibilityRole="button" accessibilityLabel={tr('posts.livePulse')} accessibilityState={{ expanded }} onPress={() => setExpanded((e) => !e)}>
        <View style={styles.headerLeft}>
          <Text style={styles.headerTitle}>{tr('posts.livePulse')}</Text>
          {!expanded && items.length > 0 && (
            <Text style={styles.summaryText}>{summaryText}</Text>
          )}
        </View>
        {expanded ? <ChevronUp size={16} color={color.mute} /> : <ChevronDown size={16} color={color.mute} />}
      </Pressable>

      {expanded && (
        <>
          {/* Filter chips */}
          <ScrollView keyboardShouldPersistTaps="handled"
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
                  {railFilterLabel(chip)}
                </Text>
              </Pressable>
            ))}
          </ScrollView>

          {/* Content */}
          {loading ? (
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.skeletonRow}>
              {[0, 1, 2].map((i) => <SkeletonCard key={i} />)}
            </ScrollView>
          ) : error ? (
            <View style={styles.errorState}>
              <Text style={styles.errorText}>{tr('posts.couldntLoadLivePlans')}</Text>
              <Pressable accessibilityRole="button" style={styles.retryBtn} onPress={refresh}>
                <RefreshCw size={14} color={color.signal} />
                <Text style={styles.retryText}>{tr('common.retry')}</Text>
              </Pressable>
            </View>
          ) : filteredItems.length === 0 ? (
            <View style={styles.filterEmpty}>
              <Text style={styles.filterEmptyText}>{tr('posts.nothingMatchesThisFilter')}</Text>
              <Pressable accessibilityRole="button" onPress={showAll}>
                <Text style={styles.filterEmptyClear}>{tr('posts.showAll')}</Text>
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
    marginTop: space.lg,
    marginBottom: space.sm,
    gap: space.sm,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
  },
  headerLeft: {
    flex: 1,
    gap: 2,
  },
  headerTitle: {
    ...t.title,
    fontSize: 20,
    color: color.ink,
  },
  summaryText: {
    ...t.small,
    fontSize: 12,
    color: color.mute,
  },
  filterRow: {
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: 2,
  },
  chip: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.md,
    paddingVertical: 5,
    backgroundColor: color.paper,
  },
  chipActive: {
    backgroundColor: color.signal,
    borderColor: color.signal,
  },
  chipText: {
    ...t.small,
    fontSize: 12,
    color: color.deep,
    fontWeight: '600',
  },
  chipTextActive: {
    color: '#fff',
  },
  cardRow: {
    paddingHorizontal: space.lg,
    paddingVertical: space.xs,
  },
  skeletonRow: {
    paddingHorizontal: space.lg,
    gap: space.md,
  },
  skeletonCard: {
    width: 200,
    height: 130,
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
  emptyState: {
    marginHorizontal: space.lg,
    padding: space.lg,
    backgroundColor: color.paperRaised,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: color.haze,
    gap: space.sm,
  },
  emptyTitle: {
    ...t.bodyStrong,
    color: color.ink,
  },
  emptySub: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
  },
  emptyActions: {
    gap: space.sm,
    paddingTop: space.xs,
  },
  emptyBtn: {
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: 8,
    paddingHorizontal: space.md,
    paddingVertical: 7,
    backgroundColor: color.paper,
  },
  emptyBtnText: {
    ...t.small,
    fontSize: 12,
    fontWeight: '600',
    color: color.deep,
  },
  errorState: {
    marginHorizontal: space.lg,
    padding: space.lg,
    backgroundColor: '#FFF5F5',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#FFCDD2',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
  },
  errorText: {
    ...t.small,
    color: '#C62828',
    flex: 1,
  },
  retryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  retryText: {
    ...t.small,
    fontSize: 13,
    fontWeight: '700',
    color: color.signal,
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
    color: color.signal,
    fontWeight: '700',
  },
});
