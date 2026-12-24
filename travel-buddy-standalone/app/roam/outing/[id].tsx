import React, { useCallback, useEffect, useState } from 'react';
import { useMediaSurfaceActivity } from '../../../src/hooks/useMediaSurfaceActivity.ts';
import { Pressable, ScrollView, Text } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSession } from '../../../src/context/SessionContext';
import { HoldNotice, lapsedHold, partyState } from '../../../src/features/roam/HoldNotice.tsx';
import { InterruptedRoamActions } from '../../../src/features/roam/InterruptedRoamActions.tsx';
import { captureMessagingOwnerRequest } from '../../../src/services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../../src/services/ownedApiRequest.ts';
import { openOutingDetail, type RoamOuting } from '../../../src/services/roamOutings.ts';
import { watchRoamRecovery } from '../../../src/services/roamRecovery.ts';
import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';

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
  const reread = useCallback(() => setTurn(n => n + 1), []);
  const { active, isCurrent } = useMediaSurfaceActivity(() => {
    setSaved('');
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
  const mine = row?.mine;
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 12 }}>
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
        </>}
        <Pressable accessibilityRole="button" disabled={saved === 'Saving…'} onPress={() => void save()}>
          <Text>Save to Roam calendar</Text>
        </Pressable>
        {!!saved && <Text>{saved}</Text>}
        <Pressable accessibilityRole="button" onPress={() => router.push('/roam/calendar' as never)}>
          <Text>Open Roam calendar</Text>
        </Pressable>
      </> : <Text>{status}</Text>}
      <Pressable accessibilityRole="button" onPress={reread}><Text>Refresh outing</Text></Pressable>
      {/* Outside the branch above: people can withdraw when the outing is hidden, blocked or ended. */}
      <InterruptedRoamActions own={ownRequest(row)} />
    </ScrollView>
  );
}
