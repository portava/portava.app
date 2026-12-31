/**
 * LayoverCrewSection — §14 Layover Crew on the layover dashboard.
 *
 * census-layover L28/L29 (`layover_crews`, `layover_crew_members`) read
 * "Absent."; L131 (§14 "L3 crew formed") and L185/L186/L188
 * (`LayoverCrewService.create/join/leave`) read N with the reason "No crew."
 * The §14.1 constraint solver was never missing — `certifyCrewPlan` has
 * computed `shared_return_by = min(member.required_return_by)`, per-branch
 * feasibility and split plans for several census passes, purely. It had no
 * crew. This screen is where a traveller makes one.
 *
 * ── THIS SECTION DERIVES NO TIME ─────────────────────────────────────────────
 * `sharedReturnBy`, `feasible`, `reasons` and every member's
 * `requiredReturnBy` arrive certified from the server. Nothing here takes a
 * minimum, compares two instants or decides whether a crew works. That rule is
 * not stylistic: `LayoverReturnPanel.tsx` was deleted at `a718beb5` for
 * carrying its own `usableMinutes < 30 / < 60` thresholds that existed nowhere
 * on the server (census L2, L6), and a second opinion about a SHARED deadline
 * would be the same defect with more people relying on it.
 *
 * In particular, `sharedReturnBy === null` is rendered as "not certified" and
 * NEVER replaced by the earliest time this client can see. The server returns
 * null when any member is uncertified precisely because a minimum over the
 * readable subset is a LATER deadline than the truth — the one direction a
 * safety minimum must not move — and helpfully filling it in here would undo
 * that on the last hop.
 *
 * ── memberCount IS NOT members.length ────────────────────────────────────────
 * A crewmate who has blocked you, paused sharing, or gone into ghost mode is
 * still in the crew and still binds the shared deadline; they simply have no
 * card, because the server runs member cards through the same blocks +
 * `publishableUserIds` + `nameVisibilitySet` pipeline the presence surface
 * uses. The headcount comes from `crew.memberCount` and the faces from
 * `members`, and where they differ this section says so rather than quietly
 * showing a smaller crew.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import { UserPlus, LogOut, AlertTriangle, Circle, CircleDot, RefreshCw } from 'lucide-react-native';
import { CREW_EACH_CHECKS_OWN, MEETING_POINT_PLACE_NEEDED, MEETING_POINT_PLACE_OPTIONS, crewOwnGateNote } from './layoverEnvelopeFacts.ts'; import { brand, displayText } from '../../theme/brand.ts'; import { FieldInput } from '../ui/formKit.tsx'; import { lay, press, WARN } from './layoverKit.tsx'; import { webState } from '../../lib/spokenOnWeb.ts';
import { fmtClock } from './layoverFormat.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  createLayoverCrew,
  getLayoverCrew,
  joinLayoverCrew,
  leaveLayoverCrew,
  type CrewActionOutcome,
  type CrewInfeasibilityReason,
  type CrewState,
} from '../../services/layover.ts';

/**
 * The server's reason codes, in a traveller's words.
 *
 * Every one of these is a real state `certifyCrewPlan` can return, and none of
 * them is an error: an infeasible crew plan is a true answer about a group of
 * people with different flights. Showing the raw code would make it look like a
 * fault.
 */
const REASON_TEXT: Record<CrewInfeasibilityReason, string> = {
  no_members: 'This crew has nobody in it yet.',
  member_without_certified_feasibility:
    'One crewmate’s layover could not be confirmed, so the shared deadline is not settled.',
  member_unassigned: 'Someone in this crew is not on the plan.',
  member_assigned_twice: 'Someone in this crew is on the plan twice.',
  unknown_member_in_branch: 'The plan names someone who is not in the crew.',
  empty_branch: 'Part of the plan has nobody doing it.',
  plan_exceeds_usable_minutes: 'The plan needs more time than the tightest crewmate has.',
  plan_ends_after_shared_return: 'The plan would finish after the crew has to be back.', landside_closed_for_member: 'The plan leaves the airport, and a crewmate may not. Their layover does not allow it.',
};

interface Props {
  sessionId: string;
  timezone: string | null;
  /** Bumped by the parent on pull-to-refresh so this section reloads with it. */
  refreshKey?: number;
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; state: CrewState };

