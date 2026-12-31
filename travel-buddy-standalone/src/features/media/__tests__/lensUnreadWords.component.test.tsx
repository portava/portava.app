/**
 * The media lenses keep their "nothing yet" words for an answer that was empty.
 *
 * A failed read used to carry the same title ("No live experiences yet"), so an
 * outage read like a quiet city. LensStateView has its own words for a failure.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { MediaExperiencesScreen } from '../screens/MediaExperiencesScreen.tsx';
import { MediaPeopleScreen } from '../screens/MediaPeopleScreen.tsx';
import { MediaPlacesScreen } from '../screens/MediaPlacesScreen.tsx';
import { MediaTimelineScreen } from '../screens/MediaTimelineScreen.tsx';
import { MyWorldMediaScreen } from '../screens/MyWorldMediaScreen.tsx';
import { mapTimeline } from '../services/mediaProjection.ts';

let mockAnswer: () => Promise<unknown>;
const mockRead = jest.fn(() => mockAnswer());
jest.mock('../services/mediaProjection.ts', () => ({
  ...jest.requireActual('../services/mediaProjection.ts'),
  fetchTimeline: () => mockRead(),
  fetchMyWorld: () => mockRead(),
}));
jest.mock('../../../services/media/mediaOffline.ts', () => ({
  ...jest.requireActual('../../../services/media/mediaOffline.ts'),
  experiencesOffline: () => mockRead(),
  peopleOffline: () => mockRead(),
  placeViewOffline: () => mockRead(),
}));
// NOTE: intentionally exhaustive — the image layer is not under test.
jest.mock('../../../components/CachedImage.tsx', () => ({ CachedImage: () => null }));
// NOTE: intentionally exhaustive — the prompt for a view has its own suite.
jest.mock('../components/RequestAViewPrompt.tsx', () => ({ RequestAViewPrompt: () => null }));

const PLACE = '11111111-1111-4111-8111-111111111111';
const FAILED = 'Could not load this view';
const zone = { id: PLACE, name: 'An Thuong' };
const noMemory = { visibility: 'owner_only', groups: [], hiddenGemMemory: [], totals: { surfaced: 0, suppressed: 0 }, notes: [] };
const openPlace = async () => { await fireEvent.press(await screen.findByText('An Thuong')); };

beforeEach(() => { mockRead.mockClear(); });

describe.each([
  ['Experiences', () => <MediaExperiencesScreen mode="overview" experienceIds={['e1']} />, 'No live experiences yet', [], async () => {}],
  ['People', () => <MediaPeopleScreen />, 'Nothing from your people yet', { people: [] }, async () => {}],
  ['a place', () => <MediaPlacesScreen mode="overview" zones={[zone]} />, 'No current picture yet', null, openPlace],
  ['Timeline', () => <MediaTimelineScreen />, 'No timeline yet', mapTimeline({}), async () => {}],
  ['My World', () => <MyWorldMediaScreen mode="overview" />, 'Your world is waiting', { buckets: [], memory: noMemory, generatedAt: null }, async () => {}],
] as const)('%s', (name, screenOf, nothingYet, empty, open) => {
  it('a failed read says that it failed, and a retry reads again', async () => {
    mockAnswer = async () => ({ ok: false, data: null, errorKind: 'network', message: 'x' });
    await render(screenOf());
    await open();
    await screen.findByLabelText(FAILED);
    expect(screen.queryByLabelText(nothingYet)).toBeNull();
    const before = mockRead.mock.calls.length;
    await fireEvent.press(screen.getByText('Try again'));
    await waitFor(() => expect(mockRead.mock.calls.length).toBeGreaterThan(before));
  });

  it('CONTROL: an empty answer never says that it failed', async () => {
    mockAnswer = async () => ({ ok: true, data: empty });
    await render(screenOf());
    await open();
    await waitFor(() => expect(mockRead).toHaveBeenCalled());
    if (name !== 'Timeline') await screen.findByLabelText(nothingYet); // an empty timeline draws its three bands
    expect(screen.queryByLabelText(FAILED)).toBeNull();
  });
});

describe('Experiences without an id to resolve', () => {
  const lens = (sources: 'loading' | 'unread' | 'read', again?: () => void) => (
    <MediaExperiencesScreen mode="overview" experienceIds={[]} sources={sources} onReloadSources={again} />
  );

  it('says that nothing is there only once the lists behind it were read', async () => {
    mockAnswer = async () => ({ ok: true, data: [] });
    const again = jest.fn();
    const view = await render(lens('loading'));
    await waitFor(() => expect(mockRead).toHaveBeenCalled());
    expect(screen.queryByLabelText('No live experiences yet')).toBeNull();
    expect(screen.queryByLabelText(FAILED)).toBeNull();

    await view.rerender(lens('unread', again));
    await screen.findByLabelText(FAILED);
    await fireEvent.press(screen.getByText('Try again'));
    expect(again).toHaveBeenCalledTimes(1);

    await view.rerender(lens('read'));
    await screen.findByLabelText('No live experiences yet');
  });
});

describe('Places without a zone', () => {
  const places = (world: 'loading' | 'unread' | 'read', again?: () => void) => (
    <MediaPlacesScreen mode="overview" zones={[]} world={world} onReload={again} />
  );

  it('says that nothing is near only once the World was read', async () => {
    const again = jest.fn();
    const view = await render(places('loading'));
    expect(screen.queryByLabelText('No places around you yet')).toBeNull();
    expect(screen.queryByLabelText(FAILED)).toBeNull();

    await view.rerender(places('unread', again));
    expect(screen.getByLabelText(FAILED)).toBeTruthy();
    await fireEvent.press(screen.getByText('Try again'));
    expect(again).toHaveBeenCalledTimes(1);

    await view.rerender(places('read'));
    expect(screen.getByLabelText('No places around you yet')).toBeTruthy();
  });
});
