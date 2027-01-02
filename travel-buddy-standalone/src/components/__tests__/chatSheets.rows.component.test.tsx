/**
 * The two sheets of a chat: a row says what its switch does when it is on, and says it the same way to everybody.
 *
 * A muted chat read "Unmute notifications" beside a switch that was on, so the row said the opposite of the switch. And
 * "Show original by default" was "Show original first" for a person who listens: they could not find by voice what
 * they were told on the page.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — the report form and the safety number are their own screens.
jest.mock('../../screens/SafetyNumberScreen', () => ({ SafetyNumberScreen: () => null }));
jest.mock('../ReportSheet', () => ({ ReportSheet: () => null }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }));

import { ThreadSafetySheet } from '../ThreadSafetySheet.tsx';
import { TranslationSettingsSheet } from '../TranslationSettingsSheet.tsx';

const safety = { visible: true, onClose: jest.fn(), threadType: 'direct' as const, otherUserId: 'u', isMuted: false, onToggleMute: jest.fn(async () => {}), hideAiSuggestions: false, onToggleHideAi: jest.fn() };
const translation = { visible: true, onClose: jest.fn(), autoTranslate: true, showOriginalFirst: false, onChangeAutoTranslate: jest.fn(), onChangeShowOriginalFirst: jest.fn() };
const switches = () => screen.getAllByRole('switch').map((one) => ({ name: one.props.accessibilityLabel as string, on: one.props.value ?? one.props.accessibilityState?.checked }));
beforeEach(() => jest.clearAllMocks());

it.each([true, false])('chat settings with everything %s: the words stay, only the switches move', async (on) => {
  await render(<ThreadSafetySheet {...safety} isMuted={on} hideAiSuggestions={on} />);
  expect(switches()).toEqual([{ name: 'Hide AI suggestions', on }, { name: 'Mute notifications', on }]);
  for (const { name } of switches()) expect(screen.getByText(name)).toBeTruthy();
  expect(screen.queryByText(/Unmute|Re-enable/)).toBeNull();
  expect(screen.getByText('Silences alerts from this chat, except safety alerts')).toBeTruthy();
});

it('a switch asks for the other state of what it is named after', async () => {
  await render(<ThreadSafetySheet {...safety} isMuted />);
  await act(async () => { fireEvent(screen.getByRole('switch', { name: 'Mute notifications' }), 'valueChange', false); });
  expect(safety.onToggleMute).toHaveBeenCalledTimes(1);
});

it.each([[true, true], [true, false], [false, true]])('translation (%s, %s): every switch has the name that is written beside it', async (autoTranslate, showOriginalFirst) => {
  await render(<TranslationSettingsSheet {...translation} autoTranslate={autoTranslate} showOriginalFirst={showOriginalFirst} />);
  const [auto, original, saver] = switches();
  expect(auto).toEqual({ name: 'Auto-translate messages', on: autoTranslate });
  expect(original).toEqual({ name: 'Show the original first', on: showOriginalFirst });
  expect(saver.name).toBe('Data saver');
  for (const { name } of switches()) expect(screen.getByText(name)).toBeTruthy();
});

it('what a switch asks for is what its row says', async () => {
  await render(<TranslationSettingsSheet {...translation} />);
  await act(async () => { fireEvent(screen.getByRole('switch', { name: 'Show the original first' }), 'valueChange', true); });
  expect(translation.onChangeShowOriginalFirst).toHaveBeenCalledWith(true);
  await act(async () => { fireEvent(screen.getByRole('switch', { name: 'Auto-translate messages' }), 'valueChange', false); });
  expect(translation.onChangeAutoTranslate).toHaveBeenCalledWith(false);
});

it('says how far the choices reach: translation this chat, data saver every chat, the language in the settings', async () => {
  await render(<TranslationSettingsSheet {...translation} />);
  expect(screen.getByText('Translation is set for this chat only. Choose your language in Settings, under Content Language.')).toBeTruthy();
  expect(screen.getByText('For all your chats')).toBeTruthy();
});
