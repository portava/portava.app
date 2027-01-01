/**
 * SavedPlacesMapView — renders bookmarked Discovery places as pins on a
 * MapLibre map (native iOS/Android only).
 *
 * Metro automatically selects SavedPlacesMapView.web.tsx on web builds,
 * so this file is compiled only for native.
 *
 * Requires: @maplibre/maplibre-react-native (task #566 scaffold).
 * Requires an EAS dev build — does not run in Expo Go.
 *
 * Style: uses MapTiler Streets when EXPO_PUBLIC_MAPTILER_KEY is set,
 * otherwise falls back to the MapLibre demo tiles.
 */
import { codeWords } from '../lib/codeWords.ts';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ScrollView } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Map, Camera } = _ml as typeof import('@maplibre/maplibre-react-native');
import type { CameraRef, LngLatBounds } from '@maplibre/maplibre-react-native';
import { MapPin, Route, X } from 'lucide-react-native';
import type { BookmarkedPlace } from '../services/discoveryBookmarks.ts';
import { avatar } from '../theme/tokens.ts';
import { brand, corner, voice } from '../theme/brand.ts';
import { PillButton } from './place/PhotoPage.tsx';
import { EmptyState } from './ui/EmptyState.tsx';
import { SpokenMarker } from './map/SpokenMarker.tsx';
import {
  UNCATEGORIZED,
  filterMappable,
  uniqueCategories,
  categoryCounts,
  resolveStoredCategory,
  resolveSelectedId,
  filterVisible,
  shouldShowNoPinsOverlay,
  computeBounds,
} from './savedPlacesMapHelpers.ts';
import {
  readRawCategoryFilter,
  saveCategoryFilter,
  resolveCategoryStorageKey,
} from './savedPlacesMapFilterStorage.ts';

// ── Map style ─────────────────────────────────────────────────────────────────

import { MAP_STYLE_URL as MAP_STYLE } from '../constants/mapStyle.ts';
import { webState } from '../lib/spokenOnWeb.ts';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface SavedPlacesMapViewProps {
  places: BookmarkedPlace[];
  onPlanRoute: (place: BookmarkedPlace) => void;
  /** Stable identifier used to key the persisted category filter.
   *  Defaults to 'global' (the single shared wishlist).
   *  Pass a trip or wishlist id to give each list an independent filter state. */
  listId?: string;
}

// ── Pin component ─────────────────────────────────────────────────────────────

interface PinProps {
  selected: boolean; name: string;
  onPress: () => void;
}

function Pin({ selected, name, onPress }: PinProps) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={name} accessibilityState={{ selected }} {...webState({ selected })} onPress={onPress} hitSlop={8}>
      <View style={[pin.wrap, selected && pin.wrapSelected]}>
        <MapPin size={16} strokeWidth={2.4} color={selected ? brand.paper : brand.ink} />
      </View>
    </Pressable>
  );
}

const pin = StyleSheet.create({
  wrap: {
    width: avatar.s34, height: avatar.s34,
    borderRadius: avatar.s34 / 2,
    borderWidth: 3, borderColor: brand.paper,
    backgroundColor: brand.orange,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wrapSelected: {
    backgroundColor: brand.ink,
    width: avatar.s40, height: avatar.s40,
    borderRadius: avatar.s40 / 2,
  },
});

// ── Callout card ──────────────────────────────────────────────────────────────

interface CalloutCardProps {
  place: BookmarkedPlace;
  onPlanRoute: () => void;
  onDismiss: () => void;
}

function CalloutCard({ place, onPlanRoute, onDismiss }: CalloutCardProps) {
  return (
    <View style={card.wrap}>
      <View style={card.header}>
        <View style={card.words}>
          <Text style={card.name} numberOfLines={2}>{place.name}</Text>
          {place.category ? (
            <Text style={card.meta} numberOfLines={1}>{codeWords(place.category)}</Text>
          ) : null}
          {place.address ? (
            <Text style={card.meta} numberOfLines={2}>{place.address}</Text>
          ) : null}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onDismiss} hitSlop={4} style={card.close}>
          <X size={20} strokeWidth={2.4} color={brand.paper} />
        </Pressable>
      </View>
      <PillButton tone="main" icon={Route} label="Plan route" onPress={onPlanRoute} />
    </View>
  );
}

