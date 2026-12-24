/**
 * AirportConditionsCard — §10 traveller observations, on the layover dashboard.
 *
 * Census-layover L82 ("Traveler observation — checkpoint timing, queue report,
 * closure; confidence-weighted") has read, every pass: "The class exists and is
 * confidence-weighted the way the spec asks (trust × decay), with a
 * corroboration floor above it. There is NO SUBMISSION SURFACE — no route, no
 * screen, nothing a traveller can report from." This is the screen half of that
 * surface; `GET/POST /api/airport/sessions/:id/observations` is the other.
 *
 * ── THIS CARD RE-DERIVES NOTHING ─────────────────────────────────────────────
 * Every number, every confidence and the decision to show a reading AT ALL come
 * from the server's `TruthValue`. There is no client-side threshold here, and
 * that is deliberate: `LayoverReturnPanel.tsx` was deleted at `a718beb5` for
 * carrying its own `usableMinutes < 30 / < 60` rules that appeared nowhere on
 * the server (census L2, L6), and this file is not going to reintroduce the
 * pattern one card over.
 *
 * ── THE THREE STATES THAT ARE NOT THE SAME STATE ─────────────────────────────
 * This card distinguishes them because collapsing any two is the exact defect
 * census-layover has found four separate times on this domain (§21.4, §23.1:
 * "an unreadable block list was served as an empty city"):
 *
 *   loading            — we have not asked yet.
 *   unavailable        — we asked and the read FAILED. Retryable, and it says
 *                        so. NEVER rendered as "nothing reported".
 *   truth === null     — we asked, the read SUCCEEDED, and there is genuinely
 *                        no reading: nothing unexpired, or what exists sits
 *                        below the corroboration floor. Rendered as "No reading
 *                        yet", never as 0 minutes.
 *
 * ── WHY THE IDEMPOTENCY TOKEN LIVES IN A REF ─────────────────────────────────
 * Migration 2982 gives `airport_fact_observations` a unique `submission_token`
 * so a retried report is a no-op instead of a second row. That only works if
 * the RETRY carries the SAME token, so the token cannot be minted inside the
 * request — it is minted once per (fact, value) intent and held until that
 * intent succeeds. Pressing "20 min" twice after a failure retries one report;
 * pressing "20 min" then "30 min" is two reports, which is what the traveller
 * meant.
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import { Users, AlertTriangle, RefreshCw } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  getAirportObservations,
  submitAirportObservation,
  type AirportObservationsResult,
  type AirportObservedFact,
  type TravellerFactType,
} from '../../services/layover.ts'; import { levelWord } from './layoverWords.ts'; import { formatAgo, formatSpan, justNow, tr } from '../../i18n/index.ts';

/**
 * How each reportable fact is presented and what a traveller may say about it.
 *
 * The CHOICES are the whole editorial decision in this file. They are coarse on
 * purpose: a traveller standing in a queue knows "about twenty minutes", not
 * "nineteen", and a free-number field would collect a precision nobody has and
 * the reconciler would weight it as if they did. Every value sits inside the
 * server's PLAUSIBLE_RANGE for its fact type, so a press can never be refused
 * as implausible — the range exists to stop a hostile or broken producer, not
 * to scold someone using the buttons.
 */
