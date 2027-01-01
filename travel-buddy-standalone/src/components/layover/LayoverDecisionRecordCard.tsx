/**
 * LayoverDecisionRecordCard — Portava's stored record of the answer on this
 * screen, explained and re-checked (census-layover L189, L191).
 *
 *   L189  `LayoverDecisionService.explain(snapshotId)`
 *         → GET /api/airport/sessions/:id/decisions/:snapshotId/explain
 *   L191  `LayoverDecisionService.replay(sessionId, engineVersion)`
 *         → GET /api/airport/sessions/:id/decisions/replay?engineVersion=
 *
 * ── WHAT IT EXPLAINS ─────────────────────────────────────────────────────────
 * The overview publishes the snapshot id of the answer it just gave and whether
 * the §20 ledger stored it (`persisted`). "How we got these numbers" on
 * CanILeaveCard explains the LIVE computation; this explains the STORED one, and
 * only after the server re-ran it from its stored facts and got the same answer
 * back (`verifiedBy: "replay_match"`). A stored answer that does not reproduce is
 * said to be one, never explained.
 *
 * ── WHEN IT IS SHOWN ─────────────────────────────────────────────────────────
 * Only when the overview says the answer WAS STORED (`persisted.state` is
 * `recorded` / `already_recorded`) and names its snapshot. Production today
 * stores nothing (`layover_decision_persistence_enabled` absent, 2700/2992
 * unapplied), so the card is not drawn: a card offering to explain a record that
 * does not exist would be the §23.1 mistake on a new surface. If the ledger is
 * switched off between the overview and a tap, the route's NAMED refusal is
 * shown as the sentence it is.
 *
 * Nothing here computes a verdict, a count or a deadline: every figure is the
 * server's. Text colours: `ink` / `mute` on `paperRaised` / `paper` only
 * (measured ≥ 5.27:1, WCAG AA); no `faint`, `warn`, `signal` or §33 strong token.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { brand } from '../../theme/brand.ts';
import { lay, press } from './layoverKit.tsx';
import { fmtClock, fmtDur, inSentences } from './layoverFormat.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  explainLayoverDecision,
  replayLayoverDecisions,
  type LayoverDecisionExplainRead,
  type LayoverDecisionReplayRead,
} from '../../services/layover.ts';

const SNAPSHOT_ID = /^snap:[0-9a-f]{32}$/;
const STORED_STATES = new Set(['recorded', 'already_recorded']);

/** The route's named refusals, in a traveller's words. Anything else gets the general sentence. */
const UNAVAILABLE: Record<string, string> = {
  feature_disabled: 'Rumazi is not keeping a record of its answers right now, so there is nothing stored to check.',
  flag_unreadable: 'Rumazi could not tell whether its record is switched on, so nothing was read. Try again in a moment.',
  storage_unavailable: "Rumazi's record of its answers is not set up yet, so there is nothing stored to check.",
};

export function unavailableSentence(reason: string): string {
  return UNAVAILABLE[reason] ?? "Rumazi's record is unavailable right now.";
}

export function notExplainedSentence(reason: string, detail: string[]): string {
  const fields = detail.length > 0 ? ` (${detail.map((x) => x.replace(/_/g, ' ')).join(', ')})` : '';
  if (reason === 'replay_mismatch') {
    return `Rumazi will not explain this stored answer: worked out again from the same facts, it comes out differently${fields}.`;
  }
  if (reason === 'not_replayable') {
    return `This stored answer was made by different rules, so it cannot be worked out again here${fields}.`;
  }
  return `Rumazi could not explain this stored answer${fields}.`;
}

/** The server's replay summary, said as counts the server gave. No arithmetic beyond pluralising. */
export function replaySentences(read: Extract<LayoverDecisionReplayRead, { ok: true }>): string[] {
  const s = read.summary;
  if (s.read === 0) return ['Rumazi has no stored answers for this layover from the rules that made this one.'];
  const answers = (n: number) => `${n} stored answer${n === 1 ? '' : 's'}`;
  const out = [`Rumazi worked out ${answers(s.read)} for this layover again: ${s.matched} came out exactly as stored.`];
  if (s.mismatched > 0) out.push(`${s.mismatched} did not. Worked out again from the same facts, it comes out differently.`);
  if (s.refused > 0) out.push(`${s.refused} could not be worked out again here (made by different rules).`);
  if (read.truncated) out.push(`Only the newest ${s.read} were checked.`);
  return out;
}

interface Props {
  sessionId: string;
  /** The overview's `snapshotId`: the identity of the answer on screen. */
  snapshotId: string | null | undefined;
  /** The overview's `persisted`: whether the ledger stored that answer. */
  persisted: { state: string; reason?: string } | null | undefined;
  /** The engine that made the answer on screen (`certification.engineVersion`). */
  engineVersion: string | null | undefined;
  /** The airport's timezone, for the clock times printed. */
  timezone: string | null;
}

