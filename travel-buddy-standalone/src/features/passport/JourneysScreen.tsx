/**
 * JourneysScreen — the chronological travel-history Passport surface
 * (spec §14 + TABLE 3 / TABLE 26).
 *
 * Renders the server's privacy-safe Journeys projection
 * (`getPassportJourneys()` → `GET /api/passport/:userId/journeys`) as the
 * canonical hierarchy:
 *
 *     WORLD → year → country → city → Trip → places / memories / stamps
 *
 * and lifts the single Featured Journey (e.g. "30 Days in Vietnam") into a rich
 * highlight card carrying its route/timeline, places, memories, stamps and — when
 * the server attaches them — people context.
 *
 * PRIVACY (§23 / TABLE 25): every location shown here is COARSE — country, city
 * and (permitted) neighbourhood or named place only. The projection never
 * carries exact coordinates and this screen never renders any; deep, exact
 * location belongs to purpose-bound Presence systems, not Passport. Dates are
 * already coarsened server-side per the viewer's permission.
 *
 * This screen creates no Trip storage of its own (§34) and does not embed the
 * live Map — it is a pure projection view.
 */
import React, { useEffect, useMemo, useRef } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../components/ui/RouteBackButton.tsx';
import { useSession } from '../../context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { ArrowRight, Compass, EyeOff, Images, RotateCcw, Route as RouteIcon, Sparkles, Star, Ticket, TriangleAlert } from 'lucide-react-native';
import { brand, corner, displayText, TILT_DEG, voice } from '../../theme/brand.ts';
import { avatar, icon } from '../../theme/tokens.ts';
import { cityCode, cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';
import { Avatar } from '../../components/ui/Avatar.tsx';
import { CityPhoto } from '../../components/ui/CityPhoto.tsx';
import { TicketTear } from '../../components/ui/Ticket.tsx';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import { StampPlate } from '../../components/passport/StampPlate.tsx';
import { sceneFor } from '../../components/trips/TripPass.tsx';
import { BOOK_PAD, BookFacts, BookPage, BookWaiting } from './book.tsx';
import {
  useJourneys,
  type UseJourneysResult,
} from './useJourneys.ts';
import { trackJourneyViewed } from './passportTelemetry.ts';
import type {
  JourneyProjection,
  JourneysProjection,
} from '../../services/passportProjection.ts';

// Deep-link to the main Map in passport mode — Journeys hands OFF to the Map for
// any geographic exploration; it never embeds one (mirrors MyWorldScreen).
const MAP_DEEPLINK = '/map?entityTypes=stamps&mode=passport&entry=passport';

function openMap(): void {
  router.push(MAP_DEEPLINK as never);
}

// ── Date / place helpers (coarse only) ───────────────────────────────────────

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** Coarse "Mon YYYY" label — deliberately month-level, never a precise day. */
function monthYear(dateStr: string | null): string | null {
  if (!dateStr) return null;
  const ms = Date.parse(dateStr);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** A coarse date range for a journey, or null when no permitted dates. */
function dateRange(j: JourneyProjection): string | null {
  const a = monthYear(j.startDate);
  const b = monthYear(j.endDate);
  if (a && b) return a === b ? a : `${a} to ${b}`;
  return a ?? b ?? null;
}

/** Coarse "City, Country" label for a journey. */
function placeLabel(j: JourneyProjection): string | null {
  const parts = [j.city, j.country].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

/** Distinct named places visited on a journey (memory titles + stamp names). */
function derivePlaces(j: JourneyProjection): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (label: string | null | undefined) => {
    const v = (label ?? '').trim();
    if (!v || seen.has(v.toLowerCase())) return;
    seen.add(v.toLowerCase());
    out.push(v);
  };
  for (const m of j.memories) push(m.title ?? m.city);
  for (const st of j.stamps) push(st.name ?? st.city);
  return out.slice(0, 8);
}

/** Ordered city sequence (the "route") — distinct cities in visit order. */
function deriveRoute(j: JourneyProjection): string[] {
  const events = [
    ...j.memories.map((m) => ({ city: m.city, at: m.earnedAt })),
    ...j.stamps.map((st) => ({ city: st.city, at: st.earnedAt })),
  ]
    .filter((e) => !!e.city)
    .sort((a, b) => (Date.parse(a.at ?? '') || 0) - (Date.parse(b.at ?? '') || 0));
  const seen = new Set<string>();
  const route: string[] = [];
  const first = j.city?.trim();
  if (first) { seen.add(first.toLowerCase()); route.push(first); }
  for (const e of events) {
    const c = (e.city ?? '').trim();
    if (!c || seen.has(c.toLowerCase())) continue;
    seen.add(c.toLowerCase());
    route.push(c);
  }
  return route.slice(0, 8);
}

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The city's own photograph, or a scene that could be anywhere: never another city under this name. */
const scenery = (j: JourneyProjection) => (cityPhotoUri(j.city) ? { city: j.city } : { scene: sceneFor(j.tripId) });

// ── Featured Journey: the opened page ────────────────────────────────────────

/** One part of the opened journey: a heading on ink and what belongs under it. */
function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={s.part}>
      <Text accessibilityRole="header" style={s.partTitle}>{title}</Text>
      {children}
    </View>
  );
}

