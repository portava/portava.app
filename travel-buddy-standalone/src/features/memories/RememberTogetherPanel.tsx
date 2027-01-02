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
import { brand } from '../../theme/brand.ts'; import { album } from './albumLook.ts'; import { Avatar } from '../../components/ui/Avatar.tsx'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  endSharedExperience, getSharedExperience, inviteToRememberTogether, leaveSharedExperience, personLabel, withdrawInvitation,
  type SharedExperienceView,
} from '../../services/memorySharedExperiences.ts';

type State = { s: 'loading' } | { s: 'hidden' } | { s: 'error'; message: string } | { s: 'ok'; view: SharedExperienceView };

export function RememberTogetherPanel({ memoryId, viewerId, access }: { memoryId: string; viewerId: string; access: MemoryDetailAccess }) {
  'use no memo'; const [state, setState] = useState<State>({ s: 'loading' });
  const load = useCallback(async () => {
    if (!access.isCurrent() || viewerId !== access.viewerId) return;
    setState({ s: 'loading' });
    const r = await getSharedExperience(memoryId, access);
    if (!access.isCurrent()) return;
    if (!r.ok) {
      setState(r.kind === 'feature_disabled' ? { s: 'hidden' } : { s: 'error', message: errorCopy(r.message, 'This could not be loaded right now. Please try again.') });
      return;
    }
    const v = r.sharedExperience;
    const nothingToShow = !v || (v.viewerRole === 'host' && v.experienceId === null && v.pending.length === 0 && v.invitable.length === 0);
    setState(nothingToShow ? { s: 'hidden' } : { s: 'ok', view: v });
  }, [memoryId, viewerId, access]);

  useEffect(() => { void load(); }, [load]);

  const { run, notice, pending } = useSharedDecision(access, load);
  if (!access.isCurrent() || viewerId !== access.viewerId) return null;
  if (state.s === 'hidden') return notice ? <Text style={album.quiet} accessibilityLiveRegion="polite">{notice}</Text> : null;
  if (state.s === 'loading') {
    return <View style={[album.panel, s.loading]} testID="remember-together-loading"><ActivityIndicator color={brand.ink} /></View>;
  }
  if (state.s === 'error') {
    return (
      <View style={album.panel} testID="remember-together-error">
        <Text style={album.text}>{state.message}</Text>
        <Pressable testID="remember-together-retry" style={({ pressed }) => [album.button, album.own, album.ink, pressed && album.pressed]} accessibilityRole="button" onPress={() => void load()}>
          <Text style={[album.buttonText, album.onInk]}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  const v = state.view;
  const others = v.members.filter((m) => m.userId !== viewerId);
  const confirmThen = (title: string, message: string, action: string, work: () => void) =>
    Alert.alert(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: action, style: 'destructive', onPress: work }]);

  return (
    <View style={album.panel} testID="remember-together">
      <Text accessibilityRole="header" style={album.title}>Remember this together</Text>
      {pending ? <ActivityIndicator accessible color={brand.ink} accessibilityLabel="Saving decision" testID="remember-together-pending" /> : null}
      {v.viewerRole === 'host' ? (
        <Text style={album.text}>Invite people tagged here. Each of you keeps your own Memory, and nothing is shared until someone accepts.</Text>
      ) : null}
      {others.length > 0 ? (
        <View style={s.faces}>{others.slice(0, 6).map((m) => <Avatar key={m.userId} uri={m.avatarUrl} name={personLabel(m)} size={44} />)}</View>
      ) : null}
      {others.length > 0 ? (
        <Text style={album.text} testID="remember-together-members">{`Remembered together with ${others.map(personLabel).join(', ')}`}</Text>
      ) : null}
      {v.pending.map((p) => (
        <View key={`pending-${p.userId}`} style={s.row} testID={`remember-together-pending-${p.userId}`}>
          <Avatar uri={p.avatarUrl} name={personLabel(p)} size={44} />
          <View style={album.grow}><Text style={album.strong}>{personLabel(p)}</Text><Text style={album.quiet}>Invited</Text></View>
          <Pressable disabled={pending} testID={`remember-together-withdraw-${p.userId}`} accessibilityLabel={`Withdraw the invitation to ${personLabel(p)}`} style={({ pressed }) => [album.button, album.small, album.paper, pending && album.off, pressed && album.pressed]} accessibilityRole="button"
            onPress={() => void run(() => withdrawInvitation(v.hostMemoryId, p.userId, access), `Invitation to ${personLabel(p)} withdrawn.`)}>
            <Text style={album.buttonText}>Withdraw</Text>
          </Pressable>
        </View>
      ))}
      {v.invitable.map((p) => (
        <View key={`invitable-${p.userId}`} style={s.row} testID={`remember-together-invitable-${p.userId}`}>
          <Avatar uri={p.avatarUrl} name={personLabel(p)} size={44} />
          <Text style={[album.strong, s.name]}>{personLabel(p)}</Text>
          <Pressable disabled={pending} testID={`remember-together-invite-${p.userId}`} accessibilityLabel={`Invite ${personLabel(p)}`} style={({ pressed }) => [album.button, album.small, album.ink, pending && album.off, pressed && album.pressed]} accessibilityRole="button"
            onPress={() => void run(() => inviteToRememberTogether(v.hostMemoryId, p.userId, access), `${personLabel(p)} was invited. Nothing is shared unless they accept.`)}>
            <Text style={[album.buttonText, album.onInk]}>Invite</Text>
          </Pressable>
        </View>
      ))}
      {v.viewerRole === 'host' && (v.experienceId !== null || v.pending.length > 0) ? (
        <Pressable disabled={pending} testID="remember-together-end" style={({ pressed }) => [album.button, album.own, album.paper, pending && album.off, pressed && album.pressed]} accessibilityRole="button"
          onPress={() => confirmThen('End for everyone?', 'Everyone keeps their own Memory. The shared link and every invitation are removed.', 'End',
            () => void run(() => endSharedExperience(v.hostMemoryId, access), 'Ended. Everyone keeps their own Memory.'))}>
          <Text style={album.buttonText}>End for everyone</Text>
        </Pressable>
      ) : null}
      {v.viewerRole === 'participant' && v.experienceId ? (
        <Pressable disabled={pending} testID="remember-together-leave" style={({ pressed }) => [album.button, album.own, album.paper, pending && album.off, pressed && album.pressed]} accessibilityRole="button"
          onPress={() => confirmThen('Leave?', 'You keep your own Memory. You will no longer be shown as remembering this together.', 'Leave',
            () => void run(() => leaveSharedExperience(v.experienceId as string, access), 'You left. Your own Memory is unchanged.'))}>
          <Text style={album.buttonText}>Leave</Text>
        </Pressable>
      ) : null}
      {notice ? <Text style={album.quiet} accessibilityLiveRegion="polite" testID="remember-together-notice">{notice}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  loading: { minHeight: 96, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  name: { flex: 1 },
  faces: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
