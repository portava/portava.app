import React, { useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { Bookmark, ChevronRight, FolderPlus, Gem } from 'lucide-react-native';
import { AppHeader } from '../src/components/ui/AppHeader';
import { EmptyState } from '../src/components/ui/EmptyState';
import { CityPhoto } from '../src/components/ui/CityPhoto.tsx'; import { PillButton } from '../src/components/place/PhotoPage.tsx'; import { ShimmerBox } from '../src/components/ui/ShimmerBox.tsx'; import { cityPhotoUri } from '../src/lib/visuals/cityPhotos.ts';
import { SaveToCollectionSheet } from '../src/components/SaveToCollectionSheet';
import { savedPlacePath } from '../src/lib/savedPlaceDestination.ts';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';
import { afterRemoval, canRemoveSavedPlace, fileSavedPlace, loadSavedPlaces, removeSavedPlace, type SavedPlaceSummary } from '../src/services/savedPlaces';
import { avatar } from '../src/theme/tokens'; import { brand, corner, displayText, voice } from '../src/theme/brand.ts'; import { spokenValue } from '../src/lib/spokenValue.ts';

/** The places city by city, the city with the newest one first. What names no city stands at the end. */
function byCity(places: SavedPlaceSummary[]): { place: SavedPlaceSummary; city: string | null; first: boolean }[] {
  const cities = new Map<string, SavedPlaceSummary[]>();
  for (const place of places) {
    const key = (place.city ?? '').trim().toLowerCase();
    cities.set(key, [...(cities.get(key) ?? []), place]);
  }
  const groups = [...cities].sort(([a], [b]) => Number(!a) - Number(!b));
  return groups.flatMap(([key, rows]) => rows.map((place, i) => ({ place, city: key ? place.city : null, first: i === 0 && groups.length > (key ? 0 : 1) })));
}

export default function SavedPlacesScreen() {
  return <SavedPlacesList key={usePrivateSurfaceKey()} />;
}

function SavedPlacesList() {
  const [result, setResult] = useState<Awaited<ReturnType<typeof loadSavedPlaces>> | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<SavedPlaceSummary | null>(null);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const request = ++generation.current;
    setRefreshing(true);
    try {
      const next = await loadSavedPlaces();
      if (generation.current === request) setResult(next);
    } catch {
      if (generation.current === request) {
        setResult(previous => ({state:'unavailable', places:previous?.places ?? [], unavailableSources:['wishlist','community','collections']}));
      }
    } finally {
      if (generation.current === request) setRefreshing(false);
    }
  }, []);
  useFocusEffect(useCallback(() => {
    void reload();
    return () => { generation.current++; };
  }, [reload]));
  const placeFiling = useMemo(() => selected ? {
    collectionIds: selected.collectionIds,
    fileInto: async (id: string) => (await fileSavedPlace(selected.placeId, id)).ok,
    remove: async () => (await removeSavedPlace(selected)).ok,
  } : undefined, [selected]);
  const close = useCallback(() => setSelected(null), []);
  const removed = (place: SavedPlaceSummary) => {
    // A list that was asked for before the removal still holds the place.
    generation.current++; setRefreshing(false);
    setResult(previous => previous && {...previous, places:afterRemoval(previous.places, place)});
    close();
  };
  const notice = result?.state === 'offline' ? 'Could not connect. Showing places saved on this device.'
    : result?.state === 'unavailable' && result.places.length ? 'Saved places could not be refreshed. Showing places saved on this device.'
    : result && result.state !== 'ready' ? 'Some saved places could not be loaded.' : null;
  const places = result?.places ?? [];
  return <View style={s.page}>
    <AppHeader variant="detail" title="Saved places" subtitle={places.length > 0 ? `${places.length} ${places.length === 1 ? 'place' : 'places'}` : undefined} onBack={() => returnToPreviousScreen('/(tabs)/passport')} />
    {!result ? <View style={s.list} accessible accessibilityRole="progressbar" accessibilityLabel="Loading your saved places">
      <ShimmerBox width="100%" height={170} borderRadius={corner.card} />
      {[0, 1, 2].map(n => <View key={n} style={s.waiting}><ShimmerBox width="64%" height={24} borderRadius={9} /><ShimmerBox width="38%" height={16} borderRadius={8} /></View>)}
    </View> :
      <FlatList data={byCity(places)} keyExtractor={row => row.place.key} onRefresh={reload} refreshing={refreshing}
        contentContainerStyle={s.list} showsVerticalScrollIndicator={false}
        ListHeaderComponent={notice ? <View style={s.notice} accessibilityRole="alert"><Text style={s.noticeText}>{notice}</Text><PillButton tone="ink" label="Retry" accessibilityLabel="Retry" onPress={() => { void reload(); }} /></View> : null}
        ListEmptyComponent={result.state === 'ready' ? <EmptyState icon={Bookmark} title="No saved places yet" description="Bookmark a place on Discovery or the map to find it here." /> : null}
        renderItem={({item: { place: item, city, first }}) => {
          const path = savedPlacePath(item.placeId, item.savedPlaceKind, item);
          const trips = item.listIds.filter(id => id !== 'global').length;
          return <View>
          {first ? cityPhotoUri(city)
            ? <CityPhoto city={city} shade="foot" width={1200} height={520} style={s.city}><Text accessibilityRole="header" style={s.cityName}>{city}</Text></CityPhoto>
            : <View style={[s.city, s.cityBare]}><Text accessibilityRole="header" style={s.cityName}>{city ?? 'Elsewhere'}</Text></View> : null}
          <View style={s.row}>
          <Pressable style={({pressed}) => [s.place, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel={`Open ${item.title}`} accessibilityValue={spokenValue([item.city, item.country, trips > 0 && (trips === 1 ? 'Saved to 1 trip' : `Saved to ${trips} trips`), item.pending && 'Waiting to sync'].filter(Boolean).join(', '))}
            disabled={!path} onPress={() => { if (path) router.push(path as never); }}>
            <View style={s.label}>
              {item.savedPlaceKind === 'hidden_gem' ? <View style={s.gem}><Gem size={15} strokeWidth={2.4} color={brand.strong} /><Text style={s.gemText}>Hidden gem</Text></View> : null}
              <Text style={s.title}>{item.title}</Text>
              {[item.city,item.country].filter(Boolean).length > 0 && <Text style={s.detail}>{[item.city,item.country].filter(Boolean).join(', ')}</Text>}
              {trips > 0 && <Text style={s.detail}>{trips === 1 ? 'Saved to 1 trip' : `Saved to ${trips} trips`}</Text>}
              {item.pending && <Text style={s.detail}>Waiting to sync</Text>}
            </View>
            {path ? <ChevronRight size={20} strokeWidth={2.4} color={brand.ink} /> : null}
          </Pressable>
          <Pressable style={({pressed}) => [s.file, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel={`Organize ${item.title}`} onPress={() => setSelected(item)}>
            <FolderPlus color={brand.ink} size={21} strokeWidth={2.2} />
          </Pressable>
          </View>
        </View>;
        }} />}
    {selected && placeFiling && <SaveToCollectionSheet key={selected.key} visible entityType="place" entityId={selected.placeId}
      isSaved savedPlace={placeFiling} onClose={close} onSaved={() => { close(); void reload(); }}
      onUnsaved={canRemoveSavedPlace(selected) ? () => removed(selected) : undefined} />}
  </View>;
}

const s = StyleSheet.create({
  page:{flex:1,backgroundColor:brand.paper},
  list:{flexGrow:1,width:'100%',maxWidth:720,alignSelf:'center',paddingHorizontal:20,paddingTop:8,paddingBottom:64},
  waiting:{gap:9,marginTop:26},
  notice:{alignItems:'flex-start',gap:14,borderRadius:corner.card,padding:20,backgroundColor:brand.tint,marginBottom:16},
  noticeText:{fontSize:17,lineHeight:23,fontWeight:'700',letterSpacing:-0.35,color:brand.ink},
  city:{minHeight:170,borderRadius:corner.card,overflow:'hidden',justifyContent:'flex-end',padding:20,marginTop:14,marginBottom:8},
  cityBare:{minHeight:92,backgroundColor:brand.ink},
  cityName:{...displayText(34),color:brand.paper},
  row:{flexDirection:'row',alignItems:'center',gap:10,minHeight:76},
  place:{flex:1,minWidth:0,flexDirection:'row',alignItems:'center',gap:10,paddingVertical:13},
  pressed:{opacity:0.75,transform:[{scale:0.985}]},
  label:{flex:1,minWidth:0,gap:2},
  gem:{flexDirection:'row',alignItems:'center',gap:6},
  gemText:{fontSize:14,lineHeight:19,fontWeight:'700',letterSpacing:-0.2,color:brand.strong},
  title:{...voice.card,color:brand.ink},
  detail:{fontSize:15,lineHeight:21,letterSpacing:-0.2,color:brand.secondary,fontVariant:['tabular-nums']},
  file:{width:avatar.s46,height:avatar.s46,borderRadius:avatar.s46/2,alignItems:'center',justifyContent:'center',backgroundColor:brand.soft},
});
