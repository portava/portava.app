/**
 * Gems — Hidden Gems discovery screen
 * Route: /gems
 *
 * Tab bar: Discover · Saved · Layover
 */
import { useSession } from '../../src/context/SessionContext';
import { isHiddenCard, useHiddenChoices } from '../../src/services/hiddenChoices';
import { EventMenuFlatList } from '../../src/features/eventMenu/EventMenuScrollView.tsx';
import React, { useState, useCallback, useMemo } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  BadgeCheck, Bookmark, CircleX, Compass, Gem, Heart, KeyRound, Landmark, LayoutGrid, Leaf, Map as MapIcon, Mountain, Navigation, Plane, Plus, Search, Store, Utensils, Wine,
  type LucideIcon,
} from 'lucide-react-native';
import { useRouter } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { useGemList, useSavedGems, useLayoverGems } from '../../src/hooks/useHiddenGems';
import { getCurrentGps } from '../../src/services/location';
import type { HiddenGem, GemCategory } from '../../src/services/hiddenGems';
import { GemTile } from '../../src/components/gems/GemTile.tsx';
import { Tabs, TicketCard } from '../../src/components/place/PhotoPage.tsx';
import { AppHeader } from '../../src/components/ui/AppHeader.tsx'; import { EmptyState } from '../../src/components/ui/EmptyState.tsx'; import { ErrorState } from '../../src/components/ui/ErrorState.tsx'; import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse';
import { useFeatureFlags } from '../../src/context/FeatureFlagsContext';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { webState } from '../../src/lib/spokenOnWeb.ts';

// ── Category filter ───────────────────────────────────────────────────────────

const CATEGORIES: Array<{ key: GemCategory | 'all'; label: string; icon: LucideIcon }> = [
  { key: 'all',          label: 'All',       icon: LayoutGrid },
  { key: 'food',         label: 'Food',      icon: Utensils },
  { key: 'drink',        label: 'Drink',     icon: Wine },
  { key: 'nature',       label: 'Nature',    icon: Leaf },
  { key: 'culture',      label: 'Culture',   icon: Landmark },
  { key: 'adventure',    label: 'Adventure', icon: Compass },
  { key: 'viewpoint',    label: 'Views',     icon: Mountain },
  { key: 'local_secret', label: 'Local',     icon: KeyRound },
  { key: 'market',       label: 'Market',    icon: Store },
  { key: 'wellness',     label: 'Wellness',  icon: Heart },
];

const fromGem = (gem: HiddenGem) => ({ category: gem.category, topics: gem.vibeTags });

/** The chosen ones are ink, the others plain words. */
function Choice({ icon: Icon, label, on, onPress, large }: { icon?: LucideIcon; label: string; on: boolean; onPress: () => void; large?: boolean }) {
  const words = on ? brand.paper : brand.ink;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on }} {...webState({ selected: on })} onPress={onPress}
      style={({ pressed }) => [s.choice, large && s.choiceLarge, on && s.choiceOn, pressed && s.pressed]}>
      {Icon ? <Icon size={18} strokeWidth={2.2} color={words} /> : null}
      <Text style={[s.choiceText, large && s.choiceTextLarge, { color: words }]}>{label}</Text>
    </Pressable>
  );
}

/** Two gems in the shape of the result. */
function GemsLoading() {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading gems" accessibilityState={{ busy: true }} style={s.list}>
      {[0, 1].map(i => (
        <View key={i} style={s.bone}>
          <ShimmerBox height={330} borderRadius={corner.card} />
          <ShimmerBox width="82%" height={18} borderRadius={9} />
          <ShimmerBox width="46%" height={14} borderRadius={7} />
        </View>
      ))}
    </View>
  );
}

const Gap = () => <View style={s.gap} />;

/** What stands in place of the list keeps the room of the bar. */
function Alone({ children }: { children: React.ReactNode }) {
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.alone}>{children}<NavBarFiller /></ScrollView>;
}

// ── Discover tab ──────────────────────────────────────────────────────────────

