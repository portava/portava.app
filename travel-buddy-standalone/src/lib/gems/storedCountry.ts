import { COUNTRY_DICTIONARY } from '../../platform/input-assistance/data/countries.ts';
import { countryName } from '../../i18n/index.ts';

const plain = (name: string): string => name.normalize('NFC').trim().toLowerCase();

/**
 * Countries are stored by their English names, and the form asks for one in the language of the app: "Nhật Bản" goes to
 * the server as "Japan". Whatever is no such name stays the way it was typed. countryName() is the way back.
 */
export function storedCountry(typed: string): string {
  const wanted = plain(typed);
  const found = COUNTRY_DICTIONARY.find(({ label }) => countryName(label) !== label && plain(countryName(label)) === wanted);
  return found?.label ?? typed.trim();
}
