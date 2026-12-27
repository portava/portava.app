/**
 * LayoverPlanSection — the mini-itinerary. Ordered stops, fit-vs-window
 * meter, inline add form, and the non-negotiable "back at the airport"
 * terminal row.
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, Pressable, TextInput, Switch, ActivityIndicator,
} from 'react-native';
import {
  ArrowDown, ArrowUp, ListChecks, Plane, Plus, Trash2, X,
} from 'lucide-react-native';
import { color, space, radius, type as t, icon } from '../../theme/tokens.ts';
import { fmtClock, fmtDur } from './layoverFormat.ts';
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
  unconfirmed: color.warn,
  unknown: color.mute,
  over: color.signal,
  blocked: color.signal,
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
      <View style={styles.headRow}>
        <ListChecks size={18} color={color.ink} />
        <Text style={styles.heading}>Your mini-plan</Text>
        {busy && <ActivityIndicator size="small" color={color.deep} />}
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
          <Text style={styles.fitText} testID="layover-plan-fit-text">{fit.text}</Text>
          {fit.reasons.map((r) => (
            <Text key={r.code} style={styles.fitText} testID={`layover-plan-fit-reason-${r.code}`}>·  {r.sentence}</Text>
          ))}
        </View>
      )}

      {stops.length === 0 && (
        <Text style={styles.empty}>
          No stops yet. Add one below or tap “Add to plan” on a recommendation.
        </Text>
      )}

      {stops.map((s, i) => (
        <View key={s.id} style={styles.stopRow}>
          <View style={styles.orderCol}>
            <Text style={styles.orderNum}>{i + 1}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.stopTitle} numberOfLines={1}>{s.title}</Text>
            <View style={styles.stopMeta}>
              <Text style={styles.metaStamp}>{fmtDur(s.durationMin)}</Text>
              {!s.insideAirport && s.travelMin > 0 && (
                <Text style={styles.metaStamp}>+{s.travelMin}m travel</Text>
              )}
              {s.insideAirport && <Text style={[styles.metaStamp, { color: color.deep }]}>in airport</Text>}
              {s.locationLabel ? <Text style={styles.metaStamp} numberOfLines={1}>{s.locationLabel}</Text> : null}
            </View>
          </View>
          {canEdit && (
            <View style={styles.stopActions}>
              <Pressable accessibilityRole="button" accessibilityLabel={`Move ${s.title} up`} hitSlop={{ top: 14, bottom: 14, left: 22, right: 6 }} disabled={i === 0} onPress={() => handleMove(i, -1)}>
                <ArrowUp size={16} color={i === 0 ? color.haze : color.mute} />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={`Move ${s.title} down`} hitSlop={{ top: 14, bottom: 14, left: 6, right: 6 }} disabled={i === stops.length - 1} onPress={() => handleMove(i, 1)}>
                <ArrowDown size={16} color={i === stops.length - 1 ? color.haze : color.mute} />
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${s.title}`} hitSlop={{ top: 14, bottom: 14, left: 6, right: 22 }} onPress={() => handleDelete(s.id)}>
                <Trash2 size={16} color={color.signalDim} />
              </Pressable>
            </View>
          )}
        </View>
      ))}

      {/* Hard terminal row — always the last line of any plan */}
      {stops.length > 0 && (
        <View style={styles.terminalRow}>
          <Plane size={14} color={color.signal} />
          <Text style={styles.terminalText}>
            Back at {`the airport`} by <Text style={styles.terminalTime}>{fmtClock(planFit.backByTime, timezone)}</Text> — no exceptions
          </Text>
        </View>
      )}

      {/* Add stop */}
      {canEdit && !adding && (
        <Pressable accessibilityRole="button" style={styles.addBtn} onPress={() => updateDraft(() => setAdding(true))}>
          <Plus size={15} color={color.deep} />
          <Text style={styles.addBtnText}>Add a stop</Text>
        </Pressable>
      )}

      {canEdit && adding && (
        <View style={styles.form}>
          <View style={styles.formHead}>
            <Text style={styles.formTitle}>New stop</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" hitSlop={{ top: 17, bottom: 11, left: 16, right: 12 }} onPress={() => updateDraft(() => setAdding(false))}><X size={16} color={color.mute} /></Pressable>
          </View>
          <TextInput
            style={styles.input}
            placeholder="e.g. Ramen at the old market" accessibilityLabel="New stop"
            placeholderTextColor={color.faint}
            value={title}
            onChangeText={(value) => updateDraft(() => setTitle(value))}
          />
          <Text style={styles.formLabel}>How long there?</Text>
          <View style={styles.chipRow}>
            {DUR_CHOICES.map((d) => (
              <Pressable accessibilityRole="button" accessibilityState={{ selected: durationMin === d }} key={d} style={[styles.chip, durationMin === d && styles.chipActive]} onPress={() => updateDraft(() => setDurationMin(d))}>
                <Text style={[styles.chipText, durationMin === d && styles.chipTextActive]}>{fmtDur(d)}</Text>
              </Pressable>
            ))}
          </View>
          {!insideAirport && (
            <>
              <Text style={styles.formLabel}>Travel time (one way)</Text>
              <View style={styles.chipRow}>
                {TRAVEL_CHOICES.map((d) => (
                  <Pressable accessibilityRole="button" accessibilityState={{ selected: travelMin === d }} key={d} style={[styles.chip, travelMin === d && styles.chipActive]} onPress={() => updateDraft(() => setTravelMin(d))}>
                    <Text style={[styles.chipText, travelMin === d && styles.chipTextActive]}>{`${d}m`}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          )}
          <View style={styles.switchRow}>
            <Text style={styles.formLabel}>Inside the airport</Text>
            <Switch accessibilityLabel="Inside the airport" value={insideAirport} onValueChange={(value) => updateDraft(() => setInsideAirport(value))} trackColor={{ true: color.deep, false: color.haze }} />
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Add to plan" accessibilityState={{ busy }} style={[styles.saveBtn, busy && { opacity: 0.6 }]} onPress={handleAdd} disabled={busy}>
            <Text style={styles.saveBtnText}>Add to plan</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card:      { backgroundColor: color.paperRaised, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.lg, gap: space.sm },
  headRow:   { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  heading:   { ...t.heading, color: color.ink, flex: 1 },
  empty:     { ...t.small, color: color.faint },

  fitBox:    { gap: 6 },
  fitTrack:  { height: 6, borderRadius: 3, backgroundColor: color.haze, overflow: 'hidden' },
  fitFill:   { height: 6, borderRadius: 3 },
  fitText:   { ...t.small, color: color.mute },

  stopRow:   { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  orderCol:  { width: icon.s26, height: icon.s26, borderRadius: icon.s26 / 2, backgroundColor: color.paper, alignItems: 'center', justifyContent: 'center' },
  orderNum:  { ...t.stamp, color: color.mute },
  stopTitle: { ...t.bodyStrong, color: color.ink },
  stopMeta:  { flexDirection: 'row', gap: space.sm, marginTop: 2, flexWrap: 'wrap' },
  metaStamp: { ...t.stamp, color: color.faint },
  stopActions: { flexDirection: 'row', gap: space.md, alignItems: 'center' },

  terminalRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: 'rgba(255,77,46,0.08)', borderRadius: radius.md, padding: space.md },
  terminalText:{ ...t.small, color: color.ink, flex: 1 },
  terminalTime:{ fontWeight: '800', color: color.signalDim },

  addBtn:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1, borderColor: color.deep, borderStyle: 'dashed', borderRadius: radius.md, paddingVertical: space.md },
  addBtnText:{ ...t.bodyStrong, color: color.deep },

  form:      { backgroundColor: color.paper, borderRadius: radius.md, padding: space.md, gap: space.sm },
  formHead:  { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  formTitle: { ...t.bodyStrong, color: color.ink },
  input:     { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, padding: space.md, ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink },
  formLabel: { ...t.stamp, color: color.mute, marginTop: 4 },
  chipRow:   { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip:      { borderWidth: 1, borderColor: color.haze, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: color.paperRaised },
  chipActive:{ backgroundColor: color.ink, borderColor: color.ink },
  chipText:  { ...t.small, color: color.mute },
  chipTextActive: { color: color.onInk },
  switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  saveBtn:   { backgroundColor: color.ink, borderRadius: radius.md, paddingVertical: space.md, alignItems: 'center', marginTop: 4 },
  saveBtnText: { ...t.bodyStrong, color: color.onInk },
});
