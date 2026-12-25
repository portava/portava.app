import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native'; import { FormScrollView } from '../../../components/ui/FormScrollView.tsx';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../../../context/SessionContext.tsx';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import type { TravelerSearchResult } from '../../../services/follows.ts';
import { recordSuggestionSelection } from '../../../platform/input-assistance/services/selectionRecorder.ts';
import { useInputAssistance } from '../../../platform/input-assistance/hooks/useInputAssistance.ts';
import { formConversationGroup, forwardThreadMessage, getMyThreads, getThreadControls, moderateThreadMember, updateMessageContentCapability, updateThreadControls, type CarryForwardSelection, type MessageContentCapability, type MsgResult, type ThreadControlState, type ThreadSummary } from '../../../services/messaging.ts';
import { useTelegraphPalette } from '../theme/telegraphTheme.ts';

import { CarryForwardPicker } from './CarryForwardPicker.tsx'; import { errorCopy } from '../../../lib/errorCopy.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts'; import { latinDigits, tr } from '../../../i18n/index.ts'; import { commaList } from '../../../lib/inLine.ts';

export type ConversationToolMode = 'add' | 'forward' | 'manage' | 'permission';
export interface ConversationToolsProps { threadId: string; messageId?: string; mode: ConversationToolMode }
const HOSTS_ONLY = [tr('telegraph.onlyHostsCanPost'), tr('telegraph.onlyHostsCanSendMedia'), tr('telegraph.onlyHostsCanSendLinks')]; const TITLES = { add: tr('telegraph.startAGroup'), forward: tr('telegraph.forwardMessage'), manage: tr('telegraph.groupSettings'), permission: tr('telegraph.forwardingPermission') };
const CAPABILITIES: Array<[MessageContentCapability, string, string]> = [
  ['NO_FORWARD', tr('telegraph.doNotForward'), tr('telegraph.keepMessageConversation')],
  ['ALLOW', tr('telegraph.allowForwarding'), tr('telegraph.peopleWhoCanReadMessageMayForward')],
  ['SOURCE_POLICY', tr('telegraph.followSourcePrivacy'), tr('telegraph.aSharedObjectKeepsCurrentAccessRules')],
  ['EXPIRES_WITH_SOURCE', tr('telegraph.expireWithSource'), tr('telegraph.forwardedReferencesExpireWhenTheirSource')],
];

