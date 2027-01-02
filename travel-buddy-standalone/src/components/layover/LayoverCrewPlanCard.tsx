/**
 * LayoverCrewPlanCard — §14.1 explicit split plans on the layover dashboard (census-layover L134, L135).
 *
 * "Unless an explicit split plan exists: member A leaves at T1, members B/C continue until T2. Crew plan must be
 * certified against every member branch."
 *
 * A SIBLING of `LayoverCrewSection` (like `LayoverCrewLocationCard`), never inside it: its own read must not join the
 * section's fetches. It draws NOTHING unless the server says split plans are on and this traveller is in a crew.
 *
 * ── THIS CARD DERIVES NO TIME AND DECIDES NO FEASIBILITY ──────────────────────
 * Every verdict here is the server's, re-certified against each member's own layover on every read. The card picks
 * times only as PROPOSALS ("back at the airport by"), and a proposal that does not certify comes back refused with the
 * server's reasons, which are shown — nothing is saved. A branch without a readable verdict is "not certified".
 * Crewmates the traveller cannot see (blocked, paused) are never offered by name; they are counted, and they are in
 * "everyone else" — certified against their own layover like everybody.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import { AlertTriangle, CheckCircle2, Circle } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts'; import { lay, press, WARN } from './layoverKit.tsx'; import { webState } from '../../lib/spokenOnWeb.ts';
import { fmtClock } from './layoverFormat.ts';
import { getLayoverCrew, type CrewMemberCard } from '../../services/layover.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  crewPlanReasonText, getCrewPlan, proposeCrewPlan, withdrawCrewPlan,
  type CrewPlan, type CrewPlanBranch,
} from '../../services/layoverCrewPlan.ts';

interface Props {
  sessionId: string;
  timezone: string | null;
  refreshKey?: number;
  /** Injected for tests; defaults to the device clock. */
  now?: () => number;
}

/** Proposal steps: a T moves in 15-minute steps, starting an hour (T1) / two hours (T2) from now. */
export const CREW_PLAN_STEP_MS = 15 * 60_000;

type Load =
  | { kind: 'loading' }
  | { kind: 'hidden' }
  | { kind: 'failed'; message: string }
  | { kind: 'ready'; plan: CrewPlan | null };

function roundUp(ms: number): number { return Math.ceil(ms / CREW_PLAN_STEP_MS) * CREW_PLAN_STEP_MS; }

function memberLabel(m: CrewMemberCard): string { return m.name ?? (m.handle ? `@${m.handle}` : 'A crewmate'); }

