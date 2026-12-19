/**
 * §15 Memory search is REACHABLE — a screen nothing mounts is not built.
 *
 * Highlights/Memories Development Architecture Spec v1 §15 ("Memory Retrieval
 * and Search"). Census H110–H114.
 *
 * WHAT WAS WRONG. The server has `POST /api/memories/search`, and this client
 * has a complete, tested screen for it — `src/features/memories/
 * MemorySearchScreen.tsx`, with the three non-empty answers (`revoked`,
 * `refused`, `unavailable`) rendered as themselves per §28.11. It was
 * imported by nothing outside its own test: no file under `app/` referenced
 * it and no entry existed in `PORTAVA_ROUTES`, so there was no path by which
 * any person could open it. A retrieval requirement whose only surface cannot
 * be navigated to is not satisfied on the client, however correct the screen.
 *
 * This file asserts the mount, not the screen's behaviour — that is
 * `src/features/memories/__tests__/MemorySearchScreen.component.test.tsx`.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { bumpSocialVersion } from '../../../src/hooks/useSocialVersion.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { router } from 'expo-router';
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { back: jest.fn(), push: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
}));
// NOTE: intentionally exhaustive — a controlled SDK with the real app sign-in observer.
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — the UI sign-in and the credential can change independently.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: mockUser }) }));
jest.mock('../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: jest.fn(async () => mockToken),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
const viewer = '11111111-1111-4111-8111-111111111111';
const subject = '22222222-2222-4222-8222-222222222222';
const first = '33333333-3333-4333-8333-333333333333';
const second = '44444444-4444-4444-8444-444444444444';
let mockUser: string | null = viewer;
let mockToken = '';
const original = global.fetch;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const calls: { url: string; init?: RequestInit }[] = [];
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
beforeEach(() => {
  jest.clearAllMocks();
  mockUser = viewer;
  setDiscoveryViewerFromSession(viewer);
  seedObservedOwnerSession(viewer, 'one');
  mockToken = observedOwnerAccessToken(viewer, 'one');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  calls.length = 0;
  read = () => ok(page());
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({url, init});
    return read(url, init);
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});


let read: (url: string, init?: RequestInit) => unknown;

import { PORTAVA_ROUTES } from '../../../src/navigation/portavaRoutes.ts';
import MemorySearchRoute from '../search.tsx';

describe('§15 memory search has a route', () => {
  it('is registered in PORTAVA_ROUTES', () => {
    const entry = PORTAVA_ROUTES.find((r) => r.path === 'memory/search');
    expect(entry).toBeDefined();
    // Somebody else's memories are never searchable from here; the server
    // derives the namespace from the authenticated viewer, and the route is
    // the owner's own.
    expect(entry?.requiresAuth).toBe(true);
  });

  it('the route renders the §15 search screen', async () => {
    await render(<MemorySearchRoute />);
    expect(screen.getByTestId('memory-search-screen')).toBeTruthy();
    expect(screen.getByTestId('memory-search-input')).toBeTruthy();
  });
});

function page(title = 'Private dinner') {
  return {
    hits: [{ memoryId: first, score: 3, dimensions: { semantic_relevance: 1, privacy_eligibility: 1 },
      row: { memory_id: first, title } }],
    namespace: 'PRIVATE_PERSONAL', projectionId: 'MemoryTimelineProjection',
    deterministicMatchCount: 1, semanticRerankApplied: false, engineVersion: 'memory-retrieval@1',
    peopleComplete: true, audienceWithheldCount: 0,
    capabilities: { engineVersion: 'memory-retrieval@1', rankingDimensions: ['semantic_relevance','privacy_eligibility'],
      rankingWeights: { semantic_relevance: 0.25, privacy_eligibility: 0 }, semanticIndex: 'none' },
  };
}
async function submit(term: string) {
  await fireEvent.changeText(await screen.findByTestId('memory-search-input'), term);
  await fireEvent.press(screen.getByTestId('memory-search-submit'));
}

it('submits only the personal intent, protects the text and opens the verified result', async () => {
  await render(<MemorySearchRoute />);
  await submit('my evening');
  await fireEvent.press(await screen.findByTestId('memory-search-hit-' + first));
  expect(router.push).toHaveBeenCalledWith('/memory/' + first);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe('https://api.test/api/memories/search');
  expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ intent: { kind: 'mine' }, query: 'my evening', limit: 50 });
  expect(calls[0]?.init).toMatchObject({ cache: 'no-store', redirect: 'error', credentials: 'omit' });
});

it('does not send a private query with credentials for a later login', async () => {
  await render(<MemorySearchRoute />);
  mockToken = observedOwnerAccessToken(viewer, 'two');
  await submit('older search');
  expect(calls).toHaveLength(0);
  expect(screen.queryByText('Private dinner')).toBeNull();
});

it('clears the previous search after editing the query and after a permission change', async () => {
  await render(<MemorySearchRoute />);
  await submit('one');
  await screen.findByText('Private dinner');
  await fireEvent.changeText(screen.getByTestId('memory-search-input'), 'two');
  expect(screen.queryByText('Private dinner')).toBeNull();
  await submit('three');
  await screen.findByText('Private dinner');
  await act(async () => { bumpSocialVersion(); });
  expect(screen.queryByText('Private dinner')).toBeNull();
  expect(screen.getByTestId('memory-search-input').props.value).toBe('');
});

it.each(['logout', 'account', 'new login'])('retires results and terms on %s', async action => {
  const view = await render(<MemorySearchRoute />);
  await submit('private phrase');
  await screen.findByText('Private dinner');
  await act(async () => {
    mockUser = action === 'logout' ? null : action === 'account' ? subject : viewer;
    emitObservedAuthEvent(mockUser ? 'SIGNED_IN' : 'SIGNED_OUT', mockUser ? observedOwnerSession(mockUser, 'two') : null);
    setDiscoveryViewerFromSession(mockUser);
    await view.rerender(<MemorySearchRoute />);
  });
  expect(screen.queryByText('Private dinner')).toBeNull();
  expect(screen.queryByDisplayValue('private phrase')).toBeNull();
  expect(calls).toHaveLength(1);
});

it('discards a body that completes after a login change', async () => {
  let finish!: (value: unknown) => void;
  read = () => ({ ok: true, status: 200, json: () => new Promise(resolve => { finish = resolve; }) });
  await render(<MemorySearchRoute />);
  await submit('one');
  await waitFor(() => expect(finish).toBeDefined());
  await act(async () => {
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(viewer, 'two'));
    finish(page());
  });
  expect(screen.queryByText('Private dinner')).toBeNull();
});

it('aborts the earlier query and preserves a later revocation even if the old reply arrives last', async () => {
  let finish!: (value: unknown) => void;
  read = () => calls.length === 1 ? new Promise(resolve => { finish = resolve; })
    : { ok: false, status: 410, json: async () => ({ message: 'private backend detail' }) };
  await render(<MemorySearchRoute />);
  await submit('one');
  await waitFor(() => expect(finish).toBeDefined());
  await submit('two');
  await screen.findByTestId('memory-search-revoked');
  await act(async () => { finish(ok(page())); });
  expect(screen.queryByText('Private dinner')).toBeNull();
  expect(screen.queryByText('private backend detail')).toBeNull();
  expect(screen.getByTestId('memory-search-revoked')).toBeTruthy();
  expect(calls[0]?.init?.signal?.aborted).toBe(true);
});

it.each(['public', 'duplicate', 'wrong row', 'bad target', 'wrong version', 'count', 'missing hits', 'over limit'])(
  'withholds a malformed %s reply and provides a fresh retry', async kind => {
    const valid = page();
    const hit = valid.hits[0]!;
    const invalid = {
      public: { namespace: 'PUBLIC', projectionId: 'PublicMemoryProjection' },
      duplicate: { hits: [hit, hit], deterministicMatchCount: 2 },
      'wrong row': { hits: [{ ...hit, row: { memory_id: second, title: 'Private dinner' } }] },
      'bad target': { hits: [{ ...hit, memoryId: '../other', row: { memory_id: '../other' } }] },
      'wrong version': { engineVersion: 'unknown' },
      count: { deterministicMatchCount: 0 },
      'missing hits': { hits: null },
      'over limit': { deterministicMatchCount: 51, hits: Array.from({ length: 51 }, (_, i) => {
        const memoryId = first.slice(0, -2) + String(i).padStart(2, '0');
        return { ...hit, memoryId, row: { ...hit.row, memory_id: memoryId } };
      }) },
    }[kind];
    read = () => calls.length === 1 ? ok({ ...valid, ...invalid }) : ok(page('Fresh result'));
    await render(<MemorySearchRoute />);
    await submit('check');
    expect(screen.queryByText('Private dinner')).toBeNull();
    await fireEvent.press(screen.getByTestId('memory-search-retry'));
    expect(await screen.findByText('Fresh result')).toBeTruthy();
  },
);

it('retires the search on background and never resends the private phrase on return', async () => {
  const listener = jest.spyOn(AppState, 'addEventListener');
  const change = (state: 'background' | 'active') => act(async () => {
    for (const [type, handle] of listener.mock.calls) if (type === 'change') handle(state);
  });
  await render(<MemorySearchRoute />);
  await submit('private phrase');
  await screen.findByText('Private dinner');
  await change('background');
  expect(screen.queryByText('Private dinner')).toBeNull();
  await change('active');
  expect(screen.getByTestId('memory-search-input').props.value).toBe('');
  expect(calls).toHaveLength(1);
});

it('does not interpret withheld results as no matches or announce withheld counts', async () => {
  read = () => ok({ ...page(), hits: [], peopleComplete: false, audienceWithheldCount: 2, deterministicMatchCount: 17 });
  await render(<MemorySearchRoute />);
  await submit('partial');
  expect(await screen.findByTestId('memory-search-partial')).toBeTruthy();
  expect(screen.queryByTestId('memory-search-empty')).toBeNull();
  expect(screen.queryByText(/17 matched/)).toBeNull();
});

it('coalesces the keyboard submit and button tap while the same reply is pending', async () => {
  let finish!: (reply: unknown) => void;
  read = () => new Promise(resolve => { finish = resolve; });
  await render(<MemorySearchRoute />);
  const input = screen.getByTestId('memory-search-input');
  await fireEvent.changeText(input, 'private phrase');
  await act(async () => {
    await Promise.all([fireEvent(input, 'submitEditing'), fireEvent.press(screen.getByTestId('memory-search-submit'))]);
  });
  await waitFor(() => expect(finish).toBeDefined());
  expect(calls).toHaveLength(1);
  await act(async () => { finish(ok(page())); });
  expect(await screen.findByText('Private dinner')).toBeTruthy();
});
