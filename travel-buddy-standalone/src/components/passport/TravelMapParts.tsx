/**
 * TravelMapParts: what the travel map of a passport shows around the map itself. The phone draws the map with MapLibre
 * (MapTab), the web draws its own (MapTab.web); the numbers, the names and the closed pages are the same on both.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ban, CircleCheck, CloudOff, EyeOff, Lock, MapPin, ShieldCheck, Stamp, Users, X, type LucideIcon } from 'lucide-react-native';
import { getPassportMap, type PassportMapPayload } from '../../services/passportStamps.ts';
import type { PostcardsWallNotice } from '../../services/profile.ts';
import { COUNTRY_CENTROIDS } from '../../lib/countryCentroids.ts';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { PassportEmpty } from './PassportEmpty.tsx';

export interface CountryPinData {
  country: string;
  lat: number;
  lng: number;
  stampCount: number;
  cities: string[];
}

/** The countries and cities of the stamps. A failed read is told apart from a passport without stamps. */
export function useTravelMap() {
  const [mapPayload, setMapPayload] = useState<PassportMapPayload | null>(null);
  const [mapLoading, setMapLoading] = useState(true);
  const [mapFailed, setMapFailed] = useState(false);

  // Load stamp-based map markers
  const load = useCallback(() => {
    setMapLoading(true);
    setMapFailed(false);
    getPassportMap()
      .then((res) => { if (res.ok) setMapPayload(res.data); else setMapFailed(true); })
      .catch(() => setMapFailed(true))
      .finally(() => setMapLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);

  // Aggregate markers into one pin per country (with centroid lookup)
  const countryPins = useMemo<CountryPinData[]>(() => {
    if (!mapPayload) return [];
    const byCountry = new Map<string, { stampCount: number; cities: Set<string> }>();
    for (const m of mapPayload.markers) {
      const existing = byCountry.get(m.country) ?? { stampCount: 0, cities: new Set<string>() };
      existing.stampCount += m.stampCount;
      existing.cities.add(m.city);
      byCountry.set(m.country, existing);
    }
    const pins: CountryPinData[] = [];
    for (const [country, data] of byCountry) {
      const centroid = COUNTRY_CENTROIDS[country];
      if (!centroid) continue; // no centroid for this country name — skip silently
      pins.push({
        country,
        lat: centroid[0],
        lng: centroid[1],
        stampCount: data.stampCount,
        cities: [...data.cities].sort(),
      });
    }
    return pins;
  }, [mapPayload]);

  return { mapPayload, mapLoading, mapFailed, countryPins, reload: load };
}

// ── Sentinel copy (mirrors PostcardsTab for consistency) ─────────────────────

const MAP_SENTINEL_COPY: Record<PostcardsWallNotice, { Icon: LucideIcon; title: string; body: string }> = {
  private: { Icon: Lock, title: 'Private passport', body: 'This passport is private. Follow this traveler to see their travel map.' },
  blocked: { Icon: Ban, title: 'Map unavailable', body: 'Travel map content is not available.' },
  unavailable: { Icon: EyeOff, title: 'Account unavailable', body: 'This account is no longer available.' },
  load_failed: { Icon: CloudOff, title: "Map didn't load", body: 'Try again in a few minutes.' },
};

/** Only a map that did not load is read again: a closed one stays closed. */
export function MapSentinelView({ kind, onRetry }: { kind: PostcardsWallNotice; onRetry?: () => void }) {
  const { Icon, title, body } = MAP_SENTINEL_COPY[kind], again = kind === 'load_failed' ? onRetry : undefined;
  return <PassportEmpty icon={Icon} title={title} body={again ? 'Check your connection and try again.' : body} action={again && { label: 'Try again', onPress: again }} accessibilityRole="text" accessibilityLabel={title} />;
}

/** How many stamps, on orange; the chosen one on white. */
export function PinMark({ count, selected }: { count: number; selected: boolean }) {
  return (
    <View style={[pm.wrap, selected && pm.selected]}>
      <Text style={[pm.label, selected && pm.labelSelected]} maxFontSizeMultiplier={1.3}>{count > 99 ? '99+' : String(count)}</Text>
    </View>
  );
}

/** Over the map: no stamps to show on it, or the read failed. */
export function TravelMapNotice({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  const Icon = failed ? CloudOff : MapPin;
  return (
    <View style={s.notice} pointerEvents={failed ? 'auto' : 'none'}>
      <View style={s.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={72} height={52} tilted /></View>
        <View style={s.over}><Icon size={27} strokeWidth={2.1} color={brand.ink} /></View>
      </View>
      <Text style={s.noticeTitle}>{failed ? 'Your map didn’t load' : 'No stamps yet'}</Text>
      <Text style={s.noticeSub}>{failed ? 'Check your connection and try again.' : 'Earn stamps to see your travel map'}</Text>
      {failed ? (
        <Pressable accessibilityRole="button" onPress={onRetry} style={({ pressed }) => [s.retry, pressed && s.pressed]}><Text style={s.retryText}>Try again</Text></Pressable>
      ) : null}
    </View>
  );
}

export function MapPrivacyLabel() {
  return <View style={s.privacy} pointerEvents="none"><Text style={s.privacyText}>City-level only · GPS never shown</Text></View>;
}

const VERIFIED_BY: Record<string, { Icon: LucideIcon; label: string }> = {
  gps: { Icon: MapPin, label: 'GPS verified' },
  checkin: { Icon: CircleCheck, label: 'Check-in verified' },
  safe_return: { Icon: ShieldCheck, label: 'Safe Return verified' },
  crew: { Icon: Users, label: 'Trip Crew verified' },
};
const stamps = (count: number) => `${count} ${count === 1 ? 'stamp' : 'stamps'}`;

/** Under the map: the chosen country, how far this traveler has been, and every city with a stamp. */
export function TravelMapWords({ mapPayload, mapLoading, selectedPin, onClose, closeLabel }: {
  mapPayload: PassportMapPayload | null; mapLoading: boolean; selectedPin: CountryPinData | null; onClose: () => void; closeLabel: string;
}) {
  const countries = mapPayload?.countries.length ?? 0, cities = mapPayload?.cities.length ?? 0;
  return (
    <>
      {selectedPin && (
        <View style={s.callout}>
          <View style={s.calloutLeft}>
            <Text style={s.calloutCountry}>{selectedPin.country}</Text>
            <Text style={s.calloutDetail}>
              {stamps(selectedPin.stampCount)}
              {selectedPin.cities.length > 0
                ? ` · ${selectedPin.cities.slice(0, 3).join(', ')}${selectedPin.cities.length > 3 ? ` +${selectedPin.cities.length - 3}` : ''}`
                : ''}
            </Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose} style={({ pressed }) => [s.calloutClose, pressed && s.pressed]}>
            <X size={22} strokeWidth={2.3} color={brand.ink} />
          </Pressable>
        </View>
      )}

      {!mapLoading && countries > 0 && (
        <View style={s.stats}>
          <View style={[s.stat, s.statOn]}>
            <Text style={s.statNum} maxFontSizeMultiplier={1.3}>{countries}</Text>
            <Text style={s.statLabel}>{countries === 1 ? 'country' : 'countries'}</Text>
          </View>
          <View style={[s.stat, s.statInk]}>
            <Text style={[s.statNum, s.onInk]} maxFontSizeMultiplier={1.3}>{cities}</Text>
            <Text style={[s.statLabel, s.onInk]}>{cities === 1 ? 'city' : 'cities'}</Text>
          </View>
        </View>
      )}

      {(mapPayload?.markers.length ?? 0) > 0 && (
        <>
          <Text style={s.citiesLabel} accessibilityRole="header">Stamp cities ({mapPayload!.markers.length})</Text>
          <View style={s.cities}>
            {mapPayload!.markers.map((m, i) => {
              const verified = VERIFIED_BY[m.verificationLevel];
              const Icon = verified?.Icon ?? Stamp;
              return (
                <View key={`${m.country}-${m.city}-${i}`} style={s.city} accessible accessibilityLabel={[m.city, stamps(m.stampCount), verified?.label].filter(Boolean).join(', ')}>
                  <Icon size={18} strokeWidth={2.2} color={brand.ink} />
                  <Text style={s.cityText}>{m.city}</Text>
                  {m.stampCount > 1 && <Text style={s.cityCount}>×{m.stampCount}</Text>}
                </View>
              );
            })}
          </View>
        </>
      )}
    </>
  );
}

const pm = StyleSheet.create({
  wrap: {
    minWidth: 38, height: 38, borderRadius: 19, paddingHorizontal: 9, alignItems: 'center', justifyContent: 'center',
    backgroundColor: brand.orange, borderWidth: 3, borderColor: brand.ink,
    shadowColor: '#000', shadowOpacity: 0.3, shadowOffset: { width: 0, height: 3 }, shadowRadius: 5, elevation: 4,
  },
  selected: { minWidth: 48, height: 48, borderRadius: 24, backgroundColor: brand.paper, borderColor: brand.orange },
  label: { fontSize: 16, lineHeight: 20, fontWeight: '900', letterSpacing: -0.4, color: brand.ink, fontVariant: ['tabular-nums'] },
  labelSelected: { fontSize: 19, lineHeight: 23 },
});

const s = StyleSheet.create({
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  onInk: { color: brand.paper },

  notice: { ...StyleSheet.absoluteFillObject, justifyContent: 'flex-end', padding: 22, backgroundColor: 'rgba(20,20,22,0.8)', zIndex: 15 },
  mark: { width: 72, height: 52, alignItems: 'center', justifyContent: 'center', marginBottom: 18 },
  over: { zIndex: 1 },
  noticeTitle: { ...voice.section, fontSize: 32, lineHeight: 35, letterSpacing: -1.2, fontWeight: '900', color: brand.paper },
  noticeSub: { fontSize: 16.5, lineHeight: 23, fontWeight: '500', letterSpacing: -0.3, color: '#E4E4E8', marginTop: 4 },
  retry: { minHeight: 50, alignSelf: 'flex-start', justifyContent: 'center', marginTop: 16, paddingHorizontal: 24, borderRadius: 25, backgroundColor: brand.orange },
  retryText: { ...voice.button, color: brand.ink },

  privacy: { position: 'absolute', left: 12, bottom: 12, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: 'rgba(20,20,22,0.86)', zIndex: 16 },
  privacyText: { ...voice.print, color: brand.paper },

  callout: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12, paddingLeft: 20, paddingRight: 8, paddingVertical: 14, borderRadius: corner.tile, backgroundColor: brand.tint },
  calloutLeft: { flex: 1 },
  calloutCountry: { ...voice.section, color: brand.ink },
  calloutDetail: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, marginTop: 2 },
  calloutClose: { width: avatar.s48, height: avatar.s48, alignItems: 'center', justifyContent: 'center' },

  stats: { flexDirection: 'row', gap: 10, marginTop: 12 },
  stat: { flex: 1, borderRadius: corner.tile, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 18 },
  statOn: { backgroundColor: brand.orange },
  statInk: { backgroundColor: brand.ink },
  statNum: { ...displayText(58), color: brand.ink, fontVariant: ['tabular-nums'] },
  statLabel: { ...voice.card, color: brand.ink },

  citiesLabel: { ...voice.section, color: brand.ink, marginTop: 30, marginBottom: 14, marginLeft: 4 },
  cities: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  city: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 46, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 23, backgroundColor: brand.soft },
  cityText: { ...voice.button, color: brand.ink, flexShrink: 1 },
  cityCount: { ...voice.button, color: brand.secondary },
});
