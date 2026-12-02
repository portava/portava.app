import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { useTagContentRefresh } from '../../hooks/useTagContentRefresh.ts';
import { RichText } from '../RichText.tsx';
import { readStoredTelegraphRecommendation } from '../../services/storedTelegraphRecommendation.ts';
import { getTagPermission, removeSelfTag, updateTagPermission } from '../../services/tagging.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { expireTagLists, tagMayDisplay, withoutCachedUserTags, setTagDisplayGrant, redactCachedMentions } from '../../services/tagDisplayPrivacy.ts';

// NOTE: no native Auth client or device credentials are used by this mounted renderer.
jest.mock('../../lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: true }));
// NOTE: only freshToken is exercised; the HTTP transport stays deterministic.
jest.mock('../../services/apiToken', () => ({ freshToken: jest.fn(async () => 'local-test') }));
// NOTE: replace the profile-fetching sheet so the test observes only preview visibility.
jest.mock('../TagPreviewSheet', () => ({ TagPreviewSheet: ({ visible, label }: { visible: boolean; label: string }) =>
  visible ? require('react').createElement(require('react-native').Text, {}, 'Preview ' + label) : null }));
// NOTE: the hook is mounted without a navigator; navigation and focus are simulated independently.
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: (cb: () => () => void) => require('react').useEffect(cb, [cb]),
}));

// NOTE: transport and reconnect are covered separately; these tests inject only authenticated display decisions.
jest.mock('../../services/tagDisplayWatch', () => ({
  retainTagDisplayWatch: () => () => {}, onTagDisplayRevision: () => () => {},
}));
const grant = 'a'.repeat(64);
const alice = { displayGrant: grant, type: 'user' as const, id: 'alice-id', tagRowId: 'row-one', matchToken: 'alice', startChar: 0, endChar: 6 };
const bob = { displayGrant: grant, type: 'user' as const, id: 'bob-id', tagRowId: 'row-two', matchToken: 'bob', startChar: 7, endChar: 11 };
const content = '@alice @bob';
let entry = [alice, bob];
const reply = (body: object, status = 200) => ({ ok: status === 200, status, json: async () => body }) as Response;
const transport = jest.fn();
const originalFetch = global.fetch;

function links() {
  return screen.queryAllByRole('link').map(node => node.props.children);
}

beforeEach(() => { entry = [{ ...alice }, { ...bob }]; transport.mockReset(); global.fetch = transport; setDiscoveryViewerFromSession('alice-id'); setTagDisplayGrant('alice-id', grant); });
afterEach(() => { setDiscoveryViewerFromSession(null); global.fetch = originalFetch; });

it('hides a mounted link and its open preview as soon as Nobody is selected, including newly mounted copies of the same payload', async () => {
  transport.mockResolvedValueOnce(reply({ tagPermission: 'anyone' }));
  await getTagPermission();
  const rendered = await render(<RichText content={content} tags={entry} />);
  expect(links()).toEqual(['@alice', '@bob']);
  await fireEvent(screen.getByText('@alice'), 'longPress');
  expect(screen.getByText('Preview @alice')).toBeTruthy();
  let finish!: (response: Response) => void;
  transport.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
  let write!: ReturnType<typeof updateTagPermission>;
  await act(() => { write = updateTagPermission('nobody'); });
  expect(links()).toEqual(['@bob']);
  expect(screen.queryByText('Preview @alice')).toBeNull();
  await act(async () => { finish(reply({ tagPermission: 'nobody' })); await write; });
  await rendered.rerender(<RichText key="back" content={content} tags={entry} />);
  expect(links()).toEqual(['@bob']);
});

it('withholds tags if the stored choice cannot be verified and reports a mismatched save', async () => {
  transport.mockResolvedValueOnce(reply({ tagPermission: 'anyone' }));
  await getTagPermission();
  await render(<RichText content={content} tags={entry} />);
  expect(links()).toEqual(['@alice', '@bob']);

  for (const unreadable of [reply({}), reply({ tagPermission: 'unexpected' }), reply({}, 503)]) {
    transport.mockResolvedValueOnce(unreadable);
    await act(async () => { expect((await getTagPermission()).ok).toBe(false); });
    expect(links()).toEqual(['@bob']);
  }
  transport.mockResolvedValueOnce(reply({ tagPermission: 'nobody' }));
  await act(async () => { expect((await updateTagPermission('anyone')).ok).toBe(false); });
  expect(links()).toEqual(['@bob']);
  transport.mockResolvedValueOnce(reply({ tagPermission: 'friends_only' }));
  await act(async () => { expect((await getTagPermission()).ok).toBe(true); });
  expect(links()).toEqual(['@alice', '@bob']);
});

