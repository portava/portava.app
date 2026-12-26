/**
 * The map and "Hide this category" / "Mute #topic": the pins go at once, the map is read again once it is saved,
 * undo and a failed save bring them back, and what the server still sends after that is theirs and stays.
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useMapEntities } from '../useMapEntities.ts';
import { _resetHiddenChoices, hideChoice, useHiddenChoices } from '../../services/hiddenChoices.ts';
import { patchCompassPreferences } from '../../services/compass.ts';
import { fetchMapProjection } from '../../services/mapProjection.ts';
import { mapCache } from '../../features/map/cache/mapCache.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { eventObject, gemObject, placeObject } from '../../__fixtures__/mapEntities.ts';

jest.mock('../../services/compass.ts', () => ({ ...jest.requireActual('../../services/compass.ts'), patchCompassPreferences: jest.fn() }));
jest.mock('../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true }),
}));
jest.mock('../../services/mapProjection.ts', () => ({ ...jest.requireActual('../../services/mapProjection.ts'), fetchMapProjection: jest.fn() }));
jest.mock('../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => ({ userId: 'me' }) }));

const read = fetchMapProjection as jest.Mock, save = patchCompassPreferences as jest.Mock;
const bar = placeObject({ id: 'place:bar', payload: { category: 'nightlife' } }), cafe = placeObject({ id: 'place:cafe', payload: { category: 'cafe' } });
const club = eventObject({ id: 'club', category: 'Nightlife' }), gem = gemObject({ id: 'g', vibeTags: ['quiet'] });
const saved = { ...bar, id: 'saved:bar', kind: 'saved_place' as const };
const answer = (...objects: unknown[]) => ({ ok: true, data: { enabled: true, objects, sources: ['events', 'gems', 'places', 'saved'], liveEnrichment: null, nextCursor: null } });
const LAYERS: ('events' | 'gems')[] = ['events', 'gems'];
const open = async (more = {}) => renderHook((props: object) => ({ map: useMapEntities({ enabledLayers: LAYERS, places: true, saved: true, city: 'Rome', lat: 41.9, lng: 12.5, ...props }), notice: useHiddenChoices().notice }), { initialProps: more });
const ids = (view: Awaited<ReturnType<typeof open>>) => view.result.current.map.objects.map((one) => one.id).sort();
const asked = () => read.mock.calls.at(-1)![0];

beforeEach(() => {
  setDiscoveryViewerFromSession('me'); _resetHiddenChoices();
  save.mockReset().mockResolvedValue({ ok: true });
  read.mockReset().mockResolvedValue(answer(bar, cafe, club, gem, saved));
  jest.spyOn(mapCache, 'read').mockResolvedValue(null);
  jest.spyOn(mapCache, 'write').mockResolvedValue(undefined as never);
});

it('the pins of that category go before anything is saved; a saved place stays; then the map is read again and stored', async () => {
  const view = await open();
  await waitFor(() => expect(ids(view)).toHaveLength(5));
  let sent!: (value: { ok: boolean }) => void;
  save.mockReturnValue(new Promise((resolve) => { sent = resolve; }));
  await act(async () => { void hideChoice('category', 'nightlife'); });
  expect(ids(view)).toEqual(['gem:g', 'place:cafe', 'saved:bar']);
  expect(view.result.current.map.entities.map((one) => one.id).sort()).toEqual(['gem:g', 'place:cafe', 'saved:bar']);
  expect(read).toHaveBeenCalledTimes(1); // not saved yet: the answer would still hold them
  read.mockResolvedValue(answer(cafe, gem, saved));
  await act(async () => { sent({ ok: true }); });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(ids(view)).toEqual(['gem:g', 'place:cafe', 'saved:bar']);
  expect((mapCache.write as jest.Mock).mock.calls.at(-1)![2].map((one: { id: string }) => one.id).sort()).toEqual(['gem:g', 'place:cafe']);
});

it('what the server still sends after the choice was saved is theirs', async () => {
  const view = await open();
  await waitFor(() => expect(ids(view)).toHaveLength(5));
  read.mockResolvedValue(answer(club, cafe));
  await act(async () => { await hideChoice('category', 'nightlife'); });
  await waitFor(() => expect(ids(view)).toEqual(['event:club', 'place:cafe']));
});

it('undo brings them back, and so does a choice that could not be saved', async () => {
  const view = await open();
  await waitFor(() => expect(ids(view)).toHaveLength(5));
  read.mockResolvedValue(answer(cafe, club, bar));
  await act(async () => { await hideChoice('topic', 'quiet'); });
  await waitFor(() => expect(ids(view)).not.toContain('gem:g'));
  read.mockResolvedValue(answer(cafe, club, bar, gem));
  await act(async () => { view.result.current.notice!.undo!(); });
  await waitFor(() => expect(ids(view)).toContain('gem:g'));
  expect(save.mock.calls.map(([patch]) => patch.list_changes)).toEqual([{ muted_hashtags: { add: ['quiet'] } }, { muted_hashtags: { remove: ['quiet'] } }]);
  save.mockResolvedValue({ ok: false });
  await act(async () => { await hideChoice('category', 'cafe'); });
  await waitFor(() => expect(ids(view)).toContain('place:cafe'));
});

it('a link, a search and a category that was switched on are sent along, until one of them is hidden', async () => {
  const view = await open({ askedCategories: ['nightlife'], askedIds: ['bar'] });
  await waitFor(() => expect(ids(view)).toHaveLength(5));
  expect(asked()).toMatchObject({ category: ['nightlife'], show: ['bar'] });
  read.mockResolvedValue(answer(cafe));
  await act(async () => { await hideChoice('category', 'nightlife'); });
  await waitFor(() => expect(asked()).toMatchObject({ category: undefined, show: undefined }));
  await waitFor(() => expect(ids(view)).toEqual(['place:cafe']));
});
