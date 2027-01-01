/**
 * The card of a meetup in a chat, drawn the same way by the direct chat
 * (app/messages/[id].tsx) and the trip chat (GroupChatScreen.tsx).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View, type AppStateStatus } from 'react-native';
import { router } from 'expo-router';
import { CalendarCheck, CalendarClock, CalendarX, Check, Clock, HelpCircle, MapPin, X, type LucideIcon } from 'lucide-react-native';
import { Avatar } from './ui/Avatar.tsx';
import { MessageTicket, useTicketInk } from '../features/telegraph/ui/MessageTicket.tsx';
import { pressedLook, say } from '../features/telegraph/ui/look.ts';
import { useSession } from '../context/SessionContext.tsx';
import { useTelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts';
import { showClock, showMeetupDay, showMeetupTime } from '../lib/meetupTime.ts';
import { getMeetup, rsvpMeetup } from '../services/meetups.ts'; import { ageRefusalPresentation } from '../lib/ageRefusal.ts'; import { showAlert } from '../lib/showAlert.ts';
import type { AttendeePreview, MeetupCounts, MeetupCreator, MeetupTimeOption, RsvpStatus } from '../services/meetups.ts';
import type { Message } from '../services/messaging.ts';
import { avatar } from '../theme/tokens.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { knownIdentityText } from '../lib/identityLine.ts';
import { webState } from '../lib/spokenOnWeb.ts';

/** "YYYY-MM-DD" or full ISO → "Fri Jun 27" */
function fmtDate(isoDate: string): string {
  const d = new Date(isoDate.length === 10 ? isoDate + 'T12:00:00' : isoDate);
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

/** A meetup's stored start → "Fri Jun 27 · 7:00 PM", the hour that was chosen whatever the phone's zone (lib/meetupTime.ts) */
function fmtDateTime(iso: string): string {
  const datePart = showMeetupDay(iso);
  if (!datePart) return ''; // not a date: no time row, rather than "Invalid Date"
  const timePart = showMeetupTime(iso, 'numeric');
  return `${datePart} · ${timePart}`;
}

const BLOCK_SHORT: Record<string, string> = {
  morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', late: 'Late night',
};

/** Format a single time-poll slot as "Fri Jun 27 · 7:00 PM" (exact) or "Fri Jun 27 · Evening" (block) */
function fmtTimeOption(opt: MeetupTimeOption): string {
  const datePart = fmtDate(opt.proposedDate);
  if (opt.proposedTime) {
    // As proposed, whatever the phone's clocks do today: on the day they go
    // forward, an hour set on today's date would be shown one hour later.
    // (lib/meetupTime.ts)
    const timePart = showClock(opt.proposedTime, 'numeric');
    return `${datePart} · ${timePart}`;
  }
  if (opt.timeBlock) {
    return `${datePart} · ${BLOCK_SHORT[opt.timeBlock] ?? opt.timeBlock}`;
  }
  return datePart;
}

interface MeetupCardPayload {
  type: 'meetup_card' | 'meetup_confirmed';
  meetupId: string;
  title: string;
  locationName?: string;
  timeBlock?: string;
  approximateDate?: string;
  plannedByName?: string;
  isConfirmed?: boolean;
  /** The server said so with the message; the meetup itself, once read, says it too. */
  isCancelled?: boolean;
  confirmedTime?: string;
  creatorName?: string;
}

/** The meetup a message carries, or null when it is drawn another way. */
export function parseMeetupCard(
  body: string,
  msg?: Pick<Message, 'msgType' | 'subtype' | 'card'>,
): MeetupCardPayload | null {
  // The body of a cancelled one is a sentence, for apps that cannot tell; the card comes beside it. The notice of the cancellation stays that sentence.
  const card = msg?.card;
  if (card?.state === 'live' && card.kind === 'meetup_card' && card.status === 'cancelled') {
    if (msg?.subtype === 'meetup_cancelled') return null;
    const isConfirmed = msg?.subtype === 'meetup_confirmed';
    return { type: isConfirmed ? 'meetup_confirmed' : 'meetup_card', meetupId: card.objectId, title: card.projection.title, isConfirmed, isCancelled: true };
  }
  if (!body.startsWith('{')) return null;
  try {
    const obj = JSON.parse(body);
    // Confirmation system message: subtype = 'meetup_confirmed'
    if (msg?.msgType === 'system' && msg?.subtype === 'meetup_confirmed') {
      if (obj.meetupId && obj.title) {
        return {
          type: 'meetup_confirmed',
          meetupId: obj.meetupId,
          title: obj.title,
          locationName: obj.locationName,
          creatorName: obj.creatorName,
          confirmedTime: obj.startsAt,
          isConfirmed: true,
        };
      }
      return null;
    }
    // Primary: structured system message with meetup subtype (creation card)
    if (msg?.msgType === 'system' && msg?.subtype === 'meetup') {
      if (obj.meetupId && obj.title) return { type: 'meetup_card', ...obj } as MeetupCardPayload;
      return null;
    }
    // Legacy fallback: JSON body with explicit type field
    if (obj.type === 'meetup_card' && obj.meetupId && obj.title) return obj as MeetupCardPayload;
  } catch { /* ignore */ }
  return null;
}

type RsvpAction = 'going' | 'maybe' | 'declined';

const RSVP_BTNS: { key: RsvpAction; label: string; Icon: LucideIcon }[] = [
  { key: 'going',    label: 'Going', Icon: Check },
  { key: 'maybe',   label: 'Maybe', Icon: HelpCircle },
  { key: 'declined', label: "Can't", Icon: X },
];

function CreatorAvatar({ creator }: { creator: MeetupCreator | null }) {
  return <Avatar uri={creator?.avatarUrl} name={knownIdentityText(creator)} size={avatar.s28} />;
}

const AVATAR_SIZE = avatar.s30;
const AVATAR_OVERLAP = 8;

function AttendeeAvatar({ attendee, ground }: { attendee: AttendeePreview; ground: string }) {
  const onPress = () => {
    if (attendee.handle) router.push(`/u/${attendee.handle}` as any);
  };
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={{ top: 7, bottom: 7 }}>
      <Avatar uri={attendee.avatarUrl} name={knownIdentityText(attendee)} size={AVATAR_SIZE} style={[as.avatarRing, { borderColor: ground }]} />
    </Pressable>
  );
}

