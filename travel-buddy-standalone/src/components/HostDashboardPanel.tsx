/**
 * HostDashboardPanel — slide-up panel for event hosts.
 *
 * Tabs:
 *   - Requests  — approve / deny join requests
 *   - Attendees — view Going list, remove/ban/promote
 *   - Waitlist  — waitlist order
 *   - Controls  — event state controls, post pinned update (cancel / complete through their own routes)
 *   Attendance (check-ins, confirm / no-show) and Co-hosts: src/components/events/ (PLAT-F26, PLAT-F28). */
import React, { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, ScrollView,
  ActivityIndicator, Alert, TextInput,
} from 'react-native'; import { FormScrollView } from './ui/FormScrollView.tsx';
import { KeyboardSafeScrollView } from './ui/KeyboardSafeView.tsx';
import { Archive, CalendarClock, CalendarCheck, CalendarOff, Check, Crown, Globe, PencilLine, Search, Shield, Sparkles, UserMinus, UserX, X } from 'lucide-react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import {
  getJoinRequests, reviewJoinRequest, assignEventRole, removeEventRole, removeEventCohost,
  postEventUpdate, updateEvent, getEventWaitlist,
  postponeEvent, archiveEvent, closeRsvps, reopenRsvps, inviteUserToEvent, completeEvent,
  type ApiResult, type EventDetail, type JoinRequest, type WaitlistEntry,
} from '../services/events.ts';
import { searchUsers, type TravelerSearchResult } from '../services/follows.ts';
import { InkFace } from './events/InkFace.tsx';
import { brand, corner, displayText } from '../theme/brand.ts'; import { handleUnderName, primaryIdentityText } from '../lib/displayIdentity.ts';
import { useFeatureFlags } from '../context/FeatureFlagsContext.tsx';
import { GenerateHeaderSheet } from './events/GenerateHeaderSheet.tsx'; import { EventAttendancePanel } from './events/EventAttendancePanel.tsx'; import { EventCohostsPanel } from './events/EventCohostsPanel.tsx'; import { EventCancelControl } from './events/EventCancelControl.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts'; import { changeFailure, confirmsChange } from '../lib/hostChange.ts';
import { PillButton, RoundButton } from './events/EventKit.tsx';
import { ControlButton } from './events/HostControls.tsx';
import { FAULT_ON_INK, HostAction, HostActions, HostMessage, HostRow, HostWaiting, RAISED, hostText } from './events/HostKit.tsx';
import { webState } from '../lib/spokenOnWeb.ts';

interface Props {
  event: EventDetail;
  onDismiss: () => void;
  onRefresh: () => void;
  /** Opens the event editor (title, time, place, cover, settings). */
  onEdit?: () => void;
}

type Tab = 'requests' | 'attendees' | 'attendance' | 'cohosts' | 'waitlist' | 'invite' | 'controls';

