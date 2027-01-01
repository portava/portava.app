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
import { CalendarClock } from 'lucide-react-native';
import { color, dot } from '../../../theme/tokens.ts';
import { brand, voice } from '../../../theme/brand.ts';
import { tripCard } from '../shared/tripLook.tsx';
import { showClock } from '../../../lib/meetupTime.ts'; import { primaryIdentityText } from '../../../lib/displayIdentity.ts';
import { fetchArrivalBoard } from '../../../services/tripIntel.ts';
import { UserIdentityLink } from '../../../components/interaction/UserIdentityLink.tsx';
import type { CrewMemberCard } from './tripCrewLocation.ts';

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
  if (!isInstant(isoTime)) return `${formatWritten(isoTime)}, as booked`;

  // Truncate both to midnight for day comparison
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const arrivalMidnight = new Date(arrival.getFullYear(), arrival.getMonth(), arrival.getDate());
  const dayDiff = Math.round((arrivalMidnight.getTime() - todayMidnight.getTime()) / 86_400_000);

  const hours = arrival.getHours();
  const minutes = arrival.getMinutes();
  const ampm = hours >= 12 ? 'pm' : 'am';
  const h12 = hours % 12 || 12;
  const timeStr = minutes === 0 ? `${h12}${ampm}` : `${h12}:${String(minutes).padStart(2, '0')}${ampm}`;

  if (arrival < now) {
    if (dayDiff === 0) return `Was due at ${timeStr}`;
    if (dayDiff === -1) return `Was due yesterday at ${timeStr}`;
    return `Was due on ${arrival.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
  }
  if (dayDiff === 0) return `Today at ${timeStr}`;
  if (dayDiff === 1) return `Tomorrow at ${timeStr}`;
  return `In ${dayDiff} days`;
}

/** An hour that only came as it was written has no offset: which moment it means is not known. */
const isInstant = (time: string): boolean => /T.*(Z|[+-]\d\d:?\d\d)$/.test(time);

/** "10 May at 18:05", or only the day: the digits themselves, whatever the zone of the phone. */
function formatWritten(time: string): string {
  const day = new Date(`${time.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return time.length > 10 ? `${day} at ${showClock(time.slice(11, 16), 'numeric')}` : day;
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
    <Avatar uri={member.avatarUrl} name={primaryIdentityText(member, '')} size={44} />
  );
}

// ── Single arrival row ────────────────────────────────────────────────────────

function ArrivalRow({ row, member }: { row: ArrivalRow; member?: CrewMemberCard }) {
  'use no memo'; if (!row.arrival) return null;

  const timeLabel = humaniseArrival(row.arrival.time);
  const memberLabel = primaryIdentityText(member ?? row, row.arrival.label ?? 'Member');

  return (
    <View style={s.row}>
      <View style={s.rowLeft}>
        {member ? (
          <UserIdentityLink groupIdentityText
            userId={member.userId}
            handle={member.handle ?? null}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 14, flex: 1 }}
          >
            <MemberAvatar member={member} />
            <View style={s.rowBody}>
              <Text style={s.memberName} numberOfLines={2}>{memberLabel}</Text>
              <Text style={s.timeText}>{timeLabel}</Text>
            </View>
          </UserIdentityLink>
        ) : (
          <UserIdentityLink groupIdentityText
            userId={row.userId}
            handle={row.handle ?? null}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 14, flex: 1 }}
          >
            <StatusDot />
            <View style={s.rowBody}>
              <Text style={s.memberName} numberOfLines={2}>{memberLabel}</Text>
              <Text style={s.timeText}>{timeLabel}</Text>
            </View>
          </UserIdentityLink>
        )}
      </View>
    </View>
  );
}

/** The board only sends the moment, not the zone of the airport, so an hour that was worked out here says whose clock it is on. */
function WhoseClock({ rows }: { rows: ArrivalRow[] }) {
  'use no memo';
  const hours = rows.some((r) => r.arrival && isInstant(r.arrival.time) && / at \d/.test(humaniseArrival(r.arrival.time)));
  return hours ? <Text style={s.clockNote}>Hours are on your phone&apos;s clock.</Text> : null;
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
        <ActivityIndicator size="small" color={brand.ink} />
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
        <CalendarClock size={24} strokeWidth={2.1} color={brand.ink} />
        <Text style={s.noteText}>{board.note}</Text>
      </View>
    );
  }

  return (
    <View style={s.card} testID="arrival-board">
      <Text accessibilityRole="header" style={s.headerText}>Arrivals</Text>
      {rowsWithArrival.map((row) => (
        <ArrivalRow key={row.userId} row={row} member={memberMap.get(row.userId)} />
      ))}
      <WhoseClock rows={rowsWithArrival} />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  loadingWrap: { paddingVertical: 10, alignItems: 'flex-start' },
  card: { ...tripCard.wrap, marginHorizontal: 0, paddingVertical: 20, paddingHorizontal: 20, paddingBottom: 14 },
  headerText: { ...voice.section, color: brand.ink, marginBottom: 6 },
  row: { paddingVertical: 8 },
  rowLeft: { flexDirection: 'row', alignItems: 'center' },
  statusDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2 },
  rowBody: { flex: 1 },
  memberName: tripCard.title,
  timeText: { ...tripCard.detail, marginTop: 1 },
  clockNote: { ...tripCard.detail, marginTop: 4, marginBottom: 6 },
  noteWrap: { ...tripCard.wrap, ...tripCard.row, marginHorizontal: 0, paddingVertical: 18 },
  noteText: { ...tripCard.body, flex: 1 },
});
