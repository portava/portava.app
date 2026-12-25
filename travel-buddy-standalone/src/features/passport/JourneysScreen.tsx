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
import {
  View,
  Text,
  ScrollView,
  Pressable,
  ActivityIndicator,
  StyleSheet,
} from 'react-native';
import { router } from 'expo-router';
import { useSession } from '../../context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Route as RouteIcon,
  MapPin,
  CalendarDays,
  Images,
  Stamp,
  Users,
  Star,
  ShieldCheck,
  Compass,
  Ticket,
  Sparkles,
} from 'lucide-react-native';
import { ArrowLeft } from '../../components/icons/directional.tsx';
import { color, space, radius, type as t, avatar, icon } from '../../theme/tokens.ts';
import {
  useJourneys,
  type UseJourneysResult,
} from './useJourneys.ts';
import { trackJourneyViewed } from './passportTelemetry.ts';
import type {
  JourneyProjection,
  JourneysProjection,
} from '../../services/passportProjection.ts'; import { codeText, countryName, formatDate, forwardArrow, placeWithCountry, tr } from '../../i18n/index.ts'; import { factLine } from '../../lib/profile/factLine.ts';

// Deep-link to the main Map in passport mode — Journeys hands OFF to the Map for
// any geographic exploration; it never embeds one (mirrors MyWorldScreen).
const MAP_DEEPLINK = '/map?entityTypes=stamps&mode=passport&entry=passport';

function openMap(): void {
  router.push(MAP_DEEPLINK as never);
}

// ── Date / place helpers (coarse only) ───────────────────────────────────────

/**
 * A coarse "Sep 2026" — deliberately month-level, never a precise day.
 *
 * Read on the clock of UTC, so that a day stored at midnight does not slip
 * into the month before for somebody west of Greenwich.
 */
