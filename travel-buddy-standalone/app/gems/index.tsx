/**
 * Gems — Hidden Gems discovery screen
 * Route: /gems
 *
 * Tab bar: Discover · Saved · Layover
 */
import { useSession } from '../../src/context/SessionContext';
import { HideCardMenu } from '../../src/components/compass/HideCardMenu';
import { isHiddenCard, useHiddenChoices } from '../../src/services/hiddenChoices';
import { EventMenuFlatList } from '../../src/features/eventMenu/EventMenuScrollView.tsx';
import React, { useState, useCallback, useMemo } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity,
  TextInput, ActivityIndicator, RefreshControl, ScrollView,
  Alert,
} from 'react-native';
import { CachedImage } from '../../src/components/CachedImage';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons'; import { ionicon } from '../../src/components/icons/directional';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { useGemList, useSavedGems, useLayoverGems } from '../../src/hooks/useHiddenGems';
import { getCurrentGps } from '../../src/services/location';
import { verificationBadge, sensitivityLabel, type HiddenGem, type GemCategory } from '../../src/services/hiddenGems';
import { GemStateBadge } from '../../src/components/gems/GemStateBadge';
import { codeWords } from '../../src/lib/codeWords.ts';
import { gemPriceWords } from '../../src/lib/gemWords.ts';
import { DarkPage } from '../../src/components/ui/DarkPage.tsx';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse';
import { useFeatureFlags } from '../../src/context/FeatureFlagsContext';

// ── Category filter chips ─────────────────────────────────────────────────────

const CATEGORIES: Array<{ key: GemCategory | 'all'; label: string; icon: string }> = [
  { key: 'all',          label: tr('common.all'),       icon: 'apps-outline' },
  { key: 'food',         label: tr('gems.foodName'),      icon: 'restaurant-outline' },
  { key: 'drink',        label: tr('gems.drink'),     icon: 'wine-outline' },
  { key: 'nature',       label: tr('gems.nature2'),    icon: 'leaf-outline' },
  { key: 'culture',      label: tr('gems.culture2'),   icon: 'library-outline' },
  { key: 'adventure',    label: tr('gems.adventureName'), icon: 'compass-outline' },
  { key: 'viewpoint',    label: tr('gems.views2'),     icon: 'eye-outline' },
  { key: 'local_secret', label: tr('gems.local'),     icon: 'key-outline' },
  { key: 'market',       label: tr('gems.market'),    icon: 'storefront-outline' },
  { key: 'wellness',     label: tr('gems.wellness2'),  icon: 'heart-outline' },
];

// ── Gem card ──────────────────────────────────────────────────────────────────

import { VisibleRecommendation } from '../../src/components/discovery/VisibleRecommendation.tsx'; import { formatSpan, isolate, placeComma, tr, sentenceGap, fullStop } from '../../src/i18n/index.ts';

