import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import Tools from '../marketplace-tools';
import { cashRescueAlerts, rabProduct } from '../../../src/services/rentABuddy';
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { ...jest.requireActual('expo-router').router, back: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, right: 0, left: 0 }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  rabProduct: jest.fn(),
  cashRescueAlerts: jest.fn(),
}));
const call = rabProduct as jest.Mock;
const ok = (data: unknown) => ({ ok: true, data: { data } });
beforeEach(() => {
  call.mockReset();
  jest.mocked(cashRescueAlerts).mockReset().mockResolvedValue({ok:true,data:{alerts:[]}});
});
it('lets the Buddy accept and withdraw the exact cash alert shown',async()=>{
  mockParams={mode:'radar'};
  call.mockResolvedValue(ok({market:'Fixture',services:['culture'],prefs:null}));
  const row={offer:'fixture-offer',proof:'fixture-proof',service:'culture',market:'Fixture',meeting:'Public station',
    party:2,start:'2030-12-10T13:00:00Z',end:'2030-12-10T14:00:00Z',expires:'2030-12-10T12:59:00Z',price:5000,responded:false};
  const alerts=jest.mocked(cashRescueAlerts);
  alerts.mockResolvedValueOnce({ok:true,data:{alerts:[row]}})
    .mockResolvedValueOnce({ok:true,data:{alerts:[{...row,responded:true}]}})
    .mockResolvedValueOnce({ok:true,data:{alerts:[]}});
  await render(<Tools/>);
  await fireEvent.press(await screen.findByText('Accept this replacement alert'));
  expect(alerts).toHaveBeenCalledWith({offer:row.offer,proof:row.proof,accept:true});
  await fireEvent.press(await screen.findByText('Withdraw availability'));
  expect(alerts).toHaveBeenCalledWith({offer:row.offer,proof:row.proof,accept:false});
  await waitFor(()=>expect(screen.queryByText(/Public station/)).toBeNull());
});
it('keeps Radar disabled until the provider saves their preferences', async () => {
  mockParams = { mode: 'radar' };
  call.mockImplementation(async (_p, b) =>
    ok(b ? { saved: true } : { market: 'Fixture', services: ['culture'], prefs: null }),
  );
  await render(<Tools />);
  await screen.findByText('Fixture');
  expect(call.mock.calls.filter((c) => c[1])).toHaveLength(0);
  await fireEvent(screen.getByLabelText('Show eligible nearby requests'), 'valueChange', true);
  await fireEvent(screen.getByLabelText('culture'), 'valueChange', true);
  await fireEvent.press(screen.getByText('Save Radar settings'));
  await screen.findByText('Radar settings saved');
  expect(call).toHaveBeenCalledWith(
    'radar',
    expect.objectContaining({ enabled: true, notify: false, services: ['culture'] }),
  );
});
it('requires a traveler to preview what the next Buddy will receive before approval', async () => {
  mockParams = { mode: 'introductions' };
  call.mockImplementation(async (_path, body) =>
    ok(
      body
        ? { state: 'requested' }
        : [
            {
              id: 'intro',
              role: 'traveler',
              state: 'suggested',
              market: 'City',
              service: 'culture',
              buddyName: 'Sky',
            },
          ],
    ),
  );
  await render(<Tools />);
  await screen.findByText('Preview introduction');
  expect(screen.queryByText('Approve introduction')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Name to share'), 'Taylor');
  await fireEvent.changeText(screen.getByLabelText('Goal to share'), 'Museum');
  await fireEvent.press(screen.getByText('Preview introduction'));
  await screen.findByText('Share with Sky');
  expect(call.mock.calls.filter((c) => c[1])).toHaveLength(0);
  await fireEvent.press(screen.getByText('Approve introduction'));
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith('introductions', {
      id: 'intro',
      action: 'approve',
      shared: { name: 'Taylor', goal: 'Museum', language: '' },
    }),
  );
});
it('shows only the approved brief to the recipient and opens no thread on reading it', async () => {
  mockParams = { mode: 'introductions' };
  call.mockResolvedValue(
    ok([
      {
        id: 'intro',
        role: 'recipient',
        state: 'requested',
        market: 'City',
        service: 'culture',
        buddyName: 'Sky',
        shared: { name: 'Taylor', goal: 'Museum', language: 'en' },
      },
    ]),
  );
  await render(<Tools />);
  await screen.findByText('Goal · Museum');
  expect(screen.queryByText('Open private conversation')).toBeNull();
  expect(call.mock.calls.filter((c) => c[1])).toHaveLength(0);
});
it('keeps the control arm in ordinary browsing without posting a brief', async () => {
  mockParams = { mode: 'gaps' };
  call.mockImplementation(async (p: string) =>
    ok(
      p === 'trip-options'
        ? [{ id: 'trip', title: 'My trip' }]
        : {
            windows: [
              {
                id: 'w',
                start: '2040-10-01T10:00:00Z',
                end: '2040-10-01T12:00:00Z',
                assignment: { id: 'a', arm: 'ordinary' },
              },
            ],
          },
    ),
  );
  await render(<Tools />);
  await fireEvent.press(await screen.findByText('My trip'));
  const window = await screen.findByText(/2040.*–/);
  await fireEvent.press(window);
  await screen.findByText('Browse Buddies');
  expect(screen.queryByText('Approve and send brief')).toBeNull();
  expect(call.mock.calls.filter((c) => c[1])).toHaveLength(0);
});
it('a poll that gets no answer keeps the open replacement requests until they expire; a refusal clears them', async () => {
  jest.useFakeTimers();
  try {
    mockParams = { mode: 'radar' };
    call.mockResolvedValue(ok({ market: 'Fixture', services: ['culture'], prefs: null }));
    const alerts = jest.mocked(cashRescueAlerts);
    const row = (proof: string, meeting: string, minutes: number) => ({ offer: 'o', proof, service: 'culture', market: 'Fixture', meeting, party: 2,
      start: '2030-12-10T13:00:00Z', end: '2030-12-10T14:00:00Z', expires: new Date(Date.now() + minutes * 60_000).toISOString(), price: 5000, responded: false });
    alerts.mockResolvedValueOnce({ ok: true, data: { alerts: [row('a', 'Public station', 60), row('b', 'Old harbour', 0.25)] } });
    await render(<Tools />);
    await act(async () => {});
    expect(screen.getByText(/Old harbour/)).toBeTruthy();
    alerts.mockResolvedValueOnce({ ok: false, error: 'degraded_unavailable', httpStatus: 503 });
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText(/Public station/)).toBeTruthy();
    expect(screen.queryByText(/Old harbour/)).toBeNull();
    expect(screen.getByText('Could not refresh. These are the last requests that loaded.')).toBeTruthy();
    alerts.mockResolvedValueOnce({ ok: false, error: 'forbidden', httpStatus: 403 });
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(screen.queryByText(/Public station/)).toBeNull();
  } finally { jest.useRealTimers(); }
});

it('an administrator may not publish an experience of their own, and reads why', async () => {
  mockParams = { mode: 'moderation' };
  call.mockImplementation(async (_path, body) => body ? { ok: false, error: 'own_buddy_profile' } : ok([{ series: 's', edition: 1, content: { title: 'Synthetic' } }]));
  await render(<Tools />);
  await fireEvent.press(await screen.findByText('Approve and publish'));
  await screen.findByText(/your own Buddy profile or account\. Another administrator has to decide it\. Nothing was changed\./);
});
