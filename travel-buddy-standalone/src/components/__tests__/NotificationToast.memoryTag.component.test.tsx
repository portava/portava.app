import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { NotificationToastProvider, showNotificationToast } from '../NotificationToast.tsx';
import { activityUpdate } from '../../services/notificationTagPrivacy.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { tagDisplayState } from '../../services/tagDisplayPrivacy.ts';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

it('never paints a raw Memory title or destination and expires its neutral toast on an account change', async () => {
  setDiscoveryViewerFromSession('viewer');
  expect(tagDisplayState().ownerId).toBe('viewer');
  const push = jest.spyOn(router, 'push').mockImplementation(() => {});
  const prompt = activityUpdate('viewer');
  try {
    await render(<NotificationToastProvider>{null}</NotificationToastProvider>);
    for (const eventType of ['trip.memory_tagged','pulse.user_tagged','telegraph.mention']) {
      await act(() => { showNotificationToast({ ...prompt, title: '@hidden', eventType, actionUrl: '/memory/secret' }); });
    }
    expect(screen.queryByText('@hidden')).toBeNull();
    await act(() => { showNotificationToast(prompt); });
    await fireEvent.press(screen.getByText('New activity'));
    expect(push).toHaveBeenCalledWith('/notifications');
    expect(push).not.toHaveBeenCalledWith('/memory/secret');
    await act(() => { setDiscoveryViewerFromSession('another'); });
    expect(screen.queryByText('New activity')).toBeNull();
    await act(() => { showNotificationToast(prompt); });
    expect(screen.queryByText('New activity')).toBeNull();
  } finally { push.mockRestore(); await act(() => { setDiscoveryViewerFromSession(null); }); }
});
