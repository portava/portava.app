import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useMediaSurfaceActivity } from '../../../src/hooks/useMediaSurfaceActivity.ts';
import { ScrollView, Text } from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSession } from '../../../src/context/SessionContext';
import { HoldNotice, lapsedHold, partyState } from '../../../src/features/roam/HoldNotice.tsx';
import { InterruptedRoamActions } from '../../../src/features/roam/InterruptedRoamActions.tsx';
import { captureMessagingOwnerRequest } from '../../../src/services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../../src/services/ownedApiRequest.ts';
import { actOnOuting, openOutingDetail, type RoamOuting, type SeatCommand } from '../../../src/services/roamOutings.ts';
import { GuestSteps } from '../../../src/features/sharedMoments/RoamOutingsPanel.tsx';
import { receiptMessage } from '../../../src/features/roam/receiptWords.ts';
import { meetingChanged } from '../../../src/lib/meetingChanged.ts';
import { errorCopy } from '../../../src/lib/errorCopy.ts';
import { useFeatureFlags } from '../../../src/context/FeatureFlagsContext';
import { watchRoamRecovery } from '../../../src/services/roamRecovery.ts';
import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';
import { SmallButton } from '../../../src/components/ui/SmallButton.tsx'; import { tr } from '../../../src/i18n/index.ts';

export default function OutingDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId } = useSession();
  return typeof id === 'string' && userId
    ? <Detail key={userId + id} id={id} viewer={userId} />
    : <ScrollView contentContainerStyle={{ padding: 20 }}>
        <Stack.Screen options={{ title: tr('gems.outingDetails'), headerShown: true }} />
        <Text>{tr('gems.signViewOuting')}</Text>
      </ScrollView>;
}

// The viewer's own request, while there is still something to withdraw.
function ownRequest(row: RoamOuting | null) {
  const mine = row?.mine;
  return row && mine && (lapsedHold(mine)
    || ['pending', 'waitlisted', 'held', 'reconfirm', 'approved', 'checked_in'].includes(mine.state))
    ? { kind: 'request' as const, id: mine.requestId, outing: row.id, checkpoint: row.checkpoint, startsAt: row.startsAt, lapsed: lapsedHold(mine) }
    : null;
}

