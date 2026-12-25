/**
 * The card of a meetup in a chat, drawn the same way by the direct chat
 * (app/messages/[id].tsx) and the trip chat (GroupChatScreen.tsx).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View, type AppStateStatus } from 'react-native';
import { router } from 'expo-router';
import { CalendarClock, CalendarX, CheckCircle } from 'lucide-react-native'; import { ArrowRight } from './icons/directional.tsx';
import { Avatar } from './ui/Avatar.tsx';
import { RsvpBar } from './RsvpBar.tsx';
import { useSession } from '../context/SessionContext.tsx';
import { useTelegraphStyles, useTelegraphTheme, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts';
import { showClock, showMeetupDay, showMeetupTime } from '../lib/meetupTime.ts';
import { getMeetup, rsvpMeetup } from '../services/meetups.ts'; import { ageRefusalPresentation } from '../lib/ageRefusal.ts'; import { showAlert } from '../lib/showAlert.ts';
import type { AttendeePreview, MeetupCounts, MeetupCreator, MeetupTimeOption, RsvpStatus } from '../services/meetups.ts';
import type { Message } from '../services/messaging.ts';
import { icon, radius, space, type as t } from '../theme/tokens.ts'; import { errorCopy } from '../lib/errorCopy.ts'; import { formatDate, tr, ltrText } from '../i18n/index.ts'; import { shownName } from '../lib/location/shownPlace.ts';

/** "YYYY-MM-DD" or full ISO → "Fri Jun 27" */
function fmtDate(isoDate: string): string {
  const d = new Date(isoDate.length === 10 ? isoDate + 'T12:00:00' : isoDate);
  return formatDate(d, { weekday: 'short', month: 'short', day: 'numeric' });
}

/** A meetup's stored start → "Fri Jun 27 · 7:00 PM", the hour that was chosen whatever the phone's zone (lib/meetupTime.ts) */
function fmtDateTime(iso: string): string {
  const datePart = showMeetupDay(iso);
  if (!datePart) return ''; // not a date: no time row, rather than "Invalid Date"
  const timePart = showMeetupTime(iso, 'numeric');
  return `${datePart} · ${timePart}`;
}

const BLOCK_SHORT: Record<string, string> = {
  morning: tr('telegraph.morning'), afternoon: tr('telegraph.afternoon'), evening: tr('telegraph.evening'), late: tr('telegraph.lateNight'),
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

const RSVP_BTNS: { key: RsvpAction; label: string; emoji: string }[] = [
  { key: 'going',    label: tr('telegraph.going'), emoji: '✅' },
  { key: 'maybe',   label: tr('telegraph.maybe'), emoji: '🤔' },
  { key: 'declined', label: tr('telegraph.cant'), emoji: '❌' },
];

function CreatorAvatar({ creator }: { creator: MeetupCreator | null }) {
  return <Avatar uri={creator?.avatarUrl} name={creator?.displayName} size={20} />;
}

const AVATAR_SIZE = 26;
const AVATAR_OVERLAP = 8;

function AttendeeAvatar({ attendee }: { attendee: AttendeePreview }) { const as = useTelegraphStyles(makeAvatarStackStyles);
  const onPress = () => {
    if (attendee.handle) router.push(`/u/${attendee.handle}` as any);
  };
  return (
    <Pressable onPress={onPress} style={as.avatarWrap}>
      <Avatar uri={attendee.avatarUrl} name={attendee.displayName} size={AVATAR_SIZE} style={as.avatarRing} />
    </Pressable>
  );
}

function AvatarStack({ attendees, totalGoing }: { attendees: AttendeePreview[]; totalGoing: number }) { const as = useTelegraphStyles(makeAvatarStackStyles);
  if (attendees.length === 0) return null;
  const overflow = totalGoing - attendees.length;
  return (
    <View style={as.row}>
      {attendees.map((a, i) => (
        <View key={a.id} style={[as.avatarSlot, { marginStart: i === 0 ? 0 : -AVATAR_OVERLAP }]}>
          <AttendeeAvatar attendee={a} />
        </View>
      ))}
      {overflow > 0 && (
        <View style={[as.overflowBadge, { marginStart: -AVATAR_OVERLAP }]}>
          <Text style={as.overflowText}>{ltrText(`+${overflow}`)}</Text>
        </View>
      )}
      <Text style={as.goingLabel}>{tr('telegraph.goingBehindFaces', { count: totalGoing })}</Text>
    </View>
  );
}

const makeAvatarStackStyles = (p: TelegraphPalette) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  avatarSlot: { zIndex: 1 },
  avatarWrap: {},
  // Sizing/shape come from <Avatar size>; this is the overlap ring only.
  avatarRing: { borderWidth: 2, borderColor: p.surfaceRaised },
  overflowBadge: { width: AVATAR_SIZE, height: AVATAR_SIZE, borderRadius: AVATAR_SIZE / 2, borderWidth: 2, borderColor: p.surfaceRaised, backgroundColor: p.haze, alignItems: 'center', justifyContent: 'center', zIndex: 1 },
  overflowText: { fontSize: 9, fontWeight: '700', color: p.mute },
  goingLabel: { fontSize: 10, color: p.mute, fontWeight: '500', marginStart: 2 },
});

