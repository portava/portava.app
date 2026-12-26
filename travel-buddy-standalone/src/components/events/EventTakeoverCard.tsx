/** The host of this event deleted the account, and the team asks this person to host it from now on. */
import React from 'react';
import { TakeoverCard, type TakeoverTexts } from '../TakeoverCard.tsx';

const TEXTS: TakeoverTexts = {
  title: 'Would you host this event?',
  body: 'The host has left the app, so nobody can invite people, change the event or cancel it. We ask you to take it over. '
    + 'At first only the people who are already part of it can see it. You can open it to others when you edit the event.',
  yes: 'Take over this event',
  taken: 'You host this event now. Only the people who are already part of it can see it until you open it to others.',
  declined: 'You said no. Nothing has changed for you.',
};

export function EventTakeoverCard({ eventId, ownerless, onChanged }: { eventId: string; ownerless: boolean; onChanged: () => void }) {
  return <TakeoverCard path={`/api/events/${eventId}/takeover`} texts={TEXTS} ownerless={ownerless} onChanged={onChanged} />;
}
