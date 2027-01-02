/**
 * Meetup detail screen
 *
 * Shows: title, location, time options + poll, RSVP button,
 * attendee counts, and Add to Trip Plan for trip-scoped meetups.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable,
  StyleSheet, TextInput, Platform,
  AppState, type AppStateStatus, Linking, Animated, useWindowDimensions,
} from 'react-native'; import { Modal } from '../../src/components/ui/Modal.tsx'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft, Check, CalendarX2, Plus, Pencil, ShieldCheck, X, CalendarDays,
} from 'lucide-react-native';
import {
  getMeetup, rsvpMeetup, voteTimeOption, confirmTime,
  cancelMeetup, updateMeetup,
  type MeetupDetail, type VoteValue, type TimeBlock,
} from '../../src/services/meetups';
import { DatePickerField } from '../../src/components/DateTimePickerField'; import { MeetupInviteMoreCard } from '../../src/components/meetups/MeetupInviteMoreCard.tsx'; import { canCancelMeetup, canManageMeetup } from '../../src/lib/meetupInvites.ts';
import { useSession } from '../../src/context/SessionContext';
import { usePlanPicker } from '../../src/components/PlanPickerController';
import { RichText } from '../../src/components/RichText';
import { brand, corner, sizeThatFits, voice } from '../../src/theme/brand.ts'; import { dot } from '../../src/theme/tokens.ts';
import { FieldGroup, FieldName, FieldNote, Choice, Choices } from '../../src/components/events/FormKit.tsx';
import { EventNotice, EventWaiting, PlainPanel, WayRow, noticeText } from '../../src/components/events/EventPageParts.tsx';
import { FAULT, PAGE_EDGE, PillButton, RoundButton, Section } from '../../src/components/events/EventKit.tsx';
import { AnswerButton, MeetupTicket } from '../../src/components/meetups/MeetupTicket.tsx';
import { TimePanel } from '../../src/components/meetups/MeetupVotes.tsx';
import { SettingsSwitch } from '../../src/components/settings/SettingsUI.tsx';
import { FieldInput } from '../../src/components/ui/formKit.tsx';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx'; import { PageClock } from '../../src/components/ui/DarkPage.tsx'; import { useHeroClock } from '../../src/components/trips/PageHero.tsx';
import { TiltHeading } from '../../src/components/ui/TiltHeading.tsx';
import { addMeetupToCalendar, phoneZone, readMeetupZone } from '../../src/services/calendar';
import { ageRefusalPresentation } from '../../src/lib/ageRefusal';
import { showAlert } from '../../src/lib/showAlert.ts'; import { answerWithin } from '../../src/lib/answerWithin.ts'; const CALENDAR_READ_MS = 5_000; // somebody waits for the entry: a request can hang for minutes
import {
  DATE_NEEDED, afterShowing, changedParts, meetupEditForm, meetupPatch, needsDate, overwrittenParts,
  type MeetupEditForm, type MeetupEditPart,
} from '../../src/lib/meetupEditForm.ts';
import { meetupWallTime, showClock, showMeetupDay, showMeetupDayTime, zoneWords } from '../../src/lib/meetupTime.ts';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { knownIdentityText } from '../../src/lib/identityLine.ts';

const TODAY_START = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })();

const VOTE_VALUES: VoteValue[] = ['yes', 'maybe', 'no'];

const BLOCK_OPTIONS: { key: TimeBlock; label: string }[] = [
  { key: 'morning',   label: 'Morning' },
  { key: 'afternoon', label: 'Afternoon' },
  { key: 'evening',   label: 'Evening' },
  { key: 'late',      label: 'Late' },
];

const BLOCK_LABELS: Record<string, string> = {
  morning: 'Morning (8 to 12)', afternoon: 'Afternoon (12 to 17)',
  evening: 'Evening (17 to 22)', late: 'Late night (22+)',
};

function timeOptionPill(opt: import('../../src/services/meetups').MeetupTimeOption): string {
  if (opt.proposedTime) return showClock(opt.proposedTime);
  if (opt.timeBlock) return BLOCK_LABELS[opt.timeBlock] ?? opt.timeBlock;
  return 'Time TBD';
}

/** The value a part holds on the server, for a person about to write over it. */
function describePart(m: MeetupDetail, part: MeetupEditPart): string {
  switch (part) {
    case 'title':       return `Title: ${m.title}`;
    case 'location':    return `Place: ${m.locationName || 'none'}`;
    case 'description': return `Description: ${m.description || 'none'}`;
    case 'when': {
      const block = m.timeBlock ? BLOCK_LABELS[m.timeBlock] ?? m.timeBlock : '';
      return `Time: ${m.startsAt ? showMeetupDayTime(m.startsAt) : [showMeetupDay(m.approximateDate), block].filter(Boolean).join(' · ') || 'none'}`;
    }
    case 'age':         return `Age limit: ${m.ageLimitEnabled ? m.ageLimitLabel ?? 'on' : 'none'}`;
  }
}

