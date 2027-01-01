/** /passport/country/:country: what its cover says about the stamps, and what stands under "Good to know". */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import CountryStampsScreen from '../country/[country].tsx';
import { mapStamp } from '../../../src/services/passportStampMappers.ts';

const mockStamps = jest.fn();
const mockEssentials = jest.fn();
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useLocalSearchParams: () => ({ country: 'Japan' }) }));
jest.mock('../../../src/services/passportStamps.ts', () => ({
  ...jest.requireActual('../../../src/services/passportStamps.ts'),
  getMyPassportStamps: (...args: unknown[]) => mockStamps(...args),
}));
jest.mock('../../../src/services/countryEssentials.ts', () => ({
  ...jest.requireActual('../../../src/services/countryEssentials.ts'),
  getCountryEssentials: (...args: unknown[]) => mockEssentials(...args),
}));

const stamp = (id: string, revoked = false) => mapStamp({
  id, stamp_type: 'city', title_override: id, city: id, country: 'Japan', earned_at: '2026-10-22T12:00:00Z', is_revoked: revoked,
});
beforeEach(() => { mockEssentials.mockReset().mockResolvedValue(null); });

it('does not count a revoked stamp as earned, and still shows it in words', async () => {
  mockStamps.mockResolvedValue({ ok: true, data: [stamp('Tokyo'), stamp('Kyoto', true)] });
  await render(<CountryStampsScreen />);
  expect(await screen.findByText('1 stamp earned')).toBeTruthy();
  expect(screen.getAllByText('Kyoto').length).toBeGreaterThan(0);
  expect(screen.getByText('Revoked')).toBeTruthy();
});

it('says no number when the stamps could not be read', async () => {
  mockStamps.mockResolvedValue({ ok: false, status: 500, message: 'no' });
  await render(<CountryStampsScreen />);
  await screen.findByRole('button', { name: /again|retry/i });
  expect(screen.queryByText(/earned$/)).toBeNull();
});
