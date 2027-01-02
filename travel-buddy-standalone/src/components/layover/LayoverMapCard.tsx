/**
 * LayoverMapCard — the layover at a glance on the Discovery map: airport
 * element plus any plan stops that carry coordinates.
 *
 * ── SPEC §13, MAP ELEMENT "AIRPORT": *always visible; return CTA anchor* ─────
 * Census L123 said neither half held, and both are closed here.
 *
 * ALWAYS VISIBLE. The card used to `return null` when the airport had no
 * coordinates, or coordinates of exactly `(0, 0)` — which is what
 * `buildFallbackProfile` writes for every airport that is not in
 * `airport_profiles` (`lat: opts.lat ?? 0`). A traveller on a fallback airport
 * therefore got no map, no airport, and no explanation. There is no map WITHOUT
 * coordinates — a pin needs somewhere to be — but the airport ELEMENT does not
 * need a map to exist, so the card now always renders it and says, in place of
 * the map, that this airport has no coordinates yet. That is §2.1's "degrade
 * visibly", not a blank.
 *
 * ── SPEC §13, THE ELEMENTS THAT HAD NO PRODUCER (census L116/L117/L119/L121/
 * L122/L125/L126) ──────────────────────────────────────────────────────────
 * Six rows, and the reason all six read `N` was the same one: the SERVER had
 * already published the answer and no client type had a field for it. The
 * certified envelope has been on `GET /overview` as `safeEnvelope` since
 * census L63, and `offlineBundle.certifiedAt` / `staleAfter` since the
 * degraded-mode pass. This card now consumes both, and CONSUMES is the exact
 * word — L115 forbids the map recalculating feasibility, so every band here
 * arrives on a prop and nothing in this file measures a distance.
 *
 *  SAFE ENVELOPE (L121, L116). Drawn to scale as its own diagram beside the
 *  map, with BOTH edges: the PROVED edge, outside which nothing fits at any
 *  speed, and the CONTRACTED planning edge left after the confidence haircut.
 *  It is a diagram and not a basemap overlay because `DiscoveryMapView` takes
 *  places and a camera and nothing else — a circle absolutely positioned over
 *  a camera this card does not control would claim a registration it does not
 *  have. It CONTRACTS: the drawn diameter is the server's metres at a fixed,
 *  printed scale, so a window eaten by a delayed inbound is a visibly smaller
 *  ring, not just a smaller number.
 *
 *  CANDIDATE PIN (L122, L117). Each stop pin takes its band from the
 *  RECOMMENDATION CONTRACT, joined on `recommendationId`. A `BLOCKED` pin is
 *  kept off the map AND listed with its reason — L117 offers "hidden or
 *  visibly blocked" and doing only the first leaves a traveller wondering
 *  where their stop went. A pin nobody banded says so rather than borrowing a
 *  neighbour's band.
 *
 *  BLOCKED AREA (L125). The reason is the server's own prose, which states the
 *  distance and the round-trip bound against the usable window. Nothing here
 *  ever renders a band as "safe": no band this tree emits certifies a fit
 *  (`impliesFit` is false for all of them), and the inward caveat says so.
 *
 *  ROUTE (L119). There is no routed provider, so no line is drawn and none is
 *  implied. What is guaranteed is the half the requirement is actually about:
 *  the route ALWAYS ends with the return leg and the return deadline, whether
 *  the plan has two stops or none, and when no return has been certified the
 *  leg is still drawn and says the deadline is missing.
 *
 *  OFFLINE STATE (L126). The last-certified instant and a stale badge once
 *  `staleAfter` has passed, both from the server's own bundle.
 *
 * RETURN CTA ANCHOR. Tapping the airport used to open the generic
 * `PlaceDetailSheet` — the same sheet a café gets, offering "add to plan" for
 * the airport the traveller must return to. It now opens the AIRPORT sheet:
 * the certified return deadline, how long is left, and the one-tap return. The
 * action is the screen's own `useSafeReturnAbort` controller, so this is a
 * second ENTRY POINT to the existing abort and not a second abort: the RETURN
 * CONTRACT it hands back is still rendered in exactly one place,
 * `LayoverSafeReturnCard`, which is what §13.4 required of any second control.
 * Stop pins are unchanged and still open `PlaceDetailSheet`.
 */
import React, { useMemo, useState } from 'react';
import { ActivityIndicator, View, Text, StyleSheet, Pressable } from 'react-native';
import { Plane } from 'lucide-react-native';
import { DiscoveryMapView } from '../discovery/DiscoveryMapView';
import type { DiscoveryPlace } from '../../services/discovery.ts';
import { PlaceDetailSheet } from '../discovery/PlaceDetailSheet.tsx';
import { brand, corner, displayText } from '../../theme/brand.ts'; import { dot } from '../../theme/tokens.ts'; import { lay, Notice, press } from './layoverKit.tsx';
import type {
  CandidateFeasibility,
  LayoverSafeEnvelope,
  PlanStop, MapBudgetChips,
  PublicAirport,
} from '../../services/layover.ts';
import { airportHourWords, fmtClock, fmtDur, inSentences, returnStateWords } from './layoverFormat.ts'; import { clockWithDay, dayAhead } from './layoverNewFlight.ts'; import { STOP_NOT_ON_OFFER, describeEnvelope, type EnvelopeGate } from './layoverEnvelopeFacts.ts'; import type { CrewmateShare } from '../../services/layoverCrewLocationContract.ts'; // census-layover L124
// §16 — the ONE staleness rule on this client, mirroring the server's own
// (`LayoverDegradedService.bundleFreshness`) including the `>=` boundary and
// the fail-closed `known: false`. A second rule here (`Date.parse(staleAfter)
// <= now`) answers FRESH for an unparseable instant, because `NaN <= now` is
// false — wrong in the direction that shows an undateable deadline as live.
import { bundleFreshness } from './layoverReturnFacts.ts'; import { LayoverMapBudgetChips, useMapBudgetSimulation } from './LayoverMapBudgetChips.tsx'; // census-layover L118

