import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { GroupChatScreen } from '../../src/components/GroupChatScreen';
import { DailyBriefCard } from '../../src/components/DailyBriefCard';
import NotFoundScreen from '../+not-found';
import { useSession } from '../../src/context/SessionContext.tsx';

export default function TripChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const tripId = id ?? '';
  const { userId, sessionRevision } = useSession();
  if (!tripId) return <NotFoundScreen />; // a link without its trip: there is nothing to wait for

  // The chat is the route's root and the brief rides INSIDE it, under its header. Drawn above the chat, the brief
  // sat behind the status bar / Dynamic Island and pushed the chat's keyboard wrapper down by its own height, so on
  // an iPhone the composer and the send button stayed under the keyboard ("Ask locals" from the layover lands here).
  return (
    <GroupChatScreen
      key={JSON.stringify([tripId, userId, sessionRevision])} // open sheets and what is typed in them belong to one login
      type="trip"
      id={tripId}
      title="Trip Chat"
      memberLabel="Trip members only"
      banner={<DailyBriefCard tripId={tripId} compact />}
    />
  );
}
