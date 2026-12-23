/**
 * What a screen with a "new meetup" sheet must do when the sheet was closed while its meetup was
 * still being created, and another one is open by the time the answer arrives.
 * The caller mocks services/meetups.ts and services/friends.ts, and shows the screen.
 */
import { expect, jest } from '@jest/globals';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { createMeetup } from '../../services/meetups.ts';

export async function lateAnswerLeavesTheOpenSheet(open: (which: 'first' | 'second') => unknown) {
  let answer!: (value: unknown) => void;
  jest.mocked(createMeetup).mockReturnValue(new Promise((done) => { answer = done; }) as never);
  const titleField = () => screen.getByPlaceholderText('e.g. Sunset drinks at a rooftop bar');
  const press = (find: () => Parameters<typeof fireEvent.press>[0]) => act(async () => { void fireEvent.press(find()); }); // not awaited: it would wait for the answer

  await act(async () => { await open('first'); });
  await act(async () => { await fireEvent.changeText(titleField(), 'Dinner'); });
  await press(() => screen.getByText('Create Meetup'));
  await press(() => screen.getByLabelText('Close meetup creator'));
  expect(screen.queryByText('New Meetup')).toBeNull();

  await act(async () => { await open('second'); });
  await act(async () => { await fireEvent.changeText(titleField(), 'Breakfast by the river'); });
  await act(async () => { answer({ ok: true, data: { id: 'm1' } }); });
  expect(createMeetup).toHaveBeenCalledTimes(1);
  expect(titleField().props.value).toBe('Breakfast by the river');

  // CONTROL: a sheet that stays open closes when its own meetup was created.
  jest.mocked(createMeetup).mockResolvedValue({ ok: true, data: { id: 'm2' } } as never);
  await press(() => screen.getByText('Create Meetup'));
  expect(screen.queryByText('New Meetup')).toBeNull();
}