/**
 * What the airport element needs in order to BE a return CTA anchor. Every
 * field is server-certified and passed down; nothing here re-derives a return
 * state from a clock.
 */
export interface AirportReturnAnchor {
  /** The certified hard return instant, ISO. */
  hardReturnTime: string;
  /** Minutes to it — negative once it has passed. */
  minutesToHardReturn: number | null;
  /** The certified §15 state, for the sheet's headline. */
  returnState: string | null;
  /** Only an ACTIVE session can be aborted. */
  canReturn: boolean;
  /** In flight — the control must not fire twice. */
  busy: boolean;
  /** The screen's one abort. */
  onReturnNow: () => void; /** Back at the airport, or over: the words for that and for the hour, in place of those for somebody who is out. */ stateWords?: string | null; hourWords?: string | null; /** Why there is no way back to start from here. */ closedNote?: string;
}

interface Props { routedMap?: RoutedMapData | null; currentSnapshotId?: string | null;
  airport: PublicAirport;
  stops: PlanStop[];
  /** Absent only where no return has been certified yet. */
  airportReturn?: AirportReturnAnchor;
  /**
   * §8/§13 — the certified envelope geometry, straight off `GET /overview`.
   * `null`/absent for an airport with no usable coordinate, which is rendered
   * as an explicit "no envelope" state and never as an unbounded one.
   */
  envelope?: LayoverSafeEnvelope | null; /** The landside gate the envelope was published under (`overview.safeEnvelopeGate`). Closed = nothing is drawn; anything but `open` = drawn WITHOUT the word "safe". Absent (an older server) is treated as not-open. */ envelopeGate?: EnvelopeGate | null;
  /**
   * §13 L122 — the feasibility state per RECOMMENDATION id, from the
   * recommendation contract. A stop is joined to it by `recommendationId`;
   * a stop a traveller typed in themselves has no entry and is rendered as
   * unmeasured rather than as unblocked.
   */
  candidateFeasibility?: Record<string, CandidateFeasibility> | null;
  /**
   * §16/§13 L126 — the certification instants off `overview.offlineBundle`.
   * Deliberately the bundle's own field names and types, so the card can hand
   * it straight to `bundleFreshness` rather than re-shaping (and re-deciding)
   * what "stale" means.
   */
  offline?: { certifiedAt: string; staleAfter: string } | null;
  /** Injected so the stale badge is testable without a fake clock. */
  nowMs?: number; /** census-layover L118 — the time-budget chips the server offers (`overview.mapBudgetChips`) and the session a chip simulates against. Absent: no chips, and the card is what it was. */ budgetChips?: MapBudgetChips | null; sessionId?: string | null; /** census-layover L124 — §13 "Crew member: only with explicit temporary location permission". Exactly the crewmates `GET /crew/location` published to this viewer (live, explicit, scoped shares; the server applied membership, blocks and every end). Absent: no crew element, and the card is what it was. */ crewLocations?: CrewmateShare[] | null;
}

// ── The envelope diagram's scale ─────────────────────────────────────────────
//
// FIXED metres-per-pixel, not fit-to-content, and that is the whole of L121's
// "contracts as conditions worsen": at a fitted scale every envelope draws the
// same size and only the label changes, which is a picture that never moves
// while the thing it depicts halves. The scale is printed on the diagram so the
// drawing is checkable, and an envelope too large for the box is reported as
// off-scale rather than silently clamped into a lie.
const ENVELOPE_PLOT_PX = 128;
const ENVELOPE_METRES_PER_PX = 1000; // 128 px across ⇒ a 64 km radius fills the box

/**
 * The metres-per-pixel this render actually used.
 *
 * Normally the constant above — so an envelope that halves is a ring that
 * halves. An envelope too large for the box is COMPRESSED PROPORTIONALLY and
 * the new scale is printed, rather than clamped at the box edge. The first
 * draft clamped, and a 40 km proved edge and a 30 km planning edge both came
 * out at 128 px: two different distances, one drawing, with the inner edge
 * shown as far out as the outer one. The test that compares the two ring widths
 * is what found it.
 */
function envelopeMetresPerPx(radiusMetres: number): number {
  const naturalPx = (2 * radiusMetres) / ENVELOPE_METRES_PER_PX;
  if (naturalPx <= ENVELOPE_PLOT_PX) return ENVELOPE_METRES_PER_PX;
  return (2 * radiusMetres) / ENVELOPE_PLOT_PX;
}

/** Diameter in px for a radius, at the scale this render is using. */
function ringPx(metres: number, metresPerPx: number): number {
  return Math.max(3, Math.round((2 * metres) / metresPerPx));
}

function km(metres: number): string {
  return metres >= 10_000
    ? `${Math.round(metres / 1000)} km`
    : `${Math.round(metres / 100) / 10} km`;
}

