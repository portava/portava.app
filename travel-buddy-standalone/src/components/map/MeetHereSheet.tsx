/**
 * MeetHereSheet — the §25 "Meet Here" flow.
 *
 * The action was on the rail and in the long-press menu with nowhere to go.
 * This is where it goes.
 *
 * A meeting point publishes a location to several people, so the rung it
 * publishes at is decided by `meetHereModel.proposeMeetHere` from the subject
 * the user tapped — never chosen here and never requested by the user. An
 * aggregate subject is refused outright with its reason shown, because "meet
 * where those 18 travellers are" is not a place and resolving it to a point
 * would sharpen an aggregate.
 *
 * The sheet performs the create itself (via services/meetups.createMeetup)
 * because a half-finished meeting point is worse than none: the user must see
 * it succeed or fail. Everything else — what may be published, at which rung,
 * to whom — is decided in the pure model.
 *
 * Dark-mode-first (§4) via the shared map-chrome palette.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, TextInput, ActivityIndicator, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MapPin, Users, X as XIcon } from 'lucide-react-native'; import { KeyboardSafeScrollView } from '../ui/KeyboardSafeView.tsx';
import { mapChrome } from '../../theme/mapChrome.ts';
import { space, radius, type as t } from '../../theme/tokens.ts';
import { closeThenRun } from '../../lib/deferredNavigate.ts';
import { showAlert } from '../../lib/showAlert.ts'; import { READ_ANSWER_MS, answerWithin } from '../../lib/answerWithin.ts';
import { useIsOnScreen } from '../../hooks/useIsOnScreen.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';
import { NO_ANSWER, createMeetup, getMeetup, type MeetupVisibility } from '../../services/meetups.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  MEET_REFUSAL_TEXT,
  meetTripId,
  preselectedAudience,
  proposeMeetHere,
  reachableAudiences,
  type MeetAudience,
  type MeetRefusalReason,
  type MeetTarget,
  type ReachableMeetAudience,
} from '../../features/map/meet/meetHereModel.ts';
import type { PrivacyClass } from '../../types/mapObjects.ts';

/**
 * §35's audience vocabulary mapped onto the meetup service's own visibility
 * union. They are different vocabularies on purpose — the telemetry describes
 * WHO the user chose, the service describes HOW the row is scoped — so the
 * mapping is stated here rather than assumed to be the same word.
 */
const AUDIENCE_VISIBILITY: Record<ReachableMeetAudience, MeetupVisibility> = {
  crew: 'trip',
  friends: 'friends',
};

const AUDIENCE_LABEL: Record<ReachableMeetAudience, string> = {
  crew: 'Trip crew',
  friends: 'Friends',
};

/** How the rung reads to a person, so the disclosure is legible before they commit. */
const RUNG_NOTE: Partial<Record<PrivacyClass, string>> = {
  place_level: 'Shared as a named place.',
  approximate: 'Shared as an approximate area — this spot is only known roughly.',
};

type NewMeetup = Parameters<typeof createMeetup>[0];
interface UnderWay {
  answer: Promise<Awaited<ReturnType<typeof createMeetup>> | null>;
  /** Until then the same meeting point pressed again is this one. */
  until: number;
  lastPress: object;
  /** onCreated has been called for it. */
  counted?: true;
  /** Its answer is here: the meetup that was made. */
  madeId?: string;
}

/**
 * Meeting points whose answer is still on its way, and those created while their
 * sheet was gone. They outlive the sheet: one opened anew on the same spot, or on
 * a new map, would make a second meetup. The same meeting point pressed again
 * takes the first one's answer instead.
 */
const underWay = new Map<string, UnderWay>();
/** A request without an answer for this long is taken for lost, so that it cannot keep the person from trying again. */
const LOST_AFTER_MS = 60_000;
/** For this long a meeting point created while its sheet was gone is what the next press opens. */
const KEPT_MS = 2 * 60_000;
const LOOK_FIRST = 'Look under Meetups before you try again.';