export function LayoverDecisionRecordCard({ sessionId, snapshotId, persisted, engineVersion, timezone }: Props) {
  const [explained, setExplained] = useState<LayoverDecisionExplainRead | null>(null);
  const [replayed, setReplayed] = useState<LayoverDecisionReplayRead | null>(null);
  const [busy, setBusy] = useState<'explain' | 'replay' | null>(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  // A new answer on screen is a new record: what was said about the old one goes.
  useEffect(() => { setExplained(null); setReplayed(null); }, [snapshotId]);

  const stored = !!persisted && STORED_STATES.has(persisted.state) && typeof snapshotId === 'string' && SNAPSHOT_ID.test(snapshotId);

  const explain = useCallback(async () => {
    if (busy !== null || typeof snapshotId !== 'string') return;
    setBusy('explain');
    try {
      const out = await explainLayoverDecision(sessionId, snapshotId);
      if (mounted.current) setExplained(out);
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [busy, sessionId, snapshotId]);

  const replay = useCallback(async () => {
    if (busy !== null || !engineVersion) return;
    setBusy('replay');
    try {
      const out = await replayLayoverDecisions(sessionId, engineVersion);
      if (mounted.current) setReplayed(out);
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [busy, sessionId, engineVersion]);

  if (!stored) return null;

  return (
    <View style={lay.panel} testID="layover-decision-record-card">
      <View style={lay.head}>
        <Text style={lay.title}>Rumazi&apos;s record of this answer</Text>
      </View>
      <Text style={lay.quiet}>
        Rumazi stored the answer above when it gave it to you. Have it explained from that record, or check every answer
        it stored for this layover again.
      </Text>
      <View style={lay.row}>
        <RecordButton testID="layover-decision-explain" label="Explain the stored answer" busy={busy === 'explain'} disabled={busy !== null} onPress={() => void explain()} />
        {engineVersion ? (
          <RecordButton testID="layover-decision-replay" label="Check the stored answers again" busy={busy === 'replay'} disabled={busy !== null} onPress={() => void replay()} />
        ) : null}
      </View>

      {explained ? <ExplainResult read={explained} timezone={timezone} /> : null}
      {replayed ? <ReplayResult read={replayed} /> : null}
    </View>
  );
}

function ExplainResult({ read, timezone }: { read: LayoverDecisionExplainRead; timezone: string | null }) {
  if (read.ok) {
    const e = read.explanation;
    const r = e.decision?.result;
    return (
      <View style={lay.inset} testID="layover-decision-explanation">
        <Text style={lay.label}>From Rumazi&apos;s record</Text>
        <Text style={lay.body} testID="layover-decision-verified">
          {e.verifiedBy === 'replay_match'
            ? 'Checked: worked out again from the same facts, the stored answer comes out exactly the same.'
            : `Stored answer (${e.verifiedBy}).`}
        </Text>
        {r ? (
          <Text style={lay.body} testID="layover-decision-stored-deadline">
            Be back at the airport by {fmtClock(r.hardReturnTime, timezone)} · time outside {fmtDur(r.usableMinutes)}
          </Text>
        ) : null}
        {e.reasons.length > 0 ? (
          <View testID="layover-decision-reasons" style={lay.entry}>
            <Text style={lay.label}>Why</Text>
            {e.reasons.map((x, i) => <Text key={`r${i}`} style={lay.body}>{inSentences(x)}</Text>)}
          </View>
        ) : null}
        {e.unknowns.length > 0 ? (
          <View testID="layover-decision-unknowns" style={lay.entry}>
            <Text style={lay.label}>What we can&apos;t know</Text>
            {e.unknowns.map((x, i) => <Text key={`u${i}`} style={lay.body}>{inSentences(x)}</Text>)}
          </View>
        ) : null}
        {e.disclaimer ? <Text style={lay.quiet}>{e.disclaimer}</Text> : null}
        <Text style={lay.quiet} testID="layover-decision-provenance">
          Recorded {fmtClock(e.decision?.computedAt, timezone)} · rules {e.decision?.engineVersion ?? 'not stated'}
        </Text>
      </View>
    );
  }
  return (
    <View style={lay.inset} testID={`layover-decision-explain-${read.kind}`}>
      <Text style={lay.body}>
        {read.kind === 'unavailable'
          ? unavailableSentence(read.reason)
          : read.kind === 'not_explained'
            ? notExplainedSentence(read.reason, read.detail)
            : read.kind === 'gone'
              ? 'Rumazi has no stored record of this answer.'
              : errorCopy(read.message, 'This answer could not be checked right now.')}
      </Text>
    </View>
  );
}

function ReplayResult({ read }: { read: LayoverDecisionReplayRead }) {
  if (read.ok) {
    return (
      <View style={lay.inset} testID="layover-decision-replay-summary">
        <Text style={lay.label}>Checked again</Text>
        {replaySentences(read).map((x, i) => <Text key={i} style={lay.body}>{x}</Text>)}
      </View>
    );
  }
  return (
    <View style={lay.inset} testID={`layover-decision-replay-${read.kind}`}>
      <Text style={lay.body}>
        {read.kind === 'unavailable'
          ? unavailableSentence(read.reason)
          : read.kind === 'not_replayed'
            ? `These answers were made by a different version of Rumazi's rules${read.runningEngineVersion ? ` (it now uses ${read.runningEngineVersion})` : ''}, so they cannot be worked out again here.`
            : read.kind === 'gone'
              ? 'Rumazi has no stored record for this layover.'
              : errorCopy(read.message, 'These answers could not be checked right now.')}
      </Text>
    </View>
  );
}

function RecordButton({ testID, label, busy, disabled, onPress }: {
  testID: string; label: string; busy: boolean; disabled: boolean; onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      testID={testID}
      style={press(lay.second, disabled && !busy && lay.off)}
      disabled={disabled}
      onPress={onPress}
    >
      {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <Text style={lay.secondText}>{label}</Text>}
    </Pressable>
  );
}


