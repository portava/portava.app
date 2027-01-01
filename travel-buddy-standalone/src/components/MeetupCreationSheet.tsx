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
import React, { useContext, useState, useEffect, useRef } from 'react'; import { SafeAreaInsetsContext } from 'react-native-safe-area-context'; import { showAlert } from '../lib/showAlert.ts'; import { currentAccountKey } from '../services/observedOwnerSnapshot.ts';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { FormScrollView } from './ui/FormScrollView.tsx';
import { Avatar } from './ui/Avatar.tsx';
import { ShimmerBox } from './ui/ShimmerBox.tsx';
import { X, Users, UserPlus, Check, ChevronDown, ChevronUp, Plus, type LucideIcon } from 'lucide-react-native';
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
import { avatar } from '../theme/tokens.ts'; import { brand, corner } from '../theme/brand.ts';
import { FAULT, PAGE_EDGE, PillButton } from './events/EventKit.tsx'; import { Choice, Choices, FieldGroup, FieldName, FieldNote } from './events/FormKit.tsx'; import { PlaceButton, SwitchLine } from './events/StepKit.tsx';
import { FieldInput, SheetHead, choice, people } from './ui/formKit.tsx'; import { handleUnderName, primaryIdentityText } from '../lib/displayIdentity.ts'; import { errorCopy } from '../lib/errorCopy.ts';
import { webState } from '../lib/spokenOnWeb.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

const BLOCKS: { key: TimeBlock; label: string }[] = [
  { key: 'morning',   label: 'Morning' },
  { key: 'afternoon', label: 'Afternoon' },
  { key: 'evening',   label: 'Evening' },
  { key: 'late',      label: 'Late night' },
];

interface TimeSlot { date: Date | null; block: TimeBlock | null; proposedTime: Date | null; }
const slotText = ({ date, block, proposedTime }: TimeSlot) => [date?.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }), proposedTime ? showClock(toHHmm(proposedTime), 'numeric') : BLOCKS.find((b) => b.key === block)?.label].filter(Boolean).join(', ');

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

/** Somebody who can be invited. Without `onPress` it is a member of the group, who always is. */
function PersonRow({ user, chosen, onPress }: { user: FriendUser; chosen: boolean; onPress?: () => void }) {
  const inside = (
    <>
      <Avatar uri={user.avatarUrl} name={primaryIdentityText(user)} size={avatar.s48} />
      <View style={people.words}>
        <Text style={people.name} numberOfLines={1}>{primaryIdentityText(user)}</Text>
        {handleUnderName(user) ? <Text style={people.more} numberOfLines={1}>{handleUnderName(user)}</Text> : null}
      </View>
      {onPress
        ? <View style={[sub.mark, chosen && sub.markOn]}>{chosen ? <Check size={18} color={brand.ink} strokeWidth={3} /> : null}</View>
        : <Check size={22} color={brand.ink} strokeWidth={2.6} />}
    </>
  );
  if (!onPress) return <View style={people.row}>{inside}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: chosen }} {...webState({ selected: chosen })} onPress={onPress} style={({ pressed }) => [people.row, pressed && choice.pressed]}>
      {inside}
    </Pressable>
  );
}

