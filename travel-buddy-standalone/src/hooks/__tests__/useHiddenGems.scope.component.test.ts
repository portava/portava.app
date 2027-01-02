import { act, renderHook } from '@testing-library/react-native';
import { useGemList, useLayoverGems, useSavedGems } from '../useHiddenGems.ts';
import { getLayoverGems, getSavedGems, listGems, type HiddenGem } from '../../services/hiddenGems.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

jest.mock('../../services/hiddenGems.ts', () => ({
  ...jest.requireActual('../../services/hiddenGems.ts'),
  listGems: jest.fn(),
  getLayoverGems: jest.fn(),
  getSavedGems: jest.fn(),
}));

const rows = [{ id: 'previous', submittedBy: 'guide' }] as HiddenGem[];

it('removes saved items on account change even when the new read fails', async () => {
  setDiscoveryViewerFromSession('first');
  jest.mocked(getSavedGems).mockResolvedValueOnce(rows).mockRejectedValueOnce(new Error('Offline'));
  const { result } = await renderHook(() => useSavedGems());
  expect(result.current.gems).toEqual(rows);
  await act(async () => setDiscoveryViewerFromSession('second'));
  expect(result.current.gems).toEqual([]);
  expect(result.current.error).toBeTruthy();
});

it('does not restore revoked Gems when a slow read finishes', async () => {
  let finish!: () => void;
  jest.mocked(listGems).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(rows); }))
    .mockResolvedValueOnce([]);
  const { result } = await renderHook(() => useGemList({ city: 'Paris' }));
  await act(async () => invalidateDiscoveryCaches());
  await act(async () => finish());
  expect(result.current.gems).toEqual([]);
  expect(result.current.loading).toBe(false);
});

it('rejects conflicting author identities on the guide list', async () => {
  jest.mocked(listGems).mockResolvedValueOnce(rows);
  const { result } = await renderHook(() => useGemList({ submittedBy: 'another' }));
  expect(result.current.gems).toEqual([]);
  expect(result.current.error).toBeTruthy();
});

it('prevents a late long layover from replacing a shorter selection', async () => {
  let finish!: () => void;
  jest.mocked(getLayoverGems).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(rows); }))
    .mockResolvedValueOnce([]);
  const { result, rerender } = await renderHook((minutes: number) => useLayoverGems(minutes), { initialProps: 240 });
  await rerender(30);
  await act(async () => finish());
  expect(result.current.gems).toEqual([]);
});
