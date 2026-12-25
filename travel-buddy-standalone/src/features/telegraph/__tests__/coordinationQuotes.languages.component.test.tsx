/** A quick status inside a sentence stands in the quotation marks of the language, whoever builds the sentence: the panel or the sending. */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

const mockSend = jest.fn();
// NOTE: intentional stub — the one door to the network; what became of the status is its answer.
jest.mock('../kinds/kindsApi.ts', () => ({ sendSafety: () => mockSend(), sendTypedMessage: jest.fn() }));
// NOTE: intentional stub — expo-router's navigator is not mounted under jest.
jest.mock('expo-router', () => ({ router: { push: jest.fn() }, useFocusEffect: () => {} }));

const RESPONSE = {
  coordination: {
    threadId: 't1', generatedAt: 'x', plan: { objectId: 'm1', title: 'Dinner', startsAt: 'x', endsAt: 'y', leaveByAt: 'z' }, state: 'ASSEMBLING', coordinating: true, legalNext: [],
    quickStates: [], arrivedCount: 0, onMyWayCount: 0, decisions: [], commitments: [],
    rendezvous: [{ id: 'r1', senderId: 'u', createdAt: 'x', payload: { checkpoint: 'North gate', landmark: 'the kiosk' } }],
  },
  stateProvenance: 'DERIVED_FROM_PLAN_TIMELINE', scanned: 1,
} as never;

const SAID = {
  en: { quoted: '“On my way”', place: 'North gate — the kiosk' },
  ar: { quoted: '«في الطريق»', place: '\u200F\u2068North gate\u2069 — \u2068the kiosk\u2069' },
  ko: { quoted: '‘가는 중’', place: 'North gate: the kiosk' },
};

describe.each(['en', 'ar', 'ko'] as const)('a quick status that did not arrive, in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../coordination/CoordinationPanel.tsx') as typeof import('../coordination/CoordinationPanel.tsx'),
    ...require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts'),
  }));

  it.each([
    ['nobody knows whether it was sent', { ok: false, unconfirmed: true }],
    ['an earlier one was removed', { ok: true, data: { id: 'm', deleted: true } }],
  ])('%s', async (_what, answer) => {
    const { CoordinationPanel, render, screen, fireEvent, withoutMarks } = app();
    mockSend.mockResolvedValue(answer);
    await render(<CoordinationPanel threadId="t1" initialResponse={RESPONSE} />);
    expect(screen.getByText(SAID[locale].place)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('telegraph-quick-state-ON_MY_WAY'));
    const alert = await screen.findByTestId('telegraph-quick-state-error');
    expect(withoutMarks([alert.props.children].flat().join(''))).toContain(SAID[locale].quoted);
  });
});
