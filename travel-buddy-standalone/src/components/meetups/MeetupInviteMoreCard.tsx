/**
 * MeetupInviteMoreCard — the organiser invites more people after creating a
 * meetup (PLAT-F31). Before this, invitees could only be chosen at creation.
 *
 * Candidates come from the same source the server will accept
 * (POST /api/meetups/:id/invites, routes/meetups.ts): trip members for a trip
 * meetup, circle members for a circle meetup, friends otherwise
 * (lib/meetupInvites.ts `inviteCandidateSource`). The answer
 * { invited, skipped, ineligible, ageIneligible } is shown outcome by outcome,
 * so nobody the server did not invite is counted as invited. A failed
 * candidate read is an error with Retry, never "no friends to invite".
 */
import React, { useCallback, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { UserPlus, Check } from 'lucide-react-native';
import { inviteToMeetup, type MeetupDetail } from '../../services/meetups.ts';
import {
  getMyFriends, getTripInvitableUsers, getCircleInvitableUsers, type FriendUser,
} from '../../services/friends.ts';
import { canInviteMore, inviteCandidateSource, summarizeInviteResult } from '../../lib/meetupInvites.ts';
import { Avatar } from '../ui.tsx';
import { brand, corner } from '../../theme/brand.ts'; import { avatar } from '../../theme/tokens.ts';
import { FAULT, PAGE_EDGE, PillButton } from '../events/EventKit.tsx'; import { FieldInput } from '../ui/formKit.tsx'; import { ShimmerBox } from '../ui/ShimmerBox.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts'; import { spokenValue } from '../../lib/spokenValue.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

interface Props {
  meetup: Pick<MeetupDetail, 'id' | 'isCreator' | 'canManage' | 'status' | 'tripId' | 'circleOwnerId' | 'creatorId'>;
  /** Called after invites were sent so the screen can refresh its counts. */
  onInvited?: () => void;
}

type Candidates = { status: 'idle' } | { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; users: FriendUser[] };

export function MeetupInviteMoreCard({ meetup, onInvited }: Props) {
  const [open, setOpen] = useState(false);
  const [candidates, setCandidates] = useState<Candidates>({ status: 'idle' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const source = inviteCandidateSource(meetup);

  const loadCandidates = useCallback(async () => {
    setCandidates({ status: 'loading' });
    let users: FriendUser[] | null = null;
    let message: string | undefined;
    if (source === 'trip' && meetup.tripId) {
      const r = await getTripInvitableUsers(meetup.tripId);
      users = r.ok && r.data ? r.data.groupMembers : null; message = r.message;
    } else if (source === 'circle' && meetup.circleOwnerId) {
      const r = await getCircleInvitableUsers(meetup.circleOwnerId);
      users = r.ok && r.data ? r.data.groupMembers : null; message = r.message;
    } else {
      const r = await getMyFriends();
      users = r.ok && r.data ? r.data.friends : null; message = r.message;
    }
    if (!users) { setCandidates({ status: 'error', message: errorCopy(message, "We couldn't load who you can invite.") }); return; }
    setCandidates({ status: 'ready', users: users.filter((u) => u.id !== meetup.creatorId) });
  }, [source, meetup.tripId, meetup.circleOwnerId, meetup.creatorId]);

  if (!canInviteMore(meetup)) return null;

  function toggleOpen() {
    const next = !open;
    setOpen(next);
    setResult(null);
    setError(null);
    if (next && (candidates.status === 'idle' || candidates.status === 'error')) loadCandidates();
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function send() {
    if (sending || selected.size === 0) return;
    setSending(true);
    setError(null);
    setResult(null);
    const r = await inviteToMeetup(meetup.id, [...selected]);
    setSending(false);
    if (!r.ok || !r.data) { setError(errorCopy(r.message, 'The invites were not sent. Please try again.', UNCONFIRMED_CHANGE)); return; }
    setResult(summarizeInviteResult(r.data));
    setSelected(new Set());
    onInvited?.();
  }

  const q = query.trim().toLowerCase();
  const users = candidates.status === 'ready'
    ? candidates.users.filter((u) => !q || u.name?.toLowerCase().includes(q) || u.handle?.toLowerCase().includes(q))
    : [];
  const emptyCopy = source === 'trip' ? 'Nobody else is on this trip yet.'
    : source === 'circle' ? 'Nobody else is in this circle yet.'
    : 'No friends yet. Connect with travelers first.';

  return (
    <View style={s.section} testID="meetup-invite-more">
      <Pressable style={({ pressed }) => [s.head, pressed && s.pressed]} onPress={toggleOpen} accessibilityRole="button" accessibilityLabel="Invite more people" accessibilityState={{ expanded: open }} {...webState({ expanded: open })}>
        <UserPlus size={26} color={brand.ink} strokeWidth={2.2} />
        <Text style={s.title}>Invite more people</Text>
        <Text style={s.toggle}>{open ? 'Close' : 'Open'}</Text>
      </Pressable>
      {result ? (
        <View style={s.result}>
          <Check size={20} color={brand.ink} strokeWidth={2.6} />
          <Text style={s.resultText} testID="meetup-invite-result">{result}</Text>
        </View>
      ) : null}
      {open && (
        candidates.status === 'loading' || candidates.status === 'idle' ? (
          <View style={s.waiting} testID="meetup-invite-loading">
            {[0, 1, 2].map((at) => (
              <View key={at} style={s.row}>
                <ShimmerBox width={avatar.s48} height={avatar.s48} borderRadius={24} />
                <ShimmerBox width="52%" height={18} borderRadius={8} />
              </View>
            ))}
          </View>
        ) : candidates.status === 'error' ? (
          <View style={s.state} testID="meetup-invite-error">
            <Text accessibilityRole="alert" style={s.quiet}>{candidates.message}</Text>
            <PillButton small tone="ink" label="Retry" accessibilityLabel="Retry" onPress={loadCandidates} />
          </View>
        ) : candidates.users.length === 0 ? (
          <Text style={s.quiet} testID="meetup-invite-empty">{emptyCopy}</Text>
        ) : (
          <View>
            <FieldInput
              placeholder="Search by name or @handle"
              value={query}
              onChangeText={setQuery}
              accessibilityLabel="Search people to invite"
            />
            <View style={s.list}>
              {users.map((u) => {
                const on = selected.has(u.id);
                return (
                  <Pressable
                    key={u.id}
                    style={({ pressed }) => [s.row, pressed && s.pressed]}
                    onPress={() => toggle(u.id)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }} {...webState({ checked: on }, 'checkbox')}
                    accessibilityLabel={u.name || `@${u.handle}`} accessibilityValue={spokenValue(u.name && u.handle && `@${u.handle}`)}
                  >
                    <Avatar uri={u.avatarUrl ?? ''} user={u} size={avatar.s48} />
                    <View style={s.words}>
                      <Text style={s.name} numberOfLines={1}>{u.name || `@${u.handle}`}</Text>
                      {u.name && u.handle ? <Text style={s.handle} numberOfLines={1}>@{u.handle}</Text> : null}
                    </View>
                    <View style={[s.check, on && s.checkOn]}>{on ? <Check size={18} color={brand.ink} strokeWidth={3} /> : null}</View>
                  </Pressable>
                );
              })}
            </View>
            {error ? <Text accessibilityRole="alert" style={s.error} testID="meetup-invite-send-error">{error}</Text> : null}
            <PillButton
              label={selected.size > 0 ? `Invite ${selected.size}` : 'Choose people to invite'}
              tone="ink"
              busy={sending}
              onPress={send}
              disabled={selected.size === 0 || sending}
              accessibilityLabel="Send invites" accessibilityValue={{ text: selected.size > 0 ? `${selected.size} selected` : 'Choose people to invite' }} accessibilityState={{ busy: sending, disabled: selected.size === 0 || sending }}
              testID="meetup-invite-send"
            />
          </View>
        )
      )}
    </View>
  );
}

const s = StyleSheet.create({
  section: { paddingHorizontal: PAGE_EDGE, marginTop: 32, gap: 14 },
  pressed: { transform: [{ scale: 0.985 }], opacity: 0.88 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 72, borderRadius: corner.tile, backgroundColor: brand.soft, paddingHorizontal: 20, paddingVertical: 16 },
  title: { flex: 1, fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  toggle: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink, textDecorationLine: 'underline' },
  result: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  resultText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  waiting: { gap: 0 },
  state: { gap: 12, paddingVertical: 6 },
  quiet: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  list: { paddingVertical: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 68, paddingVertical: 9 },
  words: { flex: 1 },
  name: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  handle: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary },
  check: { width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2, borderWidth: 2, borderColor: '#8A8A92', alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: brand.orange, borderColor: brand.orange },
  error: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: FAULT, marginBottom: 12 },
});