export function LayoverCrewPlanCard({ sessionId, timezone, refreshKey = 0, now = Date.now }: Props) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [composing, setComposing] = useState(false);
  const [mates, setMates] = useState<CrewMemberCard[] | null>(null);
  const [leaving, setLeaving] = useState<Set<string>>(new Set(['me']));
  const [t1, setT1] = useState(0);
  const [t2, setT2] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [refused, setRefused] = useState<CrewPlan | null>(null);
  const ticket = useRef(0);
  /** The last ANSWERED read said: feature on, and this traveller is in a crew. A failed read before that draws nothing. */
  const known = useRef(false);

  const refresh = useCallback(async () => {
    const mine = ++ticket.current;
    const r = await getCrewPlan(sessionId);
    if (mine !== ticket.current) return;
    if (!r.ok) { setLoad(known.current ? { kind: 'failed', message: errorCopy(r.message, 'The plan of your crew could not be loaded.') } : { kind: 'hidden' }); return; }
    known.current = r.available && r.inCrew;
    if (!r.available || !r.inCrew) { setLoad({ kind: 'hidden' }); return; }
    setLoad({ kind: 'ready', plan: r.plan });
  }, [sessionId]);

  useEffect(() => { void refresh(); }, [refresh, refreshKey]);

  const startComposing = useCallback(async () => {
    setNotice(null); setRefused(null);
    const crew = await getLayoverCrew(sessionId);
    if (!crew || !crew.inCrew) { setNotice('Your crew could not be loaded. Please try again.'); return; }
    setMates(crew.members);
    const base = roundUp(now());
    setT1(base + 60 * 60_000);
    setT2(base + 2 * 60 * 60_000);
    setLeaving(new Set(['me']));
    setComposing(true);
  }, [sessionId, now]);

  const propose = useCallback(async () => {
    const ids = [...leaving].filter((id) => id !== 'me');
    if (leaving.size === 0) { setNotice('Choose who heads back first.'); return; }
    setBusy(true); setNotice(null); setRefused(null);
    const out = await proposeCrewPlan(sessionId, {
      branches: [{ memberIds: ids, includeMe: leaving.has('me'), returnBy: new Date(t1).toISOString() }],
      rest: { returnBy: new Date(t2).toISOString() },
    });
    setBusy(false);
    if (!out.ok) { setNotice(errorCopy(out.message, 'The plan was not proposed. Please try again.')); setRefused(out.notCertified); return; }
    setComposing(false);
    await refresh();
  }, [leaving, sessionId, t1, t2, refresh]);

  const withdraw = useCallback(async (planId: string) => {
    setBusy(true); setNotice(null);
    const out = await withdrawCrewPlan(sessionId, planId);
    setBusy(false);
    if (!out.ok) { setNotice(errorCopy(out.message, 'The plan could not be withdrawn. Please try again.')); return; }
    if (out.newer) setNotice('Someone in your crew has made a newer plan. It is shown here, and nothing was withdrawn.');
    await refresh();
  }, [sessionId, refresh]);

  if (load.kind === 'hidden') return null;
  if (load.kind === 'loading') return null;
  if (load.kind === 'failed') {
    return (
      <View style={lay.panel} testID="layover-crew-plan-failed">
        <Header />
        <Text style={lay.body}>{load.message}</Text>
      </View>
    );
  }

  const plan = load.plan;
  return (
    <View style={lay.panel} testID="layover-crew-plan">
      <Header />
      {plan ? (
        <View style={styles.parts}>
          <View style={styles.statusRow} testID={plan.feasible ? 'layover-crew-plan-certified' : 'layover-crew-plan-not-certified'}>
            {plan.feasible ? <CheckCircle2 size={24} strokeWidth={2.3} color={brand.ink} /> : <AlertTriangle size={24} strokeWidth={2.3} color={WARN} />}
            <Text style={[lay.lead, styles.words]}>
              {plan.feasible
                ? 'Confirmed for every crewmate’s own layover.'
                : 'Not confirmed right now. At least one group no longer fits someone’s layover.'}
            </Text>
          </View>
          {plan.branches.map((b) => <BranchRow key={b.key} b={b} timezone={timezone} />)}
          {plan.certifiedAt ? <Text style={lay.quiet}>Checked {fmtClock(plan.certifiedAt, timezone)}. Each crewmate still checks their own gate.</Text> : null}
          <Pressable onPress={() => { void withdraw(plan.id); }} disabled={busy} accessibilityRole="button" accessibilityLabel="Withdraw the split plan" style={press(lay.second, lay.start, busy && lay.off)}>
            <Text style={lay.secondText}>Withdraw plan</Text>
          </Pressable>
        </View>
      ) : !composing ? (
        <View style={styles.parts}>
          <Text style={lay.body}>No split. Everyone follows the crew’s shared deadline.</Text>
          <Pressable onPress={() => { void startComposing(); }} accessibilityRole="button" accessibilityLabel="Propose a split" style={press(lay.button, lay.start)}>
            <Text style={lay.buttonText}>Propose a split</Text>
          </Pressable>
        </View>
      ) : null}

      {composing ? (
        <View style={styles.composer} testID="layover-crew-plan-composer">
          <Text style={lay.label}>Who heads back first?</Text>
          {[{ id: 'me', label: 'You' }, ...(mates ?? []).map((m) => ({ id: m.id, label: memberLabel(m) }))].map((o) => {
            const on = leaving.has(o.id);
            return (
              <Pressable
                key={o.id}
                onPress={() => { const next = new Set(leaving); if (on) next.delete(o.id); else next.add(o.id); setLeaving(next); }}
                accessibilityRole="checkbox"
                accessibilityLabel={`${o.label} heads back first`}
                accessibilityState={{ checked: on }} {...webState({ checked: on }, 'checkbox')}
                style={press(styles.choice, on && lay.chipOn)}
              >
                {on ? <CheckCircle2 size={22} strokeWidth={2.4} color={brand.paper} /> : <Circle size={22} strokeWidth={2} color="#85858D" />}
                <Text style={[lay.lead, styles.words, on && lay.chipTextOn]}>{o.label}</Text>
              </Pressable>
            );
          })}
          <TimeStepper label="First group back at the airport by" value={t1} timezone={timezone} onChange={setT1} testID="layover-crew-plan-t1" />
          <TimeStepper label="Everyone else back by" value={t2} timezone={timezone} onChange={setT2} testID="layover-crew-plan-t2" />
          <View style={styles.actions}>
            <Pressable onPress={() => { setComposing(false); setRefused(null); setNotice(null); }} accessibilityRole="button" accessibilityLabel="Cancel the split" style={press(lay.second)}>
              <Text style={lay.secondText}>Cancel</Text>
            </Pressable>
            <Pressable onPress={() => { void propose(); }} disabled={busy} accessibilityRole="button" accessibilityLabel="Propose this split" accessibilityState={{ busy }} style={press(lay.button, busy && lay.off)}>
              {busy ? <ActivityIndicator size="small" color={brand.paper} /> : <Text style={lay.buttonText}>Propose</Text>}
            </Pressable>
          </View>
        </View>
      ) : null}

      {refused ? (
        <View style={styles.parts} testID="layover-crew-plan-refused">
          {refused.branches.map((b) => <BranchRow key={b.key} b={b} timezone={timezone} />)}
        </View>
      ) : null}
      {notice ? <Text style={lay.warn}>{notice}</Text> : null}
    </View>
  );
}

