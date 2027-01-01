/**
 * PlaceQuickActions — what can be done with a tagged place, in one row, on any surface that has one.
 *
 *   + Trip     → PlanPickerController (existing trip-plan flow)
 *   + Event    → AddToEventSheet (pick from user's upcoming events)
 *   Navigate   → openMapsNavigation (Apple/Google Maps deep-link)
 *
 * Variants:
 *   'dark'  (default) — two quiet round buttons and a plain link in white, for the shade on a
 *            full-screen picture (Watch, Gems, MediaViewer).
 *   'light' — the same in ink, small, for a white card.
 */
import React, { useCallback, useState } from 'react';
import { View, Text, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { Navigation, Calendar, Plus } from 'lucide-react-native';
import { space, radius, layout } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { usePlanPicker } from './PlanPickerController.tsx';
import { AddToEventSheet } from './AddToEventSheet.tsx';
import { openMapsNavigation, type MapsPlace } from '../lib/maps.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface QuickActionsPlace extends MapsPlace {
  /** Canonical place ID — used as the PlanPicker sourceId (falls back to sourceId prop). */
  id?: string;
}

export interface PlaceQuickActionsProps {
  place: QuickActionsPlace;
  /**
   * ID used for PlanPicker / AddToEventSheet when place.id is absent.
   * Typically the post / item ID.
   */
  sourceId?: string; /** The served Discovery exposure of this card; absent when nothing served it. */ recommendationId?: string | null;
  /**
   * 'dark'  — white, on the shade of a full-screen picture
   * 'light' — ink, on a white card
   */
  variant?: 'dark' | 'light';
  /** Opens the sheet of the events itself. For a page that draws these buttons in another place while it is open. */
  onEvent?: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function PlaceQuickActions({
  place,
  sourceId, recommendationId,
  variant = 'dark',
  onEvent,
}: PlaceQuickActionsProps) {
  const { open: openPlanPicker } = usePlanPicker();
  const [eventSheetOpen, setEventSheetOpen] = useState(false);

  const resolvedSourceId = place.id ?? sourceId ?? '';

  const handleAddToTrip = useCallback(() => {
    const locationParts = [place.name, place.city].filter(Boolean);
    openPlanPicker({
      id: resolvedSourceId,
      type: 'place',
      title: place.name,
      city: place.city ?? undefined,
      locationName: locationParts.join(', ') || undefined,
      lat: place.lat ?? null,
      lng: place.lng ?? null, rankSurface: recommendationId ? 'discovery' : null, rankRecommendationId: recommendationId,
    });
  }, [place, resolvedSourceId, recommendationId, openPlanPicker]);

  const handleNavigate = useCallback(() => {
    openMapsNavigation(place);
  }, [place]);

  const light = variant === 'light';
  // On the narrowest phones the row keeps to one line: the words stay, two of the icons go.
  const tight = useWindowDimensions().width < 360 && !light;
  const chipStyle = light ? s.chipLight : tight ? [s.chipDark, s.chipTight] : s.chipDark;
  const chipTextStyle = light ? s.chipTextLight : s.chipTextDark;
  const icon = { size: light ? 14 : 17, color: light ? brand.ink : brand.paper, strokeWidth: 2.4 };

  return (
    <>
      <View style={[s.row, !light && s.rowDark]}>
        {/* + Trip */}
        <Pressable
          style={({ pressed }) => [chipStyle, pressed && s.pressed]}
          onPress={handleAddToTrip}
          accessibilityRole="button"
          accessibilityLabel="Add to trip"
          hitSlop={layout.hitSlop}
        >
          <Plus {...icon} />
          <Text style={chipTextStyle}>Trip</Text>
        </Pressable>

        {/* + Event */}
        <Pressable
          style={({ pressed }) => [chipStyle, pressed && s.pressed]}
          onPress={onEvent ?? (() => setEventSheetOpen(true))}
          accessibilityRole="button"
          accessibilityLabel="Add to event"
          hitSlop={layout.hitSlop}
        >
          {tight ? null : <Calendar {...icon} />}
          <Text style={chipTextStyle}>Event</Text>
        </Pressable>

        {/* Navigate — only when honest coordinates are available.
            Mirrors the guard in PlaceCard: null coords → button absent.
            A name-only geocode fallback would silently anchor on the viewer's
            own location and produce cross-city bogus directions. */}
        {(place.lat != null && place.lng != null) && (
          <Pressable
            style={({ pressed }) => [light ? s.chipLight : s.link, pressed && s.pressed]}
            onPress={handleNavigate}
            accessibilityRole="button"
            accessibilityLabel="Navigate to this place"
            hitSlop={layout.hitSlop}
          >
            {tight ? null : <Navigation {...icon} />}
            <Text style={chipTextStyle}>Navigate</Text>
          </Pressable>
        )}
      </View>

      {eventSheetOpen && (
        <AddToEventSheet
          visible={eventSheetOpen}
          place={place}
          onClose={() => setEventSheetOpen(false)}
        />
      )}
    </>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const chipBase = {
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  borderRadius: radius.pill,
};

const s = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    flexWrap: 'wrap',
  },
  rowDark: { rowGap: space.xs },
  chipDark: {
    ...chipBase,
    gap: 6, minHeight: 44, paddingHorizontal: 15,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  chipTight: { gap: 4, paddingHorizontal: 12 },
  chipLight: {
    ...chipBase,
    gap: 5, paddingHorizontal: 11, paddingVertical: 7,
    backgroundColor: brand.soft,
  },
  /** On the shade itself: the third of the row is a link, not a third button. */
  link: { ...chipBase, gap: 6, minHeight: 44, paddingHorizontal: 6 },
  chipTextDark: {
    fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3,
    color: brand.paper,
  },
  chipTextLight: {
    fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.2,
    color: brand.ink,
  },
  pressed: {
    opacity: 0.72, transform: [{ scale: 0.975 }],
  },
});
