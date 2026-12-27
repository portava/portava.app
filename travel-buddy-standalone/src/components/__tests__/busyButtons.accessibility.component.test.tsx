/** While its request is out, a button draws a spinner. Its name stays, and it says that it is busy and not only that it cannot be pressed. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { EventCancelControl } from '../events/EventCancelControl.tsx';
import { EventMemoryCard } from '../events/EventMemoryCard.tsx';
import { IntelConsentGate } from '../intel/IntelConsentGate.tsx';
import { CONSENT_V1 } from '../../lib/sensing/consentDisclosure.ts';
import { PrivateEventCard } from '../privacy/PrivateEventCard.tsx';
import { PrivateTripCard } from '../privacy/PrivateTripCard.tsx';

const mockNever = () => new Promise(() => {});
// NOTE: intentionally exhaustive — the four requests of this test, and none is ever answered.
jest.mock('../../services/events.ts', () => ({ cancelEventWithReason: () => mockNever(), convertEventToMemory: () => mockNever(), requestToJoinEvent: () => mockNever() }));
jest.mock('../../services/trips', () => ({ requestTripAccess: () => mockNever() }));

// NOTE: intentional stub — the same, for the consent request.
jest.mock('../../services/intelConsent.ts', () => ({ setIntelConsent: () => mockNever() }));

const wall = { isPrivate: true as const, id: 'x', title: 'Walk', coverImageUrl: null, myJoinRequestStatus: null };

it.each([
  ['cancel an event', 'Confirm cancel event', <EventCancelControl key="a" eventId="e" onCancelled={jest.fn()} />, 'Cancel event'],
  ['keep an event as a memory', 'Save as memory', <EventMemoryCard key="b" event={{ id: 'e', state: 'completed', isHost: true, myRole: null, myRsvp: 'going' } as never} />, null],
  ['ask to join an event', 'Request to join this event', <PrivateEventCard key="c" event={{ ...wall, hostDisplayName: 'Rae', hostHandle: 'rae', hostId: 'h' }} />, null],
  ['ask for a trip', 'Request access to this trip', <PrivateTripCard key="d" trip={{ ...wall, ownerDisplayName: 'Rae', ownerHandle: 'rae', ownerId: 'h' }} />, null],
  ['agree to contribute', 'Allow and share', <IntelConsentGate key="e" onAllow={jest.fn()} onNotNow={jest.fn()} disclosureVersion={CONSENT_V1} />, null],
])('%s', async (_what, name, page, first) => {
  await render(page);
  if (first) await fireEvent.press(screen.getByRole('button', { name: first }));
  expect(screen.queryByRole('button', { name, busy: true })).toBeNull();
  await act(async () => { void fireEvent.press(screen.getByRole('button', { name })); });
  expect(screen.getByRole('button', { name, busy: true, disabled: true })).toBeTruthy();
});
