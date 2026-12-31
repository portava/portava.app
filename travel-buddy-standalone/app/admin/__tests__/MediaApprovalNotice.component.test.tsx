/**
 * What the moderator is told after "Approve" on a post (app/admin/media, the sheet of a decision).
 *
 * An approval says that nothing is wrong with a post. One that waits goes on waiting, a draft stays a draft,
 * and one that its author has cancelled stays cancelled. The sheet closed without a word, as if the post were out.
 *
 *   N1  a post that waits, is a draft, or stays cancelled: one sentence says that it is approved, and why others do not see it
 *   N2  the sentence tells nothing of where the author is, and offers no way to send the post out
 *   N3  the sheet stays until the sentence was read, then it closes and the list is read again
 *   N4  CONTROL: an ordinary approval, a rejection, an escalation and a report close the sheet without a word
 *   N5  CONTROL: a decision that was refused says why, and is not called an approval
 *
 * The answers come through `fetch`, as the server gives them (moderatorDecidesPost.db.test.ts in the API).
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert, type AlertButton } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AdminMedia from '../media/index.tsx';

// NOTE: intentionally exhaustive; the real router leaks its global state between test files.
jest.mock('expo-router', () => ({ useFocusEffect: jest.fn(), router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() } }));
// NOTE: intentionally exhaustive; insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive; who may open an admin page has its own suites.
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: jest.fn() }));
jest.mock('../../../src/services/apiToken', () => ({ ...jest.requireActual('../../../src/services/apiToken'), freshToken: async () => 'synthetic-token' }));

const POST = '11111111-1111-4111-8111-111111111111';
const REPORT = '22222222-2222-4222-8222-222222222222';
const LISTS: Record<string, unknown> = {
  'processing-failures': { id: '33333333-3333-4333-8333-333333333333', post_id: POST, media_type: 'image', processing_status: 'failed', thumbnail_url: null, created_at: '2026-01-02T03:04:05Z' },
  reported: { id: REPORT, target_type: 'post', target_id: POST, reason_code: 'synthetic reason', reason_detail: null, status: 'open', primaryMedia: null, created_at: '2026-01-02T03:04:05Z' },
};

const realFetch = globalThis.fetch;
let sent: Array<{ path: string; body: any }>;
let listsRead: number;
let answer: { status: number; body: Record<string, unknown> };
let alert: jest.SpyInstance<void, Parameters<typeof Alert.alert>>;

beforeEach(() => {
  sent = []; listsRead = 0;
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const path = String(url).replace(/^.*\/api\/admin\/media\//, '').replace(/\?.*$/, '');
    if (init?.method === 'POST') {
      sent.push({ path, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
    }
    listsRead++;
    return new Response(JSON.stringify({ items: [LISTS[path]], pagination: { page: 1, limit: 50, total: 1, hasMore: false } }), { status: 200 });
  }) as typeof fetch;
});
afterEach(() => { alert.mockRestore(); globalThis.fetch = realFetch; });

const sheet = () => screen.queryByPlaceholderText('Enter moderation reason…');

/** Opens the one item of a tab, and presses a button of the sheet. */
async function press(button: 'Approve' | 'Reject' | 'Escalate' | 'Handled' | 'Dismiss', item = POST, tab?: string): Promise<void> {
  await render(<AdminMedia />);
  if (tab) await fireEvent.press(await screen.findByText(tab));
  await fireEvent.press(await screen.findByText(item));
  await fireEvent.changeText(sheet()!, 'synthetic');
  listsRead = 0;
  await fireEvent.press(screen.getByText(button));
  await waitFor(() => expect(sent).toHaveLength(1));
}
const approved = (postStatus?: string) => {
  answer = { status: 200, body: { ok: true, id: POST, action: 'approve', target: 'post', audit: 'recorded', ...(postStatus && { postStatus }) } };
};
async function closedWithoutAWord(): Promise<void> {
  await waitFor(() => expect(sheet()).toBeNull());
  await waitFor(() => expect(listsRead).toBe(1));
  expect(alert).not.toHaveBeenCalled();
}

const WAITS = 'This post is approved, but others do not see it yet, because its author chose to share it later.';
const DRAFT = 'This post is approved, but others do not see it yet, because it is still a draft.';
const CANCELLED = 'This post is approved, but others do not see it, because its author has cancelled it.';

