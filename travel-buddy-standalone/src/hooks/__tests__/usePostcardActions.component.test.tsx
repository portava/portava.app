/** "Delete post": the post goes first, and its card with it. A post that stays keeps its card. */
import { act, renderHook } from '@testing-library/react-native';

const mockRemove = jest.fn(), mockDelete = jest.fn();
jest.mock('../../services/profile', () => ({ ...jest.requireActual('../../services/profile'), removePostcard: (id: string) => mockRemove(id) }));
jest.mock('../../services/posts', () => ({ ...jest.requireActual('../../services/posts'), deletePost: (id: string) => mockDelete(id) }));

import { usePostcardActions } from '../usePostcardActions.ts';

const open = async () => {
  let cards: any[] = [{ id: 'c1' }, { id: 'c2' }];
  const { result } = await renderHook(() => usePostcardActions((next: any) => { cards = typeof next === 'function' ? next(cards) : next; }));
  await act(async () => { await result.current.deletePostAndCard('c1', 'p1'); });
  return { ids: cards.map((c) => c.id), error: result.current.error };
};
beforeEach(() => { mockRemove.mockReset().mockResolvedValue({ ok: true }); mockDelete.mockReset().mockResolvedValue({ ok: true }); });

it('a post that could not be deleted keeps its card, which is not touched', async () => {
  mockDelete.mockResolvedValue({ ok: false, message: 'db_error' });
  expect(await open()).toEqual({ ids: ['c1', 'c2'], error: 'Action failed' });
  expect(mockRemove).not.toHaveBeenCalled();
});

it('a card that went together with its post is no failure', async () => {
  mockRemove.mockResolvedValue({ ok: false, errorKind: 'not_found', message: 'Postcard not found' });
  expect(await open()).toEqual({ ids: ['c2'], error: null });
});
