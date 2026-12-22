import React from 'react';
import {render} from '@testing-library/react-native';
import {VisibleRecommendation} from '../VisibleRecommendation.tsx';

type Publish = (item: string, token: string) => Promise<void>;
let mockPublish: Publish;
let mockServed: string | undefined;
let mockCurrent = true;
const mockPost = jest.fn();
// NOTE: Capture a viewport callback without native measurement in this component fixture.
jest.mock('../../../features/eventMenu/useVisibleEvent.ts', () => ({
  useVisibleEvent: (_item: string, token: string | undefined, publish: Publish) => {
    mockPublish = publish;
    mockServed = token;
    return {current: null};
  },
}));
// NOTE: Intercept the owned request so the test makes no network calls.
jest.mock('../../../services/ownedApiRequest.ts', () => ({fetchOwnedApi: (...args: unknown[]) => mockPost(...args)}));
// NOTE: Supply the fixture viewer independently of the native authentication observer.
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  captureMessagingOwnerRequest: () => ({ownerId: 'original', isCurrent: () => mockCurrent, invalidate: () => {}}),
}));

it('records only observed recommendations that still belong to the displayed item, session and viewer', async () => {
  const token = 'a'.repeat(22);
  mockPost.mockResolvedValue({ok:true});
  const screen = await render(<VisibleRecommendation item="trail/a" token="invalid" />);
  expect(mockServed).toBeUndefined();
  await screen.rerender(<VisibleRecommendation item="trail/a" token={token} session="session1" />);
  expect(mockPost).not.toHaveBeenCalled();
  const first = mockPublish;
  await first('trail/a', token);
  expect(mockPost).toHaveBeenCalledWith('/api/rank-events/visible', expect.objectContaining({
    owner: expect.objectContaining({ownerId:'original'}),
    body: {item_id:'trail/a', recommendation_id:token, session_id:'session1', surface:'discovery'},
  }));
  await screen.rerender(<VisibleRecommendation item="place/b" token={token} session="session2" />);
  await expect(first('trail/a', token)).rejects.toThrow();
  await expect(mockPublish('place/a', token)).rejects.toThrow();
  mockCurrent = false;
  await expect(mockPublish('place/b', token)).rejects.toThrow();
  await screen.unmount();
  await expect(mockPublish('place/b', token)).rejects.toThrow();
  expect(mockPost).toHaveBeenCalledTimes(1);
});
