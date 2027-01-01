import React from 'react';
import { Alert } from 'react-native';
import { act, render, fireEvent } from '@testing-library/react-native';
import { NavigationRouteContext } from '@react-navigation/native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { ConciergeCommandBar } from '../ConciergeCommandBar.tsx';
import { sendConciergeCommand, confirmCommandAction } from '../../services/intelligence.ts';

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
  sendConciergeCommand: jest.fn(), confirmCommandAction: jest.fn(),
}));

const answer = (proposedActions: object[] = [], suggestions: object[] = []) => ({ ok: true as const, data: {
  commandId: 'c1', intent: 'plan', summary: 'One change', suggestions, proposedActions: proposedActions.map((a) => ({ params: {}, requires_confirmation: true, ...a })),
} as never });

it('names Send during a request and sends one request at a time', async () => {
  let settle!: () => void;
  jest.mocked(sendConciergeCommand).mockImplementationOnce(() => new Promise(resolve => {
    settle = () => resolve(answer([{ id: 'a1', label: 'Add lunch', kind: 'add_to_plan' }]));
  }));
  const view = await render(<ConciergeCommandBar tripId="trip-1" />);
  const button = (name: string) => view.getByRole('button', { name });
  const send = () => button('Send request to Telegraph');
  expectSeparateAction(send());
  expect(send().props.accessibilityState.disabled).toBe(true);
  await fireEvent.changeText(view.getByPlaceholderText('Plan tonight, find food, fill free time…'), 'Lunch');
  expect(view.getByLabelText('Ask Telegraph').props.value).toBe('Lunch');
  await fireEvent.press(send());
  expect(send().props.accessibilityState).toMatchObject({ busy: true, disabled: true });
  await fireEvent.press(send());
  expect(sendConciergeCommand).toHaveBeenCalledTimes(1);
  await act(async () => { settle(); });
  expectSeparateAction(button('Add lunch'));
});

describe('the buttons under an answer open the page\'s own forms', () => {
  let alert: jest.SpyInstance;
  beforeEach(() => { alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
  afterEach(() => { alert.mockRestore(); });
  async function asked(reply: ReturnType<typeof answer>, onStep: jest.Mock, day?: string) {
    jest.mocked(sendConciergeCommand).mockResolvedValueOnce(reply);
    const ref = React.createRef<import('../ConciergeCommandBar.tsx').ConciergeCommandBarHandle>();
    const view = await render(<ConciergeCommandBar ref={ref} tripId="trip-1" onStep={onStep} />);
    await act(async () => { ref.current?.ask('Plan tonight', undefined, day); });
    return view;
  }

  it('hands over what the button is about and the day that was asked for, and claims nothing', async () => {
    const onStep = jest.fn(() => true);
    const view = await asked(answer([{ id: 'a1', label: 'Add morning to plan', kind: 'add_to_plan', params: { title: 'Morning walk', category: 'activity' } }]), onStep, '2026-08-06');
    await fireEvent.press(view.getByRole('button', { name: 'Add morning to plan' }));
    expect(onStep).toHaveBeenCalledWith(expect.objectContaining({ kind: 'add_to_plan', title: 'Morning walk', category: 'activity', day: '2026-08-06' }));
    expect(alert).not.toHaveBeenCalled();
    expect(view.queryByText(/Done|Confirm/)).toBeNull();
    expect(confirmCommandAction).not.toHaveBeenCalled();
  });

  it('is kept with the answer once it was really made', async () => {
    const onStep = jest.fn((step: { made: () => void }) => { step.made(); return true; });
    const view = await asked(answer([{ id: 'a2', label: 'Create meetup', kind: 'create_meetup' }]), onStep);
    await fireEvent.press(view.getByRole('button', { name: 'Create meetup' }));
    expect(confirmCommandAction).toHaveBeenCalledWith('c1', 'a2');
  });

  it('a suggestion itself can be added', async () => {
    const onStep = jest.fn(() => true);
    const view = await asked(answer([{ id: 'a1', label: 'Add to plan', kind: 'add_to_plan' }],
      [{ title: 'Night market walk', reason: 'Street food', category: 'nightlife', estimatedTime: '1 to 2 hours', priceLevel: '$' }]), onStep);
    await fireEvent.press(view.getByRole('button', { name: 'Add Night market walk to the plan. Street food' }));
    expect(onStep).toHaveBeenCalledWith(expect.objectContaining({ kind: 'add_to_plan', title: 'Night market walk', category: 'nightlife' }));
  });

  it('says so when the page cannot open it', async () => {
    const view = await asked(answer([{ id: 'a1', label: 'Add to plan', kind: 'add_to_plan' }]), jest.fn(() => false));
    await fireEvent.press(view.getByRole('button', { name: 'Add to plan' }));
    expect(alert).toHaveBeenCalledWith('Not possible right now', 'This plan is still loading, or you may only look at it.');
  });

  it('"Ask something else" goes back to the field', async () => {
    const onStep = jest.fn(() => true);
    const view = await asked(answer([{ id: 'a1', label: 'Ask Telegraph something else', kind: 'ask_followup' }]), onStep);
    await fireEvent.press(view.getByRole('button', { name: 'Ask Telegraph something else' }));
    expect(view.queryByText('One change')).toBeNull();
    expect(view.getByText('Plan tonight')).toBeTruthy(); // the first questions are offered again
    expect(onStep).not.toHaveBeenCalled();
  });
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
