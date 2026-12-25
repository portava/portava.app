/**
 * Meetup detail screen
 *
 * Shows: title, location, time options + poll, RSVP button,
 * attendee counts, and Add to Trip Plan for trip-scoped meetups.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, ActivityIndicator,
  StyleSheet, TextInput, Platform,
  AppState, type AppStateStatus, Modal, Linking, Animated, Switch,
} from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { Avatar } from '../../src/components/ui/Avatar';
import { router, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  MapPin, CalendarClock, Check, ThumbsUp, ThumbsDown,
  Minus, Plus, Trophy, Pencil, X, CheckCircle2, CalendarDays,
} from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import {
  getMeetup, rsvpMeetup, voteTimeOption, confirmTime,
  cancelMeetup, updateMeetup,
  type MeetupDetail, type TimeOptionVotes, type VoteValue, type RsvpStatus, type TimeBlock,
} from '../../src/services/meetups';
import { DatePickerField } from '../../src/components/DateTimePickerField'; import { MeetupInviteMoreCard } from '../../src/components/meetups/MeetupInviteMoreCard.tsx'; import { canCancelMeetup, canManageMeetup } from '../../src/lib/meetupInvites.ts';
import { useSession } from '../../src/context/SessionContext';
import { usePlanPicker } from '../../src/components/PlanPickerController';
import { RichText } from '../../src/components/RichText';
import { color, space, radius, type as t, shadow, avatar } from '../../src/theme/tokens';
import { addMeetupToCalendar, phoneZone, readMeetupZone } from '../../src/services/calendar';
import { ageRefusalPresentation } from '../../src/lib/ageRefusal';
import { showAlert } from '../../src/lib/showAlert.ts'; import { answerWithin } from '../../src/lib/answerWithin.ts'; const CALENDAR_READ_MS = 5_000; // somebody waits for the entry: a request can hang for minutes
import {
  DATE_NEEDED, afterShowing, ageProblem, changedParts, meetupEditForm, meetupPatch, needsDate, overwrittenParts,
  type MeetupEditForm, type MeetupEditPart,
} from '../../src/lib/meetupEditForm.ts';
import { meetupWallTime, showClock, showMeetupDay, showMeetupDayTime } from '../../src/lib/meetupTime.ts';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { codeText, tr, sentenceGap } from '../../src/i18n/index.ts'; import { dotted } from '../../src/lib/inLine.ts'; import { ageLimitRule, ageLimitText } from '../../src/lib/meetupAge.ts'; import { shownName } from '../../src/lib/location/shownPlace.ts';

const TODAY_START = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })();

const BLOCK_OPTIONS: { key: TimeBlock; label: string }[] = [
  { key: 'morning',   label: tr('meetups.morning') },
  { key: 'afternoon', label: tr('meetups.afternoon') },
  { key: 'evening',   label: tr('meetups.evening') },
  { key: 'late',      label: tr('meetups.late') },
];

const BLOCK_LABELS: Record<string, string> = {
  morning: tr('meetups.morning812'), afternoon: tr('meetups.afternoon1217'),
  evening: tr('meetups.evening1722'), late: tr('meetups.lateNight22'),
};

function timeOptionPill(opt: import('../../src/services/meetups').MeetupTimeOption): string {
  if (opt.proposedTime) return showClock(opt.proposedTime);
  if (opt.timeBlock) return BLOCK_LABELS[opt.timeBlock] ?? opt.timeBlock;
  return tr('meetups.timeTbd');
}

/** The value a part holds on the server, for a person about to write over it. */
function describePart(m: MeetupDetail, part: MeetupEditPart): string {
  switch (part) {
    case 'title':       return tr('meetups.title2', { title: shownName(m.title) });
    case 'location':    return shownName(m.locationName) ? tr('meetups.place', { locationName: shownName(m.locationName) ?? '' }) : tr('meetups.placeNone');
    case 'description': return m.description ? tr('meetups.description', { description: m.description }) : tr('meetups.descriptionNone');
    case 'when': {
      const block = m.timeBlock ? BLOCK_LABELS[m.timeBlock] ?? m.timeBlock : '';
      const when = m.startsAt ? showMeetupDayTime(m.startsAt) : dotted(showMeetupDay(m.approximateDate), block); return when ? tr('meetups.time', { when }) : tr('meetups.timeNone');
    }
    case 'age':         return m.ageLimitEnabled ? tr('meetups.ageLimit2', { limit: ageLimitText(m) ?? tr('meetups.on') }) : tr('meetups.ageLimitNone');
  }
}

/** Two answers with the same key make the same calendar entry, however the server writes the hour. */
const calendarKey = (m: MeetupDetail) =>
  [m.id, m.tripId, m.status, meetupWallTime(m.startsAt), meetupWallTime(m.endsAt)].join('|');

const STATUS_COLORS: Record<string, { bg: string; fg: string; label?: string }> = {
  active:    { bg: '#E0F2FE', fg: '#0369A1', label: tr('meetups.active') },
  confirmed: { bg: '#DCFCE7', fg: '#16A34A', label: tr('meetups.confirmed2') },
  draft:     { bg: color.haze, fg: color.mute, label: tr('meetups.draft') },
  cancelled: { bg: '#FEE2E2', fg: '#DC2626', label: tr('meetups.cancelled') },
};

const RSVP_OPTIONS: { key: 'going' | 'maybe' | 'declined'; label: string; emoji: string }[] = [
  { key: 'going',    label: tr('meetups.going'),    emoji: '✅' },
  { key: 'maybe',   label: tr('meetups.maybe'),    emoji: '🤔' },
  { key: 'declined', label: tr('meetups.cantGo'), emoji: '❌' },
];

function ConfirmedTimeBanner({ meetup }: { meetup: MeetupDetail }) {
  if (meetup.status !== 'confirmed') return null;

  const dateTime = meetup.startsAt
    ? showMeetupDayTime(meetup.startsAt)
    : meetup.approximateDate
      ? dotted(showMeetupDay(meetup.approximateDate), meetup.timeBlock && (BLOCK_LABELS[meetup.timeBlock] ?? meetup.timeBlock))
      : null;

  return (
    <View style={cb.banner}>
      <View style={cb.iconWrap}>
        <CheckCircle2 size={22} color="#16A34A" />
      </View>
      <View style={cb.body}>
        <Text style={cb.heading}>{tr('meetups.timeConfirmed')}</Text>
        {dateTime ? (
          <Text style={cb.detail}>{dateTime}</Text>
        ) : null}
        {meetup.locationName ? (
          <View style={cb.locRow}>
            <MapPin size={12} color="#15803D" />
            <Text style={cb.locText}>{shownName(meetup.locationName)}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}
const cb = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: '#DCFCE7',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: '#86EFAC',
    paddingHorizontal: space.md,
    paddingVertical: space.md,
  },
  iconWrap: {
    marginTop: 1,
  },
  body: {
    flex: 1,
    gap: 3,
  },
  heading: {
    fontSize: 15,
    fontWeight: '800',
    color: '#14532D',
    letterSpacing: 0.1,
  },
  detail: {
    fontSize: 14,
    fontWeight: '700',
    color: '#15803D',
  },
  locRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 1,
  },
  locText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#15803D',
    flex: 1,
  },
});

