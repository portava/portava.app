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
import { SmallButton } from '../../../src/components/ui/SmallButton.tsx';

export default function OutingDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId } = useSession();
  return typeof id === 'string' && userId
    ? <Detail key={userId + id} id={id} viewer={userId} />
    : <ScrollView contentContainerStyle={{ padding: 20 }}>
        <Stack.Screen options={{ title: 'Outing details', headerShown: true }} />
        <Text>Sign in to view this outing.</Text>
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
  const [status, setStatus] = useState('Loading outing…');
  const [saved, setSaved] = useState('');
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
    setStatus('Loading outing…');
  });
  // A withdrawal, or the check of a lost answer, changes what this screen shows.
  useEffect(() => watchRoamRecovery(reread), [reread]);
  useEffect(() => {
    if (!active) return;
    const owner = captureMessagingOwnerRequest();
    setRow(null);
    if (owner?.ownerId !== viewer) {
      setStatus('Outing unavailable.');
      return;
    }
    setStatus('Loading outing…');
    void openOutingDetail(id, owner).then(outing => {
      if (!isCurrent() || !owner.isCurrent()) return;
      if (outing.id === id) setRow(outing);
      else setStatus('Outing unavailable.');
    }).catch(() => {
      if (isCurrent() && owner.isCurrent()) setStatus('Outing unavailable.');
    });
    return () => owner.invalidate();
  }, [id, viewer, active, isCurrent, turn]);
  async function save() {
    const owner = captureMessagingOwnerRequest();
    if (!owner || owner.ownerId !== viewer || !isCurrent()) return;
    setSaved('Saving…');
    try {
      const response = await fetchOwnedApi('/api/roam/calendar', {
        method: 'POST', body: { action: 'save', outing: id }, owner, isCurrent,
      });
      if (!response.ok || (await response.json()).linked !== true) throw Error();
      if (isCurrent() && owner.isCurrent()) setSaved('Saved to your private calendar. Booking unchanged.');
    } catch {
      if (isCurrent() && owner.isCurrent()) setSaved('Could not verify the save. Check your calendar.');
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
      if (isCurrent()) setTold(receiptMessage[outcome] ?? 'Your request was answered. The outing below shows where it stands.');
    } catch (err) {
      if (isCurrent()) setTold(errorCopy(err, 'We could not confirm this. Refresh the outing before you try again.'));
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
      <Stack.Screen options={{ title: 'Outing details', headerShown: true }} />
      {row ? <>
        <Text>Meeting place · {row.meeting}</Text>
        <Text>Meet by {dayTime(row.meetUntil)}</Text>
        <Text>Starts {dayTime(row.startsAt)}</Text>
        <Text>Ends {dayTime(row.endsAt)}</Text>
        <Text>{row.active && row.open ? `${row.remaining} places available` : 'Requests closed'}</Text>
        {mine && <>
          <Text>Your party of {mine.party} · {partyState(mine).replaceAll('_', ' ')}</Text>
          {['approved', 'expired'].includes(mine.state)
            && <HoldNotice state={mine.state} heldUntil={mine.heldUntil} onLapse={reread} />}
          {!!changed && <Text>{changed}</Text>}
        </>}
        {!row.host && <GuestSteps key={row.checkpoint} row={row} busy={busy} submit={(outing, step) => void act(outing, step)} allowNewRequest={joinable} withdraw={false} />}
        {row.host && joinable && <SmallButton label="Manage in Live Plans" onPress={() => router.push('/roam/live-plans' as never)} />}
        <SmallButton label="Save to Roam calendar" disabled={saved === 'Saving…'} onPress={() => void save()} />
        {!!saved && <Text>{saved}</Text>}
        <SmallButton label="Open Roam calendar" onPress={() => router.push('/roam/calendar' as never)} />
      </> : <Text>{status}</Text>}
      {!!told && <Text accessibilityLiveRegion="polite">{told}</Text>}
      <SmallButton label="Refresh outing" onPress={reread} />
      {/* Outside the branch above: people can withdraw when the outing is hidden, blocked or ended. */}
      <InterruptedRoamActions own={ownRequest(row)} />
    </FormScrollView>
  );
}
