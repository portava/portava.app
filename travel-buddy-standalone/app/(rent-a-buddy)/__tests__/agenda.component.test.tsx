import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SessionAgendaEditor } from '../../../src/components/rentBuddy/SessionAgendaEditor';
import { sessionAgenda } from '../../../src/services/rentABuddy';
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  sessionAgenda: jest.fn(),
}));
it('edits ordered stops and reviews the version before traveler approval', async () => {
  const base = { revision: 2, generation: 1, stops: [{ name: 'Station' }], canApprove: true, proposals: [] };
  const stops = [{ name: 'Museum', eta: '10:30', notes: 'Main entrance' }, { name: 'Station' }];
  const owner = jest.mocked(sessionAgenda);
  owner
    .mockResolvedValueOnce({ ok: true, data: base })
    .mockResolvedValueOnce({ ok: true, data: { ...base, proposals: [{ id: 'proposal', stops }] } })
    .mockResolvedValueOnce({ ok: true, data: { ...base, revision: 3, stops } });
  await render(<SessionAgendaEditor id="booking" />);
  await fireEvent.press(screen.getByText('View session agenda'));
  await fireEvent.press(await screen.findByText('Edit agenda'));
  await fireEvent.press(screen.getByText('Add stop'));
  await fireEvent.changeText(screen.getByLabelText('Stop 2'), 'Museum');
  await fireEvent.changeText(screen.getByLabelText('Time for stop 2'), '10:30');
  await fireEvent.changeText(screen.getByLabelText('Notes for stop 2'), 'Main entrance');
  await fireEvent.press(screen.getByText('Move stop earlier'));
  await fireEvent.press(screen.getByText('Propose agenda'));
  expect(owner).toHaveBeenLastCalledWith('booking', { action: 'propose', revision: 2, generation: 1, stops });
  await fireEvent.press(await screen.findByText('Approve these stops'));
  expect(owner).toHaveBeenLastCalledWith('booking', {
    action: 'approve',
    revision: 2,
    generation: 1,
    changeId: 'proposal',
  });
  expect(await screen.findByText('Agreed agenda')).toBeTruthy();
});

it('preserves an unacknowledged draft through a fresh review without resubmitting it', async () => {
  const base = { revision: 2, generation: 1, stops: [{ name: 'Station' }], canApprove: true, proposals: [] };
  const owner = jest.mocked(sessionAgenda);
  owner.mockClear()
    .mockResolvedValueOnce({ ok: true, data: base })
    .mockRejectedValueOnce(new Error('Acknowledgement lost'))
    .mockResolvedValueOnce({ ok: true, data: { ...base, revision: 3, stops: [{ name: 'Garden' }] } });
  await render(<SessionAgendaEditor id="booking" />);
  await fireEvent.press(screen.getByText('View session agenda'));
  await fireEvent.press(await screen.findByText('Edit agenda'));
  await fireEvent.changeText(screen.getByLabelText('Stop 1'), 'Museum');
  await fireEvent.press(screen.getByText('Propose agenda'));
  expect(await screen.findByText('Refresh the agenda to review its current version.')).toBeTruthy();
  await fireEvent.press(screen.getByText('View session agenda'));
  expect(await screen.findByText('Agreed agenda')).toBeTruthy();
  expect(screen.getByText('Garden')).toBeTruthy();
  expect(screen.getByLabelText('Stop 1').props.value).toBe('Museum');
  expect(owner.mock.calls.map(([, command]) => command.action)).toEqual(['read', 'propose', 'read']);
});

it('shows what was proposed beside what was agreed, and only the pressed answer waits for its reply', async () => {
  const base = { revision: 2, generation: 1, stops: [{ name: 'Station', eta: '09:15' }], canApprove: true, proposals: [{ id: 'proposal', stops: [{ name: 'Museum', eta: '10:30' }] }] };
  let reply = (_: unknown) => {};
  jest.mocked(sessionAgenda).mockReset()
    .mockResolvedValueOnce({ ok: true, data: base })
    .mockImplementationOnce(() => new Promise((done) => { reply = done as typeof reply; }));
  await render(<SessionAgendaEditor id="booking" />);
  await fireEvent.press(screen.getByText('View session agenda'));
  expect(await screen.findByText('Agreed agenda')).toBeTruthy();
  for (const said of ['Station', '09:15', 'Proposed agenda', 'Museum', '10:30']) expect(screen.getByText(said)).toBeTruthy();
  await fireEvent.press(screen.getByText('Decline these stops'));
  const button = (name: string) => screen.getByRole('button', { name });
  expect(button('Decline these stops').props.accessibilityState).toMatchObject({ busy: true });
  expect(button('Approve these stops').props.accessibilityState).toMatchObject({ disabled: true });
  expect(button('Approve these stops').props.accessibilityState.busy).not.toBe(true);
  await act(async () => { reply({ ok: true, data: { ...base, proposals: [] } }); });
  expect(screen.queryByText('Proposed agenda')).toBeNull();
  expect(screen.getByText('Station')).toBeTruthy();
});
