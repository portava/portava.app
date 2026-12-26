/**
 * The notice "Your post was not approved" says that the decision can be appealed. Its link, as the server writes it
 * (services/notifications/NotificationTemplateService.ts), opens the form for that very post, and the appeal names it.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { normalizeNotificationRoute } from '../../src/lib/notificationRoute.ts';
import { submitAppeal } from '../../src/services/appeals.ts';
import AppealsScreen from '../appeals.tsx';

const LINK = '/appeals?targetType=post&targetId=b0000000-0000-4000-8000-000000000002';
/** What the router hands to the page for the path that the inbox opens. */
const mockParams = () => {
  const opened = normalizeNotificationRoute(LINK);
  return Object.fromEntries(new URLSearchParams(opened!.split('?')[1]));
};
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams(), router: { back: jest.fn(), canGoBack: () => true, replace: jest.fn() } }));
jest.mock('../../src/services/appeals.ts', () => ({
  ...jest.requireActual('../../src/services/appeals.ts'),
  submitAppeal: jest.fn(async () => ({})), getMyAppeals: jest.fn(async () => ({ appeals: [], page: 1, limit: 20 })), getMyRestrictions: jest.fn(async () => []),
}));
// NOTE: intentionally exhaustive; insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive; the tab bar's animated context is not under test.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => undefined, NavBarFiller: () => null }));

it('opens the form for the post that the notice is about, and appeals that post', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<AppealsScreen />);
  expect(screen.getByText('Submit Appeal · post')).toBeTruthy();
  await fireEvent.changeText(screen.getByPlaceholderText(/Explain why/), 'It breaks no rule, please look again.');
  await act(async () => { await fireEvent.press(screen.getByLabelText('Submit Appeal')); });
  expect(submitAppeal).toHaveBeenCalledWith({ targetType: 'post', targetId: 'b0000000-0000-4000-8000-000000000002', reason: 'It breaks no rule, please look again.', evidenceUrl: undefined });
  expect(alert).toHaveBeenCalledWith('Appeal submitted', expect.any(String));
});
