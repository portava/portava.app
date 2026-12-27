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
import { color, space, radius, type as t, avatar } from '../theme/tokens.ts';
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

function PersonAvatar({ user, size = 36 }: { user: FriendUser; size?: number }) {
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
    <Pressable style={s.row} disabled={!user.handle} onPress={onOpen}
      accessibilityRole="button" accessibilityState={{ disabled: !user.handle }}
      accessibilityHint={user.handle ? 'Opens the profile' : undefined}>
      <PersonAvatar user={user} />
      <View style={s.rowMeta}>
        <View style={s.rowNameRow}>
          <Text style={s.rowName} numberOfLines={1}>{primaryIdentityText({ name: user.name, handle: user.handle })}</Text>
          {user.verified ? <VerifiedStamp size="sm" /> : null}
        </View>
        {secondaryIdentityText({ name: user.name, handle: user.handle }) ? <Text style={s.rowHandle} numberOfLines={1}>{secondaryIdentityText({ name: user.name, handle: user.handle })}</Text> : null}
        {reason ? <Text style={s.rowReason} numberOfLines={1}>{reason}</Text> : null}
      </View>
      {badge ? (
        <View style={[
          s.badge,
          badgeKind === 'owner' && s.badgeOwner,
          badgeKind === 'pending' && s.badgePending,
        ]}>
          {badgeKind === 'owner' && <Crown size={10} color={color.signal} />}
          <Text style={[
            s.badgeText,
            badgeKind === 'owner' && s.badgeTextOwner,
            badgeKind === 'pending' && s.badgeTextPending,
          ]}>{badge}</Text>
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
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onDismiss} />
      <View style={s.sheet}>
        <View style={s.handle} />

        <View style={s.head}>
          <Text style={s.title}>{sheetTitle}</Text>
          {!loading && !membersError && (
            <Text style={s.count}>{totalCount} {totalCount === 1 ? 'member' : 'members'}</Text>
          )}
          <View style={{ flex: 1 }} />
          <Pressable accessibilityRole="button" accessibilityLabel="Close trip members" onPress={onDismiss} hitSlop={12}><X size={20} color={color.ink} /></Pressable>
        </View>

        {loading ? (
          <View style={s.center}><ActivityIndicator color={color.signal} /></View>
        ) : membersError ? (
          <View style={s.center}>
            <Text style={s.errorText}>Couldn't load the members.</Text>
            <Pressable style={s.inviteBtn} onPress={() => type === 'trip' ? void guests.reload() : setReloadKey(k => k + 1)} accessibilityRole="button">
              <Text style={s.inviteBtnText}>Try again</Text>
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
                <Text style={s.sectionLabel}>Invited</Text>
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
              <View>
                <Text accessibilityRole="alert" style={s.errorText}>Invitation not confirmed.</Text>
                <Pressable accessibilityRole="button" onPress={() => { closePicker(); void guests.reload(); }}>
                  <Text style={s.rowName}>Check guest list</Text>
                </Pressable>
              </View>
            )}
            {canInvite && !pickerOpen && !guests.uncertain && (
              <Pressable accessibilityRole="button" style={s.inviteBtn} onPress={() => setPickerOpen(true)}>
                <UserPlus size={16} color={color.onInk} />
                <Text style={s.inviteBtnText}>Invite a friend</Text>
              </Pressable>
            )}

            {canInvite && pickerOpen && !guests.uncertain && (
              <View style={s.picker}>
                <View style={s.searchRow}>
                  <Search size={14} color={color.mute} />
                  <TextInput
                    style={s.searchInput}
                    placeholder="Search friends" accessibilityLabel="Search friends"
                    placeholderTextColor={color.mute}
                    value={search}
                    onChangeText={setSearch}
                    autoCorrect={false}
                  />
                  <Pressable accessibilityRole="button" onPress={closePicker} disabled={!!invitingId} accessibilityLabel="Close invite picker" hitSlop={{ top: 14, right: 20, bottom: 14, left: 8 }}>
                    <X size={16} color={color.mute} />
                  </Pressable>
                </View>

                {candidatesLoading ? (
                  <View style={s.center}><ActivityIndicator color={color.signal} /></View>
                ) : candidatesError ? (
                  <View>
                    <Text style={s.errorText}>Couldn't load your friends.</Text>
                    <Pressable onPress={() => { setCandidatesError(false); setCandidatesLoaded(false); }} accessibilityRole="button" hitSlop={8}>
                      <Text style={s.rowReason}>Try again</Text>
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
                      style={s.candidateRow}
                      onPress={() => void guests.invite(c, () => ticket === generation.current)}
                      accessibilityRole="button" accessibilityLabel={`Invite ${primaryIdentityText({ name: c.name, handle: c.handle })}`} accessibilityValue={spokenValue(secondaryIdentityText({ name: c.name, handle: c.handle }))} accessibilityState={{ busy: invitingId === c.id }}
                      disabled={!!invitingId}
                    >
                      <PersonAvatar user={c} size={32} />
                      <View style={s.rowMeta}>
                        <Text style={s.rowName} numberOfLines={1}>{primaryIdentityText({ name: c.name, handle: c.handle })}</Text>
                        {secondaryIdentityText({ name: c.name, handle: c.handle }) ? <Text style={s.rowHandle} numberOfLines={1}>{secondaryIdentityText({ name: c.name, handle: c.handle })}</Text> : null}
                      </View>
                      {invitingId === c.id ? (
                        <ActivityIndicator size="small" color={color.signal} />
                      ) : (
                        <View style={s.candidateAdd}>
                          <UserPlus size={14} color={color.signal} />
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
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: space.lg,
    paddingBottom: 34,
    paddingTop: space.sm,
    maxHeight: '80%',
  },
  handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: color.haze, alignSelf: 'center', marginBottom: space.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
  title: { ...t.bodyStrong, color: color.ink, fontWeight: '700' },
  count: { ...t.stamp, fontFamily: 'Courier', color: color.mute, fontSize: 11 },
  center: { paddingVertical: space.xl, alignItems: 'center' },
  scroll: { flexGrow: 0 },
  scrollBody: { paddingBottom: space.md },

  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 10 },
  rowMeta: { flex: 1, minWidth: 0 },
  rowNameRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 3 },
  rowName: { ...t.body, color: color.ink, fontWeight: '600', flexShrink: 1 },
  rowHandle: { ...t.small, color: color.mute, fontSize: 12 },
  rowReason: { fontSize: 11, color: color.signal, marginTop: 1 },


  badge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.pill, borderWidth: 1 },
  badgeOwner: { borderColor: color.signal, backgroundColor: color.paper },
  badgePending: { borderColor: color.haze, backgroundColor: color.paper },
  badgeText: { ...t.small, fontWeight: '700', fontSize: 10 },
  badgeTextOwner: { color: color.signal },
  badgeTextPending: { color: color.mute },

  sectionLabel: { ...t.stamp, fontFamily: 'Courier', color: color.mute, fontSize: 11, letterSpacing: 0.5, marginTop: space.md, marginBottom: 2, textTransform: 'uppercase' },
  emptyNote: { ...t.small, color: color.mute, fontStyle: 'italic', paddingVertical: space.md },

  inviteBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
    backgroundColor: color.signal, borderRadius: radius.md, paddingVertical: 12, marginTop: space.md,
  },
  inviteBtnText: { ...t.body, color: color.onInk, fontWeight: '700' },

  picker: { marginTop: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.haze, paddingTop: space.md },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
    paddingHorizontal: space.md, paddingVertical: 8, marginBottom: space.sm,
  },
  searchInput: { flex: 1, ...t.body, lineHeight: undefined, minHeight: 22, color: color.ink, padding: 0 },
  errorText: { ...t.small, color: '#DC2626', marginBottom: space.sm },
  candidateRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 8 },
  candidateAdd: {
    width: avatar.s30, height: avatar.s30, borderRadius: avatar.s30 / 2, borderWidth: 1, borderColor: color.signal,
    alignItems: 'center', justifyContent: 'center',
  },
});
