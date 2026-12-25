/**
 * ArrivalBoard
 *
 * Displays per-member arrival data fetched from the Trip Brain arrival-board
 * endpoint. Degrades by content — no feature flag needed:
 *
 *  - null response  → renders nothing (API unconfigured or feature disabled)
 *  - rows present with arrival data → compact per-member list
 *  - rows present but no arrival data, or empty → shows service's honest `note`
 */
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { Avatar } from '../../../components/ui/Avatar.tsx';
import { Clock, CalendarClock } from 'lucide-react-native';
import { color, space, radius, type as t, dot} from '../../../theme/tokens.ts';
import { showClock } from '../../../lib/meetupTime.ts';
import { fetchArrivalBoard } from '../../../services/tripIntel.ts';
import { UserIdentityLink } from '../../../components/interaction/UserIdentityLink.tsx';
import type { CrewMemberCard } from './tripCrewLocation.ts'; import { appLocale, formatDayFirst, formatHour, formatSpan, tr } from '../../../i18n/index.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

type ArrivalRow = {
  userId: string;
  /** Handle returned by the arrival-board endpoint — used for profile navigation on fallback rows. */
  handle?: string | null;
  arrival: { time: string; label: string } | null;
};

type BoardResponse = {
  arrivals: ArrivalRow[];
  note?: string;
};

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Humanise an ISO arrival time string relative to now.
 * Returns "Today at H:mm am/pm", "In N day(s)", or "Was due …" for past times: it is the time of a booking, and nobody
 * has seen anybody land. That somebody has arrived is said on their crew card, from their own check-in.
 */
function humaniseArrival(isoTime: string): string {
  const arrival = new Date(isoTime);
  const now = new Date();
  if (!isInstant(isoTime)) return tr('tripLive.asBooked', { written: formatWritten(isoTime) });

  // Truncate both to midnight for day comparison
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const arrivalMidnight = new Date(arrival.getFullYear(), arrival.getMonth(), arrival.getDate());
  const dayDiff = Math.round((arrivalMidnight.getTime() - todayMidnight.getTime()) / 86_400_000);

  const hour = formatHour(arrival);
  // English writes it small and tight here:
  //   3pm, 3:30pm
  // The other languages, and a phone with a 24-hour clock, keep what formatHour() gives.
  const timeStr = appLocale() === 'en' ? hour.replace(/\s/g, '').toLowerCase() : hour;

  if (arrival < now) {
    if (dayDiff === 0) return tr('tripLive.wasDueAt', { timeStr });
    if (dayDiff === -1) return tr('tripLive.wasDueYesterdayAt', { timeStr });
    return tr('tripLive.wasDueOn', { dayFirst: formatDayFirst(arrival) });
  }
  if (dayDiff === 0) return tr('tripLive.todayAt', { timeStr });
  if (dayDiff === 1) return tr('tripLive.tomorrowAt', { timeStr });
  return tr('tripLive.in', { span: formatSpan(dayDiff, 'day', 'long') });
}

/** An hour that only came as it was written has no offset: which moment it means is not known. */
const isInstant = (time: string): boolean => /T.*(Z|[+-]\d\d:?\d\d)$/.test(time);

/** "10 May at 18:05", or only the day: the digits themselves, whatever the zone of the phone. */
function formatWritten(time: string): string {
  const day = formatDayFirst(`${time.slice(0, 10)}T12:00:00Z`, { timeZone: 'UTC' });
  return time.length > 10 ? tr('tripLive.at3', { day, storedClock: showClock(time.slice(11, 16), 'numeric') }) : day;
}

// ── Status dot ────────────────────────────────────────────────────────────────

function StatusDot() {
  return (
    <View
      style={[
        s.statusDot,
        { backgroundColor: color.faint },
      ]}
    />
  );
}

// ── Avatar for arrival row ────────────────────────────────────────────────────

function MemberAvatar({ member }: { member: CrewMemberCard }) {
  return (
    <Avatar uri={member.avatarUrl} name={member.name ?? member.handle} size={28} />
  );
}

