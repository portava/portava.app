import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { TripPlanSection } from '../../features/trips/planning/TripPlanSection.tsx';
import { TripPlanPrivacyCard } from '../../features/trips/planning/TripPlanPrivacyCard.tsx';
import { TripPlanAttendanceCard } from '../../features/trips/plans/TripPlanAttendanceCard.tsx';
import { shareCardRead } from '../../features/trips/planning/shareCardRead.ts';

it('shares sibling reads only within one trip and mounted viewer scope', async () => {
  const load = jest.fn(async (id: string) => id);
  const one = shareCardRead(load);
  const two = shareCardRead(load);
  const a = one('trip');
  expect(one('trip')).toBe(a);
  expect(two('trip')).not.toBe(a);
  expect(one('other')).not.toBe(a);
  expect(load).toHaveBeenCalledTimes(3);
  await expect(a).resolves.toBe('trip');
});

it('does not reuse an unfinished read after a write or on a later refresh', async () => {
  let finish!: (value: string) => void;
  const prior = new Promise<string>(resolve => { finish = resolve; });
  const load = jest.fn(async () => 'new').mockReturnValueOnce(prior);
  const read = shareCardRead(load);
  const before = read('trip');
  await Promise.resolve();
  await expect(read('trip')).resolves.toBe('new');
  finish('old');
  await expect(before).resolves.toBe('old');
  expect(load).toHaveBeenCalledTimes(2);
});

it('lets the viewer retry after a failed read', async () => {
  const load = jest.fn(async () => 'ok').mockRejectedValueOnce(new Error('offline'));
  const read = shareCardRead(load);
  await expect(read('trip')).rejects.toThrow('offline');
  await expect(read('trip')).resolves.toBe('ok');
});

it('opens all three plan views with one read and makes another request on manual refresh', async () => {
  const fetchPlan = jest.fn(async () => ({ items: [], canEdit: false }));
  const shared = jest.fn(shareCardRead(fetchPlan));
  const props = { tripId: 'trip', currentUserId: 'viewer', loadPlans: shared };
  const safeReturn = { session: null, asking: false, update: jest.fn(), dismiss: jest.fn(), refresh: jest.fn() };
  await render(<SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 44, bottom: 34, left: 0, right: 0 },
  }}>
    <TripPlanSection {...props} isOwner={false} safeReturn={safeReturn} />
    <TripPlanPrivacyCard {...props} />
    <TripPlanAttendanceCard {...props} loadStructure={jest.fn().mockResolvedValue({ state: 'off' })} />
  </SafeAreaProvider>);
  await screen.findByText('No plans yet.');
  await screen.findByTestId('plan-privacy-empty');
  expect(shared.mock.calls).toEqual([['trip'], ['trip'], ['trip']]);
  expect(fetchPlan).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByLabelText('Refresh trip plan'));
  expect(fetchPlan.mock.calls).toEqual([['trip'], ['trip']]);
});
