/**
 * The moderation queue screen (census-trust TV-4a; verifier finding 10).
 *
 * Run with: pnpm test:component
 *
 * The in-app Report button files into `moderation_reports`; until this screen
 * no client read that queue. What is pinned:
 *   - it reads GET /api/admin/moderation/reports (the real service function,
 *     over a mocked fetch — the URL is the assertion), never the legacy
 *     /api/admin/reports;
 *   - a failed load is an announced error with a retry, not "no reports";
 *   - a snapshot that could not be READ says so, and is not shown as deleted;
 *     a page with failed snapshot reads says it is incomplete;
 *   - a decision POSTs to /review with the decision and the optional note, and
 *     the row changes only to what the server confirmed;
 *   - a refusal (409: someone else closed it first) changes nothing on the
 *     row and tells the moderator why.
 */
import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// Retain the actual callback supplied to the native control across unmounts.
const mockPressHandlers = new Map<string, () => void>();
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const react = jest.requireActual<typeof import('react')>('react');
  function RecordedPressable(props: { testID?: string; onPress?: () => void }) {
    if (props.testID && props.onPress) mockPressHandlers.set(props.testID, props.onPress);
    return react.createElement(actual.Pressable, props);
  }
  return new Proxy(actual, {get(target, name, receiver) {
    return name === 'Pressable' ? RecordedPressable : Reflect.get(target, name, receiver);
  }});
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useRequireAdmin', () => ({
  ...jest.requireActual('../../../src/hooks/useRequireAdmin'),
  useRequireAdmin: jest.fn(),
}));
let mockRole: 'admin' | 'user' | null = 'admin';
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: true, loading: false, userId: 'admin-one', roleLoaded: mockRole !== null, role: mockRole }),
}));
jest.mock('../../../src/services/apiToken', () => ({
  ...jest.requireActual('../../../src/services/apiToken'),
  freshToken: jest.fn(async () => require('../../../src/services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken('admin-one','initial')),
}));

// Only the SDK transport is synthetic. Exercise the app's sign-in observer.
jest.mock('../../../src/lib/supabase.ts', () => {
  const actual = jest.requireActual('../../../src/lib/supabase.ts');
  const listeners = new Set();
  return { ...actual, isSupabaseConfigured: true, supabase: { ...actual.supabase, auth: {
    ...actual.supabase.auth, listeners,
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

import { emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { freshToken } from '../../../src/services/apiToken';
import ContentReportsScreen from '../content-reports';
import ModerationReportsScreen, { capturedLine, snapshotLine, snapshotState } from '../moderation-reports';
// GENERATED from the server's snapshot readers and pinned on the server side by
// adminModerationReportReview.test.ts ("the committed fixture IS what
// loadModerationSubjectSnapshots emits"). Never hand-edit it.
import SERVER_SNAPSHOTS from './fixtures/moderationSubjectSnapshots.json';

const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';
type Contract = Record<string, { subject_type: string; subject_snapshot: any }>;
const CONTRACT = SERVER_SNAPSHOTS as unknown as Contract;
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, reporter_id: 'rep-1', subject_type: CONTRACT.post.subject_type, subject_id: 'p1', subject_user_id: 'author-1',
  category: 'harassment', details: 'they keep posting this', status: 'open',
  created_at: '2026-10-05T10:00:00.000Z', resolved_at: null,
  // The server's own shape for a post — `excerpt`, not a key this test invented.
  subject_snapshot: CONTRACT.post.subject_snapshot,
  ...over,
});

type Call = { url: string; init?: RequestInit };
let calls: Call[] = [];
type Reply = { status: number; body: unknown };
let responder: (c: Call) => Reply | Promise<Reply>;
const originalFetch = globalThis.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;

const json = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

beforeEach(() => {
  calls = [];
  mockPressHandlers.clear();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  mockRole = 'admin';
  setDiscoveryViewerFromSession('admin-one');
  seedObservedOwnerSession('admin-one','initial');
  jest.mocked(freshToken).mockReset().mockResolvedValue(observedOwnerAccessToken('admin-one','initial'));
  (global as any).fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const c = { url: String(url), init };
    calls.push(c);
    const r = await responder(c);
    return json(r.status, r.body);
  });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  globalThis.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
  jest.restoreAllMocks();
});

const gets = () => calls.filter((c) => !c.init?.method || c.init.method === 'GET');
const posts = () => calls.filter((c) => c.init?.method === 'POST');

describe('User reports — the moderation_reports queue reaches a client', () => {
  it('reads the moderation queue endpoint (not the legacy reports list) and shows each report with its snapshot', async () => {
    responder = () => ({ status: 200, body: { reports: [row(R1)], total: 1, page: 1 } });
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
    expect(gets()[0].url).toContain('/api/admin/moderation/reports?');
    expect(gets()[0].url).toContain('status=open');
    expect(calls.some((c) => /\/api\/admin\/reports\?/.test(c.url))).toBe(false);
    expect(screen.getByTestId(`modq-snapshot-${R1}`).props.children).toBe('the reported post text');
  });

  it('a failed load is an announced error with a retry — not "no reports"', async () => {
    let n = 0;
    responder = () => (n++ === 0 ? { status: 500, body: { message: 'db down' } } : { status: 200, body: { reports: [], total: 0, page: 1 } });
    await render(<ModerationReportsScreen />);
    const err = await screen.findByTestId('modq-error');
    expect(err.props.accessibilityRole).toBe('alert');
    expect(screen.queryByTestId('modq-empty')).toBeNull();
    await act(async () => { await fireEvent.press(screen.getByTestId('modq-retry')); });
    await screen.findByTestId('modq-empty');
  });

  it('a snapshot that could not be read says so (never "deleted"), and the page says it is incomplete', async () => {
    responder = () => ({
      status: 200,
      body: { reports: [row(R1, { subject_snapshot: CONTRACT.unavailable.subject_snapshot }), row(R2, { subject_snapshot: CONTRACT.not_found.subject_snapshot })], total: 2, page: 1, snapshotsUnavailableFor: ['post'] },
    });
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
    expect(String(screen.getByTestId(`modq-snapshot-${R1}`).props.children)).toMatch(/could not be read/);
    expect(String(screen.getByTestId(`modq-snapshot-${R1}`).props.children)).not.toMatch(/no longer exists/);
    expect(String(screen.getByTestId(`modq-snapshot-${R2}`).props.children)).toMatch(/no longer exists/);
    expect(screen.getByTestId('modq-incomplete')).toBeTruthy();
  });

  it('Start review POSTs {decision: reviewing} to /review and the row takes the status the server returned', async () => {
    responder = (c) => (c.init?.method === 'POST'
      ? { status: 200, body: { report: { id: R1, status: 'reviewing' }, audit: null } }
      : { status: 200, body: { reports: [row(R1)], total: 1, page: 1 } });
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
    await act(async () => { await fireEvent.press(screen.getByTestId(`modq-reviewing-${R1}`)); });
    await waitFor(() => expect(screen.getByTestId(`modq-status-${R1}`).props.children).toBe('reviewing'));
    expect(posts()).toHaveLength(1);
    expect(posts()[0].url).toContain(`/api/admin/moderation/reports/${R1}/review`);
    expect(JSON.parse(String(posts()[0].init?.body))).toEqual({ decision: 'reviewing' });
  });

  it('Action asks for an optional note and sends it with the decision', async () => {
    responder = (c) => (c.init?.method === 'POST'
      ? { status: 200, body: { report: { id: R1, status: 'actioned' }, audit: 'recorded' } }
      : { status: 200, body: { reports: [row(R1)], total: 1, page: 1 } });
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
    await act(async () => { await fireEvent.press(screen.getByTestId(`modq-actioned-${R1}`)); });
    const input = await screen.findByPlaceholderText('Note (optional)');
    await act(async () => { await fireEvent.changeText(input, 'removed the post'); });
    await act(async () => { await fireEvent.press(screen.getAllByText('Action').slice(-1)[0]); });
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(String(posts()[0].init?.body))).toEqual({ decision: 'actioned', note: 'removed the post' });
    await waitFor(() => expect(screen.getByTestId(`modq-status-${R1}`).props.children).toBe('actioned'));
  });

  it('a refusal (409, closed by someone else first) leaves the row unchanged and says why', async () => {
    responder = (c) => (c.init?.method === 'POST'
      ? { status: 409, body: { error: 'conflict', message: 'This report changed while you were reviewing it. Nothing was recorded. Reload and try again.' } }
      : { status: 200, body: { reports: [row(R1)], total: 1, page: 1 } });
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
    await act(async () => { await fireEvent.press(screen.getByTestId(`modq-reviewing-${R1}`)); });
    await waitFor(() => expect(Alert.alert).toHaveBeenCalled());
    expect((Alert.alert as jest.Mock).mock.calls[0][1]).toMatch(/changed while you were reviewing/);
    expect(screen.getByTestId(`modq-status-${R1}`).props.children).toBe('open');
  });

  it('a closed report offers no further decision', async () => {
    responder = () => ({ status: 200, body: { reports: [row(R1, { status: 'dismissed' })], total: 1, page: 1 } });
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
    expect(screen.queryByTestId(`modq-actioned-${R1}`)).toBeNull();
    expect(screen.queryByTestId(`modq-dismissed-${R1}`)).toBeNull();
  });

  it('every subject type the SERVER reads shows its own text — from the generated contract, not an invented shape', () => {
    const expected: Record<string, RegExp> = {
      user: /Nadia Rahman @nadia/,
      post: /the reported post text/,
      post_deleted: /deleted it before review/,
      comment: /the reported comment text/,
      message: /the reported message text/,
      event: /Night market crawl · Da Nang/,
      review: /^1 of 5 stars · the reported review text · 2 photos$/,
      buddy_listing: /Nadia · Local food guide/,
      media: /the reported caption/,
      place: /Han Market · 119 Tran Phu, Da Nang/, story: /^the reported story text$/, story_without_words: /^A video without words\.$/, highlight: /^the reported highlight text$/, highlight_of_a_post: /^It leads to a post, which can be reported by itself\.$/, memory: /^Hoi An at night · the reported memory text$/, memory_removed: /^It was deleted or taken down, so its words are no longer available here\.$/, shared_moment: /^Lantern festival · the reported moment text$/,
      not_found: /no longer exists/,
      unsupported: /No preview/,
      unavailable: /could not be read right now/,
    };
    // Every contract entry is covered, so a new server reader cannot slip past this list.
    expect(Object.keys(CONTRACT).sort()).toEqual(Object.keys(expected).sort());
    for (const [key, entry] of Object.entries(CONTRACT)) {
      expect(snapshotLine(entry.subject_type, entry.subject_snapshot)).toMatch(expected[key]);
    }
  });

  // Lead ruling Q-L23 / D-38a: the copy taken when it was reported (server: loadCapturedReportContent).
  const captured = (key: string) => {
    const { state, ...snapshot } = CONTRACT[key].subject_snapshot;
    return { state: 'captured', capture: { capture_state: state, snapshot, captured_at: '2026-10-05T10:00:00.000Z' } };
  };

  it('the copy taken WHEN IT WAS REPORTED is shown beside the live view — even after its author deleted the post', async () => {
    responder = () => ({ status: 200, body: { reports: [row(R1, { subject_snapshot: CONTRACT.post_deleted.subject_snapshot, captured_content: captured('post') })], total: 1, page: 1 } });
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
    expect(String(screen.getByTestId(`modq-snapshot-${R1}`).props.children)).toMatch(/deleted it before review/);
    expect(screen.getByTestId(`modq-captured-${R1}`).props.children).toBe('When reported: the reported post text');
  });

  it('a capture that could not be READ says so; none taken, or no capture table on the server, shows no line', async () => {
    responder = () => ({
      status: 200,
      body: { reports: [row(R1, { captured_content: { state: 'unavailable' } }), row(R2, { captured_content: { state: 'not_deployed' } })], total: 2, page: 1, capturedContentUnavailable: true },
    });
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
    expect(String(screen.getByTestId(`modq-captured-${R1}`).props.children)).toMatch(/could not be read right now/);
    expect(screen.queryByTestId(`modq-captured-${R2}`)).toBeNull();
    expect(capturedLine('post', { state: 'none' })).toBeNull();
    expect(capturedLine('post', undefined)).toBeNull();
    // V-L6d F5: a capture whose read FAILED at report time is permanent — said as such, never "reload".
    const stored = (capture_state: string) => ({ state: 'captured', capture: { capture_state, snapshot: {}, captured_at: '2026-10-05T10:00:00.000Z' } }) as any;
    expect(capturedLine('post', stored('unavailable'))).toMatch(/could not be read at that moment/);
    expect(capturedLine('post', stored('unavailable'))).not.toMatch(/reload|right now/i);
    expect(capturedLine('post', stored('not_found'))).toMatch(/already gone/);
    // Each subject type's capture reads with the same keys as its live snapshot.
    expect(capturedLine('user', captured('user') as any)).toMatch(/^When reported: Nadia Rahman @nadia/);
    expect(capturedLine('event', captured('event') as any)).toMatch(/^When reported: Night market crawl · Da Nang/);
  });

  it('a row renders the server-shaped excerpt on screen', async () => {
    responder = () => ({ status: 200, body: { reports: [row(R1, { subject_type: 'buddy_listing', subject_snapshot: CONTRACT.buddy_listing.subject_snapshot })], total: 1, page: 1 } });
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
    expect(screen.getByTestId(`modq-snapshot-${R1}`).props.children).toBe('Nadia · Local food guide');
  });

  it("every status/state key the SERVER emits is shown with its value — the subject's own moderation state (VL5b N3)", () => {
    // Driven by the generated contract: a key ending in Status/State (other than
    // the snapshot's own `state`) that the screen does not render turns this red.
    let checked = 0;
    for (const [key, entry] of Object.entries(CONTRACT)) {
      const snap = entry.subject_snapshot as Record<string, unknown>;
      if (snap.state !== 'ok') {
        expect(snapshotState(entry.subject_type, entry.subject_snapshot)).toBeNull();
        continue;
      }
      for (const [k, v] of Object.entries(snap)) {
        if (k === 'state' || !/(Status|State)$/.test(k) || typeof v !== 'string') continue;
        expect([key, snapshotState(entry.subject_type, entry.subject_snapshot)]).toEqual([key, expect.stringContaining(v)]);
        checked++;
      }
    }
    expect(checked).toBe(10); // user, media, review, event, buddy_listing, two stories, two memories, shared_moment
    expect(snapshotState('post', CONTRACT.post.subject_snapshot)).toBeNull();
    // Only an `ok` snapshot speaks for the subject: a read that failed says nothing about its state.
    expect(snapshotState('user', { state: 'unavailable', accountStatus: 'active' } as any)).toBeNull();
    expect(snapshotState('user', undefined)).toBeNull();
  });

  it('a row shows the subject state on screen, and a row without one shows none', async () => {
    const rejected = { ...CONTRACT.media.subject_snapshot, moderationStatus: 'rejected' };
    responder = () => ({ status: 200, body: { reports: [
      row(R1, { subject_type: 'media', subject_snapshot: rejected }),
      row(R2, { subject_type: 'post', subject_snapshot: CONTRACT.post.subject_snapshot }),
    ], total: 2, page: 1 } });
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
    expect(screen.getByTestId(`modq-subject-state-${R1}`).props.children).toBe('Media moderation: rejected');
    expect(screen.queryByTestId(`modq-subject-state-${R2}`)).toBeNull();
  });

  it('absent snapshot and an unknown subject type each have their own words', () => {
    expect(snapshotLine('post', undefined)).toMatch(/No preview/);
    expect(snapshotLine('trip', { state: 'ok' })).toMatch(/present/);
  });
});

function deferredReply<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const legacy = (id: string, status = 'open') => ({
  id, status, severity: 'low', reporter_id: 'reporter-one', reason_code: 'legacy',
  reason_detail: 'Private legacy detail', created_at: '2026-10-05T10:00:00Z',
  target_type: 'post', target_id: 'post-one',
});
const list = (item: unknown) => ({status: 200, body: { reports: [item], page: 1, total: 1 }});

for (const type of ['moderation', 'legacy'] as const) {
  const modern = type === 'moderation';
  const Queue = modern ? ModerationReportsScreen : ContentReportsScreen;
  const initial = list(modern ? row(R1) : legacy(R1));
  const button = modern ? 'modq-actioned-' + R1 : 'resolve-report-' + R1;
  async function confirm() {
    await fireEvent.press(await screen.findByTestId(button));
    await fireEvent.changeText(await screen.findByTestId('reason-input'), 'admin note');
    await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
  }
  describe(type + ' report ownership', () => {
    it('keeps the queue private until the admin role is loaded', async () => {
      mockRole = null;
      responder = () => initial;
      const view = await render(<Queue />);
      expect(calls).toHaveLength(0);
      mockRole = 'admin';
      await view.rerender(<Queue />);
      await fireEvent.press(await screen.findByTestId(button));
      mockRole = 'user';
      await view.rerender(<Queue />);
      expect(screen.queryByTestId(button)).toBeNull();
      expect(screen.queryByTestId('reason-input')).toBeNull();
    });
    it('discards a late page on same-account sign-in replacement', async () => {
      const pending = deferredReply<Reply>();
      responder = () => pending.promise;
      await render(<Queue />);
      await waitFor(() => expect(gets()).toHaveLength(1));
      await act(async () => {
        emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('admin-one','later'));
        pending.resolve(initial);
      });
      expect(screen.queryByTestId(button)).toBeNull();
      expect(gets()).toHaveLength(1);
    });
    it('never sends a submitted reason using the next session token', async () => {
      responder = () => initial;
      await render(<Queue />);
      await screen.findByTestId(button);
      const pending = deferredReply<string>();
      jest.mocked(freshToken).mockReturnValueOnce(pending.promise);
      await confirm();
      await act(async () => {
        emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('admin-two','new'));
        setDiscoveryViewerFromSession('admin-two');
        pending.resolve(observedOwnerAccessToken('admin-two','new'));
      });
      expect(posts()).toHaveLength(0);
      expect(screen.queryByTestId(button)).toBeNull();
      expect(screen.queryByTestId('reason-input')).toBeNull();
    });
    it('keeps the reason and action during same-session refresh and accepts one matching receipt', async () => {
      const reply = deferredReply<Reply>();
      responder = call => call.init?.method === 'POST' ? reply.promise : initial;
      await render(<Queue />);
      await fireEvent.press(await screen.findByTestId(button));
      await fireEvent.changeText(await screen.findByTestId('reason-input'), 'audit reason');
      await act(async () => { emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('admin-one','initial')); });
      await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0].init?.body).toContain('audit reason');
      expect(screen.queryByText(modern ? 'actioned' : 'resolved')).toBeNull();
      await act(async () => { reply.resolve({status:200,body:{report:{id:R1,status:modern?'actioned':'resolved'},audit:'recorded'}}); });
      await screen.findByText(modern ? 'actioned' : 'resolved');
      expect(posts()).toHaveLength(1);
    });
    it.each(['lost','wrong report','wrong status','missing receipt','missing audit','revoked','pending'])(
      'requires fresh inspection after a %s reply, without a second write', async problem => {
        responder = call => {
          if (call.init?.method !== 'POST') return initial;
          if (problem === 'lost') throw new Error('simulated lost reply');
          if (problem === 'revoked') return {status:403,body:{}};
          if (problem === 'missing receipt') return {status:200,body:{}};
          return {status:problem==='pending'?202:200,body:{report:{id:problem==='wrong report'?R2:R1,
            status:problem==='wrong status'?'open':modern?'actioned':'resolved'},
            audit:problem==='missing audit'?undefined:'recorded'}};
        };
        await render(<Queue />);
        await confirm();
        await screen.findByTestId(modern ? 'modq-error' : 'content-reports-error');
        expect(screen.getByText('The decision is not confirmed')).toBeTruthy(); // and not that a list could not be loaded
        expect(screen.queryByTestId(button)).toBeNull();
        expect(screen.queryByText(modern ? 'actioned' : 'resolved')).toBeNull();
        expect(screen.queryByText(/Private legacy detail|they keep posting this/)).toBeNull();
        expect(posts()).toHaveLength(1);
        if (problem!=='revoked') {
          await fireEvent.press(screen.getByText('Retry'));
          await screen.findByTestId(button);
          expect(gets()).toHaveLength(2);
          expect(posts()).toHaveLength(1);
        }
      });
  });
}
it('keeps the last filter when an earlier response finishes late',async()=>{
  const first = deferredReply<Reply>();
  responder = call => call.url.includes('status=open') ? first.promise : list(row(R2,{status:'reviewing'}));
  await render(<ModerationReportsScreen />);
  await waitFor(()=>expect(gets()).toHaveLength(1));
  await fireEvent.press(screen.getByTestId('modq-filter-reviewing'));
  await screen.findByTestId('modq-row-'+R2);
  await act(async()=>{ first.resolve(list(row(R1))); });
  expect(screen.queryByTestId('modq-row-'+R1)).toBeNull();
  expect(screen.getByTestId('modq-row-'+R2)).toBeTruthy();
});
it('requests a single ordered page for the legacy All view, without merging four independent pages',async()=>{
  responder=call=>call.url.includes('view=all') ? {status:200,body:{...list(legacy(R2)).body,view:'all'}} : list(legacy(R1));
  await render(<ContentReportsScreen />);
  await screen.findByTestId('resolve-report-'+R1);
  await fireEvent.press(screen.getByText('All'));
  await waitFor(()=>expect(gets().length).toBeGreaterThan(1));
  expect(gets()).toHaveLength(2);
  expect(gets()[1].url).toContain('view=all');
  await screen.findByTestId('resolve-report-'+R2);
});

