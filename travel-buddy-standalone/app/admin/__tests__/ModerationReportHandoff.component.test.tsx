import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen, userEvent, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';

let mockRole: string | null = 'admin';
let mockAdmin = 'operator-one';
let mockParams: Record<string, string | string[] | undefined> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { ...jest.requireActual('expo-router').router, push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, {
    get(target, property, receiver) {
      if (property === 'Modal') {
        const react = jest.requireActual<typeof import('react')>('react');
        return ({ children, visible }: { children: React.ReactNode; visible?: boolean }) => visible ? react.createElement(target.View, null, children) : null;
      }
      return Reflect.get(target, property, receiver);
    },
  });
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useRequireAdmin', () => ({
  ...jest.requireActual('../../../src/hooks/useRequireAdmin'),
  useRequireAdmin: jest.fn(),
}));
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: true, loading: false, roleLoaded: mockRole !== null, role: mockRole, userId: mockAdmin }),
}));
jest.mock('../../../src/services/apiToken', () => ({
  ...jest.requireActual('../../../src/services/apiToken'),
  freshToken: jest.fn(async () => require('../../../src/services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken(mockAdmin, 'initial')),
}));

// NOTE: intentionally exhaustive — synthetic SDK events, real request owner checks.
jest.mock('../../../src/lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { freshToken } from '../../../src/services/apiToken.ts';

import ModerationReportsScreen from '../moderation-reports';
import UserModerationScreen from '../user-moderation';
import { banUser, restrictUser, suspendUser, warnUser } from '../../../src/services/adminUsers';

const REPORT_ONE = 'aaaaaaaa-0000-4000-8000-000000000001';
const REPORT_TWO = 'aaaaaaaa-0000-4000-8000-000000000002';
const USER_ONE = 'bbbbbbbb-0000-4000-8000-000000000001';
const USER_TWO = 'bbbbbbbb-0000-4000-8000-000000000002';
const CONTENT_ID = 'cccccccc-0000-4000-8000-000000000001';
const REASON = 'Reviewed the reported conduct';
const originalFetch = globalThis.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
type Call = { url: URL; init?: RequestInit };
type Reply = { status: number; body: unknown };
let calls: Call[] = [];
let unexpected: string[] = [];
let respond: (call: Call) => Reply | Promise<Reply>;
let reports: ReturnType<typeof report>[] = [];

function report(overrides: Record<string, unknown> = {}) {
  return {
    id: REPORT_ONE, subject_type: 'post', subject_id: CONTENT_ID, subject_user_id: USER_ONE,
    reporter_id: USER_TWO, category: 'harassment', details: 'private report details',
    status: 'open', created_at: '2026-10-16T10:00:00Z', resolved_at: null,
    subject_snapshot: { state: 'ok', excerpt: 'reported text' }, ...overrides,
  };
}

function summary(userId: string) {
  return {
    profile: { id: userId, handle: userId === USER_ONE ? 'first' : 'second', display_name: userId === USER_ONE ? 'First User' : 'Second User', account_status: 'active', role: 'user', verified: false, created_at: '2026-01-01' },
    accessSnapshot: { checkedAt: '2026-12-01T00:00:00Z', restriction: { kind: 'none' }, interactionsRestricted: false },
    accountStates: [], moderationActions: [], reportsReceived: [], reportsFiled: [], trustRestrictions: [],
    blockCount: 0, muteCount: 0, restrictCount: 0,
  };
}

function defaultReply(call: Call): Reply {
  if (call.url.pathname === '/api/admin/moderation/reports' && call.init?.method !== 'POST') {
    return { status: 200, body: { reports, total: reports.length, page: 1 } };
  }
  if (call.url.pathname === '/api/admin/users') {
    return { status: 200, body: { profile: summary(call.url.searchParams.get('handle') === 'second' ? USER_TWO : USER_ONE).profile } };
  }
  for (const userId of [USER_ONE, USER_TWO]) {
    if (call.url.pathname === `/api/admin/users/${userId}/summary`) return { status: 200, body: summary(userId) };
    if (call.init?.method === 'POST' && ['warn', 'restrict', 'suspend', 'ban', 'restore'].some((slug) => call.url.pathname === `/api/admin/users/${userId}/${slug}`)) {
      const slug = call.url.pathname.split('/').at(-1)!;
      if (slug === 'warn') return { status: 201, body: { action: { target_user_id: userId, action_type: 'warn',
        reason: body(call).reason, performed_by: mockAdmin, created_at: '2026-12-01T00:00:00Z' } } };
      return { status: 200, body: { ok: true, [slug === 'ban' ? 'banned' : slug + (slug === 'restore' ? 'd' : 'ed')]: true,
        sessionLock: slug === 'restore' ? 'unlocked' : 'locked' } };
    }
  }
  unexpected.push(`${call.init?.method ?? 'GET'} ${call.url}`);
  throw new Error('Unconfigured request denied');
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  mockRole = 'admin';
  mockAdmin = 'operator-one';
  setDiscoveryViewerFromSession(mockAdmin);
  seedObservedOwnerSession(mockAdmin, 'initial');
  mockParams = {};
  calls = [];
  unexpected = [];
  reports = [report()];
  respond = defaultReply;
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  globalThis.fetch = jest.fn(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://api.test') {
      unexpected.push(String(url));
      throw new Error('External request denied');
    }
    const call = { url, init };
    calls.push(call);
    const reply = await respond(call);
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, headers: { get: () => null }, json: async () => reply.body } as unknown as Response;
  });
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  expect(unexpected).toEqual([]);
  expect(calls.some((call) => call.url.pathname.endsWith('/review'))).toBe(false);
  jest.restoreAllMocks();
  globalThis.fetch = originalFetch;
});
afterAll(() => {
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

const posts = () => calls.filter((call) => call.init?.method === 'POST');
const body = (call: Call) => JSON.parse(String(call.init?.body));

async function linkedScreen(reportId = REPORT_ONE, userId = USER_ONE) {
  mockParams = { reportId, userId };
  const view = await render(<UserModerationScreen />);
  await screen.findByTestId('action-warn');
  return view;
}

async function searchUser(handle = 'second') {
  await fireEvent.changeText(screen.getByTestId('user-search-input'), handle);
  await fireEvent.press(screen.getByTestId('user-search-btn'));
  await screen.findByText(handle === 'second' ? 'Second User' : 'First User');
}

function alertButton(label: string) {
  const buttons = jest.mocked(Alert.alert).mock.calls.at(-1)?.[2];
  const button = buttons?.find((entry) => entry.text === label);
  expect(button).toBeDefined();
  return button!;
}

async function chooseAction(slug = 'warn') {
  await fireEvent.press(screen.getByTestId(`action-${slug}`));
  if (slug === 'suspend' || slug === 'ban') await act(async () => { alertButton('Continue').onPress?.(); });
  await screen.findByTestId('reason-input');
}

async function confirmReason() {
  await fireEvent.changeText(screen.getByTestId('reason-input'), REASON);
  await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
}

describe('TV-4a report handoff — queue, real wrappers and mocked HTTP', () => {
  it('requires an explicit queue choice, carries only the report/user IDs, and does not enforce or close anything on navigation', async () => {
    const queue = await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${REPORT_ONE}`);
    expect(router.push).not.toHaveBeenCalled();
    expect(posts()).toEqual([]);
    await fireEvent.press(screen.getByTestId(`modq-moderate-${REPORT_ONE}`));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/admin/user-moderation', params: { reportId: REPORT_ONE, userId: USER_ONE } });
    expect(screen.getByTestId(`modq-status-${REPORT_ONE}`).props.children).toBe('open');
    const destination = jest.mocked(router.push).mock.calls[0][0];
    if (typeof destination === 'string') throw new Error('Expected a structured report handoff');
    mockParams = destination.params as typeof mockParams;
    await queue.unmount();
    await render(<UserModerationScreen />);
    await screen.findByText('First User');
    expect(screen.getByTestId('moderation-report-link').props.children).toEqual(expect.arrayContaining([REPORT_ONE]));
    expect(posts()).toEqual([]);
    await chooseAction();
    expect(posts()).toEqual([]);
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].url.pathname).toBe(`/api/admin/users/${USER_ONE}/warn`);
    expect(body(posts()[0])).toEqual({ reason: REASON, report_id: REPORT_ONE });
    await screen.findByTestId('action-warn');
  });

  it.each([
    { subject_user_id: null }, { subject_user_id: undefined }, { subject_user_id: '' },
    { subject_user_id: 'not-a-uuid' }, { subject_type: 'place' }, { subject_type: 'unknown' },
    { subject_type: 'user', subject_id: USER_TWO }, { status: 'dismissed' }, { status: 'actioned' },
    { id: 'not-a-report-uuid' },
  ])('offers no guessed or closed-report handoff for %j', async (overrides) => {
    reports = [report(overrides)];
    await render(<ModerationReportsScreen />);
    await screen.findByTestId(`modq-row-${reports[0].id}`);
    expect(screen.queryByTestId(`modq-moderate-${reports[0].id}`)).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
    expect(posts()).toEqual([]);
  });

  it.each([
    { subject_type: 'user', subject_id: USER_ONE, subject_user_id: null },
    { status: 'reviewing', subject_snapshot: { state: 'unavailable' } },
    { subject_snapshot: { state: 'ok', deleted: true, authorId: USER_TWO } },
    { subject_type: 'story' }, { subject_type: 'highlight' }, { subject_type: 'memory' }, { subject_type: 'shared_moment' },
  ])('uses only the direct user or recorded accountable user for %j', async (overrides) => {
    reports = [report(overrides)];
    await render(<ModerationReportsScreen />);
    await fireEvent.press(await screen.findByTestId(`modq-moderate-${REPORT_ONE}`));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/admin/user-moderation', params: { reportId: REPORT_ONE, userId: USER_ONE } });
    expect(posts()).toEqual([]);
  });

  it.each(['warn', 'restrict', 'suspend', 'ban'])('keeps the existing %s confirmation and sends the exact report_id', async (slug) => {
    await linkedScreen();
    await fireEvent.press(screen.getByTestId(`action-${slug}`));
    expect(posts()).toEqual([]);
    if (slug === 'suspend' || slug === 'ban') {
      expect(screen.queryByTestId('reason-input')).toBeNull();
      await act(async () => { alertButton('Continue').onPress?.(); });
    }
    await screen.findByTestId('reason-input');
    await confirmReason();
    if (slug === 'ban') { // a ban also says what it is for
      expect(posts()).toEqual([]);
      await fireEvent.press(screen.getByLabelText('Spam'));
      await fireEvent.press(screen.getByLabelText('Harassment'));
      expect(screen.getByLabelText('Spam').props.accessibilityState).toEqual({ checked: false });
      await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
    } else expect(screen.queryByText('What is the ban for?')).toBeNull();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].url.pathname).toBe(`/api/admin/users/${USER_ONE}/${slug}`);
    expect(body(posts()[0])).toEqual({ reason: REASON, report_id: REPORT_ONE, ...(slug === 'ban' && { offence: 'harassment' }) });
    await screen.findByTestId('action-warn');
  });

  it('does not offer an unlinked restore or unrelated action while a report is selected', async () => {
    await linkedScreen();
    for (const slug of ['restore', 'lift-profile-restrictions', 'restrict-bio', 'restrict-messaging', 'restrict-visibility', 'hide-posts']) {
      expect(screen.queryByTestId(`action-${slug}`)).toBeNull();
    }
  });

  it.each([403, 409, 503])('retains the selected report on HTTP %s; an explicit retry still sends it', async (status) => {
    respond = (call) => call.init?.method === 'POST' ? { status, body: { message: 'Report action refused; nothing changed' } } : defaultReply(call);
    await linkedScreen();
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Warn failed', 'Report action refused; nothing changed'));
    expect(posts()).toHaveLength(1);
    expect(screen.getByTestId('moderation-report-link')).toBeTruthy();
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts().map(body)).toEqual([{ reason: REASON, report_id: REPORT_ONE }, { reason: REASON, report_id: REPORT_ONE }]);
  });

  it('cancelling a reason makes no request and retains the visible handoff for a new explicit choice', async () => {
    await linkedScreen();
    await chooseAction();
    await fireEvent.press(screen.getByTestId('reason-cancel-btn'));
    expect(screen.queryByTestId('reason-input')).toBeNull();
    expect(posts()).toEqual([]);
    expect(screen.getByTestId('moderation-report-link')).toBeTruthy();
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(body(posts()[0]).report_id).toBe(REPORT_ONE);
  });

  it('cancelling the native confirmation does not enforce or silently remove the report', async () => {
    await linkedScreen();
    await fireEvent.press(screen.getByTestId('action-ban'));
    const continueOld = alertButton('Continue').onPress;
    await act(async () => { alertButton('Cancel').onPress?.(); });
    continueOld?.();
    await waitFor(() => expect(screen.queryByTestId('reason-input')).toBeNull());
    expect(screen.getByTestId('moderation-report-link')).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it('leaving the handoff invalidates a delayed native confirmation', async () => {
    const view = await linkedScreen();
    await fireEvent.press(screen.getByTestId('action-ban'));
    const continueOld = alertButton('Continue').onPress;
    await view.unmount();
    mockParams = {};
    await render(<UserModerationScreen />);
    continueOld?.();
    await waitFor(() => expect(screen.queryByTestId('reason-input')).toBeNull());
    expect(screen.queryByTestId('moderation-report-link')).toBeNull();
    expect(posts()).toEqual([]);
  });

  it('explicitly cancelling the handoff clears the target and invalidates a delayed native confirmation', async () => {
    await linkedScreen();
    await fireEvent.press(screen.getByTestId('action-ban'));
    const continueOld = alertButton('Continue').onPress;
    await fireEvent.press(screen.getByTestId('cancel-report-handoff'));
    continueOld?.();
    await waitFor(() => expect(screen.queryByTestId('reason-input')).toBeNull());
    expect(screen.queryByTestId('moderation-report-link')).toBeNull();
    expect(screen.queryByTestId('action-warn')).toBeNull();
    await searchUser();
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].url.pathname).toBe(`/api/admin/users/${USER_TWO}/warn`);
    expect(body(posts()[0])).toEqual({ reason: REASON });
  });

  it('switching the searched target clears linkage and invalidates a stale confirmation', async () => {
    await linkedScreen();
    await fireEvent.press(screen.getByTestId('action-suspend'));
    const continueOld = alertButton('Continue').onPress;
    await searchUser();
    continueOld?.();
    await waitFor(() => expect(screen.queryByTestId('reason-input')).toBeNull());
    expect(screen.queryByTestId('moderation-report-link')).toBeNull();
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].url.pathname).toBe(`/api/admin/users/${USER_TWO}/warn`);
    expect(body(posts()[0])).toEqual({ reason: REASON });
  });

  it('switching reports on the same user discards the old reason and sends only the newly selected report', async () => {
    const view = await linkedScreen();
    await chooseAction();
    await fireEvent.changeText(screen.getByTestId('reason-input'), 'old report reason');
    mockParams = { reportId: REPORT_TWO, userId: USER_ONE };
    await view.rerender(<UserModerationScreen />);
    await screen.findByTestId('action-warn');
    await waitFor(() => expect(posts()).toEqual([]));
    expect(screen.queryByTestId('reason-input')).toBeNull();
    await chooseAction();
    expect(screen.getByTestId('reason-input').props.value).toBe('');
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(body(posts()[0])).toEqual({ reason: REASON, report_id: REPORT_TWO });
  });

  it('a late summary for the previous handoff cannot replace the new target', async () => {
    let resolveOld!: (reply: Reply) => void;
    const held = new Promise<Reply>((resolve) => { resolveOld = resolve; });
    respond = (call) => call.url.pathname === `/api/admin/users/${USER_ONE}/summary` ? held : defaultReply(call);
    mockParams = { reportId: REPORT_ONE, userId: USER_ONE };
    const view = await render(<UserModerationScreen />);
    await waitFor(() => expect(calls.some((call) => call.url.pathname.endsWith(`${USER_ONE}/summary`))).toBe(true));
    mockParams = { reportId: REPORT_TWO, userId: USER_TWO };
    await view.rerender(<UserModerationScreen />);
    await screen.findByText('Second User');
    await act(async () => { resolveOld({ status: 200, body: summary(USER_ONE) }); });
    await waitFor(() => expect(screen.queryByText('First User')).toBeNull());
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].url.pathname).toBe(`/api/admin/users/${USER_TWO}/warn`);
    expect(body(posts()[0]).report_id).toBe(REPORT_TWO);
  });

  it('a late refused action does not replace the new handoff or offer an unlinked retry', async () => {
    let resolveOld!: (reply: Reply) => void;
    const held = new Promise<Reply>((resolve) => { resolveOld = resolve; });
    respond = (call) => call.init?.method === 'POST' ? held : defaultReply(call);
    const view = await linkedScreen();
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(1));
    mockParams = { reportId: REPORT_TWO, userId: USER_TWO };
    await view.rerender(<UserModerationScreen />);
    await screen.findByText('Second User');
    await act(async () => { resolveOld({ status: 409, body: { message: 'old report closed' } }); });
    await waitFor(() => expect(screen.getByTestId('moderation-report-link').props.children).toEqual(expect.arrayContaining([REPORT_TWO])));
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(1);
    expect(body(posts()[0]).report_id).toBe(REPORT_ONE);
  });

  it('a late standalone lookup cannot replace the newly searched target', async () => {
    let resolveOld!: (reply: Reply) => void;
    const held = new Promise<Reply>((resolve) => { resolveOld = resolve; });
    respond = (call) => call.url.pathname === '/api/admin/users' && call.url.searchParams.get('handle') === 'first' ? held : defaultReply(call);
    await linkedScreen();
    await fireEvent.changeText(screen.getByTestId('user-search-input'), 'first');
    await userEvent.press(screen.getByTestId('user-search-btn'));
    await waitFor(() => expect(calls.some((call) => call.url.searchParams.get('handle') === 'first')).toBe(true));
    await searchUser();
    await act(async () => { resolveOld({ status: 200, body: { profile: summary(USER_ONE).profile } }); });
    expect(screen.queryByText('First User')).toBeNull();
    expect(screen.queryByTestId('moderation-report-link')).toBeNull();
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].url.pathname).toBe(`/api/admin/users/${USER_TWO}/warn`);
    expect(body(posts()[0])).toEqual({ reason: REASON });
  });

  it('a completed linked action cannot reload the old target after a new standalone search', async () => {
    let resolveOld!: (reply: Reply) => void;
    const held = new Promise<Reply>((resolve) => { resolveOld = resolve; });
    respond = (call) => call.init?.method === 'POST' ? held : defaultReply(call);
    await linkedScreen();
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(1));
    await searchUser();
    expect(screen.queryByTestId('moderation-report-link')).toBeNull();
    await act(async () => { resolveOld({ status: 200, body: { ok: true } }); });
    expect(screen.queryByText('First User')).toBeNull();
    expect(calls.filter((call) => call.url.pathname.endsWith(`${USER_ONE}/summary`))).toHaveLength(1);
    expect(body(posts()[0]).report_id).toBe(REPORT_ONE);
    respond = defaultReply;
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1].url.pathname).toBe(`/api/admin/users/${USER_TWO}/warn`);
    expect(body(posts()[1])).toEqual({ reason: REASON });
  });

  it('can display older history without inferring access from profile status', async () => {
    const created_at = '2026-01-01T00:00:00Z';
    const report = { id: 'report', reason_code: 'test_report', status: 'open', created_at };
    respond = () => ({ status: 200, body: {
      ...summary(USER_ONE), accessSnapshot: undefined,
      accountStates: [{ state: 'restricted', created_at }],
      moderationActions: [{ id: 'action', action_type: 'test_warning', created_at }],
      reportsReceived: [report], reportsFiled: [report],
      trustRestrictions: [{ id: 'trust', restriction_type: 'restricted_activity' }],
    } });
    mockParams = { reportId: REPORT_ONE, userId: USER_ONE };
    await render(<UserModerationScreen />);
    await screen.findByText('Access unknown');
    expect(screen.getByText('Test warning')).toBeTruthy();
    expect(screen.getByText('Test report')).toBeTruthy();
    expect(screen.getByText('Open')).toBeTruthy();
    expect(screen.getByText('Restricted activity')).toBeTruthy();
  });

  it.each([
    { status: 200, body: summary(USER_TWO) },
    { status: 200, body: { ...summary(USER_ONE), accountStates: null } },
    { status: 200, body: { ...summary(USER_ONE), moderationActions: [{ id: 'invalid' }] } },
    { status: 200, body: { ...summary(USER_ONE), reportsReceived: [null] } },
    { status: 200, body: { ...summary(USER_ONE), accessSnapshot: { restriction: { kind: 'none' } } } },
    { status: 200, body: { ...summary(USER_ONE), muteCount: null } },
    { status: 503, body: { message: 'Summary unavailable' } },
  ])('a refused or wrong-user summary disables actions and preserves linkage on retry: %j', async (reply) => {
    respond = (call) => call.url.pathname.endsWith('/summary') ? reply : defaultReply(call);
    mockParams = { reportId: REPORT_ONE, userId: USER_ONE };
    await render(<UserModerationScreen />);
    await screen.findByTestId('user-search-error');
    expect(screen.queryByTestId('action-warn')).toBeNull();
    expect(posts()).toEqual([]);
    expect(screen.getByTestId('moderation-report-link')).toBeTruthy();
    respond = defaultReply;
    await fireEvent.press(screen.getByTestId('retry-user-summary'));
    await screen.findByTestId('action-warn');
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(body(posts()[0]).report_id).toBe(REPORT_ONE);
  });

  it.each([
    { reportId: REPORT_ONE }, { userId: USER_ONE }, { reportId: '', userId: USER_ONE },
    { reportId: [REPORT_ONE, REPORT_TWO], userId: USER_ONE }, { reportId: REPORT_ONE, userId: 'bad' },
  ])('refuses malformed handoff parameters instead of silently treating them as standalone: %j', async (params) => {
    mockParams = params;
    await render(<UserModerationScreen />);
    await screen.findByTestId('user-search-error');
    expect(screen.queryByTestId('action-warn')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('preserves standalone moderation and its existing action choices without report_id', async () => {
    await render(<UserModerationScreen />);
    await searchUser('first');
    expect(screen.getByTestId('action-restore')).toBeTruthy();
    expect(screen.getByTestId('action-hide-posts')).toBeTruthy();
    await chooseAction();
    await confirmReason();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(body(posts()[0])).toEqual({ reason: REASON });
    await screen.findByTestId('action-warn');
  });
});

describe('TV-4a action transport', () => {
  it.each([
    ['warn', () => warnUser(USER_ONE, REASON, REPORT_ONE)],
    ['restrict', () => restrictUser(USER_ONE, REASON, REPORT_ONE)],
    ['ban', () => banUser(USER_ONE, REASON, REPORT_ONE)],
    ['suspend', () => suspendUser(USER_ONE, REASON, undefined, REPORT_ONE)],
  ] as const)('%s sends report_id, never a camelCase transport key', async (slug, invoke) => {
    await invoke();
    expect(posts()).toHaveLength(1);
    expect(posts()[0].url.pathname).toBe(`/api/admin/users/${USER_ONE}/${slug}`);
    expect(body(posts()[0])).toEqual({ reason: REASON, report_id: REPORT_ONE });
  });

  it('keeps the suspension expiry argument and standalone body compatible', async () => {
    const expiresAt = '2030-01-01T00:00:00Z';
    await suspendUser(USER_ONE, REASON, expiresAt, REPORT_ONE);
    await suspendUser(USER_ONE, REASON, expiresAt);
    await warnUser(USER_ONE, null);
    expect(posts().map(body)).toEqual([
      { reason: REASON, expires_at: expiresAt, report_id: REPORT_ONE },
      { reason: REASON, expires_at: expiresAt }, { reason: null },
    ]);
  });
});

describe('account correction authority', () => {
  it.each([null, 'member'])('withholds the form and does not issue a summary read with role %s', async role => {
    mockRole = role;
    mockParams = { userId: USER_ONE, reportId: REPORT_ONE };
    await render(<UserModerationScreen />);
    expect(calls.length).toBe(0);
    expect(screen.queryByTestId('user-search-input')).toBeNull();
  });

  it('retires an open reason when the same operator changes session', async () => {
    await linkedScreen();
    await chooseAction();
    await act(async () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(mockAdmin, 'replacement')); });
    expect(screen.queryByTestId('reason-input')).toBeNull();
    expect(screen.queryByText('First User')).toBeNull();
    expect(posts().length).toBe(0);
  });

  it('will not dispatch a confirmation after operator replacement during token refresh', async () => {
    await linkedScreen();
    await chooseAction();
    let finish!: (token: string) => void;
    jest.mocked(freshToken).mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
    await confirmReason();
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => {
      mockAdmin = 'operator-two';
      setDiscoveryViewerFromSession(mockAdmin);
      const session = seedObservedOwnerSession(mockAdmin, 'initial');
      finish(session.access_token);
    });
    expect(posts().length).toBe(0);
  });

  it('shows the server restriction instead of an active profile badge', async () => {
    respond = call => ({ status: 200, body: { ...summary(USER_ONE), accessSnapshot: {
      ...summary(USER_ONE).accessSnapshot, restriction: { kind: 'suspended', until: null },
    } } });
    await linkedScreen();
    expect(screen.getByText('suspended')).toBeTruthy();
    expect(screen.queryByText('active')).toBeNull();
  });

  it.each([{ ok: true }, { action: { target_user_id: USER_TWO, performed_by: 'operator-one', action_type: 'warn' } }])(
    'does not confirm or replay a warning with an incomplete receipt %j', async receipt => {
      respond = call => call.init?.method === 'POST' ? { status: 201, body: receipt } : defaultReply(call);
      await linkedScreen();
      await chooseAction();
      await confirmReason();
      await screen.findByTestId('retry-user-summary');
      expect(screen.queryByTestId('action-warn')).toBeNull();
      await fireEvent.press(screen.getByTestId('retry-user-summary'));
      await screen.findByTestId('action-warn');
      expect(posts()).toHaveLength(1);
    });

  it('shows a partial result if a suspension landed but its sign-in lock failed', async () => {
    respond = call => call.init?.method === 'POST'
      ? { status: 200, body: { ok: true, suspended: true, sessionLock: 'failed', expiresAt: null } } : defaultReply(call);
    await linkedScreen();
    await chooseAction('suspend');
    await confirmReason();
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Sign-in lock not confirmed', expect.any(String)));
    expect(posts()).toHaveLength(1);
  });
});

it('removes the account after the API denies the operator admin access', async () => {
  respond = call => call.init?.method === 'POST'
    ? { status: 403, body: { error: 'forbidden', message: 'Admin role required' } } : defaultReply(call);
  await linkedScreen();
  await chooseAction();
  await confirmReason();
  await waitFor(() => expect(screen.queryByText('First User')).toBeNull());
  expect(screen.queryByTestId('action-warn')).toBeNull();
  expect(posts()).toHaveLength(1);
});

it('an account without any name is @handle, once (291)', async () => {
  respond = async call => {
    const reply = await defaultReply(call), found = (reply.body as { profile?: object }).profile;
    return found ? { ...reply, body: { ...(reply.body as object), profile: { ...found, display_name: null, handle: 'lab_ana' } } } : reply;
  };
  await linkedScreen();
  expect(await screen.findAllByText('@lab_ana')).toHaveLength(1);
  expect(screen.queryByText('lab_ana')).toBeNull();
});

it('names a partial restore and reloads only the summary after a failed unlock', async () => {
  respond = call => call.init?.method === 'POST'
    ? { status: 502, body: { error: 'upstream_error', reason: 'restriction_lifted_unlock_failed' } } : defaultReply(call);
  await render(<UserModerationScreen />);
  await searchUser();
  await chooseAction('restore');
  await confirmReason();
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Restriction lifted, sign-in still locked', expect.any(String)));
  await waitFor(() => expect(calls.filter(c => c.url.pathname.endsWith('/summary'))).toHaveLength(2));
  expect(posts()).toHaveLength(1);
});

it('lifts the profile restrictions with an optional note, and believes only the receipt for it', async () => {
  let reply: Reply = { status: 200, body: { ok: true, profileRestrictionsLifted: true } };
  respond = call => call.init?.method === 'POST' ? reply : defaultReply(call);
  await render(<UserModerationScreen />);
  await searchUser('first');
  await chooseAction('lift-profile-restrictions');
  expect(screen.getByText(/The settings stay as they are until this person changes them/)).toBeTruthy();
  await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0].url.pathname).toBe(`/api/admin/users/${USER_ONE}/lift-profile-restrictions`);
  expect(body(posts()[0])).toEqual({ reason: null });
  await screen.findByTestId('action-lift-profile-restrictions');
  expect(Alert.alert).not.toHaveBeenCalled();

  reply = { status: 200, body: { ok: true } };
  await chooseAction('lift-profile-restrictions');
  await confirmReason();
  expect(await screen.findByText(/The change could not be confirmed/)).toBeTruthy();
});

it('says what restricting messaging stops, and what it does not, before it is sent', async () => {
  respond = call => call.init?.method === 'POST' ? { status: 200, body: { ok: true, messagingRestricted: true } } : defaultReply(call);
  await render(<UserModerationScreen />);
  await searchUser('first');
  await chooseAction('restrict-messaging');
  expect(screen.getByText(/can still reply, but cannot start new conversations/)).toBeTruthy();
  expect(posts()).toEqual([]);
  await confirmReason();
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0].url.pathname).toBe(`/api/admin/users/${USER_ONE}/restrict-messaging`);
});

it('says that a cleared bio is deleted and stays locked, before it is sent', async () => {
  respond = call => call.init?.method === 'POST' ? { status: 200, body: { ok: true, bioRestricted: true } } : defaultReply(call);
  await render(<UserModerationScreen />);
  await searchUser('first');
  await chooseAction('restrict-bio');
  expect(screen.getByText(/deleted for good, and this person cannot write a new one until you lift/)).toBeTruthy();
  expect(posts()).toEqual([]);
  await confirmReason();
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0].url.pathname).toBe(`/api/admin/users/${USER_ONE}/restrict-bio`);
});

it('requires a fresh summary before reusing a lost response', async () => {
  respond = call => {
    if (call.init?.method === 'POST') throw Error('fixture outage');
    return defaultReply(call);
  };
  await linkedScreen();
  await chooseAction();
  await confirmReason();
  await fireEvent.press(await screen.findByTestId('retry-user-summary'));
  await screen.findByTestId('action-warn');
  expect(posts()).toHaveLength(1);
});

describe('admin recovery of deactivated profiles', () => {
  const deactivationId = 'dddddddd-0000-4000-8000-000000000001';
  function installRecoveryReply(fail = false) {
    let active = false;
    respond = call => {
      if (call.url.pathname === `/api/admin/users/${USER_ONE}/summary`) {
        const record = summary(USER_ONE);
        return { status: 200, body: { ...record, profile: { ...record.profile, account_status: active ? 'active' : 'deactivated' }, accountStates: active ? [] : [{ id: deactivationId, state: 'deactivated', set_by: USER_TWO, created_at: '2020-01-01T00:00:00Z' }] } };
      }
      if (call.url.pathname === `/api/admin/users/${USER_ONE}/reactivate-profile`) {
        if (fail) return { status: 409, body: { message: 'Deactivation changed; refresh before retrying.' } };
        active = true; return { status: 200, body: { reactivated: true, alreadyReactivated: false } };
      }
      return defaultReply(call);
    };
  }
  it('requires a reason and sends the reviewed deactivation ID separately from lifting sanctions', async () => {
    installRecoveryReply(); await render(<UserModerationScreen />); await searchUser('first');
    expect(screen.getByText('Lift ban or suspension')).toBeTruthy();
    await chooseAction('reactivate-profile'); await fireEvent.press(screen.getByTestId('reason-confirm-btn')); expect(posts()).toHaveLength(0);
    await confirmReason(); await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].url.pathname).toBe(`/api/admin/users/${USER_ONE}/reactivate-profile`);
    expect(body(posts()[0])).toEqual({ reason: REASON, deactivationId });
    await waitFor(() => expect(screen.queryByTestId('action-reactivate-profile')).toBeNull());
  });
  it('keeps the profile recoverable control visible and reports a refused recovery', async () => {
    installRecoveryReply(true); await render(<UserModerationScreen />); await searchUser('first');
    await chooseAction('reactivate-profile'); await confirmReason(); await waitFor(() => expect(posts()).toHaveLength(1));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Reactivate profile failed', expect.any(String)));
    expect(screen.getByTestId('action-reactivate-profile')).toBeTruthy();
  });
});

describe('the administrator reads their own account', () => {
  it('says that reports about them are not shown, and neither "None" nor a number', async () => {
    respond = (call) => call.url.pathname === `/api/admin/users/${USER_ONE}/summary` ? { status: 200, body: { ...summary(USER_ONE), ownAccount: true } } : defaultReply(call);
    await render(<UserModerationScreen />);
    await searchUser('first');
    expect(await screen.findByText(/reports about you is only shown to other administrators/)).toBeTruthy();
    expect(screen.queryByText(/Reports about this user \(/)).toBeNull();
    // Another administrator restores it: a restore also clears what a moderation left on the trust score (owner, 2026-12-25).
    expect([screen.queryByTestId('action-restore') !== null, screen.queryByTestId('action-warn') !== null]).toEqual([false, true]);
    await searchUser('second');
    expect(await screen.findByText('Reports about this user (0)')).toBeTruthy();
    expect(screen.queryByText(/This is your own account/)).toBeNull();
    expect(screen.getByText('No moderation actions recorded.')).toBeTruthy();
    expect(screen.queryByTestId('action-restore') !== null).toBe(true);
  });
  it('says that the log leaves out why a measure was taken and how reports were answered', async () => {
    const action = { id: 'a1', action_type: 'message_limit', reason: null, performed_by: null, created_at: '2026-12-18T10:00:00Z' };
    const own = (moderationActions: object[]) => (call: Parameters<typeof defaultReply>[0]) => call.url.pathname === `/api/admin/users/${USER_ONE}/summary` ? { status: 200, body: { ...summary(USER_ONE), ownAccount: true, moderationActions } } : defaultReply(call);
    respond = own([]);
    await render(<UserModerationScreen />);
    await searchUser('first');
    expect(await screen.findByText(/Only measures are listed here\. Their reasons, and how reports about you were answered, are only shown to other administrators\./)).toBeTruthy();
    expect(screen.getByText('No measures on this account.')).toBeTruthy();
    respond = own([action]);
    await searchUser('first');
    expect(await screen.findByText('Message limit')).toBeTruthy();
    expect(screen.queryByText('No measures on this account.')).toBeNull();
  });
});