/** `suggested`: not one of their saved gems. */
function GemCard({ gem, onPress, suggested = false }: { gem: HiddenGem; onPress: () => void; suggested?: boolean }) {
  const isProtected   = gem.sensitivityLevel === 'protected';
  const isApproximate = gem.coordsPrecision === 'approximate';

  return (
    <VisibleRecommendation item={gem.id} token={gem.recommendationId}>
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={[gem.name, codeWords(gem.category), isProtected && tr('gems.protected'), `${gem.neighborhood ? `${gem.neighborhood}${placeComma()}` : ''}${gem.city}${isApproximate ? `${sentenceGap()}${tr('gems.approx')}` : ''}`, gem.description, verificationBadge(gem.verificationLevel), gem.priceRange && gemPriceWords(gem.priceRange)].filter(Boolean).join(`${fullStop()}${sentenceGap()}`)} style={styles.card} onPress={onPress} activeOpacity={0.8}>
      {gem.imageUrl ? (
        <CachedImage
          source={{ uri: gem.imageUrl }}
          style={styles.cardThumbnail}
          resizeMode="cover"
        />
      ) : null}

      <View style={styles.cardBody}>
        <View style={styles.cardHeader}>
          <View style={[styles.categoryBadge, { backgroundColor: categoryColor(gem.category) }]}>
            <Text style={styles.categoryText}>{codeWords(gem.category)}</Text>
          </View>
          {isProtected && (
            <View style={styles.protectedBadge}>
              <Ionicons name="lock-closed" size={11} color="#fff" />
              <Text style={styles.protectedText}>{tr('gems.protected')}</Text>
            </View>
          )}
        </View>

        <Text style={styles.gemName} numberOfLines={2}>{gem.name}</Text>

        {/* §16 Hidden Gem Intelligence — calm gem-state pill + confidence.
            Renders nothing when the payload has no gemState (degrade). */}
        <GemStateBadge
          state={gem.gemState}
          confidence={gem.gemConfidence}
          showConfidence
          style={styles.gemStateBadge}
        />

        <View style={styles.locationRow}>
          <Ionicons
            name={isApproximate ? 'navigate-circle-outline' : isProtected ? 'eye-off-outline' : 'location-outline'}
            size={14}
            color="#8A9BB5"
          />
          <Text style={styles.locationText}>
            {gem.neighborhood ? `${gem.neighborhood}${placeComma()}` : ''}{gem.city}
            {isApproximate ? `  ${tr('gems.approx')}` : ''}
          </Text>
        </View>

        {gem.description ? (
          <Text style={styles.description} numberOfLines={2}>{gem.description}</Text>
        ) : null}

        <View style={styles.cardFooter}>
          <View style={styles.verBadge}>
            <Ionicons name={gem.verificationLevel === 'unverified' ? 'help-circle-outline' : 'checkmark-circle-outline'} size={12} color={gem.verificationLevel === 'unverified' ? '#8A9BB5' : '#4CAF7D'} />
            <Text style={[styles.verText, gem.verificationLevel === 'unverified' && styles.notVerified]}>{verificationBadge(gem.verificationLevel)}</Text>
          </View>
          <View style={styles.statsRow}>
            {gem.priceRange ? <Text style={styles.price}>{gemPriceWords(gem.priceRange)}</Text> : null}
            <Ionicons name="bookmark-outline" size={13} color="#8A9BB5" />
            <Text style={styles.statNum}>{gem.saveCount}</Text>
          </View>
        </View>

        {gem.vibeTags.length > 0 && (
          <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={styles.tagScroll}>
            {gem.vibeTags.slice(0, 5).map((t) => (
              <View key={t} style={styles.tag}>
                <Text style={styles.tagText}>{isolate(`#${t}`)}</Text>
              </View>
            ))}
          </ScrollView>
        )}
      </View>
    </TouchableOpacity>
    {suggested ? <HideCardMenu card={fromGem(gem)} label={tr('compass.hideOrMuteFrom', { name: gem.name })} style={styles.cardMenu} tint="#fff" /> : null}
    </VisibleRecommendation>
  );
}

// ── Discover tab ──────────────────────────────────────────────────────────────

