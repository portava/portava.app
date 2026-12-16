import React, { useEffect, useState } from 'react';
import { useMediaSurfaceActivity } from '../../../src/hooks/useMediaSurfaceActivity.ts';
import { ScrollView, Text } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useSession } from '../../../src/context/SessionContext';
import { captureMessagingOwnerRequest } from '../../../src/services/messagingOwnerRequest.ts';
import { openOutingDetail, type RoamOuting } from '../../../src/services/roamOutings.ts';

export default function OutingDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId } = useSession();
  return typeof id === 'string' && userId
    ? <Detail key={userId + id} id={id} viewer={userId} />
    : <Text>Sign in to view this outing.</Text>;
}

function Detail({ id, viewer }: { id: string; viewer: string }) {
  const [row, setRow] = useState<RoamOuting | null>(null);
  const [status, setStatus] = useState('Loading outing…');
  const { active, isCurrent } = useMediaSurfaceActivity(() => {
    setRow(null);
    setStatus('Loading outing…');
  });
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
  }, [id, viewer, active, isCurrent]);
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 12 }}>
      <Stack.Screen options={{ title: 'Outing details', headerShown: true }} />
      {row ? <>
        <Text>Meeting place · {row.meeting}</Text>
        <Text>Meet by {new Date(row.meetUntil).toLocaleString()}</Text>
        <Text>Starts {new Date(row.startsAt).toLocaleString()}</Text>
        <Text>Ends {new Date(row.endsAt).toLocaleString()}</Text>
        <Text>{row.active && row.open ? `${row.remaining} places available` : 'Requests closed'}</Text>
      </> : <Text>{status}</Text>}
    </ScrollView>
  );
}
