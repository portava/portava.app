/**
 * A native question can still be on the screen after another person has signed
 * in. What it was about to send is then not theirs.
 */
import { readFileSync } from 'node:fs'; import { sourceInEnglish } from '../../i18n/testing/sourceInEnglish.ts';
import { join } from 'node:path';
import { forThisAccount } from '../forThisAccount.ts';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from './observedOwnerSessionFixture.ts';

// NOTE: intentionally exhaustive — exercise the real observer against a controlled SDK.
jest.mock('../../lib/supabase.ts', () => require('./observedAuthStub.ts'));

const signIn = (id: string) => { setDiscoveryViewerFromSession(id); seedObservedOwnerSession(id, `s-${id}`); };
beforeEach(() => signIn('me'));
afterEach(() => { disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

it('answers only for the account that was asked', () => {
  const send = jest.fn((reason: string) => reason);
  const yes = forThisAccount(send);
  expect(yes('spam')).toBe('spam');
  signIn('other');
  expect(yes('spam')).toBeUndefined();
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  yes('spam');
  expect(send).toHaveBeenCalledTimes(1);
});

it('a failed token refresh is not another account', () => {
  const send = jest.fn();
  const yes = forThisAccount(send);
  setDiscoveryViewerFromSession(null); // Discovery is anonymous for a while; the login still stands
  yes();
  expect(send).toHaveBeenCalledTimes(1);
});

/** Questions without a test of their own: every button that sends goes through forThisAccount. */
it.each([
  ['src/components/CommentsSheet.tsx', [/onPress: forThisAccount\(\(\) => reportComment\(/, /onPress: forThisAccount\(\(\) => blockUser\(comment\.author\.id\)/]],
  ['src/components/DiscoveryWall.tsx', [/onPress: forThisAccount\(async \(\) => \{\s+const result = await reportCommunityPlace\(/]],
  ['src/components/ThreadSafetySheet.tsx', [/onPress: forThisAccount\(\(\) => onReport\('Inappropriate conversation'\)/, /text: 'Block', style: 'destructive', onPress: forThisAccount\(onBlock\)/]],
  ['src/components/TagPreviewSheet.tsx', ['spam', 'misleading', 'abusive'].map((reason) => new RegExp(`onPress: forThisAccount\\(\\(\\) => submitReport\\('${reason}'\\)\\)`))],
  ['src/components/ThreadSafetySheet.tsx', [/text: 'Leave', style: 'destructive', onPress: forThisAccount\(onLeave\)/, /text: 'Delete', style: 'destructive', onPress: forThisAccount\(onDeleteForMe\)/]],
  ['src/components/PulseFeedCard.tsx', [/text: 'Hide from feed',\s+onPress: forThisAccount\(/]],
  ['src/components/circle/MyCircleMembersPanel.tsx', [/onPress: forThisAccount\(\(\) => \{ void doRemove\(user\); \}\)/]],
  ['app/compass-memory.tsx', [/text: 'Reset',\s+style: 'destructive',\s+onPress: forThisAccount\(/]],
  ['app/settings/index.tsx', [/onPress: forThisAccount\(async \(\) => \{\s+const \{ ok \} = await resetLearnedPreferences\(\)/]],
  ['app/profile/edit/who-can-see-me.tsx', [/text: 'Pause sharing',\s+style: 'destructive',\s+onPress: forThisAccount\(/, /text: 'Turn off',\s+style: 'destructive',\s+onPress: forThisAccount\(/]],
  ['app/route/[id].tsx', [/onPress: forThisAccount\(async \(\) => \{\s+setMembershipLoading\(true\);/]],
  ['app/story-archive.tsx', [/text: 'Post again',\s+onPress: forThisAccount\(async \(\) => \{/]],
  ['app/map/index.tsx', [/text: 'Block',\s+style: 'destructive',\s+onPress: forThisAccount\(/]],
] as const)('%s', (file, wanted) => {
  const source = sourceInEnglish(readFileSync(join(__dirname, '../../..', file), 'utf8'));
  for (const pattern of wanted) expect(source).toMatch(pattern);
});
