/**
 * RememberTogetherPanel — "Remember this together" on a Memory's detail screen
 * (§5 shared-experience anchor + participant consent; census-highlights-memories
 * H53; server routes/memorySharedExperiences.ts, migration 3997).
 *
 * The HOST (the Memory's owner) may invite people tagged in it. Nothing is
 * shared until one of them accepts, and each person keeps their own Memory —
 * this panel never edits anyone else's. A PARTICIPANT sees who they remember it
 * with and can leave in one tap. A member blocked in either direction is never
 * shown (the server leaves them out).
 *
 * HONEST STATES. Not deployed / switched off (feature_disabled) or not part of
 * any shared experience → nothing is shown. A read that FAILED → "Could not
 * load" with Try again — never an empty panel that reads as "nobody".
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import type { MemoryDetailAccess } from '../../services/memoryOwnerRequest.ts';
import { useSharedDecision } from './useSharedDecision.ts';
import { color, radius, space, type as t } from '../../theme/tokens.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  endSharedExperience, getSharedExperience, inviteToRememberTogether, leaveSharedExperience, personLabel, withdrawInvitation,
  type SharedExperienceView,
} from '../../services/memorySharedExperiences.ts'; import { tr } from '../../i18n/index.ts'; import { nameList } from './social/nameList.ts';

type State = { s: 'loading' } | { s: 'hidden' } | { s: 'error'; message: string } | { s: 'ok'; view: SharedExperienceView };

export function RememberTogetherPanel({ memoryId, viewerId, access }: { memoryId: string; viewerId: string; access: MemoryDetailAccess }) {
  'use no memo'; const [state, setState] = useState<State>({ s: 'loading' });
  const load = useCallback(async () => {
    if (!access.isCurrent() || viewerId !== access.viewerId) return;
    setState({ s: 'loading' });
    const r = await getSharedExperience(memoryId, access);
    if (!access.isCurrent()) return;
    if (!r.ok) {
      setState(r.kind === 'feature_disabled' ? { s: 'hidden' } : { s: 'error', message: errorCopy(r.message, tr('memories.thisCouldNotLoadedRightNowPlease')) });
      return;
    }
    const v = r.sharedExperience;
    const nothingToShow = !v || (v.viewerRole === 'host' && v.experienceId === null && v.pending.length === 0 && v.invitable.length === 0);
    setState(nothingToShow ? { s: 'hidden' } : { s: 'ok', view: v });
  }, [memoryId, viewerId, access]);

  useEffect(() => { void load(); }, [load]);

  const { run, notice, pending } = useSharedDecision(access, load);
  if (!access.isCurrent() || viewerId !== access.viewerId) return null;
  if (state.s === 'hidden') return notice ? <Text style={s.notice} accessibilityLiveRegion="polite">{notice}</Text> : null;
  if (state.s === 'loading') {
    return <View style={s.box} testID="remember-together-loading"><ActivityIndicator color={color.deep} /></View>;
  }
  if (state.s === 'error') {
    return (
      <View style={s.box} testID="remember-together-error">
        <Text style={s.body}>{state.message}</Text>
        <Pressable testID="remember-together-retry" style={s.button} accessibilityRole="button" onPress={() => void load()}>
          <Text style={s.buttonText}>{tr('common.tryAgain')}</Text>
        </Pressable>
      </View>
    );
  }

  const v = state.view;
  const others = v.members.filter((m) => m.userId !== viewerId);
  const confirmThen = (title: string, message: string, action: string, work: () => void) =>
    Alert.alert(title, message, [{ text: tr('common.cancel'), style: 'cancel' }, { text: action, style: 'destructive', onPress: work }]);

  return (
    <View style={s.box} testID="remember-together">
      <Text style={s.title}>{tr('memories.rememberThisTogether')}</Text>
      {pending ? <ActivityIndicator accessibilityLabel={tr('memories.savingDecision')} testID="remember-together-pending" /> : null}
      {v.viewerRole === 'host' ? (
        <Text style={s.body}>{tr('memories.invitePeopleTaggedHereEachKeepsOwn')}</Text>
      ) : null}
      {others.length > 0 ? (
        <Text style={s.body} testID="remember-together-members">{tr('memories.rememberedTogetherWith', { others: nameList(others.map(personLabel)) })}</Text>
      ) : null}
      {v.pending.map((p) => (
        <View key={`pending-${p.userId}`} style={s.row} testID={`remember-together-pending-${p.userId}`}>
          <Text style={s.body}>{tr('memories.invited', { personLabel: personLabel(p) })}</Text>
          <Pressable disabled={pending} testID={`remember-together-withdraw-${p.userId}`} style={s.linkButton} accessibilityRole="button"
            onPress={() => void run(() => withdrawInvitation(v.hostMemoryId, p.userId, access), tr('memories.invitationToWithdrawn', { personLabel: personLabel(p) }))}>
            <Text style={s.link}>{tr('memories.withdraw')}</Text>
          </Pressable>
        </View>
      ))}
      {v.invitable.map((p) => (
        <View key={`invitable-${p.userId}`} style={s.row} testID={`remember-together-invitable-${p.userId}`}>
          <Text style={s.body}>{personLabel(p)}</Text>
          <Pressable disabled={pending} testID={`remember-together-invite-${p.userId}`} style={s.linkButton} accessibilityRole="button"
            onPress={() => void run(() => inviteToRememberTogether(v.hostMemoryId, p.userId, access), tr('memories.wasInvitedNothingSharedUnlessTheyAccept', { personLabel: personLabel(p) }))}>
            <Text style={s.link}>{tr('common.invite')}</Text>
          </Pressable>
        </View>
      ))}
      {v.viewerRole === 'host' && (v.experienceId !== null || v.pending.length > 0) ? (
        <Pressable disabled={pending} testID="remember-together-end" style={s.button} accessibilityRole="button"
          onPress={() => confirmThen(tr('memories.endForEveryone'), tr('memories.everyoneKeepsTheirOwnMemorySharedLink'), tr('memories.endShared'),
            () => void run(() => endSharedExperience(v.hostMemoryId, access), tr('memories.endedEveryoneKeepsTheirOwnMemory')))}>
          <Text style={s.buttonText}>{tr('memories.endForEveryone2')}</Text>
        </Pressable>
      ) : null}
      {v.viewerRole === 'participant' && v.experienceId ? (
        <Pressable disabled={pending} testID="remember-together-leave" style={s.button} accessibilityRole="button"
          onPress={() => confirmThen(tr('memories.leaveQuestion'), tr('memories.youKeepOwnMemoryWillNoLonger'), tr('common.leave'),
            () => void run(() => leaveSharedExperience(v.experienceId as string, access), tr('memories.youLeftOwnMemoryUnchanged')))}>
          <Text style={s.buttonText}>{tr('common.leave')}</Text>
        </Pressable>
      ) : null}
      {notice ? <Text style={s.notice} accessibilityLiveRegion="polite" testID="remember-together-notice">{notice}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  box: { marginTop: space.lg, padding: space.lg, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, gap: space.sm },
  title: { ...(t.bodyStrong as object), color: color.ink },
  body: { ...(t.small as object), color: color.ink, flexShrink: 1 },
  notice: { ...(t.small as object), color: color.mute },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  linkButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.sm },
  link: { ...(t.small as object), color: color.deep, fontWeight: '600' },
  button: { minHeight: 44, paddingHorizontal: space.lg, justifyContent: 'center', alignSelf: 'flex-start', backgroundColor: color.deep, borderRadius: radius.sm },
  buttonText: { ...(t.bodyStrong as object), color: color.onInk },
});