function pressHandler(id: string): () => void {
  const handler = mockPressHandlers.get(id);
  if (!handler) throw new Error('Missing press handler for ' + id);
  return handler;
}

it('rejects a retained confirmation after cancel, including with the same report open again', async () => {
  responder = () => list(row(R1));
  await render(<ModerationReportsScreen />);
  await fireEvent.press(await screen.findByTestId('modq-dismissed-' + R1));
  await fireEvent.changeText(screen.getByTestId('reason-input'), 'private');
  const confirm = pressHandler('reason-confirm-btn');
  await fireEvent.press(screen.getByTestId('reason-cancel-btn'));
  await act(async () => { (Alert.alert as jest.Mock).mock.calls.at(-1)![2].find((b: { text: string }) => b.text === 'Stop').onPress(); });
  await fireEvent.press(screen.getByTestId('modq-dismissed-' + R1));
  await act(async () => { confirm(); });
  expect(screen.getByTestId('reason-input').props.value).toBe('');
  expect(posts()).toHaveLength(0);
});

it('serializes repeated taps and allows the same decision for a different report', async () => {
  const result = deferredReply<Reply>();
  responder = call => {
    if (call.init?.method !== 'POST') return {status:200, body:{page:1,total:2,reports:[row(R1),row(R2)]}};
    if (call.url.includes(R1)) return result.promise;
    return {status:200, body:{report:{id:R2,status:'reviewing'},audit:null}};
  };
  await render(<ModerationReportsScreen />);
  await screen.findByTestId('modq-reviewing-'+R1);
  const tap = pressHandler('modq-reviewing-'+R1);
  await act(async () => { tap(); tap(); });
  expect(posts()).toHaveLength(1);
  await act(async () => { result.resolve({status:200,body:{report:{id:R1,status:'reviewing'},audit:null}}); });
  await act(async () => { tap(); });
  expect(posts()).toHaveLength(1);
  await fireEvent.press(screen.getByTestId('modq-reviewing-'+R2));
  await waitFor(() => expect(screen.getByTestId('modq-status-'+R2).props.children).toBe('reviewing'));
  expect(posts()).toHaveLength(2);
});

