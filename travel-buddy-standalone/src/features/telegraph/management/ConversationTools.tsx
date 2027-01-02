import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text, TextInput, View } from 'react-native'; import { Forward, UserMinus, UserPlus, type LucideIcon } from 'lucide-react-native'; import { FormScrollView } from '../../../components/ui/FormScrollView.tsx';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../../../components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../../../context/SessionContext.tsx';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import type { TravelerSearchResult } from '../../../services/follows.ts';
import { recordSuggestionSelection } from '../../../platform/input-assistance/services/selectionRecorder.ts';
import { useInputAssistance } from '../../../platform/input-assistance/hooks/useInputAssistance.ts';
import { formConversationGroup, forwardThreadMessage, getMyThreads, getThreadControls, moderateThreadMember, updateMessageContentCapability, updateThreadControls, type CarryForwardSelection, type MessageContentCapability, type MsgResult, type ThreadControls, type ThreadControlState, type ThreadSummary } from '../../../services/messaging.ts';
import { useTelegraphTheme } from '../theme/telegraphTheme.ts'; import { Avatar } from '../../../components/ui/Avatar.tsx';
import { InkSwitch, PageButton, PageHead, makePageLook } from '../ui/PageParts.tsx'; import { pressedLook } from '../ui/look.ts';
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
  const { palette: p, styles: s } = useTelegraphTheme(makePageLook);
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
  const button = (label: string, onPress: () => void, disabled = false, key = label, tone: 'main' | 'quiet' | 'raised' | 'danger' = 'quiet', /** Said aloud after the label, where the page shows the same button once for every member. */ who?: string) =>
    <PageButton key={key} label={label} accessibilityLabel={who ? `${label}, ${who}` : undefined} tone={tone} disabled={disabled || busy} onPress={onPress} />;
  /** Somebody, or a conversation, that one press adds, takes out or sends to. */
  function person(label: string, Icon: LucideIcon, face: { uri?: string | null; name?: string | null; kind?: 'person' | 'trip' | 'circle' | 'group' }, onPress: () => void, disabled: boolean, key: string) {
    return <Pressable key={key} accessibilityRole="button" accessibilityState={{ disabled: disabled || busy }} disabled={disabled || busy} onPress={onPress}
      style={({ pressed }) => [s.person, (disabled || busy) && s.off, pressed && pressedLook]}>
      <Avatar size={48} uri={face.uri} name={face.name} kind={face.kind} />
      <Text style={s.personName} numberOfLines={2}>{label}</Text>
      <Icon size={21} strokeWidth={2.2} color={p.recvText} />
    </Pressable>;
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
  const eligible = threads.filter((thread) => thread.id !== threadId && !thread.archivedAt && !thread.isE2ee && thread.threadType !== 'rent_buddy_booking');
  return <View style={[s.page, { paddingTop: insets.top }]}>
    <PageHead title={TITLES[mode]} onBack={() => returnToPreviousScreen('/(tabs)/messages')} />
    <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={[s.content, { paddingBottom: insets.bottom + 24 }]}>
      {loading ? <ActivityIndicator accessible accessibilityLabel="Loading conversation" color={p.recvText} /> : null}
      {error ? <View accessibilityRole="alert" style={s.panel}><Text style={s.words}>{error}</Text>{button('Reload', () => void load(), false, 'reload', 'raised')}</View> : null}
      {!loading && someMissing && (mode === 'forward' || (mode !== 'permission' && !currentThread)) ? <View style={s.panel}><Text accessibilityRole="alert" style={s.words}>Some conversations could not be loaded.</Text>{!error && button('Reload', () => void load(), false, 'reload', 'raised')}</View> : null}
      {notice ? <Text accessibilityLiveRegion="polite" style={s.words}>{notice}</Text> : null}
      {!loading && mode === 'add' && <>
        <Text style={s.quietWords}>Create a new group with the people in this chat. Your direct conversation and its messages stay private.</Text>
        <TextInput accessibilityLabel="Group name" value={title} onChangeText={setTitle} maxLength={80} placeholder="Group name (optional)" placeholderTextColor={p.mute} style={s.field} />
        <TextInput accessibilityLabel="Search people" value={query} onChangeText={setQuery} autoCapitalize="none" placeholder="Search by name or username" placeholderTextColor={p.mute} style={s.field} />
        {selected.map((one) => person(`Remove ${primaryIdentityText(one, 'traveler')}`, UserMinus, { name: primaryIdentityText(one, 'traveler') }, () => setSelected((items) => items.filter((item) => item.id !== one.id)), false, one.id))}
        {searching && <ActivityIndicator accessible accessibilityLabel="Searching people" color={p.recvText} />}
        {searchError && <Text accessibilityRole="alert" style={s.words}>{searchError}</Text>}
        {!searching && query.trim().length >= 2 && !people.length && !searchError && <Text style={s.quietWords}>No matching people.</Text>}
        {people.filter((found) => !selected.some((item) => item.id === found.id)).map((found) => person(`Add ${primaryIdentityText(found, 'traveler')}`, UserPlus, { name: primaryIdentityText(found, 'traveler') }, () => {
          recordSuggestionSelection(found.suggestion, { policy: recipientSearch.policy, query });
          setSelected(items => [...items, { id: found.id, displayName: found.displayName, username: found.username }]);
        }, selected.length >= 10, found.id))}
        <Text style={s.quietWords}>{selected.length}/10 people selected</Text>
        <CarryForwardPicker key={`${userId}:${threadId}`} threadId={threadId} owner={ownerRef.current} selected={carried} onChange={setCarried} disabled={busy} />
        {button('Create group', () => void run((owner) => formConversationGroup(threadId, { ...groupForm(), requestId: requestIdFor(groupKey()) }, owner), (data) => { forwardRequests.current.delete(groupKey()); router.replace({ pathname: '/messages/[id]', params: { id: data.threadId, threadType: 'group', title: title.trim() || 'Group chat' } } as never); }), selected.length === 0 || !currentThread, 'create', 'main')}
      </>}
      {!loading && mode === 'forward' && <>
        <Text style={s.quietWords}>Choose a conversation. The original message’s forwarding and access rules still apply.</Text>
        <View>{eligible.map((thread) => { const name = thread.title ?? (thread.otherMembers.map(knownIdentityText).filter(Boolean).join(', ') || 'Conversation'); const one = thread.threadType === 'direct' ? thread.otherMembers[0] : undefined;
          return person(name, Forward, { uri: one?.avatarUrl, name, kind: thread.threadType === 'trip' ? 'trip' : thread.threadType === 'circle' ? 'circle' : one ? 'person' : 'group' },
            () => void run((owner) => forwardThreadMessage(thread.id, messageId ?? '', owner, forwardRequestId(thread.id)), (receipt) => confirmForward(thread, receipt)), !messageId, thread.id); })}</View>
        {!error && !someMissing && eligible.length === 0 && <Text style={s.quietWords}>No eligible conversations. Start a chat first.</Text>}
      </>}
      {!loading && mode === 'permission' && <>
        <Text style={s.quietWords}>Choose how this message may be forwarded. These settings do not grant access to a private source.</Text>
        {CAPABILITIES.map(([capability, label, detail]) => <View key={capability} style={s.panel}><Text style={s.words}>{detail}</Text>{button(label, () => void run((owner) => updateMessageContentCapability(threadId, messageId ?? '', capability, owner), () => setNotice(`${label}: saved.`)), !messageId, capability, 'raised')}</View>)}
      </>}
      {!loading && mode === 'manage' && controls && <>
        {controls.mutedUntil && <Text style={s.words}>You are muted {controls.mutedUntil === 'indefinite' ? 'until a host lifts the mute' : `until ${dayTime(controls.mutedUntil)}`}.</Text>}
        <Text style={s.quietWords}>{controls.isHost ? 'Host controls apply to every sending method.' : 'Only hosts can change these settings.'}</Text>
        <View style={s.panel}>
          {(['postingPolicy', 'mediaPolicy', 'linkPolicy'] as const).map((key, index) => <View key={key} style={s.row}><Text style={s.rowWords}>{['Only hosts can post', 'Only hosts can send media', 'Only hosts can send links'][index]}</Text><InkSwitch accessibilityLabel={['Only hosts can post', 'Only hosts can send media', 'Only hosts can send links'][index]} disabled={!controls.isHost || busy} value={controls.controls[key] === 'hosts_only'} onValueChange={(value) => setControls({ ...controls, controls: { ...controls.controls, [key]: value ? 'hosts_only' : 'everyone' } })} /></View>)}
          <Text style={s.rowWords}>Seconds between messages (0 to 3600)</Text>
          <TextInput accessibilityLabel="Slow mode seconds" editable={controls.isHost && !busy} keyboardType="number-pad" value={slowMode} onChangeText={setSlowMode} style={[s.field, s.fieldRaised]} />
        </View>
        {controls.isHost && button('Save group settings', () => void run((owner) => updateThreadControls(threadId, changedControls(controls.controls), owner), (data) => { stored.current = data.controls; setControls({ ...controls, controls: data.controls }); setSlowMode(String(data.controls.slowModeSeconds)); setNotice('Group settings saved.'); }), !/^\d+$/.test(slowMode) || Number(slowMode) > 3600, 'save', 'main')}
        <Text accessibilityRole="header" style={[s.heading, { marginTop: 14 }]}>Members</Text>
        {currentThread?.otherMembers.map((member) => <View key={member.id} style={controls.isHost ? s.panel : null}>
          <View style={s.person}><Avatar size={48} uri={member.avatarUrl} name={primaryIdentityText(member)} /><Text style={s.personName}>{primaryIdentityText(member)}</Text></View>
          {controls.isHost && <>{button('Mute for 1 hour', () => moderate(member.id, 'mute'), false, 'mute', 'raised', primaryIdentityText(member))}{button('Unmute member', () => moderate(member.id, 'unmute'), false, 'unmute', 'raised', primaryIdentityText(member))}{currentThread.threadType === 'group' && button('Remove member', () => moderate(member.id, 'remove'), false, 'remove', 'danger', primaryIdentityText(member))}</>}</View>)}
        {currentThread?.threadType !== 'group' && controls.isHost && <Text style={s.quietWords}>Manage trip or circle membership from its own page.</Text>}
      </>}
      {busy && <ActivityIndicator accessible accessibilityLabel="Saving" color={p.recvText} />}
    </FormScrollView>
  </View>;
}