const VOTE_FOR = { yes: 'meetups.voteYesFor', maybe: 'meetups.voteMaybeFor', no: 'meetups.voteNoFor' } as const; function VoteBar({ votes }: { votes: TimeOptionVotes }) {
  const total = votes.yes + votes.maybe + votes.no;
  if (total === 0) return <Text style={vb.none}>{tr('meetups.noVotesYet')}</Text>;
  return (
    <View style={vb.row}>
      <View style={vb.item}><ThumbsUp size={11} color="#16A34A" /><Text style={[vb.num, { color: '#16A34A' }]}>{votes.yes}</Text></View>
      <View style={vb.item}><Minus size={11} color={color.mute} /><Text style={[vb.num, { color: color.mute }]}>{votes.maybe}</Text></View>
      <View style={vb.item}><ThumbsDown size={11} color='#DC2626' /><Text style={[vb.num, { color: '#DC2626' }]}>{votes.no}</Text></View>
    </View>
  );
}
const vb = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  item: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  num: { ...t.small, fontWeight: '700', fontSize: 11 },
  none: { ...t.small, color: color.faint, fontSize: 11 },
});

export default function MeetupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { isAuthed } = useSession();
  const { open: openPlanPicker, isAdded } = usePlanPicker();
  const navBarScrollHandler = useNavBarScrollHandler();

  const [meetup, setMeetup] = useState<MeetupDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actioning, setActioning] = useState<string | null>(null);

  // Calendar
  const [calendarAdded, setCalendarAdded] = useState(false);
  const [calendarActioning, setCalendarActioning] = useState(false);
  const [showCalendarDenied, setShowCalendarDenied] = useState(false);
  const [calendarZone, setCalendarZone] = useState<string | null>(null);
  /** What this screen shows now. Adding waits for the zone, a question and the phone's permission, and the meetup can change meanwhile. */
  const shown = useRef({ id, meetup });
  shown.current = { id, meetup };
  /** Counts the times this screen was left: an entry begun before that is not written, and asks nothing over another screen. */
  const visit = useRef(0);
  const toastOpacity = useRef(new Animated.Value(0)).current;
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function showToast() {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    Animated.sequence([
      Animated.timing(toastOpacity, { toValue: 1, duration: 200, useNativeDriver: true }),
      Animated.delay(2000),
      Animated.timing(toastOpacity, { toValue: 0, duration: 300, useNativeDriver: true }),
    ]).start();
  }

  // Reset calendar-added flag when navigating to a different meetup
  useEffect(() => {
    setCalendarAdded(false);
    toastOpacity.setValue(0);
  }, [id]);

  // Edit mode state
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editDate, setEditDate] = useState<Date | null>(null);
  const [editExactTime, setEditExactTime] = useState<Date | null>(null);
  const [editTimeBlock, setEditTimeBlock] = useState<TimeBlock | null>(null);
  const [editFocusField, setEditFocusField] = useState<'title' | 'location'>('title');
  const [editAgeLimitEnabled, setEditAgeLimitEnabled] = useState(false);
  const [editMinAge, setEditMinAge] = useState('');
  const [editMaxAge, setEditMaxAge] = useState('');
  const locationInputRef = useRef<TextInput>(null);

  /** The form as it stood when it opened, or as the server's answer stood when a conflict was shown: what the person changed is measured against it. */
  const openedForm = useRef<MeetupEditForm | null>(null);

  function startEdit(focusField: 'title' | 'location' = 'title') {
    if (!meetup) return;
    const form = meetupEditForm(meetup);
    openedForm.current = form;
    setEditTitle(form.title);
    setEditLocation(form.location);
    setEditDesc(form.description);
    setEditDate(form.date);
    setEditExactTime(form.exactTime);
    setEditTimeBlock(form.timeBlock);
    setEditAgeLimitEnabled(form.ageLimitEnabled);
    setEditMinAge(form.minAge);
    setEditMaxAge(form.maxAge);
    setEditFocusField(focusField);
    setEditing(true);
  }

  useEffect(() => {
    if (editing && editFocusField === 'location') {
      const t = setTimeout(() => locationInputRef.current?.focus(), 100);
      return () => clearTimeout(t);
    }
  }, [editing, editFocusField]);

  /**
   * Counts every change made to the meetup on this screen: a full read, or a
   * save, RSVP or vote that has finished. A poll that started before the latest
   * one carries an older meetup and is dropped.
   */
  const revision = useRef(0);

  /**
   * Sends only what the person changed. Another editor may have changed the same
   * part meanwhile, so the meetup is read first; if it did, the person is told
   * what it says now and decides.
   */
  async function handleSaveEdit() {
    const opened = openedForm.current;
    if (!id || !meetup || !opened || actioning) return;
    const form: MeetupEditForm = {
      title: editTitle, location: editLocation, description: editDesc,
      date: editDate, exactTime: editExactTime, timeBlock: editTimeBlock,
      ageLimitEnabled: editAgeLimitEnabled, minAge: editMinAge, maxAge: editMaxAge,
    };
    const unread = ageProblem(form); if (unread) { showAlert(tr('common.notSaved'), unread); return; } const parts = changedParts(opened, form);
    if (parts.length === 0) { setEditing(false); return; }
    if (needsDate(form)) { // the hint under the time says it too
      showAlert(tr('meetups.chooseADate'), DATE_NEEDED);
      return;
    }

    setActioning('edit');
    const now = await getMeetup(id);
    if (!now.ok || !now.data) {
      setActioning(null);
      showAlert(tr('common.error'), errorCopy(now.message, tr('meetups.couldNotSaveChanges')));
      return;
    }
    const current = now.data;
    revision.current += 1;
    setMeetup(current);
    const currentForm = meetupEditForm(current);
    const overwritten = overwrittenParts(opened, currentForm, form, parts);
    if (overwritten.length > 0) {
      setActioning(null);
      openedForm.current = afterShowing(opened, currentForm, overwritten);
      const says = tr('meetups.thisMeetupNowSays', { overwritten: overwritten.map((p) => describePart(current, p)).join('\n') });
      showAlert(tr('meetups.changedWhileWereEditing'), says, [
        { text: tr('common.keepEditing'), style: 'cancel' },
        { text: tr('meetups.saveMine'), onPress: () => { void handleSaveEdit(); } },
      ]);
      return;
    }

    const patch = meetupPatch(form, parts);
    const res = await updateMeetup(id, patch);
    revision.current += 1;
    setActioning(null);
    if (res.ok) {
      // The server's answer is the saved meetup; the patch stands in when there is none.
      setMeetup((prev) => prev ? { ...prev, ...patch, ...res.data } : prev);
      setEditing(false);
    } else {
      showAlert(tr('common.error'), errorCopy(res.message, tr('meetups.couldNotSaveChanges')));
    }
  }

  const appStateRef = useRef<AppStateStatus>(AppState.currentState);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    revision.current += 1;
    const res = await getMeetup(id);
    setLoading(false);
    if (res.ok && res.data) setMeetup(res.data);
    else setError(errorCopy(res.message, tr('meetups.failedToLoadMeetup')));
  }, [id]);

  const silentPoll = useCallback(async () => {
    if (!id || appStateRef.current !== 'active') return;
    const startedAt = revision.current;
    const res = await getMeetup(id);
    if (!res.ok || !res.data || revision.current !== startedAt) return;
    const fresh = res.data;
    revision.current += 1;
    // The whole answer: rights without the text they apply to would open the edit form on old values.
    setMeetup((prev) => prev ? fresh : prev);
  }, [id]);

  useFocusEffect(useCallback(() => { load(); return () => { visit.current += 1; }; }, [load]));

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      appStateRef.current = next;
    });
    const timer = setInterval(silentPoll, 10_000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [silentPoll]);

  async function handleRsvp(status: 'going' | 'maybe' | 'declined') {
    if (!id || actioning) return;
    setActioning(`rsvp_${status}`);
    const res = await rsvpMeetup(id, status);
    revision.current += 1;
    // census-trust §31 (TV-5b): every age refusal the server sends is NAMED —
    // including `not_verified_adult`, the verified-minor refusal, which used to
    // reach this screen only as an unlabelled "Cannot join" alert.
    const age = !res.ok ? ageRefusalPresentation(res.reason, res.message, 'meetup') : null;
    if (res.ok && res.data) {
      setMeetup((prev) => prev ? { ...prev, myRsvp: res.data!.status, counts: res.data!.counts } : prev);
    } else if (age) {
      const action = age.action;
      showAlert(
        age.title,
        age.body,
        action
          ? [
              { text: tr('common.notNow'), style: 'cancel' },
              { text: action.label, onPress: () => router.push(action.route as any) },
            ]
          : undefined,
      );
    } else {
      showAlert(tr('meetups.cannotJoin'), errorCopy(res.message, tr('meetups.couldNotRsvp')));
    }
    setActioning(null);
  }

  async function handleVote(optionId: string, vote: VoteValue) {
    if (!id || actioning) return;
    setActioning(`vote_${optionId}_${vote}`);
    const res = await voteTimeOption(id, optionId, vote);
    revision.current += 1;
    if (res.ok && res.data) {
      setMeetup((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          timeOptions: prev.timeOptions.map((o) =>
            o.id === optionId ? { ...o, votes: res.data!.votes } : o
          ),
        };
      });
    } else {
      showAlert(tr('common.error'), errorCopy(res.message, tr('meetups.couldNotRecordVote')));
    }
    setActioning(null);
  }

  async function handleConfirmTime(optionId: string) {
    if (!id || actioning) return;
    showAlert(tr('meetups.confirmTime'), tr('meetups.thisWillMarkMeetupConfirmedNotifyAll'), [
      { text: tr('common.cancel'), style: 'cancel' },
      {
        text: tr('common.confirm'), style: 'default',
        onPress: async () => {
          setActioning(`confirm_${optionId}`);
          const res = await confirmTime(id, optionId);
          if (res.ok) {
            await load();
            showAlert(tr('meetups.confirmed'), tr('meetups.theMeetupTimeHasBeenSet'));
          } else {
            showAlert(tr('common.error'), errorCopy(res.message, tr('meetups.couldNotConfirmTime')));
          }
          setActioning(null);
        },
      },
    ]);
  }

  async function handleAddToCalendar() {
    if (!meetup || calendarActioning || calendarAdded) return;
    await prepareCalendarEntry(visit.current);
  }

  /** Whether `m` is still what the calendar should say, for a person who is still here. */
  const stillHolds = (m: MeetupDetail, here: number) =>
    visit.current === here && !!shown.current.meetup && calendarKey(shown.current.meetup) === calendarKey(m);

  /** Always for the meetup as it is now; `again` when it changed since the tap. */
  async function prepareCalendarEntry(here: number, again = false): Promise<void> {
    const m = shown.current.meetup;
    if (!m || visit.current !== here) { setCalendarActioning(false); return; }
    if (m.status !== 'confirmed' || !m.startsAt) {
      setCalendarActioning(false);
      showAlert(tr('meetups.notAddedCalendar'), m.status === 'cancelled' ? tr('meetups.thisMeetupWasCancelled') : tr('meetups.thisMeetupNoLongerHasConfirmedTime'));
      return;
    }
    setCalendarActioning(true); // the meetup carries no zone; its trip may, and reading it takes a moment
    const zone = await answerWithin(CALENDAR_READ_MS, () => readMeetupZone(m), null);
    if (!stillHolds(m, here)) return prepareCalendarEntry(here, true);
    if (zone) return addToCalendar(m, zone, here);

    setCalendarActioning(false);
    const now = again ? `${tr('meetups.thisMeetupNow', { showMeetupDayTime: showMeetupDayTime(m.startsAt) })}${sentenceGap()}` : '';
    showAlert(tr('meetups.timeZoneNotKnown'), tr('meetups.weDontKnowTimeZoneMeetupEntry', { now, phoneZone: phoneZone() }), [
      { text: tr('common.cancel'), style: 'cancel' },
      { text: tr('meetups.addAnyway'), onPress: () => { void (stillHolds(m, here) ? addToCalendar(m, null, here) : prepareCalendarEntry(here, true)); } },
    ]);
  }

  /**
   * Reads the meetup now and shows it; false when that failed. The quiet poll
   * rests while the phone's own question is open, so only this sees a change made then. An answer after `signal` ended changes nothing.
   */
  async function readNow(m: MeetupDetail, here: number, signal: AbortSignal): Promise<boolean> {
    const startedAt = (revision.current += 1); // drops a poll that is under way
    const res = await getMeetup(m.id);
    if (signal.aborted || !res.ok || !res.data || visit.current !== here) return false;
    if (revision.current !== startedAt) return readNow(m, here, signal); // something else changed it meanwhile: this answer may be older
    revision.current += 1;
    shown.current = { ...shown.current, meetup: res.data }; // asked again before the next render
    setMeetup(res.data);
    return true;
  }

  async function addToCalendar(m: MeetupDetail, zone: string | null, here: number): Promise<void> {
    setCalendarActioning(true);
    setCalendarZone(zone);
    let unread = false;
    const result = await addMeetupToCalendar(m, zone, async () => {
      unread = !(await answerWithin(CALENDAR_READ_MS, (signal) => readNow(m, here, signal), false));
      return stillHolds(m, here) ? shown.current.meetup : null;
    });
    if (!result.ok && result.reason === 'changed') return prepareCalendarEntry(here, true);
    setCalendarActioning(false);
    if (result.ok) {
      if (shown.current.id !== id) return; // another meetup is on this screen by now
      setCalendarAdded(true);
      showToast();
      if (unread && visit.current === here) {
        showAlert(tr('meetups.addedButNotChecked'), tr('meetups.weCouldntCheckWhetherMeetupChangedJust', { showMeetupDayTime: showMeetupDayTime(m.startsAt) }));
      }
    } else if (visit.current !== here) {
      return;
    } else if (result.reason === 'denied') {
      setShowCalendarDenied(true);
    } else {
      showAlert(tr('meetups.calendarError'), errorCopy(result.message, tr('meetups.couldNotAddEventCalendar')));
    }
  }

  function handleAddToTrip() {
    if (!meetup || !id) return;
    openPlanPicker({
      id,
      type:          'meetup',
      title:         meetup.title,
      locationName:  meetup.locationName ?? undefined,
      confirmedTime: meetupWallTime(meetup.startsAt) ?? undefined,
    });
  }

  async function handleCancel() {
    if (!id || actioning) return;
    showAlert(tr('meetups.cancelMeetup'), tr('meetups.allInviteesWillSeeMeetupCancelled'), [
      { text: tr('meetups.keep'), style: 'cancel' },
      {
        text: tr('meetups.cancelMeetup2'), style: 'destructive',
        onPress: async () => {
          setActioning('cancel');
          const res = await cancelMeetup(id);
          setActioning(null);
          if (res.ok) { router.back(); }
          else showAlert(tr('common.error'), errorCopy(res.message, tr('meetups.couldNotCancelMeetup')));
        },
      },
    ]);
  }

  if (loading || error || !meetup) {
    return (
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        <View style={[s.header, { paddingTop: insets.top + space.sm }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} hitSlop={8}><ArrowLeft size={20} color={color.ink} /></Pressable>
          <Text style={s.headerTitle}>{tr('meetups.meetup')}</Text>
        </View>
        {loading ? (
          <View style={s.center}>
            <ActivityIndicator color={color.signal} />
          </View>
        ) : (
          <View style={s.center}>
            <Text style={s.errText}>{error ?? tr('meetups.meetupNotFound')}</Text>
            <Pressable style={s.retryBtn} onPress={load}>
              <Text style={s.retryText}>{tr('common.retry')}</Text>
            </Pressable>
          </View>
        )}
      </View>
    );
  }

  const sc = STATUS_COLORS[meetup.status] ?? STATUS_COLORS.active;
  const isCancelled = meetup.status === 'cancelled';

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <View style={[s.header, { paddingTop: insets.top + space.sm }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={editing ? tr('meetups.cancelEditing') : tr('common.back')} onPress={() => { if (editing) { setEditing(false); } else { router.back(); } }} hitSlop={8}>
          {editing ? <X size={20} color={color.ink} /> : <ArrowLeft size={20} color={color.ink} />}
        </Pressable>
        <Text style={s.headerTitle} numberOfLines={1}>{editing ? tr('meetups.editMeetup') : shownName(meetup.title)}</Text>
        {editing ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr('common.save')}
            accessibilityState={{ busy: Boolean(actioning === 'edit') }}
            style={[s.editSaveBtn, actioning === 'edit' && { opacity: 0.6 }]}
            onPress={() => handleSaveEdit()}
            disabled={actioning === 'edit'}
          >
            {actioning === 'edit'
              ? <ActivityIndicator size="small" color={color.onInk} />
              : <Text style={s.editSaveBtnText}>{tr('common.save')}</Text>
            }
          </Pressable>
        ) : canCancelMeetup(meetup) && !isCancelled ? (
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            {canManageMeetup(meetup) && <Pressable style={s.editChip} onPress={() => startEdit()}>
              <Pencil size={13} color={color.ink} />
              <Text style={s.editChipText}>{tr('common.edit')}</Text>
            </Pressable>}
            <Pressable style={s.cancelChip} onPress={handleCancel} disabled={actioning === 'cancel'}>
              <Text style={s.cancelChipText}>{tr('common.cancel')}</Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={s.scroll} showsVerticalScrollIndicator={false} onScroll={navBarScrollHandler} scrollEventThrottle={16}>

        {/* Confirmed time banner — visible without scrolling on any phone */}
        <ConfirmedTimeBanner meetup={meetup} />

        {/* Status + title (edit mode or view mode). The form has no keyboard wrapper: this list makes the room, and
            inside a list a wrapper adds its room again each time it has grown. */}
        {editing ? (
          <View>
            <View style={s.card}>
              <Text style={s.editLabel}>{tr('common.title')}</Text>
              <TextInput
                style={s.editInput}
                value={editTitle}
                onChangeText={setEditTitle}
                placeholder={tr('meetups.meetupTitle')}
                placeholderTextColor={color.faint}
                maxLength={200}
                autoFocus={editFocusField === 'title'}
              />
              <Text style={s.editLabel}>{tr('meetups.locationOptional')}</Text>
              <TextInput
                ref={locationInputRef}
                style={s.editInput}
                value={editLocation}
                onChangeText={setEditLocation}
                placeholder={tr('meetups.where')}
                placeholderTextColor={color.faint}
                maxLength={300}
              />
              <View style={s.editLabelRow}>
                <Text style={s.editLabel}>{tr('meetups.dateOptional')}</Text>
                {editDate && (
                  <Pressable onPress={() => { setEditDate(null); setEditExactTime(null); setEditTimeBlock(null); }}>
                    <Text style={s.clearTimeText}>{tr('common.clear')}</Text>
                  </Pressable>
                )}
              </View>
              <DatePickerField
                value={editDate}
                onChange={setEditDate}
                minimumDate={TODAY_START}
                placeholder={tr('meetups.pickADate')}
              />
              <Text style={s.editLabel}>{tr('meetups.exactTimeOptional')}</Text>
              <DatePickerField
                mode="time"
                value={editExactTime}
                onChange={setEditExactTime}
                onClear={() => setEditExactTime(null)}
                placeholder={tr('meetups.pickATime')}
              />
              {editExactTime && !editDate ? <Text style={s.dateNeeded}>{DATE_NEEDED}</Text> : null}
              <Text style={s.editLabel}>
                {editExactTime ? tr('meetups.timeDayOverriddenExactTimeAbove') : tr('meetups.timeOfDayOptional')}
              </Text>
              <View style={[s.blockRow, editExactTime ? { opacity: 0.35 } : null]}>
                {BLOCK_OPTIONS.map((opt) => {
                  const active = !editExactTime && editTimeBlock === opt.key;
                  return (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: Boolean(active) }}
                      key={opt.key}
                      style={[s.blockBtn, active && s.blockBtnActive]}
                      onPress={() => { if (!editExactTime) setEditTimeBlock(active ? null : opt.key); }}
                    >
                      <Text style={[s.blockBtnText, active && s.blockBtnTextActive]}>
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={s.editLabel}>{tr('meetups.descriptionOptional')}</Text>
              <TextInput
                style={[s.editInput, s.editInputMulti]}
                value={editDesc}
                onChangeText={setEditDesc}
                placeholder={tr('meetups.addDetails')}
                placeholderTextColor={color.faint}
                maxLength={1000}
                multiline
                numberOfLines={3}
              />
              <View style={s.ageLimitRow}>
                <Text style={s.editLabel}>{tr('meetups.ageLimit3')}</Text>
                <Switch
                  accessibilityLabel={tr('meetups.ageLimit3')}
                  value={editAgeLimitEnabled}
                  onValueChange={setEditAgeLimitEnabled}
                  trackColor={{ true: color.signal }}
                />
              </View>
              {editAgeLimitEnabled && (
                <View style={s.ageRangeRow}>
                  <View style={s.ageRangeField}>
                    <Text style={s.ageRangeLabel}>{tr('meetups.minAge')}</Text>
                    <TextInput
                      style={s.ageRangeInput}
                      value={editMinAge}
                      onChangeText={setEditMinAge}
                      keyboardType="number-pad"
                      placeholder={tr('meetups.eGAge', { age: 18 })}
                      placeholderTextColor={color.faint}
                      maxLength={3}
                    />
                  </View>
                  <View style={s.ageRangeField}>
                    <Text style={s.ageRangeLabel}>{tr('meetups.maxAgeOpt')}</Text>
                    <TextInput
                      style={s.ageRangeInput}
                      value={editMaxAge}
                      onChangeText={setEditMaxAge}
                      keyboardType="number-pad"
                      placeholder={tr('meetups.noLimit')}
                      placeholderTextColor={color.faint}
                      maxLength={3}
                    />
                  </View>
                </View>
              )}
            </View>
          </View>
        ) : (
          <View style={s.card}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm, flexWrap: 'wrap' }}>
              <View style={[s.statusPill, { backgroundColor: sc.bg }]}>
                <Text style={[s.statusText, { color: sc.fg }]}>{(STATUS_COLORS[meetup.status]?.label ?? codeText(meetup.status)).toUpperCase()}</Text>
              </View>
              {meetup.tripId && <Text style={s.scopeTag}>{tr('meetups.tripMeetup')}</Text>}
              {meetup.circleOwnerId && <Text style={s.scopeTag}>{tr('meetups.circleMeetup')}</Text>}
              {ageLimitText(meetup) && (
                <View style={s.ageBadge}>
                  <Text style={s.ageBadgeText}>🔞 {ageLimitText(meetup)}</Text>
                </View>
              )}
            </View>
            <Text style={s.title}>{shownName(meetup.title)}</Text>
            {meetup.description ? (
              <RichText
                content={meetup.description}
                tags={meetup.descriptionTags}
                hashtagUsages={meetup.descriptionHashtags}
                style={s.desc}
              />
            ) : null}

            {/* Creator row */}
            {meetup.creator ? (
              <Pressable
                style={s.creatorRow}
                onPress={() => { if (meetup.creator?.handle) router.push(`/u/${meetup.creator.handle}` as any); }}
                disabled={!meetup.creator.handle}
              >
                <Avatar uri={meetup.creator.avatarUrl} name={meetup.creator.displayName} size={20} />
                <Text style={s.creatorName} numberOfLines={1}>
                  {meetup.creator.displayName ? tr('meetups.organisedBy', { displayName: meetup.creator.displayName }) : tr('meetups.organisedBySomeone')}
                </Text>
              </Pressable>
            ) : (
              <Text style={s.creatorFallback}>{tr('meetups.organisedBySomeone')}</Text>
            )}

            {meetup.locationName ? (
              <View style={s.metaRow}>
                <MapPin size={14} color={color.mute} />
                <Text style={s.metaText}>{shownName(meetup.locationName)}</Text>
              </View>
            ) : canManageMeetup(meetup) && meetup.status === 'confirmed' && !isCancelled ? (
              <View style={s.noDateRow}>
                <MapPin size={14} color={color.faint} />
                <Text style={s.noDateText}>{tr('meetups.noLocationSet')}</Text>
                <Pressable style={s.noDateChip} onPress={() => startEdit('location')}>
                  <Text style={s.noDateChipText}>{tr('meetups.addOne')}</Text>
                </Pressable>
              </View>
            ) : !canManageMeetup(meetup) ? (
              <View style={s.metaRow}>
                <MapPin size={14} color={color.faint} />
                <Text style={s.locTbdText}>{tr('meetups.locationTbd')}</Text>
              </View>
            ) : null}

            {(meetup.startsAt ?? meetup.approximateDate ?? meetup.timeBlock) ? (
              <View style={s.metaRow}>
                <CalendarClock size={14} color={color.mute} />
                <Text style={s.metaText}>
                  {meetup.startsAt
                    ? showMeetupDayTime(meetup.startsAt)
                    : meetup.approximateDate
                    ? dotted(showMeetupDay(meetup.approximateDate), meetup.timeBlock && (BLOCK_LABELS[meetup.timeBlock] ?? meetup.timeBlock))
                    // Time-of-day was chosen but no calendar date — still show it
                    // honestly instead of falling through to "No date set".
                    : tr('meetups.dateTbd', { blockLabel: BLOCK_LABELS[meetup.timeBlock!] ?? meetup.timeBlock })
                  }
                </Text>
              </View>
            ) : canManageMeetup(meetup) && !isCancelled ? (
              <View style={s.noDateRow}>
                <CalendarClock size={14} color={color.faint} />
                <Text style={s.noDateText}>{tr('meetups.noDateSet')}</Text>
                <Pressable style={s.noDateChip} onPress={() => startEdit()}>
                  <Text style={s.noDateChipText}>{tr('common.add')}</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        )}

        {/* Attendee counts */}
        <View style={s.card}>
          <Text style={s.sectionTitle}>{tr('meetups.responses')}</Text>
          <View style={s.countsRow}>
            {[
              { label: tr('meetups.countGoing'), count: meetup.counts.going, color: '#16A34A' },
              { label: tr('meetups.countMaybe'), count: meetup.counts.maybe, color: color.mute },
              { label: tr('meetups.countCantGo'), count: meetup.counts.declined, color: '#DC2626' },
              { label: tr('meetups.pending'), count: meetup.counts.pending, color: color.faint },
            ].map((c) => (
              <View key={c.label} style={s.countItem}>
                <Text style={[s.countNum, { color: c.color }]}>{c.count}</Text>
                <Text style={s.countLabel}>{c.label}</Text>
              </View>
            ))}
          </View>
        </View>

        <MeetupInviteMoreCard meetup={meetup} onInvited={silentPoll} />{/* Invite more (PLAT-F31) — organiser only; renders nothing otherwise */}{/* Age requirement info card */}
        {meetup.ageLimitEnabled && (
          <View style={[s.card, s.ageGate]}>
            <Text style={s.ageGateTitle}>{tr('meetups.ageRequirement')}</Text>
            <Text style={s.ageGateText}>
              {ageLimitRule(meetup)


}
            </Text>
          </View>
        )}

        {/* RSVP — single unconfirmed slot: 2 options only (Going / Can't go) */}
        {!isCancelled && isAuthed ? (
          <View style={s.card}>
            <Text style={s.sectionTitle}>{tr('meetups.yourRsvp')}</Text>
            <View style={s.rsvpRow}>
              {(meetup.timeOptions.length === 1 && !meetup.timeOptions[0].confirmed
                ? RSVP_OPTIONS.filter((o) => o.key !== 'maybe')
                : RSVP_OPTIONS
              ).map((opt) => {
                const isSelected = meetup.myRsvp === opt.key;
                const isLoading = actioning === `rsvp_${opt.key}`;
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(isSelected) }}
                    accessibilityLabel={opt.label}
                    key={opt.key}
                    style={[s.rsvpBtn, isSelected && s.rsvpBtnActive]}
                    onPress={() => handleRsvp(opt.key)}
                    disabled={!!actioning}
                  >
                    {isLoading
                      ? <ActivityIndicator size="small" color={isSelected ? color.onInk : color.signal} />
                      : <Text style={s.rsvpEmoji}>{opt.emoji}</Text>
                    }
                    <Text style={[s.rsvpLabel, isSelected && s.rsvpLabelActive]}>{opt.label}</Text>
                    {isSelected && <Check size={12} color={color.onInk} />}
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* Time: single proposed → skip voting, show direct RSVP prompt */}
        {meetup.timeOptions.length === 1 && !meetup.timeOptions[0].confirmed && !isCancelled ? (
          <View style={s.card}>
            <Text style={s.sectionTitle}>{tr('meetups.proposedTime')}</Text>
            <View style={s.optionCard}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <CalendarClock size={14} color={color.signal} />
                <Text style={s.optionDate}>{showMeetupDay(meetup.timeOptions[0].proposedDate)}</Text>
                <Text style={s.optionBlock}>{timeOptionPill(meetup.timeOptions[0])}</Text>
              </View>
              {meetup.timeOptions[0].label ? <Text style={s.optionLabel}>{meetup.timeOptions[0].label}</Text> : null}
              <Text style={s.voteHint}>{tr('meetups.useRsvpSectionAboveConfirmAttendance')}</Text>
            </View>
            {canManageMeetup(meetup) && (
              <Pressable
                style={[s.confirmBtn, { alignSelf: 'flex-end', marginTop: 4 }]}
                onPress={() => handleConfirmTime(meetup.timeOptions[0].id)}
                disabled={!!actioning}
              >
                {actioning === `confirm_${meetup.timeOptions[0].id}`
                  ? <ActivityIndicator size="small" color="#16A34A" />
                  : <Check size={12} color="#16A34A" />
                }
                <Text style={s.confirmBtnText}>{tr('meetups.confirmTime2')}</Text>
              </Pressable>
            )}
          </View>
        ) : meetup.timeOptions.length > 0 ? (
          /* Multiple options (or already confirmed): show full voting poll */
          <View style={s.card}>
            <Text style={s.sectionTitle}>{tr('meetups.timePoll')}</Text>
            {meetup.timeOptions.map((opt) => (
              <View key={opt.id} style={[s.optionCard, opt.confirmed && s.optionCardWinner]}>
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                    {opt.confirmed && <Trophy size={13} color="#16A34A" />}
                    <Text style={s.optionDate}>{showMeetupDay(opt.proposedDate)}</Text>
                    <Text style={s.optionBlock}>{timeOptionPill(opt)}</Text>
                  </View>
                  {opt.label ? <Text style={s.optionLabel}>{opt.label}</Text> : null}
                  <VoteBar votes={opt.votes} />
                </View>
                {!isCancelled && !opt.confirmed && (
                  <View style={s.voteRow}>
                    {(['yes','maybe','no'] as VoteValue[]).map((v) => {
                      const icons: Record<VoteValue, React.ReactNode> = {
                        yes:   <ThumbsUp size={13} color={opt.votes.myVote === 'yes' ? color.onInk : '#16A34A'} />,
                        maybe: <Minus size={13} color={opt.votes.myVote === 'maybe' ? color.onInk : color.mute} />,
                        no:    <ThumbsDown size={13} color={opt.votes.myVote === 'no' ? color.onInk : '#DC2626'} />,
                      };
                      const isActive = opt.votes.myVote === v;
                      const bgMap: Record<VoteValue, string> = { yes: '#DCFCE7', maybe: color.haze, no: '#FEE2E2' };
                      return (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={tr(VOTE_FOR[v], { day: showMeetupDay(opt.proposedDate), time: timeOptionPill(opt) })}
                          accessibilityState={{ busy: Boolean(actioning === `vote_${opt.id}_${v}`), selected: isActive }}
                          key={v}
                          style={[s.voteBtn, { backgroundColor: isActive ? color.signal : bgMap[v] }]}
                          onPress={() => handleVote(opt.id, v)}
                          disabled={!!actioning}
                        >
                          {actioning === `vote_${opt.id}_${v}`
                            ? <ActivityIndicator size="small" color={color.onInk} />
                            : icons[v]
                          }
                        </Pressable>
                      );
                    })}
                    {canManageMeetup(meetup) && (
                      <Pressable
                        style={s.confirmBtn}
                        onPress={() => handleConfirmTime(opt.id)}
                        disabled={!!actioning}
                      >
                        <Check size={12} color="#16A34A" />
                        <Text style={s.confirmBtnText}>{tr('common.confirm')}</Text>
                      </Pressable>
                    )}
                  </View>
                )}
              </View>
            ))}
          </View>
        ) : null}

        {/* Add to trip plan — only for confirmed meetups */}
        {meetup.status === 'confirmed' && isAuthed && (
          <Pressable
            style={[s.addPlanBtn, isAdded(meetup.id) && s.addPlanBtnAdded]}
            onPress={isAdded(meetup.id) ? undefined : handleAddToTrip}
            disabled={isAdded(meetup.id)}
          >
            {isAdded(meetup.id)
              ? <Check size={16} color={color.onInk} />
              : <Plus size={16} color={color.onInk} />
            }
            <Text style={s.addPlanBtnText}>
              {isAdded(meetup.id) ? tr('meetups.inPlan') : tr('meetups.addToTripPlan')}
            </Text>
          </Pressable>
        )}

        {/* Add to Calendar — confirmed meetups with a known start time */}
        {meetup.status === 'confirmed' && !!meetup.startsAt && (
          Platform.OS === 'web' ? (
            <View style={[s.calBtn, s.calBtnDisabled]}>
              <CalendarDays size={16} color={color.haze} />
              <Text style={[s.calBtnText, s.calBtnTextDisabled]}>{tr('meetups.notAvailableOnWeb')}</Text>
            </View>
          ) : (
            <Pressable
              style={[s.calBtn, calendarAdded && s.calBtnAdded]}
              onPress={handleAddToCalendar}
              disabled={calendarAdded || calendarActioning}
            >
              {calendarActioning ? (
                <ActivityIndicator size="small" color={calendarAdded ? color.onInk : color.signal} />
              ) : calendarAdded ? (
                <Check size={16} color={color.onInk} />
              ) : (
                <CalendarDays size={16} color={color.signal} />
              )}
              <Text style={[s.calBtnText, calendarAdded && s.calBtnTextAdded]}>
                {calendarAdded ? tr('meetups.added') : tr('meetups.addToCalendar')}
              </Text>
            </Pressable>
          )
        )}

        {/* View trip */}
        {meetup.tripId && (
          <Pressable style={s.linkBtn} onPress={() => router.push(`/trip/${meetup.tripId}` as any)}>
            <Text style={s.linkBtnText}>{tr('meetups.viewTrip')}</Text>
          </Pressable>
        )}

        <NavBarFiller />
      </FormScrollView>

      {/* Success toast */}
      <Animated.View style={[s.toast, { opacity: toastOpacity }]} pointerEvents="none">
        <Check size={14} color="#fff" />
        <Text style={s.toastText}>{calendarZone ? tr('meetups.addedCalendarTime', { calendarZone: calendarZone.replace(/_/g, ' ') }) : tr('meetups.addedToYourCalendar')}</Text>{/* i18n-ignore: a time zone's own name */}
      </Animated.View>

      {/* Permission-denied bottom sheet */}
      <Modal
        visible={showCalendarDenied}
        transparent
        animationType="slide"
        onRequestClose={() => setShowCalendarDenied(false)}
      >
        <Pressable accessible={false} style={s.modalBackdrop} onPress={() => setShowCalendarDenied(false)} />
        <View style={[s.modalSheet, { paddingBottom: insets.bottom + space.md }]}>
          <View style={s.modalHandle} />
          <CalendarDays size={32} color={color.signal} style={{ alignSelf: 'center', marginBottom: space.sm }} />
          <Text style={s.modalTitle}>{tr('meetups.calendarAccessRequired')}</Text>
          <Text style={s.modalBody}>
            {tr('meetups.portavaNeedsCalendarPermissionAddMeetup')
}
          </Text>
          <Pressable
            style={s.modalSettingsBtn}
            onPress={() => { setShowCalendarDenied(false); Linking.openSettings(); }}
          >
            <Text style={s.modalSettingsBtnText}>{tr('common.openSettings')}</Text>
          </Pressable>
          <Pressable style={s.modalDismissBtn} onPress={() => setShowCalendarDenied(false)}>
            <Text style={s.modalDismissText}>{tr('common.notNow')}</Text>
          </Pressable>
        </View>
      </Modal>

    </View>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.md, borderBottomWidth: 1, borderBottomColor: color.haze, backgroundColor: color.paperRaised },
  headerTitle: { ...t.bodyStrong, color: color.ink, flex: 1, fontWeight: '700' },
  cancelChip: { paddingHorizontal: space.sm, paddingVertical: 5, borderRadius: radius.pill, borderWidth: 1, borderColor: '#DC2626' },
  cancelChipText: { ...t.small, color: '#DC2626', fontWeight: '700' },
  editChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.sm, paddingVertical: 5, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper },
  editChipText: { ...t.small, color: color.ink, fontWeight: '700' },
  editSaveBtn: { paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: color.signal, minWidth: 52, alignItems: 'center', justifyContent: 'center' },
  editSaveBtnText: { ...t.small, color: color.onInk, fontWeight: '700' },
  editLabel:      { ...t.small, color: color.mute, fontWeight: '600', marginBottom: 4, marginTop: space.sm },
  editInput:      { ...t.body, color: color.ink, backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.md, paddingVertical: space.sm, minHeight: 42 },
  editInputMulti: { minHeight: 80, textAlignVertical: 'top', paddingTop: space.sm },
  blockRow:       { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  blockBtn:       { paddingHorizontal: space.md, paddingVertical: 7, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper },
  blockBtnActive: { backgroundColor: color.signal, borderColor: color.signal },
  blockBtnText:   { ...t.small, fontWeight: '700', color: color.ink },
  blockBtnTextActive: { color: color.onInk },
  dateNeeded:     { ...t.small, color: '#DC2626', marginTop: 4 },
  clearTimeText:  { ...t.small, color: color.signal, fontWeight: '700', textAlign: 'right', marginTop: 2 },
  editLabelRow:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  ageLimitRow:    { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: space.sm },
  ageRangeRow:    { flexDirection: 'row', gap: space.md, marginTop: space.xs },
  ageRangeField:  { flex: 1 },
  ageRangeLabel:  { ...t.small, color: color.mute, fontWeight: '600', marginBottom: 4 },
  ageRangeInput:  { ...t.body, color: color.ink, backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.md, paddingVertical: space.sm, minHeight: 42, textAlign: 'center' },

  scroll: { padding: space.lg, gap: space.md, paddingBottom: space.xxxl },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md },
  errText: { ...t.body, color: color.mute },
  retryBtn: { paddingHorizontal: space.xl, paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.signal },
  retryText: { ...t.bodyStrong, color: color.signal },

  card: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: space.sm, ...shadow.card },
  statusPill: { paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.pill },
  statusText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.6 },
  scopeTag: { ...t.small, color: color.mute, fontSize: 11 },
  ageBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#F59E0B' },
  ageBadgeText: { fontSize: 11, fontWeight: '700', color: '#92400E' },
  ageGate: { backgroundColor: '#FEF9C3', borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: '#FCD34D', gap: 6 },
  ageGateTitle: { ...t.bodyStrong, color: '#92400E', fontWeight: '700', fontSize: 13 },
  ageGateText: { ...t.small, color: '#78350F', fontSize: 12 },
  title: { ...t.title, color: color.ink, fontSize: 22 },
  desc: { ...t.body, color: color.mute, lineHeight: 20 },
  creatorRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  creatorName: { ...t.small, color: color.mute, fontSize: 12, flex: 1 },
  creatorFallback: { ...t.small, color: color.faint, fontSize: 12, marginTop: 6 },
  sectionTitle: { ...t.bodyStrong, color: color.ink, fontWeight: '700', marginBottom: 4 },
  metaRow:        { flexDirection: 'row', alignItems: 'center', gap: 6 },
  metaText:       { ...t.body, color: color.mute, flexShrink: 1 },
  noDateRow:      { flexDirection: 'row', alignItems: 'center', gap: 6 },
  noDateText:     { ...t.body, color: color.faint, flex: 1 },
  noDateChip:     { paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper },
  noDateChipText: { ...t.small, color: color.signal, fontWeight: '700' },
  locTbdText:     { ...t.body, color: color.faint, fontStyle: 'italic', flexShrink: 1 },

  countsRow: { flexDirection: 'row', gap: space.lg },
  countItem: { alignItems: 'center', gap: 2 },
  countNum: { ...t.title, fontSize: 22, fontWeight: '700' },
  countLabel: { ...t.small, color: color.mute, fontSize: 11 },

  rsvpRow: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  rsvpBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: space.md, paddingVertical: space.sm + 2, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper, minHeight: 38 },
  rsvpBtnActive: { backgroundColor: color.signal, borderColor: color.signal },
  rsvpEmoji: { fontSize: 14 },
  rsvpLabel: { ...t.small, fontWeight: '700', color: color.ink, flexShrink: 1 },
  rsvpLabelActive: { color: color.onInk },

  optionCard: { backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, marginBottom: space.sm, gap: space.sm },
  optionCardWinner: { borderColor: '#16A34A', backgroundColor: '#F0FDF4' },
  optionDate: { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  optionBlock: { ...t.small, color: color.mute, backgroundColor: color.haze, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.sm, fontSize: 11 },
  optionLabel: { ...t.small, color: color.mute },
  voteRow: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  voteBtn: { width: avatar.s34, height: avatar.s34, borderRadius: avatar.s34 / 2, alignItems: 'center', justifyContent: 'center' },
  confirmBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill, borderWidth: 1, borderColor: '#16A34A', marginStart: 'auto' },
  confirmBtnText: { ...t.small, color: '#16A34A', fontWeight: '700', fontSize: 11 },
  voteHint: { ...t.small, color: color.faint, fontSize: 11, marginTop: 4 },

  addPlanBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: color.signal, borderRadius: radius.md, paddingVertical: space.md },
  addPlanBtnAdded: { backgroundColor: color.deep, opacity: 0.75 },
  addPlanBtnText: { ...t.bodyStrong, color: color.onInk, flexShrink: 1 },
  linkBtn: { alignItems: 'center', paddingVertical: space.sm },
  linkBtnText: { ...t.bodyStrong, color: color.signal },

  calBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1.5, borderColor: color.signal, paddingVertical: space.md },
  calBtnAdded: { backgroundColor: color.signal, borderColor: color.signal },
  calBtnText: { ...t.bodyStrong, color: color.signal, flexShrink: 1 },
  calBtnTextAdded: { color: color.onInk },
  calBtnDisabled: { borderColor: color.haze, opacity: 0.55 },
  calBtnTextDisabled: { color: color.mute },

  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  modalSheet: { backgroundColor: color.paperRaised, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: space.xl, gap: space.md, ...shadow.card },
  modalHandle: { width: 36, height: 4, borderRadius: 2, backgroundColor: color.haze, alignSelf: 'center', marginBottom: space.sm },
  modalTitle: { ...t.title, color: color.ink, fontWeight: '700', textAlign: 'center', fontSize: 18 },
  modalBody: { ...t.body, color: color.mute, textAlign: 'center', lineHeight: 22 },
  modalSettingsBtn: { backgroundColor: color.signal, borderRadius: radius.md, paddingVertical: space.md, alignItems: 'center' },
  modalSettingsBtnText: { ...t.bodyStrong, color: color.onInk },
  modalDismissBtn: { alignItems: 'center', paddingVertical: space.sm },
  modalDismissText: { ...t.body, color: color.mute },

  toast: { position: 'absolute', bottom: 80, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#16A34A', paddingHorizontal: space.lg, paddingVertical: space.sm + 2, borderRadius: radius.pill, ...shadow.card },
  toastText: { ...t.bodyStrong, color: '#fff', fontSize: 14, flexShrink: 1 },
});
