/**
 * Rollout dashboard QA panel — cross-platform failure-reason modal test.
 *
 * "Mark Failed" used iOS-only Alert.prompt (a silent no-op on Android/web).
 * It now uses ReasonPromptModal; the reason is required. This test pins
 * that the modal opens, requires a reason, and posts it to mark-failed.
 *
 * ## Act strategy
 *
 * fireEvent is asynchronous in this version of the testing library: it runs the
 * handler inside its own act(). Await it. A bare call leaves that act() open
 * while the test goes on, so later updates land outside it. The two taps of the
 * double-tap test are started together and then awaited together.
 */
import React from 'react';
import { render, waitFor, screen, fireEvent } from '@testing-library/react-native';
import AdminRolloutDashboard from '../../../app/(rent-a-buddy)/admin/rollout.tsx';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), canGoBack: () => true },
}));
// NOTE: intentionally exhaustive — requireActual pulls native-module internals
// that are not safe under jest.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../hooks/useRequireAdmin', () => ({ ...jest.requireActual('../../hooks/useRequireAdmin'), useRequireAdmin: jest.fn() }));
jest.mock('../../lib/supabase', () => ({
  ...jest.requireActual('../../lib/supabase'),
  supabase: { auth: { getSession: jest.fn(async () => ({ data: { session: { access_token: 'tok' } } })) } },
}));

const checklist = {
  id: 'cl-1',
  city_rollout_id: 'city-12345678',
  checklist_status: 'in_progress',
};

function jsonResponse(body: unknown) {
  return { ok: true, json: async () => body } as any;
}

describe('Rollout QA reason modal', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    // Deferred, as a network reply is: the panel renders its loading state first.
    let failed = false;
    fetchMock.mockImplementation(async (url: string) => {
      await new Promise(r => setTimeout(r, 0));
      if (url.includes('mark-failed')) failed = true;
      else if (url.includes('/qa/checklists')) {
        return jsonResponse({ checklists: [{ ...checklist, checklist_status: failed ? 'failed' : 'in_progress' }] });
      }
      if (url.includes('/rollout/cities')) return jsonResponse({ cities: [] });
      return jsonResponse({});
    });
    global.fetch = fetchMock as any;
  });

  /** The panel reads the list again after the post. The test is over when that read is on screen, not when the post is sent. */
  const refreshed = async () => {
    await waitFor(() => expect(screen.getByText('FAILED')).toBeTruthy());
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/qa/checklists')).length).toBe(2);
  };

  it('marks a checklist failed via the modal with a required reason', async () => {
    await render(<AdminRolloutDashboard />);

    await fireEvent.press(screen.getByText('QA'));
    await waitFor(() => expect(screen.getByText('Mark Failed')).toBeTruthy());

    expect(screen.queryByTestId('reason-modal')).toBeNull();

    await fireEvent.press(screen.getByText('Mark Failed'));
    await waitFor(() => expect(screen.getByTestId('reason-modal')).toBeTruthy());

    // Reason required — confirm disabled with no text.
    await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('mark-failed'))).toBe(false);

    await fireEvent.changeText(screen.getByTestId('reason-input'), 'payment flow broken');
    await waitFor(() =>
      expect(screen.getByTestId('reason-input').props.value).toBe('payment flow broken'),
    );

    await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) => String(u).includes('/qa/checklists/cl-1/mark-failed'));
      expect(call).toBeTruthy();
      expect(JSON.parse((call![1] as any).body)).toEqual({ reason: 'payment flow broken' });
    });
    await refreshed();
  });

  it('double-tapping the modal confirm posts mark-failed exactly once', async () => {
    await render(<AdminRolloutDashboard />);

    await fireEvent.press(screen.getByText('QA'));
    await waitFor(() => expect(screen.getByText('Mark Failed')).toBeTruthy());

    await fireEvent.press(screen.getByText('Mark Failed'));
    await waitFor(() => expect(screen.getByTestId('reason-input')).toBeTruthy());

    await fireEvent.changeText(screen.getByTestId('reason-input'), 'safety flow broken');
    await waitFor(() =>
      expect(screen.getByTestId('reason-input').props.value).toBe('safety flow broken'),
    );

    // Fast double-tap before the modal closes.
    const btn = screen.getByTestId('reason-confirm-btn');
    await Promise.all([fireEvent.press(btn), fireEvent.press(btn)]);

    await refreshed();
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('mark-failed')).length).toBe(1);
  });
});
