/**
 * The media World does not keep showing a person after the viewer gave up
 * access to them: the Now lens, the map of a lens, and the perspective viewer,
 * whose collection is handed over in memory by the screen that opened it and
 * never fetched again.
 *
 * Synthetic data; replies are held. Run with: pnpm test:component
 */
import React from 'react';
import { Text } from 'react-native';
import { act, render } from '@testing-library/react-native';

jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
const mockFetchWorld = jest.fn();
const mockFetchMediaMap = jest.fn();
const mockFetchMapProjection = jest.fn();
jest.mock('../../../services/mapProjection.ts', () => ({
  ...jest.requireActual('../../../services/mapProjection.ts'),
  fetchMapProjection: (...a: unknown[]) => mockFetchMapProjection(...a),
}));
jest.mock('../services/mediaProjection.ts', () => ({
  ...jest.requireActual('../services/mediaProjection.ts'),
  fetchWorld: (...a: unknown[]) => mockFetchWorld(...a),
  fetchMediaMap: (...a: unknown[]) => mockFetchMediaMap(...a),
}));
// NOTE: exhaustive by design — the route reads only these two from expo-router.
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn() }, useLocalSearchParams: () => ({ id: 'c-1' }), useFocusEffect: () => {} }));
jest.mock('../screens/MediaPerspectiveViewerScreen.tsx', () => {
  const { Text: T } = require('react-native');
  // NOTE: exhaustive by design — stands in for the pager and shows what it was given.
  return { MediaPerspectiveViewerScreen: ({ input }: any) => <T testID="shown">{input ? input.media.map((m: any) => m.contributor.displayName).join(',') : 'nothing'}</T> };
});

import { useMediaWorld } from '../hooks/useMediaWorld.ts';
import { useMediaMap } from '../hooks/useMediaMap.ts';
import { MediaMapScreen } from '../screens/MediaMapScreen.tsx';
import { useInputAccountEpoch } from '../../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { setPerspectiveViewerContext } from '../state/perspectiveViewerContext.ts';
import MediaPerspectiveRoute from '../../../../app/media-perspective/[id].tsx';
import {
  _resetDiscoveryViewerScopeForTests, invalidateDiscoveryCaches, setDiscoveryViewerFromSession,
} from '../../../services/discoveryViewerScope.ts';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
const world = (name: string) => ({ ok: true, data: { city: { id: null, name }, generatedAt: null, cityVisualState: [], changingNow: [], forYou: [] } });

function Now() {
  const { state } = useMediaWorld({ city: 'Da Nang' });
  return <Text testID="now">{state.data?.city?.name ?? 'empty'}</Text>;
}

beforeEach(async () => {
  mockFetchWorld.mockReset();
  await act(async () => { _resetDiscoveryViewerScopeForTests(); setDiscoveryViewerFromSession('viewer-a'); });
});

describe('Now lens', () => {
  it('drops the old answer at once, and a failed refresh does not restore it', async () => {
    mockFetchWorld.mockResolvedValueOnce(world('with C'));
    const view = await render(<Now />); await settle();
    expect(view.getByTestId('now')).toHaveTextContent('with C');
    const next = deferred<unknown>();
    mockFetchWorld.mockImplementationOnce(() => next.promise);
    await act(async () => { invalidateDiscoveryCaches(); }); await settle();
    expect(view.getByTestId('now')).toHaveTextContent('empty');
    await act(async () => { next.resolve({ ok: false, data: null, errorKind: 'network' }); }); await settle();
    expect(view.getByTestId('now')).toHaveTextContent('empty');
  });

  it('a reply from before the change is not painted; the new one is', async () => {
    const old = deferred<unknown>();
    mockFetchWorld.mockImplementationOnce(() => old.promise).mockResolvedValueOnce(world('without C'));
    const view = await render(<Now />); await settle();
    await act(async () => { invalidateDiscoveryCaches(); }); await settle();
    await act(async () => { old.resolve(world('with C')); }); await settle();
    expect(view.getByTestId('now')).toHaveTextContent('without C');
  });
});