const ROLE_NAME = { co_host: 'co-host', moderator: 'moderator' } as const;
const ROLE_LINE = { co_host: 'Co-host', moderator: 'Moderator' } as const;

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
  const bottomInset = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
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
      <HostAction icon={UserMinus} label="Remove role"
        accessibilityLabel={`Remove ${name} as ${ROLE_NAME[role]}`}
        disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === userId }}
        onPress={() => handleRemoveRole(userId, role)} />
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
  function notDone(res: ApiResult<unknown>, failure: string, { title = 'There was a problem', reread = true } = {}) {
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
            <Text accessibilityRole="header" style={s.headTitle}>Host Dashboard</Text>
            <RoundButton on="raised" icon={X} label="Close host dashboard" onPress={onDismiss} hitSlop={12} />
          </View>

          {/* Tabs */}
          <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={s.tabs} contentContainerStyle={s.tabsContent}>
            {TABS.map((tb) => (
              <Pressable
                key={tb.key}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === tb.key }} {...webState({ selected: tab === tb.key }, 'tab')}
                style={({ pressed }) => [s.tab, tab === tb.key && s.tabActive, pressed && s.pressed]}
                onPress={() => {
                  if (tb.key === 'waitlist' && tab !== 'waitlist') setWaitlistLoading(true);
                  setTab(tb.key);
                }}
              >
                <Text style={[s.tabText, tab === tb.key && s.tabTextActive]}>{tb.label}</Text>
              </Pressable>
            ))}
          </ScrollView>

          <FormScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[s.body, { paddingBottom: bottomInset + 40 }]}>

            {/* ── Requests tab ── */}
            {tab === 'requests' && (
              requestsLoading ? (
                <HostWaiting />
              ) : requestsFailed ? (
                <HostMessage alert onRetry={loadRequests} retryLabel="Retry" retryName="Retry join requests">Couldn't load join requests.</HostMessage>
              ) : requests.length === 0 ? (
                <HostMessage>No pending requests</HostMessage>
              ) : (
                requests.map((r, index) => (
                  <HostRow
                    key={r.id}
                    picture={<InkFace uri={r.user?.avatarUrl ?? ''} user={r.user} />}
                    name={<Text style={hostText.name}>{travelerLabel(r.user, index)}</Text>}
                    line={r.message ? <Text style={hostText.line} numberOfLines={3}>{r.message}</Text> : null}
                  >
                    <View style={s.answers}>
                      <PillButton small label="Approve" icon={Check} style={s.answer}
                        accessibilityLabel={`Approve request from ${travelerLabel(r.user, index)}`}
                        disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === r.userId }}
                        onPress={() => handleReview(r.userId, 'approve')} />
                      <PillButton small tone="raised" label="Deny" icon={X} style={s.answer}
                        accessibilityLabel={`Deny request from ${travelerLabel(r.user, index)}`}
                        disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === r.userId }}
                        onPress={() => handleReview(r.userId, 'deny')} />
                    </View>
                  </HostRow>
                ))
              )
            )}

            {/* ── Attendees tab ── */}
            {tab === 'attendees' && (
              <>
                {event.goingAttendees.length === 0 ? (
                  <HostMessage>No attendees yet</HostMessage>
                ) : (
                  event.goingAttendees.map((a, index) => (
                    <HostRow
                      key={a.id}
                      picture={<InkFace uri={a.avatarUrl ?? ''} user={a} />}
                      name={
                        <Text style={hostText.name} numberOfLines={1}>
                          {travelerLabel(a, index)}
                        </Text>
                      }
                      line={canAssign && a.role ? <Text style={hostText.line}>{ROLE_LINE[a.role]}</Text> : null}
                    >
                      {canAssign && a.id !== event.hostId && <HostActions>
                        <HostAction icon={Crown} label="Co-host"
                          accessibilityLabel={`Make ${travelerLabel(a, index)} a co-host`}
                          disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === a.id }}
                          onPress={() => handlePromote(a.id, 'co_host')} />
                        <HostAction icon={Shield} label="Moderator"
                          accessibilityLabel={`Make ${travelerLabel(a, index)} a moderator`}
                          disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === a.id }}
                          onPress={() => handlePromote(a.id, 'moderator')} />
                        <HostAction icon={UserX} label="Ban" tone="danger"
                          accessibilityLabel={`Ban ${travelerLabel(a, index)} from this event`}
                          disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === a.id }}
                          onPress={() => handleBan(a.id)} />
                        {a.role && removeRoleButton(a.id, travelerLabel(a, index), a.role)}
                      </HostActions>}
                    </HostRow>
                  ))
                )}
                {otherHolders.map((h, index) => {
                  const name = travelerLabel(h, event.goingAttendees.length + index);
                  return (
                    <HostRow
                      key={h.id}
                      picture={<InkFace uri={h.avatarUrl ?? ''} user={h} />}
                      name={<Text style={hostText.name} numberOfLines={1}>{`${name} · ${ROLE_NAME[h.role]}`}</Text>}
                    >
                      <HostActions>{removeRoleButton(h.id, name, h.role)}</HostActions>
                    </HostRow>
                  );
                })}
              </>
            )}

            {tab === 'attendance' && <EventAttendancePanel event={event} />}{tab === 'cohosts' && <EventCohostsPanel event={event} onChanged={onRefresh} />}{/* ── Waitlist tab ── */}
            {tab === 'waitlist' && (
              waitlistLoading ? (
                <HostWaiting />
              ) : waitlistFailed ? (
                <HostMessage alert onRetry={loadWaitlist} retryLabel="Retry" retryName="Retry waitlist">Couldn't load waitlist.</HostMessage>
              ) : waitlist.length === 0 ? (
                <HostMessage>Waitlist is empty</HostMessage>
              ) : (
                <>
                  <Text style={hostText.note}>
                    When a spot opens, the next person is automatically offered 24 h to accept.
                  </Text>
                  {waitlist.map((entry, index) => (
                    <HostRow
                      key={entry.userId}
                      picture={<><Text style={s.place}>#{entry.position}</Text><InkFace uri={entry.user?.avatarUrl ?? ''} user={entry.user} /></>}
                      name={
                        <Text style={hostText.name} numberOfLines={1}>
                          {travelerLabel(entry.user, index)}
                        </Text>
                      }
                      line={entry.offerExpiresAt ? (
                        <Text style={[hostText.line, s.offer]}>
                          Offer expires {new Date(entry.offerExpiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                        </Text>
                      ) : null}
                      tail={canAssign && entry.userId !== event.hostId && <RoundButton on="raised" icon={UserX} tint={FAULT_ON_INK}
                        label={`Ban ${travelerLabel(entry.user, index)} from this event`}
                        disabled={deciding !== null} busy={deciding === entry.userId}
                        onPress={() => handleBan(entry.userId)} />}
                    />
                  ))}
                </>
              )
            )}

            {/* ── Invite tab ── */}
            {tab === 'invite' && (
              <>
                <View style={s.search}>
                  <Search size={20} color={brand.paper} strokeWidth={2.3} />
                  <TextInput
                    style={s.searchInput}
                    placeholder="Search by name or @handle…" accessibilityLabel="Search by name or @handle"
                    placeholderTextColor={brand.onInk}
                    value={inviteQuery}
                    onChangeText={handleInviteSearch}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>
                {inviteSearching && <ActivityIndicator color={brand.paper} style={s.searching} />}{!inviteSearching && inviteFailed && (<HostMessage onRetry={() => { void handleInviteSearch(inviteQuery); }} retryLabel="Try again" retryName="Retry">We couldn't search travelers just now.</HostMessage>)}
                {!inviteSearching && !inviteFailed && inviteQuery.length >= 2 && inviteResults.length === 0 && (
                  <HostMessage>No users found</HostMessage>
                )}
                {inviteResults.map((u) => (
                  <HostRow
                    key={u.id}
                    picture={<InkFace uri={u.avatarUrl ?? ''} user={u} />}
                    name={<Text style={hostText.name} numberOfLines={1}>{primaryIdentityText(u)}</Text>}
                    line={handleUnderName(u) ? <Text style={hostText.line}>{handleUnderName(u)}</Text> : null}
                    tail={
                      <PillButton
                        small
                        style={s.invite}
                        tone={invitedIds.has(u.id) ? 'raised' : 'light'}
                        icon={invitedIds.has(u.id) ? Check : undefined}
                        label={invitedIds.has(u.id) ? 'Sent' : 'Invite'}
                        accessibilityLabel={invitedIds.has(u.id) ? 'Sent' : 'Invite'}
                        busy={inviteSending === u.id}
                        onPress={() => !invitedIds.has(u.id) && handleSendInvite(u.id)}
                        disabled={invitedIds.has(u.id) || inviteSending === u.id}
                      />
                    }
                  />
                ))}
              </>
            )}

            {/* ── Controls tab ── */}
            {tab === 'controls' && (
              <>
                {onEdit && !['cancelled', 'completed', 'archived'].includes(event.state) && (
                  <PillButton tone="light" icon={PencilLine} label="Edit details" onPress={onEdit} testID="host-edit-details" style={s.edit} />
                )}
                <Text accessibilityRole="header" style={hostText.head}>Event state</Text>
                <Text style={hostText.note}>Current: <Text style={s.current}>{event.state.charAt(0).toUpperCase() + event.state.slice(1)}</Text></Text>

                <View style={s.commands}>
                  {event.state === 'draft' && (
                    <PillButton icon={Globe} label="Publish (Open)" onPress={() => handleStateChange('open')} />
                  )}
                  {['open', 'full', 'waitlist'].includes(event.state) && (
                    <Text style={hostText.note} testID="host-start-note">{startTransitionOn
                      ? 'The event switches to Happening now at its start time. Attendance and Mark as completed open then.'
                      : "Events don't start automatically yet, so attendance marking and completion aren't available."}</Text>
                  )}
                  {event.state === 'started' && (
                    <PillButton icon={CalendarCheck} label="Mark as completed" onPress={() => handleStateChange('completed')} />
                  )}
                  {!['cancelled', 'completed', 'archived'].includes(event.state) && (
                    <EventCancelControl eventId={event.id} onCancelled={onRefresh} onUnconfirmed={onRefresh}
                      /* POST /events/:id/cancel records the reason, applies the host-cancel trust rule
                         and notifies everyone going; PATCH { state } did none of that. */ />
                  )}
                  {['open', 'started'].includes(event.state) && (
                    <ControlButton icon={CalendarClock} label="Postpone (back to draft)" onPress={handlePostpone} />
                  )}
                  {!['archived', 'draft'].includes(event.state) && (
                    <ControlButton danger icon={Archive} label="Archive event" onPress={handleArchive} />
                  )}
                </View>

                {['open', 'started'].includes(event.state) && (
                  <>
                    <Text accessibilityRole="header" style={[hostText.head, s.next]}>RSVPs</Text>
                    <ControlButton icon={event.rsvpClosed ? CalendarCheck : CalendarOff} label={event.rsvpClosed ? 'Reopen RSVPs' : 'Close RSVPs'} onPress={handleToggleRsvp} />
                  </>
                )}

                {/* ── AI header image ── */}
                {aiHeadersEnabled && (
                  <>
                    <Text accessibilityRole="header" style={[hostText.head, s.next]}>Header image</Text>
                    <ControlButton icon={Sparkles} label="Generate header image with AI" onPress={() => setGenerateSheetVisible(true)} />
                    {event.coverUrl ? (
                      <Text style={hostText.note}>
                        Your event already has a header image. Accepting a new AI image will replace it.
                      </Text>
                    ) : (
                      <Text style={hostText.note}>
                        AI will create a header image based on your event title, category, and location.
                      </Text>
                    )}
                  </>
                )}

                <Text accessibilityRole="header" style={[hostText.head, s.next]}>Post update</Text>
                <TextInput
                  style={[hostText.input, s.update]}
                  placeholder="Announce a change, reminder, or note…" accessibilityLabel="Update"
                  placeholderTextColor={brand.onInk}
                  value={updateBody}
                  onChangeText={setUpdateBody}
                  multiline
                  numberOfLines={3}
                  textAlignVertical="top"
                  maxLength={1000}
                />
                <PillButton label={posting ? 'Posting…' : 'Post & notify attendees'} accessibilityLabel={posting ? 'Posting…' : 'Post & notify attendees'} accessibilityState={{ busy: posting }}
                  onPress={handlePostUpdate}
                  disabled={!updateBody.trim() || posting}
                />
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
  backdrop:   { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  panel:      { backgroundColor: brand.ink, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, height: '88%', width: '100%', maxWidth: 720, alignSelf: 'center' },
  pressed:    { transform: [{ scale: 0.975 }], opacity: 0.88 },
  head:       { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 24, paddingTop: 24, paddingBottom: 14 },
  headTitle:  { ...displayText(34), color: brand.paper, flex: 1 },
  tabs:       { flexGrow: 0, flexShrink: 0 },
  tabsContent:{ paddingHorizontal: 24, paddingBottom: 6, gap: 8, alignItems: 'center' },
  tab:        { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 17, backgroundColor: RAISED },
  tabActive:  { backgroundColor: brand.paper },
  tabText:    { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  tabTextActive:{ color: brand.ink },
  body:       { paddingHorizontal: 24, paddingTop: 22, gap: 18 },
  answers:    { flexDirection: 'row', gap: 10 },
  answer:     { flex: 1 },
  place:      { minWidth: 32, fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5, color: brand.paper, fontVariant: ['tabular-nums'] },
  offer:      { color: brand.accent, fontWeight: '600' },
  search:     { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 28, paddingHorizontal: 20, backgroundColor: RAISED },
  searchInput:{ flex: 1, minHeight: 56, fontSize: 17, letterSpacing: -0.25, color: brand.paper },
  searching:  { alignSelf: 'flex-start', marginTop: 8 },
  invite:     { alignSelf: 'center' },
  edit:       { marginBottom: 14 },
  current:    { fontWeight: '800', color: brand.paper },
  commands:   { gap: 10 },
  next:       { marginTop: 16 },
  update:     { minHeight: 112 },
});
