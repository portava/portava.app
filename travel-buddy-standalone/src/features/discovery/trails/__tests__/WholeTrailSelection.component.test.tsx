import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { captureMessagingOwnerRequest } from '../../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../../../services/ownedApiRequest.ts';
import { invalidateDiscoveryCaches } from '../../../../services/discoveryViewerScope.ts';
import { WholeTrailSelection } from '../WholeTrailSelection.tsx';

jest.mock('../../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../../services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: jest.fn(),
}));
jest.mock('../../../../services/ownedApiRequest.ts', () => ({
  ...jest.requireActual('../../../../services/ownedApiRequest.ts'),
  fetchOwnedApi: jest.fn(),
}));

const id = (n: number) => 'af000000-0000-4000-8000-' + String(n).padStart(12, '0');
const path = '/api/v1/discovery/trails/' + id(1) + '/whole-selection';
const choice = {
  version: id(2), quote: id(3), generation: 5, party: 2, my_amount: 330, currency: 'USD', surface: 'pulse', deadline: 1800000000,
  stops: [{ place: id(4), name: 'Market', start: 1799990000 }, { place: id(5), name: 'Gallery', start: 1799993600 }],
};
const response = (payload: object, status = 200) => ({ ok: status === 200, status, json: async () => payload });
const fetchReview = jest.mocked(fetchOwnedApi);
const capture = jest.mocked(captureMessagingOwnerRequest);

beforeEach(() => {
  fetchReview.mockReset();
  capture.mockReset().mockImplementation(() => {
    let current = true;
    return { ownerId: id(9), sessionId: id(8), isCurrent: () => current, invalidate: () => { current = false; } };
  });
});

it('shows the reviewed stop order and sends the exact selection only on a tap', async () => {
  fetchReview.mockResolvedValueOnce(response({ reviews: [choice] }))
    .mockResolvedValueOnce(response({ reviewed: true, quote: choice.quote, version: choice.version, generation: choice.generation }));
  await render(<WholeTrailSelection trailId={id(1)} />);
  await screen.findByText('Market → Gallery');
  expect(screen.getByText(/Pulse · Return by/)).toBeTruthy();
  expect(screen.getByText(/Party of 2 · Your approved share USD\s*3.30/)).toBeTruthy();
  expect(fetchReview).toHaveBeenCalledTimes(1);
  const owner = capture.mock.results[0].value;
  await fireEvent.press(screen.getByText('Check whole Trail in Trips'));
  await screen.findByText('Trips checked this itinerary.');
  expect(fetchReview).toHaveBeenNthCalledWith(2, path, { owner, method: 'POST',
    body: { version: choice.version, quote: choice.quote, generation: choice.generation } });
});

it('shows a share with the server\'s decimals, whatever the device\'s Intl says of them (an iPhone 2 for IDR, Node 0)', async () => {
  fetchReview.mockResolvedValueOnce(response({ reviews: [{ ...choice, currency: 'IDR', my_amount: 15000000 }] }));
  await render(<WholeTrailSelection trailId={id(1)} />);
  expect(await screen.findByText(/Your approved share IDR\s*150,000\.00/)).toBeTruthy();
});

it('drops a stale review and requires a second explicit tap after reloading the new terms', async () => {
  const changed = { ...choice, generation: 8, quote: id(7) };
  fetchReview.mockResolvedValueOnce(response({ reviews: [choice] })).mockResolvedValueOnce(response({}, 409))
    .mockResolvedValueOnce(response({ reviews: [changed] }))
    .mockResolvedValueOnce(response({ reviewed: true, quote: changed.quote, version: changed.version, generation: changed.generation }));
  await render(<WholeTrailSelection trailId={id(1)} />);
  await fireEvent.press(await screen.findByText('Check whole Trail in Trips'));
  expect(screen.queryByText('Market → Gallery')).toBeNull();
  await fireEvent.press(await screen.findByText('Refresh itinerary reviews'));
  await screen.findByText('Market → Gallery');
  expect(fetchReview.mock.calls.filter(([, o]) => o?.method === 'POST')).toHaveLength(1);
  await fireEvent.press(screen.getByText('Check whole Trail in Trips'));
  await screen.findByText('Trips checked this itinerary.');
  expect(fetchReview.mock.lastCall?.[1]?.body).toEqual({ version: changed.version, quote: changed.quote, generation: 8 });
});

it('clears the previous viewer’s stops and ignores their delayed selection response', async () => {
  let finish!: (value: ReturnType<typeof response>) => void;
  fetchReview.mockResolvedValueOnce(response({ reviews: [choice] }))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(response({ reviews: [] }));
  await render(<WholeTrailSelection trailId={id(1)} />);
  await fireEvent.press(await screen.findByText('Check whole Trail in Trips'));
  await act(async () => { invalidateDiscoveryCaches(); });
  expect(screen.queryByText('Market → Gallery')).toBeNull();
  await act(async () => { finish(response({ reviewed: true, quote: choice.quote, version: choice.version, generation: choice.generation })); });
  expect(screen.queryByText('Trips checked this itinerary.')).toBeNull();
  expect(fetchReview).toHaveBeenCalledTimes(3);
});
