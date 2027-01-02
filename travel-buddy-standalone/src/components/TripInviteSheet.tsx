/**
 * TripInviteSheet
 *
 * Bottom sheet that lets the trip owner invite people from their circle
 * directly from the trip detail screen without navigating away.
 *
 * Shows the user's FULL circle in three labelled sections:
 *   • "On this trip"  — circle members who are accepted trip members
 *   • "Invite sent"   — circle members with a pending invite (server + local)
 *   • "Your circle"   — remaining circle members available to invite
 *
 * Tapping "Invite" calls POST /api/trips/:tripId/invite and fires a toast.
 * The sheet stays open so multiple invites can be sent in sequence.
 */
import React, { useEffect, useState, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
  Image, TextInput, ScrollView,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { Avatar as SharedAvatar } from './ui/Avatar.tsx';
import { UserPlus, X, Search, Check } from 'lucide-react-native';
import {
  completeTripRoster, getTripInvitableUsers, getTripMembers, sendTripInvite, tripInviteOutcome, type FriendUser,
} from '../services/friends.ts';
import { intentKey } from '../features/trips/shared/tripApi.ts';
import { useNotificationScope, useNotificationState } from '../hooks/useNotificationScope.ts';
import { showNotificationToast } from './NotificationToast.tsx';
import { avatar, space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { SheetHead, choice, field, people, sheet } from './ui/formKit.tsx'; import { handleUnderName, primaryIdentityText } from '../lib/displayIdentity.ts';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';

interface Props {
  tripId: string;
  visible: boolean;
  onDismiss: () => void;
  /** Called each time an invite is successfully sent. Parent can use this to refresh the crew section. */
  onInviteSent?: () => void;
}

type InviteStatus = 'on_trip' | 'pending' | 'available';

interface CircleMember extends FriendUser {
  status: InviteStatus;
}

function Avatar({ user, size = avatar.s48 }: { user: FriendUser; size?: number }) {
  return <SharedAvatar uri={user.avatarUrl} name={primaryIdentityText(user)} size={size} />;
}

const EMPTY_MEMBERS: CircleMember[] = [];

export function TripInviteSheet({ tripId, visible, onDismiss, onInviteSent }: Props) {
  const scope = useNotificationScope(JSON.stringify([tripId, visible]));
  const sending = React.useRef<typeof scope | null>(null);
  const eligible = React.useRef(new Set<FriendUser>());
  const attempts = React.useMemo(() => new Map<string,string>(), [scope]);
  const reads = React.useRef(0);
  const [loading, setLoading] = useState(false);
  const [members, setMembers] = useNotificationState(scope, EMPTY_MEMBERS);
  const [loaded, setLoaded] = useState(false);
  const [search, updateSearch] = useNotificationState(scope, '');
  const setSearch = (term: string) => updateSearch(() => term);
  const [invitingId, setInvitingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadKey, setLoadKey] = useState(0); // increment to force reload

  const load = useCallback(async () => {
    if (!scope.isCurrent()) return;
    eligible.current.clear();
    const sequence = ++reads.current;
    const isCurrent = () => scope.isCurrent() && reads.current === sequence;
    setLoading(true);
    setLoadError(null);
    const [invitableRes, membersRes] = await Promise.all([
      getTripInvitableUsers(tripId, {isCurrent}),
      getTripMembers(tripId, {isCurrent}),
    ]);
    if (!isCurrent()) return;
    setLoading(false);
    setLoaded(true);

    const people = invitableRes.data;
    const roster = membersRes.data;
    if (!invitableRes.ok || !membersRes.ok || !completeTripRoster(roster)
        || !Array.isArray(people?.groupMembers) || !Array.isArray(people.otherFollowers)) {
      setLoadError('Could not load your circle. Tap retry to try again.');
      return;
    }
    // Only display profiles returned by the block-filtered picker. The second
    // read can rule out inviting someone whose membership just changed.
    const invited = new Set(roster.invited.map(person => person.id));
    const accepted = new Set([...roster.members, ...people.groupMembers].map(person => person?.id));
    const seen = new Set([scope.owner?.ownerId]);
    const result: CircleMember[] = [];
    for (const user of [...people.groupMembers, ...people.otherFollowers]) {
      if (!user?.id || seen.has(user.id)) continue;
      seen.add(user.id);
      if (accepted.has(user.id) && invited.has(user.id)) {
        setLoadError('The guest list changed. Check it again.');
        return;
      }
      const status = accepted.has(user.id) ? 'on_trip' : invited.has(user.id) ? 'pending' : 'available';
      result.push({...user, status});
    }
    eligible.current = new Set(result.filter(person => person.status === 'available'));
    setMembers(() => result);
  }, [tripId, scope, setMembers]);

  useEffect(() => {
    setInvitingId(null);
    if (visible) {
      void load();
    } else {
      setLoaded(false);
      setMembers(() => EMPTY_MEMBERS);
      setLoadError(null);
    }
  }, [visible, loadKey, load, setMembers]);

  async function handleInvite(user: FriendUser) {
    const owner = scope.owner;
    if (!owner || !scope.isCurrent() || invitingId || sending.current === scope || !eligible.current.delete(user)) return;
    sending.current = scope;
    setInvitingId(user.id);
    const key = attempts.get(user.id) ?? intentKey('invite');
    attempts.set(user.id, key);
    const res = await sendTripInvite(tripId, user.id, () => scope.isCurrent(), key);
    if (sending.current === scope) sending.current = null;
    if (!scope.isCurrent()) return;
    setInvitingId(null);

    const outcome = res.ok ? tripInviteOutcome(res.data, tripId, user.id) : 'unknown';
    if (outcome !== 'unknown') attempts.delete(user.id);
    if (outcome === 'member' || outcome === 'pending') {
      const status = outcome === 'pending' ? 'pending' : 'on_trip';
      setMembers(prev => prev.map(m => m.id === user.id ? { ...m, status } : m));
      return;
    }
    if (outcome === 'created') {
      // Promote row from "available" to "pending" in local state
      setMembers((prev) =>
        prev.map((m) => (m.id === user.id ? { ...m, status: 'pending' } : m)),
      );
      onInviteSent?.();
      showNotificationToast({
        id: `trip-invite-${user.id}-${Date.now()}`,
        userId: owner.ownerId,
        eventType: 'trip_invite_sent',
        title: 'Invitation sent',
        body: `${primaryIdentityText(user, 'Your friend')} has been invited to your trip`,
        priority: 'normal',
        category: 'trips',
        actionUrl: null,
        imageUrl: null,
        sourceType: null,
        sourceId: null,
        actorId: null,
        metadata: {},
        privacyLevel: 'standard',
        readAt: null,
        dismissedAt: null,
        expiresAt: null,
        createdAt: new Date().toISOString(),
      });
    } else {
      eligible.current.clear();
      setLoadError('Check the guest list before trying again.');
      showNotificationToast({
        id: `trip-invite-err-${user.id}-${Date.now()}`,
        userId: owner.ownerId,
        eventType: 'trip_invite_error',
        title: 'Invitation not confirmed',
        body: 'Check the guest list before trying again.',
        priority: 'important',
        category: 'trips',
        actionUrl: null,
        imageUrl: null,
        sourceType: null,
        sourceId: null,
        actorId: null,
        metadata: {},
        privacyLevel: 'standard',
        readAt: null,
        dismissedAt: null,
        expiresAt: null,
        createdAt: new Date().toISOString(),
      });
    }
  }

  const q = search.trim().toLowerCase();
  const filtered = q
    ? members.filter(
        (m) =>
          (m.name?.toLowerCase().includes(q) ||
            m.handle?.toLowerCase().includes(q)) ??
          false,
      )
    : members;

  const onTrip = filtered.filter((m) => m.status === 'on_trip');
  const pending = filtered.filter((m) => m.status === 'pending');
  const available = filtered.filter((m) => m.status === 'available');
  const hasAny = onTrip.length + pending.length + available.length > 0;

  return (
    <Modal visible={visible && scope.enabled} animationType="slide" transparent onRequestClose={onDismiss}>
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}>
      <Pressable accessible={false} tabIndex={-1} style={sheet.shade} onPress={onDismiss} />
      <View style={[sheet.body, s.sheet]}>

        {/* Header */}
        <SheetHead title="Invite to Trip" onClose={onDismiss} closeLabel="Close trip invitation" />
        <Text style={s.subtitle}>
          Pick people from your circle. The sheet stays open so you can
          invite multiple friends.
        </Text>

        {/* Search */}
        <View style={[field.box, field.row, people.search, s.searchRow]}>
          <Search size={20} strokeWidth={2.4} color={brand.ink} />
          <TextInput
            style={[field.typed, people.searchText]}
            placeholder="Search by name or handle" accessibilityLabel="Search by name or handle"
            placeholderTextColor={brand.secondary}
            value={search}
            onChangeText={setSearch}
            autoCorrect={false}
            autoCapitalize="none"
          />
          {search.length > 0 && (
            <Pressable accessibilityRole="button" accessibilityLabel="Clear invitee search" style={field.clear} onPress={() => setSearch('')} hitSlop={{ top: 13, right: 14, bottom: 13, left: 8 }}>
              <X size={16} strokeWidth={2.5} color={brand.ink} />
            </Pressable>
          )}
        </View>

        {/* Body */}
        {loading ? (
          <View style={people.state}>
            <ActivityIndicator color={brand.ink} />
            <Text style={people.stateText}>Loading your circle…</Text>
          </View>
        ) : loadError ? (
          <View style={people.state}>
            <Text style={people.stateText}>{loadError}</Text>
            <Pressable accessibilityRole="button"
              style={({ pressed }) => [people.act, pressed && choice.pressed]}
              onPress={() => {
                setLoaded(false);
                setLoadKey((k) => k + 1);
              }}
            >
              <Text style={people.actText}>{attempts.size ? 'Check guest list' : 'Retry'}</Text>
            </Pressable>
          </View>
        ) : (
          <ScrollView
            style={s.scroll}
            contentContainerStyle={s.scrollBody}
            keyboardShouldPersistTaps="handled"
          >
            {/* Available to invite */}
            {available.length > 0 && (
              <>
                <Text accessibilityRole="header" style={people.section}>Your circle</Text>
                {available.map((user) => (
                  <View key={user.id} style={people.row}>
                    <Avatar user={user} />
                    <View style={people.words}>
                      <Text style={people.name} numberOfLines={1}>
                        {primaryIdentityText(user)}
                      </Text>
                      {handleUnderName(user) ? (
                        <Text style={people.more} numberOfLines={1}>
                          {handleUnderName(user)}
                        </Text>
                      ) : null}
                    </View>
                    <Pressable accessibilityRole="button" accessibilityState={{ busy: invitingId === user.id, disabled: !!invitingId }}
                      style={({ pressed }) => [people.act, pressed && choice.pressed]}
                      onPress={() => handleInvite(user)}
                      disabled={!!invitingId}
                      accessibilityLabel={`Invite ${primaryIdentityText(user)}`}
                    >
                      {invitingId === user.id ? (
                        <ActivityIndicator size="small" color={brand.paper} />
                      ) : (
                        <>
                          <UserPlus size={17} strokeWidth={2.4} color={brand.paper} />
                          <Text style={people.actText}>Invite</Text>
                        </>
                      )}
                    </Pressable>
                  </View>
                ))}
              </>
            )}

            {/* Pending invites */}
            {pending.length > 0 && (
              <>
                <Text accessibilityRole="header" style={people.section}>Invite sent</Text>
                {pending.map((user) => (
                  <View key={user.id} style={people.row}>
                    <Avatar user={user} />
                    <View style={people.words}>
                      <Text style={people.name} numberOfLines={1}>
                        {primaryIdentityText(user)}
                      </Text>
                      {handleUnderName(user) ? (
                        <Text style={people.more} numberOfLines={1}>
                          {handleUnderName(user)}
                        </Text>
                      ) : null}
                    </View>
                    <View style={people.tag}>
                      <Check size={16} strokeWidth={2.6} color={brand.ink} />
                      <Text style={people.tagText}>Pending</Text>
                    </View>
                  </View>
                ))}
              </>
            )}

            {/* Already on the trip */}
            {onTrip.length > 0 && (
              <>
                <Text accessibilityRole="header" style={people.section}>On this trip</Text>
                {onTrip.map((user) => (
                  <View key={user.id} style={people.row}>
                    <Avatar user={user} />
                    <View style={people.words}>
                      <Text style={people.name} numberOfLines={1}>
                        {primaryIdentityText(user)}
                      </Text>
                      {handleUnderName(user) ? (
                        <Text style={people.more} numberOfLines={1}>
                          {handleUnderName(user)}
                        </Text>
                      ) : null}
                    </View>
                    <View style={people.tag}>
                      <Text style={people.tagText}>On trip</Text>
                    </View>
                  </View>
                ))}
              </>
            )}

            {/* Empty state */}
            {!hasAny && loaded && (
              <View style={people.state}>
                <Text style={people.stateTitle}>
                  {q ? 'No matches' : 'No circle members yet'}
                </Text>
                <Text style={people.stateText}>
                  {q
                    ? 'Try a different name or handle.'
                    : 'Follow people on Rumazi to invite them to your trips.'}
                </Text>
              </View>
            )}
          </ScrollView>
        )}
      </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const s = StyleSheet.create({
  sheet: { paddingBottom: 36, maxHeight: '86%' },
  subtitle: { ...field.hint, fontSize: 15, lineHeight: 21, marginTop: -6, marginBottom: space.lg, paddingHorizontal: 20 },
  searchRow: { marginHorizontal: 20 },
  scroll: { flexGrow: 0 },
  scrollBody: { paddingHorizontal: 20, paddingBottom: space.md },
});
