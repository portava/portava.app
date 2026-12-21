import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { NotificationCard } from '../cards/NotificationCard.tsx';

it('keeps the secondary notification action separate from opening the notification', async () => {
  const open = jest.fn();
  const accept = jest.fn();
  const view = await render(<NotificationCard notification={{
    id: 'n', userId: 'u', category: 'trips', eventType: 'invite', priority: 'normal',
    title: 'Trip invitation', body: 'A new invite', actionUrl: null, imageUrl: null,
    sourceType: null, sourceId: null, actorId: null, metadata: null, privacyLevel: 'private',
    readAt: null, dismissedAt: null, expiresAt: null, createdAt: '2026-01-01T00:00:00Z',
  }} onPress={open} onAction={accept} actionLabel="Accept" />);
  await fireEvent.press(view.getByRole('button', { name: 'Accept' }));
  expect(accept).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  await fireEvent.press(view.getByRole('button', { name: 'Trip invitation' }));
  expect(open).toHaveBeenCalledTimes(1);
  expect(accept).toHaveBeenCalledTimes(1);
});