/** `spot`: two dropped pins have the same name and are two meeting points. */
function createOnce(account: string | undefined, meetup: NewMeetup, spot: string, press: object): UnderWay {
  const key = JSON.stringify([account, meetup, spot]);
  const first = underWay.get(key);
  if (first && Date.now() < first.until) { first.lastPress = press; return first; }
  const answer = createMeetup(meetup, spot).catch(() => null).then((res) => {
    if (res?.ok) { started.until = Date.now() + KEPT_MS; started.madeId = res.data?.id; }
    else forget(started);
    return res;
  });
  const started: UnderWay = { answer, until: Date.now() + LOST_AFTER_MS, lastPress: press };
  underWay.set(key, started);
  return started;
}

/** What became since then of a meeting point that a press before this one made. */
async function lookAgain(meetupId: string): Promise<'there' | 'cancelled' | 'gone' | 'unknown'> {
  const now = await answerWithin(READ_ANSWER_MS, () => getMeetup(meetupId), null).catch(() => null);
  if (now?.ok && now.data) return now.data.status === 'cancelled' ? 'cancelled' : 'there';
  return now?.missing ? 'gone' : 'unknown';
}

/** From here on the same meeting point pressed again is a new one. */
function forget(request: UnderWay): void {
  for (const [key, kept] of underWay) if (kept === request) underWay.delete(key);
}

export interface MeetHereSheetProps {
  /** What the user chose to meet at. `null` renders nothing. */
  target: MeetTarget | null;
  /** The trip the map is showing. A subject of another trip goes to that trip's crew instead (meetTripId). */
  tripId?: string | null;
  /** Where the user asked from, so a refusal can say which surface hit it. */
  surface?: 'action_rail' | 'long_press' | 'place_sheet';
  onClose: () => void;
  /**
   * Fired after a meeting point is actually created, with the rung it was
   * published at — §35's `meet_here_created` requires the ACTUAL rung, not the
   * one that was asked for.
   */
  onCreated?: (info: {
    meetupId: string | null;
    audience: MeetAudience;
    sharedAs: PrivacyClass;
    inviteeCount: number;
  }) => void;
  /**
   * Fired when POLICY refused the meeting point. Distinct from the user simply
   * closing the sheet: without this, a §23 rule that fires constantly is
   * indistinguishable from a feature nobody uses.
   */
  onRefused?: (info: { reason: MeetRefusalReason; surface: NonNullable<MeetHereSheetProps['surface']> }) => void;
}

