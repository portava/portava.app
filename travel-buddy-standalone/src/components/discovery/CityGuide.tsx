import React from 'react';
import { View, Text, Pressable, ScrollView } from 'react-native';
import { MapPin, ChevronRight, Utensils } from 'lucide-react-native';
import { color } from '../../theme/tokens.ts';
import type { DiscoveryPlace } from '../../services/discovery.ts';
import { searchCityName } from '../../lib/searchCityName.ts';
import { guide } from './cityGuideData.ts';
import { restaurantInfo } from './restaurantInfo.ts';
import { useRestaurantGallery, PhotoCredit } from './RestaurantGallery.tsx';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx';

const aliases: Record<string,string> = {'new york city':'new york',lisboa:'lisbon',roma:'rome',praha:'prague','ciudad de mexico':'mexico city','東京都':'tokyo','京都市':'kyoto','서울특별시':'seoul','กรุงเทพมหานคร':'bangkok'};
export function guidePlaces(city:string, category:string, lat?:number|null, lng?:number|null, radius=25) {
  const key = searchCityName(city).split(',')[0].trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d');
  const rows = guide[aliases[key] ?? key]?.[category];
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(([id,name,type,y,x,address]):DiscoveryPlace[] => {
    const km = lat == null || lng == null ? null : Math.hypot(lat-y,(lng-x)*Math.cos(y*Math.PI/180))*111.32;
    if (km != null && km > radius) return [];
    const place: DiscoveryPlace = {id,name,type,lat:y,lng:x,address:address || null,
      category:category === 'for_you' ? 'places' : category, description:null, distanceKm:km,
      tags:[],website:null,phone:null,openingHours:null,rating:null,isOpenNow:null,
      attribution:'© OpenStreetMap contributors'};
    const info = restaurantInfo(place);
    return [{...place, openingHours:info?.hours ?? null}];
  });
}

function Row({place,showImage,open}:{place:DiscoveryPlace;showImage:boolean;open:()=>void}) {
  const gallery = useRestaurantGallery(showImage ? place : null);
  const photo = gallery?.photos[0];
  const info = restaurantInfo(place);
  const Icon = info ? Utensils : MapPin;
  return <Pressable accessibilityRole="button" onPress={open} style={{marginBottom:10,borderRadius:16,overflow:'hidden',backgroundColor:color.paperRaised,borderWidth:1,borderColor:color.haze}}>
    {photo && <View style={{height:136}}>
      <DisplayMediaImage uri={photo.url} width="100%" height={136} alt={place.name} resizeMode="cover"/>
      <PhotoCredit photo={photo}/>
    </View>}
    <View style={{flexDirection:'row',alignItems:'center',gap:12,padding:15}}>
      <Icon color={color.signal} size={20}/>
      <View style={{flex:1,gap:4}}>
        <Text style={{color:color.ink,fontSize:17,fontWeight:'700'}}>{place.name}</Text>
        <Text style={{color:color.mute,fontSize:14}}>{[info?.details || place.type,place.address].filter(Boolean).join(' · ')}</Text>
        {!!place.openingHours && <Text style={{fontSize:13,color:color.ink}}>Listed hours · {place.openingHours}</Text>}
      </View>
      <ChevronRight size={16} color={color.mute}/>
    </View>
  </Pressable>;
}

export function CityGuide({places,top,onSelect}:{places:DiscoveryPlace[]; top:number; onSelect:(p:DiscoveryPlace)=>void}) {
  return <ScrollView testID="city-guide" contentContainerStyle={{paddingHorizontal:16,paddingTop:top+12,paddingBottom:130}}>
    <Text style={{color:color.ink,fontSize:19,fontWeight:'700'}}>City guide</Text>
    <Text style={{color:color.mute,fontSize:13,marginVertical:8}}>Updating Discovery…  ·  © OpenStreetMap contributors</Text>
    {places.map((place,i)=><Row key={place.id} place={place} showImage={i<2} open={()=>onSelect(place)}/>)}
  </ScrollView>;
}
