import type { DiscoveryPlace } from '../../services/discovery.ts';
import { listings } from './restaurantListings.ts';

export function isDiningVenue(place: DiscoveryPlace) {
  return !place.isCompassEvent && (place.category === 'food' || /restaurant|caf[eé]|food court|bakery|fast food|ice cream|noodle shop/i.test(place.type ?? ''));
}

// Menu highlights are bound to a single matched listing, never inferred from
// a cuisine, a nearby venue or an image. Prices and availability may change.
const dishes: Record<string, {source:string; items:string[]; hours?:string}> = {
  // https://shopeefood.vn/da-nang/duoc-cho-han-nem-lui-bo-la-lot
  'node/14269716101': {source:'ShopeeFood',items:[
    'Nem lụi · Grilled pork skewers', 'Bò lá lốt · Grilled beef wrapped in wild betel leaves']},
  // https://digitaldanang.com/venue/mi-quang-1a/
  'node/4430077491': {source:'Digital Da Nang',items:[
    'Mì Quảng tôm thịt · Rice noodles with shrimp and pork', 'Mì Quảng gà · Chicken and rice noodles']},
  // https://guide.michelin.com/us/en/da-nang-region/da-nang_2984390/restaurant/phu-hong
  'node/4931152321': {source:'MICHELIN Guide',hours:'Tue–Sun 10:30–14:00, 16:00–21:30 · Mon closed',items:[
    'Bún thịt nướng · Rice vermicelli with grilled pork', 'Rice paper wraps with grilled beef or pork belly']},
  // https://places.vn/dia-diem/xoi-ga-ba-be-27-ngo-gia-tu-phuong-hai-chau-da-nang
  'node/6152595285': {source:'Places.vn',items:['Xôi gà · Sticky rice with chicken']},
};

const byName = new Map<string, [string, typeof listings[string]][]>();
for (const pair of Object.entries(listings)) {
  const name = pair[1][0];
  const rows = byName.get(name) ?? [];
  rows.push(pair);
  byName.set(name,rows);
}
export function restaurantInfo(place: DiscoveryPlace) {
  if (!isDiningVenue(place)) return null;
  const id = place.recommendationItemId ?? place.id;
  const sameVenue = (row: typeof listings[string]) =>
    row[0] === place.name && place.lat != null && place.lng != null &&
    Math.abs(row[1] - place.lat) < 0.0002 && Math.abs(row[2] - place.lng) < 0.0002;
  const matches = id.startsWith('db/') ? (byName.get(place.name) ?? []).filter(([,row])=>sameVenue(row)) : [];
  const key = matches.length === 1 ? matches[0][0] : id;
  const row = listings[key];
  if (!row || !sameVenue(row)) return null;
  const menu = dishes[key];
  return {kind:row[3], details:row[4].replace(/^Reg · Regional$/, 'Regional Vietnamese'), hours:menu?.hours ?? row[5], menu};
}
