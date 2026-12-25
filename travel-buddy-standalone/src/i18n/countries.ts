import { COUNTRY_DICTIONARY } from '../platform/input-assistance/data/countries.ts';
import { translationOf } from './core.ts'; import { placeComma } from './sentences.ts';

let codes: ReadonlyMap<string, string> | null = null;
function codeOf(name: string): string | undefined {
  codes ??= new Map(COUNTRY_DICTIONARY.flatMap(({ code, label, aliases = [] }) =>
    [label, ...aliases].map((one): [string, string] => [one.toLowerCase(), code ?? ''])));
  return codes.get(name.trim().toLowerCase());
}

/**
 * A country as a person reads it. The app and the server store countries by their English names ("Vietnam", "Czech
 * Republic"); this is only how such a name is shown. One that is not on the list comes back as it is.
 */
export function countryName(stored: string): string {
  const code = codeOf(stored);
  return (code && translationOf('countries', code)) || stored;
}

/** "Hội An, Việt Nam": a place with its country, either of which may be missing. */
export function placeWithCountry(place: string | null | undefined, country: string | null | undefined): string {
  return [place, country ? countryName(country) : null].filter(Boolean).join(placeComma());
}
