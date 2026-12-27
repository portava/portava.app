/**
 * HostDashboardPanel — slide-up panel for event hosts.
 *
 * Tabs:
 *   - Requests  — approve / deny join requests
 *   - Attendees — view Going list, remove/ban/promote
 *   - Waitlist  — waitlist order
 *   - Controls  — event state controls, post pinned update (cancel / complete through their own routes)
 *   Attendance (check-ins, confirm / no-show) and Co-hosts: src/components/events/ (PLAT-F26, PLAT-F28). */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, ScrollView,
  ActivityIndicator, Alert, TextInput,
} from 'react-native'; import { FormScrollView } from './ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { X, Check, X as XIcon, UserMinus, UserX, Crown, Shield, Clock, Sparkles } from 'lucide-react-native';
import {
  getJoinRequests, reviewJoinRequest, assignEventRole, removeEventRole, removeEventCohost,
  postEventUpdate, updateEvent, getEventWaitlist,
  postponeEvent, archiveEvent, closeRsvps, reopenRsvps, inviteUserToEvent, completeEvent,
  type ApiResult, type EventDetail, type JoinRequest, type WaitlistEntry,
} from '../services/events.ts';
import { searchUsers, type TravelerSearchResult } from '../services/follows.ts';
import { Avatar } from './ui.tsx';
import { color, space, radius, type as t, avatar } from '../theme/tokens.ts'; import { handleUnderName, primaryIdentityText } from '../lib/displayIdentity.ts';
import { useFeatureFlags } from '../context/FeatureFlagsContext.tsx';
import { GenerateHeaderSheet } from './events/GenerateHeaderSheet.tsx'; import { EventAttendancePanel } from './events/EventAttendancePanel.tsx'; import { EventCohostsPanel } from './events/EventCohostsPanel.tsx'; import { EventCancelControl } from './events/EventCancelControl.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts'; import { changeFailure, confirmsChange } from '../lib/hostChange.ts';
import { SmallButton } from './ui/SmallButton.tsx';

interface Props {
  event: EventDetail;
  onDismiss: () => void;
  onRefresh: () => void;
  /** Opens the event editor (title, time, place, cover, settings). */
  onEdit?: () => void;
}

type Tab = 'requests' | 'attendees' | 'attendance' | 'cohosts' | 'waitlist' | 'invite' | 'controls';

const ROLE_NAME = { co_host: 'co-host', moderator: 'moderator' } as const;

function travelerLabel(person: {displayName: string | null; handle: string | null} | null, index: number) {
  return primaryIdentityText(person, `Traveler ${index + 1}`);
}

export function HostDashboardPanel(props: Props) {
  // The event route keys by viewer. A host can become a co-host without
  // leaving this route, so retire its queues and open confirmations too.
  const { event } = props;
  return <HostDashboard key={JSON.stringify([event.id, event.hostId, event.isHost, event.myRole])} {...props} />;
}