/**
 * The feasibility a PIN renders, for a stop that may or may not have come from
 * a recommendation. Never measures anything: an absent entry is the explicit
 * unmeasured state, which is a different thing from an unblocked one.
 */
function pinFeasibility(
  stop: PlanStop,
  byRecId: Record<string, CandidateFeasibility> | null | undefined,
): CandidateFeasibility | null {
  if (!stop.recommendationId || !byRecId) return null;
  return byRecId[stop.recommendationId] ?? null;
}

function toPlace(partial: Partial<DiscoveryPlace> & { id: string; name: string; category: string }): DiscoveryPlace {
  return {
    type: null, description: null, distanceKm: null, lat: null, lng: null,
    tags: [], address: null, website: null, phone: null, openingHours: null,
    rating: null, isOpenNow: null,
    ...partial,
  };
}

export function LayoverMapCard(props: Props | LayoverMapCardCachedProps) { return isCachedMapProps(props) ? <LayoverMapCardCached {...props} /> : <LayoverMapCardLive {...props} />; } /* census-layover L126: the offline mode is declared at the tail */ function LayoverMapCardLive({
  airport, stops: certifiedStops, airportReturn, envelope, envelopeGate, candidateFeasibility, offline, nowMs, budgetChips, sessionId, crewLocations, routedMap, currentSnapshotId,
}: Props) {
  'use no memo'; const hasAirportCoords =
    airport.lat != null && airport.lng != null && !(airport.lat === 0 && airport.lng === 0);
  const airportPlaceId = `airport-${airport.iataCode}`;

  // Place detail sheet — opened when the user taps a STOP pin.
  const [selectedPlace, setSelectedPlace] = useState<DiscoveryPlace | null>(null);
  const [placeSheetVisible, setPlaceSheetVisible] = useState(false);
  // The airport sheet — opened when the user taps the airport, wherever it is.
  const [airportSheetOpen, setAirportSheetOpen] = useState(false); const budgetSim = useMapBudgetSimulation(sessionId, budgetChips, certifiedStops); const stops = budgetSim.stops ?? certifiedStops; // census-layover L118: under an active chip every part of this card draws the SERVER's simulated stops, as sent

  const handleSelectPlace = (place: DiscoveryPlace) => {
    // The airport is not a place you add to a plan; it is the place you have to
    // be. Routing its tap to the generic sheet is the L123 defect.
    if (place.id === airportPlaceId) { setAirportSheetOpen(true); return; } if (place.id.startsWith('crew-')) return; // L124: a crewmate is a person, not a place to add to a plan
    setSelectedPlace(place);
    setPlaceSheetVisible(true);
  };

  // §13 L117 — the partition, done ONCE so the map, the blocked list and the
  // route strip cannot disagree about which stop is which. `blocked` is the
  // band the server proved; everything else stands.
  const banded = useMemo(
    () => stops.map((s) => ({ stop: s, feasibility: routedMap !== undefined && routedMapState(routedMap, currentSnapshotId, nowMs ?? Date.now()) !== 'current' ? null : pinFeasibility(s, candidateFeasibility), routing: budgetSim.activeBudget === null && routedMapState(routedMap, currentSnapshotId, nowMs ?? Date.now()) === 'current' ? routedMap?.cards.find(c => c.id === s.recommendationId)?.routing : null })),
    [stops, candidateFeasibility, routedMap, budgetSim.activeBudget, currentSnapshotId, nowMs],
  );
  const blockedStops = useMemo(
    () => banded.filter((b) => b.routing?.band === 'BLOCKED' || b.feasibility?.band === 'BLOCKED' || b.stop.mapBand?.band === 'BLOCKED'), // census L67: the server's §13 map band can block too
    [banded],
  );
  const blockedIds = useMemo(
    () => new Set(blockedStops.map((b) => b.stop.id)),
    [blockedStops],
  );

  const places = useMemo(() => {
    const list: DiscoveryPlace[] = [];
    if (hasAirportCoords) {
      list.push(toPlace({
        id: airportPlaceId,
        name: `${airport.iataCode}, ${airport.name}`,
        category: 'transport',
        lat: airport.lat, lng: airport.lng,
        address: airport.city,
      }));
    }
    for (const s of stops) {
      // A pin the certified envelope proved unreachable is NOT drawn. It is not
      // silently dropped either — it is listed below with the server's reason.
      if (blockedIds.has(s.id)) continue;
      if (s.lat != null && s.lng != null && !s.insideAirport) {
        list.push(toPlace({
          id: `stop-${s.id}`,
          name: s.title,
          category: 'activity',
          lat: s.lat, lng: s.lng,
          address: s.locationLabel,
        }));
      }
    }
    for (const c of crewLocations ?? []) { const at = c.precision === 'exact' ? c.position : c.precision === 'venue' ? c.ring?.center ?? null : null; if (at) list.push(toPlace({ id: `crew-${c.userId}`, name: `${crewWho(c)} (crew)`, category: 'social', lat: at.lat, lng: at.lng, address: c.label })); } return list; // L124: exact at its point, venue at its cell centre, area never
  }, [airport, stops, hasAirportCoords, airportPlaceId, blockedIds, crewLocations]);

  // The scale THIS render draws at. Derived from the proved edge so both rings
  // share one scale and their ratio is the certified one.
  const envelopeScale = envelope ? envelopeMetresPerPx(envelope.radiusMetres) : ENVELOPE_METRES_PER_PX; const env = describeEnvelope(!!envelope, envelopeGate); // what the envelope may be CALLED, and whether it may be drawn — decided in layoverEnvelopeFacts.ts, not here
  // §16 L126 — asked, never derived here. `known: false` (an instant that does
  // not parse) comes back STALE, which is the fail-closed answer.
  const freshness = offline ? bundleFreshness(offline, nowMs ?? Date.now()) : null;

  const returnHour = airportReturn ? clockWithDay(fmtClock(airportReturn.hardReturnTime, airport.timezone), dayAhead(airportReturn.hardReturnTime, airport.timezone, nowMs ?? Date.now())) : ''; const returnLabel = airportReturn
    ? (airportReturn.minutesToHardReturn != null && airportReturn.minutesToHardReturn > 0
        ? `${fmtDur(airportReturn.minutesToHardReturn)} left`
        : airportReturn.minutesToHardReturn != null
          ? `${fmtDur(Math.abs(airportReturn.minutesToHardReturn))} past your return time`
          : null)
    : null;

  return (
    <View style={styles.card} testID="layover-map-card">
      <Text accessibilityRole="header" style={lay.chapter}>
        {airport.city && airport.city !== 'Unknown' ? `Around ${airport.city}` : `Around ${airport.iataCode}`}
      </Text>

      {hasAirportCoords ? (
        <View style={styles.mapWrap}>
          <DiscoveryMapView
            places={places}
            onSelectPlace={handleSelectPlace}
            fallbackLat={airport.lat}
            fallbackLng={airport.lng}
            fallbackZoom={11}
          ><LayoverRoutedMapLayer data={routedMap} currentSnapshotId={currentSnapshotId} nowMs={nowMs ?? Date.now()} budgetActive={budgetSim.activeBudget !== null} /></DiscoveryMapView>
        </View>
      ) : (
        <View style={styles.noMap} testID="layover-map-no-coordinates">
          <Text style={lay.body}>
            We don't know the exact place of {airport.iataCode} yet, so there is no map to draw.
            Your airport and your return time are below.
          </Text>
        </View>
      )}

      <LayoverGoogleRouteMap data={routedMap} currentSnapshotId={currentSnapshotId} selectedIds={stops.flatMap(s => s.recommendationId ? [s.recommendationId] : [])} airport={airport} nowMs={nowMs ?? Date.now()} budgetActive={budgetSim.activeBudget !== null} /><LayoverAirportLayout geometry={airport.topologyGeometry} nowMs={nowMs ?? Date.now()} />{/* The airport element. ALWAYS rendered — with a map it is also a pin, and
          without one this row is the whole of it. Either way it is the tap
          target the return CTA is anchored on. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${airport.iataCode}, return options`} accessibilityValue={spokenValue([airport.name, airportReturn && (airportReturn.hourWords ?? `Be back by ${returnHour}${returnLabel ? `, ${returnLabel}` : ''}`)].filter(Boolean).join(', '))}
        testID="layover-map-airport"
        style={press(styles.airportRow)}
        onPress={() => setAirportSheetOpen(true)}
      >
        <Plane size={26} strokeWidth={2.2} color={brand.ink} />
        <View style={styles.words}>
          <Text style={lay.lead} numberOfLines={2}>
            {airport.iataCode}, {airport.name}
          </Text>
          {airportReturn ? (
            <Text style={styles.airportSub} testID="layover-map-airport-deadline">
              {airportReturn.hourWords ?? <>Be back by {returnHour}
              {returnLabel ? ` · ${returnLabel}` : ''}</>}
            </Text>
          ) : null}
        </View>
      </Pressable>

      {/* ── §13 SAFE ENVELOPE (L121, L116) ───────────────────────────────
          Two edges, drawn to a printed scale. The server certified both; this
          card only sizes them. */}
      {routedMap !== undefined ? <LayoverRoutedMapPanel data={routedMap} currentSnapshotId={currentSnapshotId} selectedRecommendationIds={stops.flatMap(s => s.recommendationId ? [s.recommendationId] : [])} timezone={airport.timezone} nowMs={nowMs ?? Date.now()} budgetActive={budgetSim.activeBudget !== null} /> : envelope && env.draw ? (
        <View style={styles.envelope} testID="layover-map-safe-envelope">
          <Text style={styles.sheetLabel} testID={`layover-map-envelope-label-${env.tone}`}>{env.label}</Text>{env.note ? <Text style={styles.envelopeCaveat} testID="layover-map-envelope-not-a-clearance">{env.note}{env.reasons.map((r) => ` ${inSentences(r.sentence).replace(/\.?$/, '.')}`).join('')}</Text> : null}
          <View style={styles.envelopeRow}>
            <View style={styles.envelopePlot}>
              <View
                testID="layover-map-envelope-proved-ring"
                style={[
                  styles.ringProved,
                  {
                    width: ringPx(envelope.radiusMetres, envelopeScale),
                    height: ringPx(envelope.radiusMetres, envelopeScale),
                    borderRadius: ringPx(envelope.radiusMetres, envelopeScale) / 2,
                  },
                ]}
              />
              <View
                testID="layover-map-envelope-planned-ring"
                style={[
                  styles.ringPlanned,
                  {
                    width: ringPx(envelope.plannedRadiusMetres, envelopeScale),
                    height: ringPx(envelope.plannedRadiusMetres, envelopeScale),
                    borderRadius: ringPx(envelope.plannedRadiusMetres, envelopeScale) / 2,
                  },
                ]}
              />
              <View style={styles.ringCentre} />
            </View>
            <View style={styles.envelopeWords}>
              <Text style={styles.envelopeProved} testID="layover-map-envelope-proved-label">
                {'Out of reach beyond '}{km(envelope.radiusMetres)}
              </Text>
              <Text style={styles.envelopeSub}>
                Past it, {envelope.maxOneWayMinutes * 2} min there and back is already more than the{' '}
                {envelope.usableMinutes} min you have, at any speed.
              </Text>
              <Text style={styles.envelopePlanned} testID="layover-map-envelope-planned-label">
                {'We plan inside '}{km(envelope.plannedRadiusMetres)}
              </Text>
              <Text style={styles.envelopeSub}>
                {envelope.uncertaintyBudgetMinutes} min of the {envelope.usableMinutes} are kept in reserve.
                {envelope.confidence ? ` How sure Rumazi is of these times: ${envelope.confidence.toLowerCase()}.` : ''}
              </Text>
            </View>
          </View>
          <Text style={styles.envelopeScale} testID="layover-map-envelope-scale">
            Drawn to scale: the outer ring is {km(envelope.radiusMetres * 2)} across
            {envelopeScale !== ENVELOPE_METRES_PER_PX ? ', made smaller to fit' : ''}.
          </Text>
          {/* L125 / L122 — the inward edge is NOT a certification, and saying so
              is the difference between a map and a promise. */}
          <Text style={styles.envelopeCaveat} testID="layover-map-envelope-inward-caveat">
            Inside the ring is not a guarantee. Nobody has measured a route here, so
            this shows where you certainly cannot get back from, not where you certainly can.
          </Text>
          {offline?.certifiedAt ? (
            <Text style={styles.envelopeSub} testID="layover-map-envelope-certified-at">
              {freshness?.known
                ? `Last confirmed at ${fmtClock(offline.certifiedAt, airport.timezone)}`
                : 'We do not know when this was last confirmed'}
            </Text>
          ) : null}
          {freshness?.stale ? (
            <Notice alarm testID="layover-map-envelope-stale">
              {freshness.known
                ? `OUT OF DATE: last confirmed ${freshness.ageMinutes} min ago. This is the last area we could work out, not a current one.`
                : 'AGE UNKNOWN: we cannot tell how old this area is, so do not take it as a current one.'}
            </Notice>
          ) : null}
        </View>
      ) : (
        <View style={styles.envelope} testID={env.tone === 'withheld' ? 'layover-map-envelope-withheld' : 'layover-map-envelope-unavailable'}>
          <Text style={styles.envelopeSub}>
            {/* Two different absences: the gate is closed, or there is no coordinate to cut one from. */}
            {env.withheldText ?? 'How far you can go is not confirmed for this layover, so nothing on this map is marked reachable or blocked.'}
          </Text>
        </View>
      )}
      <LayoverMapBudgetChips sim={budgetSim} />{/* census-layover L118 — §13 time-budget chips: each press is a server simulation, never a local filter */}
      {/* ── §13 CANDIDATE PIN BANDS (L122) and BLOCKED AREAS (L117, L125) ── */}
      {banded.length > 0 ? (
        <View style={styles.bands}>
          {banded.map(({ stop: st, feasibility, routing }) => {
            const isBlocked = routing?.band === 'BLOCKED' || feasibility?.band === 'BLOCKED' || st.mapBand?.band === 'BLOCKED'; const mb = routing ? { band: routing.band, reason: routing.reason ?? (routing.absence ? 'Route could not be measured right now.' : '') } : (routedMap === undefined || budgetSim.activeBudget !== null) && st.mapBand?.band ? st.mapBand : null; // census L67: the routed server contract supplies the band without requiring legacy 3633
            return (
              <View
                key={st.id}
                testID={isBlocked ? `layover-map-blocked-${st.id}` : `layover-map-pin-band-${st.id}`}
                style={[styles.bandRow, isBlocked && styles.bandRowBlocked]}
              >
                <Text style={lay.lead} numberOfLines={2}>{st.title}</Text>{mb ? <Text testID={`layover-map-band-${mb.band}-${st.id}`} style={[styles.bandLabel, mb.band === 'SAFE' ? styles.bandSafe : mb.band === 'TIGHT' ? styles.bandTight : styles.bandBlocked]}>{mb.band}</Text> : null}
                <Text style={lay.body}>
                  {mb ? mb.reason : env.tone === 'withheld' && !isBlocked && !st.insideAirport ? STOP_NOT_ON_OFFER : isBlocked
                    ? (feasibility?.reason
                        ?? 'This is farther than your time reaches, so it is not on the map.')
                    : feasibility?.withinPlannedEdge === false
                      ? (feasibility.plannedEdgeReason
                          ?? 'Farther than we would plan, as sure as we are of these times.')
                      : feasibility?.certified
                        ? `At least ${feasibility.lowerBoundOneWayMin} min each way. Inside the edge we plan on, which is not a promise it fits.`
                        : (feasibility?.reason
                            ?? 'We have not checked whether your time reaches this stop.')}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* ── §13 PRIMARY ROUTE (L119) ────────────────────────────────────────
          No line is drawn — there is no routed provider and inventing one is
          census L293's defect. What the requirement is actually about is the
          LAST leg, and it is unconditional: the return is always in the route
          and always carries the deadline. */}
      <View style={styles.route} testID="layover-map-route">
        <Text style={lay.title}>Your route</Text>
        {stops
          .filter((st) => !st.insideAirport)
          .map((st, i) => (
            <Text key={st.id} style={styles.routeLeg} testID={`layover-map-route-leg-${st.id}`}>
              {i + 1}. {st.title}
              {blockedIds.has(st.id) ? ': blocked, not on the map' : ''}
            </Text>
          ))}
        <View style={styles.routeReturn} testID="layover-map-route-return-leg">
          <Plane size={22} strokeWidth={2.3} color={brand.ink} style={styles.planeMark} />
          {airportReturn ? (
            <Text style={styles.routeReturnText} testID="layover-map-route-return-deadline">
              {airportReturn.hourWords ?? <>Back at {airport.iataCode} by {returnHour}
              {returnLabel ? ` · ${returnLabel}` : ''}</>}
            </Text>
          ) : (
            <Text style={styles.routeReturnText} testID="layover-map-route-return-uncertified">
              Back at {airport.iataCode}: no return time is confirmed yet.
            </Text>
          )}
        </View>
      </View>

      <Text style={styles.note}>Airport and any plan stops with a location.</Text>{crewLocations && crewLocations.length > 0 ? (<View style={styles.crewList} testID="layover-map-crew"><Text style={lay.title}>Crew on the map</Text>{crewLocations.map((c) => (<Text key={c.userId} testID={`layover-map-crew-${c.userId}`} style={styles.crewRow}>{crewWho(c)} · {c.label} · {c.precision === 'exact' ? 'exact' : c.precision === 'venue' ? `within ${c.ring?.radiusMeters ?? 150} m` : 'area only, no pin'} · until {fmtClock(c.endsAt, airport.timezone)}</Text>))}<Text style={styles.note}>Only crewmates who chose to share, until their share ends.</Text></View>) : null}{/* census-layover L124 */}

      {/* The airport sheet — the return CTA, anchored on the airport element. */}
      {airportSheetOpen ? (
        <View style={styles.airportSheet} testID="layover-map-airport-sheet">
          <Text style={styles.sheetState}>
            {airportReturn?.stateWords ? airportReturn.stateWords : airportReturn?.returnState
              ? returnStateWords(airportReturn.returnState)
              : 'Your return'}
          </Text>
          {airportReturn ? (
            <>
              <Text style={airportReturn.hourWords ? styles.sheetSub : styles.sheetTime} testID="layover-map-airport-sheet-time">
                {airportReturn.hourWords ?? returnHour}
              </Text>
              {returnLabel ? <Text style={styles.sheetSub}>{returnLabel}</Text> : null}
              {airportReturn.canReturn ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Return to airport now"
                  accessibilityState={{ disabled: airportReturn.busy, busy: airportReturn.busy }}
                  testID="layover-map-airport-return-btn"
                  style={press(lay.main, airportReturn.busy && lay.off)}
                  onPress={airportReturn.onReturnNow}
                  disabled={airportReturn.busy}
                >
                  {airportReturn.busy
                    ? <ActivityIndicator size="small" color={brand.ink} />
                    : <Text style={lay.mainText}>Return to airport now</Text>}
                </Pressable>
              ) : (
                <Text style={styles.sheetSub} testID="layover-map-airport-inactive">
                  {airportReturn.closedNote ?? 'This layover is no longer active. There is nothing left to cancel.'}
                </Text>
              )}
              {airportReturn.canReturn ? <Text style={styles.sheetFoot}>
                Cancelling shows what it changes in the Safe Return card above.
              </Text> : null}
            </>
          ) : (
            <Text style={styles.sheetSub} testID="layover-map-airport-no-deadline">
              No return time is confirmed for this layover yet.
            </Text>
          )}
          <Pressable accessibilityRole="button"
            testID="layover-map-airport-sheet-close"
            style={press(lay.button, styles.sheetClose)}
            onPress={() => setAirportSheetOpen(false)}
          >
            <Text style={lay.buttonText}>Close</Text>
          </Pressable>
        </View>
      ) : null}

      {/* Place detail sheet, shown when a STOP pin is tapped. A stop belongs to this layover and is no place of the app's
          list: its id can be neither bookmarked nor put into a trip, and it is in the plan already. */}
      <PlaceDetailSheet
        place={selectedPlace}
        visible={placeSheetVisible}
        onClose={() => setPlaceSheetVisible(false)}
        saveId={null}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card:    { gap: 12 },
  words:   { flex: 1, minWidth: 0, gap: 3 },
  mapWrap: { height: 290, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  noMap:   lay.panel,
  // The airport is the one place on this map that has a deadline: a button of its own, on the pale orange.
  airportRow: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: brand.tint, borderRadius: corner.card, paddingHorizontal: 18, paddingVertical: 16, minHeight: 64 },
  airportSub:  { ...lay.body, fontVariant: ['tabular-nums'] },
  airportSheet: { ...lay.ink, gap: 12 },
  sheetState: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.onInk },
  sheetLabel: { ...lay.title, flex: undefined },
  sheetTime:  { ...displayText(60), color: brand.paper, fontVariant: ['tabular-nums'] },
  sheetSub:   { ...lay.lead, color: brand.paper },
  sheetFoot:  { ...lay.quiet, color: brand.onInk },
  sheetClose: { backgroundColor: brand.inkLine },
  note:    lay.quiet, crewList: { ...lay.panel, gap: 7 }, crewRow: { ...lay.body, fontVariant: ['tabular-nums'] }, /* census-layover L124 */
  envelope: { ...lay.panel, gap: 11 },
  envelopeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 16 },
  envelopeWords: { flexGrow: 1, flexShrink: 1, flexBasis: 170, gap: 5 },
  envelopePlot: { width: ENVELOPE_PLOT_PX, height: ENVELOPE_PLOT_PX, alignItems: 'center', justifyContent: 'center' },
  ringProved:  { position: 'absolute', borderWidth: 1.5, borderColor: brand.ink, borderStyle: 'dashed' },
  ringPlanned: { position: 'absolute', borderWidth: 2.5, borderColor: brand.orange, backgroundColor: 'rgba(255,77,46,0.12)' },
  ringCentre:  { width: dot.s7, height: dot.s7, borderRadius: 4, backgroundColor: brand.ink },
  envelopeProved:  lay.lead,
  envelopePlanned: lay.lead,
  envelopeSub:     lay.quiet,
  envelopeScale:   lay.quiet,
  envelopeCaveat:  lay.body,
  bands:      { gap: 10 },
  bandRow:    { ...lay.panel, padding: 18, gap: 7 },
  bandRowBlocked: { backgroundColor: brand.tint },
  /* census L67: the band is a chip in ink words. The full orange is for what is blocked only, so that nothing looks safer than it is. */
  bandLabel: { fontSize: 14, lineHeight: 18, fontWeight: '800', letterSpacing: -0.2, color: brand.ink, alignSelf: 'flex-start', paddingHorizontal: 11, paddingVertical: 5, borderRadius: 14, overflow: 'hidden' },
  bandSafe: { backgroundColor: brand.paper }, bandTight: { backgroundColor: '#FFD3C6' }, bandBlocked: { backgroundColor: brand.orange },
  route:      { ...lay.panel, gap: 9 },
  routeLeg:   lay.body,
  // The last leg is always the way back: orange, like the last row of the plan.
  routeReturn: { flexDirection: 'row', alignItems: 'flex-start', gap: 11, marginTop: 6, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 14, backgroundColor: brand.orange },
  planeMark: { marginTop: 1, flexShrink: 0 },
  routeReturnText: { ...lay.lead, flex: 1, fontVariant: ['tabular-nums'] },
});

/** census-layover L124 — how a crewmate is named on the map: their shown name, else their handle. */
function crewWho(c: CrewmateShare): string {
  return c.name ?? (c.handle ? `@${c.handle}` : 'A crewmate');
}

// ── census-layover L126 — §13 "Offline state: show last-certified envelope timestamp + stale badge" ──
// The map card's OFFLINE mode, appended at the TAIL so no cited line above moves (ESM hoists the import).
//
// When `GET /overview` cannot be read, the screen hands this card the plan `lib/layoverPlanCache` stored
// on the last good read, and the card draws the MAP from it: the airport on the basemap, the certified
// envelope's two edges to the same printed scale as the live card, the route with its return leg — and,
// on every render, the instant it was certified and the stale badge, decided by the ONE staleness rule
// (`bundleFreshness`) on the cache's verbatim `certifiedAt` / `staleAfter`. It is never drawn as live:
// an OFFLINE badge heads the card whatever the age, the rings are dimmed, nothing is tappable into an
// action that needs the network, and the envelope is never called "safe" (the landside gate it was
// published under is not part of the cached plan, so the card cannot know it was open).
//
// What the cached plan does not carry, and so is not drawn: stop coordinates (no stop pins offline),
// stop ids (no per-pin bands), the gate's status and cautions, and the confidence haircut's minutes.
import type { CachedLayoverPlan } from '../../lib/layoverPlanCache.ts'; import { LayoverRoutedMapPanel } from './LayoverRoutedMapPanel.tsx'; import { routedMapState, type RoutedMapData } from '../../lib/layoverRoutedMap.ts'; import { LayoverRoutedMapLayer } from './LayoverRoutedMapLayer.tsx'; import { LayoverAirportLayout } from './LayoverAirportLayout.tsx'; import { LayoverGoogleRouteMap } from './LayoverGoogleRouteMap'; import { spokenValue } from '../../lib/spokenValue.ts';

export interface LayoverMapCardCachedProps {
  /** The record `readCachedPlan` returned. Its instants are the server's, verbatim. */
  cached: CachedLayoverPlan;
  /** The last certified return time from the deadline cache (`readCachedDeadline`), when there is one. */
  cachedReturn?: { hardReturnTime: string; hardReturnLocal: string | null } | null;
  /** Injected so the stale badge is testable without a fake clock. */
  nowMs: number;
}

function isCachedMapProps(p: Props | LayoverMapCardCachedProps): p is LayoverMapCardCachedProps {
  return 'cached' in p && !!(p as LayoverMapCardCachedProps).cached;
}

function LayoverMapCardCached({ cached, cachedReturn, nowMs }: LayoverMapCardCachedProps) {
  const a = cached.airport;
  const lat = a.lat; const lng = a.lng;
  const hasCoords = lat != null && lng != null && !(lat === 0 && lng === 0);
  // §16 — asked, never derived here: the same rule, the same fail-closed `known: false`.
  const freshness = bundleFreshness(cached, nowMs);
  const places = hasCoords
    ? [toPlace({ id: `airport-${a.iataCode}`, name: `${a.iataCode}, ${a.name}`, category: 'transport', lat, lng, address: a.city || null })]
    : [];
  const env = cached.envelope && cached.envelope.radiusMetres > 0 ? cached.envelope : null;
  const scale = env ? envelopeMetresPerPx(env.radiusMetres) : ENVELOPE_METRES_PER_PX;
  const outside = cached.stops.filter((s) => !s.insideAirport);

  return (
    <View style={styles.card} testID="layover-map-card-offline">
      <Text accessibilityRole="header" style={lay.chapter}>{a.city ? `Around ${a.city}` : `Around ${a.iataCode}`}</Text>
      <Notice alarm testID="layover-map-offline-badge">
        OFFLINE: a copy saved on this phone, not a live map. Nothing on it has been checked again since it was confirmed.
      </Notice>

      {hasCoords ? (
        <View style={styles.mapWrap}>
          <DiscoveryMapView places={places} onSelectPlace={() => undefined} fallbackLat={lat} fallbackLng={lng} fallbackZoom={11}><LayoverRoutedMapLayer data={cached.routedMap} nowMs={nowMs} /></DiscoveryMapView>
        </View>
      ) : (
        <View style={styles.noMap} testID="layover-map-no-coordinates">
          <Text style={lay.body}>The exact place of {a.iataCode} was not saved, so there is no map to draw.</Text>
        </View>
      )}

      <LayoverAirportLayout geometry={a.topologyGeometry} nowMs={nowMs} offline /><View style={styles.envelope} testID="layover-map-offline-envelope">
        <Text style={styles.sheetLabel}>How far your time reached, saved copy</Text>
        {cached.routedMap || cached.abortReturnRoute ? <LayoverRoutedMapPanel data={cached.routedMap ?? null} selectedRecommendationIds={cached.routedMap?.cards.map(c => c.id)} timezone={a.timezone} nowMs={nowMs} offline abortRoute={cached.abortReturnRoute} /> : env ? (
          <>
            <View style={styles.envelopeRow}>
              <View style={[styles.envelopePlot, { opacity: 0.6 }]}>
                <View testID="layover-map-offline-proved-ring" style={[styles.ringProved, { width: ringPx(env.radiusMetres, scale), height: ringPx(env.radiusMetres, scale), borderRadius: ringPx(env.radiusMetres, scale) / 2 }]} />
                <View testID="layover-map-offline-planned-ring" style={[styles.ringPlanned, { width: ringPx(env.plannedRadiusMetres, scale), height: ringPx(env.plannedRadiusMetres, scale), borderRadius: ringPx(env.plannedRadiusMetres, scale) / 2 }]} />
                <View style={styles.ringCentre} />
              </View>
              <View style={styles.envelopeWords}>
                <Text style={styles.envelopeProved}>{'Out of reach beyond '}{km(env.radiusMetres)}</Text>
                <Text style={styles.envelopeSub}>
                  Past it, {env.maxOneWayMinutes * 2} min there and back was already more than the {env.usableMinutes} min you had, at any speed.
                </Text>
                <Text style={styles.envelopeProved}>{'We plan inside '}{km(env.plannedRadiusMetres)}</Text>
              </View>
            </View>
            <Text style={styles.envelopeSub}>
              Drawn to scale: the outer ring is {km(env.radiusMetres * 2)} across{scale !== ENVELOPE_METRES_PER_PX ? ', made smaller to fit' : ''}.
            </Text>
            <Text style={styles.envelopeCaveat} testID="layover-map-offline-not-a-clearance">
              This is not a yes to leaving, and not a current answer: inside the rings is not a guarantee, and whether leaving the
              airport was open is not saved on this phone.
            </Text>
          </>
        ) : (
          <Text style={styles.envelopeSub} testID="layover-map-offline-no-envelope">
            How far you can go was not saved with this plan, so nothing on this map is marked reachable.
          </Text>
        )}
        <Text style={styles.envelopeSub} testID="layover-map-offline-certified-at">
          {freshness.known ? `Last confirmed at ${fmtClock(cached.certifiedAt, a.timezone)}` : 'We do not know when this was last confirmed'}
        </Text>
        {freshness.stale ? (
          <Notice alarm testID="layover-map-offline-stale">
            {freshness.known
              ? `OUT OF DATE: last confirmed ${freshness.ageMinutes} min ago. This is the last area we could work out, not a current one.`
              : 'AGE UNKNOWN: we cannot tell how old this area is, so do not take it as a current one.'}
          </Notice>
        ) : null}
      </View>

      <View style={styles.route} testID="layover-map-offline-route">
        <Text style={styles.sheetLabel}>Your last confirmed route</Text>
        {outside.map((s, i) => (
          <Text key={`${s.title}-${i}`} style={styles.routeLeg} testID="layover-map-offline-route-leg">
            {i + 1}. {s.title}
          </Text>
        ))}
        <View style={styles.routeReturn} testID="layover-map-offline-return-leg">
          <Plane size={22} strokeWidth={2.3} color={brand.ink} style={styles.planeMark} />
          <Text style={styles.routeReturnText} testID={cachedReturn ? 'layover-map-offline-return-deadline' : 'layover-map-offline-return-unsaved'}>
            {cachedReturn
              ? `Back at ${a.iataCode} by ${cachedReturn.hardReturnLocal ? airportHourWords(cachedReturn.hardReturnLocal) : fmtClock(cachedReturn.hardReturnTime, a.timezone)}, last confirmed, not current`
              : `Back at ${a.iataCode}: no return time was saved on this phone.`}
          </Text>
        </View>
      </View>
    </View>
  );
}