function SelectedChips({
  users, lockedIds, onRemove,
}: { users: FriendUser[]; lockedIds: Set<string>; onRemove: (id: string) => void }) {
  if (users.length === 0) return null;
  return (
    <View style={sub.chips}>
      {users.map((u) => (
        <View key={u.id} style={sub.chip}>
          <Avatar uri={u.avatarUrl} name={primaryIdentityText(u)} size={avatar.s34} />
          <Text style={sub.chipName} numberOfLines={1}>{primaryIdentityText(u)}</Text>
          {lockedIds.has(u.id) ? (
            <View style={sub.chipEnd}><Check size={18} color={brand.paper} strokeWidth={2.6} /></View>
          ) : (
            <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${primaryIdentityText(u)} from invitees`} onPress={() => onRemove(u.id)} style={({ pressed }) => [sub.chipEnd, pressed && choice.pressed]}>
              <X size={18} color={brand.paper} strokeWidth={2.4} />
            </Pressable>
          )}
        </View>
      ))}
    </View>
  );
}

function BlockPicker({ value, onChange }: { value: TimeBlock | null; onChange: (b: TimeBlock | null) => void }) {
  return (
    <Choices>
      {BLOCKS.map((b) => {
        const active = value === b.key;
        return <Choice key={b.key} label={b.label} chosen={active} icon={active ? Check : undefined} onPress={() => onChange(active ? null : b.key)} />;
      })}
    </Choices>
  );
}

/** A part of the form that most people leave closed. `badge` says what is set inside it. */
function Fold({ icon: Icon, title, badge, open, onPress }: { icon: LucideIcon; title: string; badge: string | number | null; open: boolean; onPress: () => void }) {
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} {...webState({ expanded: open })} style={({ pressed }) => [sub.fold, pressed && choice.pressed]} onPress={onPress}>
      <Icon size={25} color={brand.ink} strokeWidth={2.2} />
      <Text style={sub.foldTitle}>{title}</Text>
      {badge !== null ? <View style={sub.badge}><Text style={sub.badgeText}>{badge}</Text></View> : null}
      <Chevron size={22} color={brand.ink} strokeWidth={2.3} />
    </Pressable>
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
    <View style={[sub.slot, isPast && sub.slotPast]}>
      <View style={sub.slotHead}>
        <Text style={sub.slotNum}>Slot {index + 1}</Text>
        {canRemove && (
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove time slot ${index + 1}`} onPress={onRemove} style={({ pressed }) => [sub.slotRemove, pressed && choice.pressed]}>
            <X size={20} color={brand.ink} strokeWidth={2.4} />
          </Pressable>
        )}
      </View>
      <DatePickerField
        value={slot.date} label={`Slot ${index + 1} date`}
        onChange={(d) => onChange({ ...slot, date: d })}
        minimumDate={TODAY_START}
        placeholder="Pick a date"
      />
      {isPast && <FieldNote fault>Date is in the past</FieldNote>}
      <DatePickerField
        mode="time"
        value={slot.proposedTime} label={`Slot ${index + 1} time`}
        onChange={(t) => onChange({ ...slot, proposedTime: t, block: null })}
        onClear={() => onChange({ ...slot, proposedTime: null })}
        placeholder="Pick a time (optional)"
      />
      <View style={slot.proposedTime ? sub.dimmed : undefined}>
        <BlockPicker
          value={slot.proposedTime ? null : slot.block}
          onChange={(b) => { if (!slot.proposedTime) onChange({ ...slot, block: b }); }}
        />
      </View>
      {slot.proposedTime && <FieldNote>The part of the day is not used, because an exact time is set above.</FieldNote>}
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
    const q = friendSearch.toLowerCase();
    return (c.name?.toLowerCase().includes(q) || c.handle?.toLowerCase().includes(q)) ?? false;
  };
  const filtered = invitable.filter(filterUser);

  function toggleCandidate(id: string) {
    if (lockedIds.has(id)) return;
    const invite = !selectedIds.has(id);
    setChoices((prev) => new Map(prev).set(id, invite));
  }

  const groupLabel = tripId ? 'Trip members' : 'Circle members';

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
    if (!trimmed) { setError('Please enter a title'); return; }

    // Validate: single-date mode — past date check
    if (!proposeMode && approximateDate && approximateDate < TODAY_START) {
      setError('The selected date is in the past. Please choose a future date.');
      return;
    }

    // Validate: propose mode — need at least one slot with a date
    const validSlots = proposeMode
      ? slots.filter((s) => s.date !== null)
      : [];

    if (proposeMode && validSlots.length === 0) {
      setError('Pick a date for at least one time slot.');
      return;
    }

    // Validate: propose mode — no past dates
    const pastSlots = validSlots.filter((s) => s.date! < TODAY_START);
    if (pastSlots.length > 0) {
      setError(`${pastSlots.length} slot${pastSlots.length > 1 ? 's are' : ' is'} in the past. Remove or update them first.`);
      return;
    }

    setSaving(true);
    setError(null);

    const minAge = ageLimitEnabled && minAgeStr ? parseInt(minAgeStr) : undefined;
    const maxAge = ageLimitEnabled && maxAgeStr ? parseInt(maxAgeStr) : undefined;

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
      if (!open.current && res.reason === NO_ANSWER) showAlert('Meetup not confirmed', `You closed this while it was being created, and we don\u2019t know whether \u201c${trimmed}\u201d was created. Look under Meetups.`);
      setSaving(false);
      setError(res.reason === NO_ANSWER ? 'We don\u2019t know whether it was created. Look under Meetups before you try again.' : errorCopy(res.message, 'Could not create meetup'));
      return;
    }

    const meetupId = res.data.id;

    // From here the meetup exists: whatever fails below is told in an alert, this sheet closes, and nothing creates it again.
    const notInvited = notInvitedNotice(res.data, (id) => {
      const person = invitable.find((u) => u.id === id);
      return person && (person.name || (person.handle ? `@${person.handle}` : null));
    });
    let heading = 'Not everyone was invited', told = notInvited ?? '';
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
      const those = (unknown: boolean) => validSlots.filter((_, i) => !slotResults[i].ok && (slotResults[i].reason === NO_ANSWER) === unknown).map(slotText).join('; ');
      const refused = those(false), unsure = those(true);
      if (refused || unsure) {
        const times = [refused && `These times could not be saved: ${refused}.`, unsure && `We don\u2019t know whether these times were saved: ${unsure}.`].filter(Boolean).join(' ');
        heading = notInvited ? 'Not everything was saved' : refused ? 'Not every time was saved' : 'Check the times';
        told = `${notInvited ?? 'Your meetup was created.'} ${times} Open the meetup to check its times.`;
      }
    }
    const closed = !open.current;
    if (closed && currentAccountKey() !== account) return;
    if (closed) showAlert('The meetup was created', `You closed this while \u201c${trimmed}\u201d was being created, but it exists now. You find it under Meetups and can cancel it there.${told && ` ${told}`}`);
    else if (told) showAlert(heading, told); // one alert, so that a second does not cover the first

    // `saving` stays on: the button must not work again while the screen takes this sheet away.
    onCreated?.(res.data, closed);
    if (!closed) onDismiss();
  }

  const bottom = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const inviteLabel = tripId ? 'Trip members' : circleOwnerId ? 'Circle members' : 'Friends';

  const createWords = saving ? 'Creating…' : selectedIds.size > 0 ? `Create & Invite ${selectedIds.size}` : 'Create Meetup';

  return (
    <KeyboardSafeScrollView style={s.kav}>
      <View style={s.backdrop}>
        <View style={[s.sheet, { paddingBottom: bottom }]}>

          <SheetHead title="New Meetup" onClose={onDismiss} closeLabel="Close meetup creator" />

          <FormScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
            {(tripId || circleOwnerId) && (
              <View style={s.scope}>
                <Users size={18} color={brand.ink} strokeWidth={2.3} />
                <Text style={s.scopeText}>{tripId ? 'Trip' : 'Circle'}</Text>
              </View>
            )}

            {/* ── Details ── */}
            <FieldGroup>
              <FieldName>Title *</FieldName>
              <FieldInput
                style={[s.titleInput, !title && s.titleAsk]} wrong={error === 'Please enter a title' && !title.trim()}
                placeholder="e.g. Sunset drinks at a rooftop bar" accessibilityLabel="Title"
                value={title}
                onChangeText={setTitle}
                maxLength={200}
                autoFocus
              />
            </FieldGroup>

            <FieldGroup>
              <FieldName>Location</FieldName>
              <PlaceButton name={locationName} city={locationName} empty="e.g. Mango Square, Cebu" onPress={() => setLocationPickerVisible(true)} />
            </FieldGroup>
            <GlobalPlacePicker
              visible={locationPickerVisible}
              title="Meetup location"
              placeholder="City, venue or address…"
              allowGPS
              usedFor="meetup_location"
              onSelect={(place) => {
                setLocationName(place.displayName);
                setLocationPickerVisible(false);
              }}
              onClose={() => setLocationPickerVisible(false)}
            />
            <FieldGroup>
              <FieldName>Description (optional)</FieldName>
              <FieldInput
                placeholder="What's the plan?" accessibilityLabel="Description (optional)"
                value={description}
                onChangeText={setDescription}
                maxLength={1000}
                multiline
              />
            </FieldGroup>

            {/* ── Time proposals ── */}
            <View style={s.when}>
              <SwitchLine
                title="Propose times" value={proposeMode} onToggle={() => setProposeMode((v) => !v)}
                note={proposeMode
                  ? 'Invitees vote on your proposed times. You confirm the winner.'
                  : 'Off. Set a single approximate date and time of day.'}
              />

              {!proposeMode ? (
                <>
                  <FieldGroup>
                    <FieldName>Approximate date</FieldName>
                    <DatePickerField
                      value={approximateDate} label="Approximate date"
                      onChange={setApproximateDate}
                      minimumDate={TODAY_START}
                      placeholder="Pick a date (optional)"
                    />
                    {approximateDate && approximateDate < TODAY_START && (
                      <FieldNote fault>This date is in the past</FieldNote>
                    )}
                  </FieldGroup>
                  <FieldGroup>
                    <FieldName>Exact time (optional)</FieldName>
                    <DatePickerField
                      mode="time"
                      value={exactTime} label="Exact time"
                      onChange={(t) => { setExactTime(t); setTimeBlock(null); }}
                      onClear={() => setExactTime(null)}
                      placeholder="Pick a time"
                    />
                  </FieldGroup>
                  <FieldGroup>
                    <FieldName>Time of day</FieldName>
                    {exactTime ? <FieldNote>Overridden by the exact time above.</FieldNote> : null}
                    <BlockPicker
                      value={exactTime ? null : timeBlock}
                      onChange={(b) => { setTimeBlock(b); setExactTime(null); }}
                    />
                  </FieldGroup>
                </>
              ) : (
                <>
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
                  {slots.length < 5 && <PillButton tone="soft" icon={Plus} label={`Add another time (${slots.length}/5)`} onPress={addSlot} />}
                </>
              )}
            </View>

            {/* ── Invite people ── */}
            <View style={s.part}>
              <Fold icon={UserPlus} title={`Invite ${inviteLabel}`} badge={selectedIds.size > 0 ? selectedIds.size : null} open={inviteOpen} onPress={() => setInviteOpen((v) => !v)} />

              {inviteOpen && (
                <>
                  <SelectedChips
                    users={selectedCandidates}
                    lockedIds={lockedIds}
                    onRemove={toggleCandidate}
                  />
                  {/* ── Usually invite section (pre-selected frequent invitees) ── */}
                  {usualInvitees.length > 0 && (
                    <View>
                      <Text accessibilityRole="header" style={people.section}>Usually invite</Text>
                      {usualInvitees.map((c) => (
                        <PersonRow key={c.id} user={c} chosen={selectedIds.has(c.id)} onPress={lockedIds.has(c.id) ? undefined : () => toggleCandidate(c.id)} />
                      ))}
                    </View>
                  )}

                  {candidatesLoading ? (
                    <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading people">
                      {[0, 1, 2].map((at) => (
                        <View key={at} style={people.row}>
                          <ShimmerBox width={avatar.s48} height={avatar.s48} borderRadius={avatar.s48 / 2} />
                          <ShimmerBox width="52%" height={18} borderRadius={8} />
                        </View>
                      ))}
                    </View>
                  ) : candidatesFailed ? (
                    <View style={s.state}>
                      <Text style={s.quiet}>
                        We couldn't load who you can invite. You can still create the meetup.
                      </Text>
                      <PillButton small tone="ink" label="Try again" onPress={() => { setCandidates(null); setCandidatesTry((n) => n + 1); }} />
                    </View>
                  ) : invitable.length === 0 ? (
                    <Text style={s.quiet}>
                      {hasContext
                        ? 'No members found. You can still create the meetup.'
                        : 'No friends yet. Connect with travelers first.'}
                    </Text>
                  ) : (
                    <>
                      <FieldInput
                        placeholder="Search…" accessibilityLabel="Search people"
                        value={friendSearch}
                        onChangeText={setFriendSearch}
                        autoCapitalize="none"
                      />

                      {/* ── Group members section (trip / circle context) ── */}
                      {hasContext && filtered.length > 0 && (
                        <View>
                          <Text accessibilityRole="header" style={people.section}>{groupLabel}</Text>
                          <Text style={people.more}>Always invited</Text>
                          {filtered.map((c) => <PersonRow key={c.id} user={c} chosen />)}
                        </View>
                      )}

                      {/* ── Friends (no trip or circle) ── */}
                      {!hasContext && filtered.length > 0 && (
                        <View>
                          {filtered.map((c) => <PersonRow key={c.id} user={c} chosen={selectedIds.has(c.id)} onPress={() => toggleCandidate(c.id)} />)}
                        </View>
                      )}

                      {/* No results at all for this search */}
                      {friendSearch && filtered.length === 0 && (
                        <Text style={s.quiet}>No match for "{friendSearch}"</Text>
                      )}
                    </>
                  )}
                </>
              )}
            </View>

            {/* ── Age limit ── */}
            <View style={s.part}>
              <Fold icon={Users} title="Age Limit" badge={ageLimitEnabled ? 'On' : null} open={ageLimitOpen} onPress={() => setAgeLimitOpen((v) => !v)} />

              {ageLimitOpen && (
                <>
                  <SwitchLine title="Enable age restriction" value={ageLimitEnabled} onToggle={() => setAgeLimitEnabled((v) => !v)} />
                  {ageLimitEnabled && (
                    <>
                      <View style={s.pair}>
                        <FieldGroup half>
                          <FieldName>Min age</FieldName>
                          <FieldInput
                            value={minAgeStr}
                            onChangeText={setMinAgeStr}
                            placeholder="e.g. 18" accessibilityLabel="Min age"
                            keyboardType="number-pad"
                            maxLength={3}
                          />
                        </FieldGroup>
                        <FieldGroup half>
                          <FieldName>Max age</FieldName>
                          <FieldInput
                            value={maxAgeStr}
                            onChangeText={setMaxAgeStr}
                            placeholder="e.g. 35" accessibilityLabel="Max age"
                            keyboardType="number-pad"
                            maxLength={3}
                          />
                        </FieldGroup>
                      </View>
                      <FieldNote>
                        Leave a field blank for no lower / upper bound. Attendees who don't meet the age requirement will be blocked from joining.
                      </FieldNote>
                    </>
                  )}
                </>
              )}
            </View>
          </FormScrollView>

          {/* What went wrong stays beside the button, wherever the form is scrolled to. */}
          <View style={s.foot}>
            {error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.errText}>{error}</Text> : null}
            <PillButton label={createWords} accessibilityLabel={createWords} accessibilityState={{ busy: saving }} onPress={handleCreate} disabled={saving} />
          </View>
        </View>
      </View>
    </KeyboardSafeScrollView>
  );
}

