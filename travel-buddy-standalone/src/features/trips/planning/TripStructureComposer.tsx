/**
 * TripStructureComposer — the product's writer for §5.1's stages, legs and
 * commitments, and §8's goals.
 *
 * TripStageSpineCard draws the stage spine (GET /trips/:tripId/structure) and
 * the decisions read serves goals; until this control nothing in the app could
 * ADD to either, so `trip_stages`, `trip_legs`, `trip_commitments` and
 * `trip_goals` stayed empty on every real trip (census-trips TR78, TR79, TR81,
 * TR84, and the lead's ruling that a table row is correct only when the product
 * can populate it). Each entry goes through the kernel (tripStructureEntries.ts).
 *
 * WHAT IT ASKS FOR, AND WHY NO MORE
 * =================================
 *   Stage       its type and its city. The city is the anchor 2760 requires;
 *               its time zone comes from the city (the canonical gateway's
 *               city rows carry one; the location registry does not), else
 *               from the trip, and is shown before anything is sent. A city
 *               with neither is said, and this phone's zone is OFFERED — used
 *               only on a tap, and labelled as the phone's. The position is
 *               the next free one on the spine, read from the structure.
 *   Leg         two different stages of this trip and how you travel between.
 *   Commitment  its type, how fixed it is, and optionally its stage.
 *   Goal        its type, priority, and whether it is the crew's or yours alone.
 * Dates and times are not asked for: every one of those columns is optional in
 * the table and nothing here pretends to know them.
 *
 * WHAT IT DOES NOT DO
 * ===================
 * It does not claim a write it has not seen. "Added" is shown only on the
 * kernel's word; a refusal is shown with its reason; an unreachable kernel is
 * "nothing was added" with a retry of THE SAME command (same key, same
 * payload), so a retry can never add the row twice. A structure read that
 * failed is said, not drawn as a trip with no stages.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import { CheckCircle2, Milestone } from 'lucide-react-native';

import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts';
import type { Place } from '../../../lib/location/placeTypes.ts';
import { GlobalPlacePicker } from '../../../components/selectors/GlobalPlacePicker.tsx';
import { GEO_FIELD_IDS } from '../../../platform/input-assistance/geographic/geoFields.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';
import type { InputContext } from '../../../platform/input-assistance/types/inputContext.ts';
import { fetchTripStructure, fetchTripDecisions, type StructureRead, type DecisionRead } from './tripDecisions.ts'; import { TripItineraryPaste } from './TripItineraryPaste.tsx'; // census G160
import {
  addStage, addLeg, addCommitment, addGoal, structureEntryKey, nextStageSequence, isUuid,
  STAGE_TYPES, LEG_TYPES, COMMITMENT_TYPES, COMMITMENT_FLEXIBILITIES, GOAL_TYPES, GOAL_PRIORITIES, GOAL_SCOPES,
  type StageType, type LegType, type CommitmentType, type CommitmentFlexibility, type GoalType, type GoalPriority, type GoalScope,
  type StructureEntryResult,
} from './tripStructureEntries.ts'; import { StageBoundsFields, CommitmentDetailsFields } from './StructureDetailFields.tsx'; import { stageBoundsDraft, commitmentDetailsDraft, commitmentZone, EMPTY_STAGE_BOUNDS, EMPTY_COMMITMENT_DETAILS, type StageBoundsValue, type CommitmentDetailsValue } from './structureDetailDrafts.ts'; import type { StageBounds, CommitmentFields } from './tripStructureDetails.ts'; import { readPlan, shiftedHours } from '../stages/shiftedHours.ts'; import { tr } from '../../../i18n/index.ts'; import { dotted } from '../../../lib/inLine.ts'; // census-trips TR13/TR15/TR78/TR122-TR127: boundaries and §7.1 fields

export type StructureKind = 'stage' | 'leg' | 'commitment' | 'goal';

/** The slice of GlobalPlacePicker this composer uses; a test hands in its own. */
export interface CityPickerProps {
  visible: boolean;
  onSelect: (place: Place) => void;
  onClose: () => void;
  mode?: 'all' | 'city';
  title?: string;
  usedFor?: string;
  /** Opts the picker into the canonical gateway, whose city rows carry a time zone. */
  assistContext?: InputContext;
  assistFieldId?: string;
}

