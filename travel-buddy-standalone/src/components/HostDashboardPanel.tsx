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
import { X, Check, X as XIcon, UserX, Crown, Shield, Clock, Sparkles } from 'lucide-react-native';
import {
  getJoinRequests, reviewJoinRequest, assignEventRole, removeEventRole,
  postEventUpdate, updateEvent, getEventWaitlist,
  postponeEvent, archiveEvent, closeRsvps, reopenRsvps, inviteUserToEvent, completeEvent,
  type EventDetail, type JoinRequest, type WaitlistEntry,
} from '../services/events.ts';
import { searchUsers, type TravelerSearchResult } from '../services/follows.ts';
import { Avatar } from './ui.tsx';
import { color, space, radius, type as t, avatar } from '../theme/tokens.ts';
import { useFeatureFlags } from '../context/FeatureFlagsContext.tsx';
import { GenerateHeaderSheet } from './events/GenerateHeaderSheet.tsx'; import { EventAttendancePanel } from './events/EventAttendancePanel.tsx'; import { EventCohostsPanel } from './events/EventCohostsPanel.tsx'; import { EventCancelControl } from './events/EventCancelControl.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';
import { SmallButton } from './ui/SmallButton.tsx'; import { codeText, formatTime, tr } from '../i18n/index.ts'; import { trx } from '../i18n/rich.ts';

interface Props {
  event: EventDetail;
  onDismiss: () => void;
  onRefresh: () => void;
  /** Opens the event editor (title, time, place, cover, settings). */
  onEdit?: () => void;
}

type Tab = 'requests' | 'attendees' | 'attendance' | 'cohosts' | 'waitlist' | 'invite' | 'controls';