export function MeetHereSheet({
  target,
  tripId,
  surface = 'action_rail',
  onClose,
  onCreated,
  onRefused,
}: MeetHereSheetProps) {
  const insets = useSafeAreaInsets();
  const decision = useMemo(() => (target ? proposeMeetHere(target) : null), [target]);

  const [title, setTitle] = useState('');
  const [chosen, setChosen] = useState<ReachableMeetAudience | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reportedRefusalRef = useRef<MeetRefusalReason | null>(null);

  // The map keeps this sheet mounted, so each target starts from a clean form.
  const [formTarget, setFormTarget] = useState(target);
  if (formTarget !== target) {
    setFormTarget(target);
    setTitle('');
    setChosen(null);
    setBusy(false);
    setError(null);
  }
  const latestTarget = useRef(target);
  const sending = useRef(false); // `busy` disables the button only with the next render
  useEffect(() => { latestTarget.current = target; sending.current = false; }, [target]);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const isOnScreen = useIsOnScreen();

  if (!target || !decision) return null;

  // The refusal is shown, not hidden — the user tapped something and deserves
  // to know why it cannot anchor a meeting.
  if (!decision.ok) {
    // Reported once per refusal, keyed on the reason, so re-renders do not
    // inflate the count.
    if (reportedRefusalRef.current !== decision.reason) {
      reportedRefusalRef.current = decision.reason;
      onRefused?.({ reason: decision.reason, surface });
    }
    return (
      <View style={[styles.sheet, styles.front, { paddingBottom: Math.max(insets.bottom, space.md) }]}>
        <View style={styles.header}>
          <Text style={styles.title}>Can’t meet here</Text>
          <Pressable onPress={onClose} hitSlop={{ top: 12, bottom: 14, left: 14, right: 12 }} accessibilityRole="button" accessibilityLabel="Close">
            <XIcon size={18} color={mapChrome.textOnDarkMute} />
          </Pressable>
        </View>
        <Text style={styles.note}>{MEET_REFUSAL_TEXT[decision.reason]}</Text>
      </View>
    );
  }

  const { proposal } = decision;
  const crewTripId = meetTripId(target, tripId);
  const offered = reachableAudiences(crewTripId);
  const audience = chosen && offered.includes(chosen) ? chosen : preselectedAudience(target, offered);
  const effectiveTitle = title.trim() || proposal.title;

  const submit = async () => {
    if (!audience || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const press = {};
    const account = currentAccountKey();
    const make = () => createOnce(account, {
      title: effectiveTitle,
      // The model already decided this is a legible label rather than a
      // coordinate pair, at a rung the subject permits.
      locationName: proposal.title,
      visibility: AUDIENCE_VISIBILITY[audience],
      ...(audience === 'crew' && crewTripId ? { tripId: crewTripId } : {}),
    }, JSON.stringify(proposal.subjectId ?? proposal.anchor), press);
    let request = make();
    // Made by a press before this one: it may have been cancelled since.
    const before = request.madeId ? await lookAgain(request.madeId) : null;
    if (before && currentAccountKey() !== account) {
      if (mounted.current && latestTarget.current === target) { sending.current = false; setBusy(false); }
      return;
    }
    if (before === 'cancelled' || before === 'gone') { forget(request); request = make(); }
    const res = before === 'unknown' ? null : await request.answer;
    // Closed, or opened on something else, while the answer was on its way.
    const stillOpen = mounted.current && latestTarget.current === target;
    /** Still looking at the map. Over any other screen nothing may be opened (CB146). */
    const here = () => mounted.current && isOnScreen();
    const last = request.lastPress === press; // one answer is told once, to the last who asked
    if (stillOpen) setBusy(false);

    if (before === 'unknown') {
      const why = `You created \u201c${effectiveTitle}\u201d here a moment ago, and we could not check whether it is still there. Nothing new was created. ${LOOK_FIRST}`;
      if (stillOpen) { sending.current = false; setError(why); }
      if (last && !(stillOpen && here())) showAlert('Nothing new was created', why);
      return;
    }
    if (!res || !res.ok) {
      // Without an answer it may have been created, and another try would make a second one.
      const lost = !res || res.reason === NO_ANSWER;
      const why = errorCopy(res?.message, 'Could not create the meeting point.');
      if (stillOpen) {
        sending.current = false;
        setError(lost ? `We don\u2019t know whether it was created. ${LOOK_FIRST}` : why);
      }
      if (last && !(stillOpen && here()) && currentAccountKey() === account) {
        if (lost) showAlert('Meeting point not confirmed', `We don\u2019t know whether \u201c${effectiveTitle}\u201d was created. ${LOOK_FIRST}`);
        else showAlert('Meeting point not created', `\u201c${effectiveTitle}\u201d was not created. ${why}`);
      }
      return;
    }
    const meetupId = (res.data as { id?: string } | null)?.id ?? null;
    if (last && !request.counted) {
      request.counted = true;
      onCreated?.({
        meetupId,
        audience,
        // The rung it ACTUALLY published at.
        sharedAs: proposal.sharedAs,
        inviteeCount: 0,
      });
    }
    const tellCreated = () => {
      if (!last || currentAccountKey() !== account) return;
      if (before === 'there') showAlert('Already created', `You created \u201c${effectiveTitle}\u201d here a moment ago, so no second one was made. You find it under Meetups.`);
      else if (before) showAlert('New meeting point created', `The \u201c${effectiveTitle}\u201d you created here a moment ago ${before === 'cancelled' ? 'was cancelled' : 'is not there any more'}, so a new one was created. You find it under Meetups.`);
      else showAlert('Meeting point created', `\u201c${effectiveTitle}\u201d was created. You find it under Meetups.`);
    };
    if (stillOpen && here()) {
      forget(request);
      // The meetup that opens for friends says for itself that it is there.
      if (before && !(before === 'there' && audience === 'friends')) tellCreated();
    }
    else tellCreated();
    if (!stillOpen) return;
    // A crew gets a card in its chat. Friends get nothing, and no list shows it
    // to them: they hear of it only when they are invited, on the meetup itself.
    closeThenRun(onClose, audience === 'friends' && here() ? () => {
      if (here()) router.push((meetupId ? `/meetup/${meetupId}` : '/meetups') as never);
      else tellCreated(); // gone while the sheet was closing
    } : undefined);
  };

  return ( // The page draws this below the map, so it hangs at the bottom.
    <KeyboardSafeScrollView hangsAtBottom style={styles.front}><View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, space.md) }]}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title}>Meet here</Text>
          <View style={styles.placeRow}>
            <MapPin size={13} color={mapChrome.textOnDarkMute} />
            <Text style={styles.place} numberOfLines={1}>{proposal.title}</Text>
          </View>
        </View>
        <Pressable onPress={onClose} hitSlop={{ top: 12, bottom: 14, left: 14, right: 12 }} accessibilityRole="button" accessibilityLabel="Close">
          <XIcon size={18} color={mapChrome.textOnDarkMute} />
        </Pressable>
      </View>

      <TextInput
        style={styles.input}
        value={title}
        onChangeText={setTitle}
        placeholder={`What’s the plan? (default: ${proposal.title})`}
        placeholderTextColor={mapChrome.textOnDarkFaint}
        accessibilityLabel="Meeting title"
      />

      <Text style={styles.sectionLabel}>WHO</Text>
      <View style={styles.audienceRow}>
        {offered.map((a) => (
          <Pressable
            key={a}
            onPress={() => setChosen(a)}
            style={[styles.chip, a === audience && styles.chipActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: a === audience }}
          >
            <Users size={12} color={a === audience ? '#fff' : mapChrome.textOnDarkMute} />
            <Text style={[styles.chipText, a === audience && styles.chipTextActive]}>
              {AUDIENCE_LABEL[a]}
            </Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.note}>
        {audience === null ? 'Choose who may see this meeting point.'
          : audience === 'friends' ? 'Your friends are not told yet. You choose whom to invite on the next screen.'
            : crewTripId === tripId ? 'The crew gets a card in the trip chat.'
              : 'Goes to the crew of the trip this place belongs to, in that trip’s chat.'}
      </Text>

      {/* The disclosure, stated before the user commits — §23. */}
      {RUNG_NOTE[proposal.sharedAs] ? (
        <Text style={styles.note}>{RUNG_NOTE[proposal.sharedAs]}</Text>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <Pressable
        onPress={() => void submit()}
        disabled={busy || !audience}
        style={[styles.primary, (busy || !audience) && styles.primaryDisabled]}
        accessibilityRole="button"
        accessibilityState={{ disabled: busy || !audience, busy }}
        accessibilityLabel="Create the meeting point"
      >
        {busy ? <ActivityIndicator size="small" color="#fff" /> : (
          <Text style={styles.primaryText}>Create meeting point</Text>
        )}
      </Pressable>
    </View></KeyboardSafeScrollView>
  );
}

const styles = StyleSheet.create({ front: { zIndex: 40 }, // like the other sheets of the map: the card of nearby places (10), the buttons and the header (30) lie behind it
  sheet: {
    backgroundColor: mapChrome.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: mapChrome.hairline,
    paddingHorizontal: space.md,
    paddingTop: space.md,
  },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  headerText: { flex: 1 },
  title: { ...t.heading, color: mapChrome.textOnDark },
  placeRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  place: { ...t.small, color: mapChrome.textOnDarkMute, flex: 1 },
  input: {
    marginTop: space.md,
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: mapChrome.surfaceInset,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: mapChrome.hairline,
    color: mapChrome.textOnDark,
    ...t.body, lineHeight: undefined,
  },
  sectionLabel: {
    ...t.small,
    color: mapChrome.textOnDarkMute,
    letterSpacing: 0.8,
    marginTop: space.lg,
    marginBottom: space.sm,
  },
  audienceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    backgroundColor: mapChrome.surfaceInset,
  },
  chipActive: { backgroundColor: mapChrome.brand },
  chipText: { ...t.small, color: mapChrome.textOnDarkMute, fontWeight: '600' },
  chipTextActive: { color: '#fff' },
  note: { ...t.small, color: mapChrome.textOnDarkMute, marginTop: space.md },
  error: { ...t.small, color: mapChrome.signal, marginTop: space.md },
  primary: {
    marginTop: space.lg,
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    backgroundColor: mapChrome.signal,
  },
  primaryDisabled: { opacity: 0.5 },
  primaryText: { ...t.body, color: '#fff', fontWeight: '700' },
});

export default MeetHereSheet;
