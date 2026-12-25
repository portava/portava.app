/**
 * MeetupCreationSheet — bottom sheet for creating a meetup.
 *
 * Invite picker (only people the server lets into this meetup):
 *   - No context     → your friends list (flat)
 *   - tripId         → "Trip members" section (selected and locked)
 *   - circleOwnerId  → "Circle members" section (selected and locked)
 *
 * Group members are selected and locked once the section is opened: they are the
 * primary audience for this meetup. Before that, only the people this person
 * usually invites are selected, and only those who are in the trip, the circle or
 * the friends list. Until that list has loaded, or when it failed, nobody is.
 * The number beside the section title and on the Create button counts them.
 *
 * Time proposals:
 *   - Off (default) → single approximate date + time-of-day block
 *   - On  → up to 5 date+block slots; addTimeOption called after creation
 *           Times that were not saved are told in an alert, and the sheet closes.
 *
 * Props:
 *   tripId        — pre-fill trip scope (optional)
 *   circleOwnerId — pre-fill circle scope (optional)
 *   onCreated     — callback after successful creation + time-slot posting
 *   onDismiss     — close the sheet
 */
import React, { useState, useEffect, useRef } from 'react'; import { showAlert } from '../lib/showAlert.ts'; import { currentAccountKey } from '../services/observedOwnerSnapshot.ts';
import {
  View, Text, TextInput, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native';
import { FormScrollView } from './ui/FormScrollView.tsx';
import { Avatar } from './ui/Avatar.tsx';
import {
  X, MapPin, CalendarClock, Users, Check, ChevronDown, ChevronUp,
  Plus, Trash2, Search,
} from 'lucide-react-native'; import { ChevronRight } from './icons/directional.tsx';
import { GlobalPlacePicker } from './selectors/GlobalPlacePicker.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { DatePickerField } from './DateTimePickerField';
import {
  NO_ANSWER, createMeetup, addTimeOption, getFrequentInvitees,
  type MeetupSummary, type TimeBlock, type MeetupVisibility, type FrequentInvitee,
} from '../services/meetups.ts';
import {
  getMyFriends, getTripInvitableUsers, getCircleInvitableUsers, type FriendUser,
} from '../services/friends.ts';
import { notInvitedNotice } from '../lib/meetupInvites.ts'; import { showClock } from '../lib/meetupTime.ts'; import { fromISODate, toHHmm } from '../lib/dateTime/formatters.ts';
import { color, space, radius, type as t, icon } from '../theme/tokens.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { ltrText, lowerLimit, numberProblem, parseTypedInteger, tr, formatDate, sentenceGap, joinSentences } from '../i18n/index.ts'; import { clauses, commaList } from '../lib/inLine.ts'; import { foundIn } from '../lib/foundIn.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

const BLOCKS: { key: TimeBlock; label: string }[] = [
  { key: 'morning',   label: tr('meetups.morning') },
  { key: 'afternoon', label: tr('meetups.afternoon') },
  { key: 'evening',   label: tr('meetups.evening') },
  { key: 'late',      label: tr('meetups.lateNight') },
];

interface TimeSlot { date: Date | null; block: TimeBlock | null; proposedTime: Date | null; }
const slotText = ({ date, block, proposedTime }: TimeSlot) => commaList([date && formatDate(date, { weekday: 'short', month: 'short', day: 'numeric' }), proposedTime ? showClock(toHHmm(proposedTime), 'numeric') : BLOCKS.find((b) => b.key === block)?.label].filter((part): part is string => !!part));

interface Props {
  tripId?: string;
  circleOwnerId?: string;
  /** `closed`: the sheet was closed while the meetup was being created. The person was told that it exists. */ onCreated?: (meetup: MeetupSummary, closed: boolean) => void;
  onDismiss: () => void;
  initialTitle?: string;
  initialLocation?: string;
  /** YYYY-MM-DD: the day it was opened for. */
  initialDate?: string;
}

// ── Sub-components ────────────────────────────────────────────────────────────

function PersonAvatar({ user }: { user: FriendUser }) {
  return (
    <Avatar uri={user.avatarUrl} name={user.name || user.handle} size={32} />
  );
}

function SelectedChips({
  users, lockedIds, onRemove,
}: { users: FriendUser[]; lockedIds: Set<string>; onRemove: (id: string) => void }) {
  if (users.length === 0) return null;
  return (
    <View style={sub.chips}>
      {users.map((u) => {
        const locked = lockedIds.has(u.id);
        return (
          <View key={u.id} style={[sub.chip, locked && sub.chipLocked]}>
            <PersonAvatar user={u} />
            <Text style={[sub.chipName, locked && sub.chipNameLocked]} numberOfLines={1}>
              {u.name || u.handle}
            </Text>
            {locked ? (
              <Check size={11} color={color.signal} />
            ) : (
              <Pressable accessibilityRole="button" accessibilityLabel={tr('meetups.removeFromInvitees', { name: u.name || u.handle || tr('meetups.guest') })} onPress={() => onRemove(u.id)} hitSlop={8}>
                <X size={12} color={color.mute} />
              </Pressable>
            )}
          </View>
        );
      })}
    </View>
  );
}

function BlockPicker({
  value, onChange, small,
}: { value: TimeBlock | null; onChange: (b: TimeBlock | null) => void; small?: boolean }) {
  return (
    <View style={[sub.blockRow, small && { gap: space.xs }]}>
      {BLOCKS.map((b) => {
        const active = value === b.key;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: Boolean(active) }}
            key={b.key}
            style={[sub.blockBtn, active && sub.blockBtnActive, small && sub.blockBtnSmall]}
            onPress={() => onChange(active ? null : b.key)}
          >
            <Text style={[sub.blockBtnText, active && sub.blockBtnTextActive,
              small && { fontSize: 11 }]}>{b.label}</Text>
            {active && <Check size={small ? 10 : 11} color={color.onInk} />}
          </Pressable>
        );
      })}
    </View>
  );
}