describe('"Approve" on a post that others still do not see', () => {
  it.each([['pending_location_exit', WAITS], ['pending_delay', WAITS], ['draft', DRAFT], ['canceled', CANCELLED]])('N1 N2 N3 %s', async (postStatus, sentence) => {
    approved(postStatus);
    await press('Approve');
    expect(sent).toEqual([{ path: `${POST}/moderate`, body: { action: 'approve', target: 'post', reason: 'synthetic' } }]);

    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    const [title, message, buttons] = alert.mock.calls[0]!;
    expect([title, message]).toEqual(['Approved', sentence]);
    expect(message).not.toMatch(/\bleft\b|\bleave|location|place|there|release|publish/i);
    expect((buttons as AlertButton[]).map((b) => b.text)).toEqual(['OK']);

    expect(sheet()).not.toBeNull();
    expect(listsRead).toBe(0);
    await act(async () => { (buttons as AlertButton[])[0]!.onPress!(); });
    await waitFor(() => expect(sheet()).toBeNull());
    await waitFor(() => expect(listsRead).toBe(1));
    expect(sent).toHaveLength(1);
    expect(alert).toHaveBeenCalledTimes(1);
  });
});

describe('N4 CONTROL: nothing is said', () => {
  it.each([['a post that is out', 'published'], ['a server that does not name the state', undefined]])('after an approval: %s', async (_name, postStatus) => {
    approved(postStatus);
    await press('Approve');
    await closedWithoutAWord();
  });

  // The last one is no answer of today's server: a rejection is never called an approval, whatever state is named.
  it.each([['Reject', 'reject', 'private'], ['Escalate', 'flag', 'pending_safety_review'], ['Reject', 'reject', 'canceled']] as const)('after "%s" (%s: %s)', async (button, action, postStatus) => {
    answer = { status: 200, body: { ok: true, id: POST, action, target: 'post', audit: 'recorded', postStatus } };
    await press(button);
    await closedWithoutAWord();
  });

  it('after a report was approved, which decides nothing about the post', async () => {
    answer = { status: 200, body: { ok: true, id: REPORT, action: 'approve', target: 'report', audit: 'recorded' } };
    await press('Handled', 'Synthetic reason', 'Reported');
    expect(sent[0]!.body.target).toBe('report');
    await closedWithoutAWord();
  });
});

// The sheet had the buttons of a post there. "Reject" threw the complaint away and left the post standing.
describe('a report about a post', () => {
  const ok = { status: 200, body: { ok: true, audit: 'recorded' } };
  const open = async (reason = 'synthetic') => {
    await render(<AdminMedia />);
    await fireEvent.press(await screen.findByText('Reported'));
    await fireEvent.press(await screen.findByText('Synthetic reason'));
    await fireEvent.changeText(sheet()!, reason);
    listsRead = 0;
  };

  it('no button there is called as on a post, and the sheet says what the three of them leave alone', async () => {
    await open();
    expect([screen.queryByText('Approve'), screen.queryByText('Reject')]).toEqual([null, null]);
    expect(screen.getByText('These decide about the report only. The post stays as it is.')).toBeTruthy();
  });

  it('"Dismiss" closes the report and does not touch the post', async () => {
    answer = ok;
    await press('Dismiss', 'Synthetic reason', 'Reported');
    expect(sent).toEqual([{ path: `${REPORT}/moderate`, body: { action: 'reject', target: 'report', reason: 'synthetic' } }]);
    await closedWithoutAWord();
  });

  it('"Take the post down" takes it down with the reason for its author, then closes the report as handled', async () => {
    answer = ok;
    await open();
    await fireEvent.press(screen.getByText('Take the post down'));
    await closedWithoutAWord();
    expect(sent).toEqual([
      { path: `${POST}/moderate`, body: { action: 'reject', target: 'post', reason: 'synthetic' } },
      { path: `${REPORT}/moderate`, body: { action: 'approve', target: 'report', reason: 'synthetic' } },
    ]);
  });

  it('a post that was not taken down leaves its report open', async () => {
    answer = { status: 409, body: { error: 'conflict', message: 'Nothing was changed.' } };
    await open();
    await fireEvent.press(screen.getByText('Take the post down'));
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(sent.map(({ path }) => path)).toEqual([`${POST}/moderate`]);
    expect(sheet()).not.toBeNull();
  });

  it('a report that could not be closed after it is named as still open', async () => {
    answer = ok;
    await open();
    const answered = globalThis.fetch;
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      if (String(url).includes(REPORT)) answer = { status: 409, body: { error: 'conflict', message: 'Somebody else is deciding.' } };
      return answered(url as string, init);
    }) as typeof fetch;
    await fireEvent.press(screen.getByText('Take the post down'));
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(alert.mock.calls[0]![0]).toBe('The post is down, the report is still open');
    expect(sent).toHaveLength(2);
  });

  it('nothing is sent without a reason', async () => {
    await open('  ');
    await fireEvent.press(screen.getByText('Take the post down'));
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(sent).toEqual([]);
  });
});

it('N5 CONTROL: a refused approval says why, keeps the sheet, and is not called an approval', async () => {
  const why = 'The author has cancelled this post, so it was not published. Nothing was changed.';
  answer = { status: 409, body: { error: 'conflict', message: why } };
  await press('Approve');
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  expect(alert.mock.calls[0]!.slice(0, 2)).toEqual(['There was a problem', why]);
  expect(sheet()).not.toBeNull();
  expect(listsRead).toBe(0);
});
