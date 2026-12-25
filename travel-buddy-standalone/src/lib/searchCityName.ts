/**
 * The city name to SEARCH with, as opposed to the one to display.
 *
 * iOS reverse geocoding names Vietnamese cities with their administrative
 * prefix ("Thành phố Đà Nẵng"). The place catalog stores the bare name
 * ("Đà Nẵng") and the server matches by prefix, so the long form finds almost
 * nothing. Only the leading prefix is removed; every other name is unchanged, but
 * for a city of the app in another script: a Korean phone calls it 다낭시, a Chinese one 岘港市. */
const VIETNAMESE_CITY_PREFIX = /^(?:thành phố|thanh pho|tp\.)\s*(?=\S)/i;

export function searchCityName(city: string): string {
  const bare = city.trim().normalize('NFC');
  return VIETNAMESE_CITY_PREFIX.test(bare) ? bare.replace(VIETNAMESE_CITY_PREFIX, '') : cityOfAnotherScript(city);
}
import { storedCity } from './typedNames.ts';
/** The stored name of a city of the app that is written in Korean, Chinese or Arabic; every other name as it is. */
export function cityOfAnotherScript(city: string): string {
  if (!/[\u0600-\u06ff\u3400-\ud7a3]/.test(city.normalize('NFC'))) return city;
  const stored = storedCity(city);
  return stored === city.trim() ? city : stored;
}
