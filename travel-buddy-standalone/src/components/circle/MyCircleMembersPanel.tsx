/**
 * MyCircleMembersPanel — the trusted-circle MEMBERSHIP list on the Circle
 * screen, for its owner. TM-social, PLAT-F11.
 *
 * The Circle screen's own list is the people the viewer FOLLOWS. Trusted-circle
 * membership is a different thing: a `circle_memberships` row that only an
 * accepted circle invite creates, and that grants circle-visibility posts,
 * events, meetups and the circle chat. Until this panel an owner could neither
 * see who held that access, nor invite anyone into it, nor take it away —
 * `DELETE /circles/:owner/members/:member` and `POST /circle-invites` had no
 * caller.
 *
 * States are true ones (DV-83): a failed member read is "couldn't load" with a
 * retry, never "no members"; a failed removal is reported, and the row stays.
 * Anyone in a block relation with the viewer is not listed (blocks context),
 * matching every other people list in the app.
 */
import React, { useCallback, useEffect, useState } from 'react'; import { showAlert } from '../../lib/showAlert.ts';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, Alert } from 'react-native';
import { router } from 'expo-router';
import { UserMinus, UserPlus, Check } from 'lucide-react-native';
import {
  getCircleMembers, removeCircleMember, getMyFriends, sendCircleInvite,
  type FriendUser, type FriendRow,
} from '../../services/friends.ts';
import { useBlockedIds } from '../../context/BlockedIdsContext.tsx';
import { Avatar } from '../ui/Avatar.tsx';
import { primaryIdentityText } from '../../lib/displayIdentity.ts'; import { forThisAccount } from '../../services/forThisAccount.ts';
import { brand } from '../../theme/brand.ts'; import { circle, EDGE } from './circleLook.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; data: T };

function Row({
  user, action,
}: { user: FriendUser; action: React.ReactNode }) {
  const label = primaryIdentityText({ name: user.name, handle: user.handle });
  return (
    <View style={circle.person}>
      <Pressable
        style={({ pressed }) => [circle.who, pressed && circle.pressed]}
        onPress={() => router.push(`/u/${encodeURIComponent(user.handle || user.id)}` as never)}
        accessibilityRole="button"
        accessibilityLabel={`Open ${label}'s profile`} accessibilityValue={spokenValue(user.handle && label !== `@${user.handle}` && `@${user.handle}`)}
      >
        <Avatar uri={user.avatarUrl} name={label.replace(/^@/, '')} size={48} />
        <View style={{ flex: 1 }}>
          <Text style={circle.name} numberOfLines={1}>{label}</Text>
          {user.handle && label !== `@${user.handle}` ? <Text style={circle.handle}>@{user.handle}</Text> : null}
        </View>
      </Pressable>
      {action}
    </View>
  );
}

