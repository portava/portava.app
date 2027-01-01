/**
 * DestinationsTab.web — Web-safe version of the Passport Destinations tab.
 *
 * MapLibre React Native is native-only (its codegen native components crash
 * react-native-web at import time), so this variant keeps
 * @maplibre/maplibre-react-native out of the web bundle entirely — same
 * pattern as MapTab.web / DiscoveryMapView.web.
 *
 * List mode is identical to the native version. Map mode draws its own map
 * (DrawnMap) with the same filter chips and callout; the interactive map
 * stays mobile-only.
 */
import React, { useMemo, useState, useEffect } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet, ScrollView,
} from 'react-native';
import { List, Map as MapIcon } from 'lucide-react-native';
import type { PassportMemory } from '../../services/passportStamps.ts';
import type { PassportStamp, PassportPostcard } from '../../types/models.ts';
import type { TripRow } from '../../services/trips.ts';
import {
  groupByDestination,
  type DestinationGroup,
} from '../../utils/destinationGrouping.ts';
import { color } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { DestinationCallout, DestinationCard, DestinationMark, NoDestinations, openDestination, type ContentFilter } from './destinationParts.tsx';
import { DrawnMap } from './DrawnMap.tsx';
import { getCityCentroid } from '../../lib/cityCentroids.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

type ViewMode = 'list' | 'map';

// ── Props ─────────────────────────────────────────────────────────────────────

interface Props {
  memories: PassportMemory[];
  stamps: PassportStamp[];
  postcards: PassportPostcard[];
  trips: TripRow[];
}

// ── Filter bar ────────────────────────────────────────────────────────────────

interface FilterBarProps {
  active: ContentFilter;
  onChange: (f: ContentFilter) => void;
  counts: Record<ContentFilter, number>;
}

const FILTER_OPTIONS: { value: ContentFilter; label: string }[] = [
  { value: 'all',       label: 'All' },
  { value: 'memories',  label: 'Memories' },
  { value: 'stamps',    label: 'Stamps' },
  { value: 'postcards', label: 'Postcards' },
  { value: 'trips',     label: 'Trips' },
];