const FACT_UI: Record<TravellerFactType, {
  title: string;
  blurb: string;
  unit: 'minutes' | 'state';
  choices: Array<{ label: string; value: number }>;
}> = {
  queue_report_minutes: {
    title: tr('layover.queueRightNow'),
    blurb: tr('layover.howLongLineStanding'),
    unit: 'minutes',
    choices: [
      { label: tr('layover.noQueue'), value: 0 },
      { label: formatSpan(5, 'minute', 'short'), value: 5 },
      { label: formatSpan(15, 'minute', 'short'), value: 15 },
      { label: formatSpan(30, 'minute', 'short'), value: 30 },
      { label: formatSpan(45, 'minute', 'short'), value: 45 },
      { label: tr('layover.orMore', { span: formatSpan(60, 'minute', 'short') }), value: 60 },
    ],
  },
  checkpoint_timing_minutes: {
    title: tr('layover.timeThroughTheCheckpoint'),
    blurb: tr('layover.howLongDidSecurityImmigrationActually'),
    unit: 'minutes',
    choices: [
      { label: tr('layover.under5'), value: 5 },
      { label: formatSpan(10, 'minute', 'short'), value: 10 },
      { label: formatSpan(20, 'minute', 'short'), value: 20 },
      { label: formatSpan(40, 'minute', 'short'), value: 40 },
      { label: formatSpan(60, 'minute', 'short'), value: 60 },
      { label: tr('layover.orMore', { span: formatSpan(90, 'minute', 'short') }), value: 90 },
    ],
  },
  closure_reported: {
    title: tr('layover.somethingClosed'),
    blurb: tr('layover.isCheckpointGateAreaFacilityShut'),
    unit: 'state',
    choices: [
      { label: tr('layover.allOpen'), value: 0 },
      { label: tr('layover.somethingIsClosed'), value: 1 },
    ],
  },
};

const FACT_ORDER: TravellerFactType[] = [
  'queue_report_minutes',
  'checkpoint_timing_minutes',
  'closure_reported',
];

