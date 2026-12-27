/**
 * The word after @ or # goes to the server while it is typed. In an encrypted
 * chat, or one not known yet, it must not: the chat screen passes
 * `mayAskServer={draftMayLeavePhone(...)}`.
 *
 * Through the REAL input and the REAL tagging service; only `fetch` is faked.
 */
import React, { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { MentionInput } from '../MentionInput.tsx';

// NOTE: exhaustive — the real token helper reaches the Supabase client.
jest.mock('../../services/apiToken.ts', () => ({ freshToken: async () => 'tok' }));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let urls: string[];
let signals: Array<AbortSignal | undefined>;
let changes: jest.Mock;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://portava.test';
  urls = []; signals = []; changes = jest.fn();
  (global as any).fetch = jest.fn(async (url: string, init?: RequestInit) => {
    urls.push(url); signals.push(init?.signal ?? undefined);
    return new Response(JSON.stringify({ suggestions: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
});

function Field({ mayAskServer }: { mayAskServer?: boolean }) {
  const [text, setText] = useState('');
  return <MentionInput testID="field" value={text} onChangeText={setText} surface="message" onSuggestionsChange={changes} {...(mayAskServer === undefined ? {} : { mayAskServer })} />;
}

test.each(['see you @marta', 'for #surprise'])('no request for "%s" when the server may not be asked', async (text) => {
  await render(<Field mayAskServer={false} />);
  await fireEvent.changeText(screen.getByTestId('field'), text);
  await wait(300);
  expect(urls).toEqual([]);
  expect(screen.getByTestId('field').props.value).toBe(text);
  expect(changes).not.toHaveBeenCalledWith(expect.anything(), true, expect.anything());
});

test('CONTROL: elsewhere it asks, as before', async () => {
  await render(<Field />);
  await fireEvent.changeText(screen.getByTestId('field'), 'see you @marta');
  await waitFor(() => expect(urls).toHaveLength(1));
  expect(urls[0]).toContain('/api/tags/suggestions');
});

test('a request that is waiting is not sent once the server may not be asked', async () => {
  const view = await render(<Field mayAskServer />);
  await fireEvent.changeText(screen.getByTestId('field'), 'see you @marta');
  await view.rerender(<Field mayAskServer={false} />);
  await wait(300);
  expect(urls).toEqual([]);
  expect(changes).toHaveBeenLastCalledWith([], false, null);
});

test('keeps its name once something is typed: a placeholder is gone by then; an own name wins', async () => {
  const field = (own?: string) => <MentionInput value="hello" onChangeText={() => {}} placeholder="Add a comment…" {...(own ? { accessibilityLabel: own } : {})} />;
  const view = await render(field());
  expect(screen.getByLabelText('Add a comment…').props.value).toBe('hello');
  await view.rerender(field('Your answer'));
  expect(screen.getByLabelText('Your answer').props.value).toBe('hello');
});