interface Props {
  tripId: string;
  /** The trip's own time zone, used only when the picked city carries none. */
  tripTimezone?: string | null;
  onAdded?: (kind: StructureKind) => void;
  /** Test seams. */
  loadStructure?: typeof fetchTripStructure;
  loadDecisions?: typeof fetchTripDecisions;
  addStageEntry?: typeof addStage; loadPlan?: typeof readPlan;
  addLegEntry?: typeof addLeg;
  addCommitmentEntry?: typeof addCommitment;
  addGoalEntry?: typeof addGoal;
  PlacePicker?: React.ComponentType<CityPickerProps>;
  deviceTimezone?: () => string | null;
}

const STAGE_LABEL: Record<StageType, string> = { city: tr('tripPayments.stageCityType'), transit: tr('tripPayments.stageTransit'), lodging: tr('tripPayments.typeLodging'), excursion: tr('tripPayments.stageExcursion'), layover: tr('tripPayments.stageLayover') };
const LEG_LABEL: Record<LegType, string> = { flight: tr('tripPayments.legFlight'), train: tr('tripPayments.legTrain'), bus: tr('tripPayments.legBus'), ferry: tr('tripPayments.legFerry'), car: tr('tripPayments.legCar'), walk: tr('tripPayments.legWalk'), other: tr('tripPayments.typeOther') };
const COMMITMENT_LABEL: Record<CommitmentType, string> = { lodging: tr('tripPayments.typeLodging'), transport: tr('tripPayments.typeTransport'), event: tr('tripPayments.typeEvent'), booking: tr('tripPayments.typeBooking'), meeting: tr('tripPayments.typeMeeting'), other: tr('tripPayments.typeOther') };
const FLEX_LABEL: Record<CommitmentFlexibility, string> = { fixed: tr('tripPayments.fixed'), shiftable: tr('tripPayments.canShift'), flexible: tr('tripPayments.flexible') };
const GOAL_LABEL: Record<GoalType, string> = { rest: tr('tripPayments.goalRest'), budget: tr('tripPayments.goalBudget'), experience: tr('tripPayments.goalExperience'), social: tr('tripPayments.goalSocial'), logistics: tr('tripPayments.goalLogistics'), safety: tr('tripPayments.goalSafety'), other: tr('tripPayments.typeOther') };
const PRIORITY_LABEL: Record<GoalPriority, string> = { low: tr('tripPayments.priorityLow'), normal: tr('tripPayments.priorityNormal'), high: tr('tripPayments.priorityHigh') };
const SCOPE_LABEL: Record<GoalScope, string> = { shared: tr('tripPayments.sharedWithTheCrew'), personal: tr('tripPayments.justMe') };
const KIND_LABEL: Record<StructureKind, string> = { stage: tr('tripPayments.kindStage'), leg: tr('tripPayments.kindLeg'), commitment: tr('tripPayments.kindCommitment'), goal: tr('tripPayments.kindGoal') };
const SUBMIT_LABEL: Record<StructureKind, string> = { stage: tr('tripPayments.addStage'), leg: tr('tripPayments.addLeg'), commitment: tr('tripPayments.addCommitment'), goal: tr('tripPayments.addGoal') }; const ADD_ONE_LABEL: Record<StructureKind, string> = { stage: tr('tripPayments.addAStage'), leg: tr('tripPayments.addALeg'), commitment: tr('tripPayments.addACommitment'), goal: tr('tripPayments.addAGoal') };

type Stage = { id: string; stageType: string; sequence: number };
type PickedCity = { name: string; cityId: string | null; timezone: string | null; timezoneFrom: 'city' | 'trip' | 'device' | null };

/** This phone's IANA zone, or null where the runtime cannot say. Only ever used on an explicit tap. */
export function phoneTimezone(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === 'string' && tz.trim() ? tz.trim() : null;
  } catch {
    return null;
  }
}

/** What one tap sent, kept whole so a retry re-sends exactly it. */
type Sent =
  | { kind: 'stage'; input: { stageType: string; cityId: string | null; timezone: string | null; sequence: number } & StageBounds }
  | { kind: 'leg'; input: { legType: string; fromStageId: string; toStageId: string } }
  | { kind: 'commitment'; input: { type: string; flexibility: string; stageId: string | null } & CommitmentFields }
  | { kind: 'goal'; input: { type: string; priority: string; scope: string } };