function Line({ icon: Icon, title, meta }: { icon: typeof Images; title: string; meta?: string | null }) {
  return (
    <View style={s.line}>
      <Icon size={20} color={brand.accent} strokeWidth={2.2} />
      <View style={s.lineWords}>
        <Text style={s.lineTitle}>{title}</Text>
        {meta ? <Text style={s.lineMeta}>{meta}</Text> : null}
      </View>
    </View>
  );
}

function FeaturedJourney({ journey, selected }: { journey: JourneyProjection; selected?: boolean }) {
  const range = dateRange(journey);
  const place = placeLabel(journey);
  const route = deriveRoute(journey);
  const places = derivePlaces(journey);
  const people = journey.people ?? [];
  const events = journey.events ?? [];
  const recommendations = journey.recommendations ?? [];

  return (
    <View style={s.featured} accessibilityLabel={`${selected ? 'Selected' : 'Featured'} journey: ${journey.title}`}>
      <CityPhoto {...scenery(journey)} width={1100} height={1200} style={s.photo}>
        <View style={s.badge}>
          <Star size={16} color={brand.ink} fill={brand.ink} />
          <Text style={s.badgeText}>{selected ? 'Selected Journey' : 'Featured Journey'}</Text>
        </View>
        <Text style={s.featuredTitle}>{journey.title}</Text>
        {place ? <Text style={s.featuredPlace}>{place}</Text> : null}
      </CityPhoto>

      <TicketTear ground={brand.paper} line="#5A5A62" />

      <View style={s.stub}>
        <View style={s.when}>
          {journey.durationLabel ? <Text style={s.duration}>{journey.durationLabel}</Text> : null}
          {range ? <Text style={s.dates}>{range}</Text> : null}
        </View>

        {/* Counts */}
        <BookFacts onInk facts={[
          { value: places.length, label: places.length === 1 ? 'place' : 'places' },
          { value: journey.memoryCount, label: journey.memoryCount === 1 ? 'memory' : 'memories' },
          { value: journey.stampCount, label: journey.stampCount === 1 ? 'stamp' : 'stamps' },
        ]} />

        {/* Route: the ordered coarse city sequence, drawn as it was travelled */}
        {route.length > 0 ? (
          <Part title="Route">
            {route.map((city, i) => (
              <View key={`${city}-${i}`} style={s.stop}>
                <View style={s.track}>
                  <View style={[s.rail, i === 0 && s.railOff]} />
                  <View style={s.dot} />
                  <View style={[s.rail, i === route.length - 1 && s.railOff]} />
                </View>
                <Text style={s.stopCity}>{city}</Text>
                <Text style={s.stopCode} aria-hidden maxFontSizeMultiplier={1.4}>{cityCode(city)}</Text>
              </View>
            ))}
          </Part>
        ) : null}

        {/* Places */}
        {places.length > 0 ? (
          <Part title="Places">
            <View style={s.words}>
              {places.map((p, i) => <View key={`${p}-${i}`} style={s.word}><Text style={s.wordText}>{p}</Text></View>)}
            </View>
          </Part>
        ) : null}

        {/* Memories */}
        {journey.memories.length > 0 ? (
          <Part title="Memories">
            {journey.memories.slice(0, 6).map((m) => <Line key={m.id} icon={Images} title={m.title ?? 'Memory'} meta={m.city} />)}
          </Part>
        ) : null}

        {/* Stamps */}
        {journey.stamps.length > 0 ? (
          <Part title="Stamps">
            <View style={s.stamps}>
              {journey.stamps.slice(0, 8).map((st, i) => (
                <View key={`${st.name}-${i}`} style={s.stamp}>
                  <StampPlate label={st.name ?? st.city ?? 'Stamp'} size={104} place={false} />
                </View>
              ))}
            </View>
          </Part>
        ) : null}

        {/* Events (§14) — what happened on this journey. The server has already
            applied event visibility, so an absent event is an event this viewer
            may not be told about, not one to ask again for. */}
        {events.length > 0 ? (
          <Part title="Events">
            {events.slice(0, 6).map((e) => (
              <Line
                key={e.id} icon={Ticket} title={e.title ?? 'Event'}
                meta={[e.role === 'host' ? 'Hosted' : 'Attended', e.city, monthYear(e.startsAt)].filter(Boolean).join(' · ')}
              />
            ))}
          </Part>
        ) : null}

        {/* Recommendations (§14) — the Hidden Gems this traveller contributed from
            the journey. Coarse place only; the gem's own disclosure policy decided
            server-side whether this viewer may even be told the gem exists. */}
        {recommendations.length > 0 ? (
          <Part title="Recommendations">
            {recommendations.slice(0, 6).map((r) => (
              <Line key={r.id} icon={Sparkles} title={r.name ?? 'Hidden gem'} meta={[r.category, r.neighborhood ?? r.city].filter(Boolean).join(' · ')} />
            ))}
          </Part>
        ) : null}

        {/* People context (§14) — rendered when the server attaches companions. */}
        <Part title="People">
          {people.length > 0 ? (
            <View style={s.people}>
              {people.map((p) => {
                const name = p.name ?? (p.handle ? `@${p.handle}` : 'Traveler');
                return (
                  <View key={p.id} style={s.person}>
                    <Avatar uri={p.avatarUrl} name={name} size={avatar.s44} />
                    <Text style={s.personName}>{name}</Text>
                  </View>
                );
              })}
            </View>
          ) : (
            <Text style={s.quiet}>
              Travel companions appear here when they are on Rumazi and you both
              have rights to the shared Trip.
            </Text>
          )}
        </Part>
      </View>
    </View>
  );
}

