import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import Tools from '../marketplace-tools';
import { cashRescueAlerts, rabProduct } from '../../../src/services/rentABuddy';
/** The year these dates lie in: always 14 years ahead, so that none of them is ever over. */
const YEAR = new Date().getFullYear() + 14;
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
  await fireEvent(screen.getByLabelText('Culture'), 'valueChange', true);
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
                start: `${YEAR}-10-01T10:00:00Z`,
                end: `${YEAR}-10-01T12:00:00Z`,
                assignment: { id: 'a', arm: 'ordinary' },
              },
            ],
          },
    ),
  );
  await render(<Tools />);
  await fireEvent.press(await screen.findByText('My trip'));
  const window = await screen.findByText(new RegExp(`${YEAR}.* to `));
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
it('a change whose sign-in could not be checked says so, and that nothing was changed', async () => {
  mockParams = { mode: 'moderation' };
  call.mockImplementation(async (_path, body) => body ? { ok: false, error: 'unauthenticated', transportFailed: true } : ok([{ series: 's', edition: 1, content: { title: 'Synthetic' } }]));
  await render(<Tools />);
  await fireEvent.press(await screen.findByText('Approve and publish'));
  await screen.findByText('Could not check your sign-in, so nothing was changed. Please try again.');
});
it('a tool that could not be read can be read again', async () => {
  mockParams = { mode: 'insights' };
  call.mockResolvedValue({ ok: false, error: 'network_error', transportFailed: true });
  await render(<Tools />);
  expect(await screen.findByText('Rumazi did not answer. Please try again.')).toBeTruthy();
  const reads = call.mock.calls.length;
  await fireEvent.press(screen.getByText('Try again'));
  expect(call.mock.calls.length).toBeGreaterThan(reads);
});
it('a change without an answer is not called failed, is sent once, and the tool is read again', async () => {
  mockParams = { mode: 'radar' };
  call.mockImplementation(async (_p, b) => (b ? { ok: false, error: 'no_answer', transportFailed: true } : ok({ market: 'Fixture', services: ['culture'], prefs: null })));
  await render(<Tools />);
  await screen.findByText('Fixture');
  const reads = () => call.mock.calls.filter((c) => !c[1]).length;
  const before = reads();
  await fireEvent(screen.getByLabelText('Culture'), 'valueChange', true);
  await fireEvent.press(screen.getByText('Save Radar settings'));
  expect(await screen.findByText(/did not answer, and your changes are not saved yet. What you entered is still here/)).toBeTruthy();
  expect(screen.getByLabelText('Culture').props.value).toBe(true);
  expect(call.mock.calls.filter((c) => c[1])).toHaveLength(1);
  expect(reads()).toBe(before + 1);
});
it('Radar settings without an answer: typed values stay, and are called saved only when the server holds them', async () => {
  mockParams = { mode: 'radar' };
  const old = { enabled: true, notify: true, services: ['culture'], radius_km: 10, daily_limit: 2, opens: '09:00:00', closes: '17:00:00', zone: 'Europe/Lisbon' };
  let prefs = old;
  call.mockImplementation(async (_p, b) => (b ? { ok: false, error: 'no_answer', transportFailed: true } : ok({ market: 'Fixture', services: ['culture'], prefs })));
  await render(<Tools />);
  await screen.findByText('Fixture');
  await fireEvent.changeText(screen.getByLabelText('Radius from your public service base (km)'), '25');
  await fireEvent.press(screen.getByText('Save Radar settings'));
  expect(await screen.findByText(/your changes are not saved yet/)).toBeTruthy();
  expect(screen.getByDisplayValue('25')).toBeTruthy();
  prefs = { ...old, radius_km: 25 };
  await fireEvent.press(screen.getByText('Save Radar settings'));
  expect(await screen.findByText('Radar settings saved')).toBeTruthy();
});
it('a replacement alert whose reply got no answer is read again, not answered again', async () => {
  mockParams = { mode: 'radar' };
  call.mockResolvedValue(ok({ market: 'Fixture', services: ['culture'], prefs: null }));
  const row = { offer: 'fixture-offer', proof: 'fixture-proof', service: 'culture', market: 'Fixture', meeting: 'Public station',
    party: 2, start: '2030-12-10T13:00:00Z', end: '2030-12-10T14:00:00Z', expires: '2030-12-10T12:59:00Z', price: 5000, responded: false };
  const alerts = jest.mocked(cashRescueAlerts);
  alerts.mockReset().mockResolvedValueOnce({ ok: true, data: { alerts: [row] } })
    .mockResolvedValueOnce({ ok: false, error: 'no_answer', transportFailed: true } as never)
    .mockResolvedValue({ ok: true, data: { alerts: [{ ...row, responded: true }] } });
  await render(<Tools />);
  await fireEvent.press(await screen.findByText('Accept this replacement alert'));
  expect(await screen.findByText('Withdraw availability')).toBeTruthy();
  expect(screen.getByText(/The requests below show whether your reply was saved/)).toBeTruthy();
  expect(alerts.mock.calls.filter((c) => c[0])).toHaveLength(1);
});

