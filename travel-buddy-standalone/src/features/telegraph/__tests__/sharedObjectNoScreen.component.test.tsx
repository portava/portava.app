/**
 * A shared object that no screen of the app shows (a highlight, a neighbourhood, a reservation, a buddy's service)
 * carries the link "/", the server's word for "nowhere to open" (FAMILIES_WITH_NO_CLIENT_SCREEN in shareables.ts).
 * Followed as a link it laid the start of the app over the conversation. The card stays readable and is not a way out;
 * the shared-plans list says that the item cannot be opened.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentional stub — the network answer is the seam; the card, the hook and the parser are the real ones.
jest.mock('../sharing/shareApi.ts', () => ({ ...jest.requireActual('../sharing/shareApi.ts'), resolveShareProjections: jest.fn() }));
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 'login', isCurrent: () => true }),
}));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));

import { router } from 'expo-router';
import { PortavaObjectMessage } from '../sharing/PortavaObjectMessage.tsx';
import { currentSharedObjectLink } from '../sharedContext/ConversationContext.tsx';
import { resolveShareProjections } from '../sharing/shareApi.ts';

const THREAD = 'dddddddd-0000-4000-8000-00000000000d';
const ID = '11110000-0000-4000-8000-000000000001';
const answer = (objectType: string, deepLink: string) => ({
  ok: true, data: { threadId: THREAD, unsupported: [], projections: [{
    objectType, objectId: ID, messageId: null, available: true, status: 'available', reason: null, actions: [], deepLink,
    projection: { objectType, objectId: ID, title: 'Paper lanterns', subtitle: null, imageUrl: null, status: 'available', actions: [], deepLink },
  }] },
}) as never;
const push = router.push as jest.Mock;
const body = (objectType: string) => JSON.stringify({ kind: 'PORTAVA_OBJECT', shareProjectionVersion: '1', objectType, objectId: ID, caption: null });

beforeEach(() => push.mockClear());

it.each(['HIGHLIGHT', 'NEIGHBORHOOD', 'RESERVATION', 'BUDDY_SERVICE'])('a shared %s is shown and does not open the start of the app', async (type) => {
  jest.mocked(resolveShareProjections).mockResolvedValue(answer(type, '/'));
  await render(<PortavaObjectMessage body={body(type)} mine={false} threadId={THREAD} />);
  await screen.findByText('Paper lanterns');
  await fireEvent.press(screen.getByTestId('telegraph-portava-object-card'));
  expect(push).not.toHaveBeenCalled();
});

it('a shared object with a screen still opens it', async () => {
  jest.mocked(resolveShareProjections).mockResolvedValue(answer('EVENT', `/event/${ID}`));
  await render(<PortavaObjectMessage body={body('EVENT')} mine={false} threadId={THREAD} />);
  await screen.findByText('Paper lanterns');
  await fireEvent.press(screen.getByTestId('telegraph-portava-object-card'));
  expect(push).toHaveBeenCalledWith(`/event/${ID}`);
});

// Without a subtitle nothing is left to say: the text is then empty, and not missing. Android keeps the old words for a missing one.
it.each([['Alfama', 'Alfama, crowd busy', 'Alfama'], [null, 'crowd busy', '']])('a shared place (subtitle: %s) speaks what it draws about the place now, and stops when that has expired', async (subtitle, now, later) => {
  jest.useFakeTimers();
  try {
    const place = answer('PLACE', `/place/${ID}`) as { data: { projections: { projection: object }[] } };
    Object.assign(place.data.projections[0].projection, { subtitle, liveIntelligence: { whyNow: ['crowd_busy'], whyNowValidForMs: 60_000, expiresAtMs: Date.now() + 60_000 } });
    jest.mocked(resolveShareProjections).mockResolvedValue(place as never);
    await render(<PortavaObjectMessage body={body('PLACE')} mine={false} threadId={THREAD} />);
    await act(async () => {});
    expect(screen.getByText('crowd busy')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Place: Paper lanterns' }).props.accessibilityValue).toEqual({ text: now });
    await act(async () => { jest.advanceTimersByTime(60_001); });
    expect(screen.queryByText('crowd busy')).toBeNull();
    expect(screen.getByRole('button', { name: 'Place: Paper lanterns' }).props.accessibilityValue).toEqual({ text: later });
  } finally { jest.useRealTimers(); }
});

it('the list of shared plans says that such an item cannot be opened', async () => {
  jest.mocked(resolveShareProjections).mockResolvedValue(answer('RESERVATION', '/'));
  await expect(currentSharedObjectLink(THREAD, { objectType: 'RESERVATION', objectId: ID } as never)).rejects.toThrow('cannot be opened');
});
