import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Plus, Search, SlidersHorizontal, X } from 'lucide-react-native';
import { brand, corner, fitDisplay } from '../../theme/brand.ts';
import { avatar, maxTextScale } from '../../theme/tokens.ts';
import { cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';

const SEARCH_HEIGHT = 62, FOOT = 16;

interface DiscoverHeroProps {
  /** Empty while no city is known. */
  destination: string;
  /** The status bar lies on this. */
  topInset: number;
  /** Without the headline: the map and the open filters need the room. */
  small: boolean;
  narrow: boolean;
  /** The button that changes the city. */
  cityButton: React.ReactNode;
  /** Absent for a viewer who cannot submit a place. */
  onSubmitPlace?: () => void;
  onSearch: () => void;
  filtersOpen: boolean;
  activeFilters: number;
  onToggleFilters: () => void;
  /** How far the page scrolls before the search field has reached the status bar. There it stays. */
  onRise: (distance: number) => void;
  /** The keyboard has reached the row at the very top, which may lie above the screen by now. */
  onTopReached?: () => void;
}

/**
 * The top of Discover: the headline, and the search field as the first thing to touch. It wears the city: its photograph
 * where there is one, and the orange of the brand, with ink words, where there is none or no city was chosen.
 */
export function DiscoverHero({
  destination, topInset, small, narrow, cityButton, onSubmitPlace, onSearch, filtersOpen, activeFilters, onToggleFilters, onRise, onTopReached,
}: DiscoverHeroProps) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720));
  const photo = cityPhotoUri(destination) !== null;
  // With a city, the page below holds all of it at once, and the headline says so.
  const lead = destination ? 'All of' : 'Discover';
  const accent = destination || 'anywhere.';
  // Already as large as the page is wide, so it does not grow with the text size of the phone: a city would lose its end.
  const size = Math.round(fitDisplay([lead, accent], width - 44, destination ? 96 : 80) / Math.max(1, fontScale));

  const content = (
    <View testID="discovery-hero" pointerEvents="box-none" style={[s.content, { paddingTop: topInset + 10 }]} onLayout={event => {
      setWidth(event.nativeEvent.layout.width);
      // From the height: a browser tells of a new size and not of a new place, and the search field only moves.
      onRise(Math.max(0, event.nativeEvent.layout.height - topInset - SEARCH_HEIGHT - FOOT - 8));
    }}>
      <FrontStatusBar style={photo ? 'light' : 'dark'} />
      <View style={s.bar} pointerEvents="box-none" onFocus={onTopReached}>
        {cityButton}
        {onSubmitPlace && (
          <Pressable accessibilityRole="button" accessibilityLabel="Submit a place" testID="submit-place-btn"
            style={({ pressed }) => [s.submit, pressed && s.pressed]} onPress={onSubmitPlace}>
            <Plus size={21} strokeWidth={2.4} color={brand.paper} />
          </Pressable>
        )}
      </View>
      {!small && (
        <View pointerEvents="none"><TiltHeading key={accent} lead={lead} accent={accent} size={size} style={s.headline}
          color={photo ? brand.paper : brand.ink} accentColor={photo ? brand.accent : brand.paper} /></View>
      )}
      <View style={s.search}>
        <Pressable
          style={({ pressed }) => [s.searchLink, pressed && s.searchPressed]}
          onPress={onSearch}
          accessible
          accessibilityRole="search"
          accessibilityLabel="Open search"
          accessibilityHint="Search travelers, trips, events, places, or hashtags"
        >
          <Search size={23} strokeWidth={2.5} color={brand.ink} />
          <Text style={s.searchText} numberOfLines={1} maxFontSizeMultiplier={maxTextScale.control}>
            {(narrow && 'Search Rumazi') || 'Search places, trips and people'}
          </Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Discovery filters" accessibilityState={{ expanded: filtersOpen }} {...webState({ expanded: filtersOpen })}
          accessibilityValue={{ text: `${activeFilters} active` }}
          testID="discovery-filters-toggle"
          style={({ pressed }) => [s.filters, pressed && s.pressed]}
          onPress={onToggleFilters}
        >
          {filtersOpen
            ? <X size={21} strokeWidth={2.4} color={brand.paper} />
            : <SlidersHorizontal size={20} strokeWidth={2.3} color={brand.paper} />}
          {activeFilters > 0 && (
            <View testID="discovery-filters-badge" style={[s.badge, { borderColor: photo ? brand.ink : brand.paper }]}>
              <Text style={s.badgeText} maxFontSizeMultiplier={maxTextScale.tight}>{activeFilters}</Text>
            </View>
          )}
        </Pressable>
      </View>
    </View>
  );
  // The ground lets a finger through to the list under it: a drag that starts on the headline scrolls the page.
  return (
    <View style={s.hero} pointerEvents="box-none">
      <View style={s.corners} pointerEvents="none" />
      <View style={[s.ground, !photo && s.plain]} pointerEvents="none">
        {photo && (
          <CityPhoto city={destination} shade="hero" width={1000} height={1000} style={StyleSheet.absoluteFill}>
            {/* The headline lies over the middle, where the shade of a hero is at its lightest. */}
            <LinearGradient colors={['rgba(20,20,22,0)', 'rgba(20,20,22,0.42)', 'rgba(20,20,22,0.42)', 'rgba(20,20,22,0)']} locations={[0.05, 0.28, 0.72, 0.95]} style={StyleSheet.absoluteFill} />
          </CityPhoto>
        )}
      </View>
      {content}
    </View>
  );
}

const s = StyleSheet.create({
  hero: { zIndex: 2 },
  // The page behind the two round corners, so that no card shows there on its way out.
  corners: { position: 'absolute', left: 0, right: 0, bottom: 0, height: corner.card + 8, backgroundColor: brand.paper },
  ground: { ...StyleSheet.absoluteFillObject, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8, overflow: 'hidden' },
  plain: { backgroundColor: brand.orange },
  content: { paddingHorizontal: 16, paddingBottom: FOOT },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  submit: { width: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  headline: { marginTop: 20, marginHorizontal: 6 },
  search: { marginTop: 8, flexDirection: 'row', alignItems: 'center', height: SEARCH_HEIGHT, borderRadius: SEARCH_HEIGHT / 2, backgroundColor: brand.paper, paddingRight: 7 },
  searchLink: { flex: 1, height: SEARCH_HEIGHT, paddingLeft: 19, paddingRight: 6, flexDirection: 'row', alignItems: 'center', gap: 11, borderRadius: 31 },
  searchText: { flex: 1, fontSize: 15.5, lineHeight: 21, letterSpacing: -0.4, fontWeight: '600', color: brand.secondary },
  searchPressed: { opacity: 0.6 },
  filters: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  badge: { position: 'absolute', top: -4, right: -4, minWidth: 22, height: 22, borderRadius: 11, borderWidth: 2, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  badgeText: { fontSize: 11, lineHeight: 14, fontWeight: '800', color: brand.ink },
  pressed: { transform: [{ scale: 0.95 }], opacity: 0.9 },
});
