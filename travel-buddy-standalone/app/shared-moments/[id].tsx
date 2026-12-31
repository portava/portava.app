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
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context'; import { ArrowLeft, Flag, MessageCircle, Users } from 'lucide-react-native'; import { usePageReport } from '../../src/hooks/usePageReport.tsx'; import { useSession } from '../../src/context/SessionContext.tsx'; // on this line so no cited line moves
import {
  archiveSharedMoment, getSharedMomentPreview, leaveAndTakeBack, leaveSharedMoment, loadSharedMoment,
  type SharedMomentDetail, type SharedMomentPreview,
} from '../../src/services/sharedMoments.ts';
import { RoamOutingsPanel } from '../../src/features/sharedMoments/RoamOutingsPanel.tsx';
import { SharedMomentJoinPanel } from '../../src/features/sharedMoments/SharedMomentJoinPanel.tsx';
import {
  ContributePanel, JoinRequestsPanel, MomentFeedPanel, PendingContributionsPanel,
} from '../../src/features/sharedMoments/SharedMomentPanels.tsx';
import { avatar, layout } from '../../src/theme/tokens.ts'; import { brand, corner, voice } from '../../src/theme/brand.ts'; import { choice, sheet } from '../../src/components/ui/formKit.tsx'; import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx'; import { TiltName } from '../../src/components/SavedListHead.tsx'; import { errorCopy } from '../../src/lib/errorCopy.ts';

type State =
  | { kind: 'loading' }
  | { kind: 'member'; detail: SharedMomentDetail }
  | { kind: 'preview'; preview: SharedMomentPreview }
  | { kind: 'unavailable' } | { kind: 'closed' }
  | { kind: 'error'; message: string };