function travelerLabel(person: {displayName: string | null; handle: string | null} | null, index: number) {
  return person?.displayName?.trim() || person?.handle?.trim() || tr('ui.traveler', { index: index + 1 });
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
      if (mounted.current) Alert.alert(failure, tr('ui.reopenDashboardCheckResult'));
    } finally {
      decisionLock.current = false;
      if (mounted.current) setDeciding(null);
    }
  }

  function handleReview(userId: string, action: 'approve' | 'deny') {
    return decide(userId, tr('ui.decisionNotConfirmed'), async () => {
      const res = await reviewJoinRequest(event.id, userId, action);
      if (!mounted.current) return;
      if (!res.ok || res.data?.ok !== true || res.data.action !== action) {
        Alert.alert(tr('ui.decisionNotConfirmed'), errorCopy(res.message, tr('ui.reopenDashboardCheckRequest')));
        return;
      }
      setRequests((prev) => prev.filter((r) => r.userId !== userId));
      if (action === 'approve') onRefresh();
    });
  }

  function changeRole(userId: string, role: 'co_host' | 'moderator' | 'banned') {
    const current = roster.current;
    const stillListed = current.tab === 'attendees'
      ? current.attendees.some(a => a.id === userId)
      : current.tab === 'waitlist' && role === 'banned' && current.waitlist.some(w => w.userId === userId);
    if (!canAssign || userId === event.hostId || !stillListed) return;
    return decide(userId, tr('ui.roleChangeNotConfirmed'), async () => {
      const res = await assignEventRole(event.id, userId, role);
      if (!mounted.current) return;
      if (!res.ok || res.data?.ok !== true || res.data.userId !== userId || res.data.role !== role) {
        Alert.alert(tr('ui.roleChangeNotConfirmed'), errorCopy(res.message, tr('ui.reopenDashboardCheckPersonsRole')));
        return;
      }
      if (role === 'banned') {
        setWaitlist(previous => previous.filter(w => w.userId !== userId));
      } else {
        Alert.alert(tr('common.done'), role === 'co_host' ? tr('ui.userPromotedToCoHost') : tr('ui.userPromotedToModerator'));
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
    Alert.alert(tr('ui.ban', { travelerLabel: travelerLabel(person, index) }), tr('ui.thisWillRemoveThemFromEventPrevent'), [
      { text: tr('common.cancel'), style: 'cancel' },
      { text: tr('ui.ban2'), style: 'destructive', onPress: () => { void changeRole(userId, 'banned'); } },
    ]);
  }

  function handlePromote(userId: string, role: 'co_host' | 'moderator') {
    return changeRole(userId, role);
  }

  async function handleRemoveRole(userId: string) {
    const res = await removeEventRole(event.id, userId);
    if (!res.ok) Alert.alert(tr('common.error'), errorCopy(res.message, tr('ui.thisRoleCouldNotRemovedPleaseTry'), UNCONFIRMED_CHANGE));
    else onRefresh();
  }

  async function handlePostUpdate() {
    if (!updateBody.trim()) return;
    setPosting(true);
    const res = await postEventUpdate(event.id, updateBody.trim(), true);
    setPosting(false);
    if (!res.ok) Alert.alert(tr('common.error'), errorCopy(res.message, tr('ui.yourUpdateNotPostedPleaseTryAgain'), UNCONFIRMED_CHANGE));
    else { setUpdateBody(''); Alert.alert(tr('ui.posted'), tr('ui.yourPinnedUpdateHasBeenSentAttendees')); }
  }

  async function handleStateChange(newState: 'open' | 'started' | 'completed' | 'cancelled') {
    const labels: Record<string, string> = {
      open: tr('ui.openEventToRsvps'),
      started: tr('ui.markAsStarted'),
      completed: tr('ui.markAsCompleted'),
      cancelled: tr('ui.cancelEvent'),
    };
    Alert.alert(labels[newState] ?? tr('ui.changeState'), tr('ui.areYouSure'), [
      { text: tr('common.no'), style: 'cancel' },
      {
        text: tr('common.yes'),
        style: newState === 'cancelled' ? 'destructive' : 'default',
        onPress: async () => {
          const res = newState === 'completed' ? await completeEvent(event.id) : await updateEvent(event.id, { state: newState }); // POST /complete awards attendance trust, stamps and review prompts; PATCH skipped them
          if (!res.ok) Alert.alert(tr('common.error'), errorCopy(res.message, tr('ui.theEventCouldNotChangedPleaseTry'), UNCONFIRMED_CHANGE));
          else onRefresh();
        },
      },
    ]);
  }

  async function handlePostpone() {
    Alert.alert(tr('ui.postponeEvent'), tr('ui.thisWillRevertEventDraftSoCan'), [
      { text: tr('common.cancel'), style: 'cancel' },
      {
        text: tr('ui.postpone'),
        onPress: async () => {
          const res = await postponeEvent(event.id);
          if (!res.ok) Alert.alert(tr('common.error'), errorCopy(res.message, tr('ui.theEventCouldNotPostponedPleaseTry'), UNCONFIRMED_CHANGE));
          else { Alert.alert(tr('ui.postponed'), tr('ui.eventMovedDraftUpdateDateRepublish')); onRefresh(); }
        },
      },
    ]);
  }

  async function handleArchive() {
    Alert.alert(tr('ui.archiveEvent'), tr('ui.theEventWillHiddenFromAllBrowsing'), [
      { text: tr('common.cancel'), style: 'cancel' },
      {
        text: tr('ui.archive'), style: 'destructive',
        onPress: async () => {
          const res = await archiveEvent(event.id);
          if (!res.ok) Alert.alert(tr('common.error'), errorCopy(res.message, tr('ui.theEventCouldNotArchivedPleaseTry'), UNCONFIRMED_CHANGE));
          else onRefresh();
        },
      },
    ]);
  }

  async function handleToggleRsvp() {
    const isOpen = !event.rsvpClosed;
    const res = isOpen ? await closeRsvps(event.id) : await reopenRsvps(event.id);
    if (!res.ok) Alert.alert(tr('common.error'), errorCopy(res.message, tr('ui.rsvpsCouldNotOpenedClosedPleaseTry'), UNCONFIRMED_CHANGE));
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
    if (!res.ok) Alert.alert(tr('common.error'), errorCopy(res.message, tr('ui.couldNotSendInvite')));
    else setInvitedIds((prev) => new Set([...prev, userId]));
  }

  const TABS: { key: Tab; label: string }[] = [
    { key: 'requests',  label: requests.length ? tr('ui.requestsCount', { count: requests.length }) : tr('ui.requests') },
    { key: 'attendees', label: tr('ui.attendees') }, { key: 'attendance', label: tr('ui.attendance') }, { key: 'cohosts', label: tr('ui.coHosts') },
    { key: 'waitlist',  label: tr('ui.waitlist') },
    { key: 'invite',    label: tr('common.invite') },
    { key: 'controls',  label: tr('ui.controls') },
  ];

  return (
    <KeyboardSafeScrollView style={s.kav}>
      <View style={s.backdrop}>
        <View style={s.panel}>
          {/* Header */}
          <View style={s.head}>
            <Text style={s.headTitle}>{tr('ui.hostDashboard')}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('ui.closeHostDashboard')} onPress={onDismiss} hitSlop={12}><X size={20} color={color.ink} /></Pressable>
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
                  <Text accessibilityRole="alert" style={s.emptyText}>{tr('ui.couldntLoadJoinRequests')}</Text>
                  <SmallButton centered label={tr('ui.retryJoinRequests')} onPress={loadRequests} />
                </View>
              ) : requests.length === 0 ? (
                <View style={s.empty}>
                  <Text style={s.emptyText}>{tr('ui.noPendingRequests')}</Text>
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
                      <Pressable style={s.approveBtn}
                        accessibilityRole="button" accessibilityLabel={tr('ui.approveRequestFrom', { travelerLabel: travelerLabel(r.user, index) })}
                        disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === r.userId }}
                        onPress={() => handleReview(r.userId, 'approve')}>
                        <Check size={16} color='#16A34A' />
                      </Pressable>
                      <Pressable style={s.denyBtn}
                        accessibilityRole="button" accessibilityLabel={tr('ui.denyRequestFrom', { travelerLabel: travelerLabel(r.user, index) })}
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
                  <View style={s.empty}><Text style={s.emptyText}>{tr('ui.noAttendeesYet')}</Text></View>
                ) : (
                  event.goingAttendees.map((a, index) => (
                    <View key={a.id} style={s.attendeeRow}>
                      <Avatar uri={a.avatarUrl ?? ''} user={a} size={36} />
                      <Text style={s.attendeeName} numberOfLines={1}>
                        {travelerLabel(a, index)}
                      </Text>
                      {canAssign && a.id !== event.hostId && <View style={s.attendeeActions}>
                        <Pressable style={s.iconBtn}
                          accessibilityRole="button" accessibilityLabel={tr('ui.makeACoHost', { travelerLabel: travelerLabel(a, index) })}
                          disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === a.id }}
                          onPress={() => handlePromote(a.id, 'co_host')} hitSlop={6}>
                          <Crown size={15} color='#D97706' />
                        </Pressable>
                        <Pressable style={s.iconBtn}
                          accessibilityRole="button" accessibilityLabel={tr('ui.makeAModerator', { travelerLabel: travelerLabel(a, index) })}
                          disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === a.id }}
                          onPress={() => handlePromote(a.id, 'moderator')} hitSlop={6}>
                          <Shield size={15} color='#7C3AED' />
                        </Pressable>
                        <Pressable style={s.iconBtn}
                          accessibilityRole="button" accessibilityLabel={tr('ui.banFromThisEvent', { travelerLabel: travelerLabel(a, index) })}
                          disabled={deciding !== null} accessibilityState={{ disabled: deciding !== null, busy: deciding === a.id }}
                          onPress={() => handleBan(a.id)} hitSlop={6}>
                          <UserX size={15} color='#DC2626' />
                        </Pressable>
                      </View>}
                    </View>
                  ))
                )}
                {canAssign && <Text style={s.sectionNote}>
                  {tr('ui.crownCoHostShieldModeratorBan')}
                </Text>}
              </>
            )}

            {tab === 'attendance' && <EventAttendancePanel event={event} />}{tab === 'cohosts' && <EventCohostsPanel event={event} onChanged={onRefresh} />}{/* ── Waitlist tab ── */}
            {tab === 'waitlist' && (
              waitlistLoading ? (
                <ActivityIndicator color={color.signal} style={{ marginTop: space.xl }} />
              ) : waitlistFailed ? (
                <View style={s.empty}>
                  <Text accessibilityRole="alert" style={s.emptyText}>{tr('ui.couldntLoadWaitlist')}</Text>
                  <SmallButton centered label={tr('ui.retryWaitlist')} onPress={loadWaitlist} />
                </View>
              ) : waitlist.length === 0 ? (
                <View style={s.empty}><Text style={s.emptyText}>{tr('ui.waitlistIsEmpty')}</Text></View>
              ) : (
                <>
                  <View style={s.waitlistInfo}>
                    <Clock size={18} color='#2563EB' />
                    <Text style={s.waitlistInfoText}>
                      {tr('ui.whenSpotOpensNextPersonAutomatically')}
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
                            {tr('ui.offerExpires', { time: formatTime(entry.offerExpiresAt, { hour: '2-digit', minute: '2-digit' }) })}
                          </Text>
                        ) : null}
                      </View>
                      {canAssign && entry.userId !== event.hostId && <Pressable style={s.iconBtn}
                        accessibilityRole="button" accessibilityLabel={tr('ui.banFromThisEvent', { travelerLabel: travelerLabel(entry.user, index) })}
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
                  placeholder={tr('ui.searchNameHandle')}
                  placeholderTextColor={color.faint}
                  value={inviteQuery}
                  onChangeText={handleInviteSearch}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                {inviteSearching && <ActivityIndicator color={color.signal} style={{ marginTop: space.md }} />}{!inviteSearching && inviteFailed && (<View style={s.empty}><Text style={s.emptyText}>{tr('ui.weCouldntSearchTravelersJustNow')}</Text><Pressable style={[s.inviteBtn, { marginTop: space.sm }]} onPress={() => { void handleInviteSearch(inviteQuery); }} accessibilityRole="button" accessibilityLabel={tr('common.retry')}><Text style={s.inviteBtnText}>{tr('common.tryAgain')}</Text></Pressable></View>)}
                {!inviteSearching && !inviteFailed && inviteQuery.length >= 2 && inviteResults.length === 0 && (
                  <View style={s.empty}><Text style={s.emptyText}>{tr('ui.noUsersFound')}</Text></View>
                )}
                {inviteResults.map((u) => (
                  <View key={u.id} style={s.attendeeRow}>
                    <Avatar uri={u.avatarUrl ?? ''} user={u} size={36} />
                    <View style={{ flex: 1 }}>
                      <Text style={s.attendeeName} numberOfLines={1}>{u.displayName ?? u.username}</Text>
                      {u.username ? <Text style={s.requestMsg}>@{u.username}</Text> : null}
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={invitedIds.has(u.id) ? tr('ui.sent') : tr('common.invite')}
                      accessibilityState={{ busy: Boolean(inviteSending === u.id) }}
                      style={[s.inviteBtn, invitedIds.has(u.id) && s.inviteBtnSent]}
                      onPress={() => !invitedIds.has(u.id) && handleSendInvite(u.id)}
                      disabled={invitedIds.has(u.id) || inviteSending === u.id}
                    >
                      {inviteSending === u.id
                        ? <ActivityIndicator size="small" color={color.onInk} />
                        : <Text style={s.inviteBtnText}>{invitedIds.has(u.id) ? tr('ui.sent2') : tr('common.invite')}</Text>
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
                    <Text style={s.stateBtnText}>{tr('ui.editDetails')}</Text>
                  </Pressable>
                )}
                <Text style={s.controlsLabel}>{tr('ui.eventState')}</Text>
                <Text style={s.stateCurrent}>{trx('ui.current', { state: <Text style={{ fontWeight: '700' }}>{stateWord(event.state)}</Text> })}</Text>

                <View style={s.stateButtons}>
                  {event.state === 'draft' && (
                    <Pressable style={s.stateBtn} onPress={() => handleStateChange('open')}>
                      <Text style={s.stateBtnText}>{tr('ui.publishOpen')}</Text>
                    </Pressable>
                  )}
                  {['open', 'full', 'waitlist'].includes(event.state) && (
                    <Text style={s.sectionNote} testID="host-start-note">{startTransitionOn
                      ? tr('ui.theEventSwitchesHappeningNowStartTime')
                      : tr('ui.eventsDontStartAutomaticallyYetSoAttendance')}</Text>
                  )}
                  {event.state === 'started' && (
                    <Pressable style={s.stateBtn} onPress={() => handleStateChange('completed')}>
                      <Text style={s.stateBtnText}>{tr('ui.markAsCompleted')}</Text>
                    </Pressable>
                  )}
                  {!['cancelled', 'completed', 'archived'].includes(event.state) && (
                    <EventCancelControl eventId={event.id} onCancelled={onRefresh}
                      /* POST /events/:id/cancel records the reason, applies the host-cancel trust rule
                         and notifies everyone going; PATCH { state } did none of that. */ />
                  )}
                  {['open', 'started'].includes(event.state) && (
                    <Pressable style={s.stateBtn} onPress={handlePostpone}>
                      <Text style={s.stateBtnText}>{tr('ui.postponeBackToDraft')}</Text>
                    </Pressable>
                  )}
                  {!['archived', 'draft'].includes(event.state) && (
                    <Pressable style={[s.stateBtn, s.stateBtnDanger]} onPress={handleArchive}>
                      <Text style={[s.stateBtnText, { color: '#DC2626' }]}>{tr('ui.archiveEvent')}</Text>
                    </Pressable>
                  )}
                </View>

                {['open', 'started'].includes(event.state) && (
                  <>
                    <Text style={[s.controlsLabel, { marginTop: space.lg }]}>{tr('ui.rsvps')}</Text>
                    <Pressable style={[s.stateBtn, event.rsvpClosed ? s.stateBtnActive : {}]} onPress={handleToggleRsvp}>
                      <Text style={s.stateBtnText}>
                        {event.rsvpClosed ? tr('ui.reopenRsvps') : tr('ui.closeRsvps')}
                      </Text>
                    </Pressable>
                  </>
                )}

                {/* ── AI header image ── */}
                {aiHeadersEnabled && (
                  <>
                    <Text style={[s.controlsLabel, { marginTop: space.lg }]}>{tr('ui.headerImage')}</Text>
                    <Pressable
                      style={[s.stateBtn, s.stateBtnAi]}
                      onPress={() => setGenerateSheetVisible(true)}
                    >
                      <Sparkles size={15} color={color.signal} />
                      <Text style={[s.stateBtnText, { color: color.signal }, { flexShrink: 1 }]}>{tr('ui.generateHeaderImageAi')}</Text>
                    </Pressable>
                    {event.coverUrl ? (
                      <Text style={s.aiNote}>
                        {tr('ui.yourEventAlreadyHasHeaderImageAccepting')}
                      </Text>
                    ) : (
                      <Text style={s.aiNote}>
                        {tr('ui.aiWillCreateHeaderImageBasedEvent')}
                      </Text>
                    )}
                  </>
                )}

                <Text style={[s.controlsLabel, { marginTop: space.lg }]}>{tr('ui.postUpdate')}</Text>
                <TextInput
                  style={s.updateInput}
                  placeholder={tr('ui.announceChangeReminderNote')}
                  placeholderTextColor={color.faint}
                  value={updateBody}
                  onChangeText={setUpdateBody}
                  multiline
                  numberOfLines={3}
                  textAlignVertical="top"
                  maxLength={1000}
                />
                <Pressable
                  style={[s.postBtn, (!updateBody.trim() || posting) && { opacity: 0.5 }]}
                  onPress={handlePostUpdate}
                  disabled={!updateBody.trim() || posting}
                >
                  <Text style={s.postBtnText}>{posting ? tr('ui.posting') : tr('ui.postNotifyAttendees')}</Text>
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

const EVENT_STATE: Record<EventDetail['state'], string> = {
  draft: tr('ui.eventStateDraft'), open: tr('ui.eventStateOpen'), full: tr('ui.eventStateFull'), waitlist: tr('ui.eventStateWaitlist'),
  started: tr('ui.eventStateStarted'), completed: tr('ui.eventStateCompleted'), cancelled: tr('ui.eventStateCancelled'), archived: tr('ui.eventStateArchived'),
}; function stateWord(state: string): string { const word = (EVENT_STATE as Record<string, string>)[state] ?? codeText(state); return word.charAt(0).toLocaleUpperCase() + word.slice(1); }