function FilterBar({ active, onChange, counts }: FilterBarProps) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={f.row}
      style={f.scroll}
    >
      {FILTER_OPTIONS.map(({ value, label }) => {
        const isActive = active === value;
        const count = counts[value];
        // Hide chips with 0 items (except "All")
        if (value !== 'all' && count === 0) return null;
        return (
          <Pressable accessibilityRole="button" aria-pressed={isActive} // react-native-web drops accessibilityState
            key={value}
            style={({ pressed }) => [f.chip, isActive && f.chipActive, pressed && s.pressed]}
            onPress={() => onChange(value)}
            hitSlop={4}
          >
            <Text style={[f.chipText, isActive && f.chipTextActive]}>
              {label}
              {value !== 'all' && (
                <Text style={[f.chipCount, isActive && f.chipCountActive]}>
                  {' '}{count}
                </Text>
              )}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

// ── Flat pin badge (web map substitute) ───────────────────────────────────────

interface PinBadgeProps {
  label: string;
  selected: boolean;
  onPress: () => void;
}

function DestinationPinBadge({ label, selected, onPress }: PinBadgeProps) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} aria-pressed={selected} onPress={onPress} hitSlop={12}>
      <DestinationMark label={label} selected={selected} />
    </Pressable>
  );
}

// ── DestinationsTab (web) ─────────────────────────────────────────────────────

export function DestinationsTab({ memories, stamps, postcards, trips }: Props) {
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [activeFilter, setActiveFilter] = useState<ContentFilter>('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const groups = useMemo(
    () => groupByDestination(memories, stamps, postcards, trips),
    [memories, stamps, postcards, trips],
  );

  // Filter groups by active content-type filter
  const filteredGroups = useMemo(() => {
    if (activeFilter === 'all') return groups;
    return groups.filter((g) => {
      switch (activeFilter) {
        case 'memories':  return g.memories.length > 0;
        case 'stamps':    return g.stamps.length > 0;
        case 'postcards': return g.postcards.length > 0;
        case 'trips':     return g.trips.length > 0;
        default:          return true;
      }
    });
  }, [groups, activeFilter]);

  // Per-filter destination counts for the chip bar labels
  const filterCounts = useMemo((): Record<ContentFilter, number> => ({
    all:       groups.length,
    memories:  groups.filter((g) => g.memories.length > 0).length,
    stamps:    groups.filter((g) => g.stamps.length > 0).length,
    postcards: groups.filter((g) => g.postcards.length > 0).length,
    trips:     groups.filter((g) => g.trips.length > 0).length,
  }), [groups]);

  // Reset active filter to 'all' when the selected chip becomes hidden (count=0)
  useEffect(() => {
    if (activeFilter !== 'all' && filterCounts[activeFilter] === 0) {
      setActiveFilter('all');
    }
  }, [activeFilter, filterCounts]);

  // Deselect pin if it's filtered out
  useEffect(() => {
    if (selectedKey && !filteredGroups.find((g) => g.key === selectedKey)) {
      setSelectedKey(null);
    }
  }, [filteredGroups, selectedKey]);

  const selectedGroup = filteredGroups.find((g) => g.key === selectedKey) ?? null;

  // A city that the table of cities does not know has no place on the drawn map. Its pin lies under it.
  const placed = useMemo(() => filteredGroups.flatMap((g) => {
    const at = getCityCentroid(g.city);
    return at ? [{ key: g.key, lat: at[0], lng: at[1] }] : [];
  }), [filteredGroups]);
  const unplaced = filteredGroups.filter((g) => !placed.some((p) => p.key === g.key));

  if (groups.length === 0) {
    return <NoDestinations />;
  }

  // ── Toggle header ─────────────────────────────────────────────────────────

  const toggleHeader = (
    <View style={s.toggleRow}>
      <Text style={s.toggleLabel} accessibilityRole="header">
        {filteredGroups.length}{activeFilter !== 'all' ? `/${groups.length}` : ''}{' '}
        {filteredGroups.length === 1 ? 'destination' : 'destinations'}
      </Text>
      <View style={s.toggleBtns}>
        <Pressable accessibilityRole="button" aria-pressed={viewMode === 'list'}
          style={({ pressed }) => [s.toggleBtn, viewMode === 'list' && s.toggleBtnActive, pressed && s.pressed]}
          onPress={() => setViewMode('list')}
          hitSlop={6}
        >
          <List size={18} strokeWidth={2.3} color={viewMode === 'list' ? brand.paper : brand.ink} />
          <Text style={[s.toggleBtnText, viewMode === 'list' && s.toggleBtnTextActive]}>
            List
          </Text>
        </Pressable>
        <Pressable accessibilityRole="button" aria-pressed={viewMode === 'map'}
          style={({ pressed }) => [s.toggleBtn, viewMode === 'map' && s.toggleBtnActive, pressed && s.pressed]}
          onPress={() => setViewMode('map')}
          hitSlop={6}
        >
          <MapIcon size={18} strokeWidth={2.3} color={viewMode === 'map' ? brand.paper : brand.ink} />
          <Text style={[s.toggleBtnText, viewMode === 'map' && s.toggleBtnTextActive]}>
            Map
          </Text>
        </Pressable>
      </View>
    </View>
  );

  // ── Filter chip bar ───────────────────────────────────────────────────────

  const filterBar = (
    <FilterBar
      active={activeFilter}
      onChange={(fVal) => {
        setActiveFilter(fVal);
        setSelectedKey(null);
      }}
      counts={filterCounts}
    />
  );

  // ── Map mode (web: a drawn map) ─────────────────────────────────────────

  if (viewMode === 'map') {
    const pinOf = (group: DestinationGroup) => (
      <DestinationPinBadge
        key={group.key}
        label={group.city}
        selected={selectedKey === group.key}
        onPress={() =>
          setSelectedKey((prev) => (prev === group.key ? null : group.key))
        }
      />
    );
    return (
      <View style={s.listWrapper}>
        {toggleHeader}
        {filterBar}

        {/* The drawn map — the interactive one is native-only */}
        {placed.length > 0 ? (
          <DrawnMap pins={placed} apart={64} renderPin={(key) => pinOf(filteredGroups.find((group) => group.key === key)!)} />
        ) : null}
        {unplaced.length > 0 ? <View style={s.unplaced}>{unplaced.map(pinOf)}</View> : null}

        {/* Selected-destination callout */}
        {selectedGroup && (
          <DestinationCallout
            group={selectedGroup}
            activeFilter={activeFilter}
            closeLabel="Close"
            onClose={() => setSelectedKey(null)}
            onOpen={() => {
              setSelectedKey(null);
              openDestination(selectedGroup);
            }}
          />
        )}

        <View style={s.unmappedNote}>
          <Text style={s.unmappedText}>
            The interactive destination map is available in the mobile app.
          </Text>
        </View>
      </View>
    );
  }

  // ── List mode ─────────────────────────────────────────────────────────────

  return (
    <View style={s.listWrapper}>
      {toggleHeader}
      {filterBar}
      <FlatList
        data={filteredGroups}
        keyExtractor={(item) => item.key}
        renderItem={({ item }) => <DestinationCard group={item} />}
        contentContainerStyle={s.list}
        scrollEnabled={false}
        ItemSeparatorComponent={() => <View style={s.separator} />}
        ListEmptyComponent={
          <View style={s.filterEmpty}>
            <Text style={s.filterEmptyText}>
              No destinations with {activeFilter} yet.
            </Text>
          </View>
        }
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const f = StyleSheet.create({
  // It runs to both edges of the page
  scroll: { flexGrow: 0, marginBottom: 18, marginHorizontal: -16 },
  row: { flexDirection: 'row', gap: 8, paddingHorizontal: 16 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 22, backgroundColor: color.haze, },
  chipActive: { backgroundColor: brand.ink },
  chipText: { ...voice.button, fontSize: 15, color: brand.ink },
  chipTextActive: { color: brand.paper },
  chipCount: {
    color: color.muteStrong,
  },
  chipCountActive: { color: brand.onInk },
});

const s = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  // ── Toggle row ──────────────────────────────────────────────────────────────
  toggleRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 16 },
  toggleLabel: { ...voice.section, color: brand.ink, marginLeft: 4, flexShrink: 1 },
  toggleBtns: { flexDirection: 'row', gap: 6 },
  toggleBtn: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, paddingHorizontal: 16, borderRadius: 22, backgroundColor: brand.soft },
  toggleBtnActive: { backgroundColor: brand.ink },
  toggleBtnText: { ...voice.button, fontSize: 15, color: brand.ink },
  toggleBtnTextActive: { color: brand.paper },

  // ── Cities without a place on the drawn map ─────────────────────────────────
  unplaced: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },

  unmappedNote: { marginTop: 12, paddingHorizontal: 18, paddingVertical: 14, borderRadius: 18, backgroundColor: brand.soft },
  unmappedText: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: brand.ink },

  // ── List mode ────────────────────────────────────────────────────────────────
  listWrapper: { paddingHorizontal: 16, paddingBottom: 32 },
  list: { paddingBottom: 0 },
  separator: { height: 14 },
  filterEmpty: { padding: 24, borderRadius: corner.tile, backgroundColor: brand.tint },
  filterEmptyText: { ...voice.card, color: brand.ink },
});
