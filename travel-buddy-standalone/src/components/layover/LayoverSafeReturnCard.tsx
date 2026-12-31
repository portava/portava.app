/**
 * LayoverSafeReturnCard — §15 Safe Return posture and §15.1 the one-tap abort.
 *
 * ── WHAT THIS SURFACES, AND FROM WHERE ───────────────────────────────────────
 *   overview.safeReturn      → the posture headline and the abort control
 *   overview.offlineBundle   → whether the deadline may be shown as live truth
 *   overview.certification   → when the answer was computed, and by which rules
 *   POST …/return-now        → the return contract the abort hands back
 *
 * ── THE FAILURE PATH IS NOT AN ERROR PATH ────────────────────────────────────
 * A half-failed abort answers 500 with `ok:false` and STILL carries
 * `returnContract` + `posture`. This component renders the contract on that
 * path exactly as it does on success, with the server's message above it. The
 * one instruction that must survive a partial failure is "head to the airport
 * now", and a generic error toast destroys it.
 *
 * ── STALENESS IS A LABEL, NOT A HIDE ─────────────────────────────────────────
 * Past `offlineBundle.staleAfter` the deadline is captioned as LAST CERTIFIED
 * with its age. It is never removed: an old deadline the traveller can judge
 * beats no deadline. See layoverReturnFacts.describeDeadline.
 *
 * ── NOT DECIDED HERE ─────────────────────────────────────────────────────────
 * Who warns when it is time to go back (the server, and the phone as a backup;
 * layoverReturnAlerts.ts): this component neither schedules nor requests a
 * notification. The dashboard's return alerts and its "Remind me" own that.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { AlertTriangle, CheckCircle2, Navigation, PlaneTakeoff, ShieldCheck, WifiOff } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts'; import { color } from '../../theme/tokens.ts'; import { TicketTear } from '../ui/Ticket.tsx'; import { figureSize } from '../../features/trips/layover/layoverLook.tsx'; import { COLUMN, GUTTER, lay, press, WARN } from './layoverKit.tsx';
import { type LayoverOverview } from '../../services/layover.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import type { SafeReturnAbortController } from './useSafeReturnAbort.ts';
import {
  describeAbortEffects,
  describeCrewMeetingPoint,
  describeCrewNotification,
  describeDeadline, closeFailedWords, closePlanWords, momentWords, nothingToCancel, planeMayWait, postureDue, postureNow, reportAhead, reportedBack, reportNotSaved, returnHourName, returnMoment, // where somebody stands: one rule with the clock, the dock and the answer
  postureHeadline,
  statusCapabilityNote,
  summarizeCertification,
  type PostureTone,
} from './layoverReturnFacts.ts';
import { airportHourWords, fmtClock, fmtDur, inOnePiece, legMinutesWords, returnStateWords, travelModeWords } from './layoverFormat.ts'; import { LayoverCheckpointControl, checkpointCapability, reportFor, type KeptReport } from './LayoverCheckpointControl.tsx'; import { LayoverCrewAbortToggle } from './LayoverCrewAbortToggle.tsx'; // census-layover L144; same line, so no cited line moves

interface Props {
  overview: LayoverOverview;
  nowMs: number;
  /** Only an ACTIVE session can be aborted — the server rejects the rest. */
  canAbort: boolean;
  /**
   * The abort, owned by the screen (`useSafeReturnAbort`) so that the footer
   * CTA and the map's airport element can fire the SAME one — census L42 and
   * L123. This card is still the only place the return CONTRACT is rendered,
   * which is what §13.4 said a second control must not cost.
   */
  abort: SafeReturnAbortController; /** The traveler reported leaving or being back here, and the report was stored. */ onReported?: () => void; /** Opens the directions to the airport. Given only while no dock has them (`cardHasDirections`). */ onDirections?: () => void; /** The short way to "Your flight", while this card stands above the clock that has it otherwise. */ flightNews?: (on: NewsGround) => React.ReactNode;
}

/** With time in hand the upper part of the ticket is ink. From "head back soon" on it is the full orange, and it stays that. */
const ALARM: { ground: string; words: string; quiet: string; figure: string; tear: string } = { ground: brand.orange, words: brand.ink, quiet: brand.ink, figure: brand.ink, tear: '#7E2414' };
const TONE: Record<PostureTone, typeof ALARM> = {
  calm: { ground: brand.ink, words: brand.paper, quiet: brand.onInk, figure: brand.accent, tear: '#5A5A62' },
  warn: ALARM,
  urgent: ALARM,
  critical: ALARM,
};
/** Above the clock the card lies on ink itself, and has to stand out from it. */
const CALM_ON_INK: typeof ALARM = { ...TONE.calm, ground: brand.inkLine };

