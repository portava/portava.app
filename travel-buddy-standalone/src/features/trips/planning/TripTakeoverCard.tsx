/** The organizer of this trip deleted the account, and the team asks this person to organize it from now on. */
import React from 'react';
import { TakeoverCard, type TakeoverTexts } from '../../../components/TakeoverCard.tsx';

const TEXTS: TakeoverTexts = {
  title: 'Would you organize this trip?',
  body: 'The organizer has left the app, so nobody can invite people, change the dates or cancel the trip. We ask you to take it over. You can hand it on later.',
  yes: 'Take over this trip',
  taken: 'You organize this trip now.',
  declined: 'You said no. Your place on the trip stays as it was.',
};

export function TripTakeoverCard({ tripId, ownerless, onChanged }: { tripId: string; ownerless: boolean; onChanged: () => void }) {
  return <TakeoverCard path={`/api/trips/${tripId}/takeover`} texts={TEXTS} ownerless={ownerless} numbered onChanged={onChanged} />;
}
