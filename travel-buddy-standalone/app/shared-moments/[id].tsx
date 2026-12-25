/**
 * Shared Moment — /shared-moments/:id (HM-F16, HM-F17).
 *
 * Member: the Moment, chat availability, the approved feed, contributing one
 * of your own posts, your contributions awaiting approval; the organiser also
 * answers join requests and approves or removes contributions.
 *
 * Not a member: `GET /:id` answers `not_member`, and the screen asks
 * `GET /:id/preview` what this person may do — accept an invitation, ask to
 * join an approval-required Moment, or nothing (invitation only). The preview
 * refuses exactly as a missing Moment does, so a stranger learns nothing.
 *
 * A read that FAILED is an error with a retry, never "unavailable" (DV-83):
 * the old screen told an invitee whose network blinked that they "may need an
 * invitation" — the one thing they had.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context'; import { ArrowLeft } from '../../src/components/icons/directional'; // on this line so no cited line moves
import {
  archiveSharedMoment, getSharedMomentPreview, leaveSharedMoment, loadSharedMoment,
  type SharedMomentDetail, type SharedMomentPreview,
} from '../../src/services/sharedMoments.ts';
import { RoamOutingsPanel } from '../../src/features/sharedMoments/RoamOutingsPanel.tsx';
import { SharedMomentJoinPanel } from '../../src/features/sharedMoments/SharedMomentJoinPanel.tsx';
import {
  ContributePanel, JoinRequestsPanel, MomentFeedPanel, PendingContributionsPanel,
} from '../../src/features/sharedMoments/SharedMomentPanels.tsx';
import { color, radius, space, type as t, typography } from '../../src/theme/tokens.ts'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { tr } from '../../src/i18n/index.ts';

type State =
  | { kind: 'loading' }
  | { kind: 'member'; detail: SharedMomentDetail }
  | { kind: 'preview'; preview: SharedMomentPreview }
  | { kind: 'unavailable' }
  | { kind: 'error'; message: string };

export default function SharedMomentDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const momentId = Array.isArray(id) ? id[0] : id;
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [feedKey, setFeedKey] = useState(0);
  const [pendingKey, setPendingKey] = useState(0);

  const load = useCallback(async () => {
    if (!momentId) { setState({ kind: 'unavailable' }); return; }
    setState({ kind: 'loading' });
    const detail = await loadSharedMoment(momentId);
    if (detail.ok) { setState({ kind: 'member', detail: detail.data }); return; }
    if (detail.code !== 'not_member' && detail.code !== 'not_found' && detail.code !== 'forbidden') {
      setState({ kind: 'error', message: errorCopy(detail.message, tr('memories.thisMomentCouldNotLoaded')) });
      return;
    }
    const preview = await getSharedMomentPreview(momentId);
    if (preview.ok) setState({ kind: 'preview', preview: preview.data });
    else if (preview.code === 'not_found' || preview.code === 'forbidden') setState({ kind: 'unavailable' });
    else setState({ kind: 'error', message: errorCopy(preview.message, tr('memories.thisMomentCouldNotLoaded')) });
  }, [momentId]);

  useEffect(() => { void load(); }, [load]);
  const exitAfterLeaving = useExitAfterLeaving();
  if (state.kind === 'loading') {
    return <SafeAreaView style={styles.safe} edges={['bottom']}><MomentHeader /><ActivityIndicator style={styles.loader} color={color.signal} /></SafeAreaView>;
  }
  if (state.kind === 'error') {
    return (
      <SafeAreaView style={styles.safe} edges={['bottom']}><MomentHeader /><View style={styles.center}>
        <Text style={styles.title}>{tr('memories.couldntOpenThisMoment')}</Text>
        <Text style={styles.body}>{state.message}</Text>
        <Pressable testID="moment-retry" onPress={load} style={styles.secondary} accessibilityRole="button"><Text style={styles.secondaryText}>{tr('common.tryAgain')}</Text></Pressable>
      </View></SafeAreaView>
    );
  }
  if (state.kind === 'unavailable') {
    return (
      <SafeAreaView style={styles.safe} edges={['bottom']}><MomentHeader /><View style={styles.center} testID="moment-unavailable">
        <Text style={styles.title}>{tr('memories.thisMomentIsUnavailable2')}</Text>
        <Text style={styles.body}>{tr('memories.youMayNeedInvitationBeforeCanOpened')}</Text>
      </View></SafeAreaView>
    );
  }
  if (state.kind === 'preview') {
    return (
      <SafeAreaView style={styles.safe} edges={['bottom']}>
        <MomentHeader title={state.preview.moment.title} />
        <ScrollView><SharedMomentJoinPanel preview={state.preview} onJoined={load} /></ScrollView>
      </SafeAreaView>
    );
  }

  const { detail } = state;
  const canManage = detail.moment.role === 'owner' || detail.moment.role === 'manager';
  const active = detail.moment.status === 'active';
  const leave = async () => { if (momentId && await leaveSharedMoment(momentId)) exitAfterLeaving(); else Alert.alert(tr('memories.couldntLeaveMoment')); };
  const archive = async () => { if (momentId && await archiveSharedMoment(momentId)) void load(); else Alert.alert(tr('memories.couldntArchiveMoment')); };

  // Neither has a way back on this page, so both ask first.
  const askLeave = () => Alert.alert(tr('memories.leaveThisMomentQuestion'), tr('memories.leaveThisMomentBody'), [
    { text: tr('memories.stayInMoment'), style: 'cancel' }, { text: tr('common.leave'), style: 'destructive', onPress: () => void leave() }]);
  const askArchive = () => Alert.alert(tr('memories.archiveThisMomentQuestion'), tr('memories.archiveThisMomentBody'), [
    { text: tr('memories.keepMomentOpen'), style: 'cancel' }, { text: tr('ui.archive'), style: 'destructive', onPress: () => void archive() }]);

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <MomentHeader title={detail.moment.title} />
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={styles.content} testID="moment-member-view">
        <Text style={styles.heading}>{detail.moment.title}</Text>
        {detail.moment.description ? <Text style={styles.body}>{detail.moment.description}</Text> : null}
        <Text style={styles.member}>{tr('memories.peopleJoinedByChoice', { count: detail.members.length })}</Text>
        <View style={styles.chat}><Text style={styles.title}>{tr('memories.momentChat')}</Text><Text style={styles.body}>{detail.chat.available ? tr('memories.chatAvailableMoment') : detail.chat.reason}</Text></View>
        {active ? <RoamOutingsPanel key={detail.moment.id} momentId={detail.moment.id} canSchedule={canManage} /> : null}
        {canManage && active ? <JoinRequestsPanel momentId={detail.moment.id} onMembersChanged={load} /> : null}
        {active ? <ContributePanel momentId={detail.moment.id} onContributed={() => setPendingKey((k) => k + 1)} /> : null}
        <PendingContributionsPanel momentId={detail.moment.id} canManage={canManage} reloadKey={pendingKey} onApproved={() => setFeedKey((k) => k + 1)} />
        <MomentFeedPanel momentId={detail.moment.id} canManage={canManage} reloadKey={feedKey} />
        {active ? (
          <View style={styles.actions}>
            {canManage
              ? <Pressable onPress={askArchive} style={styles.secondary} accessibilityRole="button"><Text style={styles.secondaryText}>{tr('memories.archiveMoment')}</Text></Pressable>
              : <Pressable onPress={askLeave} style={styles.secondary} accessibilityRole="button"><Text style={styles.secondaryText}>{tr('memories.leaveMoment')}</Text></Pressable>}
          </View>
        ) : <Text style={styles.member}>{tr('memories.archived')}</Text>}
      </FormScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: color.paper }, loader: { flex: 1 }, center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: space.xl, gap: space.sm }, content: { padding: space.lg, gap: space.md },
  heading: { ...t.heading, color: color.ink }, title: { ...t.bodyStrong, color: color.ink }, body: { ...typography.body, color: color.mute }, member: { ...typography.caption, color: color.signal },
  chat: { borderStartWidth: 3, borderStartColor: color.signal, paddingStart: space.md, gap: space.xs },
  actions: { marginTop: space.lg }, secondary: { borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, alignItems: 'center' }, secondaryText: { ...t.bodyStrong, color: color.deep },
});

/** A Moment opened from a shared link is the only screen in the stack. */
function returnFromMoment() {
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)/');
}

/**
 * The header in every state. The root Stack hides headers, so a state without
 * this has no way out. With history the native Back stays and ours is left out,
 * so there is never a pair; with none the native header draws nothing. The web
 * header drops its own Back for any `headerLeft`, so there ours is always drawn.
 */
function MomentHeader({ title = tr('memories.sharedMoment2') }: { title?: string }) {
  return <Stack.Screen options={{
    title, headerShown: true,
    headerLeft: ({ canGoBack }) => (canGoBack && Platform.OS !== 'web' ? null : (
      <Pressable onPress={returnFromMoment} hitSlop={11} accessibilityRole="button" accessibilityLabel={tr('common.back')}>
        <ArrowLeft size={22} color={color.ink} />
      </Pressable>
    )),
  }} />;
}

/**
 * Leaves the screen once an acknowledged Leave finds it in front. The answer
 * can arrive after the person went back or opened another screen; navigating
 * then would close a screen they did not ask to leave.
 */
function useExitAfterLeaving() {
  const [left, setLeft] = useState(false);
  useFocusEffect(useCallback(() => { if (left) returnFromMoment(); }, [left]));
  return () => setLeft(true);
}
