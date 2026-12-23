/**
 * The typed sheets of the chat (Location, Memory Note, a timed location) in a
 * chat that is encrypted, or not known not to be: nothing goes to the server,
 * the person is told why, and the words stay in the sheet. They also stay after
 * any other send that failed.
 *
 * The real sheet, the real send with its check and the real alert; only the
 * network and the account are synthetic. The harness does what
 * app/messages/[id].tsx does (threadScreenWiring.component.test.ts holds that).
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// NOTE: intentional stub — TESTING.md Rule 6. Only the `Modal` key is replaced.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'Modal') return ({ children, visible }: any) => (visible ? require('react').createElement(target.View, null, children) : null);
      return Reflect.get(target, prop, receiver);
    },
  });
});
/** What the server says about the chat; null is no answer. */
let mockIsE2ee: boolean | null = false;
// NOTE: intentional stub — the capabilities route; the real module imports Supabase.
jest.mock('../conversation/conversationProjection.ts', () => ({ fetchConversationProjection: jest.fn(async () => (mockIsE2ee === null ? null : { conversation: { isE2ee: mockIsE2ee } })) }));
jest.mock('../kinds/kindsApi.ts', () => ({ ...jest.requireActual('../kinds/kindsApi.ts'), sendTypedMessage: jest.fn() }));

import { TypedComposePrompt, type TypedComposeKind } from '../composer/TypedComposePrompt.tsx';
import { fetchConversationProjection } from '../conversation/conversationProjection.ts';
import { sendTypedMessage } from '../kinds/kindsApi.ts';
import { sendTypedFromChat } from '../kinds/sendTypedFromChat.ts';
import { tellNotSent } from '../sharing/tellNotSent.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

const sendMock = jest.mocked(sendTypedMessage);
const SENT = { ok: true as const, data: { id: 'm', msgType: 'location', subtype: null } };
const ENCRYPTED = ["Couldn't share", "This chat is encrypted, and this can't be shared there yet. Nothing was sent."];
const UNCHECKED = ['Could not send', 'We could not check whether this chat is encrypted, so nothing was sent. Please try again.'];
let alert: jest.SpyInstance;
beforeEach(() => { mockIsE2ee = false; sendMock.mockReset().mockResolvedValue(SENT); jest.mocked(fetchConversationProjection).mockClear(); setDiscoveryViewerFromSession('me'); alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined); });
afterEach(() => { alert.mockRestore(); setDiscoveryViewerFromSession(null); });

function Chat({ opens, encrypted }: { opens: TypedComposeKind; encrypted: boolean | null }) {
  const [kind, setKind] = React.useState<TypedComposeKind | null>(opens);
  return <TypedComposePrompt kind={kind} authorId="me" onCancel={() => setKind(null)} onSubmit={async (what, payload) => {
    const res = await sendTypedFromChat('chat', what, payload, encrypted);
    if (res.state === 'sent') return true;
    tellNotSent(res, 'chat');
    return res.state === 'ended';
  }} />;
}
const words = () => screen.queryByTestId('telegraph-typed-compose-input')?.props.value;
const press = () => fireEvent.press(screen.getByTestId('telegraph-typed-compose-send'));
async function write(encrypted: boolean | null, opens: TypedComposeKind = 'MEMORY_NOTE') {
  await render(<Chat opens={opens} encrypted={encrypted} />);
  await fireEvent.changeText(screen.getByTestId('telegraph-typed-compose-input'), 'The night we walked');
}
const said = () => alert.mock.calls.map((call) => call.slice(0, 2));

it.each(['MEMORY_NOTE', 'LOCATION', 'LOCATION_SCOPE'] as const)('%s in an encrypted chat: no request, the reason, and the words stay', async (kind) => {
  await write(true, kind);
  await press();
  await waitFor(() => expect(said()).toEqual([ENCRYPTED]));
  expect(sendMock).not.toHaveBeenCalled();
  expect(words()).toBe('The night we walked');
});

it('a chat that is not known to be unencrypted: the server is asked, and without an answer nothing is sent; the next press can send it', async () => {
  mockIsE2ee = null;
  await write(null);
  await press();
  await waitFor(() => expect(said()).toEqual([UNCHECKED]));
  expect(sendMock).not.toHaveBeenCalled();
  expect(words()).toBe('The night we walked');
  mockIsE2ee = false;
  await press();
  await waitFor(() => expect(screen.queryByTestId('telegraph-typed-compose')).toBeNull());
  expect(sendMock.mock.calls.map(([thread, kind, payload]) => [thread, kind, payload])).toEqual([['chat', 'MEMORY_NOTE', expect.objectContaining({ text: 'The night we walked' })]]);
});

it('a chat that turns out to be encrypted when it is asked gets nothing', async () => {
  mockIsE2ee = true;
  await write(null);
  await press();
  await waitFor(() => expect(said()).toEqual([ENCRYPTED]));
  expect(sendMock).not.toHaveBeenCalled();
});

it.each([
  ['a refusal', { ok: false as const, error: 'rate_limited', message: 'Slow down' }, ['Could not send', 'Slow down']],
  ['a lost answer', { ok: false as const, error: 'network', message: 'Network request failed', unconfirmed: true as const }, ['Not confirmed', 'We could not confirm it. Look in the chat before sending again.']],
])('%s is told once and keeps the words', async (_name, answer, told) => {
  sendMock.mockResolvedValue(answer);
  await write(false);
  await press();
  await waitFor(() => expect(said()).toEqual([told]));
  expect(words()).toBe('The night we walked');
});

it('CONTROL: a known unencrypted chat sends without asking, closes the sheet and starts the next one empty', async () => {
  await write(false);
  await press();
  await waitFor(() => expect(screen.queryByTestId('telegraph-typed-compose')).toBeNull());
  expect(fetchConversationProjection).not.toHaveBeenCalled();
  expect(sendMock).toHaveBeenCalledTimes(1);
  expect(alert).not.toHaveBeenCalled();
});

it('two presses make one message, and a sheet closed meanwhile does not come back', async () => {
  let finish!: (answer: typeof SENT) => void;
  sendMock.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  await write(false);
  await press(); await press();
  await waitFor(() => expect(finish).toBeDefined());
  expect(sendMock).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  await act(async () => { finish(SENT); });
  expect(screen.queryByTestId('telegraph-typed-compose')).toBeNull();
});

it('somebody who signs in meanwhile sends nothing and is told nothing', async () => {
  let answer!: () => void;
  jest.mocked(fetchConversationProjection).mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve({ conversation: { isE2ee: false } } as never); }));
  await write(null);
  await press();
  await waitFor(() => expect(answer).toBeDefined());
  setDiscoveryViewerFromSession('other');
  await act(async () => { answer(); });
  await waitFor(() => expect(screen.queryByTestId('telegraph-typed-compose')).toBeNull());
  expect(sendMock).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
});
