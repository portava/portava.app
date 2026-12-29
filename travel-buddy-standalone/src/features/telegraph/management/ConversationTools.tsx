import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native'; import { FormScrollView } from '../../../components/ui/FormScrollView.tsx';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../../../components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../../../context/SessionContext.tsx';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import type { TravelerSearchResult } from '../../../services/follows.ts';
import { recordSuggestionSelection } from '../../../platform/input-assistance/services/selectionRecorder.ts';
import { useInputAssistance } from '../../../platform/input-assistance/hooks/useInputAssistance.ts';
import { formConversationGroup, forwardThreadMessage, getMyThreads, getThreadControls, moderateThreadMember, updateMessageContentCapability, updateThreadControls, type CarryForwardSelection, type MessageContentCapability, type MsgResult, type ThreadControls, type ThreadControlState, type ThreadSummary } from '../../../services/messaging.ts';
import { useTelegraphPalette } from '../theme/telegraphTheme.ts';

import { CarryForwardPicker } from './CarryForwardPicker.tsx'; import { errorCopy } from '../../../lib/errorCopy.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts'; import { personLines, primaryIdentityText } from '../../../lib/displayIdentity.ts'; import { knownIdentityText } from '../../../lib/identityLine.ts';

export type ConversationToolMode = 'add' | 'forward' | 'manage' | 'permission';
export interface ConversationToolsProps { threadId: string; messageId?: string; mode: ConversationToolMode }
const TITLES = { add: 'Start a group', forward: 'Forward message', manage: 'Group settings', permission: 'Forwarding permission' };
const CAPABILITIES: Array<[MessageContentCapability, string, string]> = [
  ['NO_FORWARD', 'Do not forward', 'Keep this message in this conversation.'],
  ['ALLOW', 'Allow forwarding', 'People who can read this message may forward it.'],
  ['SOURCE_POLICY', 'Follow source privacy', 'A shared object keeps its current access rules.'],
  ['EXPIRES_WITH_SOURCE', 'Expire with source', 'Forwarded references expire when their source does.'],
];

