import React from 'react';
import { Text, View, Pressable } from 'react-native';
import { router } from 'expo-router';
import { color } from '../../theme/tokens.ts';
import type { DiscoveryPlace } from '../../services/discovery.ts';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx';
import { guidePlaces } from './CityGuide.tsx';
import { restaurantInfo } from './restaurantInfo.ts';
import { useRestaurantGallery, PhotoCredit } from './RestaurantGallery.tsx';

function DiningCard({place,city}:{place:DiscoveryPlace;city:string}) {
  const gallery = useRestaurantGallery(place);
  const photo = gallery?.photos[0];
  const info = restaurantInfo(place);
  return <Pressable accessibilityRole="button" accessibilityLabel={'View restaurant ' + place.name}
    style={{flex:1,backgroundColor:color.paperRaised,borderRadius:14,overflow:'hidden',borderWidth:1,borderColor:color.haze}}
    onPress={()=>router.push({pathname:'/(tabs)/discovery',params:{category:'food',placeId:place.id,placeName:place.name,placeCity:city}})}>
    {photo && <View style={{height:112}}>
      <DisplayMediaImage uri={photo.url} width="100%" height={112} alt={place.name} resizeMode="cover"/>
      <PhotoCredit photo={photo}/>
    </View>}
    <View style={{padding:10,gap:4}}>
      <Text style={{color:color.ink,fontSize:15,fontWeight:'700'}} numberOfLines={2}>{place.name}</Text>
      <Text style={{color:color.mute,fontSize:13}} numberOfLines={2}>{info?.menu?.items[0] || info?.details || gallery?.kind || place.type}</Text>
    </View>
  </Pressable>;
}

export function PulseDining({city,lat,lng}:{city:string;lat?:number|null;lng?:number|null}) {
  const places = guidePlaces(city,'food',lat,lng,10).slice(0,2);
  if (!places.length) return null;
  return <View style={{paddingHorizontal:16,marginVertical:12,gap:10}}>
    <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between'}}>
      <Text style={{fontSize:19,fontWeight:'700',color:color.ink}}>Where to eat</Text>
      <Pressable accessibilityRole="button" hitSlop={8} onPress={()=>router.push('/(tabs)/discovery?category=food')}>
        <Text style={{fontSize:14,color:color.signal,fontWeight:'600'}}>See all →</Text>
      </Pressable>
    </View>
    <View style={{flexDirection:'row',gap:10}}>{places.map(place=><DiningCard key={place.id} place={place} city={city}/>)}</View>
    <Text style={{fontSize:11,color:color.mute}}>© OpenStreetMap contributors</Text>
  </View>;
}
