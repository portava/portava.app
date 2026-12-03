import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { TrailDetailView } from '../TrailDetailView.tsx';
import { setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';
import { TrailsBrowser } from '../TrailsBrowser.tsx';

const trail = (id: string) => ({ id, title: `Trail ${id}`, slug: id, description: null, destination: null, parentTrailId: null, lifecycle: 'active', createdAt: '' });
const ok = <T,>(data: T) => ({ state: 'ok' as const, data });
function pending<T>() { let resolve!: (answer: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
const detail = (id: string) => ok({ trail: trail(id), status: null, memberCount: 0 });
const recheckPosts = async (id: string, ids: string[]) => ok({
  trail: trail(id), members: ids.map(item => ({ id: item, sourceType: 'post', sourceId: item })), relatedIds: [],
});
const deps = () => ({ recheck: recheckPosts, loadTrail: jest.fn().mockResolvedValue(detail('a')), loadModules: jest.fn().mockResolvedValue(ok([])), loadRelated: jest.fn().mockResolvedValue(ok([])), loadFollow: jest.fn().mockResolvedValue(ok(false)), follow: jest.fn(), report: jest.fn(), loadPlaceName: jest.fn(), onNavigate: jest.fn() });

it('shows Trail identity before slow sections finish and exposes section loading', async () => {
  const modules = pending<any>(); const related = pending<any>(); const follow = pending<any>();
  await render(<TrailDetailView trailId="a" {...deps()} loadModules={() => modules.promise} loadRelated={() => related.promise} loadFollow={() => follow.promise} />);
  await waitFor(() => screen.getByText('Trail a'));
  expect(screen.getByTestId('trail-modules-loading')).toBeTruthy();
  await act(async () => { modules.resolve(ok([])); related.resolve(ok([])); follow.resolve(ok(false)); });
  await waitFor(() => screen.getByTestId('trail-modules-empty'));
});

it('never lets an old Trail response replace the Trail opened next', async () => {
  const old = pending<any>(); const d = deps();
  d.loadTrail.mockImplementation((id: string) => id === 'a' ? old.promise : Promise.resolve(detail(id)));
  const view = await render(<TrailDetailView trailId="a" {...d} />);
  await view.rerender(<TrailDetailView trailId="b" {...d} />);
  await waitFor(() => screen.getByText('Trail b'));
  await act(async () => { old.resolve(detail('a')); });
  expect(screen.queryByText('Trail a')).toBeNull();
  expect(screen.getByText('Trail b')).toBeTruthy();
});

it('a rejected section read leaves identity visible and can be retried', async () => {
  const d = deps(); d.loadModules.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(ok([]));
  d.loadRelated.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(ok([]));
  await render(<TrailDetailView trailId="a" {...d} />);
  await waitFor(() => screen.getByTestId('trail-modules-retry'));
  expect(screen.getByText('Trail a')).toBeTruthy();
  expect(screen.getByTestId('trail-related-unavailable')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('trail-modules-retry'));
  await waitFor(() => screen.getByTestId('trail-modules-empty'));
});

it('a failed follow clears busy state and allows another attempt', async () => {
  const d = deps(); d.follow.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ state: 'done', status: 200, data: { following: true } });
  await render(<TrailDetailView trailId="a" {...d} />);
  await waitFor(() => screen.getByTestId('trail-follow'));
  await fireEvent.press(screen.getByTestId('trail-follow'));
  await waitFor(() => screen.getByTestId('trail-follow-error'));
  await fireEvent.press(screen.getByTestId('trail-follow'));
  await waitFor(() => screen.getByText('Following'));
});

it('a late Trail search cannot overwrite a newer search', async () => {
  const old = pending<any>(); const load = jest.fn().mockReturnValueOnce(old.promise).mockResolvedValue(ok([trail('b')]));
  await render(<TrailsBrowser onOpen={jest.fn()} onCreate={jest.fn()} load={load} loadMine={jest.fn().mockResolvedValue(ok([]))} />);
  await fireEvent.changeText(screen.getByTestId('trails-search'), 'new');
  await fireEvent.press(screen.getByTestId('trails-search-go'));
  await waitFor(() => screen.getByTestId('trail-row-b'));
  await act(async () => { old.resolve(ok([trail('a')])); });
  expect(screen.queryByTestId('trail-row-a')).toBeNull();
});

it('pages Trail content without duplicates, keeps loaded items on failure, and retries the same cursor', async () => {
  const item = (id: string) => ({ id, sourceType: 'post', sourceId: id });
  const loadMore = jest.fn().mockResolvedValueOnce(ok({ lists: [{ key: 'more', byPlace: {}, unplaced: [item('first'), item('second')] }], next: 'page-2' }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(ok({ lists: [{ key: 'more', byPlace: { place: [item('second'), item('third')] }, unplaced: [] }], next: null }));
  const onNavigate = jest.fn();
  await render(<TrailDetailView trailId="a" {...deps()} onNavigate={onNavigate} loadMore={loadMore}
    loadModules={jest.fn().mockResolvedValue(ok([{ key: 'local_picks', items: [item('first')] }]))} />);
  await waitFor(() => screen.getByTestId('trail-more'));
  await fireEvent.press(screen.getByTestId('trail-more'));
  await waitFor(() => screen.getByTestId('trail-more-content'));
  expect(screen.getAllByTestId('trail-item-first')).toHaveLength(1);
  await fireEvent.press(screen.getByTestId('trail-more'));
  await waitFor(() => screen.getByTestId('trail-more-error'));
  expect(screen.getByTestId('trail-item-second')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('trail-more'));
  await waitFor(() => expect(screen.queryByTestId('trail-more')).toBeNull());
  expect(loadMore.mock.calls).toEqual([['a', null], ['a', 'page-2'], ['a', 'page-2']]);
  expect(screen.getAllByTestId('trail-item-second')).toHaveLength(1);
  await fireEvent.press(screen.getByTestId('trail-item-third'));
  expect(onNavigate).toHaveBeenCalledWith('/post/third');
});

it('does not put a late More response into a different Trail', async () => {
  const old = pending<any>(); const d = deps();
  d.loadTrail.mockImplementation((id: string) => Promise.resolve(detail(id)));
  const view = await render(<TrailDetailView trailId="a" {...d} loadMore={() => old.promise} />);
  await waitFor(() => screen.getByTestId('trail-more'));
  await fireEvent.press(screen.getByTestId('trail-more'));
  await view.rerender(<TrailDetailView trailId="b" {...d} loadMore={() => old.promise} />);
  await waitFor(() => screen.getByText('Trail b'));
  await act(async () => { old.resolve(ok({ lists: [{ key: 'more', byPlace: {}, unplaced: [{ id: 'old', sourceType: 'post', sourceId: 'old' }] }], next: null })); });
  expect(screen.queryByTestId('trail-item-old')).toBeNull();
});

it('hides withdrawn module and More links while retaining the draft, eligible neighbor and next cursor', async () => {
  jest.useFakeTimers();
  try {
    const item = (id: string) => ({ id, sourceId: id, sourceType: 'post' });
    const allowed = new Set(['module','older','neighbor','next']);
    let unavailable = false;
    const d = deps(), onNavigate = jest.fn();
    d.loadModules.mockResolvedValue(ok([{ key: 'local_picks', items: [item('module'), item('neighbor')] }]));
    const more = jest.fn().mockResolvedValueOnce(ok({ lists: [{ key: 'more', byPlace: {}, unplaced: [item('older')] }], next: 'continue' }))
      .mockResolvedValueOnce(ok({ lists: [{ key: 'more', byPlace: {}, unplaced: [item('next')] }], next: null }));
    const check = jest.fn(async (id: string, ids: string[]) => unavailable
      ? { state: 'unavailable' as const, detail: 'old API' }
      : ok({ trail: trail(id), members: ids.filter(member => allowed.has(member)).map(item), relatedIds: [] }));
    const props = { ...d, trailId: 'a', onNavigate, recheck: check, loadMore: more };
    const view = await render(<TrailDetailView {...props} visible />);
    await fireEvent.press(screen.getByTestId('trail-more'));
    expect(screen.getByTestId('trail-item-older')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('trail-contribute'));
    await fireEvent.changeText(screen.getByTestId('trail-contribution-link'), 'https://rumazi.com/post/draft');
    const staleRow = screen.getByTestId('trail-item-module');
    allowed.delete('module'); allowed.delete('older');
    await fireEvent.press(staleRow);
    expect(onNavigate).not.toHaveBeenCalled();
    await act(async () => { await jest.advanceTimersByTimeAsync(20_000); });
    expect(screen.queryByTestId('trail-item-module')).toBeNull();
    expect(screen.queryByTestId('trail-item-older')).toBeNull();
    expect(screen.getByTestId('trail-item-neighbor')).toBeTruthy();
    expect(screen.getByTestId('trail-contribution-link').props.value).toBe('https://rumazi.com/post/draft');

    await view.rerender(<TrailDetailView {...props} visible={false} />);
    expect(screen.queryByTestId('trail-item-neighbor')).toBeNull();
    unavailable = true;
    await view.rerender(<TrailDetailView {...props} visible />);
    expect(screen.queryByTestId('trail-item-neighbor')).toBeNull();
    expect(screen.getByTestId('trail-visibility-retry')).toBeTruthy();
    unavailable = false;
    await fireEvent.press(screen.getByTestId('trail-visibility-retry'));
    await fireEvent.press(screen.getByTestId('trail-more'));
    expect(more.mock.calls).toEqual([['a', null], ['a', 'continue']]);
    expect(screen.getByTestId('trail-item-next')).toBeTruthy();
    expect(screen.getByTestId('trail-contribution-link').props.value).toBe('https://rumazi.com/post/draft');
    expect(d.loadModules).toHaveBeenCalledTimes(1);
    await view.unmount();
  } finally { jest.useRealTimers(); }
});

it('rejects repointed membership IDs and an old account’s pending navigation', async () => {

  setDiscoveryViewerFromSession('first');
  const d = deps();
  const item = { id: 'same', sourceId: 'old-post', sourceType: 'post' };
  d.loadModules.mockResolvedValue(ok([{ key: 'local_picks', items: [item] }]));
  const replacement = { ...item, sourceId: 'another-post' };
  const allowed = () => ok({ trail: trail('a'), members: [item], relatedIds: [] });
  const check = jest.fn().mockResolvedValue(allowed());
  const onNavigate = jest.fn();
  const props = { ...d, trailId: 'a', onNavigate, recheck: check };
  const view = await render(<TrailDetailView key="first:a" {...props} visible />);
  const row = await screen.findByTestId('trail-item-same');
  check.mockResolvedValue(ok({ trail: trail('a'), members: [replacement], relatedIds: [] }));
  await fireEvent.press(row);
  await waitFor(() => expect(screen.queryByTestId('trail-item-same')).toBeNull());
  expect(onNavigate).not.toHaveBeenCalled();

  check.mockResolvedValue(allowed());
  await view.rerender(<TrailDetailView key="second:a" {...props} visible />);
  const old = pending<ReturnType<typeof allowed>>();
  check.mockReturnValueOnce(old.promise);
  await fireEvent.press(await screen.findByTestId('trail-item-same'));
  await act(async () => setDiscoveryViewerFromSession('third'));
  check.mockResolvedValue(ok({ trail: trail('a'), members: [], relatedIds: [] }));
  await view.rerender(<TrailDetailView key="third:a" {...props} visible />);
  await act(async () => old.resolve(allowed()));
  expect(onNavigate).not.toHaveBeenCalled();
  expect(screen.queryByTestId('trail-item-same')).toBeNull();
  await view.unmount();
  setDiscoveryViewerFromSession(null);
});

it('uses names returned by the current visibility check and keeps generic place labels when names are off', async () => {
  const d = deps();
  const items = ['named', 'off', 'legacy'].map(id => ({ id, sourceType: 'place', sourceId: id }));
  d.loadModules.mockResolvedValue(ok([{ key: 'local_picks', items }]));
  const read = async () => ok({ trail: trail('a'), members: [
    { ...items[0]!, placeName: 'Willow Harbor' }, { ...items[1]!, placeName: null }, items[2]!,
  ], relatedIds: [] });
  d.loadPlaceName.mockResolvedValue(ok({ name: 'Legacy harbor', category: null }));
  await render(<TrailDetailView {...d} trailId="a" recheck={read} />);
  await waitFor(() => expect(screen.getByText('Willow Harbor')).toBeTruthy());
  expect(screen.getByText('Place')).toBeTruthy();
  await waitFor(() => expect(screen.getByText('Legacy harbor')).toBeTruthy());
  expect(d.loadPlaceName.mock.calls).toEqual([['legacy']]);
});

it('opens the first newly approved relationship and rechecks its direction before navigating', async () => {
  const d = deps();
  const target = { ...trail('b'), title: 'Willow Harbor', review: { state: 'approved', reason: null } };
  let edges: { trail: typeof target; edgeType: string; direction: string }[] = [];
  const check = async () => ok({ trail: trail('a'), members: [], relatedIds: edges.map(edge => edge.trail.id), related: edges });
  const props = { ...d, trailId: 'a', recheck: check };
  const view = await render(<TrailDetailView {...props} visible />);
  await screen.findByText('Trail a');
  expect(screen.queryByTestId('trail-related-b')).toBeNull();
  edges = [{ trail: target, edgeType: 'related', direction: 'out' }];
  await view.rerender(<TrailDetailView {...props} visible={false} />);
  await view.rerender(<TrailDetailView {...props} visible />);
  await screen.findByText('Willow Harbor');
  const stale = screen.getByTestId('trail-related-b');
  edges = [{ trail: { ...target, title: 'Willow Beach' }, edgeType: 'related', direction: 'in' }];
  await fireEvent.press(stale);
  await screen.findByText('Willow Beach');
  expect(d.onNavigate).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('trail-related-b'));
  await waitFor(() => expect(d.onNavigate).toHaveBeenCalledWith('/trails/b'));
  await view.unmount();
});