it.each(['moderation','legacy'])('clears %s reasons in background and rechecks access on return', async kind => {
  const listener = jest.spyOn(AppState, 'addEventListener');
  const active = (state: 'active' | 'background') => act(async () => {
    for (const [type, handle] of listener.mock.calls) if (type === 'change') handle(state);
  });
  let allowed = true;
  const modern = kind === 'moderation';
  responder = () => allowed ? list(modern ? row(R1) : legacy(R1)) : {status:403,body:{}};
  await render(modern ? <ModerationReportsScreen /> : <ContentReportsScreen />);
  const button = (modern ? 'modq-actioned-' : 'resolve-report-') + R1;
  await fireEvent.press(await screen.findByTestId(button));
  await fireEvent.changeText(screen.getByTestId('reason-input'), 'sensitive');
  const submit = pressHandler('reason-confirm-btn');
  await active('background');
  expect(screen.queryByTestId(button)).toBeNull();
  expect(screen.queryByTestId('reason-input')).toBeNull();
  allowed = false;
  await active('active');
  await screen.findByTestId(modern ? 'modq-error' : 'content-reports-error');
  await act(async () => { submit(); });
  expect(gets()).toHaveLength(2);
  expect(posts()).toHaveLength(0);
});

it.each(['skipped_no_owner','skipped_owner_lookup_failed'])('retains legacy closure and announces %s', async audit => {
  responder = call => call.init?.method === 'POST'
    ? {status:200,body:{report:{id:R1,status:'dismissed'},audit}}
    : list(legacy(R1));
  await render(<ContentReportsScreen />);
  await fireEvent.press(await screen.findByTestId('dismiss-report-'+R1));
  await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
  await screen.findByText('dismissed');
  expect(Alert.alert).toHaveBeenCalledWith('Report closed without a user audit', expect.any(String));
  expect(posts()).toHaveLength(1);
});