// ── Trip row (leaf of the hierarchy) ─────────────────────────────────────────

/** `own`: the traveller's own journeys. Only theirs open the trip; a visitor may see that it was, not go into it. */
function TripRow({ journey, own }: { journey: JourneyProjection; own: boolean }) {
  const range = dateRange(journey);
  return (
    <Pressable style={({ pressed }) => [s.trip, pressed && s.pressed]} disabled={!own} onPress={() => router.push(`/trip/${journey.tripId}` as never)}
      accessibilityRole={own ? 'button' : undefined} accessibilityLabel={`Trip: ${journey.title}`} accessibilityValue={{ text: [journey.featured && 'Featured', journey.durationLabel, range, counted(journey.memoryCount, 'memory', 'memories'), counted(journey.stampCount, 'stamp', 'stamps')].filter(Boolean).join(', ') }}>
      <CityPhoto {...scenery(journey)} width={360} height={460} shade="none" style={s.tripPhoto} />
      <View style={s.tripMain}>
        <Text style={s.tripTitle} numberOfLines={3}>{journey.title}</Text>
        <Text style={s.tripMeta}>
          {[journey.durationLabel, range].filter(Boolean).join(' · ') || 'Trip'}
        </Text>
        <Text style={s.tripMeta}>{counted(journey.memoryCount, 'memory', 'memories')} · {counted(journey.stampCount, 'stamp', 'stamps')}</Text>
        {journey.featured ? (
          <View style={s.tripFeatured}>
            <Star size={14} color={brand.strong} fill={brand.strong} />
            <Text style={s.tripFeaturedText}>Featured</Text>
          </View>
        ) : null}
      </View>
      {own ? <ArrowRight size={22} color={brand.ink} strokeWidth={2.2} /> : null}
    </Pressable>
  );
}

// ── Hierarchy (year → country → city → Trip) ─────────────────────────────────