function Detail({ id, viewer }: { id: string; viewer: string }) {
  const [row, setRow] = useState<RoamOuting | null>(null);
  const [status, setStatus] = useState(tr('gems.loadingOuting'));
  const [saved, setSaved] = useState<keyof typeof SAVE_WORDS | ''>('');
  const [turn, setTurn] = useState(0);
  const [told, setTold] = useState('');
  const [busy, setBusy] = useState(false);
  const acting = useRef(false);
  const { isEnabled } = useFeatureFlags();
  const reread = useCallback(() => setTurn(n => n + 1), []);
  const { active, isCurrent } = useMediaSurfaceActivity(() => {
    setSaved('');
    setTold('');
    setRow(null);
    setStatus(tr('gems.loadingOuting'));
  });
  // A withdrawal, or the check of a lost answer, changes what this screen shows.
  useEffect(() => watchRoamRecovery(reread), [reread]);
  useEffect(() => {
    if (!active) return;
    const owner = captureMessagingOwnerRequest();
    setRow(null);
    if (owner?.ownerId !== viewer) {
      setStatus(tr('gems.outingUnavailable'));
      return;
    }
    setStatus(tr('gems.loadingOuting'));
    void openOutingDetail(id, owner).then(outing => {
      if (!isCurrent() || !owner.isCurrent()) return;
      if (outing.id === id) setRow(outing);
      else setStatus(tr('gems.outingUnavailable'));
    }).catch(() => {
      if (isCurrent() && owner.isCurrent()) setStatus(tr('gems.outingUnavailable'));
    });
    return () => owner.invalidate();
  }, [id, viewer, active, isCurrent, turn]);
  async function save() {
    const owner = captureMessagingOwnerRequest();
    if (!owner || owner.ownerId !== viewer || !isCurrent()) return;
    setSaved('saving');
    try {
      const response = await fetchOwnedApi('/api/roam/calendar', {
        method: 'POST', body: { action: 'save', outing: id }, owner, isCurrent,
      });
      if (!response.ok || (await response.json()).linked !== true) throw Error();
      if (isCurrent() && owner.isCurrent()) setSaved('saved');
    } catch {
      if (isCurrent() && owner.isCurrent()) setSaved('unclear');
    } finally { owner.invalidate(); }
  }
  // The server decides. This sends one step at a time and then reads the outing again.
  async function act(outing: RoamOuting, step: SeatCommand) {
    if (acting.current || !isCurrent()) return;
    acting.current = true;
    setBusy(true);
    setTold('');
    try {
      const { outcome } = await actOnOuting(outing, step);
      if (isCurrent()) setTold(receiptMessage[outcome] ?? tr('gems.requestAnsweredSeeOutingBelow'));
    } catch (err) {
      if (isCurrent()) setTold(errorCopy(err, tr('gems.couldNotConfirmRefreshOuting')));
    } finally {
      acting.current = false;
      setBusy(false); // also after a pause of the app, which reads the outing again by itself
      if (isCurrent()) reread();
    }
  }
  const mine = row?.mine;
  const changed = mine && !['expired', 'withdrawn', 'ended', 'closed'].includes(mine.state) ? meetingChanged(row?.checkpoint, mine.checkpoint) : '';
  // Asking for places belongs to Live Plans. Answering what is already asked for works without them.
  const joinable = isEnabled('shared_moments_enabled') && isEnabled('roam_public_live_plans_enabled');
  return (
    <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: 20, gap: 12 }}>
      <Stack.Screen options={{ title: tr('gems.outingDetails'), headerShown: true }} />
      {row ? <>
        <Text>{tr('gems.meetingPlace', { meeting: row.meeting })}</Text>
        <Text>{tr('gems.meetBy', { dateTime: dayTime(row.meetUntil) })}</Text>
        <Text>{tr('gems.starts', { dateTime: dayTime(row.startsAt) })}</Text>
        <Text>{tr('gems.ends', { dateTime: dayTime(row.endsAt) })}</Text>
        <Text>{row.active && row.open ? tr('gems.placesAvailable', { count: row.remaining }) : tr('gems.requestsClosed')}</Text>
        {mine && <>
          <Text>{tr('gems.yourPartyOf', { count: mine.party, state: partyState(mine) })}</Text>
          {['approved', 'expired'].includes(mine.state)
            && <HoldNotice state={mine.state} heldUntil={mine.heldUntil} onLapse={reread} />}
          {!!changed && <Text>{changed}</Text>}
        </>}
        {!row.host && <GuestSteps key={row.checkpoint} row={row} busy={busy} submit={(outing, step) => void act(outing, step)} allowNewRequest={joinable} withdraw={false} />}
        {row.host && joinable && <SmallButton label={tr('gems.manageInLivePlans')} onPress={() => router.push('/roam/live-plans' as never)} />}
        <SmallButton label={tr('gems.saveToRoamCalendar')} disabled={saved === 'saving'} onPress={() => void save()} />
        {!!saved && <Text>{SAVE_WORDS[saved]}</Text>}
        <SmallButton label={tr('gems.openRoamCalendar')} onPress={() => router.push('/roam/calendar' as never)} />
      </> : <Text>{status}</Text>}
      {!!told && <Text accessibilityLiveRegion="polite">{told}</Text>}
      <SmallButton label={tr('gems.refreshOuting')} onPress={reread} />
      {/* Outside the branch above: people can withdraw when the outing is hidden, blocked or ended. */}
      <InterruptedRoamActions own={ownRequest(row)} />
    </FormScrollView>
  );
}

const SAVE_WORDS = {
  saving: tr('common.saving'),
  saved: tr('gems.savedPrivateCalendarBookingUnchanged'),
  unclear: tr('gems.couldNotVerifySaveCheckCalendar'),
};