it('never labels an older server’s open-only response as All', async () => {
  responder = () => list(legacy(R1));
  await render(<ContentReportsScreen />);
  await screen.findByTestId('resolve-report-'+R1);
  await fireEvent.press(screen.getByText('All'));
  await screen.findByTestId('content-reports-error');
  expect(screen.queryByTestId('resolve-report-'+R1)).toBeNull();
});

it.each(['valid','overlap','wrong page','shifted total'])('checks page continuity and carries incomplete warnings on a %s second page', async kind => {
  const reports = Array.from({length:30}, (_, i) => row('report-' + i));
  const result = deferredReply<Reply>();
  responder = call => call.url.includes('page=2') ? result.promise :
    {status:200,body:{reports,page:1,total:31,snapshotsUnavailableFor:['post']}};
  await render(<ModerationReportsScreen />);
  const next = (await screen.findByTestId('modq-list')).props.onEndReached;
  await act(async () => { next(); next(); });
  expect(gets()).toHaveLength(2);
  await act(async () => { result.resolve({status:200,body:{
    reports: kind === 'shifted total' ? [] : [kind === 'overlap' ? reports[0] : row(R1)], page:kind === 'wrong page' ? 3 : 2,
    total:kind === 'shifted total' ? 30 : 31,capturedContentUnavailable:true,
  }}); });
  if (kind === 'valid') {
    expect(screen.getByTestId('modq-list').props.data).toHaveLength(31);
    expect(screen.getByText(/post, captured content/)).toBeTruthy();
  } else {
    await screen.findByTestId('modq-error');
    expect(screen.queryByTestId('modq-list')).toBeNull();
  }
});