const TODAY_START = new Date();
TODAY_START.setHours(0, 0, 0, 0);

function TimeSlotRow({
  slot, index, onChange, onRemove, canRemove,
}: {
  slot: TimeSlot; index: number;
  onChange: (s: TimeSlot) => void; onRemove: () => void; canRemove: boolean;
}) {
  const isPast = slot.date !== null && slot.date < TODAY_START;
  return (
    <View style={[sub.slotCard, isPast && sub.slotCardPast]}>
      <View style={sub.slotHeader}>
        <Text style={sub.slotNum}>{tr('meetups.slot', { index: index + 1 })}</Text>
        {isPast && <Text style={sub.slotPastWarning}>{tr('meetups.datePast')}</Text>}
        {canRemove && (
          <Pressable accessibilityRole="button" accessibilityLabel={tr('meetups.removeTimeSlot', { index: index + 1 })} onPress={onRemove} hitSlop={8}>
            <Trash2 size={14} color={color.mute} />
          </Pressable>
        )}
      </View>
      <DatePickerField
        value={slot.date}
        onChange={(d) => onChange({ ...slot, date: d })}
        minimumDate={TODAY_START}
        placeholder={tr('meetups.pickADate')}
      />
      <View style={sub.slotTimeRow}>
        <View style={{ flex: 1 }}>
          <DatePickerField
            mode="time"
            value={slot.proposedTime}
            onChange={(t) => onChange({ ...slot, proposedTime: t, block: null })}
            onClear={() => onChange({ ...slot, proposedTime: null })}
            placeholder={tr('meetups.pickATimeOptional')}
          />
        </View>
      </View>
      <View style={slot.proposedTime ? sub.blockRowDimmed : undefined}>
        <BlockPicker
          small
          value={slot.proposedTime ? null : slot.block}
          onChange={(b) => { if (!slot.proposedTime) onChange({ ...slot, block: b }); }}
        />
      </View>
      {slot.proposedTime && (
        <Text style={sub.slotTimeNote}>{tr('meetups.blockIgnoredExactTimeSetAbove')}</Text>
      )}
    </View>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function MeetupCreationSheet({
  tripId, circleOwnerId, onCreated, onDismiss, initialTitle, initialLocation, initialDate,
}: Props) {

  // ── Details ──
  const [title, setTitle]           = useState(initialTitle ?? '');
  const [description, setDescription] = useState('');
  const [locationName, setLocationName] = useState(initialLocation ?? '');
  const [locationPickerVisible, setLocationPickerVisible] = useState(false);
  const [saving, setSaving]         = useState(false);
  const [error, setError]           = useState<string | null>(null); const open = useRef(true); useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);

  // ── Invite section ──
  const [inviteOpen, setInviteOpen] = useState(false);
  // The list belongs to the trip, circle or friends it was read for; another scope starts without one.
  const inviteScope = tripId ? `trip:${tripId}` : circleOwnerId ? `circle:${circleOwnerId}` : 'friends';
  const [candidates, setCandidates] = useState<{ scope: string; users: FriendUser[] | null } | null>(null);
  const [candidatesTry, setCandidatesTry] = useState(0);
  const [openedScope, setOpenedScope] = useState<string | null>(null);
  const [friendSearch, setFriendSearch] = useState('');
  // What the person decided themselves, by id: true = invite, false = leave out.
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [frequentInvitees, setFrequentInvitees] = useState<FrequentInvitee[]>([]);

  // ── Time proposals ──
  const [proposeMode, setProposeMode] = useState(false);
  const [slots, setSlots] = useState<TimeSlot[]>([{ date: null, block: null, proposedTime: null }]);

  // ── Single-date (propose mode off) ──
  const [approximateDate, setApproximateDate] = useState<Date | null>(() => fromISODate(initialDate ?? ''));
  const [exactTime, setExactTime] = useState<Date | null>(null);
  const [timeBlock, setTimeBlock] = useState<TimeBlock | null>(null);

  // ── Age limit ──
  const [ageLimitEnabled, setAgeLimitEnabled] = useState(false);
  const [minAgeStr, setMinAgeStr] = useState('');
  const [maxAgeStr, setMaxAgeStr] = useState('');
  const [ageLimitOpen, setAgeLimitOpen] = useState(false);

  const defaultVisibility: MeetupVisibility =
    tripId ? 'trip' : circleOwnerId ? 'circle' : 'invitees';

  // Whom this person usually invites. Without an answer nobody is selected for them.
  useEffect(() => {
    let cancelled = false;
    getFrequentInvitees().then((res) => {
      if (!cancelled && res.ok && res.data) setFrequentInvitees(res.data.invitees);
    });
    return () => { cancelled = true; };
  }, []);

  // Who may be invited here: the people of the trip or circle, else the friends. The server refuses everybody else.
  useEffect(() => {
    let cancelled = false;
    const read = tripId ? getTripInvitableUsers(tripId).then((r) => (r.ok && r.data ? r.data.groupMembers : null))
      : circleOwnerId ? getCircleInvitableUsers(circleOwnerId).then((r) => (r.ok && r.data ? r.data.groupMembers : null))
      : getMyFriends().then((r) => (r.ok && r.data ? r.data.friends : null));
    read.catch(() => null).then((users) => { if (!cancelled) setCandidates({ scope: inviteScope, users }); });
    return () => { cancelled = true; };
  }, [tripId, circleOwnerId, inviteScope, candidatesTry]);

  useEffect(() => {
    if (inviteOpen) setOpenedScope(inviteScope);
  }, [inviteOpen, inviteScope]);

  const hasContext = !!(tripId || circleOwnerId);
  const listed = candidates?.scope === inviteScope ? candidates : null;
  const candidatesLoading = !listed;
  const candidatesFailed = !!listed && !listed.users;
  const invitable = listed?.users ?? [];
  const usualInvitees = frequentInvitees.filter((f) => invitable.some((c) => c.id === f.id));
  const lockedIds = new Set(hasContext && openedScope === inviteScope ? invitable.map((c) => c.id) : []);
  // Counted on the closed section and sent on Create, so both always name the same people.
  const selectedCandidates = invitable.filter((c) =>
    lockedIds.has(c.id) || (choices.get(c.id) ?? usualInvitees.some((f) => f.id === c.id)));
  const selectedIds = new Set(selectedCandidates.map((c) => c.id));

  const filterUser = (c: FriendUser) => {
    if (!friendSearch) return true;
    const q = friendSearch;
    return foundIn(q, c.name, c.handle);
  };
  const filtered = invitable.filter(filterUser);

  function toggleCandidate(id: string) {
    if (lockedIds.has(id)) return;
    const invite = !selectedIds.has(id);
    setChoices((prev) => new Map(prev).set(id, invite));
  }

  const groupLabel = tripId ? tr('meetups.tripMembers') : tr('meetups.circleMembers');

  function addSlot() {
    if (slots.length >= 5) return;
    setSlots((prev) => [...prev, { date: null, block: null, proposedTime: null }]);
  }

  function removeSlot(i: number) {
    setSlots((prev) => prev.filter((_, idx) => idx !== i));
  }

  function updateSlot(i: number, s: TimeSlot) {
    setSlots((prev) => prev.map((x, idx) => (idx === i ? s : x)));
  }

  function toISODate(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function combineDateTime(date: Date, time: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const h = String(time.getHours()).padStart(2, '0');
    const min = String(time.getMinutes()).padStart(2, '0');
    return `${y}-${m}-${day}T${h}:${min}:00`;
  }

  async function handleCreate() {
    const trimmed = title.trim();
    if (!trimmed) { setError(tr('meetups.pleaseEnterATitle')); return; }

    // Validate: single-date mode — past date check
    if (!proposeMode && approximateDate && approximateDate < TODAY_START) {
      setError(tr('meetups.theSelectedDatePastPleaseChooseFuture'));
      return;
    }

    // Validate: propose mode — need at least one slot with a date
    const validSlots = proposeMode
      ? slots.filter((s) => s.date !== null)
      : [];

    if (proposeMode && validSlots.length === 0) {
      setError(tr('meetups.pickDateLeastOneTimeSlot'));
      return;
    }

    // Validate: propose mode — no past dates
    const pastSlots = validSlots.filter((s) => s.date! < TODAY_START);
    if (pastSlots.length > 0) {
      setError(tr('meetups.slotsPastRemoveUpdateThemFirst', { count: pastSlots.length }));
      return;
    }
    const unread = ageLimitEnabled && numberProblem([tr('meetups.minAge'), lowerLimit(minAgeStr)], [tr('meetups.maxAge'), maxAgeStr]); if (unread) { setError(unread); return; }
    setSaving(true);
    setError(null);

    const minAge = ageLimitEnabled ? parseTypedInteger(lowerLimit(minAgeStr)) ?? undefined : undefined;
    const maxAge = ageLimitEnabled ? parseTypedInteger(maxAgeStr) ?? undefined : undefined;

    const account = currentAccountKey(), res = await createMeetup({
      title: trimmed,
      description:     description.trim() || undefined,
      locationName:    locationName.trim() || undefined,
      approximateDate: (!proposeMode && approximateDate) ? toISODate(approximateDate) : undefined,
      timeBlock:       (!proposeMode && !exactTime && timeBlock) ? timeBlock : undefined,
      startsAt:        (!proposeMode && approximateDate && exactTime)
        ? combineDateTime(approximateDate, exactTime)
        : undefined,
      tripId,
      circleOwnerId,
      visibility:      defaultVisibility,
      inviteeIds:      selectedIds.size > 0 ? [...selectedIds] : undefined,
      ageLimitEnabled: ageLimitEnabled || undefined,
      minAge,
      maxAge,
    });

    if (!open.current && currentAccountKey() !== account) return; // somebody else uses the phone now
    if (!res.ok || !res.data) {
      if (!open.current && res.reason === NO_ANSWER) showAlert(tr('meetups.meetupNotConfirmed'), tr('meetups.youClosedWhileBeingCreatedWeDont', { trimmed }));
      setSaving(false);
      setError(res.reason === NO_ANSWER ? tr('meetups.weDontKnowWhetherCreatedLookUnder') : errorCopy(res.message, tr('meetups.couldNotCreateMeetup')));
      return;
    }

    const meetupId = res.data.id;

    // From here the meetup exists: whatever fails below is told in an alert, this sheet closes, and nothing creates it again.
    const notInvited = notInvitedNotice(res.data, (id) => {
      const person = invitable.find((u) => u.id === id);
      return person && (person.name || (person.handle ? `@${person.handle}` : null));
    });
    let heading = tr('meetups.notEveryoneWasInvited'), told = notInvited ?? '';
    // Post each valid time slot; collect any failures
    if (proposeMode && validSlots.length > 0) {
      const slotResults = await Promise.all(
        validSlots.map((slot) => {
          const pt = slot.proposedTime;
          const proposedTime = pt
            ? `${String(pt.getHours()).padStart(2, '0')}:${String(pt.getMinutes()).padStart(2, '0')}`
            : undefined;
          return addTimeOption(meetupId, {
            proposedDate: toISODate(slot.date!),
            proposedTime,
            timeBlock: proposedTime ? undefined : (slot.block ?? undefined),
          }).catch(() => ({ ok: false, reason: NO_ANSWER }));
        }),
      );
      const those = (unknown: boolean) => clauses(validSlots.filter((_, i) => !slotResults[i].ok && (slotResults[i].reason === NO_ANSWER) === unknown).map(slotText));
      const refused = those(false), unsure = those(true);
      if (refused || unsure) {
        const times = joinSentences(refused && tr('meetups.theseTimesCouldNotSaved', { refused }), unsure && tr('meetups.weDontKnowWhetherTheseTimesWere', { unsure }));
        heading = notInvited ? tr('meetups.notEverythingWasSaved') : refused ? tr('meetups.notEveryTimeSaved') : tr('meetups.checkTheTimes');
        told = tr('meetups.openMeetupCheckTimes', { notInvited: notInvited ?? tr('meetups.yourMeetupWasCreated'), times });
      }
    }
    const closed = !open.current;
    if (closed && currentAccountKey() !== account) return;
    if (closed) showAlert(tr('meetups.theMeetupWasCreated'), tr('meetups.youClosedWhileBeingCreatedButExists', { trimmed, told: told && `${sentenceGap()}${told}` }));
    else if (told) showAlert(heading, told); // one alert, so that a second does not cover the first

    // `saving` stays on: the button must not work again while the screen takes this sheet away.
    onCreated?.(res.data, closed);
    if (!closed) onDismiss();
  }

  const inviteWhom = tripId ? tr('meetups.inviteTripMembers') : circleOwnerId ? tr('meetups.inviteCircleMembers') : tr('meetups.inviteFriends');

  return (
    <KeyboardSafeScrollView style={s.kav}>
      <View style={s.backdrop}>
        <View style={s.sheet}>

          {/* Header */}
          <View style={s.sheetHead}>
            <Text style={s.sheetTitle}>{tr('meetups.newMeetup')}</Text>
            {(tripId || circleOwnerId) && (
              <View style={s.scopeBadge}>
                <Users size={11} color={color.signal} />
                <Text style={s.scopeText}>{tripId ? tr('meetups.trip') : tr('meetups.circle')}</Text>
              </View>
            )}
            <View style={{ flex: 1 }} />
            <Pressable accessibilityRole="button" accessibilityLabel={tr('meetups.closeMeetupCreator')} onPress={onDismiss} hitSlop={8}><X size={20} color={color.ink} /></Pressable>
          </View>

          <FormScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">

            {/* ── Details ── */}
            <Text style={s.label}>{tr('meetups.title')}</Text>
            <TextInput
              style={s.input}
              placeholder={tr('meetups.eGSunsetDrinksRooftopBar')}
              placeholderTextColor={color.faint}
              value={title}
              onChangeText={setTitle}
              maxLength={200}
              autoFocus
            />

            <View style={s.labelRow}>
              <MapPin size={12} color={color.mute} />
              <Text style={s.label}>{tr('meetups.location')}</Text>
            </View>
            <Pressable
              style={[s.input, s.locationRow]}
              onPress={() => setLocationPickerVisible(true)}
            >
              <Text
                style={locationName ? s.locationText : s.locationPlaceholder}
                numberOfLines={1}
              >
                {locationName || tr('meetups.eGMangoSquareCebu')}
              </Text>
              <ChevronRight size={14} color={color.mute} />
            </Pressable>
            <GlobalPlacePicker
              visible={locationPickerVisible}
              title={tr('meetups.meetupLocation')}
              placeholder={tr('meetups.cityVenueOrAddress')}
              allowGPS
              usedFor="meetup_location"
              onSelect={(place) => {
                setLocationName(place.displayName);
                setLocationPickerVisible(false);
              }}
              onClose={() => setLocationPickerVisible(false)}
            />

            <Text style={s.label}>{tr('meetups.descriptionOptional')}</Text>
            <TextInput
              style={[s.input, { minHeight: 60, textAlignVertical: 'top' }]}
              placeholder={tr('meetups.whatsThePlan')}
              placeholderTextColor={color.faint}
              value={description}
              onChangeText={setDescription}
              maxLength={1000}
              multiline
            />

            {/* ── Invite people ── */}
            <View style={s.divider} />
            <Pressable style={s.sectionToggle} onPress={() => setInviteOpen((v) => !v)}>
              <Users size={14} color={color.ink} />
              <Text style={s.sectionToggleText}>{inviteWhom}</Text>
              {selectedIds.size > 0 && (
                <View style={s.countBadge}>
                  <Text style={s.countBadgeText}>{selectedIds.size}</Text>
                </View>
              )}
              <View style={{ flex: 1 }} />
              {inviteOpen
                ? <ChevronUp size={16} color={color.mute} />
                : <ChevronDown size={16} color={color.mute} />}
            </Pressable>

            {inviteOpen && (
              <View style={s.inviteBody}>
                <SelectedChips
                  users={selectedCandidates}
                  lockedIds={lockedIds}
                  onRemove={toggleCandidate}
                />
                {/* ── Usually invite section (pre-selected frequent invitees) ── */}
                {usualInvitees.length > 0 && (
                  <>
                    <View style={s.sectionHeaderRow}>
                      <Text style={s.sectionHeaderText}>{tr('meetups.usuallyInvite')}</Text>
                    </View>
                    <View style={s.candidateList}>
                      {usualInvitees.map((c) => {
                        const selected = selectedIds.has(c.id);
                        const locked   = lockedIds.has(c.id);
                        return (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ selected: Boolean(selected) }}
                            key={c.id}
                            style={[s.candidateRow, (selected || locked) && s.candidateRowActive, locked && s.candidateRowLocked]}
                            onPress={() => !locked && toggleCandidate(c.id)}
                          >
                            <PersonAvatar user={c} />
                            <View style={{ flex: 1 }}>
                              <Text style={s.candidateName} numberOfLines={1}>{c.name || c.handle}</Text>
                              {c.name && c.handle
                                ? <Text style={s.candidateHandle} numberOfLines={1}>@{c.handle}</Text>
                                : null}
                            </View>
                            {locked ? (
                              <View style={s.checkboxLocked}>
                                <Check size={11} color={color.signal} />
                              </View>
                            ) : (
                              <View style={[s.checkbox, selected && s.checkboxActive]}>
                                {selected && <Check size={11} color={color.onInk} />}
                              </View>
                            )}
                          </Pressable>
                        );
                      })}
                    </View>
                  </>
                )}

                {candidatesLoading ? (
                  <ActivityIndicator size="small" color={color.signal} style={{ marginVertical: space.md }} />
                ) : candidatesFailed ? (
                  <>
                    <Text style={s.emptyNote}>
                      {tr('meetups.weCouldntLoadWhoCanInviteCan')}
                    </Text>
                    <Pressable style={s.addSlotBtn} onPress={() => { setCandidates(null); setCandidatesTry((n) => n + 1); }} accessibilityRole="button">
                      <Text style={s.addSlotText}>{tr('common.tryAgain')}</Text>
                    </Pressable>
                  </>
                ) : invitable.length === 0 ? (
                  <Text style={s.emptyNote}>
                    {hasContext
                      ? tr('meetups.noMembersFoundCanStillCreateMeetup')
                      : tr('meetups.noFriendsYetConnectTravelersFirst')}
                  </Text>
                ) : (
                  <>
                    <View style={s.searchRow}>
                      <Search size={14} color={color.mute} />
                      <TextInput
                        style={s.searchInput}
                        placeholder={tr('meetups.search')}
                        placeholderTextColor={color.faint}
                        value={friendSearch}
                        onChangeText={setFriendSearch}
                        autoCapitalize="none"
                      />
                    </View>

                    {/* ── Group members section (trip / circle context) ── */}
                    {hasContext && filtered.length > 0 && (
                      <>
                        <View style={s.sectionHeaderRow}>
                          <Text style={s.sectionHeaderText}>{groupLabel}</Text>
                          <Text style={s.sectionHeaderHint}>{tr('meetups.alwaysInvited')}</Text>
                        </View>
                        <View style={s.candidateList}>
                          {filtered.map((c) => (
                            <View key={c.id} style={[s.candidateRow, s.candidateRowLocked]}>
                              <PersonAvatar user={c} />
                              <View style={{ flex: 1 }}>
                                <Text style={s.candidateName} numberOfLines={1}>{c.name || c.handle}</Text>
                                {c.name && c.handle
                                  ? <Text style={s.candidateHandle} numberOfLines={1}>@{c.handle}</Text>
                                  : null}
                              </View>
                              <View style={s.checkboxLocked}>
                                <Check size={11} color={color.signal} />
                              </View>
                            </View>
                          ))}
                        </View>
                      </>
                    )}

                    {/* ── Friends (no trip or circle) ── */}
                    {!hasContext && filtered.length > 0 && (
                      <View style={s.candidateList}>
                        {filtered.map((c) => {
                          const selected = selectedIds.has(c.id);
                          return (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityState={{ selected: Boolean(selected) }}
                              key={c.id}
                              style={[s.candidateRow, selected && s.candidateRowActive]}
                              onPress={() => toggleCandidate(c.id)}
                            >
                              <PersonAvatar user={c} />
                              <View style={{ flex: 1 }}>
                                <Text style={s.candidateName} numberOfLines={1}>
                                  {c.name || c.handle}
                                </Text>
                                {c.name && c.handle
                                  ? <Text style={s.candidateHandle} numberOfLines={1}>@{c.handle}</Text>
                                  : null}
                              </View>
                              <View style={[s.checkbox, selected && s.checkboxActive]}>
                                {selected && <Check size={11} color={color.onInk} />}
                              </View>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}

                    {/* No results at all for this search */}
                    {friendSearch && filtered.length === 0 && (
                      <Text style={s.emptyNote}>{tr('meetups.noMatchFor', { friendSearch })}</Text>
                    )}
                  </>
                )}
              </View>
            )}

            {/* ── Age limit ── */}
            <View style={s.divider} />
            <Pressable style={s.sectionToggle} onPress={() => setAgeLimitOpen((v) => !v)}>
              <Users size={14} color={color.ink} />
              <Text style={s.sectionToggleText}>{tr('meetups.ageLimit')}</Text>
              {ageLimitEnabled && (
                <View style={s.countBadge}>
                  <Text style={s.countBadgeText}>{tr('common.on')}</Text>
                </View>
              )}
              <View style={{ flex: 1 }} />
              {ageLimitOpen
                ? <ChevronUp size={16} color={color.mute} />
                : <ChevronDown size={16} color={color.mute} />}
            </Pressable>

            {ageLimitOpen && (
              <View style={s.ageLimitBody}>
                <View style={s.ageLimitToggleRow}>
                  <Text style={s.ageLimitLabel}>{tr('meetups.enableAgeRestriction')}</Text>
                  <Pressable
                    accessibilityRole="switch"
                    accessibilityLabel={tr('meetups.enableAgeRestriction')}
                    accessibilityState={{ checked: ageLimitEnabled }}
                    style={[s.toggle, ageLimitEnabled && s.toggleOn]}
                    onPress={() => setAgeLimitEnabled((v) => !v)}
                    hitSlop={8}
                  >
                    <View style={[s.toggleThumb, ageLimitEnabled && s.toggleThumbOn]} />
                  </Pressable>
                </View>
                {ageLimitEnabled && (
                  <View style={s.ageRangeRow}>
                    <View style={s.ageRangeField}>
                      <Text style={s.ageLimitHint}>{tr('meetups.minAge')}</Text>
                      <TextInput
                        style={s.ageInput}
                        value={minAgeStr}
                        onChangeText={setMinAgeStr}
                        placeholder={tr('meetups.eGAge', { age: 18 })}
                        placeholderTextColor={color.faint}
                        keyboardType="number-pad"
                        maxLength={3}
                      />
                    </View>
                    <Text style={s.ageDash}>–</Text>
                    <View style={s.ageRangeField}>
                      <Text style={s.ageLimitHint}>{tr('meetups.maxAge')}</Text>
                      <TextInput
                        style={s.ageInput}
                        value={maxAgeStr}
                        onChangeText={setMaxAgeStr}
                        placeholder={tr('meetups.eGAge', { age: 35 })}
                        placeholderTextColor={color.faint}
                        keyboardType="number-pad"
                        maxLength={3}
                      />
                    </View>
                  </View>
                )}
                {ageLimitEnabled && (
                  <Text style={s.ageLimitHint}>
                    {tr('meetups.leaveFieldBlankNoLowerUpperBound')}
                  </Text>
                )}
              </View>
            )}

            {/* ── Time proposals ── */}
            <View style={s.divider} />
            <View style={s.proposeHeader}>
              <CalendarClock size={14} color={color.ink} />
              <Text style={s.sectionToggleText}>{tr('meetups.proposeTimes')}</Text>
              <View style={{ flex: 1 }} />
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel={tr('meetups.proposeTimes')}
                accessibilityState={{ checked: proposeMode }}
                hitSlop={8}
                style={[s.toggle, proposeMode && s.toggleOn]}
                onPress={() => setProposeMode((v) => !v)}
              >
                <View style={[s.toggleThumb, proposeMode && s.toggleThumbOn]} />
              </Pressable>
            </View>
            <Text style={s.proposeHint}>
              {proposeMode
                ? tr('meetups.inviteesVoteProposedTimesConfirmWinner')
                : tr('meetups.offSetSingleApproximateDateTimeDay')}
            </Text>

            {!proposeMode ? (
              <View style={s.singleDate}>
                <View style={s.labelRow}>
                  <CalendarClock size={12} color={color.mute} />
                  <Text style={s.label}>{tr('meetups.approximateDate')}</Text>
                </View>
                <DatePickerField
                  value={approximateDate}
                  onChange={setApproximateDate}
                  minimumDate={TODAY_START}
                  placeholder={tr('meetups.pickADateOptional')}
                />
                {approximateDate && approximateDate < TODAY_START && (
                  <Text style={s.fieldWarning}>{tr('meetups.thisDatePast')}</Text>
                )}
                <View style={s.timeLabelRow}>
                  <Text style={s.label}>{tr('meetups.exactTime')}</Text>
                  <Text style={s.labelHint}>{tr('meetups.optional')}</Text>
                </View>
                <DatePickerField
                  mode="time"
                  value={exactTime}
                  onChange={(t) => { setExactTime(t); setTimeBlock(null); }}
                  onClear={() => setExactTime(null)}
                  placeholder={tr('meetups.pickATime')}
                />
                <Text style={s.label}>
                  {exactTime ? tr('meetups.timeDayOverriddenExactTimeAbove') : tr('meetups.timeOfDay')}
                </Text>
                <BlockPicker
                  value={exactTime ? null : timeBlock}
                  onChange={(b) => { setTimeBlock(b); setExactTime(null); }}
                />
              </View>
            ) : (
              <View style={{ gap: space.sm }}>
                {slots.map((slot, i) => (
                  <TimeSlotRow
                    key={i}
                    slot={slot}
                    index={i}
                    onChange={(updated) => updateSlot(i, updated)}
                    onRemove={() => removeSlot(i)}
                    canRemove={slots.length > 1}
                  />
                ))}
                {slots.length < 5 && (
                  <Pressable style={s.addSlotBtn} onPress={addSlot}>
                    <Plus size={14} color={color.signal} />
                    <Text style={s.addSlotText}>{tr('meetups.addAnotherTime5', { progress: ltrText(`${slots.length}/5`) })}</Text>
                  </Pressable>
                )}
              </View>
            )}

            {/* ── Error + Submit ── */}
            {error ? <Text style={s.errText}>{error}</Text> : null}

            <Pressable
              style={[s.createBtn, saving && { opacity: 0.6 }]}
              onPress={handleCreate}
              disabled={saving}
            >
              {saving ? <ActivityIndicator size="small" color={color.onInk} /> : null}
              <Text style={s.createBtnText}>
                {saving
                  ? tr('meetups.creating')
                  : selectedIds.size > 0
                  ? tr('meetups.createInvite', { count: selectedIds.size })
                  : tr('meetups.createMeetup')}
              </Text>
            </Pressable>

          </FormScrollView>
        </View>
      </View>
    </KeyboardSafeScrollView>
  );
}

// ── Sub-styles ────────────────────────────────────────────────────────────────

const sub = StyleSheet.create({
  chips:            { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.sm },
  chip:             { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: space.sm, paddingVertical: 5, borderRadius: radius.pill, borderWidth: 1, borderColor: color.signal, backgroundColor: color.paperRaised, maxWidth: 150 },
  chipName:         { ...t.small, color: color.signal, fontWeight: '700', fontSize: 11, flexShrink: 1 },
  chipLocked:       { borderColor: color.haze, backgroundColor: color.paper },
  chipNameLocked:   { color: color.mute },
  blockRow:         { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  blockBtn:         { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper },
  blockBtnSmall:    { paddingHorizontal: space.sm, paddingVertical: 5 },
  blockBtnActive:   { backgroundColor: color.signal, borderColor: color.signal },
  blockBtnText:     { ...t.small, fontWeight: '700', color: color.ink, flexShrink: 1 },
  blockBtnTextActive: { color: color.onInk },
  slotCard:         { backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: space.sm },
  slotCardPast:     { borderColor: '#FCA5A5', backgroundColor: '#FFF5F5' },
  slotHeader:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  slotNum:          { ...t.small, fontWeight: '700', color: color.ink, fontSize: 12 },
  slotPastWarning:  { ...t.small, color: '#DC2626', fontSize: 11, flex: 1, textAlign: 'center' },
  slotTimeRow:      { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  blockRowDimmed:   { opacity: 0.35 },
  slotTimeNote:     { ...t.small, color: color.mute, fontSize: 10, fontStyle: 'italic' },
});

// ── Main styles ───────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  kav:              { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 },
  backdrop:         { flex: 1, justifyContent: 'flex-end' },
  sheet:            { backgroundColor: color.paperRaised, borderTopLeftRadius: 20, borderTopRightRadius: 20, borderWidth: 1, borderColor: color.haze, maxHeight: '92%' },
  sheetHead:        { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  sheetTitle:       { ...t.title, color: color.ink, fontSize: 18, flexShrink: 1 },
  scopeBadge:       { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.pill, borderWidth: 1, borderColor: color.signal },
  scopeText:        { ...t.small, color: color.signal, fontWeight: '700', fontSize: 11 },
  body:             { padding: space.lg, gap: space.md, paddingBottom: space.xxxl },
  labelRow:         { flexDirection: 'row', alignItems: 'center', gap: 4 },
  label:            { ...t.small, fontWeight: '700', color: color.ink, fontSize: 12 },
  timeLabelRow:     { flexDirection: 'row', alignItems: 'center', gap: 4 },
  labelHint:        { ...t.small, color: color.mute, fontSize: 11 },
  input:            { backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.md, paddingVertical: space.sm + 2, ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink },
  locationRow:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  locationText:     { ...t.body, color: color.ink, flex: 1 },
  locationPlaceholder: { ...t.body, color: color.faint, flex: 1 },
  divider:          { height: 1, backgroundColor: color.haze, marginVertical: space.xs },
  sectionToggle:    { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm },
  sectionToggleText:{ ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  countBadge:       { backgroundColor: color.signal, borderRadius: 999, minWidth: 20, height: 20, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  countBadgeText:   { ...t.small, color: color.onInk, fontWeight: '800', fontSize: 11 },
  inviteBody:       { gap: space.sm, marginTop: space.xs },
  searchRow:        { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.md, paddingVertical: space.sm },
  searchInput:      { flex: 1, ...t.body, lineHeight: undefined, minHeight: 22, color: color.ink, padding: 0 },
  candidateList:    { gap: 2 },
  candidateRow:     { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: 'transparent' },
  candidateRowActive: { backgroundColor: '#FFF0ED', borderColor: color.signal },
  candidateName:    { ...t.bodyStrong, color: color.ink, fontWeight: '600', fontSize: 14 },
  candidateHandle:  { ...t.small, color: color.mute, fontSize: 11 },
  checkbox:         { width: icon.s22, height: icon.s22, borderRadius: icon.s22 / 2, borderWidth: 1.5, borderColor: color.haze, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paper },
  checkboxActive:   { backgroundColor: color.signal, borderColor: color.signal },
  checkboxLocked:   { width: icon.s22, height: icon.s22, borderRadius: icon.s22 / 2, borderWidth: 1.5, borderColor: color.signal, alignItems: 'center', justifyContent: 'center', backgroundColor: color.paperRaised },
  candidateRowLocked: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: 'transparent', opacity: 0.85 },
  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4, paddingHorizontal: 2, marginTop: space.sm },
  sectionHeaderText:{ ...t.small, fontWeight: '700', color: color.signal, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5 },
  sectionHeaderHint:{ ...t.small, color: color.mute, fontSize: 10, fontStyle: 'italic' },
  fieldWarning:     { ...t.small, color: '#DC2626', fontSize: 11, marginTop: -space.xs },
  emptyNote:        { ...t.small, color: color.faint, textAlign: 'center', paddingVertical: space.md },
  proposeHeader:    { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm },
  proposeHint:      { ...t.small, color: color.mute, fontSize: 11, marginTop: -space.sm },
  toggle:           { width: 44, height: 26, borderRadius: 13, backgroundColor: color.haze, justifyContent: 'center', paddingHorizontal: 2 },
  toggleOn:         { backgroundColor: color.signal },
  toggleThumb:      { width: icon.s22, height: icon.s22, borderRadius: icon.s22 / 2, backgroundColor: color.paperRaised },
  toggleThumbOn:    { alignSelf: 'flex-end' },
  singleDate:       { gap: space.md },
  addSlotBtn:       { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed', borderColor: color.signal },
  addSlotText:      { ...t.bodyStrong, color: color.signal, fontSize: 13, flexShrink: 1 },
  errText:          { ...t.small, color: '#DC2626', textAlign: 'center' },
  createBtn:        { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: color.signal, borderRadius: radius.md, paddingVertical: space.md },
  createBtnText:    { ...t.bodyStrong, color: color.onInk, flexShrink: 1 },

  ageLimitBody:      { paddingHorizontal: space.sm, paddingBottom: space.sm, gap: space.sm },
  ageLimitToggleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  ageLimitLabel:    { ...t.body, color: color.ink, fontWeight: '600', fontSize: 13 },
  ageLimitHint:     { ...t.small, color: color.mute, fontSize: 11 },
  ageRangeRow:      { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm },
  ageRangeField:    { flex: 1, gap: 4 },
  ageInput:         { ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: 8, backgroundColor: color.paper, textAlign: 'center' },
  ageDash:          { ...t.bodyStrong, color: color.mute, marginBottom: 8 },
});
