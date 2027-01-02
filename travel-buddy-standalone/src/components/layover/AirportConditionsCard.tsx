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
import { AlertTriangle, RefreshCw } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts'; import { lay, press, WARN } from './layoverKit.tsx'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  getAirportObservations,
  submitAirportObservation,
  type AirportObservationsResult,
  type AirportObservedFact,
  type TravellerFactType,
} from '../../services/layover.ts';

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
    title: 'Queue right now',
    blurb: 'How long is the line you are standing in?',
    unit: 'minutes',
    choices: [
      { label: 'No queue', value: 0 },
      { label: '5 min', value: 5 },
      { label: '15 min', value: 15 },
      { label: '30 min', value: 30 },
      { label: '45 min', value: 45 },
      { label: '60 min+', value: 60 },
    ],
  },
  checkpoint_timing_minutes: {
    title: 'Time through the checkpoint',
    blurb: 'How long did security or immigration actually take you?',
    unit: 'minutes',
    choices: [
      { label: 'Under 5', value: 5 },
      { label: '10 min', value: 10 },
      { label: '20 min', value: 20 },
      { label: '40 min', value: 40 },
      { label: '60 min', value: 60 },
      { label: '90 min+', value: 90 },
    ],
  },
  closure_reported: {
    title: 'Something closed',
    blurb: 'Is a checkpoint, gate area or facility shut?',
    unit: 'state',
    choices: [
      { label: 'All open', value: 0 },
      { label: 'Something is closed', value: 1 },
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
  if (mins <= 0) return 'just now';
  if (mins === 1) return '1 min ago';
  return `${mins} min ago`;
}

/**
 * The reading itself. `closure_reported` is an ordinal, not a duration, so it
 * is rendered as a state — printing "1 minutes" for a closed checkpoint would
 * be the unit error that makes a whole surface untrustworthy.
 */
function readingLabel(factType: TravellerFactType, value: number): string {
  if (factType === 'closure_reported') return value >= 1 ? 'A closure is reported' : 'Nothing reported closed';
  const rounded = Math.round(value);
  return rounded === 0 ? 'No queue' : `${rounded} min`;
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
      if (!outcome.ok) { setNotice(errorCopy(outcome.message, 'Your report could not be sent. Please try again.')); return; }
      tokens.current.delete(key);
      setNotice(outcome.duplicate ? 'Already recorded. Thank you.' : 'Thank you. Your report is in.');
      await load();
    } catch {
      if (lifetime.current === owner && activeReport.current === request) {
        setNotice('Your report could not be sent. Please try again.');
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
      <View style={lay.panel}>
        <Text accessibilityRole="header" style={styles.heading}>Live from the terminal</Text>
        <ActivityIndicator color={brand.ink} style={lay.start} />
      </View>
    );
  }

  if (state.kind === 'unavailable') {
    return (
      <View style={lay.panel}>
        <Text accessibilityRole="header" style={styles.heading}>Live from the terminal</Text>
        {/* NOT "no reports". An outage is a thing we could not read, and saying
            otherwise would be a claim about the airport we have no basis for. */}
        <Text style={lay.body}>Reports for this airport could not be loaded.</Text>
        <Pressable
          onPress={() => { void load(); }}
          accessibilityRole="button"
          accessibilityLabel="Retry loading airport reports"
          style={press(lay.button, lay.start)}
        >
          <RefreshCw size={18} strokeWidth={2.4} color={brand.paper} />
          <Text style={lay.buttonText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  const byType = new Map<string, AirportObservedFact>(state.data.facts.map((f) => [f.factType, f]));

  return (
    <View style={lay.panel}>
      <Text accessibilityRole="header" style={styles.heading}>Live from the terminal</Text>
      <Text style={lay.quiet}>
        What other travelers are reporting at {state.data.airportRef}, and your chance to add to it.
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
            <Text style={lay.lead}>{ui.title}</Text>

            {truth ? (
              <View style={styles.readingRow}>
                <Text style={styles.reading}>{readingLabel(factType, truth.value)}</Text>
                <View style={styles.metaRow}>
                  <Text style={styles.meta}>
                    {voices === 1 ? '1 traveler' : `${voices} travelers`}
                    {ago ? ` · ${ago}` : ''}
                    {` · ${truth.confidence.toLowerCase()} confidence`}
                  </Text>
                </View>
                {truth.conflict ? (
                  // §10.1 rule 1: a disagreement past tolerance is never
                  // averaged. The server took the CONSERVATIVE side; hiding the
                  // flag would present a contested number as a settled one.
                  <View style={styles.conflictRow}>
                    <AlertTriangle size={20} strokeWidth={2.3} color={WARN} />
                    <Text style={styles.conflictText}>
                      Reports disagree. The more cautious one is shown.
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
              <Text style={lay.body}>
                {voices === 1 ? '1 traveler has' : `${voices} travelers have`} reported.
                Waiting for one more before we show a figure.
              </Text>
            ) : (
              <Text style={lay.body}>No reading yet.</Text>
            )}

            <Text style={lay.quiet}>{ui.blurb}</Text>
            <View style={lay.row}>
              {ui.choices.map((choice) => {
                const key = `${factType}:${choice.value}`;
                const isBusy = busy === key;
                return (
                  <Pressable
                    key={choice.label}
                    onPress={() => { void report(factType, choice.value); }}
                    disabled={busy !== null}
                    accessibilityRole="button"
                    accessibilityLabel={`Report ${ui.title}: ${choice.label}`}
                    accessibilityState={{ disabled: busy !== null, busy: isBusy }}
                    style={press(lay.chip, busy !== null && !isBusy && lay.off)}
                  >
                    {isBusy
                      ? <ActivityIndicator size="small" color={brand.ink} />
                      : <Text style={lay.chipText}>{choice.label}</Text>}
                  </Pressable>
                );
              })}
            </View>
          </View>
        );
      })}

      {notice ? <Text style={lay.lead} accessibilityLiveRegion="polite">{notice}</Text> : null}

      <Text style={lay.quiet}>
        Reports are anonymous and expire on their own. We accept{' '}
        {state.data.rateLimit.maxPerWindow} of each kind every{' '}
        {state.data.rateLimit.windowMinutes} minutes.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { ...lay.title, flex: undefined },
  block: { ...lay.entry, gap: 10, paddingTop: 18, marginTop: 8 },
  readingRow: { gap: 5 },
  reading: { ...voice.section, color: brand.ink, fontVariant: ['tabular-nums'] },
  metaRow: { flexDirection: 'row', alignItems: 'center' },
  meta: { ...lay.quiet, flexShrink: 1 },
  conflictRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  conflictText: { ...lay.warn, flex: 1 },
});