function AvatarStack({ attendees, totalGoing, mine }: { attendees: AttendeePreview[]; totalGoing: number; mine: boolean }) {
  const ink = useTicketInk(mine);
  if (attendees.length === 0) return null;
  const overflow = totalGoing - attendees.length;
  return (
    <View style={as.row}>
      {attendees.map((a, i) => (
        <View key={a.id} style={[as.avatarSlot, { marginLeft: i === 0 ? 0 : -AVATAR_OVERLAP }]}>
          <AttendeeAvatar attendee={a} ground={ink.ground} />
        </View>
      ))}
      {overflow > 0 && (
        <View style={[as.overflowBadge, { marginLeft: -AVATAR_OVERLAP, backgroundColor: ink.words, borderColor: ink.ground }]}>
          <Text style={[as.overflowText, { color: ink.ground }]}>+{overflow}</Text>
        </View>
      )}
      <Text style={[as.goingLabel, { color: ink.quiet }]}>going</Text>
    </View>
  );
}

const as = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', marginTop: 6 },
  avatarSlot: { zIndex: 1 },
  // Sizing/shape come from <Avatar size>; this is the overlap ring only.
  avatarRing: { borderWidth: 2 },
  overflowBadge: { width: AVATAR_SIZE, height: AVATAR_SIZE, borderRadius: AVATAR_SIZE / 2, borderWidth: 2, alignItems: 'center', justifyContent: 'center', zIndex: 1 },
  overflowText: { ...say.tiny, fontSize: 11, fontWeight: '800', fontVariant: ['tabular-nums'] },
  goingLabel: { ...say.small, marginLeft: 7 },
});

