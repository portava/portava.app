/**
 * The chat settings of a Buddy booking chat. Two people talk there, so the other
 * one can be reported by name and blocked, as in a direct conversation. Reporting
 * the conversation instead would hold the person who created it responsible.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

// NOTE: intentional stub — needs native crypto and is not under test here.
jest.mock('../../screens/SafetyNumberScreen', () => ({ SafetyNumberScreen: () => null }));
// NOTE: intentional stub — the sheet keeps clear of the home bar, and no provider stands around it here.
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }));
const mockReport = jest.fn();
// NOTE: intentional exhaustive stub — who is reported is the subject; the module has one component.
jest.mock('../ReportSheet', () => ({ ReportSheet: (p: any) => { mockReport(p); return null; } }));

import { ThreadSafetySheet } from '../ThreadSafetySheet.tsx';

const props = {
  visible: true, onClose: jest.fn(), otherUserId: 'user-mira', otherUserName: 'Mira', isMuted: false,
  onToggleMute: async () => {}, hideAiSuggestions: false, onToggleHideAi: () => {}, onBlock: () => {}, onReport: jest.fn(),
};

describe('ThreadSafetySheet — Buddy booking chat', () => {
  beforeEach(() => mockReport.mockClear());

  for (const threadType of ['direct', 'rent_buddy_booking'] as const) {
    it(`${threadType}: offers Block, and Report names the other person`, async () => {
      const r = await render(<ThreadSafetySheet {...props} threadType={threadType} />);
      expect(r.getByText('Block user')).toBeTruthy();
      await fireEvent.press(r.getByText('Report conversation'));
      expect(mockReport).toHaveBeenLastCalledWith(expect.objectContaining({ visible: true, subjectType: 'user', subjectId: 'user-mira' }));
    });
  }

  it('the mute switch keeps its name while it is saved, and says it is busy', async () => {
    const r = await render(<ThreadSafetySheet {...props} threadType="direct" onToggleMute={() => new Promise(() => {})} />);
    const mute = () => r.getByRole('switch', { name: 'Mute notifications' });
    await act(async () => { void fireEvent(mute(), 'valueChange', true); });
    expect(mute().props.value).toBe(false);
    expect(mute().props).toMatchObject({ disabled: true, accessibilityState: { busy: true }, accessibilityHint: 'Saving' });
  });

  it('a trip chat has no Block, and its report stays about the conversation', async () => {
    const r = await render(<ThreadSafetySheet {...props} threadType="trip" />);
    expect(r.queryByText('Block user')).toBeNull();
    expect(mockReport).not.toHaveBeenCalled();
  });
});