it('keeps the newer write when a prior read returns late, preserves permanent removals, and fences account changes', async () => {
  transport.mockResolvedValueOnce(reply({ tagPermission: 'anyone' }));
  await getTagPermission();
  await render(<RichText content={content} tags={entry} />);
  let finish!: (response: Response) => void;
  transport.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
  const older = getTagPermission();
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
  transport.mockResolvedValueOnce(reply({ tagPermission: 'nobody' }));
  await act(async () => { await updateTagPermission('nobody'); finish(reply({ tagPermission: 'anyone' })); await older; });
  expect(links()).toEqual(['@bob']);
  transport.mockResolvedValueOnce(reply({ ok: true })).mockResolvedValueOnce(reply({ tagPermission: 'anyone' }));
  await act(async () => { await removeSelfTag('row-one'); await updateTagPermission('anyone'); });
  expect(links()).toEqual(['@bob']);
  await act(() => { setDiscoveryViewerFromSession('bob-id'); });
  expect(links()).toEqual([]);
});

it('withholds stale chips during a content refresh; the new response can restore only the remaining approved mention', async () => {
  setDiscoveryViewerFromSession('viewer'); setTagDisplayGrant('viewer', grant);
  const stale = entry.map(chip => ({ ...chip }));
  const rendered = await render(<RichText content={content} tags={stale} />);
  expect(links()).toEqual(['@alice', '@bob']);
  await act(() => { expireTagLists([stale]); });
  expect(links()).toEqual([]);
  await rendered.rerender(<RichText content={content} tags={[{ ...bob }]} />);
  expect(links()).toEqual(['@bob']);
  expect(withoutCachedUserTags(stale)).toEqual([]);
});

it('retires existing chips on background and uses the original content reader once when returning', async () => {
  const listeners: Array<(state: AppStateStatus) => void> = [];
  const events = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_name, listener) => {
    listeners.push(listener as (state: AppStateStatus) => void); return { remove() {} };
  }) as typeof AppState.addEventListener);
  const reload = jest.fn();
  try {
    const { unmount } = await renderHook(() => useTagContentRefresh([entry], reload));
    expect(tagMayDisplay(entry[1])).toBe(true);
    await act(() => { for (const listener of listeners) listener('background'); });
    expect(tagMayDisplay(entry[1])).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    await act(() => { for (const listener of listeners) listener('active'); });
    expect(reload).toHaveBeenCalledTimes(1);
    await unmount();
  } finally { events.mockRestore(); }
});

it('redacts only previously structured mentions when another session invalidates the grant and drops the open preview', async () => {
  setDiscoveryViewerFromSession('observer'); setTagDisplayGrant('observer', grant);
  await render(<RichText content="@alice @bob @ordinary #harbor" tags={entry} hashtagUsages={[{ slug: 'harbor', startChar: 22, endChar: 29 }]} />);
  await fireEvent(screen.getByText('@alice'), 'longPress');
  expect(screen.getByText('Preview @alice')).toBeTruthy();
  await act(() => { setTagDisplayGrant('observer', 'b'.repeat(64)); });
  expect(links()).toEqual([]);
  expect(screen.queryByText('@alice')).toBeNull();
  expect(screen.queryByText('Preview @alice')).toBeNull();
  expect(screen.getAllByText('[mention]')).toHaveLength(2);
  expect(screen.getByText(/@ordinary/)).toBeTruthy();
  expect(screen.getByText('#harbor')).toBeTruthy();
  expect(redactCachedMentions('@alice @bob @ordinary', entry)).toBe('•••••• •••• @ordinary');
});

it('renders and shares the same scrubbed legacy recommendation without trusting its embedded grant', () => {
  const raw = JSON.stringify({ title: 'Walk', reason: '@alice at #dock with mail@example.com', tagSpans: [alice],
    hashtagSpans: [{ slug:'dock', startChar:10, endChar:15 }], originalReason: '@alice' });
  const publicCard = readStoredTelegraphRecommendation(raw)!;
  expect(publicCard.reason).toBe('•••••• at #dock with mail@example.com');
  expect(publicCard.hashtagSpans?.[0].slug).toBe('dock');
  expect(JSON.stringify(publicCard)).not.toContain('alice');
  expect(publicCard.tagSpans).toBeUndefined();
  expect(readStoredTelegraphRecommendation('{ malformed @alice')).toBeNull();
});