const card = StyleSheet.create({
  wrap: {
    position: 'absolute',
    bottom: 20,
    left: 12,
    right: 12,
    maxWidth: 480,
    backgroundColor: brand.dark,
    borderRadius: corner.card,
    padding: 18,
    gap: 16,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  words: { flex: 1, minWidth: 0, gap: 3 },
  name: { ...voice.card, color: brand.paper },
  meta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.onInk },
  close: {
    width: avatar.s40, height: avatar.s40,
    borderRadius: avatar.s40 / 2,
    backgroundColor: brand.inkLine,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

// ── Category filter chips ─────────────────────────────────────────────────────

interface CategoryChipsProps {
  categories: string[];
  counts: Record<string, number>;
  totalCount: number;
  selected: string | null;
  onSelect: (cat: string | null) => void;
}

function CategoryChips({ categories, counts, totalCount, selected, onSelect }: CategoryChipsProps) {
  // Hide when fewer than 2 distinct categories exist: with 0 or 1 category,
  // switching between "All" and the single chip would show the same set of pins,
  // so the chips add noise without giving the user any meaningful filter choice.
  if (categories.length < 2) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={chips.row}
      contentContainerStyle={chips.content}
    >
      <Pressable
        testID="map-chip-all"
        accessibilityRole="button"
        accessibilityState={{ selected: selected === null }}
        accessibilityLabel={`All, ${totalCount} places`}
        style={[chips.chip, selected === null && chips.active]}
        onPress={() => onSelect(null)}
      >
        <Text style={[chips.label, selected === null && chips.activeLabel]}>
          All ({totalCount})
        </Text>
      </Pressable>
      {categories.map((cat) => {
        const label = cat === UNCATEGORIZED ? 'Uncategorized' : cat;
        const count = counts[cat] ?? 0;
        return (
          <Pressable
            key={cat}
            testID={`map-chip-${cat}`}
            accessibilityRole="button"
            accessibilityState={{ selected: selected === cat }}
            accessibilityLabel={`${label}, ${count} places`}
            style={[chips.chip, selected === cat && chips.active]}
            onPress={() => onSelect(cat)}
          >
            <Text style={[chips.label, selected === cat && chips.activeLabel]}>
              {label} ({count})
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const chips = StyleSheet.create({
  row: {
    position: 'absolute',
    top: 12,
    left: 0,
    right: 0,
    flexGrow: 0,
  },
  content: {
    gap: 8,
    paddingHorizontal: 12,
  },
  chip: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 17,
    borderRadius: 22,
    backgroundColor: brand.paper,
  },
  active: {
    backgroundColor: brand.ink,
  },
  label: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
    letterSpacing: -0.25,
    color: brand.ink,
    fontVariant: ['tabular-nums'],
  },
  activeLabel: {
    color: brand.paper,
  },
});

// ── Main component ────────────────────────────────────────────────────────────

export function SavedPlacesMapView({ places, onPlanRoute, listId = 'global' }: SavedPlacesMapViewProps) {
  const cameraRef = useRef<CameraRef>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<string | null>(null);

  const mappable = useMemo(() => filterMappable(places), [places]);

  const categories = useMemo(() => uniqueCategories(mappable), [mappable]);
  const counts     = useMemo(() => categoryCounts(mappable), [mappable]);

  // Resolve the effective category synchronously during render so that when the
  // last pin in a category is removed, the filter resets to "All" in the same
  // render pass — eliminating the one-frame "No pins in this category" flash
  // that a useEffect reset would cause.
  const effectiveCategory = useMemo(
    () => resolveStoredCategory(activeCategory, categories),
    [activeCategory, categories],
  );

  // Resolved lazily (may involve the account-scoping migration) — see
  // resolveCategoryStorageKey. null means "no key available" (flag on, no
  // account signed in yet); reads/writes are skipped in that case rather
  // than falling back to the legacy unscoped key.
  const [storageKey, setStorageKey] = useState<string | null>(null);

  // Always-current ref so the async restore callback validates against the
  // latest categories, not the closure snapshot captured when the effect ran.
  const categoriesRef = useRef<string[]>(categories);
  useEffect(() => {
    categoriesRef.current = categories;
  }, [categories]);

  // Restore persisted category on mount (or when listId changes).
  //
  // Uses readRawCategoryFilter (no categories snapshot) + categoriesRef so the
  // stored value is validated against the LATEST categories when the Promise
  // resolves. This fixes a race condition where a fast network refresh could
  // repopulate categories between the effect firing and the Promise resolving,
  // causing a valid stored category to be silently discarded as stale.
  useEffect(() => {
    let cancelled = false;
    resolveCategoryStorageKey(AsyncStorage, listId).then((key) => {
      if (cancelled) return;
      setStorageKey(key);
      if (key === null) return;
      readRawCategoryFilter(AsyncStorage, key).then((raw) => {
        if (cancelled) return;
        if (raw && categoriesRef.current.includes(raw)) {
          setActiveCategory(raw);
        }
      });
    });
    return () => {
      cancelled = true;
    };
  }, [listId]);

  const visible = useMemo(
    () => filterVisible(mappable, effectiveCategory),
    [mappable, effectiveCategory],
  );

  const selected = useMemo(
    () => visible.find((p) => p.id === selectedId) ?? null,
    [visible, selectedId],
  );

  // If the selected place disappears from the visible list (removed or filtered
  // out), clear selectedId so the callout card is dismissed immediately.
  useEffect(() => {
    const resolved = resolveSelectedId(selectedId, visible);
    if (resolved !== selectedId) setSelectedId(resolved);
  }, [visible, selectedId]);

  // Fit camera to the visible places whenever the list changes
  useEffect(() => {
    const bounds = computeBounds(visible);
    if (!bounds || !cameraRef.current) return;
    cameraRef.current.fitBounds(bounds, { padding: { top: 56, right: 24, bottom: 160, left: 24 }, duration: 500 });
  }, [visible]);

  // Clear selection and persist category when it changes.
  const handleCategoryChange = useCallback((cat: string | null) => {
    setActiveCategory(cat);
    setSelectedId(null);
    if (storageKey !== null) saveCategoryFilter(AsyncStorage, storageKey, cat);
  }, [storageKey]);

  if (mappable.length === 0) {
    return <EmptyState icon={MapPin} title="No pins available" description="Save places with coordinates from Discovery to see them on the map." />;
  }

  return (
    <View style={{ flex: 1 }}>
      <Map mapStyle={MAP_STYLE} style={{ flex: 1 }}>
        <Camera ref={cameraRef} />
        {visible.map((place) => {
          const name = place.name.trim() || 'Saved place', isSelected = place.id === selectedId;
          return (
            <SpokenMarker
              key={place.id}
              name={name}
              selected={isSelected}
              lngLat={[place.lng!, place.lat!]}
            >
              <Pin
                selected={isSelected} name={name}
                onPress={() => setSelectedId(isSelected ? null : place.id)}
              />
            </SpokenMarker>
          );
        })}
      </Map>

      {/* Category filter chips — overlaid at the top of the map */}
      <CategoryChips
        categories={categories}
        counts={counts}
        totalCount={mappable.length}
        selected={effectiveCategory}
        onSelect={handleCategoryChange}
      />

      {/* Selected place callout card — overlaid at the bottom */}
      {selected != null && (
        <CalloutCard
          place={selected}
          onPlanRoute={() => { onPlanRoute(selected); setSelectedId(null); }}
          onDismiss={() => setSelectedId(null)}
        />
      )}

      {/* "No pins in this category" overlay — shown when the active filter yields zero pins */}
      {shouldShowNoPinsOverlay(effectiveCategory, visible.length) && (
        <View style={s.noPinsOverlay}>
          <EmptyState icon={MapPin} title="No pins in this category" description={`None of your saved places in "${effectiveCategory}" have map coordinates.`} />
        </View>
      )}

      {/* "N places without coords" notice */}
      {places.length - mappable.length > 0 && selectedId === null && (
        <View style={s.noCoordsNotice}>
          <Text style={s.noCoordsText}>
            {places.length - mappable.length} saved place
            {places.length - mappable.length === 1 ? '' : 's'} without coordinates not shown
          </Text>
        </View>
      )}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  noPinsOverlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.9)',
  },
  noCoordsNotice: {
    position: 'absolute',
    bottom: 20,
    alignSelf: 'center',
    maxWidth: '92%',
    backgroundColor: brand.ink,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  noCoordsText: {
    color: brand.paper,
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
});