/** Two answers with the same key make the same calendar entry, however the server writes the hour. */
const calendarKey = (m: MeetupDetail) =>
  [m.id, m.tripId, m.status, meetupWallTime(m.startsAt), meetupWallTime(m.endsAt)].join('|');

/** The state in a word, on the ticket. */
const STATES: Record<string, { label: string; bg: string; fg: string }> = {
  active:    { label: 'Active', bg: brand.inkLine, fg: brand.paper },
  confirmed: { label: 'Time Confirmed', bg: brand.orange, fg: brand.ink },
  draft:     { label: 'Draft', bg: brand.inkLine, fg: brand.paper },
  cancelled: { label: 'Cancelled', bg: '#FBE9E7', fg: FAULT },
};

const RSVP_OPTIONS: { key: 'going' | 'maybe' | 'declined'; label: string }[] = [
  { key: 'going',    label: 'Going' },
  { key: 'maybe',   label: 'Maybe' },
  { key: 'declined', label: "Can't go" },
];

/** How many said what: the numbers large, over a line that shows their share. */
function Responses({ counts }: { counts: MeetupDetail['counts'] }) {
  const answers = [
    { label: 'Going', count: counts.going, color: brand.orange },
    { label: 'Maybe', count: counts.maybe, color: '#8F8F98' },
    { label: "Can't go", count: counts.declined, color: brand.ink },
    { label: 'Pending', count: counts.pending, color: '#D5D5DB' },
  ];
  return (
    <View style={s.responses}>
      <View style={s.share} aria-hidden>
        {answers.map((a) => a.count > 0 ? <View key={a.label} style={{ flex: a.count, backgroundColor: a.color }} /> : null)}
      </View>
      <View style={s.counts}>
        {answers.map((a) => (
          <View key={a.label} style={s.count} accessible accessibilityLabel={`${a.count ?? 0} ${a.label}`}>
            <Text style={s.countNumber}>{a.count}</Text>
            <View style={s.countName}>
              <View style={[s.dot, { backgroundColor: a.color }]} />
              <Text style={s.countLabel}>{a.label}</Text>
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

export default function MeetupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets(), { width, fontScale } = useWindowDimensions();
  const { isAuthed } = useSession();
  const { open: openPlanPicker, isAdded } = usePlanPicker();
  const navBarScrollHandler = useNavBarScrollHandler(), { onScroll, onHeroLayout, past } = useHeroClock(navBarScrollHandler, insets.top);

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
    const parts = changedParts(opened, form);
    if (parts.length === 0) { setEditing(false); return; }
    if (needsDate(form)) { // the hint under the time says it too
      showAlert('Choose a date', DATE_NEEDED);
      return;
    }

    setActioning('edit');
    const now = await getMeetup(id);
    if (!now.ok || !now.data) {
      setActioning(null);
      showAlert('There was a problem', errorCopy(now.message, 'Could not save changes'));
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
      const says = `This meetup now says:\n${overwritten.map((p) => describePart(current, p)).join('\n')}`;
      showAlert('Changed while you were editing', says, [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Save mine', onPress: () => { void handleSaveEdit(); } },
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
      showAlert('There was a problem', errorCopy(res.message, 'Could not save changes'));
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
    else setError(errorCopy(res.message, 'Failed to load meetup'));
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
              { text: 'Not now', style: 'cancel' },
              { text: action.label, onPress: () => router.push(action.route as any) },
            ]
          : undefined,
      );
    } else {
      showAlert('Cannot join', errorCopy(res.message, 'Could not RSVP'));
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
      showAlert('There was a problem', errorCopy(res.message, 'Could not record vote'));
    }
    setActioning(null);
  }

  async function handleConfirmTime(optionId: string) {
    if (!id || actioning) return;
    showAlert('Confirm time?', 'This will mark the meetup as confirmed and notify all attendees.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Confirm', style: 'default',
        onPress: async () => {
          setActioning(`confirm_${optionId}`);
          const res = await confirmTime(id, optionId);
          if (res.ok) {
            await load();
            showAlert('Confirmed!', 'The meetup time has been set.');
          } else {
            showAlert('There was a problem', errorCopy(res.message, 'Could not confirm time'));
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
      showAlert('Not added to your calendar', m.status === 'cancelled' ? 'This meetup was cancelled.' : 'This meetup no longer has a confirmed time.');
      return;
    }
    setCalendarActioning(true); // the meetup carries no zone; its trip may, and reading it takes a moment
    const zone = await answerWithin(CALENDAR_READ_MS, () => readMeetupZone(m), null);
    if (!stillHolds(m, here)) return prepareCalendarEntry(here, true);
    if (zone) return addToCalendar(m, zone, here);

    setCalendarActioning(false);
    const now = again ? `This meetup is now on ${showMeetupDayTime(m.startsAt)}. ` : '';
    showAlert('Time zone not known', `${now}We don't know the time zone of this meetup. The entry will use this phone's current one (${phoneZone()}), so its hour will be wrong if the meetup is in another time zone.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Add anyway', onPress: () => { void (stillHolds(m, here) ? addToCalendar(m, null, here) : prepareCalendarEntry(here, true)); } },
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
        showAlert('Added, but not checked', `We couldn't check whether this meetup changed just now. Your calendar has it on ${showMeetupDayTime(m.startsAt)}.`);
      }
    } else if (visit.current !== here) {
      return;
    } else if (result.reason === 'denied') {
      setShowCalendarDenied(true);
    } else {
      showAlert('Calendar error', errorCopy(result.message, 'Could not add event to calendar.'));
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
    showAlert('Cancel meetup?', 'All invitees will see this meetup as cancelled.', [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Cancel meetup', style: 'destructive',
        onPress: async () => {
          setActioning('cancel');
          const res = await cancelMeetup(id);
          setActioning(null);
          if (res.ok) { returnToPreviousScreen('/'); }
          else showAlert('There was a problem', errorCopy(res.message, 'Could not cancel meetup'));
        },
      },
    ]);
  }

  if (loading || error || !meetup) {
    const leave = () => returnToPreviousScreen('/');
    return (
      <View style={s.page}>
        {loading ? <EventWaiting onBack={leave} name="Meetup" back="Back" low /> : (
          <EventNotice onBack={leave} name="Meetup" back="Back" icon={CalendarX2} lead="This did" accent="not load">
            <Text accessibilityRole="alert" style={noticeText}>{error ?? 'Meetup not found'}</Text>
            <PillButton label="Retry" tone="ink" onPress={load} style={s.retry} />
          </EventNotice>
        )}
      </View>
    );
  }

  const isCancelled = meetup.status === 'cancelled';
  const manages = canManageMeetup(meetup);
  const { creator } = meetup;
  const organizer = knownIdentityText(creator);
  const kind = [
    meetup.tripId && 'Trip meetup', meetup.circleOwnerId && 'Circle meetup', meetup.ageLimitEnabled && meetup.ageLimitLabel,
  ].filter(Boolean).join(' · ') || null;

  return (
    <View style={s.page}>
      {editing ? (
        <>
          <FrontStatusBar style="dark" />
          <View style={[s.editBar, { paddingTop: insets.top + 10 }]}>
            <RoundButton label="Cancel editing" icon={X} onPress={() => setEditing(false)} />
            <PillButton small label="Save" accessibilityLabel="Save" busy={actioning === 'edit'} onPress={() => handleSaveEdit()} disabled={actioning === 'edit'} />
          </View>
        </>
      ) : null}

      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={s.scroll} showsVerticalScrollIndicator={false} onScroll={onScroll} scrollEventThrottle={16}>

        {/* The ticket, or the form in its place. The form has no keyboard wrapper: this list makes the room, and
            inside a list a wrapper adds its room again each time it has grown. */}
        {editing ? (
          <View style={[s.column, s.form]}>
            <TiltHeading lead="Edit" accent="meetup" label="Edit Meetup" size={sizeThatFits('Edit meetup', Math.min(width, 720) - 2 * PAGE_EDGE, Math.max(1, fontScale), 46, 24)} inline accentColor={brand.strong} />
            <FieldGroup>
              <FieldName>Title</FieldName>
              <FieldInput
                value={editTitle}
                onChangeText={setEditTitle}
                placeholder="Meetup title" accessibilityLabel="Title"
                maxLength={200}
                autoFocus={editFocusField === 'title'}
              />
            </FieldGroup>
            <FieldGroup>
              <FieldName>Location (optional)</FieldName>
              <FieldInput
                ref={locationInputRef}
                value={editLocation}
                onChangeText={setEditLocation}
                placeholder="Where?" accessibilityLabel="Location (optional)"
                maxLength={300}
              />
            </FieldGroup>
            <FieldGroup>
              <FieldName right={editDate ? (
                <Pressable accessibilityRole="button" style={s.clear} hitSlop={8} onPress={() => { setEditDate(null); setEditExactTime(null); setEditTimeBlock(null); }}>
                  <Text style={s.clearText}>Clear</Text>
                </Pressable>
              ) : null}>Date (optional)</FieldName>
              <DatePickerField
                value={editDate} label="Date"
                onChange={setEditDate}
                minimumDate={TODAY_START}
                placeholder="Pick a date"
              />
            </FieldGroup>
            <FieldGroup>
              <FieldName>Exact time (optional)</FieldName>
              <DatePickerField
                mode="time"
                value={editExactTime} label="Exact time"
                onChange={setEditExactTime}
                onClear={() => setEditExactTime(null)}
                placeholder="Pick a time"
              />
              {editExactTime && !editDate ? <FieldNote fault>{DATE_NEEDED}</FieldNote> : null}
            </FieldGroup>
            <FieldGroup>
              <FieldName>
                {editExactTime ? 'Time of day (overridden by exact time above)' : 'Time of day (optional)'}
              </FieldName>
              <Choices style={editExactTime ? s.notUsed : null}>
                {BLOCK_OPTIONS.map((opt) => {
                  const active = !editExactTime && editTimeBlock === opt.key;
                  return (
                    <Choice
                      key={opt.key} label={opt.label} chosen={active}
                      onPress={() => { if (!editExactTime) setEditTimeBlock(active ? null : opt.key); }}
                    />
                  );
                })}
              </Choices>
            </FieldGroup>
            <FieldGroup>
              <FieldName>Description (optional)</FieldName>
              <FieldInput
                value={editDesc}
                onChangeText={setEditDesc}
                placeholder="Add details…" accessibilityLabel="Description (optional)"
                maxLength={1000}
                multiline
                numberOfLines={3}
              />
            </FieldGroup>
            <FieldGroup>
              <FieldName right={<SettingsSwitch accessibilityLabel="Age limit" value={editAgeLimitEnabled} onValueChange={setEditAgeLimitEnabled} />}>Age limit</FieldName>
              {editAgeLimitEnabled && (
                <View style={s.ages}>
                  <FieldGroup half>
                    <Text style={s.ageName}>Min age</Text>
                    <FieldInput
                      value={editMinAge}
                      onChangeText={setEditMinAge}
                      keyboardType="number-pad"
                      placeholder="e.g. 18" accessibilityLabel="Min age"
                      maxLength={3}
                    />
                  </FieldGroup>
                  <FieldGroup half>
                    <Text style={s.ageName}>Max age (opt.)</Text>
                    <FieldInput
                      value={editMaxAge}
                      onChangeText={setEditMaxAge}
                      keyboardType="number-pad"
                      placeholder="no limit" accessibilityLabel="Max age (optional)"
                      maxLength={3}
                    />
                  </FieldGroup>
                </View>
              )}
            </FieldGroup>
          </View>
        ) : (
          <View onLayout={onHeroLayout}><MeetupTicket
            title={meetup.title}
            state={STATES[meetup.status] ?? STATES.active}
            kind={kind}
            cancelled={isCancelled}
            startsAt={meetup.startsAt}
            approximateDate={meetup.approximateDate}
            block={meetup.timeBlock ? BLOCK_LABELS[meetup.timeBlock] ?? meetup.timeBlock : null}
            organizer={{
              line: `Organised by ${organizer ?? 'someone'}`, name: organizer ?? null, avatarUrl: creator?.avatarUrl ?? null, unknown: !creator,
              onPress: creator?.handle ? () => router.push(`/u/${creator.handle}` as any) : undefined,
            }}
            place={meetup.locationName}
            noPlace={manages ? (meetup.status === 'confirmed' ? 'No location set' : null) : 'Location TBD'}
            onAddPlace={manages ? () => startEdit('location') : undefined}
            onAddDay={manages && !isCancelled ? () => startEdit() : undefined}
            bar={
              <>
                <RoundButton label="Back" icon={ArrowLeft} on={isCancelled ? 'soft' : 'raised'} style={isCancelled ? s.onPale : null} onPress={() => returnToPreviousScreen('/')} />
                {canCancelMeetup(meetup) && !isCancelled ? (
                  <View style={s.tools}>
                    {manages && <PillButton small tone="raised" icon={Pencil} label="Edit" onPress={() => startEdit()} />}
                    <PillButton small tone="warn" label="Cancel" accessibilityLabel="Cancel" busy={actioning === 'cancel'} onPress={handleCancel} disabled={actioning === 'cancel'} />
                  </View>
                ) : null}
              </>
            }
          >
            {/* RSVP. A single unconfirmed time leaves 2 options only (Going / Can't go) */}
            {!isCancelled && isAuthed ? (
              <View style={s.rsvp}>
                <Text accessibilityRole="header" style={s.rsvpTitle}>Your RSVP</Text>
                <View style={s.answers}>
                  {(meetup.timeOptions.length === 1 && !meetup.timeOptions[0].confirmed
                    ? RSVP_OPTIONS.filter((o) => o.key !== 'maybe')
                    : RSVP_OPTIONS
                  ).map((opt) => (
                    <AnswerButton
                      key={opt.key}
                      label={opt.label}
                      chosen={meetup.myRsvp === opt.key}
                      first={opt.key === 'going' && !RSVP_OPTIONS.some((o) => o.key === meetup.myRsvp)}
                      busy={actioning === `rsvp_${opt.key}`}
                      onPress={() => handleRsvp(opt.key)}
                      disabled={!!actioning}
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </MeetupTicket></View>
        )}

        <View style={[s.column, editing && s.below]}>
          {/* What a confirmed meetup can be put into: a trip plan, and with a known hour a calendar */}
          {meetup.status === 'confirmed' && (isAuthed || !!meetup.startsAt) ? (
            <View style={s.actions}>
              {isAuthed && (
                <PillButton
                  label={isAdded(meetup.id) ? 'In Plan' : 'Add to Trip Plan'}
                  icon={isAdded(meetup.id) ? Check : Plus}
                  tone={isAdded(meetup.id) ? 'soft' : 'orange'}
                  onPress={isAdded(meetup.id) ? undefined : handleAddToTrip}
                  disabled={isAdded(meetup.id)}
                />
              )}
              {!!meetup.startsAt && (
                Platform.OS === 'web' ? (
                  <View style={s.noCalendar}>
                    <CalendarDays size={20} color={brand.secondary} strokeWidth={2.2} />
                    <Text style={s.noCalendarText}>Not available on web</Text>
                  </View>
                ) : (
                  <PillButton
                    label={calendarAdded ? 'Added' : 'Add to Calendar'} accessibilityLabel={calendarAdded ? 'Added' : 'Add to Calendar'}
                    icon={calendarAdded ? Check : CalendarDays}
                    tone={calendarAdded ? 'soft' : 'ink'}
                    busy={calendarActioning}
                    onPress={handleAddToCalendar}
                    disabled={calendarAdded || calendarActioning}
                  />
                )
              )}
            </View>
          ) : null}

          {!editing && meetup.description ? (
            <Section style={s.about}>
              <RichText
                content={meetup.description}
                tags={meetup.descriptionTags}
                hashtagUsages={meetup.descriptionHashtags}
                style={meetup.description.length > 200 ? s.aboutLong : s.aboutText}
              />
            </Section>
          ) : null}

          {/* Age requirement info card */}
          {meetup.ageLimitEnabled && (
            <Section>
              <PlainPanel icon={ShieldCheck} title="Age Requirement">
                {`${meetup.ageLimitLabel
                  ? `This meetup is restricted to ${meetup.ageLimitLabel.toLowerCase()}.`
                  : 'This meetup has an age restriction.'} You must meet the requirement to RSVP.`}
              </PlainPanel>
            </Section>
          )}

          {/* Time: single proposed → skip voting, show direct RSVP prompt */}
          {meetup.timeOptions.length === 1 && !meetup.timeOptions[0].confirmed && !isCancelled ? (
            <Section title="Proposed Time">
              <TimePanel day={showMeetupDay(meetup.timeOptions[0].proposedDate)} time={timeOptionPill(meetup.timeOptions[0])} note={meetup.timeOptions[0].label}>
                <FieldNote>Use the RSVP section above to confirm attendance</FieldNote>
                {manages && (
                  <PillButton small tone="ink" icon={Check} label="Confirm time" accessibilityLabel="Confirm time"
                    busy={actioning === `confirm_${meetup.timeOptions[0].id}`}
                    onPress={() => handleConfirmTime(meetup.timeOptions[0].id)}
                    disabled={!!actioning}
                  />
                )}
              </TimePanel>
            </Section>
          ) : meetup.timeOptions.length > 0 ? (
            /* Multiple options (or already confirmed): show full voting poll */
            <Section title="Time Poll">
              {meetup.timeOptions.map((opt) => {
                const open = !isCancelled && !opt.confirmed;
                const voting = VOTE_VALUES.find((v) => actioning === `vote_${opt.id}_${v}`) ?? null;
                return (
                  <TimePanel
                    key={opt.id} day={showMeetupDay(opt.proposedDate)} time={timeOptionPill(opt)} note={opt.label} winner={opt.confirmed}
                    votes={opt.votes} vote={open ? { onVote: (v) => handleVote(opt.id, v), busy: voting, disabled: !!actioning } : undefined}
                  >
                    {open && manages && (
                      <PillButton small tone="ink" icon={Check} label="Confirm" accessibilityLabel="Confirm"
                        busy={actioning === `confirm_${opt.id}`}
                        onPress={() => handleConfirmTime(opt.id)}
                        disabled={!!actioning}
                      />
                    )}
                  </TimePanel>
                );
              })}
            </Section>
          ) : null}

          {/* Attendee counts */}
          <Section title="Responses"><Responses counts={meetup.counts} /></Section>

          {/* Invite more (PLAT-F31): organiser only; renders nothing otherwise */}
          <MeetupInviteMoreCard meetup={meetup} onInvited={silentPoll} />

          {meetup.tripId && (
            <Section><WayRow accessibilityRole="button" title="View trip" onPress={() => router.push(`/trip/${meetup.tripId}` as any)} /></Section>
          )}
        </View>

        <NavBarFiller />
      </FormScrollView>{editing ? null : <PageClock past={past} over={isCancelled ? 'dark' : 'light'} />}

      {/* Success toast */}
      <Animated.View style={[s.toast, { opacity: toastOpacity }]} pointerEvents="none">
        <Check size={18} color={brand.accent} strokeWidth={2.6} />
        <Text style={s.toastText}>Added to your calendar{calendarZone ? ` (${zoneWords(calendarZone)})` : ''}</Text>
      </Animated.View>

      {/* Permission-denied bottom sheet */}
      <Modal
        visible={showCalendarDenied}
        transparent
        animationType="slide"
        onRequestClose={() => setShowCalendarDenied(false)}
      >
        <Pressable accessible={false} style={s.backdrop} onPress={() => setShowCalendarDenied(false)} />
        <View style={[s.sheet, { paddingBottom: insets.bottom + 20 }]}>
          <View style={s.handle} />
          <CalendarDays size={38} color={brand.ink} strokeWidth={2} />
          <Text accessibilityRole="header" style={s.sheetTitle}>Calendar Access Required</Text>
          <Text style={s.sheetText}>
            Rumazi needs calendar permission to add this meetup.
            Open your device Settings and enable Calendar access for Rumazi.
          </Text>
          <PillButton label="Open Settings" onPress={() => { setShowCalendarDenied(false); Linking.openSettings(); }} />
          <PillButton label="Not now" tone="soft" onPress={() => setShowCalendarDenied(false)} />
        </View>
      </Modal>

    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  scroll: { paddingBottom: 40 },
  column: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  retry: { alignSelf: 'flex-start' },
  tools: { flexDirection: 'row', gap: 8 },
  onPale: { backgroundColor: brand.paper },

  editBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 10 },
  form: { paddingHorizontal: PAGE_EDGE, paddingTop: 12, gap: 26 },
  /** The rest of the page, under the form. */
  below: { marginTop: 40, borderTopWidth: 1.5, borderTopColor: brand.line },
  clear: { minHeight: 32, minWidth: 44, alignItems: 'flex-end', justifyContent: 'center' },
  clearText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.25, color: brand.strong, textDecorationLine: 'underline' },
  notUsed: { opacity: 0.35 },
  ages: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  ageName: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },

  rsvp: { gap: 12 },
  rsvpTitle: { ...voice.card, color: brand.paper },
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },

  actions: { paddingHorizontal: PAGE_EDGE, paddingTop: 24, gap: 10 },
  noCalendar: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  noCalendarText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary },

  about: { marginTop: 36 },
  aboutText: { fontSize: 21, lineHeight: 30, fontWeight: '600', letterSpacing: -0.55, color: brand.ink },
  aboutLong: { fontSize: 17, lineHeight: 26, letterSpacing: -0.25, color: brand.ink },

  responses: { gap: 16 },
  share: { flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden', gap: 2, backgroundColor: brand.soft },
  counts: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 14 },
  count: { flexGrow: 1, flexBasis: 74 },
  countNumber: { ...voice.code, color: brand.ink },
  countName: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2 },
  countLabel: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, flexShrink: 1 },

  toast: { position: 'absolute', bottom: 96, alignSelf: 'center', maxWidth: '88%', flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: brand.ink, paddingHorizontal: 20, paddingVertical: 14, borderRadius: 28 },
  toastText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper, flexShrink: 1 },

  backdrop: { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)' },
  sheet: { width: '100%', maxWidth: 560, alignSelf: 'center', backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingHorizontal: PAGE_EDGE, paddingTop: 12, gap: 12 },
  handle: { width: 40, height: 5, borderRadius: 3, backgroundColor: brand.line, alignSelf: 'center', marginBottom: 14 },
  sheetTitle: { ...voice.section, color: brand.ink },
  sheetText: { fontSize: 17, lineHeight: 25, letterSpacing: -0.25, color: brand.secondary, marginBottom: 8 },
});
