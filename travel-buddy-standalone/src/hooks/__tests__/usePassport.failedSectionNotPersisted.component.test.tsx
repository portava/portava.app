/**
 * A failed Memories read must not be WRITTEN DOWN as "you have no Memories".
 *
 * Highlights/Memories Development Architecture Spec v1 §28.11 ("never swallow
 * projection/schema failures into plausible-looking empty history without
 * structured error state").
 *
 * THE DEFECT THIS GUARDS, and why it is the worst instance of its class in
 * this client. `usePassport` fetches five sections in parallel and did:
 *
 *     setMemories(memRes.ok ? memRes.data : []);
 *     ...
 *     savePassportSnapshot({ ..., memories: memRes.ok ? memRes.data : [] });
 *
 * The first line turns a failed read into an empty life on screen. The second
 * line PERSISTS it: the snapshot is an AsyncStorage stale-while-revalidate
 * cache with a one-hour TTL, and it is applied on the next open before any
 * network call. So one failed request erased the owner's own Memories from
 * their own Passport, and kept them erased across app launches for an hour —
 * from a lookup that never happened.
 *
 * The snapshot is only written when the PROFILE read succeeded, which is what
 * made this survivable long enough to ship: the section reads fail
 * independently of the profile read, and nothing downstream could tell an
 * empty section from an unread one.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';

let mockPassportUser = 'owner-1';
const mockGetMyProfile = jest.fn();
const mockGetMyPassportPostcards = jest.fn();
const mockGetMyPassportStamps = jest.fn();
const mockGetMyPassportMemories = jest.fn();
const mockGetMyPassportSuggestions = jest.fn();
const mockSaveSnapshot = jest.fn();

jest.mock('../../lib/supabase.ts', () => ({
  ...jest.requireActual('../../lib/supabase.ts'),
  isSupabaseConfigured: true,
}));

// NOTE: intentionally exhaustive — SessionContext reaches supabase auth on
// import and this suite needs only the owner id the snapshot key is built from.
jest.mock('../../context/SessionContext.tsx', () => ({
  useSession: () => ({ userId: mockPassportUser }),
}));

jest.mock('../../services/profile.ts', () => ({
  ...jest.requireActual('../../services/profile.ts'),
  getMyProfile: (...a: unknown[]) => mockGetMyProfile(...a),
  getMyPassportPostcards: (...a: unknown[]) => mockGetMyPassportPostcards(...a),
}));

jest.mock('../../services/passportStamps.ts', () => ({
  ...jest.requireActual('../../services/passportStamps.ts'),
  getMyPassportStamps: (...a: unknown[]) => mockGetMyPassportStamps(...a),
  getMyPassportMemories: (...a: unknown[]) => mockGetMyPassportMemories(...a),
  getMyPassportSuggestions: (...a: unknown[]) => mockGetMyPassportSuggestions(...a),
}));

jest.mock('../useSnapshotCache.ts', () => ({
  ...jest.requireActual('../useSnapshotCache.ts'),
  useSnapshotCache: () => ({
    snapshot: null,
    isStale: false,
    save: (data: unknown) => mockSaveSnapshot(data),
    clear: jest.fn(),
  }),
}));

import { usePassport } from '../usePassport.ts';

const PROFILE = { id: 'owner-1', handle: 'owner', name: 'Owner' };

const MEMORY = {
  id: 'mem-1',
  title: 'The night in Osaka',
  description: null,
  city: 'Osaka',
  country: 'Japan',
  photoUrl: null,
  createdAt: '2024-05-01T00:00:00.000Z',
  earnedAt: '2024-05-01T00:00:00.000Z',
};

function Probe({ onState }: { onState: (s: ReturnType<typeof usePassport>) => void }) {
  const state = usePassport();
  onState(state);
  return <Text>{String(state.memories.length)}</Text>;
}

async function mountPassport(): Promise<ReturnType<typeof usePassport>> {
  let last!: ReturnType<typeof usePassport>;
  let tree: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = TestRenderer.create(<Probe onState={(s) => { last = s; }} />);
  });
  await act(async () => {
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  });
  act(() => { tree?.unmount(); });
  return last;
}

describe('usePassport — an unread section is never written down as an empty one', () => {
  beforeEach(() => {
    mockPassportUser = 'owner-1';
    mockSaveSnapshot.mockReset();
    mockGetMyProfile.mockReset().mockResolvedValue({ ok: true, data: PROFILE });
    mockGetMyPassportPostcards.mockReset().mockResolvedValue({ ok: true, data: [] });
    mockGetMyPassportStamps.mockReset().mockResolvedValue({ ok: true, data: [], total: 0 });
    mockGetMyPassportMemories.mockReset().mockResolvedValue({ ok: true, data: [MEMORY] });
    mockGetMyPassportSuggestions.mockReset().mockResolvedValue({ ok: true, data: [] });
  });


  it('shared stamp page retires the first account’s request before a new owner appends', async () => {
    const page = (id: string) => ({ ok: true, data: [{ id, stampType: 'city', city: id }], total: 2 });
    let finish!: (v: unknown) => void;
    mockGetMyPassportStamps.mockResolvedValueOnce(page('old'))
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(page('current'))
      .mockResolvedValueOnce(page('second'));
    let state!: ReturnType<typeof usePassport>;
    let tree!: TestRenderer.ReactTestRenderer;
    const probe = () => <Probe onState={s => { state = s; }} />;
    await act(async () => { tree = TestRenderer.create(probe()); });
    try {
      await act(async () => { state.loadMoreStamps(); });
      mockPassportUser = 'owner-2';
      mockGetMyProfile.mockResolvedValueOnce({ ok: true, data: { ...PROFILE, id: mockPassportUser } });
      await act(async () => { tree.update(probe()); });
      await act(async () => { finish(page('late')); });
      expect(state.stampsNew.map(s => s.id)).toEqual(['current']);
      await act(async () => { state.loadMoreStamps(); });
      expect(state.stamps.map(s => s.id)).toEqual(['current', 'second']);
    } finally { await act(async () => { tree.unmount(); }); }
  });

  it('shared stamp page distinguishes a failed first read from an empty page and permits retry', async () => {
    mockGetMyPassportStamps.mockRejectedValueOnce(new Error('Offline'));
    let state!: ReturnType<typeof usePassport>;
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(<Probe onState={s => { state = s; }} />); });
    try {
      expect(state.stampsError).toBe('initial');
      expect(mockSaveSnapshot).not.toHaveBeenCalled();
      await act(async () => { state.reload(); });
      expect(state.stampsError).toBeNull();
      expect(state.stampsNew).toEqual([]);
      expect(mockSaveSnapshot).toHaveBeenCalledTimes(1);
    } finally { await act(async () => { tree.unmount(); }); }
  });

  it('shared stamp page rejects a late reply after refresh without clearing the new page lock', async () => {
    const page = (id: string) => ({ ok: true, data: [{ id, stampType: 'city', city: id }], total: 2 });
    let finishOld!: (v: unknown) => void, finishNew!: (v: unknown) => void;
    mockGetMyPassportStamps.mockResolvedValueOnce(page('first'))
      .mockReturnValueOnce(new Promise(resolve => { finishOld = resolve; }))
      .mockResolvedValueOnce(page('fresh'))
      .mockReturnValueOnce(new Promise(resolve => { finishNew = resolve; }));
    let state!: ReturnType<typeof usePassport>;
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(<Probe onState={s => { state = s; }} />); });
    try {
      await act(async () => { state.loadMoreStamps(); state.loadMoreStamps(); });
      expect(mockGetMyPassportStamps).toHaveBeenCalledTimes(2);
      await act(async () => { state.reload(); });
      await act(async () => { state.loadMoreStamps(); });
      expect(mockGetMyPassportStamps).toHaveBeenCalledTimes(4);
      await act(async () => { finishOld(page('withdrawn')); });
      expect(state.stampsNew.map(s => s.id)).toEqual(['fresh']);
      expect(state.loadingMoreStamps).toBe(true);
      await act(async () => { finishNew(page('next')); });
      expect(state.stamps.map(s => s.id)).toEqual(['fresh', 'next']);
      expect(state.loadingMoreStamps).toBe(false);
      await act(async () => { state.loadMoreStamps(); });
      expect(mockGetMyPassportStamps).toHaveBeenCalledTimes(4);
    } finally { await act(async () => { tree.unmount(); }); }
  });

  it('shared stamp page keeps the offset and count for retry and preserves edits across an overlapping page', async () => {
    const first = { id: 'a', stampType: 'city', city: 'A', visibility: 'public' };
    mockGetMyPassportStamps.mockResolvedValueOnce({ ok: true, data: [first], total: 2 })
      .mockResolvedValueOnce({ ok: false, message: 'offline' })
      .mockResolvedValueOnce({ ok: true, data: [first, { ...first, id: 'b' }], total: 2 });
    let state!: ReturnType<typeof usePassport>;
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(<Probe onState={s => { state = s; }} />); });
    try {
      await act(async () => { state.loadMoreStamps(); });
      expect(state.stampsTotal).toBe(2);
      expect(state.stampsError).toBe('more');
      await act(async () => { state.updateStamp({ ...state.stampsNew[0]!, visibility: 'private' }); state.loadMoreStamps(); });
      expect(mockGetMyPassportStamps.mock.calls.slice(1)).toEqual([[{ offset: 1 }], [{ offset: 1 }]]);
      expect(state.stampsNew.map(s => s.id)).toEqual(['a', 'b']);
      expect(state.stampsNew[0]?.visibility).toBe('private');
      expect(state.stampsError).toBeNull();
    } finally { await act(async () => { tree.unmount(); }); }
  });
  it('renders the profile and ready sections before slow memories or recommendations finish', async () => {
    let finishMemories!: (value: unknown) => void;
    let finishSuggestions!: (value: unknown) => void;
    mockGetMyPassportMemories.mockReturnValue(new Promise((resolve) => { finishMemories = resolve; }));
    mockGetMyPassportSuggestions.mockReturnValue(new Promise((resolve) => { finishSuggestions = resolve; }));
    let state!: ReturnType<typeof usePassport>;
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(<Probe onState={(s) => { state = s; }} />); });
    expect(state.profile?.id).toBe('owner-1');
    expect(state.loading).toBe(false);
    expect(state.sectionLoading).toEqual({ postcards: false, stamps: false, memories: true });
    expect(mockSaveSnapshot).not.toHaveBeenCalled();
    await act(async () => { finishMemories({ ok: true, data: [MEMORY] }); });
    expect(state.memories).toEqual([MEMORY]);
    expect(state.sectionLoading.memories).toBe(false);
    expect(mockSaveSnapshot).toHaveBeenCalledTimes(1);
    await act(async () => { finishSuggestions({ ok: false, data: [] }); });
    expect(state.error).toBeNull();
    await act(async () => { tree.unmount(); });
  });

  it('reports a profile failure immediately even when a secondary request is still pending', async () => {
    mockGetMyProfile.mockResolvedValue({ ok: false, data: null, message: 'Profile unavailable' });
    let finishStamps!: (value: unknown) => void;
    mockGetMyPassportStamps.mockReturnValue(new Promise((resolve) => { finishStamps = resolve; }));
    let state!: ReturnType<typeof usePassport>;
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(<Probe onState={(s) => { state = s; }} />); });
    expect(state.loading).toBe(false);
    expect(state.error).toBe('Profile unavailable');
    await act(async () => { finishStamps({ ok: true, data: [], total: 0 }); });
    expect(mockSaveSnapshot).not.toHaveBeenCalled();
    await act(async () => { tree.unmount(); });
  });

  it('does not persist a snapshot when the Memories read failed', async () => {
    mockGetMyPassportMemories.mockResolvedValue({
      ok: false, message: 'We could not load your memories. Please try again.',
    });

    const state = await mountPassport();

    // Before the fix: save() was called with `memories: []`, and that empty
    // list was served as the owner's own history on the next open for an hour.
    const persistedEmptyMemories = mockSaveSnapshot.mock.calls.some(
      ([data]) => Array.isArray((data as { memories?: unknown }).memories)
        && (data as { memories: unknown[] }).memories.length === 0,
    );
    expect(persistedEmptyMemories).toBe(false);

    // And the hook says, in a state the UI can read, that it does not know.
    expect(state.memoriesUnreadable).toBe(true);
  });

  it('a failed Postcards read is said as one and not persisted either', async () => {
    // getMyPassportPostcards used to answer an HTTP error with { ok: true, data: [] },
    // so this guard never saw a postcards failure; it now answers ok:false.
    mockGetMyPassportPostcards.mockResolvedValue({ ok: false, data: null, errorKind: 'db_error' });

    const state = await mountPassport();

    expect(mockSaveSnapshot).not.toHaveBeenCalled();
    expect(state.postcardsUnreadable).toBe(true);
    expect(state.memoriesUnreadable).toBe(false);
  });

  it('still persists the snapshot when every section read succeeded', async () => {
    const state = await mountPassport();

    expect(mockSaveSnapshot).toHaveBeenCalledTimes(1);
    expect(mockSaveSnapshot.mock.calls[0][0]).toEqual(
      expect.objectContaining({ memories: [expect.objectContaining({ id: 'mem-1' })] }),
    );
    expect(state.memoriesUnreadable).toBe(false);
    expect(state.postcardsUnreadable).toBe(false);
  });

  it('persists a genuinely empty Memories list, because that one is true', async () => {
    mockGetMyPassportMemories.mockResolvedValue({ ok: true, data: [] });

    const state = await mountPassport();

    expect(mockSaveSnapshot).toHaveBeenCalledTimes(1);
    expect(mockSaveSnapshot.mock.calls[0][0]).toEqual(
      expect.objectContaining({ memories: [] }),
    );
    expect(state.memoriesUnreadable).toBe(false);
  });
});