function DiscoverTab({ guide }: { /** The invitation to become a guide, while that is open. */ guide: React.ReactNode }) {
  const router = useRouter();
  const navBarScrollHandler = useNavBarScrollHandler();
  const [city, setCity]           = useState('');
  const [category, setCategory]   = useState<GemCategory | 'all'>('all');
  const [appliedCity, setApplied] = useState('');
  const [nearMe, setNearMe]       = useState(false);
  const [myCoords, setMyCoords]   = useState<{ lat: number; lng: number } | null>(null);

  const { gems: found, loading, error, refresh } = useGemList({
    city:     appliedCity || undefined,
    category: category === 'all' ? undefined : category,
  });

  const hidden = useHiddenChoices(); const { userId } = useSession();
  const allGems = useMemo(() => found.filter((g) => g.submittedBy === userId || !isHiddenCard(hidden, fromGem(g))), [found, hidden, userId]);

  // Real "Near Me": fetch device GPS on demand, then filter/sort by distance.
  const handleNearMe = useCallback(async () => {
    if (nearMe) { setNearMe(false); return; }
    const fix = await getCurrentGps();
    if (!fix.granted || fix.lat == null || fix.lng == null) {
      Alert.alert('Location unavailable', 'Allow location access to see gems near you.');
      return;
    }
    setMyCoords({ lat: fix.lat, lng: fix.lng });
    setNearMe(true);
  }, [nearMe]);

  const gems = useMemo(() => {
    if (!nearMe || !myCoords) return allGems;
    const distKm = (lat: number, lng: number) => {
      const dLat = (lat - myCoords.lat) * Math.PI / 180;
      const dLng = (lng - myCoords.lng) * Math.PI / 180;
      const a = Math.sin(dLat / 2) ** 2
        + Math.cos(myCoords.lat * Math.PI / 180) * Math.cos(lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
      return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    };
    return allGems
      .filter((g) => g.lat != null && g.lng != null && distKm(g.lat, g.lng) <= 50)
      .sort((a, b) => distKm(a.lat!, a.lng!) - distKm(b.lat!, b.lng!));
  }, [allGems, nearMe, myCoords]);

  const applySearch = useCallback(() => { setApplied(city.trim()); }, [city]);

  return (
    <View style={s.flex}>
      <View style={s.searchRow}>
        <View style={s.searchBox}>
          <Search size={20} strokeWidth={2.3} color={brand.ink} />
          <TextInput
            style={s.searchInput}
            value={city}
            onChangeText={setCity}
            placeholder="Filter by city…" accessibilityLabel="Filter by city"
            placeholderTextColor={brand.secondary}
            returnKeyType="search"
            onSubmitEditing={applySearch}
          />
          {city.length > 0 ? (
            <Pressable hitSlop={{ top: 12, right: 14, bottom: 12, left: 10 }} accessibilityRole="button" accessibilityLabel="Clear city filter" onPress={() => { setCity(''); setApplied(''); }}>
              <CircleX size={20} strokeWidth={2.2} color={brand.secondary} />
            </Pressable>
          ) : null}
        </View>
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.go, pressed && s.pressed]} onPress={applySearch}>
          <Text style={s.goText}>Go</Text>
        </Pressable>
      </View>

      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={s.choices} contentContainerStyle={s.choiceRow}>
        <Choice icon={Navigation} label="Near Me" on={nearMe} onPress={handleNearMe} />
        {CATEGORIES.map((c) => <Choice key={c.key} icon={c.icon} label={c.label} on={category === c.key} onPress={() => setCategory(c.key)} />)}
      </ScrollView>

      {/* The map button in the header opens the real map with the gems layer (/map?entityTypes=gems). */}
      {loading && gems.length === 0 ? <GemsLoading /> : error ? (
        <Alone><ErrorState message={error} onRetry={refresh} /></Alone>
      ) : gems.length === 0 ? (
        <Alone>
          <EmptyState icon={Gem} title="No hidden gems found" description="Try a different city or category" />
          {guide}
        </Alone>
      ) : (
        <EventMenuFlatList
          data={gems}
          keyExtractor={(g) => g.id}
          renderItem={({ item, index }) => (
            <>
              <GemTile suggested={fromGem(item)} gem={item} onPress={() => router.push(`/gems/${item.id}`)} />
              {index === Math.min(1, gems.length - 1) ? guide : null}
            </>
          )}
          contentContainerStyle={s.list}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} />}
          ItemSeparatorComponent={Gap}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
        />
      )}
    </View>
  );
}

// ── Saved tab ─────────────────────────────────────────────────────────────────

function SavedTab() {
  const router = useRouter();
  const navBarScrollHandler = useNavBarScrollHandler();
  const { gems, loading, error, refresh } = useSavedGems();

  if (loading && gems.length === 0) return <GemsLoading />;
  if (error) return <Alone><ErrorState message={error} onRetry={refresh} /></Alone>;
  if (gems.length === 0) return <Alone><EmptyState icon={Bookmark} title="No saved gems yet" description="Save gems you want to revisit" /></Alone>;

  return (
    <EventMenuFlatList
      data={gems}
      keyExtractor={(g) => g.id}
      renderItem={({ item }) => <GemTile gem={item} onPress={() => router.push(`/gems/${item.id}`)} />}
      contentContainerStyle={s.list}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} />}
      ItemSeparatorComponent={Gap}
      onScroll={navBarScrollHandler}
      scrollEventThrottle={16}
      ListFooterComponent={<NavBarFiller />}
    />
  );
}

// ── Layover tab ───────────────────────────────────────────────────────────────

