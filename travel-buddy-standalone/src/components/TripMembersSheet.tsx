/**
 * TripMembersSheet — bottom sheet listing the members of a trip or circle chat.
 *
 * - Lists current members (owner gets an "Owner" badge).
 * - Trip owners get an "Invite a friend" action that opens an inline picker
 *   pre-filtered to friends not already in the trip (otherFollowers from
 *   getTripInvitableUsers). Tapping a friend sends a trip invite immediately.
 * - Freshly invited friends move into an "Invited" section with a "Pending"
 *   badge until they accept.
 * - Circle chats reuse the same member list but never show the invite action
 *   (circles have their own membership flow).
 */
import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator, Image,
  TextInput, ScrollView,
} from 'react-native'; import { Modal } from './ui/Modal.tsx';
import { Avatar } from './ui/Avatar.tsx';
import { UserPlus, X, Search, Check, Crown } from 'lucide-react-native';
import { useSession } from '../context/SessionContext.tsx';
import {
  getCircleMembers, getTripInvitableUsers,
  type FriendUser,
} from '../services/friends.ts';
import { useNotificationScope, type NotificationScope } from '../hooks/useNotificationScope.ts';
import { useTripGuestList } from '../features/trips/shared/useTripGuestList.ts';
import { avatar, space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { choice, field, people, sheet } from './ui/formKit.tsx';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { closeThenNavigate } from '../lib/deferredNavigate.ts'; import { spokenValue } from '../lib/spokenValue.ts';

interface Props {
  type: 'trip' | 'circle';
  id: string;
  title?: string;
  onDismiss: () => void;
}

function PersonAvatar({ user, size = avatar.s48 }: { user: FriendUser; size?: number }) {
  return (
    <Avatar
      uri={user.avatarUrl}
      name={primaryIdentityText({ name: user.name, handle: user.handle }).replace(/^@/, '')}
      size={size}
    />
  );
}

function memberReason(user: FriendUser): string | null {
  if (user.followsYou && user.youFollow) return 'Mutual';
  if (user.followsYou) return 'Follows you';
  if (user.youFollow) return 'You follow';
  return null;
}

function MemberRow({
  user, badge, badgeKind, onOpen,
}: { user: FriendUser; badge?: string; badgeKind?: 'owner' | 'pending'; onOpen: () => void }) {
  const reason = memberReason(user);
  return (
    <Pressable style={({ pressed }) => [people.row, pressed && choice.pressed]} disabled={!user.handle} onPress={onOpen}
      accessibilityRole="button" accessibilityState={{ disabled: !user.handle }}
      accessibilityHint={user.handle ? 'Opens the profile' : undefined}>
      <PersonAvatar user={user} />
      <View style={people.words}>
        <View style={s.rowNameRow}>
          <Text style={people.name} numberOfLines={1}>{primaryIdentityText({ name: user.name, handle: user.handle })}</Text>
          {user.verified ? <VerifiedStamp size="sm" /> : null}
        </View>
        {secondaryIdentityText({ name: user.name, handle: user.handle }) ? <Text style={people.more} numberOfLines={1}>{secondaryIdentityText({ name: user.name, handle: user.handle })}</Text> : null}
        {reason ? <Text style={people.more} numberOfLines={1}>{reason}</Text> : null}
      </View>
      {badge ? (
        <View style={[people.tag, badgeKind === 'owner' && choice.on]}>
          {badgeKind === 'owner' && <Crown size={15} strokeWidth={2.3} color={brand.orange} />}
          <Text style={[people.tagText, badgeKind === 'owner' && choice.textOn]}>{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

export function TripMembersSheet(props: Props) {
  'use no memo'; const { userId } = useSession();
  const scope = useNotificationScope(JSON.stringify([props.type, props.id, userId]));
  if (!scope.isCurrent() || scope.owner?.ownerId !== userId) return null;
  return <Members key={scope.key} {...props} scope={scope} />;
}

function Members({ type, id, title, onDismiss, scope }: Props & { scope: NotificationScope }) {
  const guests = useTripGuestList(type === 'trip' ? id : undefined, scope);
  const [circleLoading, setCircleLoading] = useState(true);
  const [circle, setCircle] = useState<FriendUser[] | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const loading = type === 'trip' ? guests.loading : circleLoading;
  const members = type === 'trip' ? guests.members : circle ?? [];
  const membersError = type === 'trip' ? guests.failed : !circle;
  const ownerId = guests.trip?.ownerId;
  const { canInvite, invited, sending: invitingId } = guests;
  useEffect(() => {
    if (type !== 'circle') return;
    let cancelled = false;
    setCircleLoading(true);
    const isCurrent = () => !cancelled && scope.isCurrent();
    void getCircleMembers(id, {isCurrent}).then(result => {
      if (!isCurrent()) return;
      setCircle(result.ok && Array.isArray(result.data?.members) ? result.data.members : null);
      setCircleLoading(false);
    });
    return () => { cancelled = true; };
  }, [type, id, scope, reloadKey]);

  // Invite picker state
  const [pickerOpen, setPickerOpen] = useState(false);
  const [candidates, setCandidates] = useState<FriendUser[]>([]);
  const [candidatesLoading, setCandidatesLoading] = useState(false);
  const [candidatesLoaded, setCandidatesLoaded] = useState(false);
  const [search, setSearch] = useState('');
  const [candidatesError, setCandidatesError] = useState(false);
  const generation = useRef(0);
  const ticket = generation.current;
  function closePicker() {
    generation.current++;
    setPickerOpen(false);
    setCandidates([]);
    setCandidatesLoaded(false);
    setCandidatesLoading(false);
    setCandidatesError(false);
    setSearch('');
  }

  // ── Load invite candidates (trip owners only) ──
  const loadCandidates = useCallback(async () => {
    if (!canInvite || !scope.isCurrent() || candidatesLoaded || candidatesLoading) return;
    setCandidatesLoading(true);
    const isCurrent = () => scope.isCurrent() && ticket === generation.current;
    const res = await getTripInvitableUsers(id, {isCurrent});
    if (!isCurrent()) return;
    if (res.ok && Array.isArray(res.data?.otherFollowers) && Array.isArray(res.data.groupMembers)) {
      const crew = new Set(res.data.groupMembers.map(person => person.id));
      const fresh = res.data.otherFollowers.filter(person => person?.id && !crew.has(person.id));
      setCandidates([...new Map(fresh.map(person => [person.id, person])).values()]);
    }
    else setCandidatesError(true);
    setCandidatesLoading(false);
    setCandidatesLoaded(true);
  }, [candidatesLoaded, candidatesLoading, id, canInvite, scope, ticket]);

  useEffect(() => {
    if (pickerOpen) loadCandidates();
  }, [pickerOpen, loadCandidates]);

  const available = candidates.filter(c => guests.canSelect(c.id));
  const q = search.trim().toLowerCase();
  const filteredCandidates = q
    ? available.filter((c) =>
        (c.name?.toLowerCase().includes(q) || c.handle?.toLowerCase().includes(q)) ?? false)
    : available;

  const openProfile = (user: FriendUser) => closeThenNavigate(onDismiss, `/u/${encodeURIComponent(user.handle!)}`);

  const sheetTitle = title ?? (type === 'trip' ? 'Trip members' : 'Circle members');
  // Backend excludes the caller from `members`, so add 1 for the current user.
  const totalCount = members.length + 1;

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onDismiss}>
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}>
      <Pressable accessible={false} tabIndex={-1} style={sheet.shade} onPress={onDismiss} />
      <View style={[sheet.body, s.sheet]}>

        <View style={sheet.head}>
          <View style={s.headWords}>
            <Text accessibilityRole="header" style={s.title}>{sheetTitle}</Text>
            {!loading && !membersError && (
              <Text style={people.more}>{totalCount} {totalCount === 1 ? 'member' : 'members'}</Text>
            )}
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Close trip members" onPress={onDismiss} style={({ pressed }) => [sheet.close, pressed && choice.pressed]} hitSlop={8}><X size={21} strokeWidth={2.3} color={brand.ink} /></Pressable>
        </View>

        {loading ? (
          <View style={people.state}><ActivityIndicator color={brand.ink} /></View>
        ) : membersError ? (
          <View style={people.state}>
            <Text style={people.stateText}>Couldn't load the members.</Text>
            <Pressable style={({ pressed }) => [people.act, pressed && choice.pressed]} onPress={() => type === 'trip' ? void guests.reload() : setReloadKey(k => k + 1)} accessibilityRole="button">
              <Text style={people.actText}>Try again</Text>
            </Pressable>
          </View>
        ) : (
          <ScrollView style={s.scroll} contentContainerStyle={s.scrollBody} keyboardShouldPersistTaps="handled">
            {members.map((m) => (
              <MemberRow
                key={m.id}
                user={m}
                badge={ownerId && m.id === ownerId ? 'Owner' : undefined}
                badgeKind="owner"
                onOpen={() => openProfile(m)}
              />
            ))}

            {type === 'trip' && invited.length > 0 && (
              <>
                <Text accessibilityRole="header" style={people.section}>Invited</Text>
                {invited.map((u) => (
                  <MemberRow key={u.id} user={u} badge="Pending" badgeKind="pending" onOpen={() => openProfile(u)} />
                ))}
              </>
            )}

            {members.length === 0 && invited.length === 0 && (
              <Text style={s.emptyNote}>No members yet.</Text>
            )}

            {/* ── Invite action (trip owners only) ── */}
            {guests.uncertain && (
              <View style={s.unsure}>
                <Text accessibilityRole="alert" style={field.error}>Invitation not confirmed.</Text>
                <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.second, pressed && choice.pressed]} onPress={() => { closePicker(); void guests.reload(); }}>
                  <Text style={sheet.secondText}>Check guest list</Text>
                </Pressable>
              </View>
            )}
            {canInvite && !pickerOpen && !guests.uncertain && (
              <Pressable accessibilityRole="button" style={({ pressed }) => [sheet.main, s.invite, pressed && choice.pressed]} onPress={() => setPickerOpen(true)}>
                <UserPlus size={20} strokeWidth={2.3} color={brand.ink} />
                <Text style={sheet.mainText}>Invite a friend</Text>
              </Pressable>
            )}

            {canInvite && pickerOpen && !guests.uncertain && (
              <View style={s.picker}>
                <View style={[field.box, field.row, people.search]}>
                  <Search size={20} strokeWidth={2.4} color={brand.ink} />
                  <TextInput
                    style={[field.typed, people.searchText]}
                    placeholder="Search friends" accessibilityLabel="Search friends"
                    placeholderTextColor={brand.secondary}
                    value={search}
                    onChangeText={setSearch}
                    autoCorrect={false}
                  />
                  <Pressable accessibilityRole="button" onPress={closePicker} disabled={!!invitingId} accessibilityLabel="Close invite picker" accessibilityState={{ disabled: !!invitingId }} style={field.clear} hitSlop={{ top: 13, right: 14, bottom: 13, left: 8 }}>
                    <X size={16} strokeWidth={2.5} color={brand.ink} />
                  </Pressable>
                </View>

                {candidatesLoading ? (
                  <View style={people.state}><ActivityIndicator color={brand.ink} /></View>
                ) : candidatesError ? (
                  <View style={people.state}>
                    <Text style={people.stateText}>Couldn't load your friends.</Text>
                    <Pressable style={({ pressed }) => [people.act, pressed && choice.pressed]} onPress={() => { setCandidatesError(false); setCandidatesLoaded(false); }} accessibilityRole="button" hitSlop={8}>
                      <Text style={people.actText}>Try again</Text>
                    </Pressable>
                  </View>
                ) : filteredCandidates.length === 0 ? (
                  <Text style={s.emptyNote}>
                    {candidatesLoaded
                      ? (q ? 'No friends match your search.' : 'No friends left to invite.')
                      : ''}
                  </Text>
                ) : (
                  filteredCandidates.map((c) => (
                    <Pressable
                      key={c.id}
                      style={({ pressed }) => [people.row, pressed && choice.pressed]}
                      onPress={() => void guests.invite(c, () => ticket === generation.current)}
                      accessibilityRole="button" accessibilityLabel={`Invite ${primaryIdentityText({ name: c.name, handle: c.handle })}`} accessibilityValue={spokenValue(secondaryIdentityText({ name: c.name, handle: c.handle }))} accessibilityState={{ busy: invitingId === c.id, disabled: !!invitingId }}
                      disabled={!!invitingId}
                    >
                      <PersonAvatar user={c} />
                      <View style={people.words}>
                        <Text style={people.name} numberOfLines={1}>{primaryIdentityText({ name: c.name, handle: c.handle })}</Text>
                        {secondaryIdentityText({ name: c.name, handle: c.handle }) ? <Text style={people.more} numberOfLines={1}>{secondaryIdentityText({ name: c.name, handle: c.handle })}</Text> : null}
                      </View>
                      {invitingId === c.id ? (
                        <ActivityIndicator size="small" color={brand.ink} />
                      ) : (
                        <View style={s.candidateAdd}>
                          <UserPlus size={19} strokeWidth={2.3} color={brand.paper} />
                        </View>
                      )}
                    </Pressable>
                  ))
                )}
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
  sheet: { paddingBottom: 34, maxHeight: '86%' },
  headWords: { flex: 1 },
  title: { ...sheet.title, flex: undefined },
  scroll: { flexGrow: 0 },
  scrollBody: { paddingHorizontal: 20, paddingBottom: space.md },
  rowNameRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  emptyNote: { ...people.stateText, textAlign: 'left', paddingVertical: space.md },
  unsure: { gap: space.md, marginTop: space.md },
  invite: { marginTop: space.md },
  picker: { marginTop: space.lg },
  candidateAdd: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
});