function BranchRow({ b, timezone }: { b: CrewPlanBranch; timezone: string | null }) {
  const who = [b.includesYou ? 'You' : null, b.memberIds.length - (b.includesYou ? 1 : 0) > 0 ? `${b.memberIds.length - (b.includesYou ? 1 : 0)} crewmate${b.memberIds.length - (b.includesYou ? 1 : 0) === 1 ? '' : 's'}` : null, b.hiddenMemberCount > 0 ? `${b.hiddenMemberCount} not showing a profile` : null].filter(Boolean).join(', ');
  return (
    <View style={lay.inset} testID={`layover-crew-plan-branch-${b.key}`}>
      <Text style={[lay.lead, styles.figures]}>{b.key === 'rest' ? 'Everyone else' : 'Heads back first'}: back by {fmtClock(b.returnBy, timezone)}</Text>
      <Text style={lay.quiet}>{who || 'Nobody'}</Text>
      {b.feasible && b.landside === 'caution' ? <Text style={lay.quiet} testID={`layover-crew-plan-branch-${b.key}-caution`}>Leaves the airport: each crewmate checks their own entry before going.</Text> : null}
      {b.feasible
        ? <Text style={lay.body} testID={`layover-crew-plan-branch-${b.key}-ok`}>Fits everyone in this group.</Text>
        : (b.reasons.length > 0 ? b.reasons : ['not_certified']).map((r) => <Text key={r} style={lay.warn}>{crewPlanReasonText(r)}</Text>)}
    </View>
  );
}

function TimeStepper({ label, value, timezone, onChange, testID }: { label: string; value: number; timezone: string | null; onChange: (v: number) => void; testID: string }) {
  return (
    <View style={styles.stepper} testID={testID}>
      <Text style={lay.label}>{label}</Text>
      <View style={styles.steps}>
        <Pressable onPress={() => onChange(value - CREW_PLAN_STEP_MS)} accessibilityRole="button" accessibilityLabel={`${label}: 15 minutes earlier`} style={press(lay.chip, styles.stepBtn)}><Text style={[lay.chipText, styles.figures]}>−15</Text></Pressable>
        <Text style={styles.stepValue}>{fmtClock(new Date(value).toISOString(), timezone)}</Text>
        <Pressable onPress={() => onChange(value + CREW_PLAN_STEP_MS)} accessibilityRole="button" accessibilityLabel={`${label}: 15 minutes later`} style={press(lay.chip, styles.stepBtn)}><Text style={[lay.chipText, styles.figures]}>+15</Text></Pressable>
      </View>
    </View>
  );
}

function Header() {
  return (
    <Text accessibilityRole="header" style={styles.heading}>Crew plan</Text>
  );
}

const styles = StyleSheet.create({
  heading: { ...lay.title, flex: undefined },
  parts: { gap: 12 },
  words: { flex: 1, minWidth: 0 },
  figures: { fontVariant: ['tabular-nums'] },
  statusRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 11 },
  composer: { gap: 12 },
  choice: { ...lay.inset, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  stepper: { ...lay.inset, gap: 10 },
  steps: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  stepBtn: { ...lay.soft, minWidth: 66 },
  stepValue: { ...lay.title, flex: undefined, flexShrink: 1, textAlign: 'center', fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 10 },
});
