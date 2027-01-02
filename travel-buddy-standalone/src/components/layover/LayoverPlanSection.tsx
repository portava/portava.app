/**
 * LayoverPlanSection — the mini-itinerary. Ordered stops, fit-vs-window
 * meter, inline add form, and the non-negotiable "back at the airport"
 * terminal row.
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, Pressable, ActivityIndicator,
} from 'react-native';
import {
  ArrowDown, ArrowUp, Plane, Plus, Trash2, X,
} from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts'; import { webState } from '../../lib/spokenOnWeb.ts';
import { avatar, color } from '../../theme/tokens.ts';
import { FieldInput } from '../ui/formKit.tsx';
import { SettingsSwitch } from '../settings/SettingsUI.tsx';
import { lay, press } from './layoverKit.tsx';
import { fmtClock, fmtDur, inSentences } from './layoverFormat.ts';
import { describePlanFit, type PlanFitTone } from './layoverConstraintFacts.ts';
import {
  addPlanStop, deletePlanStop, reorderPlanStops,
  type PlanFit, type PlanStop, type StopsResponse,
} from '../../services/layover.ts';

interface Props {
  sessionId: string;
  stops: PlanStop[];
  planFit: PlanFit;
  timezone: string;
  canEdit: boolean;
  onChanged: (res: StopsResponse) => void;
  onError: (msg: string) => void;
}

/** The meter's fill, per answer. ONE green: `fits`. */
const FIT_TONE_FG: Record<PlanFitTone, string> = {
  fits: color.success,
  unconfirmed: brand.orange,
  unknown: '#85858D',
  over: brand.orange,
  blocked: brand.orange,
};

const DUR_CHOICES = [30, 45, 60, 90, 120];
/**
 * No zero. A stop outside the airport reached in no time is not a journey the
 * traveller can pick; the chip that offered it wrote a measured `travel_min: 0`
 * into the plan, and the fit meter then certified a window it had charged
 * nothing to reach and nothing to come back from (census L47). The server
 * refuses that write now, so offering it here would only produce an error.
 */
const TRAVEL_CHOICES = [10, 20, 30, 45, 60];

export function LayoverPlanSection(props: Props) {
  return <LayoverPlanEditor key={props.sessionId} {...props} />;
}

