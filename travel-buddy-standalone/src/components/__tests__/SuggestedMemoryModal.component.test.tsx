/** A suggestion stays until the server has dismissed it. */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
const mockDismiss = jest.fn();
jest.mock('../../services/passportStamps', () => ({
  ...jest.requireActual('../../services/passportStamps'),
  dismissPassportSuggestion: (id: string) => mockDismiss(id),
}));

import { SuggestedMemoryModal } from '../SuggestedMemoryModal.tsx';

it('a refused "Not now" is said, and the next one closes the suggestion', async () => {
  const onDismissed = jest.fn(), onClose = jest.fn();
  mockDismiss.mockResolvedValueOnce({ ok: false, message: 'db_error' }).mockResolvedValue({ ok: true });
  const suggestion = { id: 's1', title: 'Fado night', city: 'Lisbon', country: 'Portugal', verificationLevel: 'none', suggestionReason: 'You were there' } as any;
  await render(<SuggestedMemoryModal visible suggestion={suggestion} onClose={onClose} onAccepted={jest.fn()} onDismissed={onDismissed} />);
  await fireEvent.press(screen.getByText(/^(Skip|Not now|Dismiss)/));
  await waitFor(() => expect(screen.getByText('The suggestion was not dismissed. Please try again.')).toBeTruthy());
  expect(onDismissed).not.toHaveBeenCalled(); expect(onClose).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText(/^(Skip|Not now|Dismiss)/));
  await waitFor(() => expect(onDismissed).toHaveBeenCalledWith('s1'));
});
