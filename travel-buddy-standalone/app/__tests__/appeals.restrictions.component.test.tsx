/**
 * appeals.restrictions.component.test.tsx
 *
 * The Appeals screen shows a restricted person what is restricted, for how
 * long, and lets them appeal THAT restriction (OD-TRUST-4; lead ruling D-24;
 * migration 3933). Driven through the REAL appeals service; only `fetch` is
 * faked, plus the session the service reads its bearer token from.
 *
 *  R1 the server's sentence is shown verbatim, with its end ("Until …" / "Until it is reviewed").
 *  R2 a FAILED load says so — it is never shown as "no restrictions".
 *  R3 "Appeal this restriction" files an appeal whose target is that restriction.
 *  R4 an explicit empty list shows no restriction section at all.
 *  R5 an appeal is called submitted only when the server took it; a refused link says why, and nothing typed is lost.
 *
 * Run: pnpm --dir travel-buddy-standalone exec jest --runTestsByPath app/__tests__/appeals.restrictions.component.test.tsx
 */

import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — requireActual pulls native modules unavailable in jest-expo.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — requireActual would construct the real
// Supabase client, whose auto-refresh timer outlives the test environment.
jest.mock('../../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  authedClient: () => null,
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok', expires_at: Math.floor(Date.now() / 1000) + 3600 } } }),
      refreshSession: async () => ({ data: { session: { access_token: 'tok' } } }),
    },
  },
}));

let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));

// NOTE: intentionally exhaustive — the real handler calls Reanimated internals.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  NavBarFiller: () => null,
}));

// NOTE: intentionally exhaustive — only PlainBottomFiller is used in this screen;
// the real hook reads native inset measurements unavailable in jest.
jest.mock('../../src/hooks/useBottomInset', () => ({
  PlainBottomFiller: () => null,
}));

jest.mock('../../src/components/ui/KeyboardSafeView', () => {
  const R = require('react');
  const RN = require('react-native');
  return {
    ...jest.requireActual('../../src/components/ui/KeyboardSafeView'),
    KeyboardSafeView: ({ children }: { children: React.ReactNode }) => R.createElement(RN.View, null, children),
  };
});

import AppealsScreen from '../appeals';

const HOSTING = "You cannot host group trips, change a group trip's shared plan, or start or link public Trails. You also cannot be booked as a Buddy.";
const MESSAGING = 'You cannot start new conversations, propose changes to a group trip, submit public content (Trail suggestions, gems, community places), or have your posts boosted.';

type Reply = { status: number; body: unknown };
let restrictionsReply: Reply;
let posted: Array<Record<string, unknown>> = [];
const fetchMock = jest.fn();
let alertSpy: jest.SpyInstance;

function toResponse(r: Reply) {
  return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body } as unknown as Response;
}

beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test'; });