it('a gap brief asks for days, times and dollars, and never for coordinates or cents', async () => {
  mockParams = { mode: 'gaps' };
  call.mockImplementation(async (p: string) => ok(p === 'trip-options' ? [{ id: 'trip', title: 'My trip' }] : { windows: [{
    id: 'w', start: `${YEAR}-10-01T10:00:00Z`, end: `${YEAR}-10-01T14:00:00Z`,
    assignment: { id: 'a', arm: 'gap', market: 'Kyoto', service: 'city', areaLat: 35.0116, areaLng: 135.7681 },
  }] }));
  await render(<Tools />);
  await fireEvent.press(await screen.findByText('My trip'));
  await fireEvent.press(await screen.findByText(new RegExp(`${YEAR}.* to `)));
  await screen.findByText('Preview shared brief');
  expect(screen.queryByText(/ISO|offset|cents|latitude|longitude/i)).toBeNull();
  for (const wrong of ['12.345', '1.2.3', '0', '']) {
    await fireEvent.changeText(screen.getByLabelText('Total budget (USD)'), wrong);
    await fireEvent.press(screen.getByText('Preview shared brief'));
    expect(screen.queryByText('What Buddies will see')).toBeNull();
  }
  await fireEvent.changeText(screen.getByLabelText('Total budget (USD)'), '75.5');
  await fireEvent.changeText(screen.getByLabelText('What you want to do'), 'Temples');
  await fireEvent.press(screen.getByText('Preview shared brief'));
  expect(screen.getByText('Total budget · USD 75.50')).toBeTruthy();
  expect(screen.getByText('Service · City Explorer')).toBeTruthy();
  expect(screen.getByText(new RegExp(`^Firm return · .*${YEAR}`))).toBeTruthy();
  await fireEvent.press(screen.getByText('Approve and send brief'));
  await waitFor(() => expect(call.mock.calls.some((c) => c[1])).toBe(true));
  expect(call.mock.calls.find((c) => c[1])![1]).toMatchObject({
    startsAt: `${YEAR}-10-01T10:00:00.000Z`, returnBy: `${YEAR}-10-01T14:00:00Z`,
    shared: { budgetMinor: 7550, areaLat: 35, areaLng: 135.8, service: 'city', goal: 'Temples' },
  });
});
it('the months of the private numbers are named and moved with buttons', async () => {
  mockParams = { mode: 'insights' };
  call.mockResolvedValue(ok({ offers: 1, accepted: 0, expired: 0, servedMinutes: 0, gaps: [], unmetDemand: [{ service: 'nightlife', travelers: 6 }] }));
  await render(<Tools />);
  await screen.findByText('Nightlife Guide · 6 travelers');
  const first = String(call.mock.calls[0]![0]);
  expect(first).toMatch(/month=\d{4}-\d{2}-01$/);
  expect(screen.queryByText(/YYYY|\d{4}-\d{2}/)).toBeNull(); // neither to type nor to read
  await fireEvent.press(screen.getByText('Month before'));
  await waitFor(() => expect(call.mock.calls.length).toBeGreaterThan(1));
  expect(Date.parse(first.slice(-10)) - Date.parse(String(call.mock.calls.at(-1)![0]).slice(-10))).toBeGreaterThan(27 * 86400000);
});

it('insights say lengths, days and services in words', async () => {
  mockParams = { mode: 'insights' };
  call.mockResolvedValue(ok({
    offers: 3, accepted: 1, expired: 1, responseMinutes: 95, servedMinutes: 330,
    gaps: [{ date: '2027-01-04', block: 'latenight', zone: 'Asia/Tokyo' }],
    unmetDemand: [{ service: 'city', travelers: 1 }],
  }));
  await render(<Tools />);
  // Each number stands above what it counts, in one spoken element.
  const said = (n: any): string => (typeof n === 'string' ? n : n.children.map(said).join(' '));
  expect(said((await screen.findByText('Average time to submit an offer')).parent)).toBe('1 h 35 min Average time to submit an offer');
  expect(said(screen.getByText('Verified service time').parent)).toBe('5 h 30 min Verified service time');
  expect(said(screen.getByText('Late night · Tokyo time').parent)).toBe('Mon 4 Jan Late night · Tokyo time');
  expect(screen.getByText(/ · 1 traveler$/)).toBeTruthy();
  expect(screen.queryByText(/latenight|2027-01-04/)).toBeNull();
});
it('an empty list of introductions says how one comes about', async () => {
  mockParams = { mode: 'introductions' };
  call.mockResolvedValue(ok([]));
  await render(<Tools />);
  expect(await screen.findByText(/^No introductions yet\./)).toBeTruthy();
});
it('an introduction says where it stands in words', async () => {
  mockParams = { mode: 'introductions' };
  call.mockResolvedValue(ok([{ id: 'i1', role: 'traveler', buddyName: 'Aya', market: 'Kyoto', service: 'city', state: 'requested' }]));
  await render(<Tools />);
  expect(await screen.findByText('Aya')).toBeTruthy();
  expect(screen.getByText(/^Kyoto · .+$/)).toBeTruthy();
  expect(screen.getByText('Waiting for an answer')).toBeTruthy();
});
it('a gap page without a usable trip says so', async () => {
  mockParams = { mode: 'gaps' };
  call.mockResolvedValue(ok([]));
  await render(<Tools />);
  expect(await screen.findByText(/^You have no trip yet that this can fill\./)).toBeTruthy();
});
it('starts afresh when a link opens another part of the page', async () => {
  mockParams = { mode: 'radar' };
  call.mockResolvedValue(ok({ market: 'Fixture', services: ['culture'], prefs: null }));
  await render(<Tools />);
  await screen.findByText('Fixture');
  // The answer of the part before is no list, and this part goes through one: the app crashed.
  mockParams = { mode: 'gaps' };
  call.mockReturnValue(new Promise(() => {}));
  await screen.rerender(<Tools />);
  expect(screen.queryByText('Fixture')).toBeNull();
});
