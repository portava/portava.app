/**
 * MyWorldScreen — the personal geographic travel-history surface (spec §26/§28).
 *
 * "Main Map answers 'What is happening now?' My World answers
 *  'Where has my story happened?' They can deep-link but must not merge truth
 *  models." (spec §26)
 *
 * This screen is deliberately STANDALONE: it renders the WORLD → Country → City
 * hierarchy from the existing privacy-safe passport map payload
 * (`getPassportMap()` → `GET /me/passport/map`) and deep-links OUT to the main
 * Map — it never embeds or edits the live Map. Because the payload is
 * city/zone-level by server invariant, exact coordinates are never available
 * here and are never rendered (§23 / TABLE 25: coarse place only).
 */
import React, { useEffect, useMemo, useRef } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../components/ui/RouteBackButton.tsx';
import { trackMyWorldOpened } from './passportTelemetry.ts';
import { ArrowRight, Globe2, Images, Map as MapIcon, MapPin, RotateCcw, ShieldCheck, Stamp, TriangleAlert } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { useWordGrowth } from '../../theme/textRoom.ts';
import { avatar, color } from '../../theme/tokens.ts';
import { countWord } from '../../lib/countWord.ts';
import { COUNTRY_CENTROIDS, getCityCentroid } from '../../lib/cityCentroids.ts';
import { cityCode, cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../../components/ui/CityPhoto.tsx';
import { DrawnMap } from '../../components/passport/DrawnMap.tsx';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import { sceneFor } from '../../components/trips/TripPass.tsx';
import { SettingsButton } from '../../components/settings/SettingsUI.tsx';
import { BOOK_PAD, BookFacts, BookPage, BookWaiting } from './book.tsx';
import {
  usePassportWorld,
  type PassportWorld,
  type WorldCountry,
  type WorldCity,
  type WorldTrip,
} from './usePassportWorld.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

// Deep-link target for the main Map in passport ("my stamps") mode. Mirrors the
// canonical passport→map link used elsewhere (src/components/MapTab.tsx). My
// World hands off to the Map; it does not render one.
const MAP_DEEPLINK = '/map?entityTypes=stamps&mode=passport&entry=passport';

function openMap(): void {
  router.push(MAP_DEEPLINK as never);
}

function openCountry(country: string): void {
  router.push({
    pathname: '/passport/country/[country]',
    params: { country },
  } as never);
}

function isVerified(level: string): boolean {
  return level.length > 0 && level !== 'unverified' && level !== 'none';
}

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ── The world, drawn ───────────────────────────────────────────────────────────

/**
 * The cities as lights on ink. A drawing, not the live Map (§26): each one stands at the middle of its city, or of its
 * country when the city is in no table of the app, so it says no more than the names below it do.
 */
function WorldDrawing({ world }: { world: PassportWorld }) {
  const { pins, codes } = useMemo(() => {
    const codes = new Map<string, string>();
    const pins = world.countries.flatMap(country => country.cities.flatMap(city => {
      const at = getCityCentroid(city.city) ?? COUNTRY_CENTROIDS[city.country];
      if (!at) return [];
      codes.set(city.key, cityCode(city.city));
      return [{ key: city.key, lat: at[0], lng: at[1] }];
    }));
    return { pins, codes };
  }, [world]);
  if (!pins.length) return null;
  // The names stand in the list below, so a screen reader is not read them twice.
  return (
    <View style={s.map} aria-hidden importantForAccessibility="no-hide-descendants">
      {/* The rings of the cover fade out before the map, which has a ground of its own. */}
      <LinearGradient colors={['rgba(20,20,22,0)', brand.ink]} style={s.fade} />
      <DrawnMap pins={pins} apart={58} renderPin={key => <View style={s.pin}><Text style={s.pinText} maxFontSizeMultiplier={1.2}>{codes.get(key)}</Text></View>} />
    </View>
  );
}

// ── Trip → Places → Memories (§26 levels 4-6) ───────────────────────────────────
//
// Rendered UNDER the city it belongs to, from what the server already grouped
// and already filtered. This block decides nothing about visibility: a Place or
// a Memory that is not in the payload is one this viewer may not be shown, and
// asking again is not this screen's job. Coarse labels only — no coordinates
// exist in the payload to render.

function TripBlock({ trip }: { trip: WorldTrip }) {
  const label = trip.title ?? (trip.tripId ? 'Trip' : 'Not on a trip');
  const dates = trip.startDate ? monthYear(trip.startDate) : null;
  return (
    <View style={s.trip} testID={`my-world-trip-${trip.tripId ?? 'untripped'}`}>
      <Text style={s.tripTitle}>{label}</Text>
      <Text style={s.tripMeta}>
        {dates ? `${dates} · ` : ''}
        {trip.stampCount} {trip.stampCount === 1 ? 'stamp' : 'stamps'}
      </Text>

      {trip.places.length > 0 ? (
        <View style={s.places}>
          {trip.places.map((p) => (
            <View key={p.key} style={s.place}>
              <MapPin size={15} color={brand.ink} strokeWidth={2.3} />
              <Text style={s.placeText}>{p.name}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {trip.memories.slice(0, 5).map((m) => (
        <View key={m.id} style={s.memory}>
          <Images size={18} color={brand.strong} strokeWidth={2.2} />
          <Text style={s.memoryText}>{m.title ?? 'Memory'}</Text>
        </View>
      ))}
    </View>
  );
}

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** Coarse "Mon YYYY" — deliberately month-level, never a precise day (§23). */
function monthYear(dateStr: string | null): string | null {
  if (!dateStr) return null;
  const ms = Date.parse(dateStr);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

// ── City row (leaf) ─────────────────────────────────────────────────────────────

function CityRow({ city, onPress }: { city: WorldCity; onPress?: () => void }) {
  const verified = isVerified(city.verificationLevel);
  return (
    <Pressable
      style={({ pressed }) => [s.city, pressed && s.pressed]}
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={`${city.city}${city.country ? `, ${city.country}` : ''}, ${counted(city.stampCount, 'stamp', 'stamps')}`} accessibilityValue={spokenValue([city.neighborhood, verified && 'Verified'].filter(Boolean).join(', '))}
    >
      <Text style={s.code} aria-hidden maxFontSizeMultiplier={1.2}>{cityCode(city.city)}</Text>
      <View style={s.cityWords}>
        <Text style={s.cityName}>{city.city}</Text>
        {city.neighborhood ? <Text style={s.cityZone}>{city.neighborhood}</Text> : null}
        {verified ? (
          <View style={s.verified} accessibilityLabel="Verified place">
            <ShieldCheck size={16} color={color.success} strokeWidth={2.3} />
            <Text style={s.verifiedText}>Verified</Text>
          </View>
        ) : null}
      </View>
      <View style={s.cityStamps}>
        <Text style={s.cityCount}>{city.stampCount}</Text>
        <Stamp size={18} color={brand.ink} strokeWidth={2.2} />
      </View>
    </Pressable>
  );
}

// ── Country: a chapter ──────────────────────────────────────────────────────────

function CountrySection({ country }: { country: WorldCountry }) {
  const open = country.isNamed ? () => openCountry(country.country) : undefined;
  // The first of its cities that has a photograph of its own stands for the country.
  const pictured = country.cities.find(c => cityPhotoUri(c.city)), growth = useWordGrowth();
  return (
    <View style={s.country}>
      <Pressable
        style={({ pressed }) => [s.cover, pressed && s.pressed]}
        onPress={open}
        disabled={!open}
        accessibilityRole={open ? 'button' : 'text'}
        accessibilityLabel={`${country.country}, ${counted(country.cityCount, 'city', 'cities')}, ${counted(country.stampCount, 'stamp', 'stamps')}`} accessibilityValue={spokenValue(country.tripCount > 0 && counted(country.tripCount, 'trip', 'trips'))}
      >
        <CityPhoto {...(pictured ? { city: pictured.city } : { scene: sceneFor(country.key) })} width={1100} height={760} style={s.photo}>
          <Text maxFontSizeMultiplier={growth(country.country, 46, 72)} style={s.countryName}>{country.country}</Text>
          <View style={s.countryFoot}>
            <Text style={s.countryMeta}>
              {country.cityCount} {country.cityCount === 1 ? 'city' : 'cities'} ·{' '}
              {country.tripCount > 0
                ? `${country.tripCount} ${country.tripCount === 1 ? 'trip' : 'trips'} · `
                : ''}
              {country.stampCount} {country.stampCount === 1 ? 'stamp' : 'stamps'}
            </Text>
            {open ? <View style={s.go}><ArrowRight size={21} color={brand.ink} strokeWidth={2.4} /></View> : null}
          </View>
        </CityPhoto>
      </Pressable>

      <View style={s.cities}>
        {country.cities.map((c) => (
          <View key={c.key}>
            <CityRow city={c} onPress={open} />
            {/* §26 levels 4-6. Absent when the server sent none — the hierarchy
                then stops at City exactly as it did before. */}
            {c.trips.length > 0 ? (
              <View style={s.trips} testID={`my-world-trips-${c.key}`}>
                {c.trips.map((tr) => (
                  <TripBlock key={tr.tripId ?? 'untripped'} trip={tr} />
                ))}
              </View>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
}

// ── State views ──────────────────────────────────────────────────────────────

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={s.state}>
      <PassportEmpty icon={TriangleAlert} title="Couldn't load your world" body={message} action={{ label: 'Tap to retry', onPress: onRetry, icon: RotateCcw }} />
    </View>
  );
}

function EmptyView() {
  return (
    <View style={s.state}>
      <PassportEmpty
        icon={Globe2} scene="wing" title="Your world map is empty"
        body="As you earn stamps and log memories rooted to a place, the countries and cities of your story appear here."
        action={{ label: 'Explore the Map', onPress: openMap, icon: MapIcon }}
      />
    </View>
  );
}

// ── Screen ─────────────────────────────────────────────────────────────────────

export interface MyWorldScreenProps {
  /** Test seam: inject a prebuilt world to bypass the data hook. */
  worldOverride?: PassportWorld;
}

export default function MyWorldScreen({ worldOverride }: MyWorldScreenProps = {}) {
  const hook = usePassportWorld();

  const world = worldOverride ?? hook.world;
  const loading = worldOverride ? false : hook.loading;
  const error = worldOverride ? null : hook.error;

  // §32 my_world_opened — fire once the world resolves. Counts only, never a
  // country or city name.
  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current || !world) return;
    openedRef.current = true;
    trackMyWorldOpened({
      countryCount: world.totalCountries,
      cityCount: world.totalCities,
      stampCount: world.totalStamps,
    });
  }, [world]);

  const shown = !loading && !error && world && !world.isEmpty ? world : null;
  // Stamps of a place without a country still make a world: then its cities say how wide it is.
  const width = shown && (shown.totalCountries > 0 ? counted(shown.totalCountries, 'country', 'countries') : counted(shown.totalCities, 'city', 'cities'));

  return (
    <BookPage
      name="My World"
      lead={width || 'Your whole'} accent={width ? 'wide' : 'world'}
      note="Where your story has happened"
      onBack={() => returnToPreviousScreen('/(tabs)/passport')}
      cover={shown ? (
        <>
          <WorldDrawing world={shown} />
          {/* World stats */}
          <BookFacts onInk style={s.facts} facts={[
            { value: shown.totalCountries, label: countWord(shown.totalCountries, 'Countries') },
            { value: shown.totalCities, label: countWord(shown.totalCities, 'Cities') },
            { value: shown.totalTrips, label: countWord(shown.totalTrips, 'Trips') },
            { value: shown.totalStamps, label: countWord(shown.totalStamps, 'Stamps') },
          ]} />
          {/* Deep-link to the main Map (never embedded here) */}
          <View style={s.mapButton}><SettingsButton label="View on Map" icon={MapIcon} onPress={openMap} /></View>
        </>
      ) : null}
    >
      {loading ? (
        <BookWaiting label="Mapping your world" tall={240} />
      ) : error ? (
        <ErrorView message={error} onRetry={hook.reload} />
      ) : !shown ? (
        <EmptyView />
      ) : (
        <>
          {/* Country → City hierarchy */}
          {shown.countries.map((c) => (
            <CountrySection key={c.key} country={c} />
          ))}

          {/* Coarse-location assurance (§23 / TABLE 25) */}
          <Text style={s.privacy}>
            Cities and regions only. Your exact locations are never shown.
          </Text>
        </>
      )}
    </BookPage>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const CODE = 66;

const s = StyleSheet.create({
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  state: { paddingTop: 22 },

  map: { marginTop: 34, marginBottom: -26 },
  fade: { position: 'absolute', top: -26, left: 0, right: 0, height: 28 },
  pin: { borderRadius: 9, paddingHorizontal: 9, paddingVertical: 4, backgroundColor: brand.orange, borderWidth: 2, borderColor: brand.ink },
  pinText: { fontSize: 14, lineHeight: 18, fontWeight: '900', letterSpacing: -0.3, color: brand.ink },
  facts: { paddingHorizontal: 24, marginTop: 14 },
  mapButton: { paddingHorizontal: 20, marginTop: 22 },

  country: { marginTop: 22 },
  cover: { marginHorizontal: 12, borderRadius: corner.card, overflow: 'hidden' },
  photo: { minHeight: 236, justifyContent: 'flex-end', padding: 20, paddingTop: 80 },
  countryName: { ...displayText(46), color: brand.paper },
  countryFoot: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 6 },
  countryMeta: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  go: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },

  cities: { paddingHorizontal: BOOK_PAD, paddingTop: 10 },
  city: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, paddingVertical: 10 },
  code: { ...voice.code, fontSize: 29, lineHeight: 33, letterSpacing: -1.1, minWidth: CODE, color: brand.strong },
  cityWords: { flex: 1, gap: 1 },
  cityName: { ...voice.card, color: brand.ink },
  cityZone: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  verified: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  verifiedText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: color.success },
  cityStamps: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cityCount: { ...voice.card, color: brand.ink, fontVariant: ['tabular-nums'] },

  trips: { marginLeft: CODE + 14, paddingBottom: 12, gap: 18 },
  trip: { borderLeftWidth: 4, borderLeftColor: brand.orange, paddingLeft: 14, gap: 2 },
  tripTitle: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  tripMeta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, fontVariant: ['tabular-nums'] },
  places: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 7 },
  place: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: brand.soft, maxWidth: '100%' },
  placeText: { fontSize: 14.5, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.ink, flexShrink: 1 },
  memory: { flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 7 },
  memoryText: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },

  privacy: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, paddingHorizontal: BOOK_PAD, marginTop: 30 },
});
