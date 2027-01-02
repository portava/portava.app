/**
 * What is sent away in the menu of Compass leaves the map's stored copies too:
 * those are drawn before the server has answered, and for up to an hour without it.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, renderHook } from '@testing-library/react-native';
import { useCompassFeedback } from '../useCompassFeedback.ts';
import { mapCache } from '../../../features/map/cache/mapCache.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { postCompassFeedback, type CompassFeedbackAction } from '../../../services/compass.ts';
import { placeObject } from '../../../__fixtures__/mapEntities.ts';

jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'),
  postCompassFeedback: jest.fn(),
}));
const answer = jest.mocked(postCompassFeedback);
const MINE = 'account:viewer-a|here', THEIRS = 'account:viewer-b|here';
const isStored = async (scope: string) => (await mapCache.read('place_intel', scope)) !== null;

beforeEach(async () => {
  await AsyncStorage.clear();
  setDiscoveryViewerFromSession('viewer-a');
  for (const scope of [MINE, THEIRS]) await mapCache.write('place_intel', scope, [placeObject({ id: 'place:1', kind: 'place', title: 'Blue' })]);
});

async function send(action: CompassFeedbackAction, ok = true) {
  answer.mockResolvedValue({ ok });
  const { result } = await renderHook(() => useCompassFeedback());
  let sent = !ok;
  await act(async () => { sent = await result.current.sendFeedback(action, { recommendationId: 'place:1', itemType: 'place' }); });
  expect(sent).toBe(ok);
  return [await isStored(MINE), await isStored(THEIRS)];
}

it.each(['not_interested', 'hide_this', 'already_went'] as const)('after "%s" the stored map of this account is gone, and no other', async (action) => {
  expect(await send(action)).toEqual([false, true]);
});

it.each(['not_now', 'show_more', 'too_expensive'] as const)('"%s" sends nothing away for good and leaves the stored map', async (action) => {
  expect(await send(action)).toEqual([true, true]);
});

it('goes by the account that sent it away, also when another one has signed in before the answer', async () => {
  let arrive!: (value: { ok: boolean }) => void;
  answer.mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
  const { result } = await renderHook(() => useCompassFeedback());
  await act(async () => {
    const sent = result.current.sendFeedback('hide_this', { recommendationId: 'place:1', itemType: 'place' });
    setDiscoveryViewerFromSession('viewer-b');
    arrive({ ok: true });
    await sent;
  });
  expect([await isStored(MINE), await isStored(THEIRS)]).toEqual([false, true]);
});

it('what the server refused removes nothing', async () => {
  expect(await send('not_interested', false)).toEqual([true, true]);
});