// ── Single arrival row ────────────────────────────────────────────────────────

function ArrivalRow({ row, member }: { row: ArrivalRow; member?: CrewMemberCard }) {
  'use no memo'; if (!row.arrival) return null;

  const timeLabel = humaniseArrival(row.arrival.time);
  const memberLabel = member?.name ?? member?.handle ?? row.arrival.label ?? tr('tripLive.member');

  return (
    <View style={s.row}>
      <View style={s.rowLeft}>
        {member ? (
          <UserIdentityLink groupIdentityText
            userId={member.userId}
            handle={member.handle ?? null}
            style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flex: 1 }}
          >
            <MemberAvatar member={member} />
            <View style={s.rowBody}>
              <Text style={s.memberName} numberOfLines={1}>{memberLabel}</Text>
              <View style={s.timeRow}>
                <Clock size={11} color={color.mute} />
                <Text style={s.timeText}>{timeLabel}</Text>
              </View>
            </View>
          </UserIdentityLink>
        ) : (
          <UserIdentityLink groupIdentityText
            userId={row.userId}
            handle={row.handle ?? null}
            style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, flex: 1 }}
          >
            <StatusDot />
            <View style={s.rowBody}>
              <Text style={s.memberName} numberOfLines={1}>{memberLabel}</Text>
              <View style={s.timeRow}>
                <Clock size={11} color={color.mute} />
                <Text style={s.timeText}>{timeLabel}</Text>
              </View>
            </View>
          </UserIdentityLink>
        )}
      </View>
    </View>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

interface Props {
  tripId: string;
  /** Optional crew member list from useTripCrewMap — used to show avatars alongside arrival times. */
  members?: CrewMemberCard[];
}

export function ArrivalBoard({ tripId, members }: Props) {
  const memberMap = React.useMemo<Map<string, CrewMemberCard>>(() => {
    if (!members) return new Map();
    return new Map(members.map((m) => [m.userId, m]));
  }, [members]);
  const [board, setBoard] = useState<BoardResponse | null | undefined>(undefined); // undefined = loading

  useEffect(() => {
    let cancelled = false;
    fetchArrivalBoard(tripId).then((res) => {
      if (!cancelled) setBoard(res);
    });
    return () => { cancelled = true; };
  }, [tripId]);

  // Still loading or explicitly null (API unavailable / feature off) → hide
  if (board === undefined) {
    return (
      <View style={s.loadingWrap}>
        <ActivityIndicator size="small" color={color.mute} />
      </View>
    );
  }
  if (board === null) return null;

  const rowsWithArrival = board.arrivals.filter((r) => r.arrival !== null);

  // No arrival data — show service's honest note (or nothing if note absent)
  if (rowsWithArrival.length === 0) {
    if (!board.note) return null;
    return (
      <View style={s.noteWrap} testID="arrival-board-note">
        <CalendarClock size={14} color={color.mute} />
        <Text style={s.noteText}>{board.note}</Text>
      </View>
    );
  }

  return (
    <View style={s.card} testID="arrival-board">
      <View style={s.header}>
        <CalendarClock size={14} color={color.ink} />
        <Text style={s.headerText}>{tr('tripLive.arrivals')}</Text>
      </View>
      {rowsWithArrival.map((row) => (
        <ArrivalRow key={row.userId} row={row} member={memberMap.get(row.userId)} />
      ))}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  loadingWrap: {
    paddingVertical: space.sm,
    alignItems: 'center',
  },
  card: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginBottom: space.md,
  },
  headerText: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 14,
  },
  row: {
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.haze,
  },
  rowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  statusDot: {
    width: dot.s8,
    height: dot.s8,
    borderRadius: dot.s8 / 2,
  },
  rowBody: {
    flex: 1,
    gap: 2,
  },
  memberName: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 13,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  timeText: {
    ...t.small,
    color: color.mute,
    fontSize: 11,
  },
  noteWrap: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
  },
  noteText: {
    ...t.small,
    color: color.mute,
    flex: 1,
    lineHeight: 18,
  },
});