function MomentPage({ onReport, userId }: { onReport: (momentId: string) => void; userId: string | null }) {
  const { id } = useLocalSearchParams<{ id: string }>();
  const momentId = Array.isArray(id) ? id[0] : id;
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [feedKey, setFeedKey] = useState(0);
  const [pendingKey, setPendingKey] = useState(0); const [addKey, setAddKey] = useState(0); const takenBack = () => setAddKey((k) => k + 1); // what was taken back can be added again

  const load = useCallback(async () => {
    if (!momentId) { setState({ kind: 'unavailable' }); return; }
    setState({ kind: 'loading' });
    const detail = await loadSharedMoment(momentId);
    if (detail.ok) { setState({ kind: 'member', detail: detail.data }); return; }
    if (detail.code !== 'not_member' && detail.code !== 'not_found' && detail.code !== 'forbidden') {
      setState({ kind: 'error', message: errorCopy(detail.message, 'This moment could not be loaded.') });
      return;
    }
    if (detail.canLeave) { setState({ kind: 'closed' }); return; } // no preview either: it is closed to them
    const preview = await getSharedMomentPreview(momentId);
    if (preview.ok) setState({ kind: 'preview', preview: preview.data });
    else if (preview.code === 'not_found' || preview.code === 'forbidden') setState({ kind: 'unavailable' });
    else setState({ kind: 'error', message: errorCopy(preview.message, 'This moment could not be loaded.') });
  }, [momentId]);

  useEffect(() => { void load(); }, [load]);
  const exitAfterLeaving = useExitAfterLeaving(); const sending = useRef(false);
  if (state.kind === 'loading') {
    return <SafeAreaView style={styles.safe} edges={['bottom']}><MomentHeader /><View style={styles.content} accessible accessibilityLabel="Loading this Moment" accessibilityState={{ busy: true }}>
      <ShimmerBox height={42} width="70%" borderRadius={12} /><ShimmerBox height={20} width="90%" borderRadius={8} /><ShimmerBox height={110} borderRadius={corner.tile} /><ShimmerBox height={260} borderRadius={corner.tile} />
    </View></SafeAreaView>;
  }
  if (state.kind === 'error') {
    return (
      <SafeAreaView style={styles.safe} edges={['bottom']}><MomentHeader /><View style={styles.center}>
        <Text style={styles.title}>Couldn’t open this Moment</Text>
        <Text style={styles.body}>{state.message}</Text>
        <Pressable testID="moment-retry" onPress={load} style={({ pressed }) => [sheet.main, pressed && choice.pressed]} accessibilityRole="button"><Text style={sheet.mainText}>Try again</Text></Pressable>
      </View></SafeAreaView>
    );
  }
  if (state.kind === 'unavailable') {
    return (
      <SafeAreaView style={styles.safe} edges={['bottom']}><MomentHeader /><View style={styles.center} testID="moment-unavailable">
        <Text style={styles.title}>This Moment is unavailable</Text>
        <Text style={styles.body}>You may need an invitation before it can be opened.</Text>
      </View></SafeAreaView>
    );
  }
  if (state.kind === 'closed') {
    return (
      <SafeAreaView style={styles.safe} edges={['bottom']}><MomentHeader /><View style={styles.center} testID="moment-closed">
        <Text style={styles.title}>This Moment is closed to you</Text>
        <Text style={styles.body}>You are still in it. You can leave it or report it.</Text>
        <Pressable onPress={() => askToLeave(momentId, sending, exitAfterLeaving)} style={({ pressed }) => [sheet.second, pressed && choice.pressed]} accessibilityRole="button"><Text style={sheet.secondText}>Leave Moment</Text></Pressable>
        {momentId ? <ReportMoment onPress={() => onReport(momentId)} /> : null}
      </View></SafeAreaView>
    );
  }
  if (state.kind === 'preview') {
    return (
      <SafeAreaView style={styles.safe} edges={['bottom']}>
        <MomentHeader title={state.preview.moment.title} />
        <ScrollView><SharedMomentJoinPanel preview={state.preview} onJoined={load} />{state.preview.myRole !== 'owner' ? <ReportMoment onPress={() => onReport(state.preview.moment.id)} /> : null}</ScrollView>
      </SafeAreaView>
    );
  }

  const { detail } = state;
  const canManage = detail.moment.role === 'owner' || detail.moment.role === 'manager';
  const active = detail.moment.status === 'active';
  const archive = async () => { if (momentId && await archiveSharedMoment(momentId)) void load(); else Alert.alert('Couldn’t archive Moment'); };

  // Neither has a way back on this page, so both ask first (for Leave: `askToLeave`, at the foot).
  const askArchive = () => Alert.alert('Archive this Moment?', 'It leaves the lists, and nobody can add posts or join any more. Outings planned in it can no longer be opened, also by people who have a place.', [
    { text: 'Keep it open', style: 'cancel' }, { text: 'Archive', style: 'destructive', onPress: () => void archive() }]);

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <MomentHeader title={detail.moment.title} />
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={styles.content} testID="moment-member-view">
        <TiltName name={detail.moment.title} />
        {detail.moment.description ? <Text style={styles.body}>{detail.moment.description}</Text> : null}
        <View style={styles.memberRow}><Users size={20} strokeWidth={2.3} color={brand.ink} /><Text style={styles.member}>{detail.members.length} {detail.members.length === 1 ? 'person' : 'people'} joined by choice</Text></View>
        <View style={styles.chat}><MessageCircle size={26} strokeWidth={2.2} color={brand.accent} /><Text style={styles.chatTitle}>Moment chat</Text><Text style={styles.chatText}>{detail.chat.available ? 'Chat is available for this Moment.' : detail.chat.reason}</Text></View>
        {active ? <RoamOutingsPanel key={detail.moment.id} momentId={detail.moment.id} canSchedule={canManage} /> : null}
        {canManage && active ? <JoinRequestsPanel momentId={detail.moment.id} onMembersChanged={load} /> : null}
        {active ? <ContributePanel key={addKey} momentId={detail.moment.id} onContributed={() => setPendingKey((k) => k + 1)} /> : null}
        <PendingContributionsPanel momentId={detail.moment.id} canManage={canManage} reloadKey={pendingKey} onApproved={() => setFeedKey((k) => k + 1)} onTakenBack={takenBack} />
        <MomentFeedPanel momentId={detail.moment.id} canManage={canManage} ownId={userId} onRemoved={takenBack} reloadKey={feedKey} />
        {active ? (
          <View style={styles.actions}>
            {canManage
              ? <Pressable onPress={askArchive} style={({ pressed }) => [sheet.second, pressed && choice.pressed]} accessibilityRole="button"><Text style={sheet.secondText}>Archive Moment</Text></Pressable>
              : <Pressable onPress={() => askToLeave(momentId, sending, exitAfterLeaving)} style={({ pressed }) => [sheet.second, pressed && choice.pressed]} accessibilityRole="button"><Text style={sheet.secondText}>Leave Moment</Text></Pressable>}
          </View>
        ) : <Text style={styles.member}>Archived</Text>}
        {detail.moment.role !== 'owner' ? <ReportMoment onPress={() => onReport(detail.moment.id)} /> : null}
      </FormScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: brand.paper },
  center: { flex: 1, width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', justifyContent: 'center', alignItems: 'flex-start', paddingHorizontal: 24, paddingVertical: 32, gap: 14 },
  content: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 16, paddingBottom: 36, gap: 18 },
  title: { ...voice.section, color: brand.ink }, body: { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.secondary },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: 9 }, member: { flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, fontVariant: ['tabular-nums'] },
  chat: { borderRadius: corner.tile, backgroundColor: brand.ink, padding: 20, gap: 4 }, chatTitle: { ...voice.card, color: brand.paper, marginTop: 10 }, chatText: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.onInk },
  actions: { marginTop: 18 },
  report: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, paddingHorizontal: 20 }, reportText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: brand.secondary },
  headerBack: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft, marginLeft: Platform.OS === 'web' ? 16 : 0 },
});