export function MeetupCard({ payload, mine }: { payload: MeetupCardPayload; mine: boolean }) { const { palette, styles: mc } = useTelegraphTheme(makeMeetupStyles);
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
        if (!age) showAlert(tr('common.error'), errorCopy(res.message, tr('telegraph.couldNotRsvp')));
        else showAlert(age.title, age.body, act ? [{ text: tr('common.notNow'), style: 'cancel' }, { text: act.label, onPress: () => router.push(act.route as never) }] : undefined);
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
    pendingWhen = sorted.length > 1 ? tr('telegraph.more2', { firstLabel, count: sorted.length - 1 }) : firstLabel;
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

  return (
    <Pressable
      style={[mc.card, mine && mc.cardMine, isConfirmed && mc.cardConfirmed]}
      accessible={false} onPress={openMeetup}
    >
      <View style={mc.row}>
        <View style={[mc.icon, isConfirmed && mc.iconConfirmed]}>
          {isConfirmed
            ? <CheckCircle size={14} color={palette.success} />
            : isCancelled ? <CalendarX size={14} color={palette.attention} /> : <CalendarClock size={14} color={palette.operational} />}
        </View>
        <Text style={[mc.label, isConfirmed && mc.labelConfirmed, isCancelled && mc.labelCancelled]}>
          {isCancelled ? tr('telegraph.cancelled2') : isConfirmed ? tr('telegraph.confirmed') : tr('telegraph.meetup')}
        </Text>
        {!isConfirmed && !isCancelled && (
          <View style={mc.pendingBadge}>
            <Text style={mc.pendingBadgeText}>{tr('telegraph.votingInProgress')}</Text>
          </View>
        )}
      </View>

      {/* Creator row — shown once getMeetup() resolves */}
      {creator !== undefined ? (
        <Pressable
          style={mc.creatorRow} accessibilityRole="button"
          onPress={() => { if (creator?.handle) router.push(`/u/${creator.handle}` as any); }}
          disabled={!creator?.handle}
        >
          <CreatorAvatar creator={creator} />
          <Text style={mc.creatorText} numberOfLines={1}>
            {creator?.displayName ? tr('telegraph.plannedAMeetup', { displayName: creator.displayName }) : tr('telegraph.someonePlannedAMeetup')}
          </Text>
        </Pressable>
      ) : null}

      <Pressable accessibilityRole="button" accessibilityLabel={isCancelled ? tr('telegraph.cancelled3', { title: fetchedLive?.title ?? payload.title }) : undefined} onPress={openMeetup}>
        <Text style={[mc.title, mine && mc.titleMine]} numberOfLines={2}>{shownName(fetchedLive?.title ?? payload.title)}</Text>
      </Pressable>
      {goingAttendees.length > 0 && (
        <AvatarStack attendees={goingAttendees} totalGoing={counts?.going ?? totalGoing} />
      )}
      {(fetchedLive ? fetchedLive.locationName : payload.locationName) ? (
        <View style={mc.metaRow}>
          <Text style={mc.meta} numberOfLines={1}>📍 {shownName(fetchedLive ? fetchedLive.locationName : payload.locationName)}</Text>
        </View>
      ) : null}
      {when ? (
        <View style={mc.metaRow}>
          <Text style={[mc.meta, isConfirmed && mc.metaConfirmed]}>
            {isConfirmed ? '✅' : '🗓'} {when}
          </Text>
        </View>
      ) : null}
      {counts ? (
        <RsvpBar
          style={mc.rsvpBar}
          going={counts.going}
          maybe={counts.maybe}
          pending={counts.pending}
          total={counts.going + counts.maybe + counts.pending}
        />
      ) : null}

      {showRsvpButtons ? (
        <View style={mc.rsvpRow}>
          {RSVP_BTNS.map((opt) => {
            const isActive = myRsvp === opt.key;
            const isBusy = rsvping === opt.key;
            return (
              <Pressable
                key={opt.key}
                style={[mc.rsvpBtn, isActive && mc.rsvpBtnActive]}
                accessibilityRole="button" accessibilityLabel={opt.label}
                accessibilityState={{ selected: isActive, busy: isBusy }}
                onPress={() => handleRsvp(opt.key)}
                disabled={rsvping !== null}
              >
                {isBusy
                  ? <ActivityIndicator size="small" color={isActive ? palette.operationalOn : palette.operational} style={{ width: 14, height: 14 }} />
                  : <Text style={mc.rsvpEmoji}>{opt.emoji}</Text>
                }
                <Text style={[mc.rsvpLabel, isActive && mc.rsvpLabelActive]}>{opt.label}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : isConfirmed ? (
        <View style={mc.footer}>
          <Text style={[mc.see, mine && mc.seeMine]}>{tr('telegraph.tapToViewDetails')}</Text>
          <ArrowRight size={12} color={mine ? palette.mute : palette.success} />
        </View>
      ) : (
        <View style={mc.footer}>
          <Text style={[mc.see, mine && mc.seeMine]}>{tr('telegraph.tapToViewMeetup')}</Text>
          <ArrowRight size={12} color={mine ? palette.mute : palette.operational} />
        </View>
      )}
    </Pressable>
  );
}

const makeMeetupStyles = (p: TelegraphPalette) => StyleSheet.create({ // census T123/T124: the scheme's colours; a meetup is ordinary emphasis (teal)
  card: { borderRadius: radius.md, borderWidth: 1, borderColor: p.haze, backgroundColor: p.surfaceRaised, padding: space.md, gap: space.sm, minWidth: 200, maxWidth: 280 },
  cardMine: { backgroundColor: p.operational + '22', borderColor: p.operational + '55' },
  cardConfirmed: { borderColor: p.success + '55', backgroundColor: p.success + '0A' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  icon: { width: icon.s22, height: icon.s22, borderRadius: icon.s22 / 2, backgroundColor: p.scheme === 'dark' ? '#1B3442' : '#E0F2FE', alignItems: 'center', justifyContent: 'center' },
  iconConfirmed: { backgroundColor: p.success + '22' },
  label: { ...t.small, color: p.mute, fontWeight: '700', fontSize: 10, letterSpacing: 0.5, textTransform: 'uppercase' },
  labelConfirmed: { color: p.success }, labelCancelled: { color: p.attention },
  pendingBadge: { marginStart: 'auto', backgroundColor: p.scheme === 'dark' ? '#3D3416' : '#FFF3CD', borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 },
  pendingBadgeText: { fontSize: 9, fontWeight: '600', color: p.scheme === 'dark' ? '#E8C766' : '#856404', letterSpacing: 0.3 },
  title: { ...t.bodyStrong, color: p.recvText, fontWeight: '700' },
  titleMine: { color: p.recvText },
  metaRow: { flexDirection: 'row', alignItems: 'center' },
  rsvpBar: { marginTop: 2 },
  meta: { ...t.small, color: p.mute, fontSize: 11 },
  metaConfirmed: { color: p.success, fontWeight: '600' },
  plannedBy: { ...t.small, color: p.faint, fontSize: 10, fontStyle: 'italic' },
  creatorRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  creatorText: { ...t.small, color: p.mute, fontSize: 11, flex: 1 },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  see: { ...t.small, color: p.operational, fontSize: 11 },
  seeMine: { color: p.operational },
  rsvpRow: { flexDirection: 'row', gap: 5, marginTop: 6 },
  rsvpBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, paddingVertical: 5, paddingHorizontal: 4, borderRadius: radius.pill, borderWidth: 1, borderColor: p.haze, backgroundColor: p.surface, minWidth: 0 },
  rsvpBtnActive: { backgroundColor: p.operational, borderColor: p.operational },
  rsvpEmoji: { fontSize: 11 },
  rsvpLabel: { ...t.small, fontWeight: '700', color: p.recvText, fontSize: 10 },
  rsvpLabelActive: { color: p.operationalOn },
});
