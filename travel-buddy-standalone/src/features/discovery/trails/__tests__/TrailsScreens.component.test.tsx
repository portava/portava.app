/**
 * Discovery Trails, user-facing (owner decision 2026-10-04): browse, open,
 * follow, report, start. SHOWN RED FIRST: none of these components existed at
 * `2e46835263`. Each case asserts what the person SEES for each server answer —
 * in particular that a failure is never drawn as "no Trails" / "not following".
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { TrailsBrowser } from '../TrailsBrowser.tsx';
import { TrailDetailView } from '../TrailDetailView.tsx';
import { TrailCreateForm } from '../TrailCreateForm.tsx';

// The library's own stand-in, with every other export kept.
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));

const T = { id: 't1', slug: 's', title: 'Bangkok After Dark', description: 'Night markets and rooftops', destination: 'bangkok', parentTrailId: null, lifecycle: 'active', createdAt: '2026-09-01T00:00:00Z' };
const ok = <D,>(data: D) => ({ state: 'ok' as const, data });
const noneMine = jest.fn().mockResolvedValue({ state: 'ok', data: [] });
const placeName = jest.fn().mockResolvedValue({ state: 'ok', data: { name: 'Talad Rot Fai', category: 'market' } });

describe('TrailsBrowser', () => {
  it('lists Trails and opens one; a failed read is said with Retry, never "no Trails"', async () => {
    const load = jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'HTTP 503' }).mockResolvedValue(ok([T]));
    const onOpen = jest.fn();
    await render(<TrailsBrowser initialDestination="Bangkok" onOpen={onOpen} onCreate={jest.fn()} load={load} loadMine={noneMine} />);
    await waitFor(() => screen.getByTestId('trails-unavailable'));
    expect(screen.queryByTestId('trails-empty')).toBeNull();
    expect(load).toHaveBeenCalledWith({ q: '', destination: 'Bangkok', limit: 50 });
    await fireEvent.press(screen.getByTestId('trails-retry'));
    await waitFor(() => screen.getByTestId('trail-row-t1'));
    await fireEvent.press(screen.getByTestId('trail-row-t1'));
    expect(onOpen).toHaveBeenCalledWith('t1');
  });

  it('switched off says so; an empty answer offers to start one', async () => {
    await render(<TrailsBrowser onOpen={jest.fn()} onCreate={jest.fn()} load={jest.fn().mockResolvedValue({ state: 'off' })} loadMine={noneMine} />);
    await waitFor(() => screen.getByTestId('trails-off'));
    const onCreate = jest.fn();
    await render(<TrailsBrowser initialDestination="Kyoto" onOpen={jest.fn()} onCreate={onCreate} load={jest.fn().mockResolvedValue(ok([]))} loadMine={noneMine} />);
    await waitFor(() => screen.getByTestId('trails-empty'));
    await fireEvent.press(screen.getByTestId('trails-create'));
    expect(onCreate).toHaveBeenCalledWith('Kyoto');
  });
});

describe('Trail review (lead ruling D-66)', () => {
  const PENDING = { ...T, id: 'tp', title: 'My Tiles Walk', lifecycle: 'proposed', review: { state: 'pending', reason: null } };
  const REJECTED = { ...T, id: 'tr', title: 'My Old Walk', review: { state: 'rejected', reason: 'Duplicates an existing Trail' } };

  it('the browser shows the person their own Trails under review, with the reason a rejection gave', async () => {
    const onOpen = jest.fn();
    await render(<TrailsBrowser onOpen={onOpen} onCreate={jest.fn()} load={jest.fn().mockResolvedValue(ok([T]))}
      loadMine={jest.fn().mockResolvedValue(ok([PENDING, REJECTED, { ...T, review: { state: 'approved', reason: null } }]))} />);
    await waitFor(() => screen.getByTestId('trails-mine-review'));
    expect(screen.getByText('Waiting for review. Only you can see this Trail until it is approved.')).toBeTruthy();
    expect(screen.getByText('Not approved: Duplicates an existing Trail. Only you can see this Trail.')).toBeTruthy();
    expect(screen.queryByTestId('trail-mine-t1')).toBeNull();
    await fireEvent.press(screen.getByTestId('trail-mine-tp'));
    expect(onOpen).toHaveBeenCalledWith('tp');
  });

  it('a failed read of the person\'s own Trails is said — never an empty "nothing under review"', async () => {
    await render(<TrailsBrowser onOpen={jest.fn()} onCreate={jest.fn()} load={jest.fn().mockResolvedValue(ok([T]))}
      loadMine={jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'HTTP 503' })} />);
    await waitFor(() => screen.getByTestId('trails-mine-unavailable'));
    expect(screen.queryByTestId('trails-mine-review')).toBeNull();
  });

  it('a pending Trail\'s page says it is waiting for review and offers no Follow, Report or related Trails', async () => {
    await render(<TrailDetailView trailId="tp" onNavigate={jest.fn()}
      loadTrail={jest.fn().mockResolvedValue(ok({ trail: PENDING, status: null, memberCount: 0 }))}
      loadModules={jest.fn().mockResolvedValue(ok([]))}
      loadRelated={jest.fn().mockResolvedValue(ok([{ trail: T, edgeType: 'related', direction: 'out' }]))}
      loadFollow={jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'HTTP 404' })}
      follow={jest.fn()} report={jest.fn()} loadPlaceName={placeName} />);
    await waitFor(() => screen.getByTestId('trail-review-pending'));
    expect(screen.queryByTestId('trail-follow')).toBeNull();
    expect(screen.queryByTestId('trail-follow-unknown')).toBeNull();
    expect(screen.queryByTestId('trail-report-open')).toBeNull();
    expect(screen.queryByTestId('trail-related')).toBeNull();
  });

  it('a rejected Trail\'s page shows the reason', async () => {
    await render(<TrailDetailView trailId="tr" onNavigate={jest.fn()}
      loadTrail={jest.fn().mockResolvedValue(ok({ trail: REJECTED, status: null, memberCount: 0 }))}
      loadModules={jest.fn().mockResolvedValue(ok([]))} loadRelated={jest.fn().mockResolvedValue(ok([]))}
      loadFollow={jest.fn().mockResolvedValue(ok(false))} follow={jest.fn()} report={jest.fn()} loadPlaceName={placeName} />);
    await waitFor(() => screen.getByTestId('trail-review-rejected'));
    expect(screen.getByText('Not approved: Duplicates an existing Trail. Only you can see this Trail.')).toBeTruthy();
    expect(screen.queryByTestId('trail-follow')).toBeNull();
  });
});

describe('TrailDetailView', () => {
  const deps = (over: Record<string, unknown> = {}) => ({
    loadTrail: jest.fn().mockResolvedValue(ok({ trail: T, status: 'healthy', memberCount: 2 })),
    loadModules: jest.fn().mockResolvedValue(ok([
      { key: 'trending_now', objective: 'momentum', horizonMs: null, items: [{ id: 'c1', sourceType: 'place', sourceId: 'p1' }, { id: 'c2', sourceType: 'itinerary', sourceId: 'i1' }], moreFromThisPlace: {}, explorationSlots: null },
    ])),
    loadRelated: jest.fn().mockResolvedValue(ok([])),
    loadFollow: jest.fn().mockResolvedValue(ok(false)),
    follow: jest.fn().mockResolvedValue({ state: 'done', status: 200, data: { following: true } }),
    report: jest.fn().mockResolvedValue({ state: 'done', status: 202, data: { reported: true } }),
    loadPlaceName: placeName,
    loadItemTitle: jest.fn(async (kind: string) => (kind === 'post' ? 'Noodles at midnight' : null)),
    ...over,
  });

  it('shows the Trail, its modules with resolved place names, and links only what the app can open', async () => {
    const onNavigate = jest.fn();
    await render(<TrailDetailView trailId="t1" onNavigate={onNavigate} {...deps()} />);
    await waitFor(() => screen.getByTestId('trail-detail'));
    await waitFor(() => screen.getByText('Talad Rot Fai'));
    expect(screen.getByText('Trending now')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('trail-item-c1'));
    expect(onNavigate).toHaveBeenCalledWith('/place/p1');
    expect(screen.getByText('Not viewable in the app')).toBeTruthy();
  });

  it('names a post by its first line, and says "Post" only when it cannot be read', async () => {
    const items = [{ id: 'x1', sourceType: 'post', sourceId: 'a' }, { id: 'x2', sourceType: 'event', sourceId: 'b' }];
    const onNavigate = jest.fn();
    await render(<TrailDetailView trailId="t1" onNavigate={onNavigate} {...deps({
      loadModules: jest.fn().mockResolvedValue(ok([{ key: 'just_arrived', objective: 'recency', horizonMs: null, items, moreFromThisPlace: {}, explorationSlots: [] }])),
    })} />);
    await waitFor(() => screen.getByText('Noodles at midnight'));
    expect(screen.getByText('Event')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('trail-item-x1'));
    expect(onNavigate).toHaveBeenCalledWith('/post/a');
  });

  it('Follow shows the server\'s state, flips only on its answer, and an unreadable state is said — never "Follow"', async () => {
    const d = deps();
    await render(<TrailDetailView trailId="t1" onNavigate={jest.fn()} {...d} />);
    await waitFor(() => screen.getByTestId('trail-follow'));
    expect(screen.getByText('Follow')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('trail-follow'));
    await waitFor(() => screen.getByText('Following'));
    expect(d.follow).toHaveBeenCalledWith('t1', true);

    await render(<TrailDetailView trailId="t1" onNavigate={jest.fn()} {...deps({ loadFollow: jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'HTTP 500' }) })} />);
    await waitFor(() => screen.getByTestId('trail-follow-unknown'));
    expect(screen.queryByTestId('trail-follow')).toBeNull();
  });

  it('a refused follow stays as it was and says why', async () => {
    await render(<TrailDetailView trailId="t1" onNavigate={jest.fn()} {...deps({ follow: jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'network error' }) })} />);
    await waitFor(() => screen.getByTestId('trail-follow'));
    await fireEvent.press(screen.getByTestId('trail-follow'));
    await waitFor(() => screen.getByTestId('trail-follow-error'));
    expect(screen.getByText('Follow')).toBeTruthy();
  });

  it('a report is "sent" only when the server accepted it', async () => {
    const report = jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'network error' }).mockResolvedValue({ state: 'done', status: 202, data: { reported: true } });
    await render(<TrailDetailView trailId="t1" onNavigate={jest.fn()} {...deps({ report })} />);
    await waitFor(() => screen.getByTestId('trail-report-open'));
    await fireEvent.press(screen.getByTestId('trail-report-open'));
    await fireEvent.press(screen.getByTestId('trail-report-stale'));
    await waitFor(() => screen.getByTestId('trail-report-error'));
    expect(screen.queryByTestId('trail-report-sent')).toBeNull();
    await fireEvent.press(screen.getByTestId('trail-report-stale'));
    await waitFor(() => screen.getByTestId('trail-report-sent'));
    expect(report).toHaveBeenLastCalledWith('t1', 'stale');
  });

  it('unreadable modules are said — never "nothing has been added"', async () => {
    await render(<TrailDetailView trailId="t1" onNavigate={jest.fn()} {...deps({ loadModules: jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'HTTP 503' }) })} />);
    await waitFor(() => screen.getByTestId('trail-modules-unavailable'));
    expect(screen.queryByTestId('trail-modules-empty')).toBeNull();
  });
});

describe('TrailCreateForm', () => {
  it('a §5 refusal names its check and offers to start under the suggested parent', async () => {
    const propose = jest.fn()
      .mockResolvedValueOnce({ state: 'canonicalization_refused', checks: [{ check: 'semantic_overlap', conflictsWith: 't9' }], suggestedParentTrailId: 't9' })
      .mockResolvedValue({ state: 'created', trail: { ...T, id: 't2', parentTrailId: 't9' } });
    const onCreated = jest.fn();
    await render(<TrailCreateForm initialDestination="Bangkok" onCreated={onCreated} propose={propose} />);
    await fireEvent.changeText(screen.getByTestId('trail-create-title'), 'Bangkok nightlife');
    await fireEvent.press(screen.getByTestId('trail-create-submit'));
    await waitFor(() => screen.getByTestId('trail-create-refused'));
    expect(screen.getByText('This overlaps an existing Trail.')).toBeTruthy();
    expect(onCreated).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('trail-create-as-child'));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(propose.mock.calls[1][0].parentTrailId).toBe('t9');
  });

  it('nothing is sent for a too-short name; a failed start is said and nothing is "created"', async () => {
    const propose = jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'HTTP 503' });
    const onCreated = jest.fn();
    await render(<TrailCreateForm onCreated={onCreated} propose={propose} />);
    await fireEvent.changeText(screen.getByTestId('trail-create-title'), 'x');
    await fireEvent.press(screen.getByTestId('trail-create-submit'));
    expect(propose).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByTestId('trail-create-title'), 'Kyoto Hidden Temples');
    await fireEvent.press(screen.getByTestId('trail-create-submit'));
    await waitFor(() => screen.getByTestId('trail-create-error'));
    expect(onCreated).not.toHaveBeenCalled();
  });
});

// NOTE: intentionally exhaustive — "Start a Trail" is offered only while `trail_creation_enabled` is on (it is off in
// production); the browser cases here offer it, so the flag is on. The gate itself: TrailsBrowser.creationGate.
jest.mock('../../../../context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: (k: string) => k === 'trail_creation_enabled', loading: false }),
}));