function LayoverPlanEditor({
  sessionId, stops, planFit, timezone, canEdit, onChanged, onError,
}: Props) {
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [durationMin, setDurationMin] = useState(60);
  const [travelMin, setTravelMin] = useState(20);
  const [insideAirport, setInsideAirport] = useState(false);
  const activeRequest = useRef<object | null>(null);
  const draftRevision = useRef(0);

  useLayoutEffect(() => {
    setBusy(false);
    return () => { activeRequest.current = null; };
  }, [canEdit]);

  const updateDraft = (update: () => void) => {
    draftRevision.current += 1;
    update();
  };

  const run = async (
    fn: () => Promise<StopsResponse | null>,
    failMsg: string,
    onSuccess?: () => void,
  ): Promise<boolean> => {
    if (!canEdit || activeRequest.current) return false;
    const request = {};
    activeRequest.current = request;
    setBusy(true);
    try {
      const res = await fn();
      if (activeRequest.current !== request) return false;
      if (!res) {
        onError(failMsg);
        return false;
      }
      onChanged(res);
      if (activeRequest.current === request) onSuccess?.();
      return true;
    } catch {
      if (activeRequest.current === request) onError(failMsg);
      return false;
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = null;
        setBusy(false);
      }
    }
  };

  const handleAdd = () => {
    const name = title.trim();
    if (!name) { onError('Give the stop a name first.'); return; }
    const revision = draftRevision.current;
    void run(
      () => addPlanStop(sessionId, {
        title: name, durationMin, travelMin: insideAirport ? 0 : travelMin, insideAirport,
      }),
      'Could not add the stop.',
      () => {
        if (draftRevision.current !== revision) return;
        setTitle('');
        setAdding(false);
      },
    );
  };

  const handleMove = (index: number, dir: -1 | 1) => {
    const next = [...stops];
    const j = index + dir;
    if (j < 0 || j >= next.length) return;
    [next[index], next[j]] = [next[j], next[index]];
    run(() => reorderPlanStops(sessionId, next.map((s) => s.id)), 'Could not reorder.');
  };

  const handleDelete = (stopId: string) =>
    run(() => deletePlanStop(sessionId, stopId), 'Could not remove the stop.');

  const pct = planFit.usableMinutes > 0
    ? Math.min(100, (planFit.neededMin / planFit.usableMinutes) * 100)
    : 100;
  const fit = describePlanFit(planFit, stops, fmtDur);

  return (
    <View style={styles.card}>
      <View style={lay.head}>
        <Text accessibilityRole="header" style={[lay.chapter, styles.heading]}>Your mini-plan</Text>
        {busy && <ActivityIndicator size="small" color={brand.ink} />}
      </View>

      {/* Fit meter. FIVE answers, and one green. Three are the clock's — the
          server will not certify a total that omits a journey nobody stated,
          and "Over by 0m" is what rendering that refusal as a simple `false`
          used to say (census L47). Two are the landside gate's: a plan that
          leaves the airport is `blocked` when the gate is closed and
          `unconfirmed` when it is not open, and says why. The words and the
          tone are `describePlanFit`'s (layoverConstraintFacts.ts). */}
      {stops.length > 0 && (
        <View style={styles.fitBox} testID="layover-plan-fit">
          <View style={styles.fitTrack}>
            <View
              style={[styles.fitFill, { width: `${pct}%`, backgroundColor: FIT_TONE_FG[fit.tone] }]}
              testID={`layover-plan-fit-${fit.tone}`}
            />
          </View>
          <Text style={lay.lead} testID="layover-plan-fit-text">{fit.text}</Text>
          {fit.reasons.map((r) => (
            <Text key={r.code} style={lay.quiet} testID={`layover-plan-fit-reason-${r.code}`}>{inSentences(r.sentence)}</Text>
          ))}
        </View>
      )}

      {stops.length === 0 && (
        <Text style={lay.body}>
          No stops yet. Add one below or tap “Add to plan” on a recommendation.
        </Text>
      )}

      {/* The way through the plan, in the order it is walked: how long the way to a stop takes, and how long one stays. */}
      {stops.length > 0 && (
        <View>
          {stops.map((s, i) => (
            <View key={s.id} style={styles.stopRow}>
              <View style={styles.rail}>
                <View style={[styles.railLine, i === 0 && styles.railFirst]} />
                <View style={[styles.node, s.insideAirport && styles.nodeInside]}>
                  <Text style={[styles.nodeText, s.insideAirport && styles.nodeTextInside]}>{i + 1}</Text>
                </View>
              </View>
              <View style={styles.stop}>
                {!s.insideAirport && s.travelMin > 0 && (
                  <Text style={styles.travel}>+{s.travelMin}m travel</Text>
                )}
                <Text style={styles.stopTitle} numberOfLines={3}>{s.title}</Text>
                {s.locationLabel ? <Text style={lay.quiet} numberOfLines={2}>{s.locationLabel}</Text> : null}
                {s.insideAirport && <Text style={lay.quiet}>in airport</Text>}
                <View style={styles.stopFoot}>
                  <View style={styles.stopMeta}>
                    <Text style={styles.stay}>{fmtDur(s.durationMin)}</Text>
                  </View>
                  {canEdit && (
                    <View style={styles.stopActions}>
                      <Pressable accessibilityRole="button" accessibilityLabel={`Move ${s.title} up`} accessibilityState={{ disabled: i === 0 }} style={press(styles.act, i === 0 && styles.actOff)} disabled={i === 0} onPress={() => handleMove(i, -1)}>
                        <ArrowUp size={20} strokeWidth={2.3} color={brand.ink} />
                      </Pressable>
                      <Pressable accessibilityRole="button" accessibilityLabel={`Move ${s.title} down`} accessibilityState={{ disabled: i === stops.length - 1 }} style={press(styles.act, i === stops.length - 1 && styles.actOff)} disabled={i === stops.length - 1} onPress={() => handleMove(i, 1)}>
                        <ArrowDown size={20} strokeWidth={2.3} color={brand.ink} />
                      </Pressable>
                      <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${s.title}`} style={press(styles.act)} onPress={() => handleDelete(s.id)}>
                        <Trash2 size={20} strokeWidth={2.2} color={brand.ink} />
                      </Pressable>
                    </View>
                  )}
                </View>
              </View>
            </View>
          ))}

          {/* Hard terminal row — always the last line of any plan */}
          <View style={styles.terminalRow}>
            <Plane size={26} strokeWidth={2.3} color={brand.ink} />
            <Text style={styles.terminalText}>
              Back at the airport by <Text style={styles.terminalTime}>{fmtClock(planFit.backByTime, timezone).replace(/\s/g, '\u00a0')}</Text>. No exceptions.
            </Text>
          </View>
        </View>
      )}

      {/* Add stop */}
      {canEdit && !adding && (
        <Pressable accessibilityRole="button" style={press(lay.second, lay.soft)} onPress={() => updateDraft(() => setAdding(true))}>
          <Plus size={20} strokeWidth={2.4} color={brand.ink} />
          <Text style={lay.secondText}>Add a stop</Text>
        </Pressable>
      )}

      {canEdit && adding && (
        <View style={styles.form}>
          <View style={styles.formHead}>
            <Text style={lay.title}>New stop</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" style={press(styles.act)} onPress={() => updateDraft(() => setAdding(false))}><X size={20} strokeWidth={2.4} color={brand.ink} /></Pressable>
          </View>
          <FieldInput
            style={styles.input}
            placeholder="e.g. Ramen at the old market" accessibilityLabel="New stop"
            value={title}
            onChangeText={(value) => updateDraft(() => setTitle(value))}
          />
          <Text style={lay.label}>How long there?</Text>
          <View style={lay.row}>
            {DUR_CHOICES.map((d) => (
              <Pressable accessibilityRole="button" accessibilityState={{ selected: durationMin === d }} {...webState({ selected: durationMin === d })} key={d} style={press(lay.chip, durationMin === d && lay.chipOn)} onPress={() => updateDraft(() => setDurationMin(d))}>
                <Text style={[lay.chipText, durationMin === d && lay.chipTextOn]}>{fmtDur(d)}</Text>
              </Pressable>
            ))}
          </View>
          {!insideAirport && (
            <>
              <Text style={lay.label}>Travel time (one way)</Text>
              <View style={lay.row}>
                {TRAVEL_CHOICES.map((d) => (
                  <Pressable accessibilityRole="button" accessibilityState={{ selected: travelMin === d }} {...webState({ selected: travelMin === d })} key={d} style={press(lay.chip, travelMin === d && lay.chipOn)} onPress={() => updateDraft(() => setTravelMin(d))}>
                    <Text style={[lay.chipText, travelMin === d && lay.chipTextOn]}>{`${d}m`}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          )}
          <View style={styles.switchRow}>
            <Text style={lay.label}>Inside the airport</Text>
            <SettingsSwitch accessibilityLabel="Inside the airport" value={insideAirport} onValueChange={(value) => updateDraft(() => setInsideAirport(value))} />
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Add to plan" accessibilityState={{ busy }} style={press(lay.button, busy && lay.off)} onPress={handleAdd} disabled={busy}>
            <Text style={lay.buttonText}>Add to plan</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // A chapter of the page: it stands on the white itself, and only the form is a panel.
  card:      { gap: 16 },
  heading:   { flex: 1 },

  fitBox:    { gap: 9 },
  fitTrack:  { height: 12, borderRadius: 6, backgroundColor: '#E6E7EB', overflow: 'hidden' },
  fitFill:   { height: 12, borderRadius: 6 },

  stopRow:   { flexDirection: 'row', gap: 14 },
  rail:      { width: avatar.s44, alignItems: 'center' },
  railLine:  { position: 'absolute', top: 0, bottom: 0, width: 3, backgroundColor: '#DCDDE3' },
  railFirst: { top: 20 },
  node:      { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  nodeInside:{ backgroundColor: brand.soft },
  nodeText:  { fontSize: 18, lineHeight: 22, fontWeight: '900', letterSpacing: -0.5, color: brand.paper },
  nodeTextInside: { color: brand.ink },
  stop:      { flex: 1, minWidth: 0, gap: 2, paddingTop: 9, paddingBottom: 22 },
  travel:    { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: '#5D5D64', fontVariant: ['tabular-nums'] },
  stopTitle: { ...voice.card, color: brand.ink },
  stopFoot:  { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 4 },
  stopMeta:  { flexDirection: 'row', alignItems: 'baseline', gap: 8, flexShrink: 1 },
  stay:      { ...voice.section, color: brand.ink, fontVariant: ['tabular-nums'] },
  stopActions: { flexDirection: 'row', gap: 6 },
  act:       { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  actOff:    { opacity: 0.35 },

  terminalRow: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: brand.orange, borderRadius: corner.ticket, paddingHorizontal: 18, paddingVertical: 16 },
  terminalText:{ ...voice.card, fontSize: 19, lineHeight: 24, color: brand.ink, flex: 1 },
  terminalTime:{ fontWeight: '900' },

  form:      { ...lay.panel, gap: 14 },
  formHead:  lay.head,
  input:     { backgroundColor: brand.paper },
  switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, minHeight: 44 },
});