// ── Sub-styles ────────────────────────────────────────────────────────────────

const sub = StyleSheet.create({
  chips:      { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip:       { flexDirection: 'row', alignItems: 'center', gap: 9, maxWidth: '100%', minHeight: 48, borderRadius: 24, backgroundColor: brand.ink, paddingLeft: 7 },
  chipName:   { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  chipEnd:    { width: 44, height: 48, alignItems: 'center', justifyContent: 'center' },
  mark:       { width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2, borderWidth: 2, borderColor: '#8A8A92', alignItems: 'center', justifyContent: 'center' },
  markOn:     { backgroundColor: brand.orange, borderColor: brand.orange },
  fold:       { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 72, borderRadius: corner.tile, backgroundColor: brand.soft, paddingHorizontal: 20, paddingVertical: 14 },
  foldTitle:  { flex: 1, fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  badge:      { minWidth: 32, minHeight: 32, borderRadius: 16, backgroundColor: brand.ink, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center' },
  badgeText:  { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.2, color: brand.paper, fontVariant: ['tabular-nums'] },
  slot:       { gap: 12, paddingTop: 16, borderTopWidth: 2, borderTopColor: brand.ink },
  slotPast:   { borderTopColor: FAULT },
  slotHead:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  slotNum:    { fontSize: 23, lineHeight: 28, fontWeight: '800', letterSpacing: -0.8, color: brand.ink, fontVariant: ['tabular-nums'] },
  slotRemove: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  dimmed:     { opacity: 0.4 },
});

// ── Main styles ───────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  kav:        { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 100 },
  backdrop:   { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)', justifyContent: 'flex-end' },
  sheet:      { width: '100%', maxWidth: 620, alignSelf: 'center', backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingTop: 20, maxHeight: '92%' },
  body:       { paddingHorizontal: PAGE_EDGE, paddingTop: 14, paddingBottom: 32, gap: 28 },
  scope:      { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, borderRadius: 19, backgroundColor: brand.tint, paddingHorizontal: 15, paddingVertical: 9 },
  scopeText:  { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },
  titleInput: { minHeight: 64, fontSize: 21, fontWeight: '700', letterSpacing: -0.6 },
  titleAsk:   { fontSize: 17, fontWeight: '600', letterSpacing: -0.35 },
  when:       { gap: 22 },
  part:       { gap: 16 },
  pair:       { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  state:      { gap: 12, alignItems: 'flex-start' },
  quiet:      { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  foot:       { gap: 10, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 14 },
  errText:    { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: FAULT, paddingHorizontal: PAGE_EDGE - 16 },
});