export function ConversationTools({ threadId, messageId, mode }: ConversationToolsProps) {
  const p = useTelegraphPalette();
  const insets = useSafeAreaInsets();
  const { userId } = useSession();
  const ownerRef = useRef<MessagingOwnerRequest | null>(null);
  const busyRef = useRef(false);
  const forwardRequests = useRef(new Map<string, string>());
  const forwardRequestId = (target: string) => requestIdFor(`${userId}:${messageId}:${target}`);
  const requestIdFor = (key: string) => { // one id for one action, kept when it is tried again
    if (!forwardRequests.current.has(key)) forwardRequests.current.set(key, 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const n = Math.floor(Math.random() * 16); return (c === 'x' ? n : (n & 3) | 8).toString(16); }));
    return forwardRequests.current.get(key)!;
  };
  const [threads, setThreads] = useState<ThreadSummary[]>([]); const [someMissing, setSomeMissing] = useState(false); // the server left conversations out
  const [controls, setControls] = useState<ThreadControlState | null>(null); const stored = useRef<ThreadControls | null>(null); // the settings as the server last gave them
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
  const searchError = recipientSearch.unavailable ? 'People could not be loaded. Try your search again.' : null;
  const people = recipientSearch.suggestions.filter((person) => person.entityType === 'user' && !!person.entityId && person.entityId !== userId && !currentThread?.otherMembers.some((member) => member.id === person.entityId))
    .map((suggestion) => ({ id: suggestion.entityId!, displayName: personLines(suggestion.label, suggestion.subtitle, 'traveler').title, username: null, suggestion }));
  const load = useCallback(async () => {
    const owner = ownerRef.current;
    if (!owner?.isCurrent()) { setError('Sign in again to manage this conversation.'); setLoading(false); return; }
    setLoading(true); setError(null);
    const [list, settings] = await Promise.all([
      getMyThreads(owner),
      mode === 'manage' ? getThreadControls(threadId, owner) : Promise.resolve(null),
    ]);
    if (!owner.isCurrent()) return;
    if (!list.ok || !list.data) setError(errorCopy(list.message, 'Conversations could not be loaded. Try again.'));
    else { setThreads(list.data.threads); setSomeMissing(!!list.data.degraded?.length); }
    if (settings) {
      if (!settings.ok || !settings.data) setError(errorCopy(settings.message, 'Group settings are unavailable. Try again.'));
      else { stored.current = settings.data.controls; setControls(settings.data); setSlowMode(String(settings.data.controls.slowModeSeconds)); }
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
      else setError(errorCopy(result.message, 'The action could not be completed. Nothing has been confirmed.'));
    } catch { if (owner.isCurrent()) setError('Connection interrupted. Try again.'); }
    finally { if (ownerRef.current === owner) { busyRef.current = false; if (owner.isCurrent()) setBusy(false); } }
  }
  // A forward is confirmed only by an acknowledgement naming a message and the
  // very conversation the person chose. Anything else stays on the picker; the
  // request id is kept, so a retry cannot send a second copy.
  function confirmForward(thread: ThreadSummary, receipt: { id?: unknown; threadId?: unknown } | null | undefined) {
    if (typeof receipt?.id !== 'string' || !receipt.id.trim() || receipt.threadId !== thread.id) {
      setError('The forward could not be confirmed. Check the conversation before trying again.');
      return;
    }
    // Context comes only from the selected row, and only the field its own type owns.
    const contextId = thread.threadType === 'trip' && thread.tripId && !thread.circleOwnerId ? thread.tripId
      : thread.threadType === 'circle' && thread.circleOwnerId && !thread.tripId ? thread.circleOwnerId : undefined;
    setNotice('Message forwarded.');
    router.replace({ pathname: '/messages/[id]', params: { id: thread.id, threadType: thread.threadType, title: thread.title ?? undefined,
      otherUserId: thread.threadType === 'direct' || thread.threadType === 'rent_buddy_booking' ? thread.otherMembers[0]?.id : undefined,
      ...(contextId ? { contextId } : {}), ...(thread.mutedAt ? { muted: '1' } : {}) } } as never);
  }
  const text = { color: p.recvText };
  const secondary = { color: p.mute };
  function button(label: string, onPress: () => void, disabled = false, key = label) {
    return <Pressable key={key} accessibilityRole="button" accessibilityState={{ disabled: disabled || busy }} disabled={disabled || busy} onPress={onPress} style={[s.button, { backgroundColor: p.operational, opacity: disabled || busy ? 0.5 : 1 }]}><Text style={[s.buttonText, { color: p.operationalOn }]}>{label}</Text></Pressable>;
  }
  const groupForm = () => ({ userIds: selected.map((person) => person.id), title: title.trim() || undefined, ...(carried.length ? { carryForward: carried } : {}) });
  const groupKey = () => `${userId}:${threadId}:${JSON.stringify(groupForm())}`;
  // Only what was changed on this screen: another host may have changed the rest since it was opened.
  function changedControls(shown: ThreadControls): Partial<ThreadControls> {
    const now = { ...shown, slowModeSeconds: Number(slowMode) };
    return Object.fromEntries(Object.entries(now).filter(([key, value]) => value !== stored.current?.[key as keyof ThreadControls]));
  }
  function moderate(memberId: string, action: 'mute' | 'unmute' | 'remove') {
    const label = action === 'remove' ? 'Remove member' : action === 'mute' ? 'Mute member for 1 hour' : 'Unmute member';
    Alert.alert(label, action === 'remove' ? 'This person will lose access to this group. Earlier messages stay in the conversation.' : 'This changes their ability to send messages in this conversation.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Confirm', style: action === 'remove' ? 'destructive' : 'default', onPress: () => void run((owner) => moderateThreadMember(threadId, memberId, action, owner, 60), () => { setNotice(`${label}: confirmed.`); if (action === 'remove') void load(); }) },
    ]);
  }
  return <View style={[s.screen, { backgroundColor: p.surface, paddingTop: insets.top }]}>
    <View style={[s.header, { borderBottomColor: p.hairline }]}><Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(tabs)/messages')} style={s.back}><Text style={text}>Back</Text></Pressable><Text accessibilityRole="header" style={[s.heading, text]}>{TITLES[mode]}</Text></View>
    <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={[s.content, { paddingBottom: insets.bottom + 24 }]}>
      {loading ? <ActivityIndicator accessible accessibilityLabel="Loading conversation" color={p.operational} /> : null}
      {error ? <View accessibilityRole="alert"><Text style={[s.body, text]}>{error}</Text>{button('Reload', () => void load())}</View> : null}
      {!loading && someMissing && (mode === 'forward' || (mode !== 'permission' && !currentThread)) ? <View><Text accessibilityRole="alert" style={[s.body, text]}>Some conversations could not be loaded.</Text>{!error && button('Reload', () => void load())}</View> : null}
      {notice ? <Text accessibilityLiveRegion="polite" style={[s.body, text]}>{notice}</Text> : null}
      {!loading && mode === 'add' && <>
        <Text style={[s.body, secondary]}>Create a new group with the people in this chat. Your direct conversation and its messages stay private.</Text>
        <TextInput accessibilityLabel="Group name" value={title} onChangeText={setTitle} maxLength={80} placeholder="Group name (optional)" placeholderTextColor={p.mute} style={[s.input, text, { borderColor: p.hairline }]} />
        <TextInput accessibilityLabel="Search people" value={query} onChangeText={setQuery} autoCapitalize="none" placeholder="Search by name or username" placeholderTextColor={p.mute} style={[s.input, text, { borderColor: p.hairline }]} />
        {selected.map((person) => button(`Remove ${primaryIdentityText(person, 'traveler')}`, () => setSelected((items) => items.filter((item) => item.id !== person.id)), false, person.id))}
        {searching && <ActivityIndicator accessible accessibilityLabel="Searching people" color={p.operational} />}
        {searchError && <Text accessibilityRole="alert" style={text}>{searchError}</Text>}
        {!searching && query.trim().length >= 2 && !people.length && !searchError && <Text style={secondary}>No matching people.</Text>}
        {people.filter((person) => !selected.some((item) => item.id === person.id)).map((person) => button(`Add ${primaryIdentityText(person, 'traveler')}`, () => {
          recordSuggestionSelection(person.suggestion, { policy: recipientSearch.policy, query });
          setSelected(items => [...items, { id: person.id, displayName: person.displayName, username: person.username }]);
        }, selected.length >= 10, person.id))}
        <Text style={[s.body, secondary]}>{selected.length}/10 people selected</Text>
        <CarryForwardPicker key={`${userId}:${threadId}`} threadId={threadId} owner={ownerRef.current} selected={carried} onChange={setCarried} disabled={busy} />
        {button('Create group', () => void run((owner) => formConversationGroup(threadId, { ...groupForm(), requestId: requestIdFor(groupKey()) }, owner), (data) => { forwardRequests.current.delete(groupKey()); router.replace({ pathname: '/messages/[id]', params: { id: data.threadId, threadType: 'group', title: title.trim() || 'Group chat' } } as never); }), selected.length === 0 || !currentThread)}
      </>}
      {!loading && mode === 'forward' && <>
        <Text style={[s.body, secondary]}>Choose a conversation. The original message’s forwarding and access rules still apply.</Text>
        {threads.filter((thread) => thread.id !== threadId && !thread.archivedAt && !thread.isE2ee && thread.threadType !== 'rent_buddy_booking').map((thread) => button(thread.title ?? (thread.otherMembers.map(knownIdentityText).filter(Boolean).join(', ') || 'Conversation'), () => void run((owner) => forwardThreadMessage(thread.id, messageId ?? '', owner, forwardRequestId(thread.id)), (receipt) => confirmForward(thread, receipt)), !messageId, thread.id))}
        {!error && !someMissing && threads.filter((thread) => thread.id !== threadId && !thread.archivedAt && !thread.isE2ee && thread.threadType !== 'rent_buddy_booking').length === 0 && <Text style={secondary}>No eligible conversations. Start a chat first.</Text>}
      </>}
      {!loading && mode === 'permission' && <>
        <Text style={[s.body, secondary]}>Choose how this message may be forwarded. These settings do not grant access to a private source.</Text>
        {CAPABILITIES.map(([capability, label, detail]) => <View key={capability}><Text style={[s.body, secondary]}>{detail}</Text>{button(label, () => void run((owner) => updateMessageContentCapability(threadId, messageId ?? '', capability, owner), () => setNotice(`${label}: saved.`)), !messageId)}</View>)}
      </>}
      {!loading && mode === 'manage' && controls && <>
        {controls.mutedUntil && <Text style={[s.body, text]}>You are muted {controls.mutedUntil === 'indefinite' ? 'until a host lifts the mute' : `until ${dayTime(controls.mutedUntil)}`}.</Text>}
        <Text style={[s.body, secondary]}>{controls.isHost ? 'Host controls apply to every sending method.' : 'Only hosts can change these settings.'}</Text>
        {(['postingPolicy', 'mediaPolicy', 'linkPolicy'] as const).map((key, index) => <View key={key} style={s.row}><Text style={[s.body, text]}>{['Only hosts can post', 'Only hosts can send media', 'Only hosts can send links'][index]}</Text><Switch accessibilityLabel={['Only hosts can post', 'Only hosts can send media', 'Only hosts can send links'][index]} disabled={!controls.isHost || busy} value={controls.controls[key] === 'hosts_only'} onValueChange={(value) => setControls({ ...controls, controls: { ...controls.controls, [key]: value ? 'hosts_only' : 'everyone' } })} /></View>)}
        <Text style={[s.body, text]}>Seconds between messages (0–3600)</Text>
        <TextInput accessibilityLabel="Slow mode seconds" editable={controls.isHost && !busy} keyboardType="number-pad" value={slowMode} onChangeText={setSlowMode} style={[s.input, text, { borderColor: p.hairline }]} />
        {controls.isHost && button('Save group settings', () => void run((owner) => updateThreadControls(threadId, changedControls(controls.controls), owner), (data) => { stored.current = data.controls; setControls({ ...controls, controls: data.controls }); setSlowMode(String(data.controls.slowModeSeconds)); setNotice('Group settings saved.'); }), !/^\d+$/.test(slowMode) || Number(slowMode) > 3600)}
        <Text accessibilityRole="header" style={[s.heading, text]}>Members</Text>
        {currentThread?.otherMembers.map((member) => <View key={member.id} style={[s.member, { borderColor: p.hairline }]}><Text style={[s.body, text]}>{primaryIdentityText(member)}</Text>{controls.isHost && <>{button('Mute for 1 hour', () => moderate(member.id, 'mute'), false, 'mute')}{button('Unmute member', () => moderate(member.id, 'unmute'), false, 'unmute')}{currentThread.threadType === 'group' && button('Remove member', () => moderate(member.id, 'remove'), false, 'remove')}</>}</View>)}
        {currentThread?.threadType !== 'group' && controls.isHost && <Text style={[s.body, secondary]}>Manage trip or circle membership from its own page.</Text>}
      </>}
      {busy && <ActivityIndicator accessible accessibilityLabel="Saving" color={p.operational} />}
    </FormScrollView>
  </View>;
}
const s = StyleSheet.create({
  screen: { flex: 1 }, header: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, padding: 12, gap: 12 }, back: { minHeight: 44, minWidth: 48, justifyContent: 'center' }, heading: { fontSize: 20, fontWeight: '700', flexShrink: 1 }, content: { padding: 20, gap: 16 }, body: { fontSize: 16, lineHeight: 23, flexShrink: 1 }, input: { borderWidth: 1, borderRadius: 12, padding: 14, fontSize: 16, minHeight: 48, textAlign: 'auto' }, button: { padding: 14, minHeight: 48, borderRadius: 12, justifyContent: 'center' }, buttonText: { fontSize: 16, fontWeight: '600' }, row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }, member: { paddingVertical: 16, borderTopWidth: 1, gap: 10 },
});
