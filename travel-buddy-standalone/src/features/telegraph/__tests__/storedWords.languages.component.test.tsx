/**
 * Words of ours that are stored in a message are English for everyone; each reader's app says them in its own language.
 * What people wrote themselves is never touched. And the English that a phone writes into an error reaches nobody who
 * reads another language.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

const envelope = (kind: string, payload: unknown) => JSON.stringify({ kind, envelopeVersion: '1', payload });
const READ_AS = {
  en: ['I need help', "I'm OK", 'Meet at Cầu Rồng', 'Share a ride back'],
  vi: ['Tôi cần giúp đỡ', 'Tôi ổn', 'Gặp nhau tại Cầu Rồng', 'Đi chung xe về'],
  ar: ['أحتاج إلى مساعدة', 'أنا بخير', 'اللقاء في Cầu Rồng', 'توصيلة عودة مشتركة'],
};

describe.each(['en', 'vi', 'ar'] as const)('words that were stored in a message, read in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../kinds/TypedMessageRenderer.tsx') as typeof import('../kinds/TypedMessageRenderer.tsx'),
    ...require('../lib/failureWords.ts') as typeof import('../lib/failureWords.ts'),
    ...require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts'),
  }));

  it('ours are in the language of the reader, people’s own stay as they wrote them', async () => {
    const { TypedMessageRenderer, OWN_WORDS, meetAtTitle, render, screen, withoutMarks } = {
      ...app(), ...require('../kinds/ownWords.ts') as typeof import('../kinds/ownWords.ts'),
    };
    const stored = [
      ['safety', envelope('SAFETY', { kind: 'need_help', label: OWN_WORDS.needHelp })],
      ['safety', envelope('SAFETY', { kind: 'check_in', label: OWN_WORDS.imOk })],
      ['action', envelope('ACTION', { action: 'MEET_HERE', title: meetAtTitle('Cầu Rồng'), requiresConfirmation: true })],
      ['action', envelope('ACTION', { action: 'SPLIT_RIDE', title: OWN_WORDS.rideBack, requiresConfirmation: true })],
      ['safety', envelope('SAFETY', { kind: 'heads_up', label: 'I need help with the bags' })],
    ];
    await render(<>{stored.map(([msgType, body]) => <TypedMessageRenderer key={body} msgType={msgType} body={body} mine={false} />)}</>);
    const lines = screen.getAllByText(/./).map((line) => withoutMarks([line.props.children].flat().join('')));
    for (const words of [...READ_AS[locale], 'I need help with the bags']) expect(lines).toContain(words);
  });

  it('an error of the phone has words for English readers only, one of ours for everybody', () => {
    const { failureWords, tr } = app();
    const ours = tr('telegraph.thisConversationChangedReopenContinue');
    expect(failureWords(new Error(ours))).toBe(ours);
    const [offline, locked] = [new TypeError('Network request failed'), new Error('database is locked')];
    expect(failureWords(locked)).toBe(locale === 'en' ? locked.message : undefined);
    expect(failureWords(offline)).toBe(tr('ui.networkRequestFailed'));
    expect(failureWords('no error at all')).toBeUndefined();
  });
});