function HostDashboard({ event, onDismiss, onRefresh, onEdit }: Props) {
  const [tab, setTab] = useState<Tab>('requests');
  const [requests, setRequests] = useState<JoinRequest[]>([]);
  const [requestsLoading, setRequestsLoading] = useState(true);
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [waitlistLoading, setWaitlistLoading] = useState(true);
  const [requestsFailed, setRequestsFailed] = useState(false);
  const [waitlistFailed, setWaitlistFailed] = useState(false);
  const waitlistRead = useRef(0);
  const requestRead = useRef(0);
  const [deciding, setDeciding] = useState<string | null>(null);
  const decisionLock = useRef(false);
  const mounted = useRef(false);
  const canAssign = event.myRole === 'host' || (event.myRole == null && event.isHost);
  // The list above them shows a few of the people going. Whoever else holds a role can lose it here.
  const otherHolders = canAssign
    ? (event.roleHolders ?? []).filter((h) => h.id !== event.hostId && !event.goingAttendees.some((a) => a.id === h.id))
    : [];
  const roster = useRef({ tab, attendees: event.goingAttendees, waitlist });
  useLayoutEffect(() => {
    roster.current = { tab, attendees: event.goingAttendees, waitlist };
  }, [tab, event.goingAttendees, waitlist]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [updateBody, setUpdateBody] = useState('');
  const [posting, setPosting] = useState(false);
  // Invite tab
  const [inviteQuery, setInviteQuery]     = useState('');
  const [inviteResults, setInviteResults] = useState<TravelerSearchResult[]>([]);
  const [inviteSearching, setInviteSearching] = useState(false); const [inviteFailed, setInviteFailed] = useState(false); const inviteSeqRef = useRef(0); // census-discovery §106 (tm-people): the last search's read failed; the generation of the latest search
  const [inviteSending, setInviteSending]   = useState<string | null>(null);
  const [invitedIds, setInvitedIds]         = useState<Set<string>>(new Set());
  // AI header image generation
  const { isEnabled } = useFeatureFlags();
  const aiHeadersEnabled = isEnabled('ai_event_headers_enabled'); const startTransitionOn = isEnabled('event_start_transition_enabled'); // PATCH cannot write `started` (server refuses by name); only the scheduler behind this flag starts an event
  const [generateSheetVisible, setGenerateSheetVisible] = useState(false);

  useEffect(() => {
    loadRequests();
  }, [event.id]);

  useEffect(() => {
    if (tab !== 'waitlist') return;
    void loadWaitlist();
    return () => { waitlistRead.current++; };
  }, [tab, event.id]);

  async function loadWaitlist() {
    const ticket = ++waitlistRead.current;
    setWaitlistLoading(true);
    setWaitlist([]);
    const res = await getEventWaitlist(event.id).catch(() => null);
    if (!mounted.current || ticket !== waitlistRead.current) return;
    const rows = res?.ok ? res.data?.waitlist : null;
    setWaitlistFailed(!Array.isArray(rows));
    setWaitlist(Array.isArray(rows) ? rows : []);
    setWaitlistLoading(false);
  }

  async function loadRequests() {
    const ticket = ++requestRead.current;
    setRequestsLoading(true);
    const res = await getJoinRequests(event.id).catch(() => null);
    if (!mounted.current || ticket !== requestRead.current) return;
    const rows = res?.ok ? res.data?.requests : null;
    setRequestsFailed(!Array.isArray(rows));
    setRequests(Array.isArray(rows) ? rows : []);
    setRequestsLoading(false);
    return Array.isArray(rows) ? rows : null;
  }

  // Lock before awaiting. A double tap in one render must not send two
  // conflicting decisions. A lost acknowledgement never retries a write.
  async function decide(userId: string, failure: string, send: () => Promise<void>) {
    if (decisionLock.current || !mounted.current) return;
    decisionLock.current = true;
    setDeciding(userId);
    try {
      await send();
    } catch {
      if (mounted.current) Alert.alert(failure, 'Reopen the dashboard to check the result.');
    } finally {
      decisionLock.current = false;
      if (mounted.current) setDeciding(null);
    }
  }

  function handleReview(userId: string, action: 'approve' | 'deny') {
    return decide(userId, 'Decision not confirmed', async () => {
      const res = await reviewJoinRequest(event.id, userId, action);
      if (!mounted.current) return;
      if (!res.ok || res.data?.ok !== true || res.data.action !== action) {
        Alert.alert('Decision not confirmed', errorCopy(res.message, 'Reopen the dashboard to check the request.'));
        return;
      }
      const { eventId, userId: person } = res.data;
      if (eventId === event.id && person === userId) {
        setRequests((prev) => prev.filter((r) => r.userId !== userId));
      } else {
        // An older server names neither: its answer counts when the request no longer waits. The decision is not sent again.
        const waiting = await loadRequests();
        if (!mounted.current) return;
        if (eventId !== undefined || person !== undefined || !waiting || waiting.some((r) => r.userId === userId)) {
          Alert.alert('Decision not confirmed', UNCONFIRMED_CHANGE);
          return;
        }
      }
      if (action === 'approve') onRefresh();
    });
  }

  function changeRole(userId: string, role: 'co_host' | 'moderator' | 'banned') {
    const current = roster.current;
    const stillListed = current.tab === 'attendees'
      ? current.attendees.some(a => a.id === userId)
      : current.tab === 'waitlist' && role === 'banned' && current.waitlist.some(w => w.userId === userId);
    if (!canAssign || userId === event.hostId || !stillListed) return;
    return decide(userId, 'Role change not confirmed', async () => {
      const res = await assignEventRole(event.id, userId, role);
      if (!mounted.current) return;
      if (!res.ok || res.data?.ok !== true || res.data.userId !== userId || res.data.role !== role) {
        Alert.alert('Role change not confirmed', errorCopy(res.message, 'Reopen the dashboard to check this person’s role.'));
        return;
      }
      if (role === 'banned') {
        setWaitlist(previous => previous.filter(w => w.userId !== userId));
      } else {
        Alert.alert('Done', `User promoted to ${role.replace('_', ' ')}`);
      }
      onRefresh();
    });
  }

  function handleBan(userId: string) {
    const current = roster.current;
    const index = current.tab === 'waitlist'
      ? current.waitlist.findIndex(w => w.userId === userId)
      : current.attendees.findIndex(a => a.id === userId);
    if (index < 0 || !mounted.current || decisionLock.current) return;
    const person = current.tab === 'waitlist' ? current.waitlist[index].user : current.attendees[index];
    Alert.alert(`Ban ${travelerLabel(person, index)}?`, 'This will remove them from the event and prevent them from rejoining.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Ban', style: 'destructive', onPress: () => { void changeRole(userId, 'banned'); } },
    ]);
  }

  function handlePromote(userId: string, role: 'co_host' | 'moderator') {
    return changeRole(userId, role);
  }

  // The way back from handlePromote. A co-host may hold rights of their own,
  // and only the co-host route removes those together with the role.
  function handleRemoveRole(userId: string, role: 'co_host' | 'moderator') {
    return decide(userId, 'Role change not confirmed', async () => {
      const res = role === 'co_host' ? await removeEventCohost(event.id, userId) : await removeEventRole(event.id, userId);
      if (!mounted.current) return;
      if (confirmsChange(res, { eventId: event.id, userId })) { onRefresh(); return; }
      notDone(res, 'This role could not be removed. Please try again.', { title: 'Role change not confirmed' });
    });
  }

  function removeRoleButton(userId: string, name: string, role: 'co_host' | 'moderator') {
    return (
      <Pressable style={s.iconBtn}
        accessibilityRole="button" accessibilityLabel={`Remove ${name} as ${ROLE_NAME[role]}`}
        disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === userId }}
        onPress={() => handleRemoveRole(userId, role)} hitSlop={6}>
        <UserMinus size={15} color={color.mute} />
      </Pressable>
    );
  }

  async function handlePostUpdate() {
    if (!updateBody.trim()) return;
    setPosting(true);
    const body = updateBody.trim();
    const res = await postEventUpdate(event.id, body, true);
    setPosting(false);
    // With no answer the event would not load either, and the text would go with the dashboard.
    if (!confirmsChange(res, { eventId: event.id, body, pinned: true })) notDone(res, 'Your update was not posted. Please try again.', { reread: res.ok });
    else { setUpdateBody(''); Alert.alert('Posted!', 'Your pinned update has been sent to attendees.'); }
  }

  // Said of every change that its reply did not confirm. It may have happened
  // all the same, so the event is read again; a refusal changed nothing.
  function notDone(res: ApiResult<unknown>, failure: string, { title = 'Error', reread = true } = {}) {
    const text = changeFailure(res, failure);
    Alert.alert(title, text);
    if (reread && text === UNCONFIRMED_CHANGE) onRefresh();
  }

  async function handleStateChange(newState: 'open' | 'completed') {
    Alert.alert(newState === 'open' ? 'Open event to RSVPs' : 'Mark as completed', 'Are you sure?', [
      { text: 'No', style: 'cancel' },
      {
        text: 'Yes',
        onPress: async () => {
          const failure = 'The event could not be changed. Please try again.';
          if (newState === 'completed') { // POST /complete awards attendance trust, stamps and review prompts; PATCH skipped them
            const res = await completeEvent(event.id);
            if (confirmsChange(res, { eventId: event.id, state: 'completed' })) onRefresh(); else notDone(res, failure);
            return;
          }
          const res = await updateEvent(event.id, { state: 'open' }); // answers with the event itself, which may already be full
          if (res.ok && res.data?.id === event.id && ['open', 'full', 'waitlist'].includes(res.data.state)) onRefresh(); else notDone(res, failure);
        },
      },
    ]);
  }

  async function handlePostpone() {
    Alert.alert('Postpone event', 'This will revert the event to draft so you can reschedule it.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Postpone',
        onPress: async () => {
          const res = await postponeEvent(event.id);
          if (!confirmsChange(res, { eventId: event.id, state: 'draft' })) notDone(res, 'The event could not be postponed. Please try again.');
          else { Alert.alert('Postponed', 'Event moved to draft. Update the date and republish.'); onRefresh(); }
        },
      },
    ]);
  }

  async function handleArchive() {
    Alert.alert('Archive event', 'The event will be hidden from all browsing. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Archive', style: 'destructive',
        onPress: async () => {
          const res = await archiveEvent(event.id);
          if (!confirmsChange(res, { eventId: event.id, state: 'archived' })) notDone(res, 'The event could not be archived. Please try again.');
          else onRefresh();
        },
      },
    ]);
  }

  async function handleToggleRsvp() {
    const isOpen = !event.rsvpClosed;
    const res = isOpen ? await closeRsvps(event.id) : await reopenRsvps(event.id);
    if (!confirmsChange(res, { eventId: event.id, rsvpClosed: isOpen })) notDone(res, 'RSVPs could not be opened or closed. Please try again.');
    else onRefresh();
  }

  async function handleInviteSearch(query: string) {
    setInviteQuery(query); const seq = ++inviteSeqRef.current; setInviteFailed(false);
    if (query.trim().length < 2) { setInviteResults([]); setInviteSearching(false); return; }
    setInviteSearching(true);
    const res = await searchUsers(query.trim()); if (seq !== inviteSeqRef.current) return; // only the latest request writes the list
    if (res.ok && res.data) setInviteResults(res.data); else { setInviteResults([]); setInviteFailed(true); } // a failed read is neither the last query's people nor "No users found"
    setInviteSearching(false);
  }

  async function handleSendInvite(userId: string) {
    setInviteSending(userId);
    const res = await inviteUserToEvent(event.id, userId);
    setInviteSending(null);
    // The event does not say who was invited, and a read that fails closes the dashboard.
    if (!confirmsChange(res, { eventId: event.id, userId })) notDone(res, 'Could not send invite', { reread: false });
    else setInvitedIds((prev) => new Set([...prev, userId]));
  }

  const TABS: { key: Tab; label: string }[] = [
    { key: 'requests',  label: `Requests${requests.length ? ` (${requests.length})` : ''}` },
    { key: 'attendees', label: 'Attendees' }, { key: 'attendance', label: 'Attendance' }, { key: 'cohosts', label: 'Co-hosts' },
    { key: 'waitlist',  label: 'Waitlist' },
    { key: 'invite',    label: 'Invite' },
    { key: 'controls',  label: 'Controls' },
  ];

  return (
    <KeyboardSafeScrollView style={s.kav}>
      <View style={s.backdrop}>
        <View style={s.panel}>
          {/* Header */}
          <View style={s.head}>
            <Text style={s.headTitle}>Host Dashboard</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close host dashboard" onPress={onDismiss} hitSlop={12}><X size={20} color={color.ink} /></Pressable>
          </View>

          {/* Tabs */}
          <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={s.tabs} contentContainerStyle={s.tabsContent}>
            {TABS.map((tb) => (
              <Pressable
                key={tb.key}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === tb.key }}
                style={[s.tab, tab === tb.key && s.tabActive]}
                onPress={() => {
                  if (tb.key === 'waitlist' && tab !== 'waitlist') setWaitlistLoading(true);
                  setTab(tb.key);
                }}
              >
                <Text style={[s.tabText, tab === tb.key && s.tabTextActive]}>{tb.label}</Text>
              </Pressable>
            ))}
          </ScrollView>

          <FormScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>

            {/* ── Requests tab ── */}
            {tab === 'requests' && (
              requestsLoading ? (
                <ActivityIndicator color={color.signal} style={{ marginTop: space.xl }} />
              ) : requestsFailed ? (
                <View style={s.empty}>
                  <Text accessibilityRole="alert" style={s.emptyText}>Couldn't load join requests.</Text>
                  <SmallButton centered label="Retry join requests" onPress={loadRequests} />
                </View>
              ) : requests.length === 0 ? (
                <View style={s.empty}>
                  <Text style={s.emptyText}>No pending requests</Text>
                </View>
              ) : (
                requests.map((r, index) => (
                  <View key={r.id} style={s.requestRow}>
                    <Avatar uri={r.user?.avatarUrl ?? ''} user={r.user} size={40} />
                    <View style={{ flex: 1 }}>
                      <Text style={s.requestName}>{travelerLabel(r.user, index)}</Text>
                      {r.message ? <Text style={s.requestMsg} numberOfLines={2}>{r.message}</Text> : null}
                    </View>
                    <View style={s.requestActions}>
                      <Pressable hitSlop={4} style={s.approveBtn}
                        accessibilityRole="button" accessibilityLabel={`Approve request from ${travelerLabel(r.user, index)}`}
                        disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === r.userId }}
                        onPress={() => handleReview(r.userId, 'approve')}>
                        <Check size={16} color='#16A34A' />
                      </Pressable>
                      <Pressable hitSlop={4} style={s.denyBtn}
                        accessibilityRole="button" accessibilityLabel={`Deny request from ${travelerLabel(r.user, index)}`}
                        disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === r.userId }}
                        onPress={() => handleReview(r.userId, 'deny')}>
                        <XIcon size={16} color='#DC2626' />
                      </Pressable>
                    </View>
                  </View>
                ))
              )
            )}

            {/* ── Attendees tab ── */}
            {tab === 'attendees' && (
              <>
                {event.goingAttendees.length === 0 ? (
                  <View style={s.empty}><Text style={s.emptyText}>No attendees yet</Text></View>
                ) : (
                  event.goingAttendees.map((a, index) => (
                    <View key={a.id} style={s.attendeeRow}>
                      <Avatar uri={a.avatarUrl ?? ''} user={a} size={36} />
                      <Text style={s.attendeeName} numberOfLines={1}>
                        {travelerLabel(a, index)}
                      </Text>
                      {canAssign && a.id !== event.hostId && <View style={s.attendeeActions}>
                        <Pressable style={s.iconBtn}
                          accessibilityRole="button" accessibilityLabel={`Make ${travelerLabel(a, index)} a co-host`}
                          disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === a.id }}
                          onPress={() => handlePromote(a.id, 'co_host')} hitSlop={6}>
                          <Crown size={15} color='#D97706' />
                        </Pressable>
                        <Pressable style={s.iconBtn}
                          accessibilityRole="button" accessibilityLabel={`Make ${travelerLabel(a, index)} a moderator`}
                          disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === a.id }}
                          onPress={() => handlePromote(a.id, 'moderator')} hitSlop={6}>
                          <Shield size={15} color='#7C3AED' />
                        </Pressable>
                        <Pressable style={s.iconBtn}
                          accessibilityRole="button" accessibilityLabel={`Ban ${travelerLabel(a, index)} from this event`}
                          disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === a.id }}
                          onPress={() => handleBan(a.id)} hitSlop={6}>
                          <UserX size={15} color='#DC2626' />
                        </Pressable>
                        {a.role && removeRoleButton(a.id, travelerLabel(a, index), a.role)}
                      </View>}
                    </View>
                  ))
                )}
                {otherHolders.map((h, index) => {
                  const name = travelerLabel(h, event.goingAttendees.length + index);
                  return (
                    <View key={h.id} style={s.attendeeRow}>
                      <Avatar uri={h.avatarUrl ?? ''} user={h} size={36} />
                      <Text style={s.attendeeName} numberOfLines={1}>{`${name} · ${ROLE_NAME[h.role]}`}</Text>
                      {removeRoleButton(h.id, name, h.role)}
                    </View>
                  );
                })}
                {canAssign && <Text style={s.sectionNote}>
                  Crown = co-host · Shield = moderator · ✕ = ban{otherHolders.length > 0 || event.goingAttendees.some((a) => a.role) ? ' · − = remove role' : ''}
                </Text>}
              </>
            )}

            {tab === 'attendance' && <EventAttendancePanel event={event} />}{tab === 'cohosts' && <EventCohostsPanel event={event} onChanged={onRefresh} />}{/* ── Waitlist tab ── */}
            {tab === 'waitlist' && (
              waitlistLoading ? (
                <ActivityIndicator color={color.signal} style={{ marginTop: space.xl }} />
              ) : waitlistFailed ? (
                <View style={s.empty}>
                  <Text accessibilityRole="alert" style={s.emptyText}>Couldn't load waitlist.</Text>
                  <SmallButton centered label="Retry waitlist" onPress={loadWaitlist} />
                </View>
              ) : waitlist.length === 0 ? (
                <View style={s.empty}><Text style={s.emptyText}>Waitlist is empty</Text></View>
              ) : (
                <>
                  <View style={s.waitlistInfo}>
                    <Clock size={18} color='#2563EB' />
                    <Text style={s.waitlistInfoText}>
                      When a spot opens, the next person is automatically offered 24 h to accept.
                    </Text>
                  </View>
                  {waitlist.map((entry, index) => (
                    <View key={entry.userId} style={s.waitlistRow}>
                      <View style={s.waitlistPos}>
                        <Text style={s.waitlistPosText}>#{entry.position}</Text>
                      </View>
                      <Avatar uri={entry.user?.avatarUrl ?? ''} user={entry.user} size={36} />
                      <View style={{ flex: 1 }}>
                        <Text style={s.waitlistName} numberOfLines={1}>
                          {travelerLabel(entry.user, index)}
                        </Text>
                        {entry.offerExpiresAt ? (
                          <Text style={s.waitlistOfferText}>
                            Offer expires {new Date(entry.offerExpiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </Text>
                        ) : null}
                      </View>
                      {canAssign && entry.userId !== event.hostId && <Pressable style={s.iconBtn}
                        accessibilityRole="button" accessibilityLabel={`Ban ${travelerLabel(entry.user, index)} from this event`}
                        disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === entry.userId }}
                        onPress={() => handleBan(entry.userId)} hitSlop={6}>
                        <UserX size={15} color='#DC2626' />
                      </Pressable>}
                    </View>
                  ))}
                </>
              )
            )}

            {/* ── Invite tab ── */}
            {tab === 'invite' && (
              <>
                <TextInput
                  style={s.updateInput}
                  placeholder="Search by name or @handle…" accessibilityLabel="Search by name or @handle"
                  placeholderTextColor={color.faint}
                  value={inviteQuery}
                  onChangeText={handleInviteSearch}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                {inviteSearching && <ActivityIndicator color={color.signal} style={{ marginTop: space.md }} />}{!inviteSearching && inviteFailed && (<View style={s.empty}><Text style={s.emptyText}>We couldn't search travelers just now.</Text><Pressable style={[s.inviteBtn, { marginTop: space.sm }]} onPress={() => { void handleInviteSearch(inviteQuery); }} accessibilityRole="button" accessibilityLabel="Retry"><Text style={s.inviteBtnText}>Try again</Text></Pressable></View>)}
                {!inviteSearching && !inviteFailed && inviteQuery.length >= 2 && inviteResults.length === 0 && (
                  <View style={s.empty}><Text style={s.emptyText}>No users found</Text></View>
                )}
                {inviteResults.map((u) => (
                  <View key={u.id} style={s.attendeeRow}>
                    <Avatar uri={u.avatarUrl ?? ''} user={u} size={36} />
                    <View style={{ flex: 1 }}>
                      <Text style={s.attendeeName} numberOfLines={1}>{primaryIdentityText(u)}</Text>
                      {handleUnderName(u) ? <Text style={s.requestMsg}>{handleUnderName(u)}</Text> : null}
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={invitedIds.has(u.id) ? 'Sent' : 'Invite'}
                      accessibilityState={{ busy: Boolean(inviteSending === u.id) }}
                      style={[s.inviteBtn, invitedIds.has(u.id) && s.inviteBtnSent]}
                      onPress={() => !invitedIds.has(u.id) && handleSendInvite(u.id)}
                      disabled={invitedIds.has(u.id) || inviteSending === u.id}
                    >
                      {inviteSending === u.id
                        ? <ActivityIndicator size="small" color={color.onInk} />
                        : <Text style={s.inviteBtnText}>{invitedIds.has(u.id) ? 'Sent ✓' : 'Invite'}</Text>
                      }
                    </Pressable>
                  </View>
                ))}
              </>
            )}

            {/* ── Controls tab ── */}
            {tab === 'controls' && (
              <>
                {onEdit && !['cancelled', 'completed', 'archived'].includes(event.state) && (
                  <Pressable
                    style={[s.stateBtn, { marginBottom: space.lg }]}
                    onPress={onEdit}
                    accessibilityRole="button"
                    testID="host-edit-details"
                  >
                    <Text style={s.stateBtnText}>Edit details</Text>
                  </Pressable>
                )}
                <Text style={s.controlsLabel}>Event state</Text>
                <Text style={s.stateCurrent}>Current: <Text style={{ fontWeight: '700' }}>{event.state.charAt(0).toUpperCase() + event.state.slice(1)}</Text></Text>

                <View style={s.stateButtons}>
                  {event.state === 'draft' && (
                    <Pressable accessibilityRole="button" style={s.stateBtn} onPress={() => handleStateChange('open')}>
                      <Text style={s.stateBtnText}>Publish (Open)</Text>
                    </Pressable>
                  )}
                  {['open', 'full', 'waitlist'].includes(event.state) && (
                    <Text style={s.sectionNote} testID="host-start-note">{startTransitionOn
                      ? 'The event switches to Happening now at its start time. Attendance and Mark as completed open then.'
                      : "Events don't start automatically yet, so attendance marking and completion aren't available."}</Text>
                  )}
                  {event.state === 'started' && (
                    <Pressable accessibilityRole="button" style={s.stateBtn} onPress={() => handleStateChange('completed')}>
                      <Text style={s.stateBtnText}>Mark as completed</Text>
                    </Pressable>
                  )}
                  {!['cancelled', 'completed', 'archived'].includes(event.state) && (
                    <EventCancelControl eventId={event.id} onCancelled={onRefresh} onUnconfirmed={onRefresh}
                      /* POST /events/:id/cancel records the reason, applies the host-cancel trust rule
                         and notifies everyone going; PATCH { state } did none of that. */ />
                  )}
                  {['open', 'started'].includes(event.state) && (
                    <Pressable accessibilityRole="button" style={s.stateBtn} onPress={handlePostpone}>
                      <Text style={s.stateBtnText}>Postpone (back to draft)</Text>
                    </Pressable>
                  )}
                  {!['archived', 'draft'].includes(event.state) && (
                    <Pressable accessibilityRole="button" style={[s.stateBtn, s.stateBtnDanger]} onPress={handleArchive}>
                      <Text style={[s.stateBtnText, { color: '#DC2626' }]}>Archive event</Text>
                    </Pressable>
                  )}
                </View>

                {['open', 'started'].includes(event.state) && (
                  <>
                    <Text style={[s.controlsLabel, { marginTop: space.lg }]}>RSVPs</Text>
                    <Pressable accessibilityRole="button" style={[s.stateBtn, event.rsvpClosed ? s.stateBtnActive : {}]} onPress={handleToggleRsvp}>
                      <Text style={s.stateBtnText}>
                        {event.rsvpClosed ? 'Reopen RSVPs' : 'Close RSVPs'}
                      </Text>
                    </Pressable>
                  </>
                )}

                {/* ── AI header image ── */}
                {aiHeadersEnabled && (
                  <>
                    <Text style={[s.controlsLabel, { marginTop: space.lg }]}>Header image</Text>
                    <Pressable accessibilityRole="button"
                      style={[s.stateBtn, s.stateBtnAi]}
                      onPress={() => setGenerateSheetVisible(true)}
                    >
                      <Sparkles size={15} color={color.signal} />
                      <Text style={[s.stateBtnText, { color: color.signal }]}>Generate header image with AI</Text>
                    </Pressable>
                    {event.coverUrl ? (
                      <Text style={s.aiNote}>
                        Your event already has a header image. Accepting a new AI image will replace it.
                      </Text>
                    ) : (
                      <Text style={s.aiNote}>
                        AI will create a header image based on your event title, category, and location.
                      </Text>
                    )}
                  </>
                )}

                <Text style={[s.controlsLabel, { marginTop: space.lg }]}>Post update</Text>
                <TextInput
                  style={s.updateInput}
                  placeholder="Announce a change, reminder, or note…" accessibilityLabel="Update"
                  placeholderTextColor={color.faint}
                  value={updateBody}
                  onChangeText={setUpdateBody}
                  multiline
                  numberOfLines={3}
                  textAlignVertical="top"
                  maxLength={1000}
                />
                <Pressable accessibilityRole="button" accessibilityLabel={posting ? 'Posting…' : 'Post & notify attendees'} accessibilityState={{ busy: posting }}
                  style={[s.postBtn, (!updateBody.trim() || posting) && { opacity: 0.5 }]}
                  onPress={handlePostUpdate}
                  disabled={!updateBody.trim() || posting}
                >
                  <Text style={s.postBtnText}>{posting ? 'Posting…' : 'Post & notify attendees'}</Text>
                </Pressable>
              </>
            )}
          </FormScrollView>
        </View>
      </View>
      <GenerateHeaderSheet
        visible={generateSheetVisible}
        entityType="event"
        entityId={event.id}
        onDismiss={() => setGenerateSheetVisible(false)}
        onAccepted={() => {
          setGenerateSheetVisible(false);
          onRefresh();
        }}
      />
    </KeyboardSafeScrollView>
  );
}

