/**
 * The days of a trip, of its plan and of a passport are shown as they are stored, also where the clocks were moved
 * since: in Paraguay a day before October 2024, in Turkey a winter day before 2016.
 *
 * On the clock of a phone (phoneClock.ts): with Node's own clock this is right also when it is a day off on a phone.
 */
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react-native';
import { phoneDate } from '../../lib/__tests__/phoneClock.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }, useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../hooks/useNavBarCollapse', () => ({
  ...jest.requireActual('../../hooks/useNavBarCollapse'), NavBarFiller: () => null, useNavBarScrollHandler: () => jest.fn(),
}));
let mockExpiry = '';
jest.mock('../../services/entryRequirements', () => ({
  ...jest.requireActual('../../services/entryRequirements'), readMyPassports: jest.fn(async () => ({ ok: true, data: [{ id: 'pp', issuingCountry: 'US', label: 'Old one', expiryDate: mockExpiry, isPrimary: true }] })),
}));

import PassportManagerScreen from '../../../app/profile/edit/passports.tsx';
import { mockTripDetail } from '../../__fixtures__/tripDetail.ts';
import type { TripRow } from '../../services/trips.ts';
import { dayLabel } from '../itinerary/TimelineView.tsx';
import { TripHero } from '../TripPage.tsx';
import { TripsTab } from '../TripsTab.tsx';

const RealDate = Date;
afterEach(async () => { await cleanup(); globalThis.Date = RealDate; });

describe.each([
  ['America/Asuncion', { startDate: '2024-06-01', endDate: '2024-07-01' }, ['Jun 1 – Jul 1', 'Jun 2024 – Jul 2024', 'Jun 2024'], ['2024-06-04', 'Tue, Jun 4', 'Day 4, Jun 4']],
  ['Europe/Istanbul', { startDate: '2015-12-01', endDate: '2016-01-01' }, ['Dec 1 – Jan 1', 'Dec 2015 – Jan 2016', 'Dec 2015'], ['2015-12-04', 'Fri, Dec 4', 'Day 4, Dec 4']],
  ['Asia/Ho_Chi_Minh', { startDate: '2024-06-01', endDate: '2024-07-01' }, ['Jun 1 – Jul 1', 'Jun 2024 – Jul 2024', 'Jun 2024'], ['2024-06-04', 'Tue, Jun 4', 'Day 4, Jun 4']],
] as const)('on a phone in %s', (zone, dates, [days, months, month], [day, itsName, inTheTrip]) => {
  beforeEach(() => { globalThis.Date = phoneDate(zone); });

  it('a trip is named by its days and months', async () => {
    const trip = { ...mockTripDetail, ...dates, id: 'old', title: 'Lisbon', status: 'completed' as const };
    await render(<TripHero trip={trip} />);
    expect(screen.getByLabelText(new RegExp(`^${days.replace(' – ', ' to ')}, 20`))).toBeTruthy(); // read out as one range
    for (const end of days.split(' – ')) expect(screen.getByText(end)).toBeTruthy(); // on its boarding pass, one at each end
    await cleanup();
    await render(<TripsTab trips={[trip, { ...trip, id: 'older', startDate: '2010-03-10', endDate: '2010-03-14' }] as unknown as TripRow[]} isOwner />);
    for (const end of days.split(' – ')) expect(screen.getByText(new RegExp(`${end}$`))).toBeTruthy(); // on its boarding pass, either side of the line
    expect(screen.getByText(months.replace(' – ', ' to '))).toBeTruthy(); // in the row of all trips
  });

  it('a day of its plan is named as that day', () => {
    expect([dayLabel(day, null), dayLabel(day, dates.startDate)]).toEqual([itsName, inTheTrip]);
  });

  it('a passport is named by the month in which it runs out', async () => {
    mockExpiry = dates.startDate;
    await render(<PassportManagerScreen />);
    expect(await screen.findByText(month)).toBeTruthy();
  });
});
