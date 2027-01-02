/** The full map opens on the world without a place. A place that comes later is where it goes, once. */
import { renderHook } from '@testing-library/react-native';
import { useMapToLatePlace } from '../useMapToLatePlace.ts';

const easeTo = jest.fn();
const camera = { current: { easeTo } } as unknown as Parameters<typeof useMapToLatePlace>[0];
const world = { worldView: true, place: null, zoom: 12, moved: false };
const place = { lat: 13.75, lng: 100.5 };
type Now = Parameters<typeof useMapToLatePlace>[1];
const open = (initialProps: Now) => renderHook((now: Now) => useMapToLatePlace(camera, now), { initialProps });
beforeEach(() => easeTo.mockClear());

it('goes to the place once it is known, and not again for the next position', async () => {
  const { rerender } = await open(world);
  expect(easeTo).not.toHaveBeenCalled();
  await rerender({ ...world, worldView: false, place });
  expect(easeTo).toHaveBeenCalledWith({ center: [100.5, 13.75], zoom: 12, duration: 600 });
  await rerender({ ...world, worldView: false, place: { lat: 13.76, lng: 100.5 } });
  expect(easeTo).toHaveBeenCalledTimes(1);
});

it('leaves the map to somebody who has moved it meanwhile', async () => {
  const { rerender } = await open(world);
  await rerender({ ...world, moved: true });
  await rerender({ worldView: false, place, zoom: 12, moved: true });
  await rerender({ worldView: false, place: { lat: 1, lng: 2 }, zoom: 12, moved: false });
  expect(easeTo).not.toHaveBeenCalled();
});

it('waits while a chosen city is looked up, and goes only when that one took the map nowhere', async () => {
  const waiting = { worldView: false, place, zoom: 12, moved: false, waits: true };
  const failed = await open(world);
  await failed.rerender(waiting);
  expect(easeTo).not.toHaveBeenCalled();
  await failed.rerender({ ...waiting, waits: false });
  expect(easeTo).toHaveBeenCalledTimes(1);
  const found = await open(world);
  await found.rerender(waiting);
  await found.rerender({ ...waiting, waits: false, moved: true });
  expect(easeTo).toHaveBeenCalledTimes(1);
});

it('does nothing on a map that opened at a place: that is where its camera starts', async () => {
  const { rerender } = await open({ worldView: false, place, zoom: 12, moved: false });
  await rerender({ worldView: false, place: { lat: 1, lng: 2 }, zoom: 12, moved: false });
  expect(easeTo).not.toHaveBeenCalled();
});