export function LayoverCrewSection({ sessionId, timezone, refreshKey = 0 }: Props) {
  const [load, setLoad] = useState<LoadState>({ kind: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [title, setTitle] = useState('');
  const [meetingPoint, setMeetingPoint] = useState(''); /** Where the typed meeting point is. NULL until the traveller says — never defaulted. */ const [meetingPointInside, setMeetingPointInside] = useState<boolean | null>(null);

  // Every read takes a ticket and only the newest may land. The section reads
  // on mount, on every dashboard refresh and after its own actions, so two
  // reads overlap; the one that ANSWERED last used to win, and a slow read
  // from before a join could put "you are in no crew" back on the screen.
  const readTicket = useRef(0);
  const refresh = useCallback(async () => {
    const ticket = ++readTicket.current;
    const state = await getLayoverCrew(sessionId);
    if (ticket !== readTicket.current) return;
    // `null` is a FAILED READ, not "you are in no crew" — see the header.
    setLoad(state ? { kind: 'ready', state } : { kind: 'unavailable' });
  }, [sessionId]);

  useEffect(() => { void refresh(); }, [refresh, refreshKey]);

  const apply = useCallback(async (key: string, run: () => Promise<CrewActionOutcome>) => {
    setBusy(key);
    setNotice(null);
    const outcome = await run();
    setBusy(null);
    if (!outcome.ok) { setNotice(errorCopy(outcome.message, 'That did not work. Please try again.')); return; }
    setComposing(false);
    setTitle('');
    setMeetingPoint('');
    setMeetingPointInside(null);
    // Re-read rather than trusting the action's own body, so what the section
    // shows is what a fresh load would show. That is what makes the flow
    // survive a reload rather than only look as if it had.
    await refresh();
  }, [refresh]);

  if (load.kind === 'loading') {
    return (
      <View style={lay.panel}>
        <Header />
        <ActivityIndicator color={brand.ink} style={lay.start} />
      </View>
    );
  }

  if (load.kind === 'unavailable') {
    return (
      <View style={lay.panel}>
        <Header />
        <Text style={lay.body}>Your crew could not be loaded.</Text>
        <Pressable
          onPress={() => { setLoad({ kind: 'loading' }); void refresh(); }}
          accessibilityRole="button"
          accessibilityLabel="Retry loading your crew"
          style={press(lay.button, lay.start)}
        >
          <RefreshCw size={18} strokeWidth={2.4} color={brand.paper} />
          <Text style={lay.buttonText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  const state = load.state;

  if (state.inCrew) {
    const { crew, solution, members } = state;
    const hidden = Math.max(0, crew.memberCount - 1 - members.length);
    return (
      <View style={lay.panel}>
        <Header />
        <Text style={styles.crewTitle}>{crew.title}</Text>
        {crew.meetingPointLabel ? (
          <Text style={lay.body}>Meeting at {crew.meetingPointLabel}</Text>
        ) : null}

        {/* §14.1. The shared deadline, certified, or an honest refusal. */}
        <View style={styles.deadlineBlock}>
          {solution.sharedReturnBy ? (
            <>
              <Text style={styles.deadlineLabel}>Everyone must be back by</Text>
              <Text style={styles.deadline}>{fmtClock(solution.sharedReturnBy, timezone)}</Text>
              <Text style={styles.deadlineNote}>
                The earliest deadline in the crew, so it is everyone&rsquo;s.{' '}<Text testID="layover-crew-not-a-clearance">{CREW_EACH_CHECKS_OWN}</Text>{crewOwnGateNote(state.yourLandside) ? <Text testID={`layover-crew-own-gate-${state.yourLandside}`}>{' '}{crewOwnGateNote(state.yourLandside)}</Text> : null}
              </Text>
            </>
          ) : (
            <>
              <Text style={styles.deadlineLabel}>Shared deadline</Text>
              <Text style={styles.deadlineAbsent}>Not confirmed</Text>
              <Text style={styles.deadlineNote}>
                A crewmate&rsquo;s layover could not be confirmed. We will not show a
                deadline that could be later than the real one.
              </Text>
            </>
          )}
        </View>

        {!solution.feasible && solution.reasons.length > 0 ? (
          <View style={styles.warnBlock}>
            <AlertTriangle size={22} strokeWidth={2.3} color={WARN} style={lay.noticeIcon} />
            <View style={styles.words}>
              {solution.reasons.map((r) => (
                <Text key={r} style={lay.lead}>{REASON_TEXT[r] ?? r}</Text>
              ))}
            </View>
          </View>
        ) : null}

        <Text style={lay.lead}>
          {crew.memberCount === 1 ? 'Just you so far' : `${crew.memberCount} travelers`}
        </Text>
        {members.length > 0 ? (
          <View style={styles.memberList}>
            {members.map((m) => (
              <Text key={m.id} style={lay.body}>
                {m.name ?? (m.handle ? `@${m.handle}` : 'A traveler')}
              </Text>
            ))}
          </View>
        ) : null}
        {hidden > 0 ? (
          // NOT hidden from the count. See the header: these people bind the
          // shared deadline whether or not you can see a card for them.
          <Text style={lay.quiet}>
            {hidden === 1 ? '1 crewmate is' : `${hidden} crewmates are`} not showing a profile.
          </Text>
        ) : null}
        {state.degraded ? (
          <Text style={lay.quiet}>Some crewmate details could not be loaded.</Text>
        ) : null}

        <Pressable
          onPress={() => { void apply('leave', () => leaveLayoverCrew(sessionId, crew.id)); }}
          disabled={busy !== null}
          accessibilityRole="button"
          accessibilityLabel={crew.youAreOwner ? 'Disband this crew' : 'Leave this crew'}
          accessibilityState={{ disabled: busy !== null, busy: busy === 'leave' }}
          style={press(lay.second, lay.start, busy !== null && lay.off)}
        >
          {busy === 'leave'
            ? <ActivityIndicator size="small" color={brand.ink} />
            : <><LogOut size={18} strokeWidth={2.3} color={brand.ink} /><Text style={lay.secondText}>
                {crew.youAreOwner ? 'Disband crew' : 'Leave crew'}
              </Text></>}
        </Pressable>
        {crew.youAreOwner ? (
          <Text style={lay.quiet}>
            Disbanding closes the crew for everyone. It belongs to this layover, and after it
            the crew would go on counting with a deadline that has passed.
          </Text>
        ) : null}
        {notice ? <Text style={lay.warn}>{notice}</Text> : null}
      </View>
    );
  }

  // Not in a crew: the openings here, and the way to make one.
  // §14.1 / L138: `safety_gate_not_passed` is the server's own refusal reason,
  // read rather than re-derived — this section decides nothing about time.
  const gateClosed = state.reason === 'safety_gate_not_passed';
  return (
    <View style={lay.panel}>
      <Header />
      {state.city ? (
        <Text style={lay.quiet}>
          Meet other travelers on a layover in {state.city}.{' '}
          <Text testID="layover-crew-roster-not-a-clearance">{CREW_EACH_CHECKS_OWN}</Text>
        </Text>
      ) : (
        <Text style={lay.quiet}>
          {state.reason === 'crew_joined_from_another_layover' ? 'You are in a crew from another layover. Open that layover to see the crew or to leave it.'
            : state.reason === 'layover_ended' ? 'This layover is over, so there is no crew here any more.'
              : 'We do not know which city this layover is in yet, so there is no crew to join.'}
        </Text>
      )}

      {state.crews.length > 0 ? (
        <View style={styles.openings}>
          {state.crews.map((c) => (
            <View key={c.id} style={styles.opening}>
              <View style={styles.words}>
                <Text style={lay.lead}>{c.title}</Text>
                {c.meetingPointLabel ? (
                  <Text style={lay.quiet}>{c.meetingPointLabel}</Text>
                ) : null}
              </View>
              <Pressable
                onPress={() => { void apply(`join:${c.id}`, () => joinLayoverCrew(sessionId, c.id)); }}
                disabled={busy !== null}
                accessibilityRole="button"
                accessibilityLabel={`Join crew ${c.title}`}
                accessibilityState={{ disabled: busy !== null, busy: busy === `join:${c.id}` }}
                style={press(lay.button, busy !== null && lay.off)}
              >
                {busy === `join:${c.id}`
                  ? <ActivityIndicator size="small" color={brand.paper} />
                  : <Text style={lay.buttonText}>Join</Text>}
              </Pressable>
            </View>
          ))}
        </View>
      ) : gateClosed ? (
        /**
         * §14.1 / census-layover L138 — a REFUSAL, not an empty city.
         *
         * `crews: []` with `reason: 'safety_gate_not_passed'` means the server's
         * certified record says this traveller must not be offered a landside
         * meeting. "No crews here yet. Start one." would be the fabricated zero
         * this lane keeps catching, and it would invite exactly the thing the
         * gate just refused.
         */
        <Text style={lay.body}>
          Going into the city is not on for your layover right now, so no crew is offered.
          The answer at the top of this page says why.
        </Text>
      ) : state.city ? (
        <Text style={lay.body}>No crews here yet. Start one.</Text>
      ) : null}

      {state.city ? (
        composing ? (
          <View style={styles.composer}>
            <FieldInput
              value={title}
              onChangeText={setTitle}
              placeholder="What are you doing? e.g. Ramen in the old town"
              maxLength={120}
              accessibilityLabel="Crew title"
              style={styles.input}
            />
            <FieldInput
              value={meetingPoint}
              onChangeText={setMeetingPoint}
              placeholder="Where to meet (optional), e.g. Terminal 2 food court"
              maxLength={200}
              accessibilityLabel="Meeting point"
              style={styles.input}
            />
            {/* A typed meeting point is free text the server cannot classify, so
                the creator says where it is. Asked only once something is typed,
                with NOTHING pre-selected: "in the city" is the one answer the
                server checks against this traveller's own landside gate. */}
            {meetingPoint.trim() ? (
              <View style={styles.composerActions} accessibilityRole="radiogroup" accessibilityLabel="Where is the meeting point?">
                {MEETING_POINT_PLACE_OPTIONS.map((opt) => (
                  <Pressable
                    key={String(opt.insideAirport)}
                    onPress={() => { setMeetingPointInside(opt.insideAirport); setNotice(null); }}
                    accessibilityRole="radio"
                    accessibilityLabel={opt.label}
                    accessibilityState={{ checked: meetingPointInside === opt.insideAirport, selected: meetingPointInside === opt.insideAirport }} {...webState({ checked: meetingPointInside === opt.insideAirport }, 'radio')}
                    style={press(lay.chip, meetingPointInside === opt.insideAirport && lay.chipOn)}
                    testID={`layover-crew-meeting-place-${opt.insideAirport ? 'inside' : 'outside'}`}
                  >
                    {meetingPointInside === opt.insideAirport ? <CircleDot size={19} strokeWidth={2.4} color={brand.paper} /> : <Circle size={19} strokeWidth={2} color="#85858D" />}
                    <Text style={[lay.chipText, meetingPointInside === opt.insideAirport && lay.chipTextOn]}>{opt.label}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {/* A LABEL, never a position. §14's crew-member map element is gated
                on an explicit temporary location permission whose grant store
                does not exist, so nothing here collects a coordinate. */}
            <View style={styles.composerActions}>
              <Pressable
                onPress={() => { setComposing(false); setNotice(null); }}
                accessibilityRole="button"
                accessibilityLabel="Cancel"
                style={press(lay.second)}
              >
                <Text style={lay.secondText}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  if (!title.trim()) { setNotice('Give your crew a name first.'); return; }
                  const point = meetingPoint.trim() || null;
                  if (point && meetingPointInside === null) { setNotice(MEETING_POINT_PLACE_NEEDED); return; }
                  void apply('create', () => createLayoverCrew(sessionId, {
                    title: title.trim(),
                    meetingPointLabel: point,
                    // Sent only with a meeting point; with none there is nothing to place.
                    ...(point ? { meetingPointInsideAirport: meetingPointInside } : {}),
                  }));
                }}
                disabled={busy !== null}
                accessibilityRole="button"
                accessibilityLabel="Create crew"
                accessibilityState={{ disabled: busy !== null, busy: busy === 'create' }}
                style={press(lay.button, busy !== null && lay.off)}
              >
                {busy === 'create'
                  ? <ActivityIndicator size="small" color={brand.paper} />
                  : <Text style={lay.buttonText}>Create crew</Text>}
              </Pressable>
            </View>
          </View>
        ) : (
          <Pressable
            onPress={() => { setComposing(true); setNotice(null); }}
            accessibilityRole="button"
            accessibilityLabel="Start a crew"
            style={press(lay.button, lay.start)}
          >
            <UserPlus size={19} strokeWidth={2.3} color={brand.paper} />
            <Text style={lay.buttonText}>Start a crew</Text>
          </Pressable>
        )
      ) : null}

      {notice ? <Text style={lay.warn}>{notice}</Text> : null}
    </View>
  );
}

function Header() {
  return (
    <Text accessibilityRole="header" style={styles.heading}>Layover crew</Text>
  );
}

const styles = StyleSheet.create({
  heading: { ...lay.title, flex: undefined },
  words: { flex: 1, minWidth: 0, gap: 4 },
  crewTitle: lay.lead,
  // The hour that binds everybody, as large as an hour on this page is.
  deadlineBlock: { ...lay.ink, borderRadius: 22, gap: 7 },
  deadlineLabel: { ...lay.lead, color: brand.onInk },
  deadline: { ...displayText(54), color: brand.paper, fontVariant: ['tabular-nums'] },
  deadlineAbsent: { ...displayText(38), color: brand.accent },
  deadlineNote: { ...lay.quiet, color: brand.onInk },
  warnBlock: { ...lay.notice },
  memberList: { gap: 4 },
  openings: { gap: 10 },
  opening: { ...lay.inset, flexDirection: 'row', alignItems: 'center', gap: 12 },
  composer: { gap: 12 },
  input: { backgroundColor: brand.paper },
  composerActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center' },
});
