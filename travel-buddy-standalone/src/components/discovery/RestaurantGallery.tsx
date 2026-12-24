import { isDiningVenue } from './restaurantInfo.ts';
import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, Linking } from 'react-native';
import type { DiscoveryPlace } from '../../services/discovery.ts';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx';

type Photo = {url: string; authors: {name: string; uri?: string}[]};
type Gallery = {offerings?:string[]; offset?:number | null; photos: Photo[]; kind?: string; hours: string[]; maps?: string};
// Share one live response across mounted Pulse, Food and detail views.
// Drop provider data as soon as the last view releases the venue.
type Entry = {read: Promise<Gallery | null>; users:number; result?:Gallery|null};
const active = new Map<string, Entry>();
const base = (process.env.EXPO_PUBLIC_API_BASE_URL ?? '').replace(/\/+$/, '');

async function readGallery(query: string): Promise<Gallery | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(base + '/api/places/photo?' + query, {signal: controller.signal});
    if (!response.ok) return null;
    const g = await response.json() as Gallery;
    if (!Array.isArray(g.photos) || !Array.isArray(g.hours)) return null;
    return {...g, photos: g.photos.map(p => ({...p, url: p.url.startsWith('/') ? base + p.url : p.url}))};
  } catch { return null; } finally { clearTimeout(timer); }
}

export function useRestaurantGallery(place?: DiscoveryPlace | null) {
  const query = base && place && (isDiningVenue(place) || (place.category === "nightlife" && !place.isCompassEvent)) && place.lat != null && place.lng != null
    ? new URLSearchParams({gallery:'1',name:place.name, lat:String(place.lat), lng:String(place.lng)}).toString() : '';
  const [state,setState] = useState<{query:string; data: Gallery | null}>();
  useEffect(() => {
    if (!query) return;
    let cancelled = false;
    const entry: Entry = active.get(query) ?? {read:readGallery(query),users:0};
    entry.users++;
    active.set(query,entry);
    entry.read.then(data => {
      entry.result = data;
      if (!cancelled) setState({query,data});
    });
    return () => {
      cancelled = true;
      if (--entry.users === 0 && active.get(query) === entry) active.delete(query);
    };
  },[query]);
  if (!query) return undefined;
  return active.get(query)?.result ?? (state?.query === query ? state.data : undefined);
}

export function PhotoCredit({photo}: {photo:Photo}) {
  return <Text style={{position:'absolute',left:8,bottom:6,color:'white',backgroundColor:'#000b',fontSize:11,padding:4,borderRadius:5,maxWidth:'78%'}}>
    Google Maps{photo.authors.map((a,i) => <Text key={i} onPress={() => {
      if (a.uri?.startsWith('https://')) void Linking.openURL(a.uri).catch(()=>{});
    }}> · {a.name}</Text>)}
  </Text>;
}

export function RestaurantGallery({photos,name,height}:{photos:Photo[];name:string;height:number}) {
  const [width,setWidth] = useState(0);
  const [page,setPage] = useState(0);
  return <View style={{height}} onLayout={e=>setWidth(e.nativeEvent.layout.width)}>
    {width > 0 && <ScrollView key={width} horizontal pagingEnabled showsHorizontalScrollIndicator={false}
      onScroll={e=>setPage(Math.max(0,Math.min(photos.length-1,Math.round(e.nativeEvent.contentOffset.x/width))))}
      scrollEventThrottle={64} testID="restaurant-gallery">
      {photos.map((photo,i)=><View key={photo.url} style={{width,height}}>
        {Math.abs(i-page)<=1 && <DisplayMediaImage uri={photo.url} width={width} height={height} style={{width,height}}
          resizeMode="cover" alt={name + ' · Photo ' + (i+1)} fallback={<Text>Photo unavailable</Text>} />}
        <PhotoCredit photo={photo}/>
      </View>)}
    </ScrollView>}
    <Text pointerEvents="none" style={{position:'absolute',right:10,bottom:8,color:'white',backgroundColor:'#000b',padding:5,borderRadius:8,fontWeight:'600'}}>{page+1} / {photos.length}</Text>
  </View>;
}

export function venueHours(gallery: Gallery, now = Date.now()) {
  const local = new Date(now + (gallery.offset ?? 0) * 60000);
  const day = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][local.getUTCDay()];
  const today = gallery.offset == null ? undefined : gallery.hours.find(line => line.startsWith(day + ':'));
  return today ?? 'View weekly hours';
}

export function mealDetails(details?:string, offerings?:string[]) {
  const values = [...(details ? details.split(' · ') : []), ...(offerings ?? [])];
  return [...new Set(values)].join(' · ');
}
