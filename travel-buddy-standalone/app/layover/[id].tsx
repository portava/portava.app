/**
 * Layover dashboard — the live command center for an active layover.
 *
 * On ink: the time that is left and whether one can leave. Then the plan, the
 * way back, the exploration block (ideas → map → people), Compass, the airport,
 * the flight, and how all of it was worked out. The dock keeps the deadline.
 *
 * ── THE LAYOUT IS THE CERTIFIED POSTURE, NOT A LOCAL GUESS ───────────────────
 * Two fields of `overview.safeReturn` decide the shape of this screen, and both
 * are derived server-side from the certified record by `safeReturnPosture`
 * (`artifacts/api-server/src/services/airport/LayoverSafeReturnService.ts:102#export function safeReturnPosture`).
 * Nothing here re-derives a return state from a clock:
 *
 *   returnRoutePrimary     → the abort card is hoisted above the hero (§15)
 *   explorationCollapsed   → the exploration block collapses to a notice (§13)
 *
 * Collapsed is not hidden. "Show them anyway" is one press and the traveller
 * keeps the whole city; what the posture buys is that the default answer at
 * RETURN_NOW is the airport, not a restaurant.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking,
  View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator,
  RefreshControl, AppState, Platform,
} from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Bell, BellRing, Navigation, Plane, Send } from 'lucide-react-native'; import { openDirectionsTo } from '../../src/lib/maps'; // census-layover L120 — directions by the OS maps app
import { avatar } from '../../src/theme/tokens'; import { brand, corner, displayText, voice } from '../../src/theme/brand.ts'; import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx'; import { Chapter, GUTTER, lay, press } from '../../src/components/layover/layoverKit.tsx';
import { ConfirmSheet } from '../../src/components/ui/ConfirmSheet';
import {
  addStopFromRecommendation,
  endLayoverSession, createMemoryFromLayover, type LayoverLandsideSuppression,
  getLayoverBuddies,
  getLayoverOverview,
  getLayoverPresence,
  getRecommendations,
  sendLayoverTelegraph,
  setReturnDeadline,
  setShareCityStatus,
  type LayoverBuddiesAnswer,
  type LayoverOverview,
  type LayoverRecommendation,
  type LayoverOverviewFailure,
  type LayoverPresenceAnswer,
  type StopsResponse,
} from '../../src/services/layover';
import {
  cancelScheduledNotification,
  notificationPromptWouldAppear,
  scheduleLocalNotificationAt,
} from '../../src/lib/safeNotifications';
import { AirportEssentialsCard } from '../../src/components/layover/AirportEssentialsCard';
import { AirportConditionsCard } from '../../src/components/layover/AirportConditionsCard';
import { LayoverHero } from '../../src/components/layover/LayoverHero';
import { CanILeaveCard } from '../../src/components/layover/CanILeaveCard'; import { LayoverConstraintsCard } from '../../src/components/layover/LayoverConstraintsCard';
import { LayoverPlanSection } from '../../src/components/layover/LayoverPlanSection'; import { LayoverExperiencePlanCard } from '../../src/components/layover/LayoverExperiencePlanCard.tsx';
import { LayoverRecsSection } from '../../src/components/layover/LayoverRecsSection';
import { LayoverMapCard } from '../../src/components/layover/LayoverMapCard';
import { LayoverPeopleSection } from '../../src/components/layover/LayoverPeopleSection';
import { LayoverCrewSection } from '../../src/components/layover/LayoverCrewSection'; import { LayoverCrewLocationCard } from '../../src/components/layover/LayoverCrewLocationCard'; import type { CrewLocationRead } from '../../src/services/layoverCrewLocation'; // census-layover L132/L124 (on this line so no line below moves)
import { LayoverDiscoveryCard } from '../../src/components/layover/LayoverDiscoveryCard';
import { LayoverSafeReturnCard } from '../../src/components/layover/LayoverSafeReturnCard'; import { LayoverPinnedTerminalCard } from '../../src/components/layover/LayoverPinnedTerminalCard'; // L143/L120 (LAYOVER 165 B2-CURATE)
import { LayoverEndSheet } from '../../src/components/layover/LayoverEndSheet'; import { endLayoverToast } from '../../src/components/layover/layoverEndToast';
import { useSafeReturnAbort } from '../../src/components/layover/useSafeReturnAbort';
import { LayoverCompassCard } from '../../src/components/layover/LayoverCompassCard';
import { LayoverFlightChangeCard } from '../../src/components/layover/LayoverFlightChangeCard';
import { airportHourWords, fmtClock, inOnePiece } from '../../src/components/layover/layoverFormat'; import { dayTime } from '../../src/lib/dateTime/dayTime.ts'; import { cancelReturnAlerts, describeReturnAlerts, phoneCannotWarn, remindMeAlertId, setReturnAlertsBy, type ReturnAlertStatus } from '../../src/components/layover/layoverReturnAlerts'; import { getRegisteredDeviceId } from '../../src/services/pushTokenService.ts'; // census L41/L18/L99/L272 — the lead's 2026-10-06 delivery ruling (on this line so no line below moves)
import {
  cacheCertifiedDeadline,
  cachedDeadlineAsBundle,
  readCachedDeadline,
  type CachedCertifiedDeadline,
} from '../../src/components/layover/layoverDeadlineCache';
import { canClosePlan, cardHasDirections, countsToReturn, departureName, describeDeadline, dockButtons, endedWords, leaveQuestion, minutesUntil, momentWords, nothingToCancel, postureDue, pressAnswer, reportedBack, returnHourAside, returnHourName, returnMoment } from '../../src/components/layover/layoverReturnFacts';
import { LayoverOfflinePlanCard } from '../../src/components/layover/LayoverOfflinePlanCard';
import { layoverSensingCadence } from '../../src/lib/layoverSensingCadence'; import { LayoverCrewPlanCard } from '../../src/components/layover/LayoverCrewPlanCard'; import { LayoverMutualDiscoveryCard } from '../../src/components/layover/LayoverMutualDiscoveryCard'; import { LayoverLiveReturnCard } from '../../src/components/layover/LayoverLiveReturnCard'; /* LAYOVER 165 lane B2-CREW: census L134/L135, L130, L157 — on this line so no line below moves */
import { localReplan } from '../../src/components/layover/layoverLocalReplan';
import {
  cacheCertifiedPlan,
  readCachedPlan,
  type CachedLayoverPlan,
} from '../../src/lib/layoverPlanCache';
import { KeyboardSafeView } from '../../src/components/ui/KeyboardSafeView'; import { DarkTop } from '../../src/components/ui/DarkPage.tsx'; import { errorCopy } from '../../src/lib/errorCopy.ts';

/**
 * The ONE sentence on this screen that is not the server's, and the one case
 * where there cannot be a server sentence: the device never reached a server.
 * It matches `getLayoverOverview`'s own copy of it verbatim, so the two routes
 * into this state — the service reporting `unreachable`, and this screen's own
 * catch — read identically to a traveller.
 */
const UNREACHABLE_COPY = "We couldn't reach Rumazi. Check your connection and try again.";