it('rejects an unreadable capture before rendering or acting on a partial report', async () => {
  responder = () => list(row(R1, { captured_content: { state: 'captured', capture: null } }));
  await render(<ModerationReportsScreen />);
  await screen.findByTestId('modq-error');
  expect(screen.queryByTestId('modq-row-' + R1)).toBeNull();
  expect(posts()).toHaveLength(0);
});

// NOTE: intentional stub — the shared one leaves out whether a picture may stay on the device, and that a screen reader finds it.
jest.mock('expo-image', () => ({ Image: (props: object) => jest.requireActual('react').createElement(jest.requireActual('react-native').View, props) }));
describe('the photos of a report', () => {
  const URL = (n: number) => `https://storage.test/${n}.jpg?token=t`;
  const photoCalls = () => calls.filter((c) => c.url.endsWith(`/api/admin/moderation/reports/${R1}/photos`));
  /** The queue with one report that has `count` photos; `answer` is what the photo door says. */
  async function show(count: number | undefined, answer: () => Reply | Promise<Reply>) {
    responder = (c) => (c.url.endsWith('/photos') ? answer() : { status: 200, body: { reports: [row(R1, count === undefined ? {} : { photos: count })], total: 1, page: 1 } });
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
  }
  const press = (name: string) => act(async () => { fireEvent.press(screen.getByRole('button', { name })); });
  const pictures = () => screen.queryAllByRole('image').map((p) => p.props.accessibilityLabel);

  it('are asked for only when the moderator wants to see them, and go again', async () => {
    await show(2, () => ({ status: 200, body: { photos: [{ state: 'ok', url: URL(1) }, { state: 'ok', url: URL(2) }] } }));
    expect([photoCalls().length, pictures()]).toEqual([0, []]);
    await press('Show 2 photos of this report');
    expect([photoCalls().length, pictures()]).toEqual([1, ['Photo 1 of 2 of this report', 'Photo 2 of 2 of this report']]);
    expect(screen.getByTestId('report-photo-0').props.source).toBe(URL(1));
    expect(screen.getByTestId('report-photo-0').props.cachePolicy).toBe('none'); // a private photo does not stay on the device
    await press('Hide 2 photos of this report');
    expect(pictures()).toEqual([]);
  });

  it('one that is gone, unreadable or not the reporter\u2019s says so', async () => {
    await show(3, () => ({ status: 200, body: { photos: [{ state: 'gone' }, { state: 'unavailable' }, { state: 'not_opened' }] } }));
    await press('Show 3 photos of this report');
    for (const words of [/no longer exists/, /could not be read right now/, /not a photo the reporter uploaded/]) expect(screen.getByText(words)).toBeTruthy();
    expect(pictures()).toEqual([]);
  });

  it.each([
    ['the server refuses', () => ({ status: 503, body: { error: 'degraded_unavailable' } })],
    ['the answer is not understood', () => ({ status: 200, body: { photos: [{ state: 'ok', url: 'javascript:alert(1)' }] } })],
  ])('when %s, the moderator reads it and can try again', async (_what, answer) => {
    let first = true;
    await show(1, () => { const now = first; first = false; return now ? answer() : { status: 200, body: { photos: [{ state: 'ok', url: URL(1) }] } }; });
    await press('Show photo of this report');
    expect([screen.getByRole('alert').props.children, pictures()]).toEqual(['The photos could not be loaded. Try again.', []]);
    await press('Show photo of this report');
    expect([screen.queryByRole('alert'), pictures()]).toEqual([null, ['Photo of this report']]);
  });

  it('an address that has run out is told, and asked for anew', async () => {
    await show(1, () => ({ status: 200, body: { photos: [{ state: 'ok', url: URL(photoCalls().length) }] } }));
    await press('Show photo of this report');
    await act(async () => { fireEvent(screen.getByTestId('report-photo-0'), 'error', { nativeEvent: { error: '400' } }); });
    expect([pictures(), screen.getByRole('alert').props.children]).toEqual([[], 'The photos could not be loaded. Try again.']);
    await press('Show photo of this report');
    expect([photoCalls().length, pictures()]).toEqual([2, ['Photo of this report']]);
  });

  it('two quick presses ask once, and the button says that it is busy', async () => {
    let answer: (r: Reply) => void = () => {};
    await show(1, () => new Promise<Reply>((resolve) => { answer = resolve; }));
    const button = () => screen.getByRole('button', { name: 'Show photo of this report' });
    await act(async () => { const twice = button(); fireEvent.press(twice); fireEvent.press(twice); });
    expect(photoCalls()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Show photo of this report', busy: true, disabled: true })).toBeTruthy();
    await act(async () => { answer({ status: 200, body: { photos: [{ state: 'ok', url: URL(1) }] } }); });
    expect(pictures()).toEqual(['Photo of this report']);
  });

  it.each([['has none', 0], ['comes from an older server', undefined]])('a report that %s shows no button', async (_what, count) => {
    await show(count, () => ({ status: 200, body: { photos: [] } }));
    expect(screen.queryByTestId(`report-photos-${R1}`)).toBeNull();
  });
});

describe('the photos of a reported review', () => {
  const URL = (n: number) => `https://storage.test/review-${n}.jpg?token=t`;
  const asked = (door: string) => calls.filter((c) => c.url.endsWith(`/api/admin/moderation/reports/${R1}/${door}`)).length;
  const opened = (...photos: object[]) => ({ status: 200, body: { photos } });
  async function show(review: Record<string, unknown>, over: Record<string, unknown> = {}, answer = (_door: string): Reply => opened({ state: 'ok', url: URL(1) }, { state: 'ok', url: URL(2) })) {
    const reported = row(R1, { subject_type: 'review', subject_snapshot: { ...CONTRACT.review.subject_snapshot, ...review }, ...over });
    responder = (c) => (/photos$/.test(c.url) ? answer(c.url.split('/').pop()!) : list(reported));
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
  }
  const line = () => screen.getByTestId(`modq-snapshot-${R1}`).props.children;
  const press = (name: string) => act(async () => { fireEvent.press(screen.getByRole('button', { name })); });
  const pictures = () => screen.queryAllByRole('image').map((p) => [p.props.accessibilityLabel, p.props.source]);

  it.each(['published', 'hidden', 'removed'])('%s: the row says that there are photos, and they open when the moderator asks', async (reviewState) => {
    await show({ reviewState });
    expect([line(), screen.getByTestId(`modq-subject-state-${R1}`).props.children]).toEqual(['1 of 5 stars · the reported review text · 2 photos', `Review: ${reviewState}`]);
    expect([asked('review-photos'), pictures()]).toEqual([0, []]);
    await press('Show 2 photos of this review');
    expect(pictures()).toEqual([['Photo 1 of 2 of this review', URL(1)], ['Photo 2 of 2 of this review', URL(2)]]);
    expect([asked('review-photos'), asked('photos')]).toEqual([1, 0]);
    expect(screen.getByTestId('review-photo-0').props.cachePolicy).toBe('none');
    await press('Hide 2 photos of this review');
    expect(pictures()).toEqual([]);
  });

  it('a row with a photo of the reporter too tells the two apart, in what is seen and in what opens', async () => {
    await show({ photoCount: 1 }, { photos: 1 }, (door) => opened({ state: 'ok', url: URL(door === 'photos' ? 1 : 2) }));
    expect([screen.getByText('Show photo of this report'), screen.getByText('Show photo of this review')].every(Boolean)).toBe(true);
    await press('Show photo of this review');
    expect(pictures()).toEqual([['Photo of this review', URL(2)]]);
    await press('Show photo of this report');
    expect(pictures()).toEqual([['Photo of this review', URL(2)], ['Photo of this report', URL(1)]]);
  });

  it('a file that the author did not upload is said to be closed', async () => {
    await show({ photoCount: 1 }, {}, () => opened({ state: 'not_opened' }));
    await press('Show photo of this review');
    expect(screen.getByText('This is not a photo the author uploaded, so it is not opened here.')).toBeTruthy();
    expect(pictures()).toEqual([]);
  });

  it.each([['has none', 0], ['comes from an older server', undefined]])('a review that %s shows no button and no number', async (_what, photoCount) => {
    await show({ photoCount });
    expect(line()).toBe('1 of 5 stars · the reported review text');
    expect(screen.queryByTestId(`review-photos-${R1}`)).toBeNull();
  });

  it('a review with nothing but a photo says so, and the copy from the time of the report has its own number', async () => {
    const { state: _state, ...then } = CONTRACT.review.subject_snapshot;
    await show({ excerpt: null, rating: null, photoCount: 1 }, { captured_content: { state: 'captured', capture: { capture_state: 'ok', snapshot: then, captured_at: '2026-10-05T10:00:00.000Z' } } });
    expect(line()).toBe('1 photo');
    expect(screen.getByTestId(`modq-captured-${R1}`).props.children).toBe('When reported: 1 of 5 stars · the reported review text · 2 photos');
  });
});

describe('a reported story, highlight, memory or shared moment', () => {
  const PHOTO = 'https://storage.test/page.jpg?token=t', VIDEO = 'https://storage.test/page.mp4?token=t';
  const asked = (door: string) => calls.filter((c) => c.url.endsWith(`/api/admin/moderation/reports/${R1}/${door}`)).length;
  const opened = (body: object): Reply => ({ status: 200, body: { photos: [], videos: [], more: false, ...body } });
  async function show(key: string, over: Record<string, unknown> = {}, answer = (): Reply => opened({})) {
    const { subject_type, subject_snapshot } = CONTRACT[key];
    const reported = row(R1, { subject_type, subject_snapshot, ...over });
    responder = (c) => (/photos$/.test(c.url) ? answer() : list(reported));
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${R1}`);
  }
  const press = (name: string) => act(async () => { fireEvent.press(screen.getByRole('button', { name })); });
  const offers = (name: string | RegExp) => screen.queryByRole('button', { name }) !== null;

  it.each([
    ['story', 'Story', 'story'], ['highlight', 'Highlight', 'highlight'], ['memory', 'Memory', 'memory'], ['shared_moment', 'Shared Moment', 'shared moment'],
  ])('%s: the row names it, and what it shows opens when the moderator asks', async (key, name, noun) => {
    await show(key, {}, () => opened({ photos: [{ state: 'ok', url: PHOTO, words: 'what stands beside it' }], videos: [{ state: 'ok', url: VIDEO, words: null }] }));
    expect([screen.getByTestId(`modq-kind-${R1}`).props.children, asked('content-photos')]).toEqual([name, 0]);
    await press(`Show photos and videos of this ${noun}`);
    expect([asked('content-photos'), asked('photos'), asked('review-photos')]).toEqual([1, 0, 0]);
    expect(screen.getByRole('image', { name: `Photo of this ${noun}` }).props.source).toBe(PHOTO);
    expect(screen.getByText('“what stands beside it”')).toBeTruthy();
    expect(offers(`Play video of this ${noun}`)).toBe(true);
  });

  it.each(['memory_removed', 'highlight_of_a_post', 'not_found', 'unavailable', 'post', 'media'])('%s: there is nothing of this to open', async (key) => {
    await show(key);
    expect(offers(/photos and videos/)).toBe(false);
  });

  it.each([
    ['the server refuses', { status: 404, body: { error: 'not_found' } }],
    ['the answer is not understood', { status: 200, body: { photos: [{ state: 'ok', url: 'http://storage.test/open.jpg' }], videos: [], more: false } }],
  ])('when %s, the moderator reads it and can try again', async (_what, answer) => {
    let first = true;
    await show('story', {}, () => { const now = first; first = false; return now ? answer : opened({ photos: [{ state: 'ok', url: PHOTO, words: null }] }); });
    await press('Show photos and videos of this story');
    expect([screen.getByRole('alert').props.children, screen.queryAllByRole('image').length]).toEqual(['The photos and videos could not be loaded. Try again.', 0]);
    await press('Show photos and videos of this story');
    expect([screen.queryByRole('alert'), screen.queryAllByRole('image').length]).toEqual([null, 1]);
  });

  it.each(['story', 'highlight', 'memory', 'shared_moment'])('%s: the row leads to the page that takes it down', async (kind) => {
    const push = jest.spyOn(router, 'push').mockImplementation(() => {});
    await show(kind);
    await press('Inspect content removal…');
    expect(push.mock.calls).toEqual([[{ pathname: '/admin/reported-content', params: { reportId: R1, subjectType: kind, subjectId: 'p1' } }]]);
    push.mockRestore();
  });

  it('what has been taken down already, or stands under a closed report, is not offered to be taken down', async () => {
    await show('memory_removed');
    expect([screen.getByTestId(`modq-subject-state-${R1}`).props.children, offers('Inspect content removal…')]).toEqual(['Memory: removed', false]);
    await cleanup();
    await show('story', { status: 'dismissed' });
    expect(offers('Inspect content removal…')).toBe(false);
  });
});
import { router } from 'expo-router'; // at the foot, so that no cited line moves