beforeEach(() => {
  mockParams = {};
  posted = [];
  restrictionsReply = {
    status: 200,
    body: { restrictions: [
      { id: 'r-host', type: 'hosting', summary: HOSTING, since: '2026-10-01T00:00:00Z', until: '2026-10-14T12:00:00Z', why: { shared: false }, appeal: {} },
      { id: 'r-msg', type: 'messaging', summary: MESSAGING, since: '2026-10-02T00:00:00Z', until: null, why: { shared: false }, appeal: {} },
    ] },
  };
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const u = new URL(url, 'http://api.test'); // the service reads its base URL at import time, so it may be relative here
    if (u.pathname === '/api/appeals/me/restrictions') return toResponse(restrictionsReply);
    if (u.pathname === '/api/appeals/me') return toResponse({ status: 200, body: { appeals: [], page: 1, limit: 20 } });
    if (u.pathname === '/api/appeals' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      posted.push(body);
      return toResponse({ status: 201, body: { id: 'ap-1', targetType: body.targetType, targetId: body.targetId, state: 'submitted', createdAt: '2026-10-06T00:00:00Z' } });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  (globalThis as any).fetch = fetchMock;
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => alertSpy.mockRestore());

describe('Appeals screen — the person\'s Trust restrictions (OD-TRUST-4)', () => {
  it.each([401, 403, 503])('does not call an unread appeal history empty after HTTP %s, and can retry', async (status) => {
    const originalFetch = fetchMock.getMockImplementation()!;
    let refuseHistory = true;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (new URL(url, 'http://api.test').pathname === '/api/appeals/me' && refuseHistory) {
        return toResponse({ status, body: { error: 'unavailable' } });
      }
      return originalFetch(url, init);
    });
    const ui = await render(<AppealsScreen />);
    await ui.findByText("We couldn't load your appeals right now.");
    expect(ui.queryByText('No appeals yet')).toBeNull();
    await ui.findByText(HOSTING);
    refuseHistory = false;
    await fireEvent.press(ui.getByLabelText('Retry appeal history'));
    await ui.findByText('No appeals yet');
    expect(ui.queryByText("We couldn't load your appeals right now.")).toBeNull();
    expect(posted).toEqual([]);
  });

  it.each([null, {}, { appeals: null }, { appeals: {} }])('treats malformed appeal history as unread, not empty: %p', async (body) => {
    const originalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      new URL(url, 'http://api.test').pathname === '/api/appeals/me'
        ? toResponse({ status: 200, body }) : originalFetch(url, init));
    const ui = await render(<AppealsScreen />);
    await ui.findByText("We couldn't load your appeals right now.");
    expect(ui.queryByText('No appeals yet')).toBeNull();
    expect(posted).toEqual([]);
  });

  it('R1 shows each restriction\'s sentence verbatim with its end', async () => {
    const ui = await render(<AppealsScreen />);
    await waitFor(() => expect(ui.getByText(HOSTING)).toBeTruthy());
    expect(ui.getByText(MESSAGING)).toBeTruthy();
    expect(ui.getByText('Until it is reviewed')).toBeTruthy();
    expect(ui.getAllByText(/^Until .*2026$/).length).toBe(1);
    expect(ui.getAllByText('Appeal this restriction').length).toBe(2);
  });

  it('R2 a failed load says so, and is never shown as "no restrictions"', async () => {
    const usual = restrictionsReply;
    restrictionsReply = { status: 503, body: { error: 'degraded_unavailable', message: 'try again' } };
    const ui = await render(<AppealsScreen />);
    await waitFor(() => expect(ui.getByText("We couldn't load your restrictions right now. Please try again shortly.")).toBeTruthy());
    expect(ui.queryByText('Appeal this restriction')).toBeNull();
    // A restriction that is not on the screen cannot be appealed, so the page can ask for them again.
    restrictionsReply = usual;
    await act(async () => { await fireEvent.press(ui.getByLabelText('Retry your restrictions')); });
    await waitFor(() => expect(ui.getAllByText('Appeal this restriction').length).toBe(2));
    expect(ui.queryByText("We couldn't load your restrictions right now. Please try again shortly.")).toBeNull();
  });

  it('R3 "Appeal this restriction" files an appeal targeting that restriction', async () => {
    const ui = await render(<AppealsScreen />);
    await waitFor(() => expect(ui.getByText(HOSTING)).toBeTruthy());
    await act(async () => { await fireEvent.press(ui.getAllByText('Appeal this restriction')[0]); });
    await act(async () => {
      await fireEvent.changeText(
        ui.getByPlaceholderText('Explain why you believe this decision was incorrect. Include any relevant context or details.'),
        'This restriction was applied in error.',
      );
    });
    await act(async () => { await fireEvent.press(ui.getByText('Submit Appeal')); });
    await waitFor(() => expect(posted.length).toBe(1));
    expect(posted[0]).toMatchObject({ targetType: 'trust_restriction', targetId: 'r-host' });
  });

  it.each([{}, { targetType: 'post' }, { targetId: 'missing' },
    { targetType: 'post', targetId: 'invalid' },
    { targetType: 'unknown', targetId: 'accd45a5-6197-4eb4-af94-3f802054a9de' },
  ])('never offers a form without a usable decision: %p', async params => {
    mockParams = { ...params } as Record<string, string>;
    const ui = await render(<AppealsScreen />);
    await ui.findByText(HOSTING);
    expect(ui.queryByText('+ New Appeal')).toBeNull();
    expect(ui.queryByLabelText('Submit Appeal')).toBeNull();
    expect(ui.getAllByText('Appeal this restriction')).toHaveLength(2);
  });

  it('keeps the decision in the notification and never reuses a draft for a different restriction', async () => {
    mockParams = { targetType: 'trust_score_event', targetId: 'accd45a5-6197-4eb4-af94-3f802054a9de' };
    const ui = await render(<AppealsScreen />);
    await ui.findByText(HOSTING);
    const field = () => ui.getByPlaceholderText(/Explain why/);
    await fireEvent.changeText(field(), 'Private notes on this trust score');
    await fireEvent.press(ui.getAllByText('Appeal this restriction')[0]);
    expect(field().props.value).toBe('');
    await fireEvent.changeText(field(), 'Different restriction');
    await fireEvent.press(ui.getByText('Cancel'));
    await fireEvent.press(ui.getByText('+ New Appeal'));
    expect(field().props.value).toBe('');
    await fireEvent.changeText(field(), 'This score needs another look');
    await fireEvent.press(ui.getByLabelText('Submit Appeal'));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ ...mockParams, reason: 'This score needs another look' });
  });

  it('R4 an explicit empty list shows no restriction section', async () => {
    restrictionsReply = { status: 200, body: { restrictions: [] } };
    const ui = await render(<AppealsScreen />);
    await waitFor(() => expect(ui.getByText('No appeals yet')).toBeTruthy());
    expect(ui.queryByText('Your restrictions')).toBeNull();
  });

  // The first sentence is the server's own (artifacts/api-server/src/routes/appeals.ts).
  it.each([
    ['the server refuses the link', 400, { error: 'invalid_payload', message: 'The evidence link must be a full web address, beginning with https.' }, 'The evidence link must be a full web address, beginning with https.'],
    ['the answer names no appeal', 200, {}, 'We could not confirm this. Check your connection, then look before you try again.'],
  ])('R5 when %s, the appeal is not called submitted', async (_what, status, body, words) => {
    const originalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      await originalFetch(url, init);
      return init?.method === 'POST' ? toResponse({ status, body }) : originalFetch(url, init);
    });
    const ui = await render(<AppealsScreen />);
    await waitFor(() => expect(ui.getByText(HOSTING)).toBeTruthy());
    await act(async () => { await fireEvent.press(ui.getAllByText('Appeal this restriction')[0]); });
    const why = ui.getByPlaceholderText(/^Explain why you believe/), link = ui.getByPlaceholderText('https://…');
    await act(async () => { await fireEvent.changeText(why, 'This restriction was applied in error.'); await fireEvent.changeText(link, 'example.com/album'); });
    await act(async () => { await fireEvent.press(ui.getByText('Submit Appeal')); });
    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('There was a problem', words));
    expect(posted[0]).toMatchObject({ evidenceUrl: 'example.com/album' });
    expect(alertSpy).not.toHaveBeenCalledWith('Appeal submitted', expect.anything());
    expect(ui.getByPlaceholderText('https://…').props.value).toBe('example.com/album');
  });
});
