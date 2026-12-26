/** Whoever is asked to organize a trip or to host an event answers on its page, and nobody else sees the question. */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { TripTakeoverCard } from '../../features/trips/planning/TripTakeoverCard.tsx';
import { EventTakeoverCard } from '../events/EventTakeoverCard.tsx';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../services/ownedApiRequest.ts';
import { noteDiscoveryViewer } from '../../services/discoveryViewerScope.ts';
jest.mock('../../services/messagingOwnerRequest', () => ({ ...jest.requireActual('../../services/messagingOwnerRequest'), captureMessagingOwnerRequest: jest.fn() }));
jest.mock('../../services/ownedApiRequest', () => ({ ...jest.requireActual('../../services/ownedApiRequest'), fetchOwnedApi: jest.fn() }));

const uid = (n: number) => 'fa000000-0000-4000-8000-' + String(n).padStart(12, '0');
const me = uid(1), trip = uid(2), offer = uid(3);
const api = jest.mocked(fetchOwnedApi);
const answer = (body: object, status = 200) => ({ ok: status < 300, status, json: async () => body });
const asked = () => screen.findByText('Would you organize this trip?');
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const sent = () => api.mock.calls.filter(([, options]) => options?.method === 'POST').map(([, options]) => options!.body as Record<string, unknown>);
beforeEach(() => {
  noteDiscoveryViewer('u:' + me); api.mockReset();
  jest.mocked(captureMessagingOwnerRequest).mockReturnValue({ ownerId: me, sessionId: uid(10), isCurrent: () => true, invalidate: () => {} });
});

it.each([['nobody is asked', answer({ offer: null })], ['the server cannot say', answer({ error: 'degraded_unavailable' }, 503)]])('shows nothing when %s', async (_, reply) => {
  api.mockResolvedValue(reply);
  await render(<TripTakeoverCard tripId={trip} ownerless onChanged={() => {}} />);
  await waitFor(() => expect(api).toHaveBeenCalledWith(`/api/trips/${trip}/takeover`, expect.anything()));
  expect(screen.toJSON()).toBeNull();
});
it('asks the server nothing about a trip that has an organizer', async () => {
  await render(<TripTakeoverCard tripId={trip} ownerless={false} onChanged={() => {}} />); await act(async () => {});
  expect(api).not.toHaveBeenCalled(); expect(screen.toJSON()).toBeNull();
});
it.each([['accept', 'Take over this trip', 'You organize this trip now.'], ['decline', 'No, thank you', 'You said no. Your place on the trip stays as it was.']])(
  '%s is sent once for this question, and the page reads the trip again', async (action, button, said) => {
    const changed = jest.fn(); let finish!: (value: ReturnType<typeof answer>) => void;
    api.mockResolvedValueOnce(answer({ offer })).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await render(<TripTakeoverCard tripId={trip} ownerless onChanged={changed} />); await asked();
    expect(screen.getByText(/nobody can invite people, change the dates or cancel/)).toBeTruthy();
    await press(button); await press(button);
    expect(sent()).toEqual([{ offer, action, command: expect.stringMatching(/^[0-9a-f-]{36}$/) }]); expect(changed).not.toHaveBeenCalled();
    await act(async () => { finish(answer({ version: 4, organizer: action === 'accept' })); });
    await screen.findByText(said); expect(changed).toHaveBeenCalledTimes(1);
    // The page reads the trip again. After a yes it has an organizer, and this still says so.
    await screen.rerender(<TripTakeoverCard tripId={trip} ownerless={action !== 'accept'} onChanged={changed} />); expect(screen.getByText(said)).toBeTruthy(); expect(screen.queryByText('Would you organize this trip?')).toBeNull();
  });
it.each([['no reply', () => Promise.reject(new Error('interrupted'))], ['an error of the server', async () => answer({ error: 'db_error' }, 500)]])('after %s the same answer is sent again, and counts once', async (_, lost) => {
  api.mockResolvedValueOnce(answer({ offer })).mockImplementationOnce(lost).mockResolvedValueOnce(answer({ version: 4, organizer: true }));
  await render(<TripTakeoverCard tripId={trip} ownerless onChanged={() => {}} />); await asked();
  await press('Take over this trip'); await screen.findByText('Rumazi did not answer. You can send your answer again.');
  await press('Take over this trip'); await screen.findByText('You organize this trip now.');
  const [first, second] = sent(); expect(second).toEqual(first);
});
it('says when the question does not stand any more, and does not call that an answer', async () => {
  const changed = jest.fn();
  api.mockResolvedValueOnce(answer({ offer })).mockResolvedValueOnce(answer({ error: 'conflict', reason: 'TRIP_TAKEOVER_OFFER_GONE' }, 409)).mockResolvedValueOnce(answer({ offer: null }));
  await render(<TripTakeoverCard tripId={trip} ownerless onChanged={changed} />); await asked(); await press('Take over this trip');
  await screen.findByText('This question does not stand any more. Nothing was changed.');
  expect(screen.queryByText('Would you organize this trip?')).toBeNull(); expect(changed).not.toHaveBeenCalled();
});

it('asks about an event in its own words, and sends what its address takes', async () => {
  const changed = jest.fn();
  api.mockResolvedValueOnce(answer({ offer })).mockResolvedValueOnce(answer({ organizer: true }));
  await render(<EventTakeoverCard eventId={trip} ownerless onChanged={changed} />); await screen.findByText('Would you host this event?');
  expect(api.mock.calls[0]![0]).toBe(`/api/events/${trip}/takeover`); expect(screen.getByText(/only the people who are already part of it can see it/)).toBeTruthy();
  await press('Take over this event'); await screen.findByText(/^You host this event now\./);
  expect(sent()).toEqual([{ offer, action: 'accept' }]); expect(changed).toHaveBeenCalledTimes(1);
});