export default function LayoverDashboardScreen() { return <ViewerLayover key={useAccountKey()} />; } function ViewerLayover() { // one person's layover: only another account or signing out starts it again, never a token, a block or a lost connection
  const { id, constraints: constraintsAtStart } = useLocalSearchParams<{ id: string; constraints?: string }>(); // `constraints`: what the start sheet learned about the answers it sent (`not_stored` | `unsaved`) — see LayoverModeSheet
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [overview, setOverview] = useState<LayoverOverview | null>(null);
  const [recs, setRecs] = useState<LayoverRecommendation[]>([]); const [routedMap, setRoutedMap] = useState<RoutedMapData | null>(null);
  const [loading, setLoading] = useState(true);
  const [recsLoading, setRecsLoading] = useState(true);
  // census L294 (C2) — the SERVER's refusal sentence, or null when it served a
  // list. Never an empty list standing in for a failure.
  const [recsError, setRecsError] = useState<string | null>(null); const [recsLandside, setRecsLandside] = useState<LayoverLandsideSuppression | null>(null); // census L43
  const [refreshing, setRefreshing] = useState(false);
  /**
   * census L156 — WHICH failure, not just THAT one happened.
   *
   * `loadError: boolean` could only produce one sentence, and the sentence it
   * produced was a guess between two facts the server had already told this
   * screen apart: "It may have been removed, or you're offline."
   */
  const [loadFailure, setLoadFailure] = useState<{
    reason: LayoverOverviewFailure;
    accessDenied?: boolean;
    message: string;
    retryable: boolean;
  } | null>(null);
  // Bumped once per completed load so cards that own their own fetch
  // (AirportConditionsCard) re-read on the same pull-to-refresh as the
  // rest of the screen, rather than holding a reading the traveller has
  // just asked to refresh.
  const [dataEpoch, setDataEpoch] = useState(0);
  /**
   * census L150 — the LAST CERTIFIED deadline this device wrote down.
   *
   * §16: "Return deadline — persist latest certified value + snapshot
   * timestamp." The server has carried `certifiedAt` / `staleAfter` on every
   * bundle for several passes; this client made NO AsyncStorage write at all,
   * so a traveller who lost signal in the city got "We couldn't reach Portava"
   * and nothing else — on the one screen whose job is getting them back to a
   * plane.
   *
   * Read only when the overview could not be read, and rendered through the
   * SAME `describeDeadline` a live bundle goes through, so a cached deadline is
   * captioned LAST CERTIFIED with its age and can never be presented as
   * current. `null` means nothing is cached and renders as nothing — never a
   * placeholder time.
   */
  const [cachedDeadline, setCachedDeadline] = useState<CachedCertifiedDeadline | null>(null);

  /**
   * census L151 / L233 — WHAT ELSE THE TRAVELLER KEEPS.
   *
   * The deadline above is the one number that must survive; it is not the only
   * thing that should. `layoverPlanCache` stores the plan the server certified,
   * the airport it is anchored to and the certified envelope's radii, all with
   * the server's own `staleAfter` verbatim. Read on the SAME failures as the
   * deadline (never `gone`), and rendered through the same staleness rule.
   */
  const [cachedPlan, setCachedPlan] = useState<CachedLayoverPlan | null>(null);

  // census L127/L128/L294 — the presence ANSWER, carried whole. `degraded` and
  // `withheld` are the server's; `count` alone cannot tell a measured empty
  // city from a read that fell closed, and this screen used to store only that.
  // The initial value is DEGRADED, not empty: before the first read returns,
  // nothing has been measured, and "0 travellers" would be a claim.
  const [presence, setPresence] = useState<LayoverPresenceAnswer>({
    sharing: false, count: 0, travelers: [],
    degraded: true, degradedReasons: ['not_yet_read'], withheld: [],
  });
  const [buddies, setBuddies] = useState<LayoverBuddiesAnswer | null>(null); // L273/L294: the answer, null until read
  const [shareBusy, setShareBusy] = useState(false); const [crewLoc, setCrewLoc] = useState<CrewLocationRead | null>(null); // census-layover L124 — the crew location card's last read; the map draws crewmates only from an available, in-crew one
  const [addingRecId, setAddingRecId] = useState<string | null>(null);
  const [reminderBusy, setReminderBusy] = useState(false);
  const [endBusy, setEndBusy] = useState(false);
  // QA round 2, minor F: drives the in-app confirm on web (see confirmEnd).
  const [endConfirmOpen, setEndConfirmOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null); const [dockHeight, setDockHeight] = useState(132 + insets.bottom); // measured: large print makes the dock taller
  // §13 L120/L141 — the traveller's override of the certified collapse. False
  // is the server's posture; true is "I know, show me anyway".
  const [showExploration, setShowExploration] = useState(false);
  // §17.1 L165 — the rationale that precedes the OS notification prompt.
  const [notifRationaleOpen, setNotifRationaleOpen] = useState(false);
  const remindMeId = remindMeAlertId(String(id)); /* one name for the "Remind me" alert, so that a later visit replaces and cancels what an earlier one set */ const [returnAlerts, setReturnAlerts] = useState<ReturnAlertStatus | null>(null); // census L41 — what the phone has scheduled, said as it is

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  /**
   * The countdown ticks locally, but usable-window/plan-fit math must stay
   * canonical: silently re-pull the overview while active so the safety numbers
   * never overstate remaining margin.
   *
   * census L157 — THE CADENCE IS THE CERTIFIED RUNG'S, not a constant. This ran
   * every 60 seconds whether the traveller had four hours or four minutes, so
   * the numbers somebody acts on while walking back to an airport aged exactly
   * as fast as the ones they read over lunch. `layoverSensingCadence` maps the
   * SERVER's `returnState` onto the interval and nothing here re-derives a rung
   * from a clock — a second escalation rule on the client is the defect L115
   * forbids of the map, in a different place.
   *
   * NORMAL is unchanged at 60 s: only the sharp end tightens.
   */
  const sessionStatus = overview?.session.status;
  const certifiedReturnState = overview?.safeReturn?.returnState ?? overview?.window.returnState ?? null;
  const cadence = layoverSensingCadence({
    sessionStatus,
    returnState: certifiedReturnState,
  });
  const refreshIntervalMs = cadence.intervalMs; const [appActive, setAppActive] = useState(AppState.currentState !== 'background'); const resumedFromBackground = useRef(false); useEffect(() => { const sub = AppState.addEventListener('change', (st) => { if (st === 'background') resumedFromBackground.current = true; setAppActive(st === 'active'); }); return () => sub.remove(); }, []); // every silent re-read certifies and writes three rows: none while Portava is in the background
  // An explicit reload supersedes a silent read, even when the latter finishes last.
  const generation = useRef(0);
  const loadingBatch = useRef(false);
  const awaitingCards = useRef(false);
  const account = useRef(layoverAccountRevision());
  const lastMap = useRef<RoutedMapData | null>(null);
  const current = useCallback((version: number) =>
    generation.current === version && account.current === layoverAccountRevision(), []);
  const withdraw = useCallback((failure: Extract<Awaited<ReturnType<typeof getLayoverOverview>>, { ok: false }>) => {
    setOverview(null);
    setCachedDeadline(null);
    setCachedPlan(null);
    lastMap.current = null;
    setRoutedMap(null);
    setRecs([]);
    setBuddies(null);
    setCrewLoc(null);
    setLoadFailure(failure);
    if (id) void clearLayoverOfflineStorage(id);
  }, [id]);

  useEffect(() => {
    if (!id || (sessionStatus !== 'active' && sessionStatus !== 'returning') || refreshIntervalMs == null || !appActive) return;
    let active = true;
    let polling = false;
    const refresh = async () => {
      if (polling || loadingBatch.current || account.current !== layoverAccountRevision()) return;
      polling = true;
      const version = generation.current;
      try {
        const read = await getLayoverOverview(id).catch(() => null);
        if (!active || !current(version) || !read) return;
        if (!read.ok && read.reason !== 'gone' && !read.accessDenied) return;
        generation.current++;
        if (!read.ok) { withdraw(read); return; }
        if (awaitingCards.current) {
          // Optional reads from the previous certification may still be stalled.
          awaitingCards.current = false;
          setRecsLoading(false);
          setRecs([]);
          setRecsError(UNREACHABLE_COPY);
          lastMap.current = null;
          setRoutedMap(null);
          setBuddies(null);
        }
        setOverview(read.overview);
        const snapshot = comparableOverviewSnapshotId(read.overview);
        void cacheCertifiedDeadline(id, read.overview.offlineBundle);
        cachePlan(id, read.overview, snapshot && snapshot === lastMap.current?.snapshotId ? lastMap.current : null);
      } finally {
        polling = false;
      }
    };
    if (resumedFromBackground.current) {
      resumedFromBackground.current = false;
      void refresh();
    }
    const timer = setInterval(refresh, refreshIntervalMs);
    return () => { active = false; clearInterval(timer); };
  }, [id, sessionStatus, refreshIntervalMs, appActive, current, withdraw]);

  // §15.1's abort, lifted out of `LayoverSafeReturnCard` so that more than one
  // control can fire it (census L42, L123). Declared here, above every early
  // return, because a hook may not be called conditionally. `reloadAfterAbort`
  // is defined after `load` and read through a ref-free callback below.
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((now) => now === msg ? null : now), Math.max(3200, msg.length * 70)); // long enough to read, and an older one does not take a newer one away
  }, []);

  /**
   * census L127/L128/L294 — FORWARD THE ANSWER, DO NOT FLATTEN IT.
   *
   * This used to read `if (res?.sharing) {count, travelers} else {0, []}`, which
   * mapped three different server answers onto one:
   *   a `null`      — the read failed (503, or `fetch` rejected offline)
   *   `degraded`    — the route answered and said its count is not a measurement
   *   `withheld`    — the gate refused on the traveller's own stored settings
   * and the card printed "you're the first" for all three. The server publishes
   * the discriminator on every response; this now carries it across.
   */
  const loadPresence = useCallback(async (sessionId: string) => {
    const version = generation.current;
    const res = await getLayoverPresence(sessionId).catch(() => null);
    if (!current(version)) return;
    if (!res) {
      // A CLIENT-side reason, and named as one: the server said nothing at all,
      // so attributing one of ITS reason codes here would be a fabrication.
      setPresence({
        sharing: false, count: 0, travelers: [],
        degraded: true, degradedReasons: ['client_request_failed'], withheld: [],
      });
      return;
    }
    setPresence({
      ...res,
      // A refused answer carries no roster: `sharing: false` means the route
      // served nobody, so any count on it is not about this city right now.
      count: res.sharing ? res.count : 0,
      travelers: res.sharing ? res.travelers : [],
      withheld: res.withheld ?? [],
    });
  }, [current]);

  /**
   * census L156 — EVERY PATH OUT OF HERE CLEARS `loading`.
   *
   * There was no `try` around this. `authedFetch` REJECTS when the device has
   * no network, so `Promise.all` rejected, `setLoading(false)` never ran, and
   * an offline traveller sat on "Loading your layover…" for as long as they
   * were willing to — with an unhandled promise rejection behind it. The
   * census row for L156 describes the COPY on the failure screen; on this tree
   * the failure screen was not reached at all.
   *
   * The service no longer throws on a rejected fetch, so the `catch` here is
   * the belt to that braces: a future read added to this `Promise.all` cannot
   * silently reintroduce the hang.
   */
  const load = useCallback(async (isRefresh = false, reloadCards = true, quietly = false) => { // `quietly`: what the page shows stays when it cannot be read again
    if (!id || account.current !== layoverAccountRevision()) return;
    const version = ++generation.current;
    loadingBatch.current = true;
    awaitingCards.current = false;
    const fallback = async () => {
      const [deadline, plan] = await Promise.all([readCachedDeadline(id), readCachedPlan(id)]);
      if (!current(version)) return;
      setCachedDeadline(deadline);
      setCachedPlan(plan);
    };
    if (!isRefresh) setLoading(true);
    if (!quietly) setLoadFailure(null);
    try {
      const overviewRead = getLayoverOverview(id);
      const extras = Promise.all([
        getRecommendations(id).catch(() => ({ ok: false as const, message: UNREACHABLE_COPY })),
        getLayoverBuddies(id).catch(() => null),
      ]);
      const ovRead = await overviewRead;
      if (!current(version)) return;
      if (!ovRead.ok) {
        setRecsLoading(false);
        if (ovRead.reason === 'gone' || ovRead.accessDenied) {
          withdraw(ovRead);
          return;
        } if (quietly) return;
        // The server's own sentence and its own retryability. This screen does
        // not decide whether a layover is gone or a read failed — it forwards
        // the answer, which is the whole of L156's client half.
        setLoadFailure({
          reason: ovRead.reason,
          message: ovRead.message,
          retryable: ovRead.retryable || ovRead.reason === 'unreachable',
        });
        await fallback();
        return;
      }
      // The time to return and a withdrawal never wait for optional cards.
      const answer = ovRead.overview;
      setOverview(answer); setLoadFailure(null);
      setLoading(false);
      setRefreshing(false);
      loadingBatch.current = false;
      if (reloadCards) setDataEpoch((n) => n + 1);
      void cacheCertifiedDeadline(id, answer.offlineBundle);
      if (answer.share.enabled) void loadPresence(id);
      awaitingCards.current = true;
      const [recRes, buddyRes] = await extras;
      if (!current(version)) return;
      awaitingCards.current = false;
      setRecsLoading(false);
      const map = recRes.ok ? buildRoutedMapData(recRes.snapshotId, recRes.routedEnvelope, recRes.recommendations) : null;
      cachePlan(id, answer, map);
      setBuddies(buddyRes);
      // census L294 (C2) — keep the two apart all the way to the card. An empty
      // `recs` with `recsError` null is a measured "nothing fits"; a non-null
      // `recsError` is the server's refusal and carries its sentence.
      setRecs(recRes.ok ? recRes.recommendations : []); lastMap.current = map; setRoutedMap(map);
      setRecsError(recRes.ok ? null : errorCopy(recRes.message, 'Suggestions could not be loaded.')); setRecsLandside(recRes.ok ? recRes.landsideSuppression : null);
    } catch {
      if (!current(version) || quietly) return;
      setRecsLoading(false);
      setRecs([]); lastMap.current = null; setRoutedMap(null);
      setRecsError(UNREACHABLE_COPY);
      setLoadFailure({ reason: 'unreachable', message: UNREACHABLE_COPY, retryable: true });
      // census L150 — the same fallback on the belt-and-braces path. The two
      // routes into "unreachable" must not differ in what the traveller keeps.
      await fallback();
    } finally {
      if (current(version) && loadingBatch.current) {
        loadingBatch.current = false;
        setLoading(false);
        setRefreshing(false);
        if (reloadCards) setDataEpoch((n) => n + 1);
      }
    }
  }, [id, loadPresence, current, withdraw]);

  useEffect(() => {
    void load();
    return () => { generation.current++; };
  }, [load]);

  // The abort cancels landside stops and may flip the session status, so the
  // screen must re-read rather than keep rendering the plan it just cleared.
  const reloadAfterAbort = useCallback(() => { void load(true); }, [load]); const reloadAfterReport = useCallback(() => { void load(true, false, true); }, [load]); const refreshRoutedMap = useCallback(() => { setNowMs(Date.now()); return load(true, false); }, [load]); useRoutedMapRefresh(id, routedMap, comparableOverviewSnapshotId(overview), refreshRoutedMap, nowMs);
  const returnAbort = useSafeReturnAbort(id, reloadAfterAbort), answered = useRef(returnAbort.state); useEffect(() => { const now = returnAbort.state; if (answered.current === now) return; answered.current = now; const words = now ? pressAnswer(now.outcome.kind, reportedBack(overview?.reentry) !== null) : null; if (words) showToast(words); }, [returnAbort.state, overview?.reentry, showToast]);

  const canEdit = overview?.session.status === 'active'; const journey = useLayoverJourney(id, { live: canEdit || sessionStatus === 'returning', refreshKey: Math.max(1, dataEpoch), onChanged: reloadAfterAbort, onUnsure: () => { void load(true, false, true); } }), warning = useFlightWarning({ journey, overview, failure: loadFailure, kept: { returnTime: cachedDeadline !== null, plan: cachedPlan }, nowMs, say: showToast }); // the trip around this layover: one read for the warning at the top and the card further down (the page's own first load, epoch 1, is no reason to ask again)

  /**
   * §24 L265 / §11.1 L99 — is the reminder this screen claims is set still
   * pointing at the deadline it was set against?
   *
   * The server decides (`services/airport/LayoverReturnEscalation.ts`,
   * `reminderDisposition`) and publishes it on the overview; this screen only
   * forwards the answer. It is read with a local narrowing rather than through
   * `LayoverOverview`, because that type lives in `services/layover.ts`, which
   * this lane does not own — an older server that does not publish the member
   * renders exactly what it rendered before.
   *
   * WHY THIS IS A BANNER AND NOT A SILENT RESCHEDULE. The reminder was the
   * traveller's own tap, possibly on another phone, which this screen cannot
   * reach. What it CAN stop doing is asserting "Reminder set" for a warning
   * that has drifted — which is the half of the defect a traveller actually
   * acts on. (On this phone the alert has one name, `remindMeId`, so a new tap
   * replaces it, also after the page was closed.)
   */
  const reminderDrift = (overview as { reminder?: {
    action: string; reason: string; driftMinutes: number; materialChange: boolean;
    firesAt: string | null; staleFiresAt: string | null;
  } } | null)?.reminder ?? null;
  const backAtAirport = reportedBack(overview?.reentry) !== null, reminderStale = !backAtAirport && (reminderDrift?.action === 'reschedule' || reminderDrift?.action === 'cancel');
  const reminderSet = !!overview?.returnReminderAt && !reminderStale && !phoneCannotWarn(returnAlerts) && !backAtAirport; // back at the airport by their own report: neither this phone nor the server warns any more
  // A cancelled flight stands above the plan. Decided once per layover, when the page opens: the card that takes the
  // report must not jump away under the finger that made it.
  const [flightPlace, setFlightPlace] = useState<{ id: string; first: boolean } | null>(null); const pageList = useRef<ScrollView>(null), flightName = useRef<Text>(null); // the list, and the name of the chapter that the short way at the flight times goes to
  if (overview && flightPlace?.id !== overview.session.id) {
    const told = overviewDisruptionOf(overview.disruption);
    setFlightPlace({ id: overview.session.id, first: told?.status === 'known' && told.recovery?.recoveryNeeded === true });
  }
  const flightFirst = flightPlace?.first === true;
  const city = overview
    ? (overview.airport.city !== 'Unknown' ? overview.airport.city : overview.session.manualCity)
    : null;

  // §13 L122 — recommendation id → the band its PIN renders. Built here rather
  // than inside the card so the card stays a consumer: L115 forbids the map
  // recalculating feasibility, and a lookup table is not a calculation.
  const candidateFeasibility = useMemo(() => {
    const out: Record<string, NonNullable<LayoverRecommendation['feasibility']>> = candidateFeasibilityByRecId(recs);
    // census-layover §83: a card the server serves with available === false is a BLOCKED pin with the server's own sentence (services/layover.ts candidateFeasibilityByRecId)
    return out;
  }, [recs]);
  const addedRecIds = useMemo(
    () => new Set(overview?.stops.map((s) => s.recommendationId).filter((x): x is string => !!x) ?? []),
    [overview?.stops],
  );

  const onStopsChanged = useCallback((res: StopsResponse) => {
    setOverview((prev) => prev ? { ...prev, stops: res.stops, planFit: res.planFit } : prev);
  }, []);

  const handleAddRec = useCallback(async (recId: string) => {
    if (!id) return;
    setAddingRecId(recId);
    try {
      const res = await addStopFromRecommendation(id, recId);
      if (res) { onStopsChanged(res); showToast('Added to your plan'); }
      else showToast('Could not add this idea. Check the ideas list and try again.'); // census L296: a refused add is a refreshed list, an outage or a refusal, never "plans may be full"
    } finally {
      setAddingRecId(null);
    }
  }, [id, onStopsChanged, showToast]);

  const handleToggleShare = useCallback(async (enabled: boolean) => {
    if (!id || !overview) return;
    setShareBusy(true);
    try {
      const session = await setShareCityStatus(id, enabled);
      if (session) {
        setOverview((prev) => prev ? { ...prev, session, share: { ...prev.share, enabled } } : prev);
        if (enabled) loadPresence(id);
        // Turning sharing OFF is the one zero this screen may state without a
        // read: the traveller just chose it. `degraded: false` is therefore
        // correct here and nowhere else — and the box is unmounted anyway.
        else setPresence({
          sharing: false, count: 0, travelers: [],
          degraded: false, degradedReasons: [], withheld: [],
        });
      } else {
        showToast('Could not update sharing');
      }
    } finally {
      setShareBusy(false);
    }
  }, [id, overview, loadPresence, showToast]);

  /**
   * §17.1 L165 — EXPLAIN THE PERMISSION BEFORE THE OS ASKS FOR IT.
   *
   * The request was already contextual (it only happens inside this tap), but
   * nothing told the traveller WHY, and the OS dialog cannot: it says
   * "Portava would like to send you notifications", which is a request without
   * a reason and is the one people decline by reflex. The reason is specific
   * and worth a sentence — this notification is how a safe return window that
   * moves reaches someone who has walked away from their phone.
   *
   * The sheet is shown ONLY when a dialog is actually about to appear
   * (`notificationPromptWouldAppear`), so a traveller who has already granted
   * permission gets their reminder on one tap, as before.
   */
  /**
   * census L41 / L18 / L99 / L272 — return alerts at the certified RETURN_SOON
   * and RETURN_NOW instants (LAYOVER_RETURN_REMINDER_DELIVERY; the backup of the
   * server's reminders where it sends them): scheduled on the phone, rescheduled when
   * the certified deadline moves materially, never behind a permission the
   * traveller has not given. `syncReturnAlerts` never asks; the "Turn on"
   * control below routes through the same rationale sheet as "Remind me".
   *
   * The rule itself is `setReturnAlertsBy` (layoverReturnAlerts.ts). A flight
   * that is changed on the trip page moves this layover too, while this page
   * is not open; `renewReturnAlerts` there sets the alerts by the same rule.
   * Both read the overview as the server answered it. Neither works out a time
   * of its own, so the phone and the return card name the same hour, whichever
   * of the two pages set the alert.
   *
   * An ENDED layover has no deadline to warn about (verifier F1, wave 2): the
   * overview still serves the old bundle for a completed, cancelled or expired
   * session, and opening it from history must not re-arm "Head back now" for
   * a flight that has gone. Only the server's live states keep alerts.
   *
   * Without a certified return time nothing is decided: what the phone holds,
   * and what this page says about it, stay as they are. The server's ladder
   * sets each alert's loudness, and its threshold gates rescheduling (wave W).
   */
  const syncAlerts = useCallback(async (): Promise<ReturnAlertStatus | null> => {
    if (!id || !overview) return null;
    const status = await setReturnAlertsBy(id, overview);
    if (status === undefined) return null;
    setReturnAlerts(status);
    return status;
  }, [id, overview]);
  useEffect(() => { void syncAlerts(); }, [syncAlerts]);

  const scheduleReminder = useCallback(async () => {
    if (!id || !overview) return;
    setReminderBusy(true);
    try {
      // Replace any previously scheduled local notification — never stack them.
      // An earlier visit to this page may have set it; the name finds it all the same.
      await cancelScheduledNotification(remindMeId);
      const res = await setReturnDeadline(id, 30); if (account.current !== layoverAccountRevision()) return; // an alert set now would be the next person's, and no sign-out would find it
      if (!res) { showToast('Could not set the reminder'); return; }
      setOverview((prev) => prev ? { ...prev, returnReminderAt: res.reminderAt ?? prev.returnReminderAt } : prev);
      let scheduled = false;
      if (res.reminderAt) {
        const notifId = await scheduleLocalNotificationAt(new Date(res.reminderAt), {
          identifier: remindMeId, title: `Time to head back to ${overview.airport.iataCode}`,
          body: `Be back at the airport by ${fmtClock(res.hardReturnTime, overview.airport.timezone)} for your flight.`,
          data: { actionUrl: `/layover/${id}`, url: `/layover/${id}` },
        });
        if (account.current !== layoverAccountRevision()) { await cancelScheduledNotification(remindMeId); return; } if (notifId) scheduled = true;
      }
      // With the traveller's permission now given, the certified alerts take
      // over: RETURN_SOON fires at this same instant, so the one-off reminder
      // is cancelled rather than doubled.
      const alerts = await syncAlerts();
      if (alerts?.state === 'scheduled') {
        // Two names, so this takes back the one-off alone.
        await cancelScheduledNotification(remindMeId);
        scheduled = true;
      }
      showToast(scheduled
        ? '30-minute heads-up scheduled'
        : 'This phone will not warn you. Keep an eye on the countdown.');
    } finally {
      setReminderBusy(false);
    }
  }, [id, remindMeId, overview, showToast, syncAlerts]);

  const handleReminder = useCallback(async () => {
    if (!id || !overview) return; if (overview.reentry?.state === 'reentered') { showToast('You are back at the airport, so there is nothing to remind you of.'); return; }
    if (await notificationPromptWouldAppear()) { setNotifRationaleOpen(true); return; }
    await scheduleReminder();
  }, [id, overview, scheduleReminder, showToast]);

  /**
   * census-layover L271 — NAVIGATE TO THE CHAT ONLY IF THE MESSAGE IS IN IT.
   *
   * This used to push to the trip chat whenever the session had a `tripId`,
   * without looking at the response at all — so a failed send, and even a send
   * the server never attempted, still landed the traveller in a conversation
   * where their own text was missing and nothing said why. The server now
   * writes the message and reports `posted`; this switches on that.
   *
   * The Compass fallback keeps its old job for a layover with no trip: there is
   * no thread to post to, so the text is carried into /ai as a prefill instead
   * of being lost.
   */
  const asking = useRef(false), question = useRef<{ id: string; text: string; at: number } | null>(null), [askBusy, setAskBusy] = useState(false); const handleTelegraph = useCallback(async () => {
    if (!id || !overview || asking.current) return; asking.current = true; setAskBusy(true); if (question.current && Date.now() - question.current.at > 10 * 60_000) question.current = null; try { // one at a time, and the same one again until the server has answered; ten minutes later the hours in it are no longer true
    const msg = question.current?.text ?? `On a layover in ${city ?? 'town'} with about ${Math.round(overview.window.usableMinutes / 60)}h to spare. Any quick tips?`;
    question.current ??= { id: `ask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, text: msg, at: Date.now() }; const res = await sendLayoverTelegraph(id, msg, question.current.id).catch(() => null); if (res && !(res.threadId && !res.posted)) question.current = null; if (account.current !== layoverAccountRevision()) return; // nothing opens for whoever signed in meanwhile
    if (!res) {
      showToast('Telegraph is unavailable right now');
    } else if (res.posted && overview.session.tripId) {
      router.push(`/trip/chat?id=${overview.session.tripId}` as any);
    } else if (res.threadId && !res.posted) {
      // There IS a chat and the message did not reach it. Sending the traveller
      // there would show them an absence they cannot explain.
      showToast(
        res.postFailure === 'e2ee'
          ? 'That chat is end-to-end encrypted. Send this from the chat itself'
          : 'Could not post to your trip chat. Please try again.',
      );
    } else {
      router.push({ pathname: '/ai', params: { prefillMessage: msg } } as any);
    } } finally { asking.current = false; setAskBusy(false); }
  }, [id, overview, city, router, showToast]);

  /**
   * §3 L19 / §17 L162 — the close carries the OUTCOME and the ELECTION.
   *
   * It used to send neither: every close was `cancelled`, so a traveller who
   * came back and boarded was recorded as having abandoned the layover, and the
   * Passport stamp had already been written at session CREATION for a city they
   * had not been to. Both answers now come from the sheet, and the server's own
   * `passportStamp.reason` is what the toast says — this screen does not
   * re-derive whether a stamp was written.
   */
  const doEndLayover = useCallback(async (choice: { outcome: 'completed' | 'cancelled'; passportStamp: boolean; keepMemory?: boolean; makePostcard?: boolean }) => {
    if (!id) return;
    setEndConfirmOpen(false);
    setEndBusy(true);
    try {
      const result = await endLayoverSession(id, { outcome: choice.outcome, passportStamp: choice.passportStamp }).catch(() => ({ ok: false as const })); // no answer: ending it again gets the same one
      if (result.ok) {
        await cancelScheduledNotification(remindMeId); await cancelReturnAlerts(id); if (account.current !== layoverAccountRevision()) return; const memory = choice.keepMemory === true && result.outcome === 'completed' ? await createMemoryFromLayover(id) : null; // census L275 — only a layover the SERVER recorded as completed
        const endToast = endLayoverToast(Boolean(choice.passportStamp && result.passportStamp && !result.passportStamp.written), memory);
        if (endToast) showToast(endToast);
        // ↑ census L19/L162 (the stamp) and L275 (the Memory): ONE sentence from both of the server's answers.
        if (choice.makePostcard === true && result.outcome === 'completed') router.replace(layoverPostcardHref(id) as any); else returnToPreviousScreen('/'); // census-layover L275 / LP-2 — only a layover the SERVER recorded as completed hands off to Passport's composer, by route, with the id only
      } else {
        showToast('Could not end the layover');
      }
    } finally {
      setEndBusy(false);
    }
  }, [id, router, showToast]);

  const confirmEnd = useCallback(() => {
    // ONE SHEET ON BOTH PLATFORMS, which is a departure from this screen's own
    // rule that native keeps the OS alert. The rule is about CONFIRMATIONS;
    // ending a layover is now a form with two independent answers, and
    // `Alert.alert` can only carry it as two chained dialogs — which would make
    // "I made my flight" and "keep the stamp" look like one decision.
    setEndConfirmOpen(true);
  }, []);

  // ── Render ──────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <View style={styles.centerFill}>
        <Stack.Screen options={{ headerShown: false }} /><FrontStatusBar style="light" />
        <ActivityIndicator size="large" color={brand.orange} />
        <Text style={styles.loadingText}>Loading your layover…</Text>{id ? <LayoverCrewLocationCard sessionId={id} timezone={null} only="known" /> : null}{/* a share of mine that may run keeps its Stop: while the page loads, */}<Pressable accessibilityRole="button" style={press(lay.second, styles.onInk)} onPress={() => returnToPreviousScreen('/')}><Text style={[lay.secondText, styles.onInkText]}>Go back</Text></Pressable>
      </View>
    );
  }

  if (loadFailure || !overview) {
    /**
     * census L156 — THE SERVER'S ANSWER, NOT A DISJUNCTION OF TWO GUESSES.
     *
     * The old copy was "It may have been removed, or you're offline." — one
     * sentence naming two mutually exclusive facts, at a moment when the server
     * had already told this screen which one it was. A traveller standing at a
     * gate reading that cannot tell whether to walk back to a plan that still
     * exists or to give up on one that does not.
     *
     * `gone` is the only branch that offers no retry, because the answer will
     * not change. Everything else is retryable, so the control is real.
     */
    const gone = loadFailure?.reason === 'gone';
    const allowOffline = !gone && !loadFailure?.accessDenied;
    const retryable = loadFailure ? loadFailure.retryable && !gone : true;
    /**
     * census L150 — WHAT THE TRAVELLER KEEPS WHEN THE READ FAILS.
     *
     * The deadline is the one number §16 says must survive everything else
     * going dark, and until this block the failure screen had none: an offline
     * traveller in the city was shown a connection error and nothing they could
     * act on.
     *
     * It goes through `describeDeadline` — the SAME rule a live bundle goes
     * through, including the server's own `staleAfter` bound — so it is
     * captioned LAST CERTIFIED with its age and cannot be rendered as current.
     * A cache read while the network has been gone a while is essentially
     * always past that bound, which is the honest state and is what is shown.
     *
     * Never rendered for `gone`: `cachedDeadline` is only loaded for the
     * failures that mean the SESSION is fine and the READ failed.
     */
    const cached = allowOffline ? cachedDeadline : null;
    // Same exclusion, same argument: a session the server says is GONE has no
    // plan worth showing either. A cache is not a reason to send somebody
    // across a city for a layover that is not theirs.
    const plan = allowOffline && (!cached || cachedPlan?.certifiedAt === cached.certifiedAt) ? cachedPlan : null;
    /**
     * census L156 — the offline conservative fallback, ASKED.
     *
     * `layoverLocalReplan.localReplan` is the pinned client mirror of the
     * server's own rule and, until this call, had no caller anywhere: a tested
     * module nothing reached, which by this census's own counting rule is not a
     * built flow. It can only be asked here, because it is the rule for
     * deciding what may be worked out WHEN THE SERVER CANNOT BE REACHED.
     *
     * THE TWO SCHEDULE ARGUMENTS ARE THE SAME VALUE, AND THAT IS NOT A BUG. The
     * rule compares the schedule now against the schedule the bundle was
     * certified against; offline, the only schedule this device has is the one
     * it cached, and the sole way to change a schedule is `PATCH /sessions/:id`,
     * which needs the network. They are passed separately rather than dropped
     * so that an offline edit path, if one is ever built, fails closed here
     * instead of silently skipping the check.
     */
    const replanDecision = plan?.schedule && cached
      ? localReplan(cachedDeadlineAsBundle(cached), {
          nowMs,
          certifiedUsableMinutes: plan.schedule.usableMinutes,
          currentDepartureTime: plan.schedule.departureTime,
          currentBoardingTime: plan.schedule.boardingTime,
          certifiedDepartureTime: plan.schedule.departureTime,
          certifiedBoardingTime: plan.schedule.boardingTime,
        })
      : null;
    const cachedTruth = cached
      ? describeDeadline(cachedDeadlineAsBundle(cached), cached.hardReturnTime, nowMs)
      : null; // The large hour alone reads as an hour still to come. Quiet again once the kept schedule's flight has gone.
    // Without a schedule that belongs to this hour nobody can tell when the flight leaves: then it is quiet after half a day, not never.
    const alarmEnds = !cached ? NaN : plan?.schedule ? Date.parse(plan.schedule.departureTime) : Date.parse(cached.hardReturnTime) + 12 * 3_600_000;
    const pastReturn = !!cached && Date.parse(cached.hardReturnTime) <= nowMs && !(alarmEnds <= nowMs);
    return (
      <><FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets style={styles.failureScroll} contentContainerStyle={styles.failureContent} testID="layover-load-error">
        <Stack.Screen options={{ headerShown: false }} />
        <View style={styles.failTop}><View style={[lay.column, styles.failWords, { paddingTop: insets.top + 24 }]}>
          {warning.card}{/* the return time kept below can be from before a flight was moved */}
          <Text accessibilityRole="header" style={styles.failTitle}>
            {gone ? 'This layover is no longer here' : "Couldn't load this layover"}
          </Text>
          <Text style={styles.failText}>
            {gone
              ? 'It may have been removed, or it belongs to another account.'
              : errorCopy(loadFailure?.message, UNREACHABLE_COPY)}
          </Text>
          {cached && cachedTruth && (
            <View style={styles.cachedDeadline} testID="layover-cached-deadline">
              <Text style={styles.cachedDeadlineLabel}>
                {returnHourName(cachedTruth.standing, cachedTruth.hardReturnTime, nowMs, false, cachedTruth.hardReturnLocal ? dayAhead(cachedTruth.hardReturnTime, plan?.airport.timezone, nowMs) : null)}
              </Text>
              <Text style={styles.cachedDeadlineTime} testID="layover-cached-deadline-time">
                {cachedTruth.hardReturnLocal ? airportHourWords(cachedTruth.hardReturnLocal) : `${dayTime(cachedTruth.hardReturnTime)} on this phone's clock`}
              </Text>
              {pastReturn ? <Text accessibilityRole="alert" style={styles.passed} testID="layover-cached-deadline-passed">This time has passed. Head back to the airport now.</Text> : null}
              {cachedTruth.stalenessNotice ? (
                <View style={[lay.notice, lay.alarm]}>
                  <Text style={lay.noticeText} testID="layover-cached-deadline-staleness">
                    {cachedTruth.stalenessNotice}
                  </Text>
                </View>
              ) : null}
            </View>
          )}
          {retryable && (
            <Pressable accessibilityRole="button" style={press(lay.main)} onPress={() => load()} testID="layover-load-retry">
              <Text style={lay.mainText}>Try again</Text>
            </Pressable>
          )}
        </View></View>
        <View style={[lay.column, styles.failBody]}>
        {id ? <LayoverCrewLocationCard sessionId={id} timezone={plan?.airport.timezone ?? null} only={gone ? 'known' : 'mine'} /> : null}{/* when it cannot be loaded, */}
        {/* census L151/L233 — where they were going, which airport they have to
            be back at, and how far the certified envelope reached. Captioned
            last-certified by the card itself, through the one staleness rule. */}
        <LayoverOfflinePlanCard plan={plan} replan={replanDecision} nowMs={nowMs} />{allowOffline ? <LayoverCachedExperience sessionId={id} timezone={plan?.airport.timezone ?? null} nowMs={nowMs} /> : null}{plan ? <View style={styles.offlineMap}><LayoverMapCard cached={plan} cachedReturn={cached} nowMs={nowMs} /></View> : loadFailure?.reason !== 'gone' ? <LayoverCachedAbortRoute sessionId={id} nowMs={nowMs} /> : null}{/* census-layover L126 — §13 offline state: the MAP card itself, drawn from the cached plan with its last-certified instant and stale badge */}
        <Pressable accessibilityRole="button" style={press(lay.second, lay.soft)} onPress={() => returnToPreviousScreen('/')}>
          <Text style={lay.secondText}>Go back</Text>
        </Pressable></View>
      </FormScrollView><DarkTop /></>
    );
  }

  const { session, airport, window: win, advice, stops, planFit, localTimes } = overview; const flight = flightRecord({ disruption: overviewDisruptionOf(overview.disruption), reentry: overview.reentry, departureTime: session.departureTime, nowMs }), moment = returnMoment({ status: session.status, back: backAtAirport, departureTime: session.departureTime, nowMs, late: flight.late }), canReport = session.status === 'active' || session.status === 'returning', asked = leaveQuestion({ status: session.status, moment }), flightNews = (on: NewsGround) => <LayoverFlightNews disruption={overview.disruption} reentry={overview.reentry} departureTime={session.departureTime} clockKnown={airport.iataCode !== 'UNK'} timezone={airport.timezone} on={on} onPress={() => goToPart(pageList.current, flightName.current)} />;

  // §13 L123 — what the map's airport element needs in order to be the return
  // CTA's anchor. Every field is the server's certified posture; the action is
  // the SAME controller the card holds, so a second entry point cannot produce
  // a second contract.
  const canClose = canClosePlan({ status: session.status, stopsOutside: stops.filter((s) => !s.insideAirport).length, done: backAtAirport && returnAbort.state?.outcome.kind === 'ok' }); const airportReturn = {
    hardReturnTime: win.hardReturnTime,
    minutesToHardReturn: moment !== 'out' ? null : minutesUntil(win.hardReturnTime, nowMs) ?? overview.safeReturn?.minutesToHardReturn ?? null,
    returnState: overview.safeReturn?.returnState ?? win.returnState ?? null,
    canReturn: !!canEdit && !backAtAirport, stateWords: momentWords({ moment, status: session.status, reported: null, ...flight })?.state, hourWords: moment === 'out' ? null : returnHourAside({ moment, standing: describeDeadline(overview.offlineBundle, win.hardReturnTime, nowMs).standing, hardReturnTime: win.hardReturnTime, nowMs, hour: clockWithDay(inOnePiece(fmtClock(win.hardReturnTime, airport.timezone)), dayAhead(win.hardReturnTime, airport.timezone, nowMs)), due: postureDue(overview.safeReturn) }), closedNote: canEdit ? canClose ? 'You are back at the airport. The return card can still close your plan.' : 'You are back at the airport, and your plan is closed.' : nothingToCancel({ status: session.status, moment }),
    busy: returnAbort.busy,
    onReturnNow: returnAbort.run,
  };
  // `?.` against a required field on purpose: the type says the server always
  // sends `safeReturn`, and getLayoverOverview warns loudly when it does not —
  // but a missing field must degrade the LAYOUT, not blank the whole dashboard.
  const returning = session.status === 'returning', over = moment === 'over'; const returnCardFirst = overview.safeReturn?.returnRoutePrimary === true && !over; // over: they made the flight, or it has gone after the layover ended. The server's state is still "at risk" then, and no alarm belongs at the top
  const airportPoint = Number.isFinite(overview.airport?.lat) && Number.isFinite(overview.airport?.lng) && !(overview.airport.lat === 0 && overview.airport.lng === 0) ? { lat: overview.airport.lat as number, lng: overview.airport.lng as number } : null; // L120: never a 0,0 default
  const dock = dockButtons({ canEdit: !!canEdit, returnFirst: returnCardFirst, back: backAtAirport, directions: airportPoint !== null, off: flight.off || flight.renewed }); const toAirport = airportPoint ? () => openDirectionsTo(airportPoint.lat, airportPoint.lng) : undefined; const returnCard = (<>
    <LayoverSafeReturnCard
      overview={overview}
      nowMs={nowMs}
      canAbort={canClose}
      abort={returnAbort} onReported={reloadAfterReport} onDirections={cardHasDirections({ open: canEdit || returning, moment, back: backAtAirport, directions: airportPoint !== null }) ? toAirport : undefined} flightNews={returnCardFirst && canReport ? flightNews : undefined}
    />{backAtAirport ? null : <LayoverLiveReturnCard sessionStatus={session.status} returnState={overview.safeReturn?.returnState ?? win.returnState ?? null} airport={{ name: airport.name, lat: airport.lat, lng: airport.lng }} />}{/* census-layover L157 — live return assistance: adaptive one-shot location sensing, only after the traveller turns it on (L164) */}</>
  );
  // §13 L120 / L141 — the OTHER half of the same certified posture. The server
  // derives `explorationCollapsed` from the certified return state
  // (`safeReturnPosture`, RETURN_NOW or CONNECTION_AT_RISK) and has published
  // it since the safe-return pass; until now the client read `returnRoutePrimary`
  // beside it and dropped this one on the floor, so the card was HOISTED and
  // exploration was never COLLAPSED.
  //
  // COLLAPSED, NOT HIDDEN, and the distinction is the requirement. §13 asks for
  // exploration-first affordances to be SUPPRESSED when the traveller is due
  // back; it does not ask for the app to decide on their behalf that a city no
  // longer exists. `showExploration` is the traveller's own override and it
  // survives until they leave the screen — one press, and everything is back.
  const explorationCollapsed =
    overview.safeReturn?.explorationCollapsed === true && !showExploration;

  const hourOf = (iso: string) => clockWithDay(fmtClock(iso, airport.timezone), dayAhead(iso, airport.timezone, nowMs)), alertsLine = describeReturnAlerts(returnAlerts, hourOf) ? describeReturnAlerts(returnAlerts, hourOf, overview?.returnAlertPolicy?.serverSends === true && getRegisteredDeviceId() !== null) : null;
  // The dock says the same hour as the return card, under the same rule of what may be called current.
  const backBy = countsToReturn({ due: returnCardFirst, returning, back: backAtAirport, wantsToLeave: session.wantsToLeave, usableMinutes: win.usableMinutes, hardReturnTime: win.hardReturnTime, departureTime: session.departureTime, nowMs, late: flight.late, off: flight.off }) ? describeDeadline(overview.offlineBundle, win.hardReturnTime, nowMs) : null;
  const dockWords = backBy
    ? { name: returnHourName(backBy.standing, backBy.hardReturnTime, nowMs, backAtAirport, dayAhead(backBy.hardReturnTime, airport.timezone, nowMs)), at: backBy.hardReturnLocal ? airportHourWords(backBy.hardReturnLocal) : fmtClock(backBy.hardReturnTime, airport.timezone) }
    : { name: departureName({ departureTime: session.departureTime, nowMs, ...flight, day: dayAhead(session.departureTime, airport.timezone, nowMs) }), at: airportHourWords(localTimes.departureLocal) };

  // The one §11 event producer this tree has: the traveller. A flight time the
  // gate agent just announced is a fact no feed here carries, and the server
  // runs the whole §11.1 pipeline over it.
  // census-layover L148/L149/L231 — §15.2: the traveller reports a delay or
  // cancellation; the card shows the server's state and recompute, and the
  // screen re-reads.
  const flightChange = <LayoverFlightChangeCard
    session={session}
    canEdit={!!canEdit}
    onChanged={() => load(true)}
    onError={showToast} tellTrip={journey.tells && !tripHasOldFlight(overviewDisruptionOf(overview.disruption), journey.read?.state === 'ok' ? journey.read.data.departureFlight : null) ? (departureTime) => journey.tell(departureTime, { iata: airport.iataCode, zone: airport.timezone }) : undefined}
  />;
  const flightTrouble = <LayoverDisruptionCard sessionId={session.id} canReport={canReport} timezone={airport.timezone} departureLocal={localTimes?.departureDay && localTimes?.departureLocal ? `${localTimes.departureDay} ${localTimes.departureLocal}` : null} onReported={() => load(true, true, true)} departureTime={session.departureTime} today={localTimes?.airportToday ?? null} boardingLocal={localTimes?.boardingLocal ?? null} clockKnown={airport.iataCode !== 'UNK'} boardingTime={session.boardingTime} pageReturn={{ hardReturnTime: win.hardReturnTime, returnState: win.returnState }} serverDisruption={overview.disruption} />;
  const flightChapter = <Chapter title="Your flight" name={flightName}>{flightFirst ? flightTrouble : flightChange}{flightFirst ? flightChange : flightTrouble}</Chapter>;

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ headerShown: false }} /><FrontStatusBar style="light" />

      {/* Top bar */}
      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" style={press(styles.backBtn)} onPress={() => returnToPreviousScreen('/')} hitSlop={8}>
          <ArrowLeft size={22} strokeWidth={2.3} color={brand.paper} />
        </Pressable>
        <Text style={styles.topTitle}>Layover</Text>
        <View style={styles.topEnd} />
      </View>{warning.over ? <ScrollView keyboardShouldPersistTaps="handled" style={[styles.over, { top: insets.top + avatar.s44 + 16 }]} contentContainerStyle={[lay.column, styles.overBody]} testID="layover-over-the-page">{warning.card}</ScrollView> : null}{/* a warning that came while the page was being read: over the top of it, so that nothing moves */}

      <KeyboardSafeView scrollViewRef={pageList}
        contentContainerStyle={[styles.body, { paddingBottom: canEdit || returning ? dockHeight + 28 : 40 + insets.bottom }]}
        scrollViewProps={{
          style: [styles.scroll, Platform.OS === 'web' && ({ scrollPaddingBottom: dockHeight + 12 } as object) /* the keyboard stops above the dock */],
          showsVerticalScrollIndicator: true, onScroll: warning.onScroll, scrollEventThrottle: 100, testID: 'layover-page',
          refreshControl: <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} tintColor={brand.paper} />,
        }}
      >
        <View style={styles.sky}>
        <View style={[lay.column, styles.signs]}>
        {warning.over ? null : warning.card}{!canEdit && (
          <View style={styles.endedBanner}>
            <Text style={styles.endedText}>
              {returning ? backAtAirport ? 'You are back at the airport. The plan is closed.' : 'You have started your way back to the airport. The plan is closed.' : `${endedWords(session.status)}. You can still read this page, but the plan can no longer be changed.`}
            </Text>{layoverPostcardOffered(session.status) ? (<Pressable onPress={() => router.push(layoverPostcardHref(session.id) as any)} accessibilityRole="button" testID="layover-make-postcard" style={press(lay.main)}><Text style={lay.mainText}>Make a postcard of this layover</Text></Pressable>) : null}{/* census-layover L275: offered for a COMPLETED layover only */}
          </View>
        )}

        {/* §15 "the fastest return route is primary": when the certified posture
            says so (RETURN_NOW / CONNECTION_AT_RISK), the abort card is hoisted
            above the hero instead of sitting with the plan. Nothing is hidden —
            position is the only thing that changes. */}
        {returnCardFirst && returnCard}{returnCardFirst ? <LayoverPinnedTerminalCard terminalInfo={overview.airport?.terminalInfo ?? null} airportCode={overview.airport?.iataCode ?? null} /> : null}{/* §15 L143 / §13 L120: in the return posture the curated terminal/gate context is PINNED under the return card (null when the airport has no checked topology — the card says so) */}
        </View>

        <LayoverHero airport={airport} session={session} window={win} localTimes={localTimes} nowMs={nowMs} verdict={advice?.verdict} due={returnCardFirst} back={backAtAirport} off={flight.off} late={flight.late} flightNews={returnCardFirst || !canReport ? undefined : flightNews('ink')} />
        <View style={[lay.column, styles.signs]}>
        {/* §24 L265 — a reminder that no longer matches the certified deadline,
            said out loud. Below the material threshold the server answers
            `keep` and nothing renders, which is the suppression half of the
            same requirement: a two-minute drift must not produce a banner any
            more than it should produce a notification. */}
        {reminderDrift && reminderStale ? (
          <Pressable
            style={press(styles.driftCard)}
            testID="reminder-drift"
            accessibilityRole="button"
            onPress={reminderDrift.action === 'reschedule' ? handleReminder : undefined}
            disabled={reminderDrift.action !== 'reschedule' || reminderBusy}
          >
            <Text style={styles.driftTitle} testID="reminder-drift-title">
              {reminderDrift.action === 'cancel'
                ? 'Your reminder can no longer warn you'
                : 'Your reminder is out of date'}
            </Text>
            <Text style={styles.driftBody} testID="reminder-drift-body">
              {reminderDrift.action === 'cancel'
                ? 'Your flight moved and the moment it was set for has passed. Watch the countdown above.'
                : `Your flight moved by ${Math.abs(reminderDrift.driftMinutes)} min. Tap to set it for ${fmtClock(reminderDrift.firesAt, airport.timezone)} instead.`}
            </Text>
          </Pressable>
        ) : null}
        <LayoverReentryCard reentry={overview.reentry} timezone={airport.timezone} nowMs={nowMs} />{/* census L43: back at the airport, gate context replaces exploration. */}
        </View></View>
        {/* §2.1/§22 (census L9, L250): the card says which rung of the fallback
            ladder these minutes came off. The server derives it from the
            certified record; this screen only forwards it. */}
        <CanILeaveCard
          advice={advice}
          window={win}
          airport={airport}
          airportIntelligence={overview.airportIntelligence ?? null} closed={asked === 'open' ? null : asked} nowMs={nowMs}
        />

        <View style={[lay.column, styles.page]}>
        <View style={styles.first}>
        <LayoverAnswerChangesCard sessionId={session.id} snapshotId={overview.snapshotId} persisted={overview.persisted} timezone={airport.timezone} />{/* census L190: what changed since the answer this traveller last acknowledged. It says when the hour to be back by has moved, so it stands directly under the answer, not with the records at the end. */}
        {alertsLine ? (
          <View style={styles.alerts} testID="layover-return-alerts">
            <View style={styles.alertsRow}>
              <Bell size={20} strokeWidth={2.2} color={brand.ink} />
              <Text style={styles.alertsText} testID="layover-return-alerts-text">{alertsLine}</Text>
            </View>
            {returnAlerts?.state === 'permission_not_asked' ? (
              <Pressable
                accessibilityRole="button"
                testID="layover-return-alerts-enable"
                onPress={handleReminder}
                disabled={reminderBusy} style={press(lay.second)}
              >
                <Text style={lay.secondText}>Turn on return alerts</Text>
              </Pressable>
            ) : null}
            {returnAlerts?.state === 'permission_denied' ? (
              <Pressable accessibilityRole="button" testID="layover-return-alerts-settings" style={press(lay.second)} onPress={() => { Linking.openSettings().catch(() => showToast('Settings could not be opened.')); }}>
                <Text style={lay.secondText}>Open Settings</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        <LayoverConstraintsCard folded sessionId={session.id} canEdit={!!canEdit} refreshKey={dataEpoch} onChanged={() => load(true)} creationNotice={typeof constraintsAtStart === 'string' ? constraintsAtStart : null} />{/* §4/§5/§12.1 (census L22, L35, L49): the declared bags and connection, and the one question when the answer could change the verdict. */}
        </View>

        {flightFirst && flightChapter}

        <Chapter><LayoverPlanSection
          sessionId={session.id}
          stops={stops}
          planFit={planFit}
          timezone={airport.timezone}
          canEdit={!!canEdit}
          onChanged={onStopsChanged}
          onError={showToast}
        /><LayoverExperiencePlanCard sessionId={session.id} stops={stops} timezone={airport.timezone} canStart={session.status === 'active' && !!canEdit} refreshKey={dataEpoch} onChanged={() => { void load(true); }} /></Chapter>

        {/* §15.1 "every active landside plan must expose RETURN TO AIRPORT" —
            directly under the plan it cancels. */}
        <Chapter title={returnCardFirst ? undefined : 'The way back'}>{!returnCardFirst && returnCard}<LayoverJourneyCard journey={journey} status={session.status} tripId={session.tripId} timezone={airport.timezone} place={city ?? airport.iataCode} warned={warning.stands} />{/* the trip around this layover and the way back to it: below the return card in both postures. What must not be missed about its flights stands at the top of the page. */}</Chapter>

        {explorationCollapsed ? (<><LayoverCrewLocationCard sessionId={session.id} timezone={airport.timezone} refreshKey={dataEpoch} only="mine" />{/* and while the crew is collapsed */}
          <View style={lay.panel} testID="layover-exploration-collapsed">
            <Text style={styles.collapsedTitle} testID="layover-exploration-collapsed-title">
              {over ? 'This layover is over' : backAtAirport ? 'You are back at the airport' : moment === 'left' ? 'Your departure time has passed' : overview.safeReturn?.returnState === 'CONNECTION_AT_RISK'
                ? 'Your connection is at risk'
                : "It's time to head back"}
            </Text>
            <Text style={lay.body}>
              {moment !== 'out' ? 'Ideas, the map and people nearby are put away.'
                : 'Ideas, the map and people nearby are collapsed while you return. The return card above has your deadline.'}
            </Text>
            <Pressable accessibilityRole="button"
              style={press(lay.second)}
              onPress={() => setShowExploration(true)}
              testID="layover-exploration-show-anyway"
            >
              <Text style={lay.secondText}>Show them anyway</Text>
            </Pressable>
          </View></>
        ) : (
          <View style={styles.exploration} testID="layover-exploration"><LayoverObjectiveIntentCard sessionId={session.id} places={recs} editable={session.status === 'active'} onChanged={() => { void load(true); }} />
            <LayoverCurrentPositionCard sessionId={session.id} recs={recs} timezone={airport?.timezone ?? null} enabled={!!canEdit} /><LayoverRecsSection
              recs={recs}
              loading={recsLoading}
              error={recsError}
              onRetry={() => { setRecsLoading(true); void load(true); }}
              canPlan={!!canEdit}
              addedRecIds={addedRecIds}
              addingRecId={addingRecId}
              onAddToPlan={handleAddRec} landsideSuppression={recsLandside}
            />
            {/* §13 L116/L117/L119/L121/L122/L125/L126 — the map's three server
                inputs, all of which the server was ALREADY publishing and this
                screen was dropping on the floor:

                  `overview.safeEnvelope`   the certified §8 geometry (L63)
                  `rec.feasibility`         the per-candidate band (L122)
                  `overview.offlineBundle`  certifiedAt / staleAfter (L126)

                `candidateFeasibility` is keyed by RECOMMENDATION id because
                that is what a plan stop carries (`stop.recommendationId`), and
                because L122 names the recommendation contract as the source. A
                stop a traveller typed in themselves has no key here and the
                card renders it as unmeasured — which is the truth, and is not
                the same as unblocked. */}
            <LayoverMapCard
              airport={airport}
              stops={stops}
              airportReturn={airportReturn}
              envelope={overview.safeEnvelope ?? null} envelopeGate={overview.safeEnvelopeGate ?? null}
              candidateFeasibility={candidateFeasibility} routedMap={routedMap} currentSnapshotId={comparableOverviewSnapshotId(overview)}
              offline={overview.offlineBundle ?? null} crewLocations={crewLoc && crewLoc.ok && crewLoc.available && crewLoc.inCrew ? crewLoc.crewmates : null} /* census-layover L124: the SAME read the crew location card landed; feature off, no crew or a failed read is null */
              nowMs={nowMs} budgetChips={overview.mapBudgetChips ?? null} sessionId={id ?? null} /* census-layover L118: the server-offered time-budget chips; each press is a server simulation */
            />
            {/* The overview's `othersInCity` is a SECOND count, from the
                overview route's own `disclosePresence` call. It stays as the
                fallback it always was, and it is passed in UNGUARDED on
                purpose: `degraded` and `withheld` travel with it, and the card
                is the one place that decides whether a count may be claimed
                (`LayoverPeopleSection`, `unmeasured` / `withheldByChoice`). A
                second copy of that decision here was behaviourally identical
                and untestable — a surviving mutation, which is the signal that
                a branch is not load-bearing. One decision, in one place. */}
            <LayoverPeopleSection
              city={city ?? null}
              shareEnabled={overview.share.enabled}
              shareBusy={shareBusy}
              presence={{ ...presence, count: presence.count || (overview.share.othersInCity ?? 0) }}
              buddies={buddies}
              canEdit={!!canEdit} canStop={sessionStatus === 'returning'}
              onToggleShare={handleToggleShare}
              onOpenBuddy={(b, context) => router.push({ pathname: '/(rent-a-buddy)/checkout', params: { buddyId: b.id, ...context } } as any)} intentsEnabled={overview.share.intentsEnabled === true} sessionId={id ?? null}
            /><LayoverMutualDiscoveryCard sessionId={session.id} refreshKey={dataEpoch} />{/* census-layover L130 — §14 L2 mutual discovery: a per-pair consent (3875). A SIBLING of the people section (its own read); draws nothing while the server's flag is off */}

            {/* §25.2 L269 — Layover Discovery. `getLayoverGems` and
                `GET /hidden-gems/layover-safe` had NO caller under `app/layover/`
                for several census passes, so `layover_discovery_mode_enabled`
                (migration 2971) had nothing to turn on. This is the consumer.

                `availableMinutes` is the SERVER's certified
                `window.usableMinutes` — the same figure every other surface
                shows — and not a span this screen subtracts from a clock. The
                card states each gem's own `minimum_layover_minutes` and
                compares it with nothing; the route already filtered on it, and
                a second feasibility answer about the same layover is the defect
                `LayoverReturnPanel.tsx` was deleted at `a718beb5` for.

                It sits INSIDE the exploration block, so the certified posture
                collapses it at RETURN_NOW along with the recommendations, the
                map and the people. An invitation to leave the airport is the
                last thing that should outlive that posture. */}
            <LayoverDiscoveryCard
              availableMinutes={overview.window.usableMinutes}
              city={city ?? null}
              refreshKey={dataEpoch}
            />

            {/* §14 L28/L29/L131 — the crew. Placed with the other people, and
                therefore inside the exploration block, which means it collapses
                with it at RETURN_NOW. That is the certified posture doing its
                job: at RETURN_NOW the default answer is the airport, and
                "collapsed" is one press from open, not hidden. */}
            <LayoverCrewSection
              sessionId={session.id}
              timezone={airport.timezone}
              refreshKey={dataEpoch}
            /><LayoverCrewLocationCard sessionId={session.id} timezone={airport.timezone} refreshKey={dataEpoch} onRead={setCrewLoc} />{/* census-layover L132 — §14 L4 temporary location. A SIBLING of the crew section, never inside it (its own read would join the section's fetches); it draws nothing unless the server says the feature is on and this traveller is in a crew */}<LayoverCrewPlanCard sessionId={session.id} timezone={airport.timezone} refreshKey={dataEpoch} />{/* census-layover L134/L135 — §14.1 explicit split plans, certified against every member branch by the server (3872); a SIBLING, drawn only when the flag is on and this traveller is in a crew */}
          </View>
        )}

        {/* Compass is the EXPLAINER, not an exploration affordance, so it sits
            outside the block above and stays mounted in every posture. */}
        <LayoverCompassCard sessionId={session.id} timezone={airport.timezone} onReplanned={() => { void load(true); }} />

        <Chapter title="At the airport"><AirportEssentialsCard countryCode={airport.countryCode} countryName={airport.country !== 'Unknown' ? airport.country : undefined} />

        {/* §10 L82 — the traveller observation channel's submission surface.
            Placed directly under the essentials because it answers the same
            question ("what is this airport like right now") with the one kind
            of evidence no feed in this tree carries: somebody standing in it. */}
        <AirportConditionsCard sessionId={session.id} refreshKey={dataEpoch} /></Chapter>

        {!flightFirst && flightChapter}

        <Chapter><LayoverTimingEvidenceCard estimates={overview.estimates} /><LayoverDecisionRecordCard sessionId={session.id} snapshotId={overview.snapshotId} persisted={overview.persisted} engineVersion={overview.certification?.engineVersion ?? advice.engineVersion ?? null} timezone={airport.timezone} /></Chapter>
        </View>
      </KeyboardSafeView>


      {/* Sticky footer.

          §5 L42: *"RETURN_SOON → RETURN_NOW … side effect = switch primary CTA
          to Return to Airport."* The primary slot held "Remind me" in every
          posture, which is the wrong offer at the one moment it matters: a
          reminder is a promise about the future, and the future has arrived.
          The switch is keyed on the SERVER's `returnRoutePrimary` — the same
          certified boolean that hoists the abort card — so the footer and the
          layout cannot disagree, and nothing here re-derives a state from a
          clock. It fires the screen's one abort controller, so the RETURN
          CONTRACT still appears in exactly one place: the card above, which is
          hoisted to the top in this very posture. */}
      {(canEdit || returning) && (
        <View style={[styles.dock, { paddingBottom: insets.bottom + 12 }]} onLayout={(e) => setDockHeight(e.nativeEvent.layout.height)}>
        <View style={[lay.column, styles.dockIn]}>
          <View style={styles.dockTop}>
            <Text style={styles.dockName} testID="layover-dock-hour">{dockWords.name}{' '}<Text style={styles.dockTime}>{inOnePiece(dockWords.at)}</Text></Text>
            {canEdit ? <Pressable accessibilityRole="button" accessibilityLabel="End this layover" accessibilityState={{ busy: endBusy }}
              style={press(styles.dockEnd, endBusy && lay.off)}
              onPress={confirmEnd}
              disabled={endBusy}
              testID="layover-end-open"
            >
              <Text style={[lay.secondText, styles.onInkText]}>End</Text>
            </Pressable> : null}
          </View>
          {dock.main || dock.side ? <View style={styles.dockRow}>{/* `dockButtons`: back at the airport nobody is sent there, and on the way back the directions stand alone */}
          {dock.main === null ? null : dock.main === 'return' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Return to airport now"
              accessibilityState={{ disabled: returnAbort.busy, busy: returnAbort.busy }}
              style={press(lay.main, styles.dockMain, returnAbort.busy && lay.off)}
              onPress={returnAbort.run}
              disabled={returnAbort.busy}
              testID="layover-footer-return-now"
            >
              {returnAbort.busy
                ? <ActivityIndicator size="small" color={brand.ink} />
                : <Plane size={21} strokeWidth={2.4} color={brand.ink} style={styles.dockIcon} />}
              <Text style={lay.mainText}>Return to airport</Text>
            </Pressable>
          ) : dock.main === 'directions' ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`Directions to ${overview.airport.iataCode ?? 'the airport'}`} style={press(lay.main, styles.dockMain)} onPress={toAirport} testID="layover-footer-directions">
              <Navigation size={21} strokeWidth={2.4} color={brand.ink} style={styles.dockIcon} />
              <Text style={lay.mainText}>Directions</Text>
            </Pressable>
          ) : (
            <Pressable accessibilityRole="button" accessibilityLabel={reminderStale ? 'Reminder out of date' : reminderSet ? 'Reminder set' : 'Remind me'} accessibilityState={{ busy: reminderBusy }}
              style={press(lay.main, styles.dockMain, reminderSet && styles.dockSet, reminderBusy && lay.off)}
              onPress={handleReminder}
              disabled={reminderBusy}
              testID="layover-remind-me"
            >
              {/* A stale reminder is NOT a set reminder. The ringing bell and the
                  words "Reminder set" were the screen's assertion that a
                  warning was in place, and it kept making it after the flight
                  moved out from under it (census L265). A phone that may
                  not warn has no reminder either, whatever the server keeps. */}
              {reminderSet
                ? <BellRing size={21} strokeWidth={2.4} color={brand.ink} style={styles.dockIcon} />
                : <Bell size={21} strokeWidth={2.4} color={brand.ink} style={styles.dockIcon} />}
              <Text style={lay.mainText}>
                {reminderStale
                  ? 'Reminder out of date'
                  : reminderSet ? 'Reminder set' : 'Remind me'}
              </Text>
            </Pressable>
          )}
          {/* census-layover L120: "at RETURN_NOW … suppress exploration-first
              affordances and prioritise airport route". In the return posture
              the exploration offer (asking locals) gives its slot to directions
              to THIS airport, routed by the phone's own maps app from where the
              traveller is — the app reads no location to do it. Keyed on the
              same certified `returnRoutePrimary` as the switch beside it; an
              airport with no coordinate keeps the old slot rather than guess. */}
          {dock.side === null ? null : dock.side === 'directions' && airportPoint ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Directions to ${overview.airport.iataCode ?? 'the airport'}`}
              style={press(lay.second, styles.onInk, styles.dockSecond)}
              onPress={toAirport}
              testID="layover-footer-directions"
            >
              <Navigation size={20} strokeWidth={2.2} color={brand.paper} style={styles.dockIcon} />
              <Text style={[lay.secondText, styles.onInkText]}>Directions</Text>
            </Pressable>
          ) : (
            <Pressable accessibilityRole="button" accessibilityLabel="Ask locals" accessibilityState={{ busy: askBusy, disabled: askBusy }} disabled={askBusy} style={press(lay.second, styles.onInk, styles.dockSecond, askBusy && lay.off)} onPress={handleTelegraph} testID="layover-footer-ask-locals">
              <Send size={20} strokeWidth={2.2} color={brand.paper} style={styles.dockIcon} />
              <Text style={[lay.secondText, styles.onInkText]}>Ask locals</Text>
            </Pressable>
          )}
          </View> : null}
        </View></View>
      )}

      {/* §17.1 L165 — the explanation, in front of the OS dialog rather than
          after it. "Not now" leaves the permission untouched: declining the
          EXPLANATION must not be turned into declining the permission, because
          the OS remembers the second answer and not the first. */}
      <ConfirmSheet
        visible={notifRationaleOpen}
        title="Let us warn you when to head back"
        body={
          `Your safe return time can move while you're out: a longer security queue, ` +
          `traffic, or a flight change. A notification is the only way we can tell you ` +
          `once you've put your phone away. Your phone will ask next; we only use it for ` +
          `this layover's return warnings.`
        }
        confirmLabel="Continue"
        cancelLabel="Not now"
        onConfirm={() => { setNotifRationaleOpen(false); void scheduleReminder(); }}
        onCancel={() => setNotifRationaleOpen(false)}
      />

      {/* §3 L19 / §17 L162 — outcome and election, asked once, on both platforms. */}
      <LayoverEndSheet
        visible={endConfirmOpen}
        stampCity={city}
        busy={endBusy}
        onEnd={doEndLayover}
        onCancel={() => setEndConfirmOpen(false)}
      />

      {toast && (
        <View style={[styles.toast, { bottom: canEdit || returning ? dockHeight + 14 : insets.bottom + 24 }]}>
          <Text style={styles.toastText} accessibilityLiveRegion="polite">{toast}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // The page is white; ink is what shows above it while it is pulled down.
  container: { flex: 1, backgroundColor: brand.ink },
  topBar:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 8, backgroundColor: brand.ink },
  backBtn:   { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.inkLine, alignItems: 'center', justifyContent: 'center' },
  topTitle:  { ...voice.button, fontSize: 17, color: brand.paper }, over: { position: 'absolute', left: 0, right: 0, zIndex: 10, maxHeight: '75%' }, overBody: { paddingHorizontal: GUTTER, paddingVertical: 8 },
  topEnd:    { width: avatar.s44 },
  scroll:    { backgroundColor: brand.ink },
  body:      { flexGrow: 1, backgroundColor: brand.paper },
  sky:       { backgroundColor: brand.ink },
  signs:     { paddingHorizontal: GUTTER, gap: 12 },
  page:      { paddingHorizontal: GUTTER, paddingTop: 12, gap: 40 },
  exploration: { gap: 40 },

  centerFill:{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink, padding: 24, gap: 18 },
  loadingText: { ...voice.card, color: brand.paper, textAlign: 'center' },
  // The failure screen scrolls, because the offline map makes it taller than a phone (census-layover L126).
  failureScroll: { flex: 1, backgroundColor: brand.ink }, failureContent: { flexGrow: 1, backgroundColor: brand.paper, paddingBottom: 40 }, offlineMap: { alignSelf: 'stretch' },
  failTop:   { backgroundColor: brand.ink, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  failWords: { paddingHorizontal: GUTTER, paddingBottom: 28, gap: 14 },
  failTitle: { ...displayText(36), color: brand.paper },
  failText:  { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.paper },
  failBody:  { paddingHorizontal: GUTTER, paddingTop: 20, gap: 14 },
  // census L150 — the persisted deadline on the failure screen: the largest
  // thing on it, and its age in the orange band under it.
  cachedDeadline:      { gap: 4, marginTop: 10 },
  cachedDeadlineLabel: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.onInk },
  cachedDeadlineTime:  { ...displayText(60), color: brand.accent, marginBottom: 10 }, passed: { fontSize: 20, lineHeight: 26, fontWeight: '800', letterSpacing: -0.45, color: brand.paper, marginBottom: 12 },

  endedBanner: { backgroundColor: brand.inkLine, borderRadius: corner.card, padding: 20, gap: 16, marginTop: 8 },
  endedText: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.paper },
  collapsedTitle: { ...voice.card, color: brand.ink },

  // Secondary buttons on ink.
  onInk:     { backgroundColor: brand.inkLine },
  onInkText: { color: brand.paper },

  // The way back stays in sight: its hour above the buttons, whatever part of the page is being read.
  dock:      { position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: 12, backgroundColor: brand.ink, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, borderWidth: 1, borderBottomWidth: 0, borderColor: brand.inkLine },
  dockIn:    { paddingHorizontal: GUTTER, gap: 10 },
  dockTop:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  dockName:  { flex: 1, fontSize: 15, lineHeight: 28, fontWeight: '700', letterSpacing: -0.25, color: brand.onInk },
  dockTime:  { fontSize: 24, fontWeight: '900', letterSpacing: -0.9, color: brand.accent, fontVariant: ['tabular-nums'] },
  dockEnd:   { minHeight: 44, minWidth: 64, borderRadius: 22, paddingHorizontal: 18, paddingVertical: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.inkLine },
  dockRow:   { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, dockIcon: { flexShrink: 0 }, // both on one row of the smallest phone; in large print the second takes a row of its own
  dockMain:  { flexGrow: 4, flexShrink: 1, flexBasis: 128, minHeight: 54, gap: 7, paddingHorizontal: 9, paddingVertical: 12 },
  dockSet:   { backgroundColor: brand.paper },
  dockSecond:{ flexGrow: 1, flexShrink: 0, minHeight: 54, gap: 7, borderRadius: 27, paddingHorizontal: 10 },

  driftCard:  { ...lay.alarm, borderRadius: corner.tile, padding: 18, gap: 4, marginBottom: 14 },
  driftTitle: { ...voice.card, color: brand.ink },
  driftBody:  { ...lay.noticeText, flex: undefined },
  first:      { gap: 12 },
  alerts:     { ...lay.panel, gap: 14 },
  alertsRow:  { flexDirection: 'row', alignItems: 'flex-start', gap: 11 },
  alertsText: { flex: 1, fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.ink },

  toast:     { position: 'absolute', alignSelf: 'center', width: '88%', maxWidth: 480, backgroundColor: brand.paper, borderRadius: 24, paddingHorizontal: 20, paddingVertical: 15, alignItems: 'center', shadowColor: '#000', shadowOpacity: 0.28, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 10 },
  toastText: { ...voice.button, color: brand.ink, textAlign: 'center' },
});

// census-layover L275 — the postcard half of §25. Imported at the TAIL so no cited line moves; ESM hoists imports.
// LP-2: NOT the composer. The composer reaches the photo picker and L168's guard forbids that from this surface;
// the postcard is handed to Passport by route, with the layover id only.
import { layoverPostcardOffered, layoverPostcardHref } from '../../src/components/layover/layoverPostcard';
// census-layover L148/L149/L231 — §15.2 disruption reporting. Imported at the TAIL so no cited line moves; ESM hoists imports.
import { LayoverDisruptionCard } from '../../src/components/layover/LayoverDisruptionCard'; import { flightRecord, overviewDisruptionOf } from '../../src/components/layover/layoverDisruptionView.ts'; import { clockWithDay, dayAhead, tripHasOldFlight } from '../../src/components/layover/layoverNewFlight.ts'; import { LayoverFlightNews, type NewsGround } from '../../src/components/layover/LayoverFlightNews.tsx'; import { goToPart } from '../../src/components/layover/goToPart.ts';
// census-layover L189/L191 — Portava's stored record of the answer, explained and re-checked. Imported at the TAIL so no cited line moves; ESM hoists imports.
import { LayoverDecisionRecordCard } from '../../src/components/layover/LayoverDecisionRecordCard';

import { buildRoutedMapData, routedMapForPlan, comparableOverviewSnapshotId, type RoutedMapData } from '../../src/lib/layoverRoutedMap.ts';
import { useRoutedMapRefresh } from '../../src/components/layover/useRoutedMapRefresh.ts';
import { LayoverCachedAbortRoute } from '../../src/components/layover/LayoverCachedAbortRoute.tsx';
import { LayoverCachedExperience } from '../../src/components/layover/LayoverCachedExperience.tsx';
import { LayoverObjectiveIntentCard } from '../../src/components/layover/LayoverObjectiveIntentCard.tsx';
import { LayoverTimingEvidenceCard } from '../../src/components/layover/LayoverTimingEvidenceCard.tsx';
import { LayoverCurrentPositionCard } from '../../src/components/layover/LayoverCurrentPositionCard.tsx';
import { LayoverAnswerChangesCard } from '../../src/components/layover/LayoverAnswerChangesCard.tsx';
import { LayoverReentryCard } from '../../src/components/layover/LayoverReentryCard.tsx'; import { LayoverJourneyCard } from '../../src/components/layover/LayoverJourneyCard.tsx'; import { useFlightWarning } from '../../src/components/layover/LayoverFlightWarning.tsx'; import { useLayoverJourney } from '../../src/features/trips/layover/useLayoverJourney.ts';
import { candidateFeasibilityByRecId } from '../../src/components/layover/layoverServedContract.ts';

import { clearLayoverOfflineStorage, layoverAccountRevision } from '../../src/lib/layoverOfflineStorage.ts'; import { useAccountKey } from '../../src/hooks/useAccountKey.ts';

// Persist the same certified schedule on pull, resume, polling and disruption.
// Keep the server's timestamps. Never attach geometry from a different answer.
function cachePlan(id: string, overview: LayoverOverview, map: RoutedMapData | null) {
  const snapshot = comparableOverviewSnapshotId(overview);
  void cacheCertifiedPlan(id, overview.offlineBundle, overview.safeEnvelope ?? null, {
    usableMinutes: overview.window.usableMinutes,
    departureTime: overview.session.departureTime,
    boardingTime: overview.session.boardingTime ?? null,
  }, map && (!snapshot || snapshot === map.snapshotId)
    ? routedMapForPlan(map, overview.stops.map(s => s.recommendationId)) : null);
}
