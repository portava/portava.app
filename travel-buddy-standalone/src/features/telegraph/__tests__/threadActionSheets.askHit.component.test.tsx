/** A message found by a question opens in the chat, once the sheet of the question is away. It did nothing. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — the real module builds a Supabase client at import time.
jest.mock('../services/telegraphSearch.ts', () => ({ askConversation: jest.fn(async () => ({ ok: true, structured: [], degraded: false,
  prose: [{ messageId: 'm-2', conversationId: 't-1', bucket: 'MESSAGES', senderId: 'u-2', createdAt: '2026-09-01T10:00:00Z', snippet: 'see you at 8', objectTitle: null, subtype: null, msgType: 'text', hasMedia: false }] })) }));

import { ThreadActionSheets } from '../messageActions/ThreadActionSheets.tsx';

afterEach(() => jest.useRealTimers());

it('closes the question and then opens the message', async () => {
  const steps: string[] = [];
  await render(<ThreadActionSheets threadId="t-1" editing={null} onCloseEdit={() => {}} onEdited={() => {}} history={null} onCloseHistory={() => {}}
    askVisible onCloseAsk={() => steps.push('closed')} onOpenAskHit={(id) => steps.push(id)} />);
  await fireEvent.changeText(screen.getByTestId('telegraph-ask-input'), 'when do we meet');
  await fireEvent.press(screen.getByTestId('telegraph-ask-submit'));
  const hit = await screen.findByTestId('telegraph-ask-hit-m-2');
  jest.useFakeTimers();
  await fireEvent.press(hit);
  expect(steps).toEqual(['closed']);
  await act(async () => { jest.advanceTimersByTime(400); });
  expect(steps).toEqual(['closed', 'm-2']);
});