describe('the map of a lens', () => {
  const PLACE = '11111111-1111-4111-8111-111111111111';
  const counts = (label: string) => ({ ok: true, data: { generatedAt: null, totalPerspectives: 1, clusters: [{ placeId: PLACE, label, perspectiveCount: 1, freshness: 'fresh' }] } });
  const gems = (...names: string[]) => ({ ok: true, data: { enabled: true, objects: names.map((title) => ({ id: `gem:${title}`, kind: 'hidden_gem', title, privacyClass: 'place_level', renderingPriority: 1, geometry: { type: 'Point', coordinates: [108.2, 16.1] } })) } });
  const open = () => render(<MediaMapScreen city="Da Nang" center={{ lat: 16.05, lng: 108.22 }} includeGems />);
  beforeEach(() => { mockFetchMediaMap.mockReset(); mockFetchMapProjection.mockReset(); });

  for (const [what, change] of [
    ['a block', () => invalidateDiscoveryCaches()],
    ['an account change', () => setDiscoveryViewerFromSession('viewer-b')],
  ] as const) {
    it(`starts again after ${what}, and shows nothing of before meanwhile`, async () => {
      mockFetchMediaMap.mockResolvedValueOnce(counts('Cafe of C'));
      mockFetchMapProjection.mockResolvedValueOnce(gems('Cove of C'));
      const view = await open(); await settle();
      expect(view.getByText('Cafe of C')).toBeTruthy();
      expect(view.getByText('Cove of C')).toBeTruthy();
      const next = deferred<unknown>();
      mockFetchMediaMap.mockImplementationOnce(() => next.promise);
      mockFetchMapProjection.mockResolvedValueOnce(gems());
      await act(async () => { change(); }); await settle();
      expect(mockFetchMediaMap).toHaveBeenCalledTimes(2);
      expect(mockFetchMapProjection).toHaveBeenCalledTimes(2);
      expect(view.queryByText('Cafe of C')).toBeNull();
      expect(view.queryByText('Cove of C')).toBeNull();
      await act(async () => { next.resolve(counts('Cafe of D')); }); await settle();
      expect(view.getByText('Cafe of D')).toBeTruthy();
      expect(view.queryByText('Cove of C')).toBeNull();
    });
  }

  it('a reply from before the change is not painted', async () => {
    const old = deferred<unknown>();
    mockFetchMediaMap.mockImplementationOnce(() => old.promise).mockResolvedValueOnce(counts('Cafe of D'));
    mockFetchMapProjection.mockResolvedValue(gems());
    const view = await open(); await settle();
    await act(async () => { invalidateDiscoveryCaches(); }); await settle();
    await act(async () => { old.resolve(counts('Cafe of C')); }); await settle();
    expect(view.queryByText('Cafe of C')).toBeNull();
    expect(view.getByText('Cafe of D')).toBeTruthy();
  });

  it('does not paint the old map once more in the render that brings the change', async () => {
    mockFetchMediaMap.mockResolvedValueOnce({ ok: true, data: counts('Cafe of C').data.clusters }).mockImplementation(() => new Promise(() => {}));
    const seen: string[] = [];
    function Probe() {
      const { state } = useMediaMap({ loadClusters: () => mockFetchMediaMap(), center: null });
      seen.push(`${useInputAccountEpoch()}:${state.clusters.map((c) => c.label).join(',')}`);
      return null;
    }
    await render(<Probe />); await settle();
    const before = seen.at(-1)!;
    expect(before).toMatch(/:Cafe of C$/);
    await act(async () => { invalidateDiscoveryCaches(); }); await settle();
    const epoch = before.split(':')[0];
    expect(seen.filter((one) => !one.startsWith(`${epoch}:`) && one.endsWith('Cafe of C'))).toEqual([]);
  });
});

describe('perspective viewer', () => {
  const stage = () => setPerspectiveViewerContext({
    input: { kind: 'place', entityId: 'p-1', entityLabel: 'Cafe', media: [{ id: 'c-1', contributor: { id: 'c', displayName: 'Casey Crew' } }] } as any,
    initialMediaId: 'c-1',
  });

  it('shows the collection it was opened with (positive control)', async () => {
    stage();
    const view = await render(<MediaPerspectiveRoute />); await settle();
    expect(view.getByTestId('shown')).toHaveTextContent('Casey Crew');
  });

  it('gives it up when access changes while it is open', async () => {
    stage();
    const view = await render(<MediaPerspectiveRoute />); await settle();
    await act(async () => { invalidateDiscoveryCaches(); }); await settle();
    expect(view.getByTestId('shown')).toHaveTextContent('nothing');
  });

  it('does not open on a collection staged before a change or by another account', async () => {
    stage();
    await act(async () => { setDiscoveryViewerFromSession('viewer-b'); });
    const view = await render(<MediaPerspectiveRoute />); await settle();
    expect(view.getByTestId('shown')).toHaveTextContent('nothing');
  });
});
