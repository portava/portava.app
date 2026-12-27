import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
const mockAreas = jest.fn(); const mockConsent = jest.fn(); const mockSetConsent = jest.fn(); const mockPush = jest.fn(); const mockRemove = jest.fn();
// NOTE: isolates network/storage results so the mounted settings flow can exercise partial failure and withdrawal without a real account.
jest.mock('../../../services/mapPrivacy', () => ({ readProtectedPlaces: () => mockAreas(), readMapRouteConsent: () => mockConsent(), setMapRouteConsent: (...args: unknown[]) => mockSetConsent(...args), removeProtectedPlace: (...args: unknown[]) => mockRemove(...args) }));
// NOTE: navigation is observed rather than launching an actual map; the focus callback runs once per mount.
jest.mock('expo-router', () => ({ router: { push: (...args: unknown[]) => mockPush(...args) }, useFocusEffect: (callback: () => void) => { require('react').useEffect(callback, [callback]); } }));
// NOTE: owner remount behavior is covered by useInputAccountEpoch; this test keeps one authenticated owner stable.
jest.mock('../../../platform/input-assistance/hooks/useInputAccountEpoch', () => ({ useInputAccountEpoch: () => 1 }));
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { MapPrivacySection } from '../MapPrivacySection.tsx';
const words = { version: 'v1', title: 'Route contributions', what: 'What is shared.', who: 'Who sees it.', retention: '15 minutes.', off: 'Withdrawal removes it.' };
beforeEach(() => { jest.clearAllMocks(); setDiscoveryViewerFromSession('map-settings-owner'); mockAreas.mockResolvedValue([]); mockConsent.mockResolvedValue({ available: true, current: true, granted: true, disclosure: words }); mockSetConsent.mockResolvedValue(undefined); });
it('keeps protected-area controls reachable if the route-consent read fails', async () => {
  mockConsent.mockRejectedValue(new Error('offline'));
  const ui = await render(<MapPrivacySection />);
  await waitFor(() => expect(ui.getByText('Home')).toBeTruthy());
  fireEvent.press(ui.getByText('Home'));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/map', params: { protectArea: 'home' } });
  expect(ui.getByText('Some map privacy settings could not be read. Please retry.')).toBeTruthy();
});
it('failed withdrawal displays paused state and an explicit retry', async () => {
  mockSetConsent.mockRejectedValue(new Error('offline'));
  const ui = await render(<MapPrivacySection />);
  await waitFor(() => expect(ui.getByTestId('map-route-flow-consent')).toBeTruthy());
  fireEvent(ui.getByTestId('map-route-flow-consent'), 'valueChange', false);
  await waitFor(() => expect(ui.getByText('Retry route withdrawal')).toBeTruthy());
  expect(ui.getByTestId('map-route-flow-consent').props.value).toBe(false);
  fireEvent.press(ui.getByText('Retry route withdrawal'));
  await waitFor(() => expect(mockSetConsent).toHaveBeenCalledTimes(2));
});
it('an unavailable reviewed disclosure never presents an enabled opt-in switch', async () => {
  mockConsent.mockResolvedValue({ available: false, current: false, granted: false, disclosure: null });
  const ui = await render(<MapPrivacySection />);
  await waitFor(() => expect(ui.getByTestId('map-route-flow-consent').props.disabled).toBe(true));
  expect(mockSetConsent).not.toHaveBeenCalled();
});

describe('removing a protected area', () => {
  const home = { category: 'home', latitude: 30.27, longitude: -97.74, radiusMeters: 1500 };
  const press = async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const ui = await render(<MapPrivacySection />);
    fireEvent.press(await ui.findByText('Remove home protection'));
    alert.mock.calls[0][2]!.find(button => button.text === 'Remove')!.onPress!();
    return ui;
  };
  it('a lost answer: asks again, and shows the area as gone when the server had removed it', async () => {
    mockAreas.mockResolvedValue([home]); mockRemove.mockImplementation(async () => { mockAreas.mockResolvedValue([]); throw new Error('network'); });
    const ui = await press();
    await waitFor(() => expect(ui.getByText('Home')).toBeTruthy());
    expect(ui.queryByText('Home · protected')).toBeNull();
    expect(ui.queryByText(/could not be|may no longer/)).toBeNull();
  });
  it('never says protected while nobody can say, and settles it later', async () => {
    mockAreas.mockResolvedValue([home]); mockRemove.mockImplementation(async () => { mockAreas.mockRejectedValue(new Error('offline')); throw new Error('offline'); });
    const ui = await press();
    await waitFor(() => expect(ui.getByText('Home · not confirmed')).toBeTruthy());
    expect(ui.getByText('The answer was lost, so this home area may no longer be protected.')).toBeTruthy();
    mockAreas.mockResolvedValue([]);
    fireEvent.press(ui.getByText('Check home protection again'));
    await waitFor(() => expect(ui.getByText('Home')).toBeTruthy());
  });
  it('a refusal: says that the area is still protected', async () => {
    mockAreas.mockResolvedValue([home]); mockRemove.mockRejectedValue(new Error('refused'));
    const ui = await press();
    await waitFor(() => expect(ui.getByText('Your home area could not be removed. It is still protected. Please try again.')).toBeTruthy());
    expect(ui.getByText('Home · protected')).toBeTruthy();
  });
});
