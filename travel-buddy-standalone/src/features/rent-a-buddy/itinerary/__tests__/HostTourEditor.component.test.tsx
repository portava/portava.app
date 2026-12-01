import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import { HostTourEditor } from '../HostTourEditor';
import { getHostTour, saveHostTour } from '../../../../services/rentABuddy';
import type { TourStop } from '../types';

// NOTE: Isolate API calls from the real Supabase client and its authentication refresh timer.
jest.mock('../../../../services/rentABuddy', () => ({ getHostTour: jest.fn(), saveHostTour: jest.fn() }));
// NOTE: Supply only the local test host without starting the real auth session.
jest.mock('../../../../context/SessionContext', () => ({ useSession: () => ({ userId: 'host' }) }));
// NOTE: Hold the viewer scope constant without mounting an authenticated session.
jest.mock('../../../../hooks/usePrivateSurfaceKey', () => ({ usePrivateSurfaceKey: () => 'host:1' }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../../../wall/hooks/useReducedMotionSetting', () => ({ ...jest.requireActual('../../../wall/hooks/useReducedMotionSetting'), useReducedMotionSetting: () => true }));

it('reorders a saved route, previews exactly what a guest can see, and saves the full route with its revision', async () => {
  const market: TourStop = { landmark: 'Market', kind: 'market', teaser: 'Morning tasting', details: 'Meet at stall seven', preview: true };
  const park: TourStop = { landmark: 'Hidden grove', kind: 'park', teaser: '', details: 'Private gate', preview: false };
  jest.mocked(getHostTour).mockResolvedValue({ ok: true, data: { revision: 4, stops: [market, park] } });
  jest.mocked(saveHostTour).mockResolvedValue({ ok: true, data: { revision: 5, stops: [park, market] } });
  const close = jest.fn();
  const screen = await render(<HostTourEditor packageId="p" title="Market walk" durationH={1} onClose={close} />);
  await waitFor(() => expect(screen.getByDisplayValue('Market')).toBeTruthy());
  await fireEvent.press(screen.getAllByText('Move later')[0]);
  expect(screen.getByLabelText('Landmark name for stop 1').props.value).toBe('Hidden grove');
  await fireEvent.press(screen.getByText('Customer preview'));
  expect(screen.getByText('1 featured · 2 tour stops')).toBeTruthy();
  expect(screen.getByText('Market')).toBeTruthy();
  expect(screen.queryByText('Hidden grove')).toBeNull();
  expect(screen.queryByText('Meet at stall seven')).toBeNull();
  await fireEvent.press(screen.getByText('Save itinerary'));
  expect(saveHostTour).toHaveBeenCalledWith('p', { revision: 4, stops: [park, market] });
  expect(close).toHaveBeenCalledTimes(1);
});