const LAYOVER_OPTIONS = [
  { label: '1 h',   minutes: 60 },
  { label: '2 h',   minutes: 120 },
  { label: '3 h',   minutes: 180 },
  { label: '5 h',   minutes: 300 },
  { label: '8 h',   minutes: 480 },
];

function LayoverTab() {
  const router = useRouter();
  const navBarScrollHandler = useNavBarScrollHandler();
  const [selected, setSelected] = useState(120);
  const { gems, loading, error, refresh } = useLayoverGems(selected);

  return (
    <View style={s.flex}>
      <Text accessibilityRole="header" style={s.question}>How long is your layover?</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.choices} contentContainerStyle={s.choiceRow}>
        {LAYOVER_OPTIONS.map((o) => <Choice key={o.minutes} large label={o.label} on={selected === o.minutes} onPress={() => setSelected(o.minutes)} />)}
      </ScrollView>

      {loading ? <GemsLoading /> : error ? (
        <Alone><ErrorState message="Couldn’t check this layover." onRetry={refresh} /></Alone>
      ) : gems.length === 0 ? (
        <Alone><EmptyState icon={Plane} title="No quick gems nearby" description="Try a longer window" /></Alone>
      ) : (
        <EventMenuFlatList
          data={gems}
          keyExtractor={(g) => g.id}
          renderItem={({ item }) => <GemTile gem={item} onPress={() => router.push(`/gems/${item.id}`)} />}
          contentContainerStyle={s.list}
          ItemSeparatorComponent={Gap}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
        />
      )}
    </View>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

const TABS = ['Discover', 'Saved', 'Layover'] as const;
type Tab = typeof TABS[number];
const TAB_ROW = TABS.map(t => ({ key: t, label: t }));

export default function GemsScreen() {
  const scope = usePrivateSurfaceKey();
  return <GemsForViewer key={scope} />;
}

function GemsForViewer() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<Tab>('Discover');
  // Local Guide applications (2026-11-04): the apply route existed with no
  // caller, so nobody could become a guide. Offered while the feature is on.
  const guidesOn = useFeatureFlags().isEnabled('local_guides_enabled');
  const guide = guidesOn ? (
    <View style={s.guide}>
      <TicketCard dark icon={BadgeCheck} title="Know a city well?" note="Become a Local Guide" accessibilityLabel="Become a Local Guide" onPress={() => router.push('/gems/become-guide' as any)} />
    </View>
  ) : null;

  return (
    <View style={s.page}>
      <FrontStatusBar style="dark" />
      <AppHeader
        variant="detail" title="Hidden Gems" onBack={() => returnToPreviousScreen('/(tabs)/discovery')}
        rightActions={[
          // The map shows what Discover shows.
          ...(activeTab === 'Discover' ? [{ icon: <MapIcon size={21} strokeWidth={2.2} color={brand.ink} />, accessibilityLabel: 'View gems on the map', onPress: () => router.push('/map?entityTypes=gems&entry=gems' as any) }] : []),
          { icon: <Plus size={24} strokeWidth={2.4} color={brand.ink} />, accessibilityLabel: 'Submit', onPress: () => router.push('/gems/submit') },
        ]}
      />
      <View style={s.tabs}><Tabs tabs={TAB_ROW} value={activeTab} onChange={setActiveTab} /></View>
      <View style={s.flex}>
        {activeTab === 'Discover' && <DiscoverTab guide={guide} />}
        {activeTab === 'Saved'    && <SavedTab />}
        {activeTab === 'Layover'  && <LayoverTab />}
      </View>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const column = { width: '100%', maxWidth: 720, alignSelf: 'center' } as const;

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  flex: { flex: 1 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  tabs: { ...column, paddingBottom: 8 },
  searchRow: { ...column, flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 6 },
  searchBox: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, borderRadius: 26, paddingHorizontal: 18, backgroundColor: brand.soft },
  searchInput: { flex: 1, minWidth: 0, minHeight: 52, fontSize: 17, letterSpacing: -0.3, color: brand.ink },
  go: { minWidth: 62, minHeight: 52, borderRadius: 26, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  goText: { ...voice.button, color: brand.paper },
  choices: { ...column, flexGrow: 0, flexShrink: 0 },
  choiceRow: { gap: 4, paddingHorizontal: 12, paddingVertical: 4 },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, borderRadius: 22, paddingHorizontal: 13 },
  choiceLarge: { minHeight: 56, borderRadius: 28, paddingHorizontal: 18 },
  choiceOn: { backgroundColor: brand.ink },
  choiceText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25 },
  choiceTextLarge: { ...voice.section, fontVariant: ['tabular-nums'] },
  question: { ...voice.section, ...column, color: brand.ink, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 4 },
  list: { ...column, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24 },
  bone: { gap: 12, marginBottom: 34 },
  gap: { height: 38 },
  guide: { marginTop: 38 },
  alone: { ...column, flexGrow: 1, paddingHorizontal: 16 },
});