/**
 * The page and its report sheet. Nobody is offered for a block there: a Moment holds what several people added, and the
 * sheet could not say whom it means.
 */
export default function SharedMomentDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId } = useSession();
  const { report, sheet } = usePageReport('shared_moment', JSON.stringify([id, userId]));
  return <><MomentPage userId={userId} onReport={(momentId) => report({ subjectId: momentId })} />{sheet}</>;
}

/** For everybody but the person whose Moment it is, also where only its title and description are shown. */
function ReportMoment({ onPress }: { onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.report} accessibilityRole="button" accessibilityLabel="Report this Moment" testID="moment-report">
      <Flag size={18} strokeWidth={2.2} color={brand.secondary} /><Text style={styles.reportText}>Report this Moment</Text>
    </Pressable>
  );
}

/** A Moment opened from a shared link is the only screen in the stack. */
function returnFromMoment() {
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)');
}

/**
 * The header in every state. The root Stack hides headers, so a state without
 * this has no way out. With history the native Back stays and ours is left out,
 * so there is never a pair; with none the native header draws nothing. The web
 * header drops its own Back for any `headerLeft`, so there ours is always drawn.
 */
function MomentHeader({ title = 'Shared Moment' }: { title?: string }) {
  return <Stack.Screen options={{
    title, headerShown: true, headerShadowVisible: false, headerStyle: { backgroundColor: brand.paper }, headerTintColor: brand.ink,
    headerTitle: '', // the page says it large, right under it; `title` still names the browser tab
    headerLeft: ({ canGoBack }) => (canGoBack && Platform.OS !== 'web' ? null : (
      <Pressable onPress={returnFromMoment} hitSlop={8} accessibilityRole="button" accessibilityLabel="Back" style={({ pressed }) => [styles.headerBack, pressed && choice.pressed]}>
        <ArrowLeft size={22} strokeWidth={2.3} color={brand.ink} />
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

/**
 * Leave: asks first, because there is no way back from here. `sending` keeps a second press, while the first is on its
 * way, from being answered with a refusal. Called by the press itself and never while drawing.
 */
function askToLeave(momentId: string | undefined, sending: { current: boolean }, exit: () => void) {
  const send = (takeBack: boolean) => { void (async () => {
    if (!momentId || sending.current) return;
    sending.current = true;
    const answer = takeBack ? await leaveAndTakeBack(momentId) : await leaveSharedMoment(momentId) ? 'done' : 'failed';
    sending.current = false;
    if (answer === 'failed') { Alert.alert('Couldn’t leave Moment'); return; }
    if (answer === 'left') Alert.alert('You left this Moment', 'What you added could not be taken back. The organizer can remove it.');
    exit();
  })(); };
  if (sending.current) return;
  Alert.alert('Leave this Moment?', 'You will no longer see it. To come back you may need a new invitation. What you added stays for the others unless you take it back.', [
    { text: 'Stay', style: 'cancel' }, { text: 'Leave', style: 'destructive', onPress: () => send(false) },
    { text: 'Leave and take back what I added', style: 'destructive', onPress: () => send(true) }]);
}