function DiscoverTab({ viewMode = 'list' }: { viewMode?: 'list' | 'map' }) {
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
      Alert.alert(tr('gems.locationUnavailable'), tr('gems.allowLocationAccessSeeGemsNear'));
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
    <View style={{ flex: 1 }}>
      {/* Search bar */}
      <View style={styles.searchRow}>
        <View style={styles.searchBox}>
          <Ionicons name="search" size={16} color="#8A9BB5" />
          <TextInput
            style={styles.searchInput}
            value={city}
            onChangeText={setCity}
            placeholder={tr('gems.filterByCity')}
            placeholderTextColor="#8A9BB5"
            returnKeyType="search"
            onSubmitEditing={applySearch}
          />
          {city.length > 0 && (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={tr('gems.clearCityFilter')} onPress={() => { setCity(''); setApplied(''); }}>
              <Ionicons name="close-circle" size={16} color="#8A9BB5" />
            </TouchableOpacity>
          )}
        </View>
        <TouchableOpacity style={styles.searchBtn} onPress={applySearch}>
          <Text style={styles.searchBtnText}>{tr('gems.go')}</Text>
        </TouchableOpacity>
      </View>

      {/* Category chips + Near Me */}
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
        {/* Near Me chip */}
        <TouchableOpacity
          accessibilityRole="button" accessibilityLabel={tr('gems.nearMe')} accessibilityState={{ selected: nearMe }} style={[styles.chip, nearMe && styles.chipActive]}
          onPress={handleNearMe}
        >
          <Ionicons name="navigate-outline" size={14} color={nearMe ? '#fff' : '#8A9BB5'} />
          <Text style={[styles.chipText, nearMe && styles.chipTextActive]}>{tr('gems.nearMe')}</Text>
        </TouchableOpacity>
        {CATEGORIES.map((c) => (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={c.label} accessibilityState={{ selected: Boolean(category === c.key) }}
            key={c.key}
            style={[styles.chip, category === c.key && styles.chipActive]}
            onPress={() => setCategory(c.key)}
          >
            <Ionicons
              name={c.icon as any}
              size={14}
              color={category === c.key ? '#fff' : '#8A9BB5'}
            />
            <Text style={[styles.chipText, category === c.key && styles.chipTextActive]}>
              {c.label}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* Static map placeholder removed — the header map button now opens the
          real map with the gems layer (/map?entityTypes=gems). */}
      {(
        loading && gems.length === 0 ? (
          <View style={styles.center}><ActivityIndicator color="#4C8BF5" /></View>
        ) : error ? (
          <View style={styles.center}>
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity onPress={refresh} style={styles.retryBtn}>
              <Text style={styles.retryText}>{tr('common.retry')}</Text>
            </TouchableOpacity>
          </View>
        ) : gems.length === 0 ? (
          <View style={styles.center}>
            <Ionicons accessible={false} name="diamond-outline" size={48} color="#8A9BB5" />
            <Text style={styles.emptyTitle}>{tr('gems.noHiddenGemsFound')}</Text>
            <Text style={styles.emptySubtitle}>{tr('gems.tryDifferentCityCategory')}</Text>
          </View>
        ) : (
          <EventMenuFlatList
            data={gems}
            keyExtractor={(g) => g.id}
            renderItem={({ item }) => (
              <GemCard suggested gem={item} onPress={() => router.push(`/gems/${item.id}`)} />
            )}
            contentContainerStyle={styles.list}
            refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} />}
            ItemSeparatorComponent={() => <View style={styles.sep} />}
            onScroll={navBarScrollHandler}
            scrollEventThrottle={16}
            ListFooterComponent={<NavBarFiller />}
          />
        )
      )}
    </View>
  );
}

// ── Saved tab ─────────────────────────────────────────────────────────────────

function SavedTab() {
  const router = useRouter();
  const navBarScrollHandler = useNavBarScrollHandler();
  const { gems, loading, error, refresh } = useSavedGems();

  if (loading && gems.length === 0) {
    return <View style={styles.center}><ActivityIndicator color="#4C8BF5" /></View>;
  }
  if (error) {
    return (
      <View style={styles.center}>
        <Text style={styles.errorText}>{error}</Text>
      </View>
    );
  }
  if (gems.length === 0) {
    return (
      <View style={styles.center}>
        <Ionicons accessible={false} name="bookmark-outline" size={48} color="#8A9BB5" />
        <Text style={styles.emptyTitle}>{tr('gems.noSavedGemsYet')}</Text>
        <Text style={styles.emptySubtitle}>{tr('gems.saveGemsWantRevisit')}</Text>
      </View>
    );
  }

  return (
    <EventMenuFlatList
      data={gems}
      keyExtractor={(g) => g.id}
      renderItem={({ item }) => (
        <GemCard gem={item} onPress={() => router.push(`/gems/${item.id}`)} />
      )}
      contentContainerStyle={styles.list}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} />}
      ItemSeparatorComponent={() => <View style={styles.sep} />}
      onScroll={navBarScrollHandler}
      scrollEventThrottle={16}
      ListFooterComponent={<NavBarFiller />}
    />
  );
}

