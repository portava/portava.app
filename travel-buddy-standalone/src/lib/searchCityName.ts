/**
 * The city name to SEARCH with, as opposed to the one to display.
 *
 * iOS reverse geocoding names Vietnamese cities with their administrative
 * prefix ("Thành phố Đà Nẵng"). The place catalog stores the bare name
 * ("Đà Nẵng") and the server matches by prefix, so the long form finds almost
 * nothing. Only the leading prefix is removed; every other name is unchanged.
 */
const VIETNAMESE_CITY_PREFIX = /^(?:thành phố|thanh pho|tp\.)\s*(?=\S)/i;

export function searchCityName(city: string): string {
  const bare = city.trim().normalize('NFC');
  return VIETNAMESE_CITY_PREFIX.test(bare) ? bare.replace(VIETNAMESE_CITY_PREFIX, '') : city;
}
