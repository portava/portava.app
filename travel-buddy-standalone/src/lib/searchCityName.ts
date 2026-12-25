/**
 * The city name to SEARCH with, as opposed to the one to display.
 *
 * iOS reverse geocoding names Vietnamese cities with their administrative
 * prefix ("Thành phố Đà Nẵng"). The place catalog stores the bare name
 * ("Đà Nẵng") and the server matches by prefix, so the long form finds almost
 * nothing. Only the leading prefix is removed; every other name is unchanged, but
 * for a city of the app in another language: a Korean phone calls it 다낭시, a Japanese one ダナン, a French one Hô Chi Minh-Ville. */
const VIETNAMESE_CITY_PREFIX = /^(?:thành phố|thanh pho|tp\.)\s*(?=\S)/i;

export function searchCityName(city: string): string {
  const bare = city.trim().normalize('NFC');
  return VIETNAMESE_CITY_PREFIX.test(bare) ? bare.replace(VIETNAMESE_CITY_PREFIX, '') : cityOfAnotherScript(city);
}
import { ownCity } from './typedNames.ts';
/** The stored name of a city of the app that is written in Korean, Chinese, Japanese, Thai or Arabic, or as in Spanish, Portuguese or French; every other name as it is, the Vietnamese one too. */
export function cityOfAnotherScript(city: string): string {
  if (!/[\u0600-\u06ff\u0e00-\u0e7f\u3040-\u30ff\u3400-\ud7a3\uff66-\uff9f]|^\s*(?:han(?:ói|oï)|(?:ciudad|cidade)(?: de)? ho chi minh|h[ôo][ -]chi[ -]minh[ -]ville)\s*$/i.test(city.normalize('NFC'))) return city;
  const stored = ownCity(city);
  return stored ?? city;
}
