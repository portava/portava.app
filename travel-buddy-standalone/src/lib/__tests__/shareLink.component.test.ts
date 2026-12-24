/**
 * A shared link arrives once. React Native gives an iPhone's share sheet the message and the link as two things
 * to send (RCTActionSheetManager.mm), and a browser puts both together too; Android reads only the message.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Platform, Share } from 'react-native';
import { withLink } from '../shareLink.ts';
import { shareEventLink } from '../shareEventLink.ts';
import { shareEvent } from '../../services/events.ts';

// NOTE: only the event's own link is asked of the server; the rest of the module is the real one.
jest.mock('../../services/events.ts', () => ({ ...jest.requireActual('../../services/events.ts'), shareEvent: jest.fn() }));

const URL = 'https://example.com/posts/1';
/** All that is sent on this platform. */
const sent = (os: string, { message, url }: { message?: string; url?: string }) => [message, os === 'android' ? undefined : url].filter(Boolean).join('\n');

afterEach(() => { jest.restoreAllMocks(); });

it.each(['ios', 'android', 'web'] as const)('the text and the link are sent once on %s', (os) => {
  jest.replaceProperty(Platform, 'OS', os);
  expect(sent(os, withLink('Look at this', URL))).toBe(`Look at this\n${URL}`);
  expect(sent(os, withLink('', URL))).toBe(URL);
});

it.each(['ios', 'android'] as const)('an event is shared with its link once on %s', async (os) => {
  jest.replaceProperty(Platform, 'OS', os);
  jest.mocked(shareEvent).mockResolvedValue({ ok: true, data: { token: 'tok' } } as never);
  const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
  await shareEventLink('ev-1', 'Night market', () => true);
  expect(sent(os, share.mock.calls[0][0])).toMatch(/^Check out this event on Portava: Night market\nhttps:\/\/[^\s]+\/event\/ev-1\?share=tok$/);
});

it('an iPhone still sends the message and the link as two things', () => {
  const source = readFileSync(join(__dirname, '../../../node_modules/react-native/React/CoreModules/RCTActionSheetManager.mm'), 'utf8');
  expect(source).toMatch(/if \(message\) \{\s*\[items addObject:message\];/);
  expect(source).toMatch(/\[items addObject:URL\];/);
});
