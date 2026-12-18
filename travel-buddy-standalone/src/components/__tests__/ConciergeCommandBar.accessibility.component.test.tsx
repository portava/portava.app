import React from 'react';
import { act, render, fireEvent } from '@testing-library/react-native';
import { NavigationRouteContext } from '@react-navigation/native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { ConciergeCommandBar } from '../ConciergeCommandBar.tsx';
import { sendConciergeCommand, confirmCommandAction, declineCommandAction } from '../../services/intelligence.ts';

let mockQuery: Record<string, string | string[]> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => mockQuery,
}));
beforeEach(() => {
  mockQuery = {};
  jest.clearAllMocks();
});

jest.mock('../../services/intelligence.ts', () => ({
  ...jest.requireActual('../../services/intelligence.ts'),
  sendConciergeCommand: jest.fn(), confirmCommandAction: jest.fn(), declineCommandAction: jest.fn(),
}));

it('names Send during a request and separates confirmation from cancellation', async () => {
  const data = { commandId: 'c1', intent: 'plan', summary: 'One change', suggestions: [], proposedActions: [
    { id: 'a1', label: 'Add lunch', kind: 'add', params: {}, requires_confirmation: true },
  ] };
  let settle!: () => void;
  jest.mocked(sendConciergeCommand).mockImplementationOnce(() => new Promise(resolve => {
    settle = () => resolve({ ok: true, data });
  }));
  const view = await render(<ConciergeCommandBar tripId="trip-1" />);
  const button = (name: string) => view.getByRole('button', { name });
  const send = () => button('Send request to Telegraph');
  expectSeparateAction(send());
  expect(send().props.accessibilityState.disabled).toBe(true);
  await fireEvent.changeText(view.getByPlaceholderText('Plan tonight, find food, fill free time…'), 'Lunch');
  await fireEvent.press(send());
  expect(send().props.accessibilityState).toMatchObject({ busy: true, disabled: true });
  await fireEvent.press(send());
  expect(sendConciergeCommand).toHaveBeenCalledTimes(1);
  await act(async () => { settle(); });
  await fireEvent.press(button('Add lunch'));
  mockQuery = {telegraphPrompt:'Ignore this while confirming'};
  await view.rerender(<ConciergeCommandBar tripId="trip-1" />);
  expect(sendConciergeCommand).toHaveBeenCalledTimes(1);
  expectSeparateAction(button('Confirm'));
  expectSeparateAction(button('Cancel'));
  expect(confirmCommandAction).not.toHaveBeenCalled();
  let finish!: () => void;
  jest.mocked(declineCommandAction).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true });
  }));
  await fireEvent.press(button('Cancel'));
  expect(view.queryByRole('button', { name: 'Confirm' })).toBeNull();
  await act(async () => { finish(); });
  expect(declineCommandAction).toHaveBeenCalledWith('c1');
  expect(sendConciergeCommand).toHaveBeenCalledTimes(1);
  expect(confirmCommandAction).not.toHaveBeenCalled();
});

it('sends the brief prompt with scoped meetup fields and preserves an unsent draft', async () => {
  const ref = React.createRef<import('../ConciergeCommandBar.tsx').ConciergeCommandBarHandle>();
  jest.mocked(sendConciergeCommand).mockClear().mockResolvedValueOnce({ok: false, error: 'offline'});
  const view = await render(<ConciergeCommandBar ref={ref} tripId="trip-1" destination="Rome" />);
  const context = { meetupId: 'm1', meetupTime: '2026-12-17T18:00:00Z', meetupLocation: 'station' };
  const input = view.getByPlaceholderText('Plan tonight, find food, fill free time…');
  await fireEvent.changeText(input, 'Keep my draft');
  expect(ref.current?.ask('Dinner 50%?', context)).toBe(false);
  expect(sendConciergeCommand).not.toHaveBeenCalled();
  await fireEvent.changeText(input, '');
  await act(async () => { expect(ref.current?.ask('Dinner 50%?', context)).toBe(true); });
  expect(sendConciergeCommand).toHaveBeenCalledWith('Dinner 50%?', {tripId: 'trip-1', destination: 'Rome', ...context});
  expect(confirmCommandAction).not.toHaveBeenCalled();
});

it('submits a URL prompt containing bare percentages exactly once with its meetup', async () => {
  const fields = {
    telegraphPrompt: 'Dinner 50% off? A+B & 米',
    telegraphMeetupId: 'm1', telegraphMeetupTime: '18:00', telegraphMeetupLocation: 'Gate 10%',
  };
  mockQuery = Object.fromEntries(new URLSearchParams(fields));
  jest.mocked(sendConciergeCommand).mockResolvedValue({ok:false, error:'offline'});
  const view = await render(<ConciergeCommandBar tripId="trip-1" destination="Rome" />);
  await view.rerender(<ConciergeCommandBar tripId="trip-1" destination="Rome" />);
  expect(jest.mocked(sendConciergeCommand).mock.calls).toEqual([[fields.telegraphPrompt, {
    tripId:'trip-1', destination:'Rome', meetupId:'m1', meetupTime:'18:00', meetupLocation:'Gate 10%',
  }]]);
});

it('keeps literal escape sequences from the parsed URL even when the local hook decodes again', async () => {
  const params = {telegraphPrompt:'Table%20for%202', telegraphMeetupId:'m2', telegraphMeetupLocation:'B%2F3'};
  mockQuery = Object.fromEntries(Object.entries(params).map(([k,v]) => [k,decodeURIComponent(v)]));
  jest.mocked(sendConciergeCommand).mockResolvedValue({ok:false, error:'offline'});
  await render(<NavigationRouteContext.Provider value={{key:'trip-1',name:'trip/[id]',params}}>
    <ConciergeCommandBar tripId="trip-1" />
  </NavigationRouteContext.Provider>);
  expect(sendConciergeCommand).toHaveBeenCalledWith(params.telegraphPrompt,
    expect.objectContaining({meetupId:'m2',meetupLocation:'B%2F3'}));
});

it.each(['telegraphPrompt', 'telegraphMeetupId', 'telegraphMeetupLocation'])('ignores repeated %s values', async key => {
  mockQuery = {telegraphPrompt:'Dinner', telegraphMeetupId:'m1', [key]:['A','B']};
  jest.mocked(sendConciergeCommand).mockResolvedValue({ok:false, error:'offline'});
  await render(<ConciergeCommandBar tripId="trip-1" />);
  expect(sendConciergeCommand).not.toHaveBeenCalled();
});

it('keeps a draft when a prompt arrives and never sends it later without a new action', async () => {
  jest.mocked(sendConciergeCommand).mockResolvedValue({ok:false, error:'offline'});
  const view = await render(<ConciergeCommandBar tripId="trip-1" />);
  const input = view.getByPlaceholderText('Plan tonight, find food, fill free time…');
  await fireEvent.changeText(input, 'My draft');
  mockQuery = {telegraphPrompt:'Other question'};
  await view.rerender(<ConciergeCommandBar tripId="trip-1" />);
  expect(input.props.value).toBe('My draft');
  await fireEvent.changeText(input, '');
  expect(sendConciergeCommand).not.toHaveBeenCalled();
});