// ── Layover tab ───────────────────────────────────────────────────────────────

const LAYOVER_OPTIONS = [
  { label: formatSpan(1, 'hour', 'short'),   minutes: 60 },
  { label: formatSpan(2, 'hour', 'short'),   minutes: 120 },
  { label: formatSpan(3, 'hour', 'short'),   minutes: 180 },
  { label: formatSpan(5, 'hour', 'short'),   minutes: 300 },
  { label: formatSpan(8, 'hour', 'short'),   minutes: 480 },
];

function LayoverTab() {
  const router = useRouter();
  const navBarScrollHandler = useNavBarScrollHandler();
  const [selected, setSelected] = useState(120);
  const { gems, loading, error, refresh } = useLayoverGems(selected);

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.layoverHeader}>
        <Text style={styles.layoverTitle}>{tr('gems.howLongLayover')}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
          {LAYOVER_OPTIONS.map((o) => (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(selected === o.minutes) }}
              key={o.minutes}
              style={[styles.chip, selected === o.minutes && styles.chipActive]}
              onPress={() => setSelected(o.minutes)}
            >
              <Text style={[styles.chipText, selected === o.minutes && styles.chipTextActive]}>
                {o.label}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>

      {loading ? (
        <View style={styles.center}><ActivityIndicator color="#4C8BF5" /></View>
      ) : error ? (
        <TouchableOpacity accessibilityRole="button" style={styles.center} onPress={refresh}>
          <Text style={styles.errorText}>{tr('gems.couldntCheckLayoverTapRetry')}</Text>
        </TouchableOpacity>
      ) : gems.length === 0 ? (
        <View style={styles.center}>
          <Ionicons accessible={false} name="airplane-outline" size={48} color="#8A9BB5" />
          <Text style={styles.emptyTitle}>{tr('gems.noQuickGemsNearby')}</Text>
          <Text style={styles.emptySubtitle}>{tr('gems.tryALongerWindow')}</Text>
        </View>
      ) : (
        <EventMenuFlatList
          data={gems}
          keyExtractor={(g) => g.id}
          renderItem={({ item }) => (
            <GemCard gem={item} onPress={() => router.push(`/gems/${item.id}`)} />
          )}
          contentContainerStyle={styles.list}
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
          ListFooterComponent={<NavBarFiller />}
        />
      )}
    </View>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

const TABS = ['discover', 'saved', 'layover'] as const;
type Tab = typeof TABS[number]; const TAB_NAMES: Record<Tab, string> = { discover: tr('gems.discoverTab'), saved: tr('gems.savedTab'), layover: tr('gems.layover') };

type ViewMode = 'list' | 'map';

export default function GemsScreen() {
  const scope = usePrivateSurfaceKey();
  return <GemsForViewer key={scope} />;
}

function GemsForViewer() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<Tab>('discover');
  const [viewMode, setViewMode]   = useState<ViewMode>('list');
  // Local Guide applications (2026-11-04): the apply route existed with no
  // caller, so nobody could become a guide. Offered while the feature is on.
  const guidesOn = useFeatureFlags().isEnabled('local_guides_enabled');

  return (
    <DarkPage style={styles.root} edges={['top']}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} style={styles.backBtn} hitSlop={8}>
          <Ionicons name={ionicon('arrow-back')} size={22} color="#E8F0FE" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{tr('gems.hiddenGems2')}</Text>
        <View style={styles.headerActions}>
          {/* Map / List toggle — only shown on Discover tab */}
          {activeTab === 'discover' && (
            <TouchableOpacity
              style={styles.viewToggle}
              onPress={() => router.push('/map?entityTypes=gems&entry=gems' as any)}
              accessibilityLabel={tr('gems.viewGemsMap')}
            >
              <Ionicons name="map-outline" size={20} color="#4C8BF5" />
            </TouchableOpacity>
          )}
          <TouchableOpacity
            accessibilityRole="button" accessibilityLabel={tr('common.submit')} style={styles.submitBtn}
            onPress={() => router.push('/gems/submit')}
          >
            <Ionicons name="add" size={20} color="#fff" />
            <Text style={styles.submitBtnText}>{tr('common.submit')}</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Tabs */}
      <View style={styles.tabBar}>
        {TABS.map((t) => (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityState={{ selected: Boolean(activeTab === t) }}
            key={t}
            style={[styles.tab, activeTab === t && styles.tabActive]}
            onPress={() => setActiveTab(t)}
          >
            <Text style={[styles.tabText, activeTab === t && styles.tabTextActive]}>{TAB_NAMES[t]}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {activeTab === 'discover' && guidesOn && (
        <TouchableOpacity
          style={styles.guideRow}
          onPress={() => router.push('/gems/become-guide' as any)}
          accessibilityRole="button"
          accessibilityLabel={tr('gems.becomeALocalGuide')}
        >
          <Ionicons name="ribbon-outline" size={18} color="#4C8BF5" />
          <Text style={styles.guideRowText}>{tr('gems.knowCityWellBecomeLocalGuide')}</Text>
          <Ionicons name={ionicon('chevron-forward')} size={16} color="#8A9BB5" />
        </TouchableOpacity>
      )}

      {/* Content */}
      <View style={{ flex: 1 }}>
        {activeTab === 'discover' && <DiscoverTab viewMode={viewMode} />}
        {activeTab === 'saved'    && <SavedTab />}
        {activeTab === 'layover'  && <LayoverTab />}
      </View>
    </DarkPage>
  );
}

// ── Utils ─────────────────────────────────────────────────────────────────────

function categoryColor(cat: GemCategory): string {
  const MAP: Record<GemCategory, string> = {
    food:         '#FF6B35',
    drink:        '#B388FF',
    nature:       '#4CAF7D',
    culture:      '#FF8F00',
    adventure:    '#1976D2',
    nightlife:    '#7B1FA2',
    wellness:     '#00838F',
    local_secret: '#C0392B',
    market:       '#E65100',
    viewpoint:    '#0097A7',
    transport:    '#546E7A',
    other:        '#78909C',
  };
  return MAP[cat] ?? '#78909C';
}

// ── Styles ────────────────────────────────────────────────────────────────────

const fromGem = (gem: HiddenGem) => ({ category: gem.category, topics: gem.vibeTags });

const styles = StyleSheet.create({
  /** Beside the card's own button and not inside it. */
  cardMenu: { position: 'absolute', top: 12, end: 12, padding: 6, borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.45)' },
  root: { flex: 1, backgroundColor: '#0A1628' },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  backBtn: { padding: 4, marginEnd: 4 },
  headerTitle: { fontSize: 24, fontWeight: '700', color: '#E8F0FE', flexShrink: 1 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  viewToggle: { padding: 8, borderRadius: 20, backgroundColor: '#1E2D45' },
  mapPlaceholder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  mapPlaceholderText: { fontSize: 18, fontWeight: '700', color: '#E8F0FE' },
  mapPlaceholderSub: { fontSize: 14, color: '#8A9BB5' },
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#4C8BF5',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
    gap: 4,
  },
  submitBtnText: { color: '#fff', fontWeight: '600', fontSize: 14 },

  tabBar: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#1E2D45',
    marginHorizontal: 20,
  },
  tab: { flex: 1, paddingHorizontal: 4, paddingVertical: 10, alignItems: 'center' },
  tabActive: { borderBottomWidth: 2, borderBottomColor: '#4C8BF5' },
  tabText: { color: '#8A9BB5', textAlign: 'center', fontSize: 14, fontWeight: '500' },
  tabTextActive: { color: '#4C8BF5', fontWeight: '700' },
  guideRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginHorizontal: 20, marginTop: 10, paddingHorizontal: 14, paddingVertical: 10,
    backgroundColor: '#13213A', borderRadius: 12,
  },
  guideRowText: { flex: 1, color: '#E8F0FE', fontSize: 14, fontWeight: '500' },

  searchRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 10,
    alignItems: 'center',
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1E2D45',
    borderRadius: 12,
    paddingHorizontal: 12,
    gap: 8,
  },
  searchInput: { flex: 1, minWidth: 0, color: '#E8F0FE', fontSize: 15, paddingVertical: 10 },
  searchBtn: {
    backgroundColor: '#4C8BF5',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  searchBtnText: { color: '#fff', fontWeight: '600' },

  chipScroll: { flexGrow: 0, flexShrink: 0, paddingHorizontal: 16, marginBottom: 8 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#2A3D5E',
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginEnd: 8,
    gap: 5,
  },
  chipActive: { backgroundColor: '#4C8BF5', borderColor: '#4C8BF5' },
  chipText: { color: '#8A9BB5', fontSize: 13, fontWeight: '500', flexShrink: 1 },
  chipTextActive: { color: '#fff', fontWeight: '600' },

  list: { paddingHorizontal: 16, paddingBottom: 24 },
  sep: { height: 12 },

  card: {
    backgroundColor: '#13213A',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#1E2D45',
  },
  cardThumbnail: {
    width: '100%',
    height: 160,
  },
  cardBody: { padding: 16 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  categoryBadge: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3 },
  categoryText: { color: '#fff', fontSize: 11, fontWeight: '700', textTransform: 'uppercase' },
  protectedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#7B1FA2',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
    gap: 3,
  },
  protectedText: { color: '#fff', fontSize: 11, fontWeight: '700' },

  gemName: { fontSize: 18, fontWeight: '700', color: '#E8F0FE', marginBottom: 6 },
  gemStateBadge: { marginBottom: 8 },
  locationRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 8 },
  locationText: { color: '#8A9BB5', fontSize: 13 },
  description: { color: '#B0C4DE', fontSize: 14, lineHeight: 20, marginBottom: 10 },

  cardFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  verBadge: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  notVerified: { color: '#8A9BB5' },
  verText: { color: '#4CAF7D', fontSize: 12, fontWeight: '600' },
  statsRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  price: { color: '#8A9BB5', fontSize: 13, marginEnd: 4 },
  statNum: { color: '#8A9BB5', fontSize: 12 },

  tagScroll: { marginTop: 10 },
  tag: {
    backgroundColor: '#1E2D45',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginEnd: 6,
  },
  tagText: { color: '#8A9BB5', fontSize: 12 },

  layoverHeader: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  layoverTitle: { color: '#E8F0FE', fontSize: 16, fontWeight: '600', marginBottom: 10 },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  errorText: { color: '#FF6B6B', fontSize: 15, textAlign: 'center', marginBottom: 14 },
  retryBtn: { backgroundColor: '#1E2D45', borderRadius: 10, paddingHorizontal: 20, paddingVertical: 10 },
  retryText: { color: '#4C8BF5', fontWeight: '600' },
  emptyTitle: { color: '#E8F0FE', fontSize: 18, fontWeight: '700', marginTop: 14, textAlign: 'center' },
  emptySubtitle: { color: '#8A9BB5', fontSize: 14, marginTop: 6, textAlign: 'center' },
});