function monthYear(dateStr: string | null): string | null {
  if (!dateStr) return null;
  const ms = Date.parse(dateStr);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return formatDate(d, { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** A coarse date range for a journey, or null when no permitted dates. */
function dateRange(j: JourneyProjection): string | null {
  const a = monthYear(j.startDate);
  const b = monthYear(j.endDate);
  if (a && b) return a === b ? a : `${a} – ${b}`;
  return a ?? b ?? null;
}

/** Coarse "City, Country" label for a journey. */
function placeLabel(j: JourneyProjection): string | null {
  // The country is stored by its English name and shown in the reader's language.
  return placeWithCountry(j.city, j.country) || null;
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

// ── Featured Journey card ────────────────────────────────────────────────────

function Chip({ label }: { label: string }) {
  return (
    <View style={s.chip}>
      <Text style={s.chipText} numberOfLines={1}>{label}</Text>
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
    <View style={s.featuredCard} accessibilityLabel={selected ? tr('passport.selectedJourney', { title: journey.title }) : tr('passport.featuredJourney', { title: journey.title })}>
      <View style={s.featuredBadge}>
        <Star size={icon.s14} color={color.warn} />
        <Text style={s.featuredBadgeText}>{selected ? tr('passport.selectedJourney2') : tr('passport.featuredJourney4')}</Text>
      </View>

      <Text style={s.featuredTitle}>{journey.title}</Text>

      <View style={s.featuredMetaRow}>
        {place ? (
          <View style={s.metaItem}>
            <MapPin size={icon.s14} color={color.deep} />
            <Text style={s.metaText}>{place}</Text>
          </View>
        ) : null}
        {journey.durationLabel ? (
          <View style={s.metaItem}>
            <CalendarDays size={icon.s14} color={color.deep} />
            <Text style={s.metaText}>{journey.durationLabel}</Text>
          </View>
        ) : null}
      </View>
      {range ? <Text style={s.featuredDates}>{range}</Text> : null}

      {/* Route / timeline — ordered coarse city sequence */}
      {route.length > 0 ? (
        <View style={s.section}>
          <View style={s.sectionHead}>
            <RouteIcon size={icon.s14} color={color.mute} />
            <Text style={s.sectionTitle}>{tr('passport.route')}</Text>
          </View>
          <View style={s.routeRow}>
            {route.map((city, i) => (
              <View key={`${city}-${i}`} style={s.routeStep}>
                <Text style={s.routeCity} numberOfLines={1}>{city}</Text>
                {i < route.length - 1 ? <Text style={s.routeArrow}>{forwardArrow()}</Text> : null}
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* Counts */}
      <View style={s.countsRow}>
        <View style={s.countItem}>
          <MapPin size={icon.s14} color={color.faint} />
          <Text style={s.countText}>{tr('passport.placeCount', { count: places.length })}</Text>
        </View>
        <View style={s.countItem}>
          <Images size={icon.s14} color={color.faint} />
          <Text style={s.countText}>{tr('passport.memoryCount', { count: journey.memoryCount })}</Text>
        </View>
        <View style={s.countItem}>
          <Stamp size={icon.s14} color={color.faint} />
          <Text style={s.countText}>{tr('passport.stampCount', { count: journey.stampCount })}</Text>
        </View>
      </View>

      {/* Places */}
      {places.length > 0 ? (
        <View style={s.section}>
          <View style={s.sectionHead}>
            <MapPin size={icon.s14} color={color.mute} />
            <Text style={s.sectionTitle}>{tr('passport.places2')}</Text>
          </View>
          <View style={s.chipWrap}>
            {places.map((p, i) => <Chip key={`${p}-${i}`} label={p} />)}
          </View>
        </View>
      ) : null}

      {/* Memories */}
      {journey.memories.length > 0 ? (
        <View style={s.section}>
          <View style={s.sectionHead}>
            <Images size={icon.s14} color={color.mute} />
            <Text style={s.sectionTitle}>{tr('passport.memories2')}</Text>
          </View>
          {journey.memories.slice(0, 6).map((m) => (
            <View key={m.id} style={s.lineItem}>
              <Text style={s.lineTitle} numberOfLines={1}>{m.title ?? tr('passport.memory')}</Text>
              {m.city ? <Text style={s.lineMeta} numberOfLines={1}>{m.city}</Text> : null}
            </View>
          ))}
        </View>
      ) : null}

      {/* Stamps */}
      {journey.stamps.length > 0 ? (
        <View style={s.section}>
          <View style={s.sectionHead}>
            <Stamp size={icon.s14} color={color.mute} />
            <Text style={s.sectionTitle}>{tr('passport.stampsLabel')}</Text>
          </View>
          <View style={s.chipWrap}>
            {journey.stamps.slice(0, 8).map((st, i) => (
              <View key={`${st.name}-${i}`} style={s.stampChip}>
                <ShieldCheck size={icon.s14} color={color.success} />
                <Text style={s.stampChipText} numberOfLines={1}>{st.name ?? st.city ?? tr('passport.stamp')}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* Events (§14) — what happened on this journey. The server has already
          applied event visibility, so an absent event is an event this viewer
          may not be told about, not one to ask again for. */}
      {events.length > 0 ? (
        <View style={s.section}>
          <View style={s.sectionHead}>
            <Ticket size={icon.s14} color={color.mute} />
            <Text style={s.sectionTitle}>{tr('passport.events')}</Text>
          </View>
          {events.slice(0, 6).map((e) => (
            <View key={e.id} style={s.lineItem}>
              <Text style={s.lineTitle} numberOfLines={1}>{e.title ?? tr('passport.event')}</Text>
              <Text style={s.lineMeta} numberOfLines={1}>
                {factLine(
                  e.role === 'host' ? tr('passport.hosted') : tr('passport.attended'),
                  e.city, monthYear(e.startsAt))}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {/* Recommendations (§14) — the Hidden Gems this traveller contributed from
          the journey. Coarse place only; the gem's own disclosure policy decided
          server-side whether this viewer may even be told the gem exists. */}
      {recommendations.length > 0 ? (
        <View style={s.section}>
          <View style={s.sectionHead}>
            <Sparkles size={icon.s14} color={color.mute} />
            <Text style={s.sectionTitle}>{tr('passport.recommendations')}</Text>
          </View>
          {recommendations.slice(0, 6).map((r) => (
            <View key={r.id} style={s.lineItem}>
              <Text style={s.lineTitle} numberOfLines={1}>{r.name ?? tr('passport.hiddenGem')}</Text>
              <Text style={s.lineMeta} numberOfLines={1}>
                {factLine(r.category && codeText(r.category), r.neighborhood ?? r.city)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {/* People context (§14) — rendered when the server attaches companions. */}
      <View style={s.section}>
        <View style={s.sectionHead}>
          <Users size={icon.s14} color={color.mute} />
          <Text style={s.sectionTitle}>{tr('passport.people')}</Text>
        </View>
        {people.length > 0 ? (
          <View style={s.chipWrap}>
            {people.map((p) => (
              <Chip key={p.id} label={p.name ?? (p.handle ? `@${p.handle}` : tr('passport.traveler3'))} />
            ))}
          </View>
        ) : (
          <Text style={s.peopleEmpty}>
            {tr('passport.travelCompanionsAppearHereWhenTheyPortava')
}
          </Text>
        )}
      </View>
    </View>
  );
}

// ── Trip row (leaf of the hierarchy) ─────────────────────────────────────────

/** `own`: the traveller's own journeys. Only theirs open the trip; a visitor may see that it was, not go into it. */
function TripRow({ journey, own }: { journey: JourneyProjection; own: boolean }) {
  const range = dateRange(journey);
  return (
    <Pressable style={s.tripRow} disabled={!own} onPress={() => router.push(`/trip/${journey.tripId}` as never)}
      accessibilityRole={own ? 'button' : undefined} accessibilityLabel={tr('passport.trip3', { title: journey.title })}>
      <View style={s.tripMain}>
        <View style={s.tripTitleRow}>
          <Text style={s.tripTitle} numberOfLines={1}>{journey.title}</Text>
          {journey.featured ? (
            <View style={s.tripFeatured}>
              <Star size={icon.s14} color={color.warn} />
            </View>
          ) : null}
        </View>
        <Text style={s.tripMeta} numberOfLines={1}>
          {factLine(journey.durationLabel, range) || tr('passport.trip')}
        </Text>
      </View>
      <View style={s.tripCounts}>
        <View style={s.countItem}>
          <Images size={icon.s14} color={color.faint} />
          <Text style={s.countText}>{journey.memoryCount}</Text>
        </View>
        <View style={s.countItem}>
          <Stamp size={icon.s14} color={color.faint} />
          <Text style={s.countText}>{journey.stampCount}</Text>
        </View>
      </View>
    </Pressable>
  );
}

// ── Hierarchy (year → country → city → Trip) ─────────────────────────────────

function Hierarchy({ journeys }: { journeys: JourneysProjection }) {
  const own = useSession().userId === journeys.userId;
  return (
    <View style={s.hierarchy}>
      {journeys.years.map((year) => (
        <View key={String(year.year ?? 'unknown')} style={s.yearBlock}>
          <Text style={s.yearLabel}>{year.year ?? tr('passport.undated')}</Text>
          {year.countries.map((country) => (
            <View key={country.country ?? 'unknown'} style={s.countryBlock}>
              <Text style={s.countryLabel} numberOfLines={1}>
                {country.country ? countryName(country.country) : tr('passport.unmappedRegion')}
              </Text>
              {country.cities.map((city) => (
                <View key={city.city ?? 'unknown'} style={s.cityBlock}>
                  <View style={s.cityLabelRow}>
                    <MapPin size={icon.s14} color={color.deep} />
                    <Text style={s.cityLabel} numberOfLines={1}>
                      {city.city ?? tr('passport.unknownCity')}
                    </Text>
                  </View>
                  <View style={s.tripList}>
                    {city.journeys.map((j) => <TripRow key={j.tripId} journey={j} own={own} />)}
                  </View>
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

function LoadingView() {
  return (
    <View style={s.center}>
      <ActivityIndicator color={color.signal} />
      <Text style={s.centerText}>{tr('passport.gatheringYourJourneys')}</Text>
    </View>
  );
}

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={s.center}>
      <RouteIcon size={icon.s26} color={color.faint} />
      <Text style={s.centerTitle}>{tr('passport.couldntLoadYourJourneys')}</Text>
      <Text style={s.centerText}>{message}</Text>
      <Pressable style={s.retryBtn} onPress={onRetry} accessibilityRole="button">
        <Text style={s.retryText}>{tr('passport.tapToRetry')}</Text>
      </Pressable>
    </View>
  );
}

function EmptyView() {
  return (
    <View style={s.center}>
      <RouteIcon size={icon.s26} color={color.faint} />
      <Text style={s.centerTitle}>{tr('passport.noJourneysYet')}</Text>
      <Text style={s.centerText}>
        {tr('passport.asCompleteTripsRootMemoriesStampsThem')
}
      </Text>
      <Pressable style={s.mapBtn} onPress={openMap} accessibilityRole="button" accessibilityLabel={tr('passport.exploreTheMap')}>
        <Compass size={icon.s16} color={color.paper} />
        <Text style={s.mapBtnText}>{tr('passport.exploreTheMap')}</Text>
      </Pressable>
    </View>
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
  const insets = useSafeAreaInsets();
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

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={s.header}>
        <Pressable style={s.backBtn} onPress={() => router.back()} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('common.goBack')}>
          <ArrowLeft size={icon.s20} color={color.ink} />
        </Pressable>
        <View style={s.titleRow}>
          <RouteIcon size={icon.s16} color={color.deep} />
          <Text style={s.title} numberOfLines={1}>{tr('passport.journeys')}</Text>
        </View>
        <View style={s.backBtn} />
      </View>

      <ScrollView
        style={s.scroll}
        contentContainerStyle={[s.scrollContent, { paddingBottom: insets.bottom + space.xxl }]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={s.subtitle}>{tr('passport.yourTravelHistoryYearYear')}</Text>

        {loading ? (
          <LoadingView />
        ) : error ? (
          <ErrorView message={error} onRetry={hook.reload} />
        ) : restricted ? (
          <View style={s.center}>
            <RouteIcon size={icon.s26} color={color.faint} />
            <Text style={s.centerTitle}>{tr('passport.journeysAreNotAvailable')}</Text>
            <Text style={s.centerText}>{tr('passport.theseJourneysArentViewableRightNow')}</Text>
          </View>
        ) : isEmpty ? (
          <EmptyView />
        ) : (
          <>
            {/* Coarse-location assurance (§23 / TABLE 25) */}
            <View style={s.privacyNote}>
              <MapPin size={icon.s14} color={color.mute} />
              <Text style={s.privacyText}>
                {tr('passport.countriesCitiesPlacesOnlyExactLocations')}
              </Text>
            </View>

            {featured ? <FeaturedJourney journey={featured} selected={!!focusTripId} /> :
              focusTripId ? <Text accessibilityRole="alert" style={s.centerText}>{tr('passport.thisJourneyIsUnavailable')}</Text> : null}

            {journeys ? <Hierarchy journeys={journeys} /> : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
    gap: space.sm,
  },
  backBtn: {
    width: avatar.s36,
    height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
  },
  title: { ...t.title, fontSize: 17, color: color.ink, flexShrink: 1 },
  subtitle: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
    paddingVertical: space.xs,
    paddingHorizontal: space.lg,
  },
  scroll: { flex: 1 },
  scrollContent: { paddingTop: space.sm },

  // Privacy note
  privacyNote: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    marginTop: space.sm,
    paddingHorizontal: space.lg,
  },
  privacyText: { ...t.small, color: color.mute, fontSize: 12, flexShrink: 1 },

  // Featured card
  featuredCard: {
    marginHorizontal: space.lg,
    marginTop: space.md,
    padding: space.lg,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    gap: space.sm,
  },
  featuredBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    alignSelf: 'flex-start',
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(200,133,26,0.12)',
  },
  featuredBadgeText: {
    ...t.small,
    color: color.warn,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  featuredTitle: { ...t.title, color: color.ink },
  featuredMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.md,
  },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  metaText: { ...t.small, color: color.deep, fontSize: 13 },
  featuredDates: { ...t.small, color: color.mute, fontFamily: 'Courier', fontSize: 12 },

  section: { marginTop: space.sm, gap: space.xs },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  sectionTitle: {
    ...t.small,
    color: color.mute,
    fontFamily: 'Courier',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    fontSize: 11,
  },

  routeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  routeStep: { flexDirection: 'row', alignItems: 'center' },
  routeCity: { ...t.bodyStrong, color: color.deep, fontSize: 14 },
  routeArrow: { ...t.body, color: color.faint, marginHorizontal: space.xs },

  countsRow: {
    flexDirection: 'row',
    gap: space.lg,
    marginTop: space.xs,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: color.haze,
  },
  countItem: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  countText: { ...t.small, color: color.mute, fontFamily: 'Courier', fontSize: 12, flexShrink: 1 },

  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  chip: {
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: color.paper,
    borderWidth: 1,
    borderColor: color.haze,
  },
  chipText: { ...t.small, color: color.ink, fontSize: 12 },
  stampChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(46,125,91,0.10)',
  },
  stampChipText: { ...t.small, color: color.success, fontSize: 12, fontWeight: '700' },

  lineItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    paddingVertical: 3,
  },
  lineTitle: { ...t.body, color: color.ink, fontSize: 14, flexShrink: 1 },
  lineMeta: { ...t.small, color: color.faint, fontSize: 12 },
  peopleEmpty: { ...t.small, color: color.faint, fontSize: 12 },

  // Hierarchy
  hierarchy: { marginTop: space.lg, paddingHorizontal: space.lg, gap: space.lg },
  yearBlock: { gap: space.sm },
  yearLabel: { ...t.heading, color: color.ink, fontSize: 20 },
  countryBlock: { gap: space.xs, marginTop: space.xs },
  countryLabel: { ...t.bodyStrong, color: color.deep, fontSize: 15 },
  cityBlock: {
    marginTop: space.xs,
    marginStart: space.sm,
    gap: space.xs,
  },
  cityLabelRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  cityLabel: { ...t.small, color: color.mute, fontSize: 13 },
  tripList: {
    gap: space.xs,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  tripRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 4 },
  tripMain: { flex: 1, gap: 2 },
  tripTitleRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  tripTitle: { ...t.body, color: color.ink, fontSize: 15, flexShrink: 1 },
  tripFeatured: {},
  tripMeta: { ...t.small, color: color.mute, fontFamily: 'Courier', fontSize: 12 },
  tripCounts: { flexDirection: 'row', gap: space.md },

  // Map deep-link button
  mapBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    marginTop: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
    borderRadius: radius.pill,
    backgroundColor: color.signal,
  },
  mapBtnText: { ...t.bodyStrong, color: color.paper, fontSize: 14 },

  // States
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: space.xxxl,
    paddingHorizontal: space.xl,
    gap: space.sm,
  },
  centerTitle: { ...t.bodyStrong, color: color.ink, marginTop: space.xs },
  centerText: { ...t.small, color: color.mute, textAlign: 'center' },
  retryBtn: {
    marginTop: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
  },
  retryText: { ...t.bodyStrong, color: color.signal, fontSize: 14 },
});