export function MyCircleMembersPanel({ ownerId }: { ownerId: string }) {
  const { blockedIds, blockerIds } = useBlockedIds();
  const [members, setMembers] = useState<Load<FriendUser[]>>({ state: 'loading' });
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [friends, setFriends] = useState<Load<FriendRow[]>>({ state: 'loading' });
  const [invited, setInvited] = useState<Set<string>>(new Set());
  const [invitingId, setInvitingId] = useState<string | null>(null);

  const loadMembers = useCallback(async () => {
    setMembers({ state: 'loading' });
    const res = await getCircleMembers(ownerId);
    if (res.ok && res.data && Array.isArray(res.data.members)) {
      setMembers({ state: 'ok', data: res.data.members });
    } else {
      setMembers({ state: 'error', message: errorCopy(res.message, "Couldn't load your circle members.") });
    }
  }, [ownerId]);

  const loadFriends = useCallback(async () => {
    setFriends({ state: 'loading' });
    const res = await getMyFriends();
    if (res.ok && res.data && Array.isArray(res.data.friends)) {
      setFriends({ state: 'ok', data: res.data.friends });
    } else {
      setFriends({ state: 'error', message: errorCopy(res.message, "Couldn't load your friends.") });
    }
  }, []);

  useEffect(() => { void loadMembers(); }, [loadMembers]);
  useEffect(() => { if (pickerOpen) void loadFriends(); }, [pickerOpen, loadFriends]);

  const hidden = (id: string) => blockedIds.has(id) || blockerIds.has(id);

  function confirmRemove(user: FriendUser) {
    const label = primaryIdentityText({ name: user.name, handle: user.handle });
    Alert.alert(
      'Remove from circle',
      `Remove ${label} from your trusted circle? They lose access to your circle-only posts, events and the circle chat. They are not notified.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove', style: 'destructive', onPress: forThisAccount(() => { void doRemove(user); }) },
      ],
    );
  }

  async function doRemove(user: FriendUser) {
    if (removingId) return;
    setRemovingId(user.id);
    const res = await removeCircleMember(ownerId, user.id);
    setRemovingId(null);
    if (res.ok && res.data?.status === 'removed') {
      setMembers((prev) => (prev.state === 'ok'
        ? { state: 'ok', data: prev.data.filter((m) => m.id !== user.id) }
        : prev));
      return;
    }
    if (res.errorKind === 'not_found') {
      // The server re-read the membership and it is already gone — the end
      // state the owner asked for. Refresh rather than claim we removed it.
      void loadMembers();
      return;
    }
    showAlert('Could not remove', errorCopy(res.message, 'They are still in your circle. Please try again.', UNCONFIRMED_CHANGE));
  }

  async function invite(user: FriendRow) {
    if (invitingId) return;
    setInvitingId(user.id);
    const res = await sendCircleInvite(user.id);
    setInvitingId(null);
    if (res.ok) {
      setInvited((prev) => new Set(prev).add(user.id));
    } else {
      showAlert('Invite not sent', errorCopy(res.message, 'Please try again.'));
    }
  }

  const memberIds = new Set(members.state === 'ok' ? members.data.map((m) => m.id) : []);

  return (
    <View style={s.card} testID="my-circle-members">
      <View style={s.head}>
        <Text style={s.title} accessibilityRole="header">Trusted circle members</Text>
        <Pressable
          style={({ pressed }) => [pickerOpen ? circle.quietAct : circle.act, pressed && circle.pressed]}
          onPress={() => setPickerOpen((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel={pickerOpen ? 'Close invite list' : 'Invite a friend to your circle'}
          testID="circle-invite-toggle"
        >
          {pickerOpen ? null : <UserPlus size={18} strokeWidth={2.3} color={brand.paper} />}
          <Text style={pickerOpen ? circle.quietActText : circle.actText}>{pickerOpen ? 'Done' : 'Invite'}</Text>
        </Pressable>
      </View>

      {members.state === 'loading' ? (
        <ActivityIndicator color={brand.ink} style={{ marginVertical: 20 }} />
      ) : members.state === 'error' ? (
        <View style={s.stateBox}>
          <Text style={circle.small}>Couldn't load your circle members.</Text>
          <Pressable onPress={() => { void loadMembers(); }} accessibilityRole="button" testID="circle-members-retry" style={({ pressed }) => [circle.quietAct, pressed && circle.pressed]}>
            <Text style={circle.quietActText}>Try again</Text>
          </Pressable>
        </View>
      ) : members.data.filter((m) => !hidden(m.id)).length === 0 ? (
        <Text style={circle.small}>No one is in your trusted circle yet. Invite a friend: they join when they accept.</Text>
      ) : (
        members.data.filter((m) => !hidden(m.id)).map((m) => (
          <Row
            key={m.id}
            user={m}
            action={
              <Pressable
                style={({ pressed }) => [circle.round, pressed && circle.pressed]}
                onPress={() => confirmRemove(m)}
                disabled={removingId !== null}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${primaryIdentityText({ name: m.name, handle: m.handle })} from your circle`} accessibilityState={{ busy: removingId === m.id }}
                testID={`circle-remove-${m.id}`}
              >
                {removingId === m.id
                  ? <ActivityIndicator size="small" color={brand.ink} />
                  : <UserMinus size={20} strokeWidth={2.2} color={brand.ink} />}
              </Pressable>
            }
          />
        ))
      )}

      {pickerOpen && (
        <View style={s.picker}>
          <Text style={s.pickerLabel} accessibilityRole="header">Invite a friend</Text>
          {friends.state === 'loading' ? (
            <ActivityIndicator color={brand.ink} style={{ marginVertical: 16 }} />
          ) : friends.state === 'error' ? (
            <View style={s.stateBox}>
              <Text style={circle.small}>Couldn't load your friends.</Text>
              <Pressable onPress={() => { void loadFriends(); }} accessibilityRole="button" style={({ pressed }) => [circle.quietAct, circle.onSoft, pressed && circle.pressed]}>
                <Text style={circle.quietActText}>Try again</Text>
              </Pressable>
            </View>
          ) : (() => {
            const candidates = friends.data.filter((f) => !memberIds.has(f.id) && !hidden(f.id));
            if (candidates.length === 0) {
              return <Text style={circle.small}>Every friend you have is already in your circle, or you have no friends on Rumazi yet.</Text>;
            }
            return candidates.map((f) => (
              <Row
                key={f.id}
                user={f}
                action={invited.has(f.id) ? (
                  <View style={s.invitedPill}>
                    <Check size={18} strokeWidth={2.6} color={brand.ink} />
                    <Text style={circle.quietActText}>Invited</Text>
                  </View>
                ) : (
                  <Pressable
                    style={({ pressed }) => [circle.act, pressed && circle.pressed]}
                    onPress={() => { void invite(f); }}
                    disabled={invitingId !== null}
                    accessibilityRole="button"
                    accessibilityLabel={`Invite ${primaryIdentityText({ name: f.name, handle: f.handle })} to your circle`} accessibilityState={{ busy: invitingId === f.id }}
                    testID={`circle-invite-${f.id}`}
                  >
                    {invitingId === f.id
                      ? <ActivityIndicator size="small" color={brand.paper} />
                      : <Text style={circle.actText}>Invite</Text>}
                  </Pressable>
                )}
              />
            ));
          })()}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  card: { marginHorizontal: EDGE, marginTop: 28, gap: 2 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 6 },
  title: { ...circle.title, flex: 1 },
  stateBox: { alignItems: 'flex-start', gap: 10 },
  invitedPill: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6 },
  picker: { ...circle.panel, marginHorizontal: 0, marginTop: 10, gap: 2 },
  pickerLabel: { ...circle.title, fontSize: 17, lineHeight: 22, marginBottom: 4 },
});