function submissionToken(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const h = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${h()}${h()}-${h()}-4${h().slice(1)}-${(8 + Math.floor(Math.random() * 4)).toString(16)}${h().slice(1)}-${h()}${h()}${h()}`;
}

/** "3 min ago" / "just now". Freshness is the point of a live reading. */
function agoLabel(observedAt: string | null, nowMs: number): string | null {
  if (!observedAt) return null;
  const ms = Date.parse(observedAt);
  if (!Number.isFinite(ms)) return null;
  const mins = Math.floor((nowMs - ms) / 60000);
  if (mins <= 0) return justNow();
  if (mins === 1) return formatAgo(1, 'minute', 'short');
  return formatAgo(mins, 'minute', 'short');
}

/**
 * The reading itself. `closure_reported` is an ordinal, not a duration, so it
 * is rendered as a state — printing "1 minutes" for a closed checkpoint would
 * be the unit error that makes a whole surface untrustworthy.
 */
function readingLabel(factType: TravellerFactType, value: number): string {
  if (factType === 'closure_reported') return value >= 1 ? tr('layover.aClosureIsReported') : tr('layover.nothingReportedClosed');
  const rounded = Math.round(value);
  return rounded === 0 ? tr('layover.noQueue') : formatSpan(rounded, 'minute', 'short');
}

interface Props {
  sessionId: string;
  /** Bumped by the parent on pull-to-refresh so this card reloads with it. */
  refreshKey?: number;
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; data: AirportObservationsResult };

export function AirportConditionsCard(props: Props) {
  return <AirportConditionsSession key={props.sessionId} {...props} />;
}

function AirportConditionsSession({ sessionId, refreshKey = 0 }: Props) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const tokens = useRef<Map<string, string>>(new Map());
  const lifetime = useRef<object | null>(null);
  const readTicket = useRef(0);
  const activeReport = useRef<object | null>(null);

  useLayoutEffect(() => {
    lifetime.current = {};
    setBusy(null);
    return () => {
      lifetime.current = null;
      activeReport.current = null;
      readTicket.current += 1;
    };
  }, []);

  const load = useCallback(async () => {
    const owner = lifetime.current;
    if (!owner) return;
    const ticket = ++readTicket.current;
    setState({ kind: 'loading' });
    try {
      const data = await getAirportObservations(sessionId);
      if (lifetime.current !== owner || readTicket.current !== ticket) return;
      setState(data ? { kind: 'ready', data } : { kind: 'unavailable' });
    } catch {
      if (lifetime.current === owner && readTicket.current === ticket) {
        setState({ kind: 'unavailable' });
      }
    }
  }, [sessionId]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  const report = useCallback(async (factType: TravellerFactType, value: number) => {
    const owner = lifetime.current;
    if (!owner || activeReport.current) return;
    const request = {};
    activeReport.current = request;
    const key = `${factType}:${value}`;
    // Held across retries so migration 2982's unique index can recognise the
    // second press as the same report. Cleared only on success.
    let token = tokens.current.get(key);
    if (!token) { token = submissionToken(); tokens.current.set(key, token); }

    setBusy(key);
    setNotice(null);
    try {
      const outcome = await submitAirportObservation(sessionId, { factType, value, submissionToken: token });
      if (lifetime.current !== owner || activeReport.current !== request) return;
      if (!outcome.ok) { setNotice(errorCopy(outcome.message, tr('layover.yourReportCouldNotSentPleaseTry'))); return; }
      tokens.current.delete(key);
      setNotice(outcome.duplicate ? tr('layover.alreadyRecordedThankYou') : tr('layover.thankReport'));
      await load();
    } catch {
      if (lifetime.current === owner && activeReport.current === request) {
        setNotice(tr('layover.yourReportCouldNotSentPleaseTry'));
      }
    } finally {
      if (lifetime.current === owner && activeReport.current === request) {
        activeReport.current = null;
        setBusy(null);
      }
    }
  }, [sessionId, load]);

  if (state.kind === 'loading') {
    return (
      <View style={styles.card}>
        <Text style={styles.heading}>{tr('layover.liveFromTheTerminal')}</Text>
        <ActivityIndicator color={color.deep} style={{ marginTop: space.md }} />
      </View>
    );
  }

  if (state.kind === 'unavailable') {
    return (
      <View style={styles.card}>
        <Text style={styles.heading}>{tr('layover.liveFromTheTerminal')}</Text>
        {/* NOT "no reports". An outage is a thing we could not read, and saying
            otherwise would be a claim about the airport we have no basis for. */}
        <Text style={styles.body}>{tr('layover.reportsAirportCouldNotLoaded')}</Text>
        <Pressable
          onPress={() => { void load(); }}
          accessibilityRole="button"
          accessibilityLabel={tr('layover.retryLoadingAirportReports')}
          style={styles.retry}
        >
          <RefreshCw size={13} color={color.deep} />
          <Text style={styles.retryText}>{tr('common.tryAgain')}</Text>
        </Pressable>
      </View>
    );
  }

  const byType = new Map<string, AirportObservedFact>(state.data.facts.map((f) => [f.factType, f]));

  return (
    <View style={styles.card}>
      <Text style={styles.heading}>{tr('layover.liveFromTheTerminal')}</Text>
      <Text style={styles.subhead}>
        {tr('layover.whatOtherTravellersReportingChanceAdd', { airportRef: state.data.airportRef })}
      </Text>

      {FACT_ORDER.map((factType) => {
        const ui = FACT_UI[factType];
        const fact = byType.get(factType);
        const truth = fact?.truth ?? null;
        // Distinct community reporters behind the reading. Shown because the
        // corroboration floor is the reason a single report may not move the
        // number, and a traveller who reported something and saw nothing change
        // deserves to know why rather than assume it was dropped.
        const voices = fact?.corroboration?.community ?? 0;
        const ago = truth ? agoLabel(truth.observedAt, Date.now()) : null;

        return (
          <View key={factType} style={styles.block}>
            <Text style={styles.blockTitle}>{ui.title}</Text>

            {truth ? (
              <View style={styles.readingRow}>
                <Text style={styles.reading}>{readingLabel(factType, truth.value)}</Text>
                <View style={styles.metaRow}>
                  <Users size={11} color={color.mute} />
                  <Text style={styles.meta}>
                    {tr('layover.travellers', { count: voices })}
                    {ago ? ` · ${ago}` : ''}
                    {` · ${tr('layover.confidence', { confidence: levelWord(truth.confidence, truth.confidence.toLowerCase()) })}`}
                  </Text>
                </View>
                {truth.conflict ? (
                  // §10.1 rule 1: a disagreement past tolerance is never
                  // averaged. The server took the CONSERVATIVE side; hiding the
                  // flag would present a contested number as a settled one.
                  <View style={styles.conflictRow}>
                    <AlertTriangle size={12} color={color.warn} />
                    <Text style={styles.conflictText}>
                      {tr('layover.reportsDisagreeMoreCautiousOneShown')}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : voices > 0 ? (
              // REPORTED BUT NOT YET PUBLISHED. `queue_report_minutes` and
              // `checkpoint_timing_minutes` are SAFETY_CRITICAL_FACTS, so a
              // community-only reading needs MIN_COMMUNITY_CORROBORATION (2)
              // distinct reporters before the server will stand behind a value
              // — "one stranger cannot move a deadline".
              //
              // Saying only "No reading yet" here would make a traveller who
              // just reported believe their report was dropped. It was not; it
              // is counted and waiting. This is the same distinction the card
              // draws between an outage and an empty airport, one level down.
              <Text style={styles.pending}>
                {tr('layover.travellersHaveReportedWaitingOneMore', { count: voices })
}
              </Text>
            ) : (
              <Text style={styles.noReading}>{tr('layover.noReadingYet')}</Text>
            )}

            <Text style={styles.blurb}>{ui.blurb}</Text>
            <View style={styles.chips}>
              {ui.choices.map((choice) => {
                const key = `${factType}:${choice.value}`;
                const isBusy = busy === key;
                return (
                  <Pressable
                    key={choice.label}
                    onPress={() => { void report(factType, choice.value); }}
                    disabled={busy !== null}
                    accessibilityRole="button"
                    accessibilityLabel={tr('layover.report', { title: ui.title, label: choice.label })}
                    accessibilityState={{ disabled: busy !== null, busy: isBusy }}
                    style={[styles.chip, busy !== null && !isBusy ? styles.chipDim : null]}
                  >
                    {isBusy
                      ? <ActivityIndicator size="small" color={color.deep} />
                      : <Text style={styles.chipText}>{choice.label}</Text>}
                  </Pressable>
                );
              })}
            </View>
          </View>
        );
      })}

      {notice ? <Text style={styles.notice}>{notice}</Text> : null}

      <Text style={styles.footnote}>
        {tr('layover.reportsAnonymousExpireTheirOwnWeAccept', { maxPerWindow: state.data.rateLimit.maxPerWindow, span: formatSpan(state.data.rateLimit.windowMinutes, 'minute', 'long') })

}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.lg,
    gap: space.sm,
  },
  heading: { ...t.heading, color: color.ink },
  subhead: { ...t.small, color: color.mute },
  body: { ...t.small, color: color.ink, marginTop: space.xs },
  block: {
    borderTopWidth: 1,
    borderTopColor: color.haze,
    paddingTop: space.md,
    marginTop: space.xs,
    gap: space.xs,
  },
  blockTitle: { ...t.bodyStrong, color: color.ink },
  readingRow: { gap: 2 },
  reading: { ...t.title, color: color.deep },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  meta: { ...t.small, color: color.mute, fontSize: 12 },
  noReading: { ...t.body, color: color.faint },
  pending: { ...t.small, color: color.mute, lineHeight: 18 },
  conflictRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginTop: space.xs,
  },
  conflictText: { ...t.small, color: color.warn, flex: 1, fontSize: 12 },
  blurb: { ...t.small, color: color.mute, marginTop: space.xs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  chip: {
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.pill,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    minWidth: 64,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipDim: { opacity: 0.45 },
  chipText: { ...t.small, color: color.ink, fontWeight: '600' },
  notice: { ...t.small, color: color.success, marginTop: space.xs },
  footnote: { ...t.small, color: color.faint, fontSize: 11, marginTop: space.xs },
  retry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginTop: space.sm,
    alignSelf: 'flex-start',
    minHeight: 36,
  },
  retryText: { ...t.small, color: color.deep, fontWeight: '600' },
});
