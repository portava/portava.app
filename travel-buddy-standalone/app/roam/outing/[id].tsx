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
import { watchRoamRecovery } from '../../../src/services/roamRecovery.ts'; import { formatDateTime, tr } from '../../../src/i18n/index.ts';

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
  const reread = useCallback(() => setTurn(n => n + 1), []);
  const { active, isCurrent } = useMediaSurfaceActivity(() => {
    setSaved('');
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
  const mine = row?.mine;
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 12 }}>
      <Stack.Screen options={{ title: tr('gems.outingDetails'), headerShown: true }} />
      {row ? <>
        <Text>{tr('gems.meetingPlace', { meeting: row.meeting })}</Text>
        <Text>{tr('gems.meetBy', { dateTime: formatDateTime(row.meetUntil) })}</Text>
        <Text>{tr('gems.starts', { dateTime: formatDateTime(row.startsAt) })}</Text>
        <Text>{tr('gems.ends', { dateTime: formatDateTime(row.endsAt) })}</Text>
        <Text>{row.active && row.open ? tr('gems.placesAvailable', { count: row.remaining }) : tr('gems.requestsClosed')}</Text>
        {mine && <>
          <Text>{tr('gems.yourPartyOf', { count: mine.party, state: partyState(mine) })}</Text>
          {['approved', 'expired'].includes(mine.state)
            && <HoldNotice state={mine.state} heldUntil={mine.heldUntil} onLapse={reread} />}
        </>}
        <Pressable accessibilityRole="button" disabled={saved === 'saving'} onPress={() => void save()}>
          <Text>{tr('gems.saveToRoamCalendar')}</Text>
        </Pressable>
        {!!saved && <Text>{SAVE_WORDS[saved]}</Text>}
        <Pressable accessibilityRole="button" onPress={() => router.push('/roam/calendar' as never)}>
          <Text>{tr('gems.openRoamCalendar')}</Text>
        </Pressable>
      </> : <Text>{status}</Text>}
      <Pressable accessibilityRole="button" onPress={reread}><Text>{tr('gems.refreshOuting')}</Text></Pressable>
      {/* Outside the branch above: people can withdraw when the outing is hidden, blocked or ended. */}
      <InterruptedRoamActions own={ownRequest(row)} />
    </ScrollView>
  );
}

const SAVE_WORDS = {
  saving: tr('common.saving'),
  saved: tr('gems.savedPrivateCalendarBookingUnchanged'),
  unclear: tr('gems.couldNotVerifySaveCheckCalendar'),
};
