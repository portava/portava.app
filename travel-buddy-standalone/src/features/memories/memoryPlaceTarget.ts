/**
 * The place a Memory's location chip may open.
 *
 * Only a canonical location id, a city or a country identifies a place. A
 * historical label alone ("Cafe A") does not: opening the place screen with
 * nothing to scope it would ask for every public Memory. So a Memory with no
 * usable location has NO target, and its label stays readable but inert.
 *
 * The same normalization reads the route's parameters on the way back in, so a
 * malformed or hand-built link is refused by the same rule that built the
 * links the app makes itself.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 120;

export interface MemoryPlaceTarget {
  canonicalLocationId: string | null;
  city: string | null;
  country: string | null;
  /** Always non-blank: what the place screen's heading says. */
  label: string;
}

type Raw = string | string[] | null | undefined;

function text(v: Raw): string | null | 'invalid' {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') return 'invalid';     // a repeated route parameter
  const t = v.normalize('NFC').trim();
  if (t === '') return v === '' ? null : 'invalid'; // whitespace only is a mistake; absent is not
  if (t.length > MAX_TEXT || /[\u0000-\u001f\u007f]/.test(t)) return 'invalid';
  return t;
}

export function readMemoryPlaceTarget(input: {
  canonicalLocationId?: Raw; city?: Raw; country?: Raw; label?: Raw; fallbackLabel?: string | null;
}): MemoryPlaceTarget | null {
  const canonical = text(input.canonicalLocationId);
  const city = text(input.city);
  const country = text(input.country);
  if (canonical === 'invalid' || city === 'invalid' || country === 'invalid') return null;
  if (canonical !== null && !UUID.test(canonical)) return null;
  if (canonical === null && city === null && country === null) return null;
  const given = text(input.label);
  const label = (given && given !== 'invalid' ? given : null)
    ?? (placeWithCountry(city, country) || null)
    ?? (input.fallbackLabel?.trim() || null)
    ?? tr('memories.thisPlace');
  return { canonicalLocationId: canonical ? canonical.toLowerCase() : null, city, country, label };
}

/** From a Memory as the service returns it. Null when nothing identifies a place. */
export function memoryPlaceTarget(m: {
  canonicalLocationId?: string | null; locationCity?: string | null; locationCountry?: string | null;
  placeDisplayNameAtOccurrence?: string | null;
}): MemoryPlaceTarget | null {
  return readMemoryPlaceTarget({
    canonicalLocationId: m.canonicalLocationId ?? null,
    city: m.locationCity ?? null,
    country: m.locationCountry ?? null,
    fallbackLabel: m.placeDisplayNameAtOccurrence ?? null,
  });
}

/** Router params for a target: only the identifying values, never a blank. */
export function placeRouteParams(t: MemoryPlaceTarget): Record<string, string> {
  return {
    label: t.label,
    ...(t.canonicalLocationId ? { canonicalLocationId: t.canonicalLocationId } : {}),
    ...(t.city ? { city: t.city } : {}),
    ...(t.country ? { country: t.country } : {}),
  };
}

import { placeWithCountry, tr } from '../../i18n/index.ts';
