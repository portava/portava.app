/**
 * The media World does not keep showing a person after the viewer gave up
 * access to them: the Now lens, and the perspective viewer, whose collection is
 * handed over in memory by the screen that opened it and never fetched again.
 *
 * Synthetic data; replies are held. Run with: pnpm test:component
 */
import React from 'react';
import { Text } from 'react-native';
import { act, render } from '@testing-library/react-native';

jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
const mockFetchWorld = jest.fn();
jest.mock('../services/mediaProjection.ts', () => ({
  ...jest.requireActual('../services/mediaProjection.ts'),
  fetchWorld: (...a: unknown[]) => mockFetchWorld(...a),
}));
// NOTE: exhaustive by design — the route reads only these two from expo-router.
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn() }, useLocalSearchParams: () => ({ id: 'c-1' }), useFocusEffect: () => {} }));
jest.mock('../screens/MediaPerspectiveViewerScreen.tsx', () => {
  const { Text: T } = require('react-native');
  // NOTE: exhaustive by design — stands in for the pager and shows what it was given.
  return { MediaPerspectiveViewerScreen: ({ input }: any) => <T testID="shown">{input ? input.media.map((m: any) => m.contributor.displayName).join(',') : 'nothing'}</T> };
});

import { useMediaWorld } from '../hooks/useMediaWorld.ts';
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