export function LayoverSafeReturnCard({ overview, nowMs, canAbort, abort: controller, onReported, onDirections, flightNews }: Props) {
  const busy = controller.busy; const [report, setReport] = React.useState<{ type: TravellerCheckpointType; how: 'stored' | 'refused' | 'unsure' } | null>(null), behind = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined); const stored = (type: TravellerCheckpointType) => { setReport(null); clearTimeout(behind.current); behind.current = setTimeout(() => setReport({ type, how: 'stored' }), PAGE_FOLLOWS_MS); onReported?.(); }, notStored = (type: TravellerCheckpointType, unsure: boolean) => setReport({ type, how: unsure ? 'unsure' : 'refused' });
  const abort = controller.state;
  const handleReturnNow = controller.run;

  const tz = overview.airport.timezone ?? overview.localTimes.timezone;
  const deadline = describeDeadline(overview.offlineBundle, overview.window.hardReturnTime, nowMs);
  const posture = postureNow({ read: overview.safeReturn, readAt: overview.certification?.computedAt, pressed: abort?.posture, pressedAt: abort?.contract?.certification?.computedAt, hardReturnTime: deadline.hardReturnTime, nowMs });
  const { session } = overview, back = reportedBack(overview.reentry), flight = flightRecord({ disruption: overviewDisruptionOf(overview.disruption), reentry: overview.reentry, departureTime: session.departureTime, nowMs });
  const waits = planeMayWait({ departureTime: session.departureTime, nowMs, late: flight.late }), moment = returnMoment({ status: session.status, back: back !== null, departureTime: session.departureTime, nowMs, late: flight.late }), said = momentWords({ moment, status: session.status, reported: back && isInstant(back.at) ? inOnePiece(fmtClock(back.at, tz)) : null, ...flight, waits, clocks: overview.airport.iataCode !== 'UNK' });
  const closing = closePlanWords({ status: session.status, back: back !== null, stopsOutside: overview.stops.filter((s) => !s.insideAirport).length }), headline = { ...postureHeadline(posture, session.status === 'returning', canAbort), actionLabel: closing.label };
  const calm = flightNews ? CALM_ON_INK : TONE.calm, tone = said || headline.tone === 'calm' ? calm : TONE[headline.tone], { width, fontScale } = useWindowDimensions(); // the alarm is for somebody who is still out
  const body = said ? said.body : `${headline.body}${waits ? ' A delay is recorded, so your plane may still be there.' : ''}${flight.off ? ` Your flight is recorded as cancelled${/talk to your airline/.test(headline.body) ? '.' : ': talk to your airline.'}` : ''}`, takesReports = session.status === 'active' || (session.status as string) === 'returning';
  React.useEffect(() => { setReport(null); return () => clearTimeout(behind.current); }, [session.id, back?.at]); // the page follows: with this report, with one whose answer was lost, or with one from another phone
  const backAt = deadline.hardReturnLocal ? airportHourWords(deadline.hardReturnLocal) : fmtClock(deadline.hardReturnTime, tz);
  const cert = summarizeCertification(overview.certification), backDay = dayAhead(deadline.hardReturnTime, tz, nowMs), flightDay = dayAhead(session.departureTime, tz, nowMs);
  // §16 L154 — the cached crew meeting point. Always a sentence: available or
  // not, an offline capability says which, because a blank line reads as "fine".
  const crewPoint = describeCrewMeetingPoint(overview.offlineBundle);

  const contract = abort?.contract ?? null, contractLeft = minutesUntil(contract?.hardReturnTime, nowMs) ?? contract?.minutesToHardReturn ?? 0; // counted now, not when the button was pressed
  const outcome = abort?.outcome ?? null;
  /**
   * §15.1 L144 — what the server says happened to the crew, read off the
   * fields rather than re-derived and rendered only on the path that carries
   * them. A PARTIAL abort's 500 body is not an `AbortResult`; since L144 it carries
   * both fields too (a pre-L144 server's has neither: absence is silence here, never
   * "your crew was not told", which would be this card answering for the
   * server).
   */
  const crewNotice = outcome?.kind === 'ok' || (outcome?.kind === 'partial' && outcome.crewNotifyUnavailableReason !== undefined)
    ? describeCrewNotification({
        crewNotifiedCount: outcome.kind === 'ok' ? (outcome.result.crewNotifiedCount ?? outcome.result.crewNotified?.length ?? 0) : (outcome.crewNotifiedCount ?? 0),
        crewNotifyUnavailableReason: (outcome.kind === 'ok' ? outcome.result.crewNotifyUnavailableReason : outcome.crewNotifyUnavailableReason) ?? null, back: back !== null, noCrew: crewPoint.reason === 'not_in_crew' && deadline.standing === 'live',
      })
    : null;

  return (
    <View style={styles.card} testID="layover-safe-return-card">
      <View style={[styles.top, { backgroundColor: tone.ground }]}>
        {/* ── Posture ── */}
        <View style={styles.headRow}>
          <PlaneTakeoff size={22} strokeWidth={2.3} color={tone.words} />
          <Text style={[styles.state, { color: tone.words }]} testID="safe-return-state">
            {said?.state ?? returnStateWords(posture?.returnState ?? 'NORMAL')}
          </Text>
        </View>
        <Text style={[styles.title, { color: tone.words }]} testID="safe-return-title">{said?.title ?? headline.title}</Text>
        {body ? <Text style={[styles.body, { color: tone.quiet }]} testID="safe-return-body">{body}</Text> : null}{takesReports && report?.type === (back ? 'LANDSIDE_EXIT' : 'AIRPORT_REENTRY') ? <ReportNotice words={report.how === 'stored' ? reportAhead(report.type) : reportNotSaved(report.type, report.how === 'unsure')} saved={report.how === 'stored'} /> : null}

        {/* ── The deadline, and what we are allowed to claim about it ── */}
        {said ? <FlightHour overview={overview} moment={moment} off={flight.off} sure={flight.sure} due={postureDue(overview.safeReturn)} deadline={deadline} backAt={clockWithDay(inOnePiece(backAt), backDay)} day={flightDay} meetAt={crewPoint.label ? crewPoint.sentence : null} timezone={tz ?? null} nowMs={nowMs} /> : <View style={styles.deadlineBox}>
          <Text style={[styles.deadlineLabel, { color: tone.quiet }]}>
            {returnHourName(deadline.standing, deadline.hardReturnTime, nowMs, false, backDay)}
          </Text>
          <Text style={[displayText(figureSize(backAt, Math.min(width, COLUMN) - 2 * GUTTER - 40, fontScale, 76)), styles.deadlineTime, { color: tone.figure }]} testID="safe-return-hard-time">
            {backAt}
          </Text>
          {posture ? (
            <Text style={[styles.deadlineSub, { color: tone.words }]} testID="safe-return-minutes-left">
              {posture.minutesToHardReturn > 0
                ? `${fmtDur(posture.minutesToHardReturn)} left`
                : `${fmtDur(Math.abs(posture.minutesToHardReturn))} past your return time`}
            </Text>
          ) : null}
          {deadline.stalenessNotice ? (
            <View style={[lay.notice, styles.staleBox]}>
              <AlertTriangle size={22} strokeWidth={2.3} color={WARN} style={lay.noticeIcon} />
              <Text style={lay.noticeText} testID="safe-return-stale-notice">
                {deadline.stalenessNotice}
              </Text>
            </View>
          ) : null}
          {/* §16 L154 — inside the deadline box because it shares the deadline's
              standing: both come out of the SAME bundle, so a stale bundle's
              meeting point is last-certified for exactly the reason its deadline
              is, and the caption above governs both. Nothing here re-tests the
              staleness bound. */}
          <Text style={[styles.crewPoint, { color: tone.quiet }]} testID="safe-return-crew-meeting-point">
            {crewPoint.sentence}
          </Text>
        </View>}{flightNews ? <View style={styles.news}>{said ? null : <Text style={[styles.newsHour, { color: tone.words }]} testID="safe-return-flight-hour">{departureName({ departureTime: session.departureTime, nowMs, off: flight.off, sure: flight.sure, day: flightDay })} {airportHourWords(overview.localTimes.departureLocal)}</Text>}{flightNews(tone === calm ? 'line' : 'orange')}</View> : null}
      </View>
      <TicketTear ground={brand.paper} line="#A9A9B1" />

      <View style={styles.stub}>
      {/* ── §15.1 the control ── */}{canAbort ? <><LayoverCrewAbortToggle overview={overview} controller={controller} /><LayoverBuddyAbortToggle overview={overview} controller={controller} /></> : null}{/* census-layover L144: the traveller's own per-abort choice, offered only when the server would honour it */}
      {canAbort && closing.note ? <Text style={styles.inactiveNote} testID="safe-return-close-note">{closing.note}</Text> : null}{canAbort ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={closing.spoken}
          accessibilityState={{ disabled: busy, busy }}
          testID="return-to-airport-btn"
          style={press(closing.note ? lay.second : lay.button, !closing.note && styles.abortBtn, busy && lay.off)}
          onPress={handleReturnNow}
          disabled={busy}
        >
          {busy
            ? <ActivityIndicator size="small" color={closing.note ? brand.ink : brand.paper} />
            : <Text style={closing.note ? lay.secondText : [lay.buttonText, styles.abortBtnText]}>{headline.actionLabel}</Text>}
        </Pressable>
      ) : outcome?.kind === 'ok' ? null : (
        <Text style={styles.inactiveNote} testID="safe-return-inactive">
          {nothingToCancel({ status: session.status, moment })}
        </Text>
      )}{onDirections ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Directions to ${overview.airport.iataCode ?? 'the airport'}`} testID="safe-return-directions" style={press(lay.button, styles.abortBtn)} onPress={onDirections}>
          <Navigation size={21} strokeWidth={2.3} color={brand.paper} style={styles.icon} /><Text style={[lay.buttonText, styles.abortBtnText]}>Directions to the airport</Text>
        </Pressable>
      ) : null}

      {/* ── Outcome ── */}{canAbort && back === null && controller.runWithOrigin ? <LayoverReturnRouteAction sessionId={overview.session.id} controller={controller} /> : null}{overview.safeReturnProduct ? <LayoverReturnProduct key={overview.session.id} sessionId={overview.session.id} countryCode={overview.airport.countryCode} timezone={tz ?? null} initial={overview.safeReturnProduct} offer={moment === 'out'} onReported={stored} onNotSaved={notStored} /> : null}
      {outcome?.kind === 'partial' ? (
        <View style={[lay.notice, lay.alarm]} testID="abort-partial-notice">
          <AlertTriangle size={22} strokeWidth={2.4} color={brand.ink} style={lay.noticeIcon} />
          <Text style={lay.noticeText}>{back ? 'Your plan could not be fully cleared. Please try again.' : errorCopy(outcome.message, 'Your plan could not be fully cleared. Head to the airport now.')}</Text>
        </View>
      ) : null}
      {outcome?.kind === 'already_ended' ? (
        <View style={lay.notice} testID="abort-already-ended">
          <AlertTriangle size={22} strokeWidth={2.3} color={WARN} style={lay.noticeIcon} />
          <Text style={lay.noticeText}>{errorCopy(outcome.message, 'This layover has already ended.')}</Text>
        </View>
      ) : null}
      {outcome?.kind === 'offline' ? (
        <View style={lay.notice} testID="abort-offline">
          <WifiOff size={22} strokeWidth={2.3} color={WARN} style={lay.noticeIcon} />
          <Text style={lay.noticeText}>
            {closeFailedWords('offline', back !== null)}
          </Text>
        </View>
      ) : null}
      {outcome?.kind === 'error' ? (
        <View style={lay.notice} testID="abort-error">
          <AlertTriangle size={22} strokeWidth={2.3} color={WARN} style={lay.noticeIcon} />
          <Text style={lay.noticeText}>{closeFailedWords('error', back !== null, errorCopy(outcome.message, 'Your plan could not be closed.'))}</Text>
        </View>
      ) : null}

      {/* The contract renders identically on the success and the partial path. */}
      {contract ? (
        <View style={styles.contract} testID="return-contract">
          {outcome?.kind === 'ok' ? (
            <View style={styles.headRow}>
              <CheckCircle2 size={24} strokeWidth={2.3} color={color.success} />
              <Text style={[styles.contractHead, { color: color.success }]}>{back ? 'Your plan is closed' : `Returning to ${contract.airport.iataCode}`}</Text>
            </View>
          ) : (
            <Text style={[styles.contractHead, { color: WARN }]}>
              {back ? 'Your plan may still be open' : `Head to ${contract.airport.iataCode} now`}
            </Text>
          )}
          {moment === 'out' ? <><Text style={styles.contractTime} testID="contract-hard-time">
            {contractLeft > 0 ? 'Be back by' : 'You had to be back by'} {clockWithDay(inOnePiece(fmtClock(contract.hardReturnTime, contract.airport.timezone)), dayAhead(contract.hardReturnTime, contract.airport.timezone, nowMs))}
            {'  ·  '}
            {contractLeft > 0
              ? `${fmtDur(contractLeft)} left`
              : `${fmtDur(Math.abs(contractLeft))} past`}
          </Text>
          <Text style={styles.contractSub}>
            This keeps {contract.bufferMinutes} min in reserve before your flight.
          </Text>
          {/* Route responses retain their own server expiry beside the deadline. */}{contract.route ? <LayoverAbortRouteSummary route={contract.route} timezone={contract.airport.timezone} nowMs={nowMs} /> :
          <Text style={styles.contractSub} testID="contract-route-unavailable">
            No route guidance available here. Use your own maps app.
          </Text>}</> : null}
          {outcome?.kind === 'ok' && outcome.result.cancelledStopIds.length > 0 ? (
            <Text style={styles.contractSub} testID="contract-cancelled-count">
              {outcome.result.cancelledStopIds.length} {outcome.result.cancelledStopIds.length === 1 ? 'stop' : 'stops'}
              {' '}outside the airport cancelled.
            </Text>
          ) : null}
          {outcome?.kind === 'ok'
            ? (statusCapabilityNote(outcome.result.statusCapability, outcome.result.statusApplied)
                ? <Text style={styles.contractSub}>
                    {statusCapabilityNote(outcome.result.statusCapability, outcome.result.statusApplied)}
                  </Text>
                : null)
            : null}
          {/* §15.1 L144 — who was told about this traveller's abort. It is
              reported here; the only control is the traveller's own per-abort
              choice above (LayoverCrewAbortToggle), and whether a crew may be told at all is the owner's flag, not decided
              on the client. See `describeCrewNotification`. */}
          <BuddyAbortNotice outcome={outcome} back={back !== null} />{crewNotice ? (
            <Text style={styles.contractSub} testID="abort-crew-notice">{crewNotice}</Text>
          ) : null}
          {describeAbortEffects(
            outcome?.kind === 'ok' ? outcome.result.effects
            : outcome?.kind === 'partial' ? outcome.effects
            : [],
          ).map((line) => (
            <Text key={line} style={styles.effectLine} testID="abort-effect-line">{line}</Text>
          ))}
        </View>
      ) : null}

      {/* ── §2.1 when this answer was computed. Not a freshness claim. ── */}
      {cert ? (
        <Text style={styles.cert} testID="safe-return-certification">
          Worked out at {fmtClock(cert.computedAt, tz)}.{'\n'}For support: {cert.versionLine} · {cert.qualityLine} · inputs {cert.inputHashShort}
        </Text>
      ) : null}

      {/* census L30 / L173 — the traveller's own "left / back" reports. Rendered
          only when the overview says 2992's store is on; see LayoverCheckpointControl. */}
      {checkpointCapability(overview) === 'on' ? (
        <LayoverCheckpointControl
          sessionId={overview.session.id}
          canReport={takesReports}
          timezone={tz ?? null} backSince={back?.at ?? null}
          onReported={stored} onNotSaved={notStored}
        />
      ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // A ticket back to the airport: the deadline above the tear line, and what can be done about it below.
  card:          { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  top:           { padding: 20, paddingBottom: 14, gap: 8 },
  stub:          { paddingHorizontal: 20, paddingBottom: 20, paddingTop: 4, gap: 14 },
  headRow:       { flexDirection: 'row', alignItems: 'center', gap: 9 },
  state:         { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35 },
  title:         { ...voice.section, marginTop: 4 },
  body:          { fontSize: 16, lineHeight: 22, letterSpacing: -0.2 },

  deadlineBox:   { marginTop: 14, gap: 2 },
  deadlineLabel: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35 },
  deadlineTime:  { fontVariant: ['tabular-nums'] },
  deadlineSub:   { ...voice.card, fontVariant: ['tabular-nums'], marginTop: 2 },
  staleBox:      { marginTop: 12 },
  // Quiet, not a warning: an uncached meeting point is an honest absence, not
  // a safety signal and not an error.
  news:          { marginTop: 10, gap: 8 }, newsHour: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25 }, aside: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  crewPoint:     { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, marginTop: 10 },

  stale:         lay.warn,
  abortBtn:      { minHeight: 60, borderRadius: 30 },
  abortBtnText:  { fontSize: 18, lineHeight: 23, fontWeight: '800' },
  inactiveNote:  lay.lead,

  contract:      { ...lay.inset, gap: 8 },
  contractHead:  { ...voice.card },
  contractTime:  { ...voice.card, color: brand.ink, fontVariant: ['tabular-nums'] },
  contractSub:   lay.quiet,
  effectLine:    lay.warn,
  route:         { gap: 6 }, gate: { gap: 4, marginTop: 8 }, meet: { marginTop: 4 },
  product:       { gap: 12 },
  icon:          { flexShrink: 0 },

  cert:          { fontSize: 13, lineHeight: 18, letterSpacing: -0.05, color: '#5D5D64' },
});

// L221: location is requested only by this explicit control, never at mount or by the basic abort action.
import { requestLocationForUserAction, USER_PRESS_LIVE_RETURN } from '../../lib/location/locationRequestDoor.ts';
import type { AbortReturnRoute } from '../../services/layover.ts';

function LayoverReturnRouteAction({ sessionId, controller }: { sessionId: string; controller: SafeReturnAbortController }) {
  const [locating, setLocating] = React.useState(false);
  const generation = React.useRef(0);
  const inFlight = React.useRef(false);
  React.useEffect(() => { setLocating(false); return () => { ++generation.current; inFlight.current = false; }; }, [sessionId]);
  async function returnFromLocation() {
    if (inFlight.current || controller.busy) return;
    inFlight.current = true; setLocating(true); const mine = generation.current;
    try {
      const gps = await requestLocationForUserAction(USER_PRESS_LIVE_RETURN);
      if (mine !== generation.current) return;
      if (gps.granted && typeof gps.lat === 'number' && typeof gps.lng === 'number' && typeof gps.accuracyMeters === 'number' && typeof gps.observedAtMs === 'number' && Number.isFinite(gps.observedAtMs)) {
        controller.runWithOrigin?.({ lat: gps.lat, lng: gps.lng, accuracyMeters: gps.accuracyMeters, observedAt: new Date(gps.observedAtMs).toISOString(), mode: 'drive' });
      } else controller.run();
    } catch { if (mine === generation.current) controller.run(); }
    finally { if (mine === generation.current) { inFlight.current = false; setLocating(false); } }
  }
  return <Pressable testID="return-with-location" onPress={returnFromLocation} accessibilityRole="button" disabled={locating || controller.busy} accessibilityState={{ disabled: locating || controller.busy }} style={press(lay.second, (locating || controller.busy) && lay.off)}>
    <Navigation size={20} strokeWidth={2.2} color={brand.ink} style={styles.icon} /><Text style={lay.secondText}>{locating ? 'Finding your location…' : 'Return with a driving route from my location'}</Text>
  </Pressable>;
}

function LayoverAbortRouteSummary({ route, timezone, nowMs }: { route: AbortReturnRoute; timezone: string | null; nowMs: number }) {
  const expired = !Number.isFinite(Date.parse(route.expiresAt)) || Date.parse(route.expiresAt) <= nowMs;
  return <View testID="contract-measured-route" style={styles.route}>
    <Text style={styles.contractSub}>{route.mode === 'walk' ? 'Walk' : 'Drive'}: {route.minutes} min estimated; allow {route.conservativeMinutes} min.</Text>
    {expired ? <Text testID="contract-route-expired" style={styles.stale}>Last route estimate has expired. Check current conditions before relying on it.</Text> : null}
    {!route.canMeetDeadline ? <Text testID="contract-route-late" style={styles.stale}>This route is estimated to reach the airport after your required return time. Head back now and contact the airline.</Text> : null}
    {route.conveyances.map((leg, i) => <Text key={i} style={styles.contractSub}>{i + 1}. {travelModeWords(leg.mode)}: {legMinutesWords(leg)}{legArrivalWords(leg.endsAt, route.departAt, timezone)}</Text>)}
  </View>;
}

import { SafeReturnSetupSheet } from '../safeReturn/SafeReturnSetupSheet.tsx';
import { ActiveSafeReturnCard } from '../safeReturn/ActiveSafeReturnCard.tsx';
import { getLayoverSafeReturnProduct, reportLayoverCheckpoint, type LayoverSafeReturnProductState } from '../../services/layover.ts';
function LayoverReturnProduct({sessionId,countryCode,timezone,initial,offer=true,onReported,onNotSaved}:{sessionId:string;countryCode:string|null;timezone:string|null;initial:LayoverSafeReturnProductState;/** A new timer for the way back: only for somebody who still has one before them. */offer?:boolean;onReported?:(type:TravellerCheckpointType)=>void;onNotSaved?:(type:TravellerCheckpointType,unsure:boolean)=>void}) {
  const [state,setState]=React.useState(initial), [setup,setSetup]=React.useState(false), [error,setError]=React.useState<string|null>(null);
  const alive=React.useRef(true), arrival=React.useRef<KeptReport>(null);
  React.useEffect(() => {setState(initial);},[initial]);
  React.useEffect(() => {alive.current=true;return () => {alive.current=false;};},[]);
  const refresh=async () => {try {const next=await getLayoverSafeReturnProduct(sessionId);if(alive.current){setState(next);setError(null);}} catch {if(alive.current)setError('Safe Return could not be checked. Open it again to retry.');}};
  const arrive=async () => {
    arrival.current=reportFor(arrival.current,'AIRPORT_REENTRY');
    const result=await reportLayoverCheckpoint(sessionId,'AIRPORT_REENTRY',arrival.current.id); if(result.ok) {arrival.current=null;onReported?.('AIRPORT_REENTRY');} else onNotSaved?.('AIRPORT_REENTRY',result.reason==='unreachable'); // stored, also when the timer could not be closed
    if(!result.ok || result.safeReturn?.ok!==true || result.safeReturn.closed!==true){if(alive.current)setError('Your return timer could not be closed. Please retry the airport check-in.');return {ok:false};}
    // The server's receipt is enough. The read that follows has no time limit, and nothing waits for it.
    if(alive.current){setError(null);setState(s=>s.session?{...s,certifiedDeadline:null,session:{...s.session,status:'safe'}}:s);}
    void refresh();return {ok:true};
  };
  if(!state.available) return error ? <Text style={styles.stale}>{error}</Text> : null;
  const active=state.session && ['pending','active','missed'].includes(state.session.status);
  return <View testID="layover-safe-return-product" style={styles.product}>
    {error ? <Text style={styles.stale}>{error}</Text> : null}
    {active && state.session ? <ActiveSafeReturnCard session={state.session} deadlineLocked countryCode={countryCode} timeZone={timezone} onConfirmArrival={arrive} onSessionEnded={() => {void refresh();}} onSessionUpdated={(session) => setState(s=>({...s,session}))} /> : <>{state.session ? <Text style={styles.contractSub}>Safe Return has ended.</Text> : null}{offer && state.certifiedDeadline ? <Pressable testID="layover-product-setup" accessibilityRole="button" onPress={() => setSetup(true)} style={press(lay.second)}><ShieldCheck size={20} strokeWidth={2.2} color={brand.ink} /><Text style={lay.secondText}>Use Safe Return for this trip back</Text></Pressable> : null}</>}
    <SafeReturnSetupSheet visible={setup} onClose={() => setSetup(false)} onStarted={() => {void refresh();}} layoverSessionId={sessionId} certifiedDeadline={state.certifiedDeadline ?? undefined} deadlineZone={timezone} suggestionReason="This is the confirmed time to be back at the airport. Choose who, if anyone, should be alerted if you miss it." />
  </View>;
}

import { LayoverBuddyAbortToggle, BuddyAbortNotice } from './LayoverBuddyAbortToggle.tsx';

import { isInstant } from '../../features/trips/planning/tripStructurePayloads.ts';
/**
 * " · there at about 5:20 PM if you leave at 5:00 PM", or nothing.
 *
 * An older server sends a stop's name in `endsAt`. "Is it a date?" is not enough
 * to tell: `new Date('Terminal 2')` is 1 February 2001 in V8, so only a full
 * timestamp counts. The clock is an estimate for one departure, so both are said.
 * It counts traffic and a drive's own minutes do not (legMinutesWords).
 */
function legArrivalWords(endsAt: string | null, departAt: string, timezone: string | null): string {
  if (!isInstant(endsAt) || !isInstant(departAt)) return '';
  return ` · there at about ${fmtClock(endsAt, timezone)} if you leave at ${fmtClock(departAt, timezone)}`;
}

import { type LayoverSession, type TravellerCheckpointType } from '../../services/layover.ts';
import { departureName, minutesUntil, returnHourAside, type DeadlineTruth, type ReturnMoment } from './layoverReturnFacts.ts';
import { flightRecord, overviewDisruptionOf } from './layoverDisruptionView.ts';
import { reentryFlightLines } from './LayoverReentryCard.tsx';
import type { NewsGround } from './LayoverFlightNews.tsx'; import { clockWithDay, dayAhead } from './layoverNewFlight.ts';

/** The page is read again after a report. Until then what it says is from before: said only if that takes this long. */
const PAGE_FOLLOWS_MS = 3000;
/** A report that did not reach the server, or that the page does not know yet, in the part of the ticket that would change with it. */
function ReportNotice({ words, saved }: { words: string; saved: boolean }) {
  return (
    <View style={[lay.notice, styles.staleBox]} accessibilityLiveRegion="polite">
      <AlertTriangle size={22} strokeWidth={2.3} color={WARN} style={lay.noticeIcon} />
      <Text style={lay.noticeText} testID={saved ? 'safe-return-saved' : 'safe-return-not-saved'}>{words}</Text>
    </View>
  );
}

/**
 * What stands in the ticket once the hour to be back by is no longer the one that counts: the hour of the flight, what
 * is known of its gate, and the hour to be back by as a quiet line. Everything here is said by the server or by them.
 */
function FlightHour({ overview, moment, off, sure, due, deadline, backAt, day, meetAt, timezone, nowMs }: {
  overview: LayoverOverview; moment: ReturnMoment; off: boolean; sure: boolean; due: boolean; deadline: DeadlineTruth; backAt: string; /** The day of the flight, when that is not today. */ day: string | null; meetAt: string | null; timezone: string | null; nowMs: number;
}) {
  const { width, fontScale } = useWindowDimensions();
  const { session, localTimes, reentry } = overview;
  const leaves = airportHourWords(localTimes.departureLocal), minutes = Math.round((Date.parse(session.departureTime) - nowMs) / 60_000);
  const boarding = moment === 'back' && !off ? boardingLine(session, localTimes.boardingLocal, nowMs, sure) : null;
  const flight = moment === 'back' && reentry?.state === 'reentered' ? reentryFlightLines(reentry.flight, timezone, nowMs) : null;
  const ahead = Date.parse(deadline.hardReturnTime) > nowMs;
  return (
    <View style={styles.deadlineBox} testID="safe-return-flight">
      <Text style={[styles.deadlineLabel, { color: brand.onInk }]}>{departureName({ departureTime: session.departureTime, nowMs, off, sure, day })}</Text>
      <Text style={[displayText(figureSize(leaves, Math.min(width, COLUMN) - 2 * GUTTER - 40, fontScale, 76)), styles.deadlineTime, { color: moment === 'back' && !off ? brand.accent : brand.paper }]} testID="safe-return-flight-time">{leaves}</Text>
      {moment === 'back' && !off && minutes > 0 ? <Text style={[styles.deadlineSub, { color: brand.paper }]} testID="safe-return-until-flight">{fmtDur(minutes)} until {sure ? 'departure' : 'then'}</Text> : null}
      {boarding ? <Text style={styles.aside}>{boarding}</Text> : null}
      {/* Who recorded the gate, and when, stands with the rest of it in LayoverReentryCard. */}
      {flight ? <View style={styles.gate}>{flight.lines.slice(0, 2).map((line, i) => <Text key={line} style={styles.aside} testID={`safe-return-gate-${i}`}>{line}</Text>)}{flight.staleLine ? <Text style={[styles.aside, { color: brand.accent }]} testID="safe-return-gate-stale">{flight.staleLine}</Text> : null}</View> : null}
      <Text style={[styles.crewPoint, { color: brand.onInk }]} testID="safe-return-hour-aside">{returnHourAside({ moment, standing: deadline.standing, hardReturnTime: deadline.hardReturnTime, nowMs, hour: backAt, due })}{ahead && moment === 'back' && deadline.stalenessNotice ? ` ${deadline.stalenessNotice}` : ''}</Text>
      {meetAt && moment !== 'over' ? <Text style={[styles.crewPoint, styles.meet, { color: brand.onInk }]} testID="safe-return-crew-meeting-point">{meetAt}</Text> : null}
    </View>
  );
}

/** Boarding, where the traveller gave its time. It is as sure as the departure time beside it. */
function boardingLine(session: LayoverSession, local: string | null, nowMs: number, sure: boolean): string | null {
  if (!session.boardingTime || !local) return null; if (!sure) return `The boarding time we have is ${airportHourWords(local)}.`;
  return `${Date.parse(session.boardingTime) > nowMs ? 'Boarding starts at' : 'Boarding was due to start at'} ${airportHourWords(local)}.`;
}