type Attempt = { sent: Sent; key: string; result: StructureEntryResult | 'pending'; /** Of a stage: the plan before it, and which of its hours are shown otherwise or are less certain since. */ before?: Awaited<ReturnType<typeof readPlan>>; note?: string | null };

const GOAL_STATUS: Record<string, string> = { met: tr('tripPayments.goalMet'), abandoned: tr('tripPayments.goalAbandoned') }; function stageName(s: Stage): string {
  return `${s.sequence}. ${STAGE_LABEL[s.stageType as StageType] ?? s.stageType}`;
}

function Chip({ label, on, onPress, testID, a11y }: { label: string; on: boolean; onPress: () => void; testID: string; a11y?: string }) {
  return (
    <Pressable
      onPress={onPress} style={[s.button, on && s.buttonOn]} testID={testID}
      accessibilityRole="button" accessibilityLabel={a11y ?? label} accessibilityState={{ selected: on }}
    >
      <Text style={[s.buttonText, on && s.buttonTextOn]}>{label}</Text>
    </Pressable>
  );
}

export function TripStructureComposer({
  tripId, tripTimezone = null, onAdded,
  loadStructure = fetchTripStructure, loadDecisions = fetchTripDecisions,
  addStageEntry = addStage, loadPlan = readPlan, addLegEntry = addLeg, addCommitmentEntry = addCommitment, addGoalEntry = addGoal,
  PlacePicker = GlobalPlacePicker, deviceTimezone = phoneTimezone,
}: Props) {
  const [mode, setMode] = useState<StructureKind | null>(null);
  const [structure, setStructure] = useState<StructureRead | undefined>(undefined);
  const [decisions, setDecisions] = useState<DecisionRead | undefined>(undefined);

  const [stageType, setStageType] = useState<StageType | null>(null);
  const [city, setCity] = useState<PickedCity | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false); const [bounds, setBounds] = useState<StageBoundsValue>(EMPTY_STAGE_BOUNDS);

  const [legType, setLegType] = useState<LegType | null>(null);
  const [fromId, setFromId] = useState<string | null>(null);
  const [toId, setToId] = useState<string | null>(null);

  const [commitmentType, setCommitmentType] = useState<CommitmentType | null>(null);
  // The kernel's own default, shown selected rather than applied unseen.
  const [flexibility, setFlexibility] = useState<CommitmentFlexibility>('flexible');
  const [commitmentStage, setCommitmentStage] = useState<string | null>(null); const [details, setDetails] = useState<CommitmentDetailsValue>(EMPTY_COMMITMENT_DETAILS); const [detailsPhoneZone, setDetailsPhoneZone] = useState<string | null>(null);

  const [goalType, setGoalType] = useState<GoalType | null>(null);
  const [priority, setPriority] = useState<GoalPriority>('normal');
  const [scope, setScope] = useState<GoalScope>('shared');

  const [attempt, setAttempt] = useState<Attempt | null>(null);

  // A re-read replaces the answer when it arrives; only "Try again" clears it first.
  const readStructure = useCallback(async () => { setStructure(await loadStructure(tripId)); }, [tripId, loadStructure]);
  const readGoals = useCallback(async () => { setDecisions(await loadDecisions(tripId)); }, [tripId, loadDecisions]);

  useEffect(() => {
    let current = true;
    void loadStructure(tripId).then((r) => { if (current) setStructure(r); });
    return () => { current = false; };
  }, [tripId, loadStructure]);

  const stages: Stage[] = structure?.state === 'ok'
    ? [...structure.structure.stages].sort((a, b) => a.sequence - b.sequence)
    : [];
  const detailsZone = commitmentZone(structure?.state === 'ok' ? structure.structure.stages : [], commitmentStage, tripTimezone, detailsPhoneZone); // a commitment's times: its stage's zone, else the trip's, else this phone's once chosen
  const send = useCallback(async (sent: Sent, key: string, known?: Attempt['before']) => {
    setAttempt({ sent, key, result: 'pending' }); const before = sent.kind === 'stage' && known === undefined ? await loadPlan(tripId) : known;
    const result =
      sent.kind === 'stage' ? await addStageEntry(tripId, sent.input, key)
      : sent.kind === 'leg' ? await addLegEntry(tripId, sent.input, key)
      : sent.kind === 'commitment' ? await addCommitmentEntry(tripId, sent.input, key)
      : await addGoalEntry(tripId, sent.input, key);
    setAttempt({ sent, key, result, before });
    if (result.state === 'recorded') {
      if (sent.kind === 'stage') { setStageType(null); setCity(null); setBounds(EMPTY_STAGE_BOUNDS); }
      if (sent.kind === 'leg') { setLegType(null); setFromId(null); setToId(null); }
      if (sent.kind === 'commitment') { setCommitmentType(null); setFlexibility('flexible'); setCommitmentStage(null); setDetails(EMPTY_COMMITMENT_DETAILS); }
      if (sent.kind === 'goal') { setGoalType(null); setPriority('normal'); setScope('shared'); }
      onAdded?.(sent.kind); if (sent.kind === 'stage') { const dated = Boolean(sent.input.startsAt || sent.input.endsAt); void loadPlan(tripId).then((after) => setAttempt((a) => (a?.key === key ? { ...a, note: shiftedHours(before ?? null, after, dated) } : a))); }
    }
    // A stage, leg or commitment refused or added changes what the next one is
    // built from (the free position, the stages to choose); re-read rather than
    // build the next tap on a spine that is no longer the trip's.
    if (result.state !== 'unavailable') {
      if (sent.kind === 'goal') void readGoals(); else void readStructure();
    }
  }, [tripId, addStageEntry, loadPlan, addLegEntry, addCommitmentEntry, addGoalEntry, onAdded, readStructure, readGoals]);

  const draft = (): Sent | null => {
    switch (mode) {
      case 'stage':
        if (!stageType || !city || structure?.state !== 'ok' || !stageBoundsDraft(bounds, city.timezone).ready) return null;
        return { kind: 'stage', input: { stageType, cityId: city.cityId, timezone: city.timezone, sequence: nextStageSequence(stages), ...stageBoundsDraft(bounds, city.timezone).value } };
      case 'leg':
        if (!legType || !fromId || !toId || fromId === toId) return null;
        return { kind: 'leg', input: { legType, fromStageId: fromId, toStageId: toId } };
      case 'commitment':
        if (!commitmentType || !commitmentDetailsDraft(details, detailsZone.zone).ready) return null;
        return { kind: 'commitment', input: { type: commitmentType, flexibility, stageId: commitmentStage, ...commitmentDetailsDraft(details, detailsZone.zone).value } };
      case 'goal':
        if (!goalType) return null;
        return { kind: 'goal', input: { type: goalType, priority, scope } };
      default:
        return null;
    }
  };

  const onCity = (place: Place) => {
    setPickerOpen(false);
    const fromCity = typeof place.timezone === 'string' && place.timezone.trim() ? place.timezone.trim() : null;
    const tz = fromCity ?? (tripTimezone && tripTimezone.trim() ? tripTimezone.trim() : null);
    setCity({
      name: place.displayName || place.name,
      cityId: isUuid(place.canonicalId) ? place.canonicalId : null,
      timezone: tz,
      timezoneFrom: fromCity ? 'city' : tz ? 'trip' : null,
    });
  };

  const phoneZone = city && !city.timezone ? deviceTimezone() : null;
  const busy = attempt?.result === 'pending';
  const res = attempt && attempt.result !== 'pending' ? attempt.result : null;
  const next = draft();
  const stageAnchorOk = city !== null && city.cityId !== null && city.timezone !== null;
  const ready = next !== null && (mode !== 'stage' || stageAnchorOk);

  return (
    <View style={s.wrap} testID="trip-structure-composer">
      <View style={s.row}>
        <Milestone size={14} color={color.deep} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>{tr('tripPayments.addStageLegCommitmentGoal')}</Text>
          <View style={s.buttons}>
            {(['stage', 'leg', 'commitment', 'goal'] as const).map((k) => (
              <Chip key={k} label={KIND_LABEL[k]} on={mode === k} onPress={() => { setMode(k); setAttempt(null); if (k === 'goal' && decisions === undefined) void readGoals(); }} testID={`structure-compose-${k}`} a11y={ADD_ONE_LABEL[k]} />
            ))}
          </View>
          <TripItineraryPaste tripId={tripId} tripTimezone={tripTimezone} stages={stages} deviceTimezone={deviceTimezone} onAdded={() => onAdded?.('commitment')} />
          {mode && mode !== 'goal' ? (
            structure === undefined ? (
              <ActivityIndicator size="small" color={color.signal} style={{ alignSelf: 'flex-start', marginTop: space.xs }} testID="structure-compose-reading" accessibilityLabel={tr('tripPayments.readingThisTripsStages')} />
            ) : structure.state !== 'ok' ? (
              <View testID="structure-compose-read-failed">
                <Text style={[s.detail, { color: color.signalStrong }]}>
                  {tr('tripPayments.couldntReadTripsStages', { detail: structure.state === 'off' ? tr('tripPayments.notSignedIn') : errorCopy(structure.detail, tr('tripPayments.serverGaveNoUsableAnswer')) })}
                </Text>
                <Pressable onPress={() => { setStructure(undefined); void readStructure(); }} style={s.button} testID="structure-compose-reread" accessibilityRole="button" accessibilityLabel={tr('tripPayments.readTripsStagesAgain')}>
                  <Text style={s.buttonText}>{tr('common.tryAgain')}</Text>
                </Pressable>
              </View>
            ) : null
          ) : null}

          {mode === 'stage' ? (
            <View testID="structure-compose-stage-form">
              <Text style={s.detail}>{tr('tripPayments.whatKindOfStage')}</Text>
              <View style={s.buttons}>
                {STAGE_TYPES.map((v) => (
                  <Chip key={v} label={STAGE_LABEL[v]} on={stageType === v} onPress={() => setStageType(v)} testID={`stage-type-${v}`} />
                ))}
              </View>
              <Pressable onPress={() => setPickerOpen(true)} style={s.button} testID="stage-city-pick" accessibilityRole="button" accessibilityLabel={tr('tripPayments.chooseTheStagesCity')}>
                <Text style={s.buttonText}>{city ? tr('tripPayments.changeCity') : tr('tripPayments.chooseCity')}</Text>
              </Pressable>
              {city ? (
                <View testID="stage-city-chosen">
                  <Text style={s.detail}>{tr('tripPayments.city', { name: city.name })}</Text>
                  {city.cityId === null ? (
                    <Text style={[s.detail, { color: color.signalStrong }]} testID="stage-city-unmatched">{tr('tripPayments.thatCityCouldntMatchedKnownCityChoose')}</Text>
                  ) : null}
                  {city.timezone ? (
                    <Text style={s.detail} testID="stage-timezone">{tr(city.timezoneFrom === 'trip' ? 'tripPayments.timeZoneOfTrip' : city.timezoneFrom === 'device' ? 'tripPayments.timeZoneOfPhone' : 'tripPayments.timeZone', { timezone: city.timezone })}</Text>
                  ) : (
                    <View testID="stage-timezone-missing">
                      <Text style={[s.detail, { color: color.signalStrong }]}>{tr('tripPayments.noTimeZoneKnownCity')}</Text>
                      {phoneZone ? (
                        <Chip label={tr('tripPayments.useThisPhones2', { phoneZone })} on={false} onPress={() => setCity({ ...city, timezone: phoneZone, timezoneFrom: 'device' })} testID="stage-timezone-device" a11y={tr('tripPayments.usePhonesTimeZone2', { phoneZone })} />
                      ) : null}
                    </View>
                  )}
                </View>
              ) : null}
              <PlacePicker visible={pickerOpen} mode="city" title={tr('tripPayments.stageCity')} usedFor="trip_stage" assistContext="city_picker" assistFieldId={GEO_FIELD_IDS.cityPicker} onSelect={onCity} onClose={() => setPickerOpen(false)} />
              {city ? <StageBoundsFields value={bounds} onChange={setBounds} zone={city.timezone} zoneFrom={city.timezoneFrom} /> : null}</View>
          ) : null}

          {mode === 'leg' && structure?.state === 'ok' ? (
            stages.length < 2 ? (
              <Text style={s.detail} testID="structure-compose-leg-needs-stages">{tr('tripPayments.aLegJoinsTwoStagesAddTwo')}</Text>
            ) : (
              <View testID="structure-compose-leg-form">
                <Text style={s.detail}>{tr('tripPayments.from')}</Text>
                <View style={s.buttons}>
                  {stages.map((st) => (
                    <Chip key={st.id} label={stageName(st)} on={fromId === st.id} onPress={() => setFromId(st.id)} testID={`leg-from-${st.id}`} a11y={tr('tripPayments.fromStage', { stageName: stageName(st) })} />
                  ))}
                </View>
                <Text style={s.detail}>{tr('tripPayments.to')}</Text>
                <View style={s.buttons}>
                  {stages.map((st) => (
                    <Chip key={st.id} label={stageName(st)} on={toId === st.id} onPress={() => setToId(st.id)} testID={`leg-to-${st.id}`} a11y={tr('tripPayments.toStage', { stageName: stageName(st) })} />
                  ))}
                </View>
                {fromId && toId && fromId === toId ? (
                  <Text style={[s.detail, { color: color.signalStrong }]} testID="leg-same-stage">{tr('tripPayments.aLegNeedsTwoDifferentStages')}</Text>
                ) : null}
                <Text style={s.detail}>{tr('tripPayments.how')}</Text>
                <View style={s.buttons}>
                  {LEG_TYPES.map((v) => (
                    <Chip key={v} label={LEG_LABEL[v]} on={legType === v} onPress={() => setLegType(v)} testID={`leg-type-${v}`} />
                  ))}
                </View>
              </View>
            )
          ) : null}

          {mode === 'commitment' ? (
            <View testID="structure-compose-commitment-form">
              <Text style={s.detail}>{tr('tripPayments.whatKindOfCommitment')}</Text>
              <View style={s.buttons}>
                {COMMITMENT_TYPES.map((v) => (
                  <Chip key={v} label={COMMITMENT_LABEL[v]} on={commitmentType === v} onPress={() => setCommitmentType(v)} testID={`commitment-type-${v}`} />
                ))}
              </View>
              <Text style={s.detail}>{tr('tripPayments.howFixedIsIt')}</Text>
              <View style={s.buttons}>
                {COMMITMENT_FLEXIBILITIES.map((v) => (
                  <Chip key={v} label={FLEX_LABEL[v]} on={flexibility === v} onPress={() => setFlexibility(v)} testID={`commitment-flex-${v}`} />
                ))}
              </View>
              <Text style={s.detail}>{tr('tripPayments.stage')}</Text>
              <View style={s.buttons}>
                <Chip label={tr('tripPayments.noStage')} on={commitmentStage === null} onPress={() => setCommitmentStage(null)} testID="commitment-stage-none" />
                {stages.map((st) => (
                  <Chip key={st.id} label={stageName(st)} on={commitmentStage === st.id} onPress={() => setCommitmentStage(st.id)} testID={`commitment-stage-${st.id}`} a11y={tr('tripPayments.atStage', { stageName: stageName(st) })} />
                ))}
              </View>
              <CommitmentDetailsFields value={details} onChange={setDetails} zone={detailsZone.zone} zoneFrom={detailsZone.from} phoneZone={detailsZone.zone ? null : deviceTimezone()} onUsePhoneZone={() => setDetailsPhoneZone(deviceTimezone())} /></View>
          ) : null}

          {mode === 'goal' ? (
            <View testID="structure-compose-goal-form">
              {decisions === undefined ? (
                <ActivityIndicator size="small" color={color.signal} style={{ alignSelf: 'flex-start', marginTop: space.xs }} testID="goal-list-reading" accessibilityLabel={tr('tripPayments.readingThisTripsGoals')} />
              ) : decisions.state === 'ok' ? (
                <View testID="goal-list">
                  {decisions.board.goals.length === 0 ? (
                    <Text style={s.detail} testID="goal-list-empty">{tr('tripPayments.noGoalsYet')}</Text>
                  ) : decisions.board.goals.map((g) => (
                    <Text key={g.id} style={s.detail} testID={`goal-${g.id}`}>
                      {dotted(GOAL_LABEL[g.type as GoalType] ?? g.type, PRIORITY_LABEL[g.priority as GoalPriority] ?? g.priority, g.scope === 'personal' && tr('tripPayments.justYou'), g.status !== 'open' && (GOAL_STATUS[g.status] ?? g.status))}
                    </Text>
                  ))}
                </View>
              ) : (
                <Text style={[s.detail, { color: color.signalStrong }]} testID="goal-list-failed">
                  {tr('tripPayments.couldntReadTripsGoals', { detail: decisions.state === 'off' ? tr('tripPayments.notSignedIn') : errorCopy(decisions.detail, tr('tripPayments.serverGaveNoUsableAnswer')) })}
                </Text>
              )}
              <Text style={s.detail}>{tr('tripPayments.whatKindOfGoal')}</Text>
              <View style={s.buttons}>
                {GOAL_TYPES.map((v) => (
                  <Chip key={v} label={GOAL_LABEL[v]} on={goalType === v} onPress={() => setGoalType(v)} testID={`goal-type-${v}`} />
                ))}
              </View>
              <Text style={s.detail}>{tr('tripPayments.priority')}</Text>
              <View style={s.buttons}>
                {GOAL_PRIORITIES.map((v) => (
                  <Chip key={v} label={PRIORITY_LABEL[v]} on={priority === v} onPress={() => setPriority(v)} testID={`goal-priority-${v}`} a11y={tr('tripPayments.priority2', { priorityLabel: PRIORITY_LABEL[v] })} />
                ))}
              </View>
              <Text style={s.detail}>{tr('tripPayments.whoseGoal')}</Text>
              <View style={s.buttons}>
                {GOAL_SCOPES.map((v) => (
                  <Chip key={v} label={SCOPE_LABEL[v]} on={scope === v} onPress={() => setScope(v)} testID={`goal-scope-${v}`} />
                ))}
              </View>
            </View>
          ) : null}

          {mode ? (
            <Pressable
              disabled={!ready || busy}
              onPress={() => { const sent = draft(); if (sent) void send(sent, structureEntryKey(sent.kind)); }}
              style={[s.button, (!ready || busy) && { opacity: 0.5 }]}
              testID="structure-compose-submit" accessibilityRole="button" accessibilityLabel={SUBMIT_LABEL[mode]} accessibilityState={{ disabled: !ready || busy }}
            >
              <Text style={s.buttonText}>{SUBMIT_LABEL[mode]}</Text>
            </Pressable>
          ) : null}

          {busy ? <ActivityIndicator size="small" color={color.signal} style={{ alignSelf: 'flex-start', marginTop: space.xs }} testID="structure-compose-busy" accessibilityLabel={tr('tripPayments.adding')} /> : null}
          {attempt?.note ? <Text style={[s.detail, { color: color.signalStrong }]} testID="structure-compose-hours" accessibilityRole="alert">{attempt.note}</Text> : null}
          {res?.state === 'recorded' ? (
            <View style={s.inline} testID="structure-compose-recorded">
              <CheckCircle2 size={12} color={color.success} />
              <Text style={[s.detail, { color: color.success, marginTop: 0 }]}>{res.duplicate ? tr('tripPayments.addedAlreadyWas') : tr('tripPayments.added')}</Text>
            </View>
          ) : res?.state === 'refused' ? (
            <Text style={[s.detail, { color: color.signalStrong }]} testID="structure-compose-refused">{tr('tripPayments.notAdded', { detail: res.detail })}</Text>
          ) : res?.state === 'unavailable' ? (
            <View testID="structure-compose-unavailable">
              <Text style={[s.detail, { color: color.signalStrong }]}>{tr('tripPayments.couldntReachTripNothingAdded', { detail: errorCopy(res.detail, '') })}</Text>
              <Pressable onPress={() => attempt && void send(attempt.sent, attempt.key, attempt.before)} style={s.button} testID="structure-compose-retry" accessibilityRole="button" accessibilityLabel={tr('tripPayments.tryAddingItAgain')}>
                <Text style={s.buttonText}>{tr('common.tryAgain')}</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: space.lg, marginTop: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, ...shadow.card, overflow: 'hidden', paddingVertical: space.xs },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: space.xs },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs },
  button: { alignSelf: 'flex-start', paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, marginTop: space.xs },
  buttonOn: { backgroundColor: color.deep, borderColor: color.deep },
  buttonText: { ...t.small, color: color.ink },
  buttonTextOn: { color: '#fff' },
  inline: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: space.xs },
});