export function MeetupCard({ payload, mine }: { payload: MeetupCardPayload; mine: boolean }) {
  const palette = useTelegraphPalette(); const ink = useTicketInk(mine);
  const { isAuthed } = useSession();
  const [counts, setCounts] = useState<MeetupCounts | null>(null);
  const [myRsvp, setMyRsvp] = useState<RsvpStatus | null>(null);
  const [rsvping, setRsvping] = useState<RsvpAction | null>(null);
  const rsvpingLockRef = useRef(false);
  const [readCancelled, setReadCancelled] = useState(false); const isCancelled = readCancelled || payload.isCancelled === true;
  // undefined = still loading; null = loaded but creator not found
  const [creator, setCreator] = useState<MeetupCreator | null | undefined>(undefined);
  // Live meetup fields used to enrich card display beyond what's in the stored payload
  const [fetchedStartsAt, setFetchedStartsAt] = useState<string | null>(null);
  const [fetchedApproxDate, setFetchedApproxDate] = useState<string | null>(null); const [fetchedLive, setFetchedLive] = useState<{ title: string; locationName: string | null; timeBlock: string | null } | null>(null); // census-telegraph T448: the meetup as it is NOW, read through its own authorized route
  const [fetchedTimeOptions, setFetchedTimeOptions] = useState<MeetupTimeOption[]>([]);
  const [goingAttendees, setGoingAttendees] = useState<AttendeePreview[]>([]);
  const [totalGoing, setTotalGoing] = useState(0);

  const appStateRef = useRef<AppStateStatus>(AppState.currentState);

  const refreshMeetup = useCallback(() => {
    if (appStateRef.current !== 'active') return;
    getMeetup(payload.meetupId).then((res) => {
      if (res.ok && res.data) {
        setCounts(res.data.counts);
        setMyRsvp(res.data.myRsvp ?? null);
        setReadCancelled(res.data.status === 'cancelled');
        setCreator(res.data.creator ?? null);
        setFetchedStartsAt(res.data.startsAt ?? null); setFetchedLive({ title: res.data.title, locationName: res.data.locationName ?? null, timeBlock: res.data.timeBlock ?? null });
        setFetchedApproxDate(res.data.approximateDate ?? null);
        setFetchedTimeOptions(res.data.timeOptions ?? []);
        setGoingAttendees(res.data.goingAttendees ?? []);
        setTotalGoing(res.data.totalGoing ?? 0);
      }
    });
  }, [payload.meetupId]);

  useEffect(() => {
    // Initial load — always fetch regardless of AppState
    getMeetup(payload.meetupId).then((res) => {
      if (res.ok && res.data) {
        setCounts(res.data.counts);
        setMyRsvp(res.data.myRsvp ?? null);
        setReadCancelled(res.data.status === 'cancelled');
        setCreator(res.data.creator ?? null);
        setFetchedStartsAt(res.data.startsAt ?? null); setFetchedLive({ title: res.data.title, locationName: res.data.locationName ?? null, timeBlock: res.data.timeBlock ?? null });
        setFetchedApproxDate(res.data.approximateDate ?? null);
        setFetchedTimeOptions(res.data.timeOptions ?? []);
        setGoingAttendees(res.data.goingAttendees ?? []);
        setTotalGoing(res.data.totalGoing ?? 0);
      }
    });
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      appStateRef.current = next;
    });
    const interval = setInterval(refreshMeetup, 30_000);
    return () => {
      sub.remove();
      clearInterval(interval);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload.meetupId, refreshMeetup]);

  async function handleRsvp(status: RsvpAction) {
    if (rsvpingLockRef.current) return;
    rsvpingLockRef.current = true;
    const prev = myRsvp;
    const prevCounts = counts;
    // Optimistic update
    setMyRsvp(status);
    if (counts) {
      const next = { ...counts };
      if (prev === 'going') next.going = Math.max(0, next.going - 1);
      else if (prev === 'maybe') next.maybe = Math.max(0, next.maybe - 1);
      else if (prev === 'declined') next.declined = Math.max(0, next.declined - 1);
      else next.pending = Math.max(0, next.pending - 1);
      if (status === 'going') next.going++;
      else if (status === 'maybe') next.maybe++;
      else if (status === 'declined') next.declined++;
      setCounts(next);
    }
    setRsvping(status);
    try {
      const res = await rsvpMeetup(payload.meetupId, status);
      if (res.ok && res.data) {
        setMyRsvp(res.data.status);
        setCounts(res.data.counts);
        // Re-fetch full meetup to update going attendees after RSVP change
        refreshMeetup();
      } else {
        setMyRsvp(prev);
        setCounts(prevCounts);
        const age = ageRefusalPresentation(res.reason, res.message, 'meetup'); const act = age?.action;
        if (!age) showAlert('There was a problem', errorCopy(res.message, 'Could not RSVP'));
        else showAlert(age.title, age.body, act ? [{ text: 'Not now', style: 'cancel' }, { text: act.label, onPress: () => router.push(act.route as never) }] : undefined);
      }
    } finally {
      rsvpingLockRef.current = false;
      setRsvping(null);
    }
  }

  const wasConfirmed = payload.isConfirmed ?? false; const isConfirmed = wasConfirmed && !isCancelled; // a cancelled meetup is neither confirmed nor voted on (CB148)
  // Fallback chain for the date/time row:
  //   confirmed  → the meetup as read: its start, else its day; until it was read, the message's confirmedTime
  //   unconfirmed → fetchedStartsAt → earliest time-poll slot (with exact time if proposedTime set)
  //               → the day and time of day of the meetup as read; until it was read, the message's → null
  const [approxDateStr, timeBlock] = fetchedLive ? [fetchedApproxDate, fetchedLive.timeBlock] : [payload.approximateDate, payload.timeBlock];
  const dateOnlyFallback = approxDateStr ? fmtDate(approxDateStr) : null;

  let pendingWhen: string | null = null;
  if (fetchedStartsAt) {
    pendingWhen = fmtDateTime(fetchedStartsAt);
  } else if (fetchedTimeOptions.length > 0) {
    const sorted = [...fetchedTimeOptions].sort((a, b) =>
      (a.proposedDate + (a.proposedTime ?? '')).localeCompare(b.proposedDate + (b.proposedTime ?? ''))
    );
    const firstLabel = fmtTimeOption(sorted[0]);
    pendingWhen = sorted.length > 1 ? `${firstLabel} +${sorted.length - 1} more` : firstLabel;
  } else if (approxDateStr) {
    pendingWhen = `${fmtDate(approxDateStr)}${timeBlock ? ` · ${BLOCK_SHORT[timeBlock] ?? timeBlock}` : ''}`;
  }

  const when = wasConfirmed
    ? (fetchedLive
        ? (fetchedStartsAt ? fmtDateTime(fetchedStartsAt) : fetchedApproxDate ? fmtDate(fetchedApproxDate) : null)
        : payload.confirmedTime
          ? fmtDateTime(payload.confirmedTime)
          : dateOnlyFallback)
    : pendingWhen;
  const showRsvpButtons = isAuthed && !isCancelled;
  const openMeetup = () => router.push(`/meetup/${payload.meetupId}` as any);

  const place = fetchedLive ? fetchedLive.locationName : payload.locationName;
  const WhenIcon = isConfirmed ? CalendarCheck : Clock;

  return (
    <Pressable accessible={false} onPress={openMeetup}>
      <MessageTicket mine={mine}
        // What the whole card does, under the tear line; the answers are above it, so that they are seen first.
        foot={isConfirmed ? 'View details' : 'View meetup'}
      >
        <View style={mc.row}>
          {isConfirmed
            ? <CalendarCheck size={15} strokeWidth={2.3} color={ink.quiet} />
            : isCancelled ? <CalendarX size={15} strokeWidth={2.3} color={mine ? ink.words : palette.attentionText} /> : <CalendarClock size={15} strokeWidth={2.3} color={ink.quiet} />}
          <Text style={[mc.kind, { color: isCancelled ? (mine ? ink.words : palette.attentionText) : ink.quiet }]}>
            {isCancelled ? 'Cancelled' : isConfirmed ? 'Confirmed' : 'Meetup'}
          </Text>
          {!isConfirmed && !isCancelled && (
            <View style={[mc.pendingBadge, { backgroundColor: ink.fill }]}>
              <Text style={[mc.pendingBadgeText, { color: ink.words }]}>Voting in progress</Text>
            </View>
          )}
        </View>

        <Pressable accessibilityRole="button" accessibilityLabel={isCancelled ? `Cancelled: ${fetchedLive?.title ?? payload.title}` : undefined} onPress={openMeetup}>
          <Text style={[mc.title, { color: ink.words }]} numberOfLines={3}>{fetchedLive?.title ?? payload.title}</Text>
        </Pressable>
        {when ? (
          <View style={mc.metaRow}>
            <WhenIcon size={16} strokeWidth={2.2} color={ink.quiet} style={mc.metaIcon} />
            <Text style={[mc.meta, { color: ink.words }]} testID="meetup-card-when">{when}</Text>
          </View>
        ) : null}
        {place ? (
          <View style={mc.metaRow}>
            <MapPin size={16} strokeWidth={2.2} color={ink.quiet} style={mc.metaIcon} />
            <Text style={[mc.meta, { color: ink.words }]} numberOfLines={2}>{place}</Text>
          </View>
        ) : null}

        {/* Creator row — shown once getMeetup() resolves */}
        {creator !== undefined ? (
          <Pressable
            style={mc.creatorRow} accessibilityRole="button"
            onPress={() => { if (creator?.handle) router.push(`/u/${creator.handle}` as any); }}
            disabled={!creator?.handle} hitSlop={{ top: 6, bottom: 6 }}
          >
            <CreatorAvatar creator={creator} />
            <Text style={[mc.creatorText, { color: ink.quiet }]} numberOfLines={2}>
              {knownIdentityText(creator) ?? 'Someone'} planned a meetup
            </Text>
          </Pressable>
        ) : null}

        {goingAttendees.length > 0 && (
          <AvatarStack attendees={goingAttendees} totalGoing={counts?.going ?? totalGoing} mine={mine} />
        )}
        {counts ? (
          <Text style={[mc.counts, { color: ink.quiet }]}>
            {`${counts.going} going · ${counts.maybe} maybe · ${counts.pending} invited`}
          </Text>
        ) : null}

        {showRsvpButtons ? (
          <View style={mc.rsvpRow}>
            {RSVP_BTNS.map((opt) => {
              const isActive = myRsvp === opt.key;
              const isBusy = rsvping === opt.key;
              const words = isActive ? ink.buttonText : ink.words;
              return (
                <Pressable
                  key={opt.key}
                  style={({ pressed }) => [mc.rsvpBtn, { backgroundColor: isActive ? ink.button : ink.fill }, pressed && pressedLook]}
                  accessibilityRole="button" accessibilityLabel={opt.label}
                  accessibilityState={{ selected: isActive, busy: isBusy }} {...webState({ selected: isActive, busy: isBusy })}
                  onPress={() => handleRsvp(opt.key)}
                  disabled={rsvping !== null}
                >
                  {isBusy
                    ? <ActivityIndicator size="small" color={words} style={mc.rsvpIcon} />
                    : <opt.Icon size={16} strokeWidth={2.5} color={words} />
                  }
                  <Text style={[mc.rsvpLabel, { color: words }]}>{opt.label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </MessageTicket>
    </Pressable>
  );
}

// census T123/T124: every colour is the scheme's (useTicketInk); a cancelled meetup is the one that is urgent.
const mc = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 2 },
  kind: { ...say.small, fontWeight: '600' },
  pendingBadge: { borderRadius: 12, paddingHorizontal: 9, paddingVertical: 3, marginLeft: 2 },
  pendingBadgeText: { ...say.tiny, fontWeight: '600' },
  title: { ...say.title },
  metaRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 7, marginTop: 2 },
  metaIcon: { marginTop: 2 },
  meta: { ...say.body, flex: 1 },
  creatorRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  creatorText: { ...say.small, flex: 1 },
  counts: { ...say.small, fontVariant: ['tabular-nums'], marginTop: 4 },
  rsvpRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  rsvpBtn: { flexGrow: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 10, borderRadius: 22 },
  rsvpIcon: { width: 16, height: 16 },
  rsvpLabel: { ...say.button, fontSize: 14, lineHeight: 18 },
});