function Hierarchy({ journeys }: { journeys: JourneysProjection }) {
  const own = useSession().userId === journeys.userId;
  return (
    <View style={s.hierarchy}>
      {journeys.years.map((year) => (
        <View key={String(year.year ?? 'unknown')}>
          <Text accessibilityRole="header" style={[s.year, year.year == null && s.undated]} maxFontSizeMultiplier={1.3}>{year.year ?? 'Undated'}</Text>
          {year.countries.map((country) => (
            <View key={country.country ?? 'unknown'} style={s.country}>
              <Text accessibilityRole="header" style={s.countryName}>
                {country.country ?? 'Unmapped region'}
              </Text>
              {country.cities.map((city) => (
                <View key={city.city ?? 'unknown'} style={s.city}>
                  <Text style={s.cityName}>{city.city ?? 'Unknown city'}</Text>
                  {city.journeys.map((j) => <TripRow key={j.tripId} journey={j} own={own} />)}
                </View>
              ))}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

// ── State views ──────────────────────────────────────────────────────────────

const State = ({ children }: { children: React.ReactNode }) => <View style={s.state}>{children}</View>;

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <State>
      <PassportEmpty icon={TriangleAlert} title="Couldn't load your journeys" body={message} action={{ label: 'Tap to retry', onPress: onRetry, icon: RotateCcw }} />
    </State>
  );
}

function EmptyView({ visiting }: { visiting: boolean }) {
  return (
    <State>
      <PassportEmpty
        icon={RouteIcon} scene="road" title="No journeys yet"
        body={visiting ? 'There are no journeys to show for this traveler.' :
          'Completed trips and their memories and stamps will appear here.'}
        action={{ label: 'Explore the Map', onPress: openMap, icon: Compass }}
      />
    </State>
  );
}

// ── Screen ─────────────────────────────────────────────────────────────────────

export interface JourneysScreenProps {
  /** The traveler whose journeys to show (a UUID or @handle). Omitted → owner's own. */
  targetUserId?: string | null;
  focusTripId?: string | null;
  /** Test seam: inject a prebuilt projection to bypass the data hook. */
  journeysOverride?: JourneysProjection;
  /** Test seam: force the restricted (blocked/unavailable) state. */
  restrictedOverride?: boolean;
}

export default function JourneysScreen(props: JourneysScreenProps = {}) {
  const viewer = usePrivateSurfaceKey();
  return <JourneyContent key={JSON.stringify([viewer, props.targetUserId])} {...props} />;
}

function JourneyContent({
  targetUserId,
  focusTripId,
  journeysOverride,
  restrictedOverride,
}: JourneysScreenProps = {}) {
  const hook: UseJourneysResult = useJourneys(targetUserId);

  const journeys = journeysOverride ?? hook.journeys;
  const restricted = restrictedOverride ?? hook.restricted;
  const loading = journeysOverride ? false : hook.loading;
  const error = journeysOverride ? null : hook.error;

  // Match only rows returned for this viewer. A link supplies no authority.
  const featured = useMemo(() => {
    if (!focusTripId || journeys?.featured?.tripId === focusTripId) return journeys?.featured ?? null;
    for (const year of journeys?.years ?? []) {
      for (const country of year.countries) {
        for (const city of country.cities) {
          const match = city.journeys.find(j => j.tripId === focusTripId);
          if (match) return match;
        }
      }
    }
    return null;
  }, [journeys, focusTripId]);
  const isEmpty = useMemo(
    () => !journeys || (journeys.totalJourneys === 0 && journeys.years.length === 0),
    [journeys],
  );

  // §32 journey_viewed — fire once real journeys are shown (not restricted /
  // empty / loading). Counts + a boolean only, never a place or trip title.
  const viewedRef = useRef(false);
  useEffect(() => {
    if (viewedRef.current) return;
    if (loading || error || restricted || isEmpty || !journeys) return;
    viewedRef.current = true;
    trackJourneyViewed({ journeyCount: journeys.totalJourneys, hasFeatured: featured != null });
  }, [loading, error, restricted, isEmpty, journeys, featured]);

  const shown = !loading && !error && !restricted && !isEmpty && !!journeys;

  return (
    <BookPage
      name="Journeys"
      lead={shown ? counted(journeys.totalJourneys, 'journey', 'journeys') : 'Every road'}
      accent={shown ? 'so far' : 'traveled'}
      note={targetUserId ? 'Travel history, year by year' : 'Your travel history, year by year'}
      onBack={() => returnToPreviousScreen('/(tabs)/passport')}
    >
      {loading ? (
        <BookWaiting label="Loading journeys" tall={320} />
      ) : error ? (
        <ErrorView message={error} onRetry={hook.reload} />
      ) : restricted ? (
        <State><PassportEmpty icon={EyeOff} title="Journeys are not available" body="These journeys aren't viewable right now." /></State>
      ) : isEmpty ? (
        <EmptyView visiting={!!targetUserId} />
      ) : (
        <>
          {featured ? <FeaturedJourney journey={featured} selected={!!focusTripId} /> :
            focusTripId ? <Text accessibilityRole="alert" style={s.alert}>This journey is unavailable.</Text> : null}

          {journeys ? <Hierarchy journeys={journeys} /> : null}

          {/* Coarse-location assurance (§23 / TABLE 25) */}
          <Text style={s.privacy}>
            {targetUserId ? 'Only countries, cities and places are shown. Exact locations stay private.' :
              'Countries, cities and places only. Your exact locations are never shown.'}
          </Text>
        </>
      )}
    </BookPage>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const RAIL = 4;

const s = StyleSheet.create({
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  state: { paddingTop: 22 },
  alert: { ...voice.card, color: brand.ink, paddingHorizontal: BOOK_PAD, paddingTop: 28 },
  privacy: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, paddingHorizontal: BOOK_PAD, marginTop: 34 },

  // The opened journey
  featured: { marginHorizontal: 12, marginTop: 18, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  photo: { minHeight: 420, justifyContent: 'flex-end', paddingHorizontal: 22, paddingTop: 90, paddingBottom: 14 },
  badge: { position: 'absolute', top: 16, left: 16, flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: brand.orange },
  badgeText: { fontSize: 14, lineHeight: 18, fontWeight: '800', letterSpacing: -0.2, color: brand.ink },
  featuredTitle: { ...displayText(46), color: brand.paper },
  featuredPlace: { ...voice.card, color: brand.paper, marginTop: 8 },
  stub: { paddingHorizontal: 22, paddingTop: 10, paddingBottom: 26, gap: 22 },
  when: { gap: 2 },
  duration: { ...voice.section, color: brand.accent },
  dates: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.paper, fontVariant: ['tabular-nums'] },
  part: { gap: 12, marginTop: 8 },
  partTitle: { ...voice.card, color: brand.paper },
  quiet: { fontSize: 15.5, lineHeight: 22, letterSpacing: -0.2, color: '#D4D4DA' },

  // The route
  stop: { flexDirection: 'row', alignItems: 'stretch', gap: 16, minHeight: 58, marginBottom: -12 },
  track: { width: 20, alignItems: 'center' },
  rail: { flex: 1, width: RAIL, backgroundColor: brand.orange },
  railOff: { backgroundColor: 'transparent' },
  dot: { width: icon.s18, height: icon.s18, borderRadius: icon.s18 / 2, borderWidth: RAIL, borderColor: brand.orange, backgroundColor: brand.ink },
  stopCity: { ...voice.section, flex: 1, color: brand.paper, alignSelf: 'center' },
  stopCode: { ...voice.code, fontSize: 24, lineHeight: 28, letterSpacing: -0.8, color: brand.onInk, alignSelf: 'center' },

  words: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  word: { borderRadius: 20, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: brand.inkLine },
  wordText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  line: { flexDirection: 'row', gap: 14, paddingVertical: 2 },
  lineWords: { flex: 1, gap: 1 },
  lineTitle: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.paper },
  lineMeta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.onInk },
  stamps: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, paddingVertical: 6 },
  stamp: { transform: [{ rotate: TILT_DEG }] },
  people: { gap: 12 },
  person: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  personName: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.paper, flex: 1 },

  // Hierarchy
  hierarchy: { paddingHorizontal: BOOK_PAD },
  year: { ...displayText(104), color: brand.ink, marginTop: 40, marginLeft: -4, fontVariant: ['tabular-nums'] },
  undated: { ...displayText(60) },
  country: { marginTop: 10 },
  countryName: { ...voice.section, color: brand.ink },
  city: { marginTop: 12, gap: 14 },
  cityName: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.secondary },
  trip: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 44 },
  tripPhoto: { width: 104, height: 132, borderRadius: corner.tile },
  tripMain: { flex: 1, gap: 2 },
  tripTitle: { ...voice.card, color: brand.ink, marginBottom: 3 },
  tripMeta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, fontVariant: ['tabular-nums'] },
  tripFeatured: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3 },
  tripFeaturedText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.strong },
});