export function ConversationTools({ threadId, messageId, mode }: ConversationToolsProps) {
  const p = useTelegraphPalette();
  const insets = useSafeAreaInsets();
  const { userId } = useSession();
  const ownerRef = useRef<MessagingOwnerRequest | null>(null);
  const busyRef = useRef(false);
  const forwardRequests = useRef(new Map<string, string>());
  const forwardRequestId = (target: string) => {
    const key = `${userId}:${messageId}:${target}`;
    if (!forwardRequests.current.has(key)) forwardRequests.current.set(key, 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const n = Math.floor(Math.random() * 16); return (c === 'x' ? n : (n & 3) | 8).toString(16); }));
    return forwardRequests.current.get(key)!;
  };
  const [threads, setThreads] = useState<ThreadSummary[]>([]); const [someMissing, setSomeMissing] = useState(false); // the server left conversations out
  const [controls, setControls] = useState<ThreadControlState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [selected, setSelected] = useState<Array<Pick<TravelerSearchResult, 'id' | 'displayName' | 'username'>>>([]);
  const [carried, setCarried] = useState<CarryForwardSelection[]>([]);
  const [title, setTitle] = useState('');
  const [slowMode, setSlowMode] = useState('0');
  const currentThread = threads.find((thread) => thread.id === threadId);
  // Recipient search shares the platform's policy, cancellation, cache scope,
  // and eligibility checks instead of starting another keystroke request loop.
  const recipientSearch = useInputAssistance({ fieldId: 'telegraph.recipient', context: 'telegraph_recipient', text: query,
    enabled: focused && mode === 'add' && !!userId && query.trim().length >= 2 });
  const searching = recipientSearch.loading;
  const searchError = recipientSearch.unavailable ? tr('telegraph.peopleCouldNotLoadedTrySearchAgain') : null;
  const people = recipientSearch.suggestions.filter((person) => person.entityType === 'user' && !!person.entityId && person.entityId !== userId && !currentThread?.otherMembers.some((member) => member.id === person.entityId))
    .map((suggestion) => ({ id: suggestion.entityId!, displayName: suggestion.label, username: null, suggestion }));
  const load = useCallback(async () => {
    const owner = ownerRef.current;
    if (!owner?.isCurrent()) { setError(tr('telegraph.signAgainManageConversation')); setLoading(false); return; }
    setLoading(true); setError(null);
    const [list, settings] = await Promise.all([
      getMyThreads(owner),
      mode === 'manage' ? getThreadControls(threadId, owner) : Promise.resolve(null),
    ]);
    if (!owner.isCurrent()) return;
    if (!list.ok || !list.data) setError(errorCopy(list.message, tr('telegraph.conversationsCouldNotLoadedTryAgain')));
    else { setThreads(list.data.threads); setSomeMissing(!!list.data.degraded?.length); }
    if (settings) {
      if (!settings.ok || !settings.data) setError(errorCopy(settings.message, tr('telegraph.groupSettingsUnavailableTryAgain')));
      else { setControls(settings.data); setSlowMode(String(settings.data.controls.slowModeSeconds)); }
    }
    setLoading(false);
  }, [threadId, mode]);
  useFocusEffect(useCallback(() => {
    const owner = captureMessagingOwnerRequest();
    ownerRef.current = owner;
    setFocused(true);
    setThreads([]); setSomeMissing(false); setControls(null); setSelected([]); setCarried([]); setNotice(null); setBusy(false); busyRef.current = false;
    void load();
    return () => { setFocused(false); owner?.invalidate(); if (ownerRef.current === owner) ownerRef.current = null; };
  }, [userId, load]));

  async function run<T>(action: (owner: MessagingOwnerRequest) => Promise<MsgResult<T>>, success: (data: T) => void) {
    const owner = ownerRef.current;
    if (busyRef.current || !owner?.isCurrent()) return;
    busyRef.current = true; setBusy(true); setError(null); setNotice(null);
    try {
      const result = await action(owner);
      if (!owner.isCurrent()) return;
      if (result.ok && result.data) success(result.data);
      else setError(errorCopy(result.message, tr('telegraph.theActionCouldNotCompletedNothingHas')));
    } catch { if (owner.isCurrent()) setError(tr('telegraph.connectionInterruptedTryAgain')); }
    finally { if (ownerRef.current === owner) { busyRef.current = false; if (owner.isCurrent()) setBusy(false); } }
  }
  // A forward is confirmed only by an acknowledgement naming a message and the
  // very conversation the person chose. Anything else stays on the picker; the
  // request id is kept, so a retry cannot send a second copy.
  function confirmForward(thread: ThreadSummary, receipt: { id?: unknown; threadId?: unknown } | null | undefined) {
    if (typeof receipt?.id !== 'string' || !receipt.id.trim() || receipt.threadId !== thread.id) {
      setError(tr('telegraph.theForwardCouldNotConfirmedCheckConversation'));
      return;
    }
    // Context comes only from the selected row, and only the field its own type owns.
    const contextId = thread.threadType === 'trip' && thread.tripId && !thread.circleOwnerId ? thread.tripId
      : thread.threadType === 'circle' && thread.circleOwnerId && !thread.tripId ? thread.circleOwnerId : undefined;
    setNotice(tr('telegraph.messageForwarded'));
    router.replace({ pathname: '/messages/[id]', params: { id: thread.id, threadType: thread.threadType, title: thread.title ?? undefined,
      otherUserId: thread.threadType === 'direct' || thread.threadType === 'rent_buddy_booking' ? thread.otherMembers[0]?.id : undefined,
      ...(contextId ? { contextId } : {}), ...(thread.mutedAt ? { muted: '1' } : {}) } } as never);
  }
  const text = { color: p.recvText };
  const secondary = { color: p.mute };
  function button(label: string, onPress: () => void, disabled = false, key = label) {
    return <Pressable key={key} accessibilityRole="button" accessibilityState={{ disabled: disabled || busy }} disabled={disabled || busy} onPress={onPress} style={[s.button, { backgroundColor: p.operational, opacity: disabled || busy ? 0.5 : 1 }]}><Text style={[s.buttonText, { color: p.operationalOn }]}>{label}</Text></Pressable>;
  }
  function moderate(memberId: string, action: 'mute' | 'unmute' | 'remove') {
    const label = action === 'remove' ? tr('telegraph.removeMember') : action === 'mute' ? tr('telegraph.muteMember1Hour') : tr('telegraph.unmuteMember');
    Alert.alert(label, action === 'remove' ? tr('telegraph.thisPersonWillLoseAccessGroupEarlier') : tr('telegraph.thisChangesTheirAbilitySendMessages'), [
      { text: tr('common.cancel'), style: 'cancel' },
      { text: tr('common.confirm'), style: action === 'remove' ? 'destructive' : 'default', onPress: () => void run((owner) => moderateThreadMember(threadId, memberId, action, owner, 60), () => { setNotice(tr('telegraph.confirmed2', { label })); if (action === 'remove') void load(); }) },
    ]);
  }
  return <View style={[s.screen, { backgroundColor: p.surface, paddingTop: insets.top }]}>
    <View style={[s.header, { borderBottomColor: p.hairline }]}><Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} style={s.back}><Text style={text}>{tr('common.back')}</Text></Pressable><Text accessibilityRole="header" style={[s.heading, text]}>{TITLES[mode]}</Text></View>
    <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={[s.content, { paddingBottom: insets.bottom + 24 }]}>
      {loading ? <ActivityIndicator accessibilityLabel={tr('telegraph.loadingConversation')} color={p.operational} /> : null}
      {error ? <View accessibilityRole="alert"><Text style={[s.body, text]}>{error}</Text>{button(tr('telegraph.reload'), () => void load())}</View> : null}
      {!loading && someMissing && (mode === 'forward' || (mode !== 'permission' && !currentThread)) ? <View><Text accessibilityRole="alert" style={[s.body, text]}>{tr('telegraph.someConversationsCouldNotLoaded')}</Text>{!error && button(tr('telegraph.reload'), () => void load())}</View> : null}
      {notice ? <Text accessibilityLiveRegion="polite" style={[s.body, text]}>{notice}</Text> : null}
      {!loading && mode === 'add' && <>
        <Text style={[s.body, secondary]}>{tr('telegraph.createNewGroupPeopleChatDirectConversation')}</Text>
        <TextInput accessibilityLabel={tr('telegraph.groupName')} value={title} onChangeText={setTitle} maxLength={80} placeholder={tr('telegraph.groupNameOptional')} placeholderTextColor={p.mute} style={[s.input, text, { borderColor: p.hairline }]} />
        <TextInput accessibilityLabel={tr('telegraph.searchPeople')} value={query} onChangeText={setQuery} autoCapitalize="none" placeholder={tr('telegraph.searchNameUsername')} placeholderTextColor={p.mute} style={[s.input, text, { borderColor: p.hairline }]} />
        {selected.map((person) => button(tr('telegraph.remove', { displayName: person.displayName ?? person.username ?? tr('telegraph.traveler2') }), () => setSelected((items) => items.filter((item) => item.id !== person.id)), false, person.id))}
        {searching && <ActivityIndicator accessibilityLabel={tr('telegraph.searchingPeople')} color={p.operational} />}
        {searchError && <Text accessibilityRole="alert" style={text}>{searchError}</Text>}
        {!searching && query.trim().length >= 2 && !people.length && !searchError && <Text style={secondary}>{tr('telegraph.noMatchingPeople')}</Text>}
        {people.filter((person) => !selected.some((item) => item.id === person.id)).map((person) => button(tr('telegraph.add', { displayName: person.displayName ?? person.username ?? tr('telegraph.traveler2') }), () => {
          recordSuggestionSelection(person.suggestion, { policy: recipientSearch.policy, query });
          setSelected(items => [...items, { id: person.id, displayName: person.displayName, username: person.username }]);
        }, selected.length >= 10, person.id))}
        <Text style={[s.body, secondary]}>{tr('telegraph.n10PeopleSelected', { count: selected.length })}</Text>
        <CarryForwardPicker key={`${userId}:${threadId}`} threadId={threadId} owner={ownerRef.current} selected={carried} onChange={setCarried} disabled={busy} />
        {button(tr('telegraph.createGroup'), () => void run((owner) => formConversationGroup(threadId, { userIds: selected.map((person) => person.id), title: title.trim() || undefined, ...(carried.length ? { carryForward: carried } : {}) }, owner), (data) => router.replace({ pathname: '/messages/[id]', params: { id: data.threadId, threadType: 'group', title: title.trim() || tr('telegraph.groupChat') } } as never)), selected.length === 0 || !currentThread)}
      </>}
      {!loading && mode === 'forward' && <>
        <Text style={[s.body, secondary]}>{tr('telegraph.chooseConversationOriginalMessagesForwarding')}</Text>
        {threads.filter((thread) => thread.id !== threadId && !thread.archivedAt && !thread.isE2ee && thread.threadType !== 'rent_buddy_booking').map((thread) => button(thread.title ?? (commaList(thread.otherMembers.map((member) => member.name || member.handle)) || tr('telegraph.conversation')), () => void run((owner) => forwardThreadMessage(thread.id, messageId ?? '', owner, forwardRequestId(thread.id)), (receipt) => confirmForward(thread, receipt)), !messageId, thread.id))}
        {!error && !someMissing && threads.filter((thread) => thread.id !== threadId && !thread.archivedAt && !thread.isE2ee && thread.threadType !== 'rent_buddy_booking').length === 0 && <Text style={secondary}>{tr('telegraph.noEligibleConversationsStartChatFirst')}</Text>}
      </>}
      {!loading && mode === 'permission' && <>
        <Text style={[s.body, secondary]}>{tr('telegraph.chooseHowMessageMayForwardedTheseSettings')}</Text>
        {CAPABILITIES.map(([capability, label, detail]) => <View key={capability}><Text style={[s.body, secondary]}>{detail}</Text>{button(label, () => void run((owner) => updateMessageContentCapability(threadId, messageId ?? '', capability, owner), () => setNotice(tr('telegraph.saved2', { label }))), !messageId)}</View>)}
      </>}
      {!loading && mode === 'manage' && controls && <>
        {controls.mutedUntil && <Text style={[s.body, text]}>{controls.mutedUntil === 'indefinite' ? tr('telegraph.youMutedUntilHostLiftsMute') : tr('telegraph.youAreMutedUntil', { dateTime: dayTime(controls.mutedUntil) })}</Text>}
        <Text style={[s.body, secondary]}>{controls.isHost ? tr('telegraph.hostControlsApplyEverySendingMethod') : tr('telegraph.onlyHostsCanChangeTheseSettings')}</Text>
        {(['postingPolicy', 'mediaPolicy', 'linkPolicy'] as const).map((key, index) => <View key={key} style={s.row}><Text style={[s.body, text]}>{HOSTS_ONLY[index]}</Text><Switch accessibilityLabel={HOSTS_ONLY[index]} disabled={!controls.isHost || busy} value={controls.controls[key] === 'hosts_only'} onValueChange={(value) => setControls({ ...controls, controls: { ...controls.controls, [key]: value ? 'hosts_only' : 'everyone' } })} /></View>)}
        <Text style={[s.body, text]}>{tr('telegraph.secondsBetweenMessages03600')}</Text>
        <TextInput accessibilityLabel={tr('telegraph.slowModeSeconds')} editable={controls.isHost && !busy} keyboardType="number-pad" value={slowMode} onChangeText={(v) => setSlowMode(latinDigits(v))} style={[s.input, text, { borderColor: p.hairline }]} />
        {controls.isHost && button(tr('telegraph.saveGroupSettings'), () => void run((owner) => updateThreadControls(threadId, { ...controls.controls, slowModeSeconds: Number(slowMode) }, owner), (data) => { setControls({ ...controls, controls: data.controls }); setNotice(tr('telegraph.groupSettingsSaved')); }), !/^\d+$/.test(slowMode) || Number(slowMode) > 3600)}
        <Text accessibilityRole="header" style={[s.heading, text]}>{tr('telegraph.members2')}</Text>
        {currentThread?.otherMembers.map((member) => <View key={member.id} style={[s.member, { borderColor: p.hairline }]}><Text style={[s.body, text]}>{member.name || member.handle}</Text>{controls.isHost && <>{button(tr('telegraph.muteFor1Hour'), () => moderate(member.id, 'mute'), false, 'mute')}{button(tr('telegraph.unmuteMember'), () => moderate(member.id, 'unmute'), false, 'unmute')}{currentThread.threadType === 'group' && button(tr('telegraph.removeMember'), () => moderate(member.id, 'remove'), false, 'remove')}</>}</View>)}
        {currentThread?.threadType !== 'group' && controls.isHost && <Text style={[s.body, secondary]}>{tr('telegraph.manageTripCircleMembershipFromOwnPage')}</Text>}
      </>}
      {busy && <ActivityIndicator accessibilityLabel={tr('telegraph.saving')} color={p.operational} />}
    </FormScrollView>
  </View>;
}
const s = StyleSheet.create({
  screen: { flex: 1 }, header: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, padding: 12, gap: 12 }, back: { minHeight: 44, minWidth: 48, justifyContent: 'center' }, heading: { fontSize: 20, fontWeight: '700', flexShrink: 1 }, content: { padding: 20, gap: 16 }, body: { fontSize: 16, lineHeight: 23, flexShrink: 1 }, input: { borderWidth: 1, borderRadius: 12, padding: 14, fontSize: 16, minHeight: 48, textAlign: 'auto' }, button: { padding: 14, minHeight: 48, borderRadius: 12, justifyContent: 'center' }, buttonText: { fontSize: 16, fontWeight: '600' }, row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }, member: { paddingVertical: 16, borderTopWidth: 1, gap: 10 },
});