const s = StyleSheet.create({
  kav:        { position: 'absolute', inset: 0, zIndex: 100 },
  backdrop:   { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  panel:      { backgroundColor: color.paperRaised, borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '85%' },
  head:       { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  headTitle:  { ...t.title, color: color.ink, fontWeight: '800', flex: 1 },
  tabs:       { borderBottomWidth: 1, borderBottomColor: color.haze, maxHeight: 44, flexShrink: 0 },
  tabsContent:{ paddingHorizontal: space.lg, gap: space.sm, alignItems: 'center' },
  tab:        { paddingHorizontal: space.md, paddingVertical: 10 },
  tabActive:  { borderBottomWidth: 2, borderBottomColor: color.signal },
  tabText:    { ...t.small, color: color.mute, fontWeight: '600' },
  tabTextActive:{ color: color.signal, fontWeight: '700' },
  body:       { padding: space.lg, gap: space.md, paddingBottom: 40 },
  empty:      { alignItems: 'center', paddingVertical: space.xxl },
  emptyText:  { ...t.body, color: color.faint },
  requestRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  requestName:{ ...t.body, color: color.ink, fontWeight: '700' },
  requestMsg: { ...t.small, color: color.mute, marginTop: 2 },
  requestActions:{ flexDirection: 'row', gap: space.sm },
  approveBtn: { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, backgroundColor: '#DCFCE7', alignItems: 'center', justifyContent: 'center' },
  denyBtn:    { width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, backgroundColor: '#FEE2E2', alignItems: 'center', justifyContent: 'center' },
  attendeeRow:{ flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  attendeeName:{ flex: 1, ...t.body, color: color.ink },
  attendeeActions:{ flexDirection: 'row', gap: space.xs },
  iconBtn:    { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center' },
  sectionNote:{ ...t.small, color: color.faint, textAlign: 'center', marginTop: space.md },
  waitlistInfo:{ flexDirection: 'row', gap: space.sm, backgroundColor: '#EFF6FF', padding: space.md, borderRadius: radius.md, alignItems: 'flex-start', marginBottom: space.sm },
  waitlistInfoText:{ ...t.small, color: '#2563EB', flex: 1 },
  waitlistRow:{ flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  waitlistPos:{ width: 28, alignItems: 'center' },
  waitlistPosText:{ ...t.small, color: color.mute, fontWeight: '700' },
  waitlistName:{ ...t.body, color: color.ink, fontWeight: '600' },
  waitlistOfferText:{ ...t.small, color: '#D97706', marginTop: 1 },
  controlsLabel:{ ...t.small, color: color.mute, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  stateCurrent:{ ...t.body, color: color.mute },
  stateButtons:{ gap: space.sm },
  stateBtn:   { backgroundColor: color.haze, borderRadius: radius.md, padding: space.md, alignItems: 'center', borderWidth: 1, borderColor: color.haze },
  stateBtnDanger:{ borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' },
  stateBtnText:{ ...t.body, color: color.ink, fontWeight: '600' },
  updateInput:{ backgroundColor: color.paper, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, ...t.body, lineHeight: undefined, color: color.ink, height: 90 },
  postBtn:        { backgroundColor: color.signal, borderRadius: radius.pill, paddingVertical: space.md, alignItems: 'center' },
  postBtnText:    { ...t.body, color: color.onInk, fontWeight: '700' },
  stateBtnActive: { backgroundColor: '#DBEAFE', borderColor: '#93C5FD' },
  inviteBtn:      { backgroundColor: color.signal, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm },
  inviteBtnSent:  { backgroundColor: '#16A34A' },
  inviteBtnText:  { ...t.small, color: color.onInk, fontWeight: '700' },
  stateBtnAi:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs, backgroundColor: '#F0F7FF', borderColor: '#BAE0FF' },
  aiNote:         { ...t.small, color: color.faint, textAlign: 'center' },
});
